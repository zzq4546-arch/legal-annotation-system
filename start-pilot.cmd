@echo off
cd /d "%~dp0"
pwsh.exe -NoProfile -File scripts\pilot.ps1
if errorlevel 1 pause
