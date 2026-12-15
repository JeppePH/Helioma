@echo off
rem Updates this copy of Helioma from GitHub and rebuilds it. See update.ps1.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update.ps1" %*
