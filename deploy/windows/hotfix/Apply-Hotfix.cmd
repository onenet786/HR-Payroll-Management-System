@echo off
rem HR & Payroll hotfix: right-click -> Run as administrator.
setlocal
cd /d "%~dp0"
net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo  Please right-click Apply-Hotfix.cmd and choose "Run as administrator".
  echo.
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Apply-Hotfix.ps1" %*
echo.
pause
