@echo off
rem Soak test: runs the engine for 72 hours (or as asked) against five fake LightNodes and writes a report.
rem   soak.cmd                 72 hours
rem   soak.cmd --hours 24      another length (or --minutes 15 for a quick check)
rem Results go to soak-results\<date-time>\report.md. See tools\soak.
cd /d "%~dp0"
cargo build --release -p helioma-engine -p helioma-soak || (pause & exit /b 1)
target\release\helioma-soak.exe %*
pause
