@echo off
rem HR & Payroll - Fingerprint Bridge setup. Right-click -> Run as administrator, on each PC with a fingerprint reader.
setlocal
cd /d "%~dp0"
net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo  Please right-click Setup-Bridge.cmd and choose "Run as administrator".
  echo.
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Setup-Bridge.ps1" %*
echo.
pause
