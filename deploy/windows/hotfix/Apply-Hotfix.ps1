# HR & Payroll hotfix __VERSION__ - brings an installed HR & Payroll server up to __VERSION__ without the full
# setup package (no database changes). What it contains is listed in CHANGES.txt next to this script.
#
# Use: right-click Apply-Hotfix.cmd -> Run as administrator. It
#   1. finds the install and the running version folder from <InstallDir>\config\release.json,
#   2. keeps each old file as <file>.before-hotfix-<date-time>,
#   3. copies the new files, restarts "HR Payroll Application" and checks that it answers; if not, puts all back.
# Undo: copy the <file>.before-hotfix-<date-time> copies back and restart the service.
param([string]$InstallDir = 'C:\HRPayroll')
$ErrorActionPreference = 'Stop'

function Fail($msg) { Write-Host ''; Write-Host "ERROR: $msg" -ForegroundColor Red; exit 1 }

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Fail 'Run this as administrator (right-click Apply-Hotfix.cmd -> Run as administrator).' }

# Files in this kit: app\... goes into the running version folder, tools\... into <InstallDir>\tools.
$kitApp = Join-Path $PSScriptRoot 'app'
$kitTools = Join-Path $PSScriptRoot 'tools'
if (-not (Test-Path (Join-Path $kitApp 'server.cjs'))) { Fail 'app\server.cjs is missing next to this script. Extract the whole zip.' }

