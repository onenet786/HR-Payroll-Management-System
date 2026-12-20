@echo off
rem HR & Payroll - remove the Fingerprint Bridge from this PC. Right-click -> Run as administrator.
setlocal
net session >nul 2>&1
if errorlevel 1 (
  echo  Please right-click Uninstall-Bridge.cmd and choose "Run as administrator".
  pause
  exit /b 1
)
taskkill /IM URU4500Bridge.exe /F >nul 2>&1
reg delete "HKLM\Software\Microsoft\Windows\CurrentVersion\Run" /v URU4500Bridge /f >nul 2>&1
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v URU4500Bridge /f >nul 2>&1
sc stop URU4500Bridge >nul 2>&1
sc delete URU4500Bridge >nul 2>&1
cd /d "%TEMP%"
rmdir /s /q "C:\HRPayroll-Bridge"
echo Fingerprint Bridge removed from this PC.
pause
