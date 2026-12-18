<#
  vision.ps1 - operate the LiveAttendance deployment on a WINDOWS VPS.
  The Windows counterpart of deploy/vision.sh; see docs/deployment-windows-vps.md.

  Built for a SHARED server: other projects (behind nginx) run on the same box, so this
  script only ever touches LiveAttendance's own services, its own Node, and its own
  folder. It never stops PostgreSQL, nginx, or anything else.

  Install on the server (elevated PowerShell):
    Copy-Item C:\srv\liveattendance\app\deploy\vision.ps1 C:\srv\liveattendance\tools\vision.ps1
  C:\srv\liveattendance\tools is on PATH from step 2 of the guide, so afterwards:

    vision deploy               pull, install, migrate, build, restart, health check
    vision restart|start|stop   the three LiveAttendance services
    vision status               services plus a health check
    vision logs [api|sync|web]  recent errors of all three, or follow one service
    vision health               print /api/health

  WHY deploy STOPS ITS SERVICES FIRST, unlike the Linux helper. Windows locks files
  that a running process has open: a loaded native addon (better-sqlite3, argon2) cannot
  be replaced by pnpm, and `next build` cannot clear apps/web/.next under a running
  `next start`. So a deploy is a short LiveAttendance-only outage (install + build,
  usually 3-6 minutes). Run it outside punch-in hours.

  The install and build run at BELOW-NORMAL CPU priority, so the other projects on the
  box keep their CPU while Next compiles.

  If a step BEFORE the build fails, the previous release is started again. If the
  build itself fails, the services stay stopped: dist/ and .next may be half-written.
  Fix the cause and run `vision deploy` again.
#>
param(
  [Parameter(Position = 0)][string]$Command = '',
  [Parameter(Position = 1)][string]$Name = ''
)

# Native commands (git, pnpm) report failure through $LASTEXITCODE, not exceptions,
# and write progress to stderr. 'Continue' plus explicit exit-code checks is the only
# combination that behaves the same in Windows PowerShell 5.1 and PowerShell 7.
$ErrorActionPreference = 'Continue'

$Root        = 'C:\srv\liveattendance'
$AppDir      = "$Root\app"
$LogDir      = "$Root\logs"
# LiveAttendance's OWN Node, so the box's shared Node version is never changed.
$NodeDir     = "$Root\node"
$Branch      = 'master'
$Services    = @('LiveAttendanceAPI', 'LiveAttendanceSync', 'LiveAttendanceWeb')
$BuildHeapMb = 2048
# Only what the server runs: the root (pnpm migrate needs pg, pnpm build needs turbo),
# the API and the web app, each with its workspace dependencies ("...").
$InstallFilters = @('--filter', '.', '--filter', '@liveattendance/api...', '--filter', '@liveattendance/web...')

if (Test-Path "$NodeDir\node.exe") { $env:Path = "$NodeDir;$env:Path" }

# The API port comes from .env, because on a shared box 4000 may belong to someone else.
$ApiPort = '4000'
if (Test-Path "$AppDir\.env") {
  $m = Select-String -Path "$AppDir\.env" -Pattern '^\s*API_PORT\s*=\s*"?(\d+)"?' | Select-Object -First 1
  if ($m) { $ApiPort = $m.Matches[0].Groups[1].Value }
}
$HealthUrl = "http://127.0.0.1:$ApiPort/api/health"

