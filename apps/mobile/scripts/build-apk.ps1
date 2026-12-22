<#
.SYNOPSIS
  Builds the signed release .apk for Vision, checks it, and says what to do next.

.DESCRIPTION
  1. Refuses to start without what a correct build needs: JDK 17+, the Android SDK, Vision's
     signing key (scripts/new-signing-key.ps1) and its recorded fingerprint, and no
     EXPO_PUBLIC_API_URL (it would bake a development address into the app).
  2. Regenerates android/ from app.config.ts (`expo prebuild --clean`) so nothing edited
     by hand in the generated project can sneak into a release.
  3. Builds for ARM phones only (armeabi-v7a, arm64-v8a): every phone staff carry. Leaving
     out the emulator ABIs makes the download about half the size.
  4. Checks the .apk is signed with Vision's key and no other (apksigner), and refuses to
     overwrite an .apk of the same version already built.
  5. Prints the file, its size and checksums, and the upload and publish steps.

.PARAMETER PackageOnly
  Skip prebuild and Gradle: check, copy and describe the .apk the last build left in
  android\app\build\outputs. For when the build succeeded and a later step did not.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\build-apk.ps1
#>
param([switch]$PackageOnly)
$ErrorActionPreference = 'Stop'
$mobile = Split-Path -Parent $PSScriptRoot
$config = Join-Path $mobile 'app.config.ts'
$fingerprintFile = Join-Path $mobile 'release-key.sha256'
$gradleProps = Join-Path $env:USERPROFILE '.gradle\gradle.properties'
$outDir = Join-Path $mobile 'dist\apk'

function Fail([string]$message) {
  Write-Host ''
  Write-Host $message -ForegroundColor Red
  exit 1
}

# --- What gets built. -------------------------------------------------------------------

$source = Get-Content -Raw $config
$versionMatch = [regex]::Match($source, "const VERSION = '(\d+\.\d+\.\d+)';")
$codeMatch = [regex]::Match($source, 'const VERSION_CODE = (\d+);')
if (-not $versionMatch.Success -or -not $codeMatch.Success) {
  Fail "Could not read VERSION and VERSION_CODE from $config."
}
$version = $versionMatch.Groups[1].Value
$versionCode = [int]$codeMatch.Groups[1].Value
$apkName = "vision-$version.apk"
$apkPath = Join-Path $outDir $apkName
Write-Host "Building Vision $version (build $versionCode)" -ForegroundColor Cyan

# --- Refusals. --------------------------------------------------------------------------

if (Test-Path $apkPath) {
  Fail "$apkPath already exists. Raise VERSION and VERSION_CODE in app.config.ts for a new build; a released file is never replaced."
}
if ($env:EXPO_PUBLIC_API_URL) {
  Fail "EXPO_PUBLIC_API_URL is set ($env:EXPO_PUBLIC_API_URL). A release must talk to the production API: close this window or run `Remove-Item Env:\EXPO_PUBLIC_API_URL`."
}
if (-not (Test-Path $fingerprintFile)) {
  Fail "No $fingerprintFile. Make the key once with scripts\new-signing-key.ps1, or restore the backed-up key and its fingerprint file."
}
$expected = ((Get-Content -Raw $fingerprintFile).Trim() -replace ':', '').ToUpperInvariant()
if (-not ((Test-Path $gradleProps) -and (Select-String -Path $gradleProps -Pattern '^VISION_UPLOAD_STORE_FILE=' -Quiet))) {
  Fail "$gradleProps does not name Vision's key (VISION_UPLOAD_STORE_FILE). See DEVELOPMENT.md, Phase 6."
}
$storeLine = Select-String -Path $gradleProps -Pattern '^VISION_UPLOAD_STORE_FILE=(.*)$' | Select-Object -First 1
$storeFile = $storeLine.Matches[0].Groups[1].Value.Trim()
if (-not (Test-Path $storeFile)) {
  Fail "The key file $storeFile is missing. Restore it from the backup; never make a new one."
}

