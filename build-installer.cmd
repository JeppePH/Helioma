@echo off
rem Builds the Windows installer (Helioma_x.y.z_x64-setup.exe). See build-installer.ps1.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-installer.ps1" %*
