<#
.SYNOPSIS
  Pull the latest Helioma, rebuild, and (re)start the engine and the UI. With -Watch, keeps doing that
  whenever new commits land on the branch.

.EXAMPLE
  .\dev.cmd                 # pull, build, start engine + UI once (Ctrl+C stops both)
  .\dev.cmd -Watch          # same, then check GitHub every 30 s and restart on new commits
  .\dev.cmd -Branch main    # follow another branch
  .\dev.cmd -Browser        # use the browser instead of the desktop window

  Use dev.cmd rather than dev.ps1: it bypasses the PowerShell execution policy for this script only.
  The UI opens in the Helioma desktop window (Tauri), showing the Vite dev server on http://localhost:5173, so
  it reloads by itself when its files change. The first desktop build takes a few minutes.
#>
param(
    [string]$Branch = "",
    [switch]$Watch,
    [int]$Interval = 30,
    [string]$Project = "",
    [switch]$NoPull,
    [switch]$Browser
)

# Not "Stop": git and cargo write progress to stderr, which Windows PowerShell 5.1 would treat as an error.
# Exit codes are checked instead.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot
$logs = Join-Path $PSScriptRoot "logs"
New-Item -ItemType Directory -Force $logs | Out-Null

function Say($msg) { Write-Host "[dev $(Get-Date -Format HH:mm:ss)] $msg" -ForegroundColor Cyan }

if (-not $Branch) { $Branch = (git rev-parse --abbrev-ref HEAD).Trim() }

function Remote-Head {
    git fetch --quiet origin $Branch 2>$null
    if ($LASTEXITCODE -ne 0) { return $null }
    return (git rev-parse "origin/$Branch").Trim()
}

function Pull {
    if ($NoPull) { return }
    $dirty = git status --porcelain --untracked-files=no
    if ($dirty) {
        Say "You have local changes, so I won't pull. Commit or stash them (git stash) to get updates."
        return
    }
    $current = (git rev-parse --abbrev-ref HEAD).Trim()
    if ($current -ne $Branch) { git checkout --quiet $Branch }
    git fetch --quiet origin $Branch
    git merge --ff-only --quiet "origin/$Branch"
    if ($LASTEXITCODE -ne 0) {
        Say "Could not fast-forward $Branch (it was probably rewritten). Resetting to origin/$Branch."
        git reset --quiet --hard "origin/$Branch"
    }
    Say "On $Branch at $((git log -1 --format='%h %s').Trim())"
}

$script:engine = $null
$script:ui = $null

function Stop-Engine {
    if ($script:engine -and -not $script:engine.HasExited) {
        Say "Stopping engine"
        Stop-Process -Id $script:engine.Id -Force -ErrorAction SilentlyContinue
        $script:engine.WaitForExit(5000) | Out-Null
    }
    # An engine started some other way may still hold this checkout's debug .exe or port 8080.
    # Leave every other engine alone (a soak test runs target\release on its own port).
    $exe = Join-Path $PSScriptRoot "target\debug\helioma-engine.exe"
    $port = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess
    Get-Process helioma-engine -ErrorAction SilentlyContinue |
        Where-Object { ($_.Path -and $_.Path -ieq $exe) -or ($port -contains $_.Id) } |
        Stop-Process -Force -ErrorAction SilentlyContinue
}

# Show why the engine stopped: exit code and the end of its logs.
function Report-Exit {
    $code = $script:engine.ExitCode
    Say "Engine exited with code $code. Last log lines:"
    foreach ($f in @("engine.err.log", "engine.log")) {
        $path = Join-Path $logs $f
        if ((Test-Path $path) -and (Get-Item $path).Length -gt 0) {
            Get-Content $path -Tail 8 | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow }
        }
    }
}

function Build {
    Say "Building engine"
    cargo build -p helioma-engine -p helioma-fake-node | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }
}