# Find the install: the given folder, then where the "HR Payroll Application" service runs from
# (<install>\service\HRPayrollApp.exe), then \HRPayroll on every local drive.
function Clean-Folder([string]$p) { return ($p -replace '["''()\[\]]', '').Trim().TrimEnd('\') }
$candidates = @(Clean-Folder $InstallDir)
try {
  $svc = Get-CimInstance Win32_Service -Filter "Name='HRPayrollApp'" -ErrorAction Stop
  if ($svc -and $svc.PathName -match '^"?(.+?\.exe)') { $candidates += (Split-Path -Parent (Split-Path -Parent $Matches[1])) }
} catch { }
try { foreach ($d in (Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' -ErrorAction Stop)) { $candidates += "$($d.DeviceID)\HRPayroll" } } catch { }
$found = $candidates | Where-Object { $_ -and (Test-Path (Join-Path $_ 'config\release.json')) } | Select-Object -First 1
while (-not $found) {
  $typed = Clean-Folder (Read-Host "HR & Payroll was not found. Type the program folder, for example D:\HRPayroll (Enter = cancel)")
  if (-not $typed) { Fail 'Cancelled. The program folder is the one that contains config\release.json.' }
  if (Test-Path (Join-Path $typed 'config\release.json')) { $found = $typed } else { Write-Host "    No config\release.json in $typed - try again." -ForegroundColor Yellow }
}
$InstallDir = $found
Write-Host "==> Program folder: $InstallDir"
$release = Get-Content (Join-Path $InstallDir 'config\release.json') -Raw | ConvertFrom-Json
if (-not (Test-Path (Join-Path $release.releasePath 'server.cjs'))) { Fail "The running version has no server.cjs: $($release.releasePath)" }
Write-Host "==> Running version: $($release.release)"
Write-Host "    Folder: $($release.releasePath)"

# Pair every kit file with its place in the install. A file the install does not have is skipped (never created),
# except tools\ (scripts), the web app's dist\ folder (its built files get new names on every build) and new
# server\ modules that the updated server files load.
# dist\index.html is copied last, so the browser only asks for the new files once they are all in place.
$plan = @()
$kitFiles = @(Get-ChildItem $kitApp -Recurse -File | Sort-Object { if ($_.Name -eq 'index.html') { 1 } else { 0 } })
foreach ($f in $kitFiles) {
  $rel = $f.FullName.Substring($kitApp.Length + 1)
  $dest = Join-Path $release.releasePath $rel
  if (-not (Test-Path $dest) -and $rel -notlike 'dist\*' -and $rel -notlike 'server\*') { Write-Host "    skipped (not in this version): $rel" -ForegroundColor Yellow; continue }
  $plan += [pscustomobject]@{ Source = $f.FullName; Target = $dest; Name = $rel }
}
if (Test-Path $kitTools) {
  foreach ($f in Get-ChildItem $kitTools -File) {
    $plan += [pscustomobject]@{ Source = $f.FullName; Target = (Join-Path (Join-Path $InstallDir 'tools') $f.Name); Name = "tools\$($f.Name)" }
  }
}
$changed = @($plan | Where-Object { -not (Test-Path $_.Target) -or (Get-FileHash $_.Target).Hash -ne (Get-FileHash $_.Source).Hash })
if (-not $changed.Count) { Write-Host 'OK  This version of the hotfix is already applied. Nothing to do.' -ForegroundColor Green; exit 0 }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$done = @()
foreach ($p in $changed) {
  $backup = if (Test-Path $p.Target) { "$($p.Target).before-hotfix-$stamp" } else { $null }
  if ($backup) { Copy-Item $p.Target $backup -Force }
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $p.Target) | Out-Null
  Copy-Item $p.Source $p.Target -Force
  $done += [pscustomobject]@{ Target = $p.Target; Backup = $backup }
  if ($p.Name -notlike 'dist\assets\*') { Write-Host "OK  $($p.Name) $(if ($backup) { 'replaced (old copy kept)' } else { 'added' })" -ForegroundColor Green }
}
function Undo-Files { foreach ($d in $done) { if ($d.Backup) { Copy-Item $d.Backup $d.Target -Force } else { Remove-Item $d.Target -Force -ErrorAction SilentlyContinue } } }

$newAssets = @($changed | Where-Object { $_.Name -like 'dist\assets\*' }).Count
if ($newAssets) { Write-Host "OK  web app: $newAssets new file(s) in dist\assets" -ForegroundColor Green }
$appFilesChanged = @($changed | Where-Object { $_.Name -notlike 'tools\*' }).Count
if (-not $appFilesChanged) { Write-Host ''; Write-Host 'OK  Only the tools were updated; the application was not restarted.' -ForegroundColor Green; exit 0 }

Write-Host '==> Restarting the HR Payroll Application service'
Restart-Service HRPayrollApp
$port = 8080
$envFile = Join-Path $InstallDir 'config\.env'
if (Test-Path $envFile) { $m = Select-String -Path $envFile -Pattern '^\s*PORT\s*=\s*(\d+)' | Select-Object -First 1; if ($m) { $port = [int]$m.Matches[0].Groups[1].Value } }
$ok = $false
for ($i = 0; $i -lt 30 -and -not $ok; $i++) {
  Start-Sleep -Seconds 2
  # Any HTTP answer counts (with HTTPS on, this port answers with a redirect); no answer = not started.
  try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', $port); $w = $c.GetStream(); $q = [Text.Encoding]::ASCII.GetBytes("GET /api/health HTTP/1.0`r`nHost: 127.0.0.1`r`n`r`n"); $w.Write($q, 0, $q.Length); $w.ReadTimeout = 5000; $buf = New-Object byte[] 12; if ($w.Read($buf, 0, 12) -gt 0 -and [Text.Encoding]::ASCII.GetString($buf) -like 'HTTP/1.*') { $ok = $true }; $c.Close() } catch { }
}
if (-not $ok) {
  Write-Host '!! The application did not answer. Putting the old files back.' -ForegroundColor Yellow
  Undo-Files
  Restart-Service HRPayrollApp
  Fail 'Hotfix rolled back. Send the logs folder (HRPayrollData\logs) to OneNet support.'
}
Write-Host ''
Write-Host "OK  Hotfix applied. The application answers on port $port." -ForegroundColor Green
Write-Host '    Open the app in the browser and press Ctrl+F5 once.'