if (-not $env:JAVA_HOME) {
  $studioJbr = 'C:\Program Files\Android\Android Studio\jbr'
  if (Test-Path (Join-Path $studioJbr 'bin\java.exe')) { $env:JAVA_HOME = $studioJbr }
}
if (-not $env:JAVA_HOME -or -not (Test-Path (Join-Path $env:JAVA_HOME 'bin\java.exe'))) {
  Fail 'JDK 17 not found. Install it (or Android Studio) and set JAVA_HOME.'
}
$javaVersion = (& cmd /c "`"$env:JAVA_HOME\bin\java.exe`" -version 2>&1") -join ' '
$major = [regex]::Match($javaVersion, 'version "(\d+)').Groups[1].Value
if (-not $major -or [int]$major -lt 17) { Fail "JDK 17 or later is needed; JAVA_HOME has: $javaVersion" }

$sdk = $env:ANDROID_HOME
if (-not $sdk) { $sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
if (-not (Test-Path (Join-Path $sdk 'platform-tools'))) {
  Fail "Android SDK not found at $sdk. Install it with Android Studio, or set ANDROID_HOME."
}
$env:ANDROID_HOME = $sdk
$buildTools = Get-ChildItem (Join-Path $sdk 'build-tools') -Directory -ErrorAction SilentlyContinue |
  Sort-Object { [version]($_.Name -replace '[^\d.].*$', '') } -Descending | Select-Object -First 1
if (-not $buildTools) { Fail "No build-tools in $sdk. Install them from Android Studio's SDK Manager." }
$apksigner = Join-Path $buildTools.FullName 'apksigner.bat'
if (-not (Test-Path (Join-Path $sdk 'cmake\4.4.5\bin\cmake.exe'))) {
  Fail "CMake 4.4.5 is missing from $sdk (plugins/withLongPathCmake.js needs it on Windows). Install the SDK package cmake;4.4.5: sdkmanager --package_file=<a file containing cmake;4.4.5>."
}
# The C++ build's paths pass 260 characters under pnpm's node_modules\.pnpm folder.
$longPaths = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name LongPathsEnabled -ErrorAction SilentlyContinue).LongPathsEnabled
if ($longPaths -ne 1) {
  Fail ("Windows long paths are off, and the C++ build needs them. Once per PC, in PowerShell run as administrator:`n" +
    "  New-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name LongPathsEnabled -Value 1 -PropertyType DWORD -Force`n" +
    "then open a new terminal and build again.")
}

# --- Build. -----------------------------------------------------------------------------

if (-not $PackageOnly) {
Push-Location $mobile
try {
  $env:CI = '1'
  & npx expo prebuild --platform android --clean --no-install
  if ($LASTEXITCODE -ne 0) { Fail 'expo prebuild failed.' }

  Push-Location (Join-Path $mobile 'android')
  try {
    # Through the environment (Gradle reads ORG_GRADLE_PROJECT_<name> as -P<name>), not
    # on the command line: cmd.exe, which runs gradlew.bat, treats the comma as a
    # separator, and PowerShell would read it as an array.
    $env:ORG_GRADLE_PROJECT_reactNativeArchitectures = 'armeabi-v7a,arm64-v8a'
    & .\gradlew.bat assembleRelease
    if ($LASTEXITCODE -ne 0) { Fail 'The Gradle build failed. The reason is in the lines above.' }
  } finally {
    Pop-Location
  }
} finally {
  Pop-Location
}
}

$built = Join-Path $mobile 'android\app\build\outputs\apk\release\app-release.apk'
if (-not (Test-Path $built)) { Fail "The build finished but $built is missing." }

# --- Check the signature before the file goes anywhere. ---------------------------------

# Through cmd, with stderr merged there: apksigner on Java 21+ prints a warning on stderr,
# and Windows PowerShell 5.1 turns any stderr into a terminating error under 'Stop'.
$certs = & cmd /c "`"$apksigner`" verify --print-certs `"$built`" 2>&1"
if ($LASTEXITCODE -ne 0) { Fail "apksigner rejected the .apk:`n$certs" }
$digests = @($certs | Where-Object { $_ -match 'certificate SHA-256 digest:' } |
  ForEach-Object { (($_ -replace '.*digest:\s*', '').Trim() -replace ':', '').ToUpperInvariant() })
if ($digests.Count -eq 0) { Fail "apksigner printed no certificate:`n$certs" }
foreach ($digest in $digests) {
  if ($digest -ne $expected) {
    Fail "SIGNED WITH THE WRONG KEY ($digest, expected $expected). Do not send this .apk to anyone."
  }
}

New-Item -ItemType Directory -Force -Path $outDir | Out-Null
Copy-Item $built $apkPath
$size = (Get-Item $apkPath).Length
$md5 = (Get-FileHash -Algorithm MD5 $apkPath).Hash.ToLowerInvariant()
$sha256 = (Get-FileHash -Algorithm SHA256 $apkPath).Hash.ToLowerInvariant()

Write-Host ''
Write-Host "Built and signed with Vision's key: $apkPath" -ForegroundColor Green
Write-Host ("Size {0:N1} MB   MD5 {1}" -f ($size / 1MB), $md5)
Write-Host "SHA-256 $sha256"
Write-Host ''
Write-Host 'Next:' -ForegroundColor Cyan
Write-Host '  1. Install it over the previous version on a test phone; check you are still signed in.'
Write-Host "  2. Upload it to the server's apk folder (never replace a file that is already there):"
Write-Host "       scp `"$apkPath`" root@<server>:/srv/liveattendance/apk/$apkName"
Write-Host '  3. Developer console -> App releases -> Publish:'
Write-Host "       build $versionCode, version $version, link https://vision303.duckdns.org/app/$apkName"
