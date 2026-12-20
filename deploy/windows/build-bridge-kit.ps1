# Builds the numbered fingerprint bridge kit for HR PCs:
#   deploy\windows\dist\HRPayroll-Fingerprint-Bridge-<number>.zip
#
# Every run raises the last part of deploy\windows\fingerprint-bridge\VERSION.txt by one (1.0.4 -> 1.0.5), puts
# that file in the kit, and names the zip after it. Setup-Bridge.cmd and Test-Bridge.cmd show the number, and it is
# kept in C:\HRPayroll-Bridge\VERSION.txt, so any PC can be matched to the zip it was installed from.
# Commit VERSION.txt after a build so the next kit gets the next number.
#
#   powershell -ExecutionPolicy Bypass -File deploy\windows\build-bridge-kit.ps1           next number
#   powershell -ExecutionPolicy Bypass -File deploy\windows\build-bridge-kit.ps1 -Version 1.1.0
#
# Build the bridge itself first when Program.cs changed: tools\uru4500-bridge\build.bat
param([string]$Version = '')
$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$kitSrc = Join-Path $PSScriptRoot 'fingerprint-bridge'
$binSrc = Join-Path $root 'tools\uru4500-bridge\bin'
$vcredist = Join-Path $PSScriptRoot '.cache\vc_redist.x64.exe'
$dist = Join-Path $PSScriptRoot 'dist'
$versionFile = Join-Path $kitSrc 'VERSION.txt'

foreach ($f in 'URU4500Bridge.exe', 'DPUruNet.dll', 'dpfj.dll', 'dpfpdd.dll', 'dpfr7.dll', 'dpfr6.dll', 'sgfplib.dll', 'sgwsqlib.dll') {
  if (-not (Test-Path (Join-Path $binSrc $f))) { throw "tools\uru4500-bridge\bin\$f is missing. Run tools\uru4500-bridge\build.bat first." }
}
if (-not (Test-Path $vcredist)) { throw "Missing $vcredist (the Windows package build downloads it)." }

if (-not $Version) {
  $current = if (Test-Path $versionFile) { (Get-Content $versionFile -TotalCount 1).Trim() } else { '1.0.0' }
  if ($current -notmatch '^(\d+)\.(\d+)\.(\d+)$') { throw "VERSION.txt holds '$current'; expected a number like 1.0.4." }
  $Version = '{0}.{1}.{2}' -f $Matches[1], $Matches[2], ([int]$Matches[3] + 1)
}
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version '$Version' must look like 1.0.5." }

$zip = Join-Path $dist "HRPayroll-Fingerprint-Bridge-$Version.zip"
if (Test-Path $zip) { throw "$zip already exists. Pick another -Version." }

$stage = Join-Path $env:TEMP "HRPayroll-Fingerprint-Bridge-$Version"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force (Join-Path $stage 'bin'), (Join-Path $stage 'vcredist'), $dist | Out-Null

# Bridge files, without what a test run on this PC leaves behind.
Get-ChildItem $binSrc -File | Where-Object { $_.Name -notin 'bridge.log', 'allowed-origins.txt' } |
  Copy-Item -Destination (Join-Path $stage 'bin')
Copy-Item $vcredist (Join-Path $stage 'vcredist')
Get-ChildItem $kitSrc -File | Where-Object { $_.Name -ne 'VERSION.txt' } | Copy-Item -Destination $stage
Set-Content -Path (Join-Path $stage 'VERSION.txt') -Value $Version -Encoding ascii

Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip
Remove-Item $stage -Recurse -Force
Set-Content -Path $versionFile -Value $Version -Encoding ascii

$size = [math]::Round((Get-Item $zip).Length / 1MB, 1)
Write-Host "OK  $zip ($size MB)" -ForegroundColor Green
Write-Host "    VERSION.txt is now ${Version}: commit it so the next kit gets the next number."
