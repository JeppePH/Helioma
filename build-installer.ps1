<#
.SYNOPSIS
  Build the Helioma installer for Windows: the desktop app (window + tray + watchdog), the engine and the UI
  in one setup .exe (NSIS, installs for the current user, no admin rights needed).

.EXAMPLE
  .\build-installer.cmd

  Needs what dev.cmd needs (Rust, Node). The Tauri command line tool is fetched with npx the first time.
  The installer ends up in desktop\target\release\bundle\nsis\.
#>
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot

function Say($msg) { Write-Host "[installer $(Get-Date -Format HH:mm:ss)] $msg" -ForegroundColor Cyan }
function Check($what) { if ($LASTEXITCODE -ne 0) { Say "$what failed"; exit 1 } }

Say "Building the engine (release)"
cargo build --release -p helioma-engine | Out-Host
Check "Engine build"

Say "Building the UI"
Push-Location ui
if (-not (Test-Path node_modules)) { npm.cmd ci | Out-Host; Check "npm ci" }
npm.cmd run build | Out-Host
Check "UI build"
Pop-Location

# Tauri ships the engine next to the app; it wants the file named with the Rust target triple.
$triple = ((rustc -vV | Select-String "^host:").ToString() -split " ")[1].Trim()
New-Item -ItemType Directory -Force desktop\binaries | Out-Null
Copy-Item target\release\helioma-engine.exe "desktop\binaries\helioma-engine-$triple.exe" -Force

Say "Building the desktop app and the installer (the first time takes several minutes)"
Push-Location desktop
npx.cmd --yes "@tauri-apps/cli@^2" build --config tauri.bundle.json | Out-Host
$code = $LASTEXITCODE
Pop-Location
if ($code -ne 0) { Say "Desktop build failed"; exit 1 }

$setup = Get-ChildItem desktop\target\release\bundle\nsis\*.exe | Sort-Object LastWriteTime | Select-Object -Last 1
Say "Installer: $($setup.FullName)"
Say "Run it, then start Helioma from the Start menu; it keeps running in the tray next to the clock (Start at login is an option in the tray menu, off by default)."
