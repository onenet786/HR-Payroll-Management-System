@echo off
rem HR & Payroll - test the installed Fingerprint Bridge. Right-click -> Run as administrator.
setlocal
cd /d "%~dp0"
net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo  Please right-click Test-Bridge.cmd and choose "Run as administrator".
  echo.
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Setup-Bridge.ps1" -Test
echo.
pause