function Say([string]$m)  { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Warn([string]$m) { Write-Host "!!  $m" -ForegroundColor Yellow }
function Die([string]$m)  { Write-Host "xx  $m" -ForegroundColor Red; exit 1 }

function Assert-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  if (-not ([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Die 'run this from an elevated PowerShell (Run as Administrator)'
  }
}

# Runs a native command and throws on a non-zero exit code.
function Invoke-Native([string]$What, [scriptblock]$Block) {
  & $Block
  if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE)" }
}

function Test-Health([int]$Tries = 1) {
  for ($i = 1; $i -le $Tries; $i++) {
    try {
      $r = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 5
      $r | ConvertTo-Json -Depth 5 | Write-Host
      return $true
    } catch {
      Start-Sleep -Seconds 2
    }
  }
  return $false
}

function Stop-App  { Stop-Service  -Name $Services -Force -ErrorAction SilentlyContinue }
function Start-App { Start-Service -Name $Services }

function Invoke-Deploy {
  Assert-Admin
  if (-not (Test-Path $AppDir)) { Die "$AppDir is missing" }
  Set-Location $AppDir

  $before = (git rev-parse --short HEAD).Trim()
  Say "Deploying $Branch (server is at $before)"

  Say '1/6 git pull --ff-only'
  # --ff-only: the server can only move forward to what was pushed. A refusal means
  # somebody edited files on the server; find out what before forcing anything.
  try { Invoke-Native 'git pull' { git pull --ff-only origin $Branch } } catch { Die $_.Exception.Message }
  $after = (git rev-parse --short HEAD).Trim()
  if ($before -eq $after) { Warn "no new commits; rebuilding $after anyway" }

  Say '2/6 stop the LiveAttendance services (Windows locks files that are in use)'
  Stop-App

  # Child processes (pnpm, node, next build) inherit BelowNormal from this process.
  $self = Get-Process -Id $PID
  $oldPriority = $self.PriorityClass
  $self.PriorityClass = 'BelowNormal'

  $buildStarted = $false
  try {
    Say '3/6 pnpm install (API and web only)'
    Invoke-Native 'pnpm install' { pnpm install --frozen-lockfile @InstallFilters }

    Say '4/6 migrations'
    Invoke-Native 'pnpm migrate' { pnpm migrate }

    Say "5/6 build (Node heap $BuildHeapMb MB, below-normal priority)"
    $buildStarted = $true
    $env:NODE_OPTIONS = "--max-old-space-size=$BuildHeapMb"
    try {
      Invoke-Native 'pnpm build' { pnpm build }
    } finally {
      Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue
    }
  } catch {
    $self.PriorityClass = $oldPriority
    Warn $_.Exception.Message
    if ($buildStarted) {
      Warn 'BUILD FAILED. The services were left STOPPED: dist/ and .next may be half-written.'
      Warn "Fix the cause, then run 'vision deploy' again."
    } else {
      Warn 'Failed before the build: starting the previous release again.'
      Start-App
      if (-not (Test-Health 15)) { Warn 'previous release is not healthy either. Look with: vision logs api' }
    }
    exit 1
  }
  $self.PriorityClass = $oldPriority

  Say '6/6 start services'
  Start-App

  Say 'health'
  if (-not (Test-Health 30)) { Die 'API not healthy after start. Look with: vision logs api' }
  Say "Deployed $after (was $before)"
}

function Show-Status {
  Get-Service -Name $Services -ErrorAction SilentlyContinue |
    Format-Table Status, Name, DisplayName -AutoSize | Out-Host
  Say "health ($HealthUrl)"
  if (-not (Test-Health 1)) { Warn "health check failed: $HealthUrl" }
}

function Show-Logs([string]$n) {
  switch ($n) {
    { $_ -in 'api', 'sync', 'web' } {
      $err = Join-Path $LogDir "$n.err.log"
      if (Test-Path $err) { Say "$n.err.log (last 30 lines)"; Get-Content $err -Tail 30 }
      Say "$n.log (following, Ctrl+C to stop)"
      Get-Content (Join-Path $LogDir "$n.log") -Tail 100 -Wait
    }
    '' {
      foreach ($s in 'api', 'sync', 'web') {
        $err = Join-Path $LogDir "$s.err.log"
        Say "$s.err.log (last 30 lines)"
        if (Test-Path $err) { Get-Content $err -Tail 30 } else { Write-Host '(no file)' }
      }
    }
    default { Die 'usage: vision logs [api|sync|web]' }
  }
}

switch ($Command) {
  'deploy'  { Invoke-Deploy }
  'restart' { Assert-Admin; Restart-Service -Name $Services -Force; if (-not (Test-Health 15)) { Warn 'API not healthy after restart' } }
  'start'   { Assert-Admin; Start-App; if (-not (Test-Health 15)) { Warn 'API not healthy after start' } }
  'stop'    { Assert-Admin; Stop-App }
  'status'  { Show-Status }
  'logs'    { Show-Logs $Name }
  'health'  { if (-not (Test-Health 1)) { Die "API not responding at $HealthUrl" } }
  default   { (Get-Content $PSCommandPath -TotalCount 30) -join "`n" | Write-Host; exit 2 }
}
