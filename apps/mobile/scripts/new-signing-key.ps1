<#
.SYNOPSIS
  Creates Vision's release signing key. Run ONCE, ever, then back the key up.

.DESCRIPTION
  Every Vision .apk must be signed with the same key for its whole life. Android installs
  an update only when it is signed by the key that signed the installed app, so:

    - LOSE THE KEY (or its password) and no phone can ever be updated again: every person
      would have to uninstall Vision and install a new app.
    - LEAK IT and someone else can make an "update" that phones accept.

  This script:
    1. makes the key file (PKCS12, RSA 4096, valid ~27 years) OUTSIDE the repo,
       by default in %USERPROFILE%\vision-signing\vision-release.jks;
    2. adds the four VISION_UPLOAD_* lines to %USERPROFILE%\.gradle\gradle.properties,
       which plugins/withReleaseSigning.js reads at build time;
    3. writes the key's public SHA-256 fingerprint to apps/mobile/release-key.sha256, so
       scripts/build-apk.ps1 can refuse any .apk signed with another key. The fingerprint
       is not a secret and belongs in git.

  It refuses to overwrite an existing key, and to run twice.

  Needs keytool, which comes with JDK 17 (Android Studio ships one in its "jbr" folder).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\new-signing-key.ps1
#>
param(
  [string]$KeyFolder = (Join-Path $env:USERPROFILE 'vision-signing'),
  [string]$Alias = 'vision'
)

$ErrorActionPreference = 'Stop'
$mobile = Split-Path -Parent $PSScriptRoot
$fingerprintFile = Join-Path $mobile 'release-key.sha256'
$gradleProps = Join-Path $env:USERPROFILE '.gradle\gradle.properties'
$keyFile = Join-Path $KeyFolder 'vision-release.jks'

function Find-Keytool {
  $candidates = @()
  if ($env:JAVA_HOME) { $candidates += (Join-Path $env:JAVA_HOME 'bin\keytool.exe') }
  $candidates += 'C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe'
  foreach ($candidate in $candidates) {
    if (Test-Path $candidate) { return $candidate }
  }
  $onPath = Get-Command keytool -ErrorAction SilentlyContinue
  if ($onPath) { return $onPath.Source }
  return $null
}

# --- Refusals first: nothing is written unless everything can be. ---------------------

if (Test-Path $keyFile) {
  throw "A key already exists at $keyFile. It is never replaced: every installed Vision depends on it."
}
if (Test-Path $fingerprintFile) {
  throw "$fingerprintFile already exists, so Vision already has a key. Restore that key from the backup instead of making a new one."
}
if ((Test-Path $gradleProps) -and (Select-String -Path $gradleProps -Pattern '^VISION_UPLOAD_' -Quiet)) {
  throw "$gradleProps already names a Vision key (VISION_UPLOAD_*). Not making a second one."
}
$keytool = Find-Keytool
if (-not $keytool) {
  throw 'keytool not found. Install JDK 17 (or Android Studio) and set JAVA_HOME, then run this again.'
}

# --- The password, asked twice, never echoed. ------------------------------------------

function Read-Plain([string]$prompt) {
  $secure = Read-Host -Prompt $prompt -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

if ($env:VISION_NEW_KEY_PASSWORD) {
  # Non-interactive use (a terminal that can't answer prompts). Read once, then removed.
  $password = $env:VISION_NEW_KEY_PASSWORD
  Remove-Item Env:\VISION_NEW_KEY_PASSWORD
} else {
  Write-Host ''
  Write-Host 'Choose a password for the Vision signing key (at least 12 characters).' -ForegroundColor Cyan
  Write-Host 'Write it down now and keep it with the backup: it cannot be recovered.' -ForegroundColor Cyan
  $password = Read-Plain 'Password'
  $again = Read-Plain 'Same password again'
  if ($password -ne $again) { throw 'The two passwords differ. Nothing was made.' }
}
if ($password.Length -lt 12) { throw 'Use at least 12 characters.' }
if ($password -match '[\\\r\n]') { throw 'Leave out backslashes: gradle.properties would read them as escapes.' }

# --- The key. ---------------------------------------------------------------------------

New-Item -ItemType Directory -Force -Path $KeyFolder | Out-Null
# Passed through the environment, not the command line, so it never shows in a process list.
$env:VISION_KEY_PASSWORD = $password
try {
  & $keytool -genkeypair -v -storetype PKCS12 -keystore $keyFile -alias $Alias `
    -keyalg RSA -keysize 4096 -validity 10000 `
    -dname 'CN=Vision, O=Vision, C=IN' `
    -storepass:env VISION_KEY_PASSWORD -keypass:env VISION_KEY_PASSWORD
  if ($LASTEXITCODE -ne 0) { throw "keytool failed ($LASTEXITCODE)." }

  $listing = & $keytool -list -v -keystore $keyFile -alias $Alias -storepass:env VISION_KEY_PASSWORD
  $line = $listing | Where-Object { $_ -match 'SHA256:' } | Select-Object -First 1
  if (-not $line) { throw 'Could not read the key fingerprint back.' }
  $fingerprint = ($line -replace '.*SHA256:\s*', '').Trim().ToUpperInvariant()
} finally {
  Remove-Item Env:\VISION_KEY_PASSWORD -ErrorAction SilentlyContinue
}

# --- Where the build finds it. ----------------------------------------------------------

New-Item -ItemType Directory -Force -Path (Split-Path -Parent $gradleProps) | Out-Null
# gradle.properties is a Java properties file: backslashes in the path become forward slashes.
$storePath = $keyFile -replace '\\', '/'
$lines = @(
  '',
  '# Vision release signing (apps/mobile/scripts/new-signing-key.ps1). Keep this file private.',
  "VISION_UPLOAD_STORE_FILE=$storePath",
  "VISION_UPLOAD_STORE_PASSWORD=$password",
  "VISION_UPLOAD_KEY_ALIAS=$Alias",
  "VISION_UPLOAD_KEY_PASSWORD=$password"
)
Add-Content -Path $gradleProps -Value $lines -Encoding ascii
Set-Content -Path $fingerprintFile -Value $fingerprint -Encoding ascii

Write-Host ''
Write-Host "Key made: $keyFile" -ForegroundColor Green
Write-Host "Fingerprint (SHA-256): $fingerprint"
Write-Host "Saved to $fingerprintFile. Commit that file."
Write-Host ''
Write-Host 'BACK IT UP NOW, in two places that are not this PC:' -ForegroundColor Yellow
Write-Host "  1. Copy $keyFile to a USB drive kept somewhere safe."
Write-Host '  2. Put the file and the password in a password manager (or a second drive).'
Write-Host 'Without the file AND the password, Vision can never be updated on any phone.' -ForegroundColor Yellow