function Start-Engine {
    $exe = Join-Path $PSScriptRoot "target\debug\helioma-engine.exe"
    $opts = @{
        FilePath               = $exe
        PassThru               = $true
        WindowStyle            = "Hidden"
        RedirectStandardOutput = (Join-Path $logs "engine.log")
        RedirectStandardError  = (Join-Path $logs "engine.err.log")
    }
    if ($Project) { $opts.ArgumentList = @("`"$Project`"") }
    $script:engine = Start-Process @opts
    # Without touching Handle first, Windows PowerShell may never fill in ExitCode.
    $null = $script:engine.Handle
    Start-Sleep -Milliseconds 1500
    if ($script:engine.HasExited) {
        Report-Exit
        return
    }
    Say "Engine started (pid $($script:engine.Id)); log in logs\engine.log, API on http://localhost:8080"
}

function Install-Ui {
    Push-Location ui
    try {
        $stamp = Join-Path $logs "npm-lock.hash"
        $hash = (Get-FileHash package-lock.json).Hash
        if (-not (Test-Path node_modules) -or -not (Test-Path $stamp) -or (Get-Content $stamp) -ne $hash) {
            Say "Installing UI packages"
            npm.cmd ci | Out-Host
            if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
            Set-Content $stamp $hash
            return $true
        }
        return $false
    } finally { Pop-Location }
}

function Start-Ui {
    if ($script:ui -and -not $script:ui.HasExited) { return }
    $script:ui = Start-Process cmd.exe -ArgumentList "/k", "title Helioma UI && npm.cmd run dev" `
        -WorkingDirectory (Join-Path $PSScriptRoot "ui") -PassThru
    Say "UI starting in its own window: http://localhost:5173"
}

function Stop-Ui {
    if ($script:ui -and -not $script:ui.HasExited) {
        # cmd /k keeps node running as a child; taskkill /t ends the whole tree.
        taskkill /pid $script:ui.Id /t /f | Out-Null
    }
}

$script:desktop = $null

function Stop-Desktop {
    if ($script:desktop -and -not $script:desktop.HasExited) {
        Stop-Process -Id $script:desktop.Id -Force -ErrorAction SilentlyContinue
    }
    # Also an installed Helioma: its watchdog would start its own engine while this one rebuilds.
    $others = Get-Process helioma-desktop, Helioma -ErrorAction SilentlyContinue
    if ($others) {
        Say "Closing the running Helioma app so it doesn't fight this dev engine"
        $others | Stop-Process -Force -ErrorAction SilentlyContinue
    }
}

function Start-Desktop {
    if ($Browser) {
        Say "Open http://localhost:5173 in your browser"
        return
    }
    Say "Building the desktop app (the first time takes a few minutes)"
    cargo build --manifest-path desktop\Cargo.toml | Out-Host
    if ($LASTEXITCODE -ne 0) {
        Say "Desktop app build failed; use http://localhost:5173 in a browser meanwhile"
        return
    }
    $exe = Join-Path $PSScriptRoot "desktop\target\debug\helioma-desktop.exe"
    $script:desktop = Start-Process $exe -ArgumentList "--dev" -PassThru
    Say "Desktop window started (closing it hides it in the tray; the tray menu closes it)"
}

function Restart-All {
    Stop-Desktop
    Stop-Engine
    Pull
    Build
    Start-Engine
    if (Install-Ui) { Stop-Ui }
    Start-Ui
    Start-Desktop
}

try {
    Restart-All
    if (-not $Watch) {
        Say "Running. Press Ctrl+C to stop the engine and the desktop window."
        while (-not $script:engine.HasExited) { Start-Sleep 1 }
        Report-Exit
        return
    }
    $seen = (git rev-parse HEAD).Trim()
    Say "Watching origin/$Branch every $Interval s. Ctrl+C stops."
    while ($true) {
        Start-Sleep $Interval
        $head = Remote-Head
        if ($head -and $head -ne $seen) {
            Say "New commits on $Branch, updating"
            try {
                Restart-All
                $seen = (git rev-parse HEAD).Trim()
            } catch {
                Say "Update failed: $_. Will try again on the next commit."
                $seen = $head
                if (-not $script:engine -or $script:engine.HasExited) { Start-Engine }
            }
        } elseif ($script:engine.HasExited) {
            Report-Exit
            Say "Restarting the engine"
            Start-Engine
        }
    }
} finally {
    Stop-Desktop
    Stop-Engine
}
