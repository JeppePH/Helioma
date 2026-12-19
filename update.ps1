<#
.SYNOPSIS
  Update this copy of Helioma to the latest version on GitHub and rebuild it, without starting anything.

.EXAMPLE
  .\update.cmd                 # pull main, install UI packages if they changed, build engine + desktop app
  .\update.cmd -Installer      # same, then build the Windows installer (see build-installer.cmd)
  .\update.cmd -Branch other   # follow another branch
  .\update.cmd -NoBuild        # only pull

  Use update.cmd rather than update.ps1: it bypasses the PowerShell execution policy for this script only.
  Local edits are never overwritten: with uncommitted changes it stops and says so.
  Afterwards start it as usual with dev.cmd (or install the new setup .exe when you used -Installer).
#>
param(
    [string]$Branch = "main",
    [switch]$Installer,
    [switch]$NoBuild
)

# Not "Stop": git and cargo write progress to stderr, which Windows PowerShell 5.1 would treat as an error.
# Exit codes are checked instead.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$logs = Join-Path $PSScriptRoot "logs"
New-Item -ItemType Directory -Force $logs | Out-Null

function Say($msg) { Write-Host "[update $(Get-Date -Format HH:mm:ss)] $msg" -ForegroundColor Cyan }
function Fail($msg) {
    Write-Host "[update $(Get-Date -Format HH:mm:ss)] $msg" -ForegroundColor Red
    Pause-IfDoubleClicked
    exit 1
}
# When started by double-clicking update.cmd the window would close before the result can be read.
# Double-clicked means: PowerShell <- cmd (update.cmd) <- explorer.
function Pause-IfDoubleClicked {
    try {
        $self = Get-CimInstance Win32_Process -Filter "ProcessId=$PID" -ErrorAction Stop
        $top = Get-CimInstance Win32_Process -Filter "ProcessId=$($self.ParentProcessId)" -ErrorAction Stop
        $top = Get-CimInstance Win32_Process -Filter "ProcessId=$($top.ParentProcessId)" -ErrorAction Stop
        if ($top.Name -eq "explorer.exe") { Read-Host "Press Enter to close" | Out-Null }
    } catch { }
}

foreach ($tool in @("git") + $(if ($NoBuild) { @() } else { @("cargo", "npm.cmd") })) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Fail "$tool was not found. Install it and try again." }
}

# 1. Pull
$dirty = git status --porcelain --untracked-files=no
if ($dirty) {
    Write-Host ($dirty -join "`n") -ForegroundColor Yellow
    Fail "You have local changes (above), so I won't pull. Commit them, or put them aside with 'git stash', then run update again."
}

$before = (git rev-parse HEAD).Trim()
Say "Fetching $Branch from GitHub"
git fetch --quiet origin $Branch
if ($LASTEXITCODE -ne 0) { Fail "Could not reach GitHub (git fetch failed). Check the internet connection." }

$current = (git rev-parse --abbrev-ref HEAD).Trim()
if ($current -ne $Branch) {
    Say "Switching from $current to $Branch"
    git checkout --quiet $Branch
    if ($LASTEXITCODE -ne 0) { Fail "Could not switch to $Branch." }
}
git merge --ff-only --quiet "origin/$Branch"
if ($LASTEXITCODE -ne 0) {
    Say "Could not fast-forward $Branch (it was probably rewritten). Resetting to origin/$Branch."
    git reset --quiet --hard "origin/$Branch"
    if ($LASTEXITCODE -ne 0) { Fail "Could not reset to origin/$Branch." }
}
$after = (git rev-parse HEAD).Trim()

if ($before -eq $after) {
    Say "Already up to date: $((git log -1 --format='%h %s').Trim())"
} else {
    Say "Updated. New since last time:"
    git log --format="    %h %s" "$before..$after" | Out-Host
}

if ($NoBuild) { Pause-IfDoubleClicked; exit 0 }

# 2. A running dev engine or desktop app locks its .exe, so the build could not replace it.
#    Only the debug engine this script rebuilds: a soak test runs target\release and must keep running.
$debugEngine = Join-Path $PSScriptRoot "target\debug\helioma-engine.exe"
$locked = @(Get-Process helioma-engine -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path -ieq $debugEngine }) +
    @(Get-Process helioma-desktop -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.StartsWith($PSScriptRoot, [System.StringComparison]::OrdinalIgnoreCase) })
if ($locked) {
    Say "Stopping the Helioma started from this folder (dev.cmd) so it can be rebuilt; start it again with dev.cmd"
    $locked | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
}

# 3. UI packages, only when package-lock.json changed (same stamp as dev.cmd uses)
Push-Location ui
$stamp = Join-Path $logs "npm-lock.hash"
$hash = (Get-FileHash package-lock.json).Hash
if (-not (Test-Path node_modules) -or -not (Test-Path $stamp) -or (Get-Content $stamp) -ne $hash) {
    Say "Installing UI packages"
    npm.cmd ci | Out-Host
    if ($LASTEXITCODE -ne 0) { Pop-Location; Fail "npm ci failed" }
    Set-Content $stamp $hash
} else {
    Say "UI packages unchanged"
}
Pop-Location

# 4. Build what dev.cmd runs, so it starts right away next time
Say "Building engine"
cargo build -p helioma-engine -p helioma-fake-node | Out-Host
if ($LASTEXITCODE -ne 0) { Fail "Engine build failed" }

Say "Building the desktop app (can take a few minutes after big updates)"
cargo build --manifest-path desktop\Cargo.toml | Out-Host
if ($LASTEXITCODE -ne 0) { Fail "Desktop app build failed" }

if ($Installer) {
    & (Join-Path $PSScriptRoot "build-installer.ps1")
    if ($LASTEXITCODE -ne 0) { Fail "Installer build failed" }
}

Say "Done. On $Branch at $((git log -1 --format='%h %s').Trim())"
if ($Installer) {
    Say "Run the new setup .exe above to update the installed Helioma."
} else {
    Say "Start it with dev.cmd."
}
Pause-IfDoubleClicked
