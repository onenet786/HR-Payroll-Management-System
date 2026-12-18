<#
.SYNOPSIS
  Installs HR & Payroll on Windows Server 2019/2022 with its own embedded PostgreSQL database.

.DESCRIPTION
  Everything comes from this package; the server needs no internet access:
    - "HR Payroll Database"     PostgreSQL 16 engine as a Windows service, listening only on this server (localhost)
    - "HR Payroll Application"  Node.js application as a Windows service (WinSW), starts after the database,
                                restarts automatically if it stops
    - "HR Payroll Nightly Backup" scheduled task: encrypted backup, optional copy to a network share
    - Windows Firewall rule for the application port(s) (Domain and Private networks only)

  Run from an elevated PowerShell (or right-click Setup.cmd -> Run as administrator).
  Unattended: -ConfigFile setup.config.psd1 (see setup.config.example.psd1).
  -Portable is a test mode for a PC without administrator rights: no services, firewall rule or scheduled task;
  the database and app are started as normal processes.
#>
[CmdletBinding()]
param(
  [string]$ConfigFile = '',
  [string]$InstallDir = '',
  [string]$DataDir = '',
  [string]$CompanyName = '',
  [string]$AdminName = '',
  [string]$AdminEmail = '',
  [string]$AdminPassword = '',
  [ValidateSet('', 'full', 'lite')][string]$Edition = '',
  [string]$PublicUrl = '',
  [int]$AppPort = 0,
  [int]$DbPort = 0,
  [switch]$Portable
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$packageRoot = Split-Path -Parent $here
$payload = Join-Path $packageRoot 'payload'
$logFile = Join-Path $env:TEMP ("hrpayroll-setup-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
Start-Transcript -Path $logFile -Append | Out-Null

function Step($text) { Write-Host ''; Write-Host "==> $text" -ForegroundColor Cyan }
function Info($text) { Write-Host "    $text" }
function Fail($text) { Write-Host ''; Write-Host "SETUP FAILED: $text" -ForegroundColor Red; Write-Host "Log: $logFile"; Stop-Transcript | Out-Null; exit 1 }
function RandomBase64([int]$bytes = 32) { $b = New-Object byte[] $bytes; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) }
function RandomPassword([int]$bytes = 24) { (RandomBase64 $bytes).Replace('+', 'A').Replace('/', 'b').TrimEnd('=') }
function PortFree([int]$port) {
  try { $l = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Any, $port); $l.Start(); $l.Stop(); return $true } catch { return $false }
}
function FirstFreePort([int]$start) { $p = $start; while (-not (PortFree $p)) { $p++ }; return $p }
# Runs a program and echoes its output (stdout + stderr) as Info lines, so it also lands in the setup log.
# -Quiet hides the output unless the program fails. Run returns nothing: '| Out-Null' would not hide anything,
# because the lines are written with Write-Host, not to the pipeline.
function Run([string]$exe, [string[]]$arguments, [string]$workDir = $null, [hashtable]$envVars = @{}, [switch]$Quiet) {
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = $exe
  $psi.Arguments = ($arguments | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
  $psi.UseShellExecute = $false; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.CreateNoWindow = $true
  $psi.StandardOutputEncoding = [Text.Encoding]::UTF8; $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
  if ($workDir) { $psi.WorkingDirectory = $workDir }
  foreach ($k in $envVars.Keys) { $psi.EnvironmentVariables[$k] = [string]$envVars[$k] }
  $p = [Diagnostics.Process]::Start($psi)
  $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync()
  $p.WaitForExit()
  $text = ($out.Result + $err.Result).Trim()
  if ($text -and (-not $Quiet -or $p.ExitCode -ne 0)) { $text -split "`n" | ForEach-Object { Info $_.TrimEnd() } }
  if ($p.ExitCode -ne 0) { throw "$([IO.Path]::GetFileName($exe)) failed (exit $($p.ExitCode))." }
}
# UTF-8 without BOM (Windows PowerShell 5.1's -Encoding UTF8 adds one, which Node and dotenv do not expect).
function WriteUtf8([string]$file, [string]$text) { [IO.File]::WriteAllText($file, $text, (New-Object Text.UTF8Encoding($false))) }
function Ask([string]$label, [string]$default = '') {
  $suffix = if ($default) { " [$default]" } else { '' }
  $answer = Read-Host "$label$suffix"
  if ([string]::IsNullOrWhiteSpace($answer)) { return $default } else { return $answer.Trim() }
}

# -- Configuration ------------------------------------------------------------
$cfg = @{}
if ($ConfigFile) {
  if (-not (Test-Path $ConfigFile)) { Fail "Config file not found: $ConfigFile" }
  $cfg = Import-PowerShellDataFile -Path $ConfigFile
}
function Pick($param, $key, $default) { if ($param) { return $param } elseif ($cfg.ContainsKey($key) -and $cfg[$key]) { return $cfg[$key] } else { return $default } }
$unattended = [bool]$ConfigFile

$installDirGiven = [bool]($InstallDir -or $cfg['InstallDir'])
$dataDirGiven = [bool]($DataDir -or $cfg['DataDir'])
$InstallDir = Pick $InstallDir 'InstallDir' 'C:\HRPayroll'
$DataDir = Pick $DataDir 'DataDir' 'C:\HRPayrollData'
$Edition = Pick $Edition 'Edition' ''
$CompanyName = Pick $CompanyName 'CompanyName' ''
$AdminName = Pick $AdminName 'AdminName' 'Administrator'
$AdminEmail = Pick $AdminEmail 'AdminEmail' ''
$AdminPassword = Pick $AdminPassword 'AdminPassword' ''
$PublicUrl = Pick $PublicUrl 'PublicUrl' ''
$AppPort = [int](Pick $AppPort 'AppPort' 8080)
$DbPort = [int](Pick $DbPort 'DbPort' 5433)
$httpsPfx = Pick '' 'HttpsPfxPath' ''
$httpsPfxPass = Pick '' 'HttpsPfxPassphrase' ''
$httpsCert = Pick '' 'HttpsCertPath' ''
$httpsKey = Pick '' 'HttpsKeyPath' ''
$httpsPort = [int](Pick 0 'HttpsPort' 443)
$backupTime = Pick '' 'BackupTime' '01:30'
$backupCopyTo = Pick '' 'BackupCopyTo' ''
$clientDataImport = if ($cfg.ContainsKey('EnableDataImport')) { [bool]$cfg['EnableDataImport'] } else { $true }
$smtp = @{ Host = (Pick '' 'SmtpHost' ''); Port = (Pick '' 'SmtpPort' '587'); User = (Pick '' 'SmtpUser' ''); Pass = (Pick '' 'SmtpPass' ''); From = (Pick '' 'SmtpFrom' '') }

$version = [string](Get-Content (Join-Path $payload 'app\VERSION') -ErrorAction SilentlyContinue | Select-Object -First 1)  # plain text, not a PS object (it is written to JSON)
if ($version) { $version = $version.Trim() }
if (-not $version) { Fail 'The package is incomplete (payload\app\VERSION missing). Extract the whole zip and run Setup.cmd from it.' }

Write-Host ''
Write-Host "HR & Payroll - Windows Server setup  (version $version)" -ForegroundColor Green
if ($Portable) { Write-Host '(portable test mode: no services, firewall rule or scheduled task)' -ForegroundColor Yellow }

# -- Already installed? -------------------------------------------------------
# An existing installation is updated (safety backup first, automatic switch back if the new version fails), never
# installed over.
. (Join-Path $here 'hrpayroll-common.ps1')
if (-not $Portable) {
  $existing = $null
  try { $existing = Get-HRInstall $(if ($installDirGiven) { $InstallDir } else { '' }) } catch { $existing = $null }
  if ($existing) {
    $existingDir = Split-Path -Parent $existing.configDir
    Write-Host ''
    Write-Host "    HR & Payroll $($existing.release) is already installed in $existingDir." -ForegroundColor Yellow
    if ($existing.release -eq $version) {
      Write-Host '    This version is already installed: nothing to do.'
      Write-Host "    Check it with: powershell -ExecutionPolicy Bypass -File `"$existingDir\tools\hrpayroll-status.ps1`""
      Stop-Transcript | Out-Null; exit 0
    }
    if ($unattended) { Fail "HR & Payroll is already installed in $existingDir. To update it, run Update.cmd from this package." }
    if ((Ask "Update it to $version now? It takes a safety backup first and switches back by itself if the new version fails. (Y/N)" 'Y') -notmatch '^[Yy]') { Write-Host 'Cancelled. Nothing was changed.'; Stop-Transcript | Out-Null; exit 1 }
    Stop-Transcript | Out-Null
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'Update-HRPayroll.ps1') -InstallDir $existingDir
    exit $LASTEXITCODE
  }
}

# -- Drives and folders -------------------------------------------------------
# Local fixed disks only (DriveType 3): network drives and USB sticks are not suitable for a database.
function Get-FixedDrives { @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Sort-Object DeviceID) }
function Show-Drives {
  Write-Host ''
  Write-Host '    Disks on this server:'
  foreach ($d in Get-FixedDrives) {
    $label = if ($d.VolumeName) { $d.VolumeName } else { '' }
    Write-Host ("      {0}   {1,8:N1} GB free of {2,8:N1} GB   {3}" -f $d.DeviceID, ($d.FreeSpace / 1GB), ($d.Size / 1GB), $label)
  }
  Write-Host ''
}
# Suggested data disk: the non-system fixed disk with the most free space (at least 10 GB), else the system disk.
function Get-SuggestedDataDrive {
  $system = $env:SystemDrive.ToUpper()
  $best = Get-FixedDrives | Where-Object { $_.DeviceID.ToUpper() -ne $system -and $_.FreeSpace -ge 10GB } | Sort-Object FreeSpace -Descending | Select-Object -First 1
  if ($best) { return $best.DeviceID } else { return $system }
}
# Returns $null when the folder is acceptable, otherwise the reason.
function Test-FolderChoice([string]$folder) {
  if ($folder -match '^[A-Za-z]:\\?$') { return 'Choose a folder, not the root of a drive (e.g. D:\HRPayrollData).' }
  if ($folder -notmatch '^[A-Za-z]:\\[^<>:"/|?*]+$') { return 'Use a full local path such as D:\HRPayrollData (no network paths).' }
  $drive = $folder.Substring(0, 2).ToUpper()
  if (-not (Get-FixedDrives | Where-Object { $_.DeviceID.ToUpper() -eq $drive })) { return "$drive is not a local fixed disk on this server." }
  return $null
}
function Ask-Folder([string]$label, [string]$default) {
  while ($true) {
    $answer = Ask $label $default
    # A bare drive letter ("D" or "D:") means the default folder name on that drive.
    if ($answer -match '^[A-Za-z]:?\\?$') { $answer = $answer.Substring(0, 1).ToUpper() + ':' + $default.Substring(2) }
    $reason = Test-FolderChoice $answer
    if (-not $reason) { return $answer.TrimEnd('\') }
    Write-Host "    $reason" -ForegroundColor Yellow
  }
}

if (-not $unattended) {
  if (-not $CompanyName) { $CompanyName = Ask 'Company name' }
  if (-not $AdminEmail) { $AdminEmail = Ask 'Administrator email (sign-in)' }
  if (-not $AdminName -or $AdminName -eq 'Administrator') { $AdminName = Ask 'Administrator name' 'Administrator' }
  if (-not $Edition) { $Edition = Ask 'Edition: full (FBR, EOBI, PF...) or lite (small business)' 'full' }
  if (-not $PublicUrl) { $PublicUrl = Ask 'Address users will open (e.g. https://hr.company.com), empty = http://<this server>' '' }
  if (-not $installDirGiven -or -not $dataDirGiven) {
    Show-Drives
    Write-Host '    Type a folder, or just a drive letter (e.g. D) to use the suggested folder name on that drive.'
  }
  if (-not $installDirGiven) { $InstallDir = Ask-Folder 'Program folder (application, database engine, settings, about 250 MB)' 'C:\HRPayroll' }
  if (-not $dataDirGiven) {
    $suggested = (Get-SuggestedDataDrive) + '\HRPayrollData'
    $DataDir = Ask-Folder 'Data folder (database, documents, backups, logs; grows over time)' $suggested
  }
  Write-Host ''
  Write-Host '    Ready to install:' -ForegroundColor Cyan
  Write-Host "      Company        $CompanyName ($Edition edition)"
  Write-Host "      Administrator  $AdminEmail"
  Write-Host "      Program        $InstallDir"
  Write-Host "      Data           $DataDir"
  if ((Ask 'Install now? (Y/N)' 'Y') -notmatch '^[Yy]') { Write-Host 'Cancelled. Nothing was changed.'; Stop-Transcript | Out-Null; exit 1 }
} else {
  foreach ($pair in @(@('InstallDir', $InstallDir), @('DataDir', $DataDir))) {
    $reason = Test-FolderChoice $pair[1]
    if ($reason) { Fail "$($pair[0]) '$($pair[1])': $reason" }
  }
  $InstallDir = $InstallDir.TrimEnd('\'); $DataDir = $DataDir.TrimEnd('\')
}
if (-not $Edition) { $Edition = 'full' }
if (-not $CompanyName) { Fail 'Company name is required.' }
if ($AdminEmail -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$') { Fail 'A valid administrator email is required.' }
$generatedPassword = $false
if (-not $AdminPassword) { $AdminPassword = (RandomPassword 12) + '-7'; $generatedPassword = $true }
if ($AdminPassword.Length -lt 12) { Fail 'The administrator password must have at least 12 characters.' }
$vendorPassword = RandomPassword 15
$useHttps = [bool]($httpsPfx -or ($httpsCert -and $httpsKey))

# -- Checks -------------------------------------------------------------------
# Every check prints [ OK ], or says what is wrong and offers a safe fix. Unattended (-ConfigFile) the safe fixes
# are applied by themselves. Nothing that could hold real data is ever deleted.
Step 'Checking this server'
function Ok($text) { Write-Host "    [ OK ] $text" -ForegroundColor Green }
function Warn($text) { Write-Host "    [ !! ] $text" -ForegroundColor Yellow }
function Confirm-Fix([string]$question, [bool]$default = $true) {
  if ($unattended) { return $default }
  return ((Ask "           $question (Y/N)" $(if ($default) { 'Y' } else { 'N' })) -match '^[Yy]')
}
function Stop-Setup([string]$text) { Write-Host ''; Write-Host "    $text" -ForegroundColor Yellow; Write-Host 'Setup stopped.'; Stop-Transcript | Out-Null; exit 1 }
function Test-InInstallDir([string]$path) { return [bool]($path -and $path.IndexOf("$InstallDir\", [StringComparison]::OrdinalIgnoreCase) -ge 0) }
function Get-PortOwner([int]$port) {
  try {
    $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop | Select-Object -First 1
    $proc = Get-Process -Id $conn.OwningProcess -ErrorAction Stop
    return "$($proc.ProcessName) (process $($proc.Id))"
  } catch { return 'another program' }
}

# Windows, rights, package
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $Portable -and -not $isAdmin) { Fail 'Run setup as Administrator (right-click Setup.cmd -> Run as administrator).' }
$osInfo = Get-CimInstance Win32_OperatingSystem
if (-not [Environment]::Is64BitOperatingSystem) { Fail 'HR & Payroll needs 64-bit Windows.' }
if ([int]$osInfo.BuildNumber -lt 17763) { Fail "Windows $($osInfo.Caption) is too old: Windows Server 2019 / Windows 10 (1809) or newer is needed." }
if ($PSVersionTable.PSVersion.Major -lt 5) { Fail 'Windows PowerShell 5.1 is needed.' }
Ok "Windows: $($osInfo.Caption) (64-bit)$(if ($isAdmin) { ', running as administrator' })"
foreach ($required in @('app\server.cjs', 'runtime\node\node.exe', 'runtime\pgsql\bin\postgres.exe', 'runtime\winsw\WinSW-x64.exe')) {
  if (-not (Test-Path (Join-Path $payload $required))) { Fail "The package is incomplete: payload\$required is missing. Extract the whole zip again." }
}
Ok "Package $version complete"
if (Test-Path (Join-Path $InstallDir 'config\install.json')) { Fail "HR & Payroll is already installed in $InstallDir. To update it, run Update.cmd from this package." }
$rebootPending = (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') -or (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired')
if ($rebootPending) {
  Warn 'Windows is waiting for a restart (updates). Restarting first is safer.'
  if (-not (Confirm-Fix 'Continue without restarting?' $true)) { Stop-Setup 'Restart the server, then run Setup.cmd again.' }
} else { Ok 'No Windows restart pending' }

# Drives: the database needs file permissions (NTFS or ReFS): on exFAT/FAT32 anyone could read the database and
# backups, and the database service cannot be given its own rights.
foreach ($folder in @($InstallDir, $DataDir)) {
  try { $fs = ([IO.DriveInfo]::new((Split-Path -Qualifier $folder))).DriveFormat } catch { $fs = '' }
  if ($fs -and $fs -notin @('NTFS', 'ReFS')) { Fail "Drive $(Split-Path -Qualifier $folder) uses $fs. HR & Payroll needs an NTFS drive: choose a folder on another drive (e.g. C:), or format this drive as NTFS." }
}
$drive = (Split-Path -Qualifier $DataDir).TrimEnd(':')
$freeGb = [math]::Round((Get-PSDrive $drive).Free / 1GB, 1)
if ($freeGb -lt 5) { Fail "At least 5 GB free on ${drive}: is needed for the database, documents and backups (free: $freeGb GB)." }
Ok "Drives: NTFS, $freeGb GB free on ${drive}:"

# Another installation, or what an unfinished setup left behind. A setup that stopped half-way leaves a marker next
# to its new, still empty database; only such a database is removed. Anything that belongs to another folder stops
# setup instead of being touched.
$setupMarker = Join-Path $DataDir 'setup-incomplete.txt'
$leftovers = New-Object Collections.Generic.List[string]
$svcLeft = @(); $taskLeft = $null; $fwLeft = @(); $pgDataLeft = $false
if (-not $Portable) {
  foreach ($svcName in @('HRPayrollApp', 'HRPayrollDB')) {
    $svc = Get-CimInstance Win32_Service -Filter "Name='$svcName'" -ErrorAction SilentlyContinue
    if (-not $svc) { continue }
    if (-not (Test-InInstallDir $svc.PathName)) { Fail "Another HR & Payroll installation is registered on this server (service $svcName -> $($svc.PathName)). To update it, run Update.cmd; to replace it, run its tools\Uninstall-HRPayroll.ps1 first." }
    $svcLeft += $svcName; $leftovers.Add("service `"$($svc.DisplayName)`" ($($svc.State))")
  }
  $taskLeft = Get-ScheduledTask -TaskName 'HR Payroll Nightly Backup' -ErrorAction SilentlyContinue
  if ($taskLeft) {
    if (-not (Test-InInstallDir (($taskLeft.Actions | ForEach-Object { $_.Arguments }) -join ' '))) { Fail 'Another HR & Payroll installation has a backup task on this server ("HR Payroll Nightly Backup"). Uninstall it first.' }
    $leftovers.Add('scheduled task "HR Payroll Nightly Backup"')
  }
  $fwLeft = @(Get-NetFirewallRule -Group 'HR Payroll' -ErrorAction SilentlyContinue)
  if ($fwLeft) { $leftovers.Add("firewall rule(s): $(($fwLeft | ForEach-Object { $_.DisplayName }) -join ', ')") }
}
$procLeft = @(Get-Process node, postgres -ErrorAction SilentlyContinue | Where-Object { Test-InInstallDir $_.Path })
if ($procLeft) { $leftovers.Add("$($procLeft.Count) running program(s) from $InstallDir ($((($procLeft | ForEach-Object { $_.ProcessName }) | Select-Object -Unique) -join ', '))") }
$pgDataDir = Join-Path $DataDir 'pgdata'
if (Test-Path (Join-Path $pgDataDir 'PG_VERSION')) {
  if (-not (Test-Path $setupMarker)) { Fail "$pgDataDir already holds a database that this setup did not create. It is never deleted automatically: choose another data folder, or move that folder away first if it is not needed." }
  $pgDataLeft = $true; $leftovers.Add("the unfinished, empty database in $pgDataDir")
} elseif (Test-Path $pgDataDir) {
  $pgDataLeft = $true; $leftovers.Add("an incomplete database folder $pgDataDir (no database in it)")
}
if ($leftovers.Count) {
  Warn 'An earlier setup attempt stopped half-way and left:'
  foreach ($item in $leftovers) { Write-Host "           - $item" }
  if (-not (Confirm-Fix 'Stop and remove these, then continue?' $true)) { Stop-Setup 'Nothing was removed. Remove them, then run Setup.cmd again.' }
  foreach ($svcName in $svcLeft) { Stop-Service $svcName -Force -ErrorAction SilentlyContinue; & sc.exe delete $svcName | Out-Null }
  foreach ($svcName in $svcLeft) {
    for ($try = 0; $try -lt 15 -and (Get-Service $svcName -ErrorAction SilentlyContinue); $try++) { Start-Sleep -Seconds 1 }
    if (Get-Service $svcName -ErrorAction SilentlyContinue) { Fail "Windows has not finished removing the old service $svcName. Close the Services window and Task Manager, or restart the server, then run Setup.cmd again." }
  }
  Get-Process node, postgres -ErrorAction SilentlyContinue | Where-Object { Test-InInstallDir $_.Path } | Stop-Process -Force -ErrorAction SilentlyContinue
  if ($taskLeft) { Unregister-ScheduledTask -TaskName 'HR Payroll Nightly Backup' -Confirm:$false -ErrorAction SilentlyContinue }
  if ($fwLeft) { $fwLeft | Remove-NetFirewallRule -ErrorAction SilentlyContinue }
  if ($pgDataLeft) {
    for ($try = 0; $try -lt 10 -and (Test-Path $pgDataDir); $try++) { Remove-Item $pgDataDir -Recurse -Force -ErrorAction SilentlyContinue; if (Test-Path $pgDataDir) { Start-Sleep -Seconds 1 } }
    if (Test-Path $pgDataDir) { Fail "Could not remove $pgDataDir. Restart the server and run Setup.cmd again." }
  }
  Remove-Item $setupMarker -Force -ErrorAction SilentlyContinue
  Ok 'Removed what the earlier attempt left'
} else { Ok 'No other or unfinished installation found' }

# Microsoft Visual C++ runtime: the database engine cannot start without it. Clean servers may lack it; the package
# carries Microsoft's installer (its signature is checked before it runs).
$system32 = if ([Environment]::Is64BitProcess) { "$env:SystemRoot\System32" } else { "$env:SystemRoot\Sysnative" }
function Get-MissingVcDlls { @('vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll') | Where-Object { -not (Test-Path (Join-Path $system32 $_)) } }
$vcMissing = @(Get-MissingVcDlls)
if ($vcMissing) {
  Warn "Microsoft Visual C++ runtime is missing ($($vcMissing -join ', ')); the database engine needs it."
  $vcRedist = Join-Path $payload 'runtime\vcredist\vc_redist.x64.exe'
  if (-not (Test-Path $vcRedist)) { Fail 'Install "Microsoft Visual C++ Redistributable 2015-2022 (x64)" from https://aka.ms/vs/17/release/vc_redist.x64.exe, then run Setup.cmd again.' }
  $signature = Get-AuthenticodeSignature -LiteralPath $vcRedist
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') { Fail 'The Visual C++ runtime in this package is not validly signed by Microsoft. Download the package again.' }
  if (-not (Confirm-Fix 'Install it now from this package (Microsoft installer)?' $true)) { Stop-Setup 'Install it, then run Setup.cmd again.' }
  $vc = Start-Process -FilePath $vcRedist -ArgumentList '/install', '/quiet', '/norestart' -Wait -PassThru
  if ($vc.ExitCode -notin @(0, 1638, 3010)) { Fail "The Visual C++ runtime did not install (exit code $($vc.ExitCode))." }
  if (@(Get-MissingVcDlls)) { Fail 'The Visual C++ runtime is still missing after installing it. Restart the server and run Setup.cmd again.' }
  Ok "Microsoft Visual C++ runtime installed$(if ($vc.ExitCode -eq 3010) { ' (Windows wants a restart some time later; setup can go on)' })"
} else { Ok 'Microsoft Visual C++ runtime present' }

# Windows services setup relies on
if (-not $Portable) {
  $scheduler = Get-Service Schedule -ErrorAction SilentlyContinue
  if (-not $scheduler -or $scheduler.Status -ne 'Running') { Fail 'The Windows "Task Scheduler" service is not running; the nightly backup needs it. Start it, then run Setup.cmd again.' }
  $firewall = Get-Service MpsSvc -ErrorAction SilentlyContinue
  if ($firewall -and $firewall.Status -eq 'Running') { Ok 'Task Scheduler and Windows Firewall running' }
  else { Warn 'Windows Firewall is off: other PCs can reach the application, but so can everything else on the network.' }
}

# Ports
if (-not (PortFree $DbPort)) { $DbPort = FirstFreePort ($DbPort + 1); Ok "Database port $DbPort (the usual one is taken)" } else { Ok "Database port $DbPort free" }
if ($useHttps) {
  foreach ($port in @($httpsPort, $AppPort)) { if (-not (PortFree $port)) { Fail "Port $port is used by $(Get-PortOwner $port). Free it, or set HttpsPort/AppPort to a free port." } }
  Ok "Ports $httpsPort (HTTPS) and $AppPort free"
} elseif (-not (PortFree $AppPort)) {
  $freePort = FirstFreePort ($AppPort + 1)
  Warn "Port $AppPort is used by $(Get-PortOwner $AppPort)."
  if ($unattended -or -not (Confirm-Fix "Use port $freePort for HR & Payroll instead?" $true)) { Fail "Port $AppPort is in use. Free it, or set AppPort to a free port." }
  $AppPort = $freePort
  Ok "Application port $AppPort"
} else { Ok "Application port $AppPort free" }

# Antivirus: a database folder that is scanned on every write is slow, and a scan can lock a database file.
if (-not $Portable -and (Get-Command Add-MpPreference -ErrorAction SilentlyContinue)) {
  $defender = $null
  try { $defender = Get-MpComputerStatus -ErrorAction Stop } catch { }
  if ($defender -and $defender.AntivirusEnabled) {
    $exclude = if ($unattended) { if ($cfg.ContainsKey('DefenderExclusion')) { [bool]$cfg['DefenderExclusion'] } else { $true } } else { Confirm-Fix "Microsoft Defender is on. Exclude the database folder ($pgDataDir) from scanning? Recommended for databases." $true }
    if ($exclude) {
      try { Add-MpPreference -ExclusionPath $pgDataDir -ErrorAction Stop; Ok "Defender: $pgDataDir excluded from scanning" }
      catch { Warn "Defender exclusion not set ($($_.Exception.Message)). Add it by hand if the database is slow." }
    } else { Ok 'Defender: database folder is scanned (no exclusion)' }
  }
}

# -- Files --------------------------------------------------------------------
Step "Copying files to $InstallDir"
$appDir = Join-Path $InstallDir "app\$version"
$configDir = Join-Path $InstallDir 'config'
$toolsDir = Join-Path $InstallDir 'tools'
$serviceDir = Join-Path $InstallDir 'service'
$nodeExe = Join-Path $InstallDir 'runtime\node\node.exe'
$pgBin = Join-Path $InstallDir 'runtime\pgsql\bin'
foreach ($d in @($appDir, $configDir, $toolsDir, $serviceDir, (Join-Path $InstallDir 'runtime'), $DataDir, "$DataDir\documents", "$DataDir\imports", "$DataDir\backups", "$DataDir\logs\app", "$DataDir\logs\postgresql")) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
& robocopy (Join-Path $payload 'app') $appDir /E /NFL /NDL /NJH /NJS /NP | Out-Null
& robocopy (Join-Path $payload 'runtime') (Join-Path $InstallDir 'runtime') /E /NFL /NDL /NJH /NJS /NP | Out-Null
Copy-Item (Join-Path $payload 'runtime\winsw\WinSW-x64.exe') (Join-Path $serviceDir 'HRPayrollApp.exe') -Force
foreach ($tool in @('hrpayroll-common.ps1', 'Update-HRPayroll.ps1', 'Uninstall-HRPayroll.ps1', 'hrpayroll-backup.ps1', 'hrpayroll-restore.ps1', 'hrpayroll-status.ps1', 'Reset-AdminPassword.ps1', 'Enable-Port80.ps1', 'Enable-Https.ps1')) { Copy-Item (Join-Path $here $tool) $toolsDir -Force }
Info "Application $version, Node.js $(& $nodeExe -v), PostgreSQL $((& (Join-Path $pgBin 'postgres.exe') --version) -replace 'postgres \(PostgreSQL\) ','')"

# -- Embedded database --------------------------------------------------------
Step 'Creating the embedded database'
$pgData = Join-Path $DataDir 'pgdata'
$superPassword = RandomPassword
$appDbPassword = RandomPassword
$pwFile = Join-Path $env:TEMP ("hrp-{0}.tmp" -f [guid]::NewGuid())
Set-Content -Path $pwFile -Value $superPassword -NoNewline -Encoding ASCII
try {
  Run (Join-Path $pgBin 'initdb.exe') @('-D', $pgData, '-U', 'postgres', '-A', 'scram-sha-256', "--pwfile=$pwFile", '-E', 'UTF8', '--locale=C') -Quiet
} finally { Remove-Item $pwFile -Force -ErrorAction SilentlyContinue }
Set-Content -Path $setupMarker -Encoding ASCII -Value 'HR & Payroll setup has not finished. Running setup again removes the unfinished database in pgdata.'
$dbStartedAt = Get-Date
# Why the database did not start: the service writes its startup errors to the Windows Application event log,
# later ones go to its log folder.
function Show-DbStartError {
  $events = @()
  try { $events += @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'PostgreSQL'; StartTime = $dbStartedAt } -MaxEvents 8 -ErrorAction Stop) } catch { }
  try { $events += @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Service Control Manager'; StartTime = $dbStartedAt } -MaxEvents 20 -ErrorAction Stop | Where-Object { $_.Message -match 'HR Payroll Database' } | Select-Object -First 3) } catch { }
  foreach ($e in $events) {
    $text = if ($e.Message) { $e.Message } else { ($e.Properties | ForEach-Object { $_.Value }) -join ' ' }
    Write-Host "    [$($e.TimeCreated.ToString('HH:mm:ss')) $($e.ProviderName)] $($text.Trim())" -ForegroundColor Yellow
  }
  foreach ($pgLogFile in (Get-ChildItem "$DataDir\logs\postgresql" -Filter '*.log' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1)) {
    Write-Host "    --- last lines of $($pgLogFile.Name) ---" -ForegroundColor Yellow
    Get-Content $pgLogFile.FullName -Tail 15 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "    $_" }
  }
  if (-not $events) { Write-Host '    (No message from the database in the event log.)' -ForegroundColor Yellow }
  Write-Host '    Fix the cause and run Setup.cmd again; the unfinished attempt is removed automatically.' -ForegroundColor Yellow
}
$pgLog = ("$DataDir\logs\postgresql").Replace('\', '/')
# Memory sized to this server (less when SQL Server runs here too); see Get-HRMemoryPlan.
. (Join-Path $here 'hrpayroll-common.ps1')
$memoryPlan = Get-HRMemoryPlan
Info "Database memory: cache $($memoryPlan.shared_buffers), planner $($memoryPlan.effective_cache_size) (RAM $($memoryPlan.ramMb) MB)"
Add-Content -Path (Join-Path $pgData 'postgresql.conf') -Encoding ASCII -Value @"

# --- HR & Payroll embedded database (set by setup) ---
listen_addresses = 'localhost'
port = $DbPort
max_connections = 50
shared_buffers = $($memoryPlan.shared_buffers)
effective_cache_size = $($memoryPlan.effective_cache_size)
work_mem = $($memoryPlan.work_mem)
maintenance_work_mem = $($memoryPlan.maintenance_work_mem)
random_page_cost = 1.1
wal_buffers = 16MB
password_encryption = scram-sha-256
timezone = 'Asia/Karachi'
logging_collector = on
log_directory = '$pgLog'
log_filename = 'postgresql-%a.log'
log_truncate_on_rotation = on
log_rotation_age = 1d
log_rotation_size = 0
"@
Set-Content -Path (Join-Path $pgData 'pg_hba.conf') -Encoding ASCII -Value @"
# Only this server may connect (set by HR & Payroll setup).
host    all    all    127.0.0.1/32    scram-sha-256
host    all    all    ::1/128         scram-sha-256
"@

if ($Portable) {
  # Not captured: the database server inherits pg_ctl's output handles, so reading them would never finish.
  $psiPg = New-Object Diagnostics.ProcessStartInfo
  $psiPg.FileName = Join-Path $pgBin 'pg_ctl.exe'
  $psiPg.Arguments = "start -D `"$pgData`" -l `"$DataDir\logs\postgresql\startup.log`" -w -t 60"
  $psiPg.UseShellExecute = $false; $psiPg.CreateNoWindow = $true
  $pgStart = [Diagnostics.Process]::Start($psiPg); $pgStart.WaitForExit()
  if ($pgStart.ExitCode -ne 0) { Fail "The database did not start. See $DataDir\logs\postgresql\startup.log." }
} else {
  # The database service runs as NETWORK SERVICE: it must be able to read the program folder (the engine) BEFORE it
  # starts. A system drive allows that by default; other drives (e.g. a data volume) often do not.
  & icacls $InstallDir /grant '*S-1-5-20:(OI)(CI)RX' /T /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail "Could not give the database service read access to $InstallDir (icacls exit $LASTEXITCODE)." }
  foreach ($path in @($pgData, "$DataDir\logs\postgresql")) {
    & icacls $path /grant '*S-1-5-20:(OI)(CI)M' /T /Q | Out-Null  # NETWORK SERVICE
    if ($LASTEXITCODE -ne 0) { Fail "Could not give the database service access to $path (icacls exit $LASTEXITCODE)." }
  }
  # A database service left by an earlier, unfinished setup into this same folder is removed; one that belongs to
  # another installation is never touched.
  $oldSvc = Get-CimInstance Win32_Service -Filter "Name='HRPayrollDB'" -ErrorAction SilentlyContinue
  if ($oldSvc) {
    if ($oldSvc.PathName -notlike "*$InstallDir\*") { Fail "Another HR & Payroll database service is installed ($($oldSvc.PathName)). Uninstall that installation first." }
    Info 'Removing the database service left by an earlier setup attempt.'
    Stop-Service HRPayrollDB -Force -ErrorAction SilentlyContinue
    & sc.exe delete HRPayrollDB | Out-Null
    for ($try = 0; $try -lt 15 -and (Get-Service HRPayrollDB -ErrorAction SilentlyContinue); $try++) { Start-Sleep -Seconds 1 }
    if (Get-Service HRPayrollDB -ErrorAction SilentlyContinue) { Fail 'Windows has not finished removing the old "HR Payroll Database" service. Close the Services window (and Task Manager), or restart the PC, then run Setup.cmd again.' }
  }
  Run (Join-Path $pgBin 'pg_ctl.exe') @('register', '-N', 'HRPayrollDB', '-U', 'NT AUTHORITY\NetworkService', '-D', $pgData, '-S', 'auto', '-w') -Quiet
  & sc.exe config HRPayrollDB DisplayName= "HR Payroll Database" | Out-Null
  & sc.exe description HRPayrollDB "Embedded PostgreSQL database of HR & Payroll (localhost only)." | Out-Null
  & sc.exe failure HRPayrollDB reset= 86400 actions= restart/10000/restart/10000/restart/60000 | Out-Null
  try { Start-Service HRPayrollDB } catch { Write-Host ''; Show-DbStartError; Fail 'The database service (HR Payroll Database) could not start. The reason is shown above.' }
}
$ready = $false
for ($i = 0; $i -lt 30 -and -not $ready; $i++) { & (Join-Path $pgBin 'pg_isready.exe') -h localhost -p $DbPort -q; if ($LASTEXITCODE -eq 0) { $ready = $true } else { Start-Sleep -Seconds 1 } }
if (-not $ready) { Write-Host ''; if (-not $Portable) { Show-DbStartError }; Fail "The database did not start. See $DataDir\logs\postgresql." }
$psql = Join-Path $pgBin 'psql.exe'
$su = @{ PGPASSWORD = $superPassword }
Run $psql @('-h', 'localhost', '-p', "$DbPort", '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-c', "CREATE ROLE hr_app LOGIN PASSWORD '$appDbPassword';") $null $su -Quiet
Run $psql @('-h', 'localhost', '-p', "$DbPort", '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-c', "CREATE DATABASE hr_payroll OWNER hr_app ENCODING 'UTF8' TEMPLATE template0;") $null $su -Quiet
Info "Database hr_payroll on localhost:$DbPort (service: HR Payroll Database)"

# -- Application settings -----------------------------------------------------
Step 'Writing the application settings'
$hostName = [Net.Dns]::GetHostName()
$fqdn = try { [Net.Dns]::GetHostEntry($hostName).HostName } catch { $hostName }
$scheme = if ($useHttps) { 'https' } else { 'http' }
$portSuffix = if ($useHttps) { if ($httpsPort -eq 443) { '' } else { ":$httpsPort" } } else { if ($AppPort -eq 80) { '' } else { ":$AppPort" } }
$urls = New-Object Collections.Generic.List[string]
if ($PublicUrl) { $urls.Add($PublicUrl.TrimEnd('/')) }
foreach ($name in @($hostName, $fqdn) + @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | ForEach-Object { $_.IPAddress })) {
  if ($name) { $u = "${scheme}://$($name.ToLower())$portSuffix"; if (-not $urls.Contains($u)) { $urls.Add($u) } }
}
$appUrl = $urls[0]
$envValues = [ordered]@{
  DATA_BACKEND = 'postgres'
  DATABASE_URL = "postgresql://hr_app:$appDbPassword@127.0.0.1:$DbPort/hr_payroll"
  PG_POOL_MAX = '10'; PG_SSL = 'false'
  PG_DUMP_PATH = (Join-Path $pgBin 'pg_dump.exe'); PG_RESTORE_PATH = (Join-Path $pgBin 'pg_restore.exe')
  PORT = "$AppPort"; HOST = '0.0.0.0'; NODE_ENV = 'production'; DEBUG = 'false'; RATE_LIMIT_MAX = '10000'
  TRUST_PROXY = 'false'   # reached directly, no reverse proxy: X-Forwarded-For from clients must not be believed
  APP_URL = $appUrl; PORTAL_URL = $appUrl; ALLOWED_ORIGIN = $appUrl; ALLOWED_ORIGINS = ($urls -join ',')
  MANAGED_INSTALLATION = 'true'
  DOCUMENT_STORAGE_PATH = "$DataDir\documents"; LEGACY_IMPORT_DIR = "$DataDir\imports"
  BACKUP_DIR = "$DataDir\backups"; BACKUP_RETENTION_COUNT = '14'; BACKUP_ENCRYPTION_KEY = (RandomBase64)
  VENDOR_CONSOLE_PASSWORD = $vendorPassword   # OneNet vendor console (login "onenet"); random per server
  MFA_ENCRYPTION_KEY = (RandomBase64); MFA_ISSUER = "$($CompanyName -replace '"','') HR"; MFA_ENFORCE_PRIVILEGED = 'false'
  SESSION_IDLE_MINUTES = '30'
  SMTP_HOST = $smtp.Host; SMTP_PORT = $smtp.Port; SMTP_SECURE = $(if ($smtp.Port -eq '465') { 'true' } else { 'false' }); SMTP_REQUIRE_TLS = 'true'; SMTP_USER = $smtp.User; SMTP_PASS = $smtp.Pass; SMTP_FROM = $smtp.From
}
if ($useHttps) {
  $envValues['HTTPS_PORT'] = "$httpsPort"
  if ($httpsPfx) { $envValues['HTTPS_PFX_PATH'] = $httpsPfx; if ($httpsPfxPass) { $envValues['HTTPS_PFX_PASSPHRASE'] = $httpsPfxPass } }
  else { $envValues['HTTPS_CERT_PATH'] = $httpsCert; $envValues['HTTPS_KEY_PATH'] = $httpsKey }
}
# dotenv keeps backslashes literally; values with spaces or symbols are single-quoted (double quotes if they hold a ').
$quote = { param($v) $s = [string]$v; if ($s -match '^[\w@%+=:,./\\-]*$') { $s } elseif ($s -notmatch "'") { "'" + $s + "'" } else { '"' + ($s -replace '"', '\"') + '"' } }
$lines = @("# HR & Payroll - $CompanyName. Written by setup on $(Get-Date -Format 'yyyy-MM-dd HH:mm').", '# KEEP A COPY OF THIS FILE OFF THIS SERVER: BACKUP_ENCRYPTION_KEY is needed to restore backups.', '# Restart the "HR Payroll Application" service after editing.', '')
foreach ($k in $envValues.Keys) { $lines += "$k=$(& $quote $envValues[$k])" }
WriteUtf8 (Join-Path $configDir '.env') (($lines -join [Environment]::NewLine) + [Environment]::NewLine)
Set-Content -Path (Join-Path $configDir 'database-admin.txt') -Encoding ASCII -Value @("PostgreSQL superuser for the embedded database (only for restores and support).", "host=localhost port=$DbPort user=postgres", "password=$superPassword")
Set-Content -Path (Join-Path $configDir 'start.cjs') -Encoding ASCII -Value @"
// Generated by HR & Payroll setup. Runs the application version named in release.json with this folder's .env.
const fs = require('node:fs');
const path = require('node:path');
process.chdir(__dirname);
const { releasePath } = JSON.parse(fs.readFileSync(path.join(__dirname, 'release.json'), 'utf8'));
require(path.join(releasePath, 'server.cjs'));
"@
(@{ release = $version; releasePath = $appDir; setAt = (Get-Date).ToString('o') } | ConvertTo-Json) | Set-Content -Path (Join-Path $configDir 'release.json') -Encoding ASCII

# -- Database structure and first administrator -------------------------------
Step 'Creating the tables and the first administrator'
Run $nodeExe @((Join-Path $appDir 'scripts\postgres-migrate.cjs')) $configDir
try { Run $nodeExe @((Join-Path $appDir 'scripts\seed-tax-slabs.cjs')) $configDir } catch { Info "Tax slabs not seeded: $($_.Exception.Message)" }
$inputFile = Join-Path $env:TEMP ("hrp-setup-{0}.json" -f [guid]::NewGuid())
(@{ companyName = $CompanyName; adminName = $AdminName; adminEmail = $AdminEmail; adminPassword = $AdminPassword; edition = $Edition; urls = $urls; publicUrl = $appUrl; clientDataImport = $clientDataImport } | ConvertTo-Json) | ForEach-Object { WriteUtf8 $inputFile $_ }
try { Run $nodeExe @((Join-Path $appDir 'scripts\setup-installation.cjs')) $configDir @{ SETUP_INPUT_FILE = $inputFile } } finally { Remove-Item $inputFile -Force -ErrorAction SilentlyContinue }

# -- Application service ------------------------------------------------------
Step 'Starting the application'
if ($Portable) {
  $proc = Start-Process -FilePath $nodeExe -ArgumentList 'start.cjs' -WorkingDirectory $configDir -WindowStyle Hidden -PassThru -RedirectStandardOutput "$DataDir\logs\app\app.out.log" -RedirectStandardError "$DataDir\logs\app\app.err.log"
  Set-Content -Path (Join-Path $configDir 'portable.pid') -Value $proc.Id
} else {
  # The service account may read the program and settings (granted before the database started) and write only to
  # the data folders.
  foreach ($path in @("$DataDir\documents", "$DataDir\imports", "$DataDir\backups", "$DataDir\logs")) { & icacls $path /grant '*S-1-5-20:(OI)(CI)M' /T /Q | Out-Null }
  # Settings folder: Administrators, SYSTEM and NETWORK SERVICE only. Set on the folder (no /T: folder inheritance
  # flags do not apply to files, and /inheritance:r with /T would leave the files with no permissions at all),
  # then make the files inside inherit it.
  & icacls $configDir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-20:(OI)(CI)RX' /Q | Out-Null
  & icacls "$configDir\*" /reset /T /Q | Out-Null
  $appLog = "$DataDir\logs\app"
  Set-Content -Path (Join-Path $serviceDir 'HRPayrollApp.xml') -Encoding UTF8 -Value @"
<service>
  <id>HRPayrollApp</id>
  <name>HR Payroll Application</name>
  <description>HR &amp; Payroll web application (Node.js). Depends on HR Payroll Database.</description>
  <executable>$nodeExe</executable>
  <arguments>start.cjs</arguments>
  <workingdirectory>$configDir</workingdirectory>
  <startmode>Automatic</startmode>
  <delayedAutoStart>true</delayedAutoStart>
  <depend>HRPayrollDB</depend>
  <onfailure action="restart" delay="10 sec"/>
  <onfailure action="restart" delay="30 sec"/>
  <resetfailure>1 hour</resetfailure>
  <stoptimeout>20 sec</stoptimeout>
  <env name="NODE_ENV" value="production"/>
  <logpath>$appLog</logpath>
  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>8</keepFiles></log>
</service>
"@
  Run (Join-Path $serviceDir 'HRPayrollApp.exe') @('install') $serviceDir -Quiet
  # Through cmd.exe: Windows PowerShell 5.1 drops the empty password= "" argument when calling sc.exe directly.
  & cmd.exe /c 'sc.exe config HRPayrollApp obj= "NT AUTHORITY\NetworkService" password= ""' | Out-Null
  if ($LASTEXITCODE -ne 0) { Info 'Could not switch the application service to NETWORK SERVICE; it runs as Local System.' }
  Start-Service HRPayrollApp

  Step 'Firewall and nightly backup'
  $ports = @($AppPort); if ($useHttps) { $ports += $httpsPort }
  try {
    New-NetFirewallRule -DisplayName 'HR Payroll Application' -Group 'HR Payroll' -Direction Inbound -Protocol TCP -LocalPort $ports -Action Allow -Profile Domain, Private -ErrorAction Stop | Out-Null
    Info "Firewall: TCP $($ports -join ', ') allowed on Domain and Private networks."
  } catch { Info "Firewall rule not added ($($_.Exception.Message)). Allow TCP $($ports -join ', ') by hand if other PCs cannot connect." }
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$toolsDir\hrpayroll-backup.ps1`""
  $trigger = New-ScheduledTaskTrigger -Daily -At $backupTime
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 3)
  Register-ScheduledTask -TaskName 'HR Payroll Nightly Backup' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Encrypted backup of the HR & Payroll database (keeps 14).' | Out-Null
  Info "Backup: every day at $backupTime to $DataDir\backups$(if ($backupCopyTo) { " and a copy to $backupCopyTo" })."

  # SYSTEM runs the program folder's tools and Node.js every night: only administrators may change them, and only
  # administrators, SYSTEM and the service account may open the data folder (see Set-HRFolderPermissions).
  Set-HRFolderPermissions $InstallDir $DataDir
  Info "Permissions: $InstallDir changeable by Administrators only; $DataDir open to Administrators, SYSTEM and NETWORK SERVICE only."
}

# -- Record the installation --------------------------------------------------
$install = [ordered]@{
  version = $version; installedAt = (Get-Date).ToString('o'); installDir = $InstallDir; dataDir = $DataDir; configDir = $configDir
  appPort = $AppPort; httpsPort = $(if ($useHttps) { $httpsPort } else { $null }); dbPort = $DbPort; urls = $urls; backupCopyTo = $backupCopyTo; backupTime = $backupTime
  services = @{ database = 'HRPayrollDB'; app = 'HRPayrollApp' }; portable = [bool]$Portable; company = $CompanyName; edition = $Edition
}
($install | ConvertTo-Json -Depth 4) | Set-Content -Path (Join-Path $configDir 'install.json') -Encoding UTF8
Remove-Item $setupMarker -Force -ErrorAction SilentlyContinue

# -- Check --------------------------------------------------------------------
Step 'Checking that HR & Payroll answers'
$healthUrl = if ($useHttps) { "https://localhost:$httpsPort/api/health" } else { "http://127.0.0.1:$AppPort/api/health" }
$ok = $false
# The first start can take a while on a new server (antivirus scans every program file once): wait up to 3 minutes.
$deadline = (Get-Date).AddMinutes(3)
while (-not $ok -and (Get-Date) -lt $deadline) {
  $code = & curl.exe -k -s -o NUL -w '%{http_code}' $healthUrl 2>$null
  if ($code -eq '200') { $ok = $true; break }
  if (-not $Portable) {
    $svc = Get-Service HRPayrollApp -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -eq 'Stopped') { Info 'The application service stopped; starting it again...'; Start-Service HRPayrollApp -ErrorAction SilentlyContinue }
  }
  Start-Sleep -Seconds 2
}
if (-not $ok) {
  Write-Host ''
  if (-not $Portable) { Info "Service states: $((Get-Service HRPayrollDB, HRPayrollApp | ForEach-Object { "$($_.Name)=$($_.Status)" }) -join ', ')" }
  foreach ($logFileApp in (Get-ChildItem "$DataDir\logs\app" -Filter '*.log' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 3)) {
    Write-Host "    --- last lines of $($logFileApp.Name) ---" -ForegroundColor Yellow
    Get-Content $logFileApp.FullName -Tail 25 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "    $_" }
  }
  Write-Host ''
  Write-Host '    Everything else is installed. After fixing the cause, start the "HR Payroll Application" service;' -ForegroundColor Yellow
  Write-Host "    check with: powershell -ExecutionPolicy Bypass -File `"$toolsDir\hrpayroll-status.ps1`"" -ForegroundColor Yellow
  Fail "The application did not answer on $healthUrl within 3 minutes. See $DataDir\logs\app."
}
Info 'Health check OK.'

$summary = @(
  "HR & Payroll $version is installed.",
  '',
  "Open:            $appUrl",
  "Also reachable:  $(($urls | Select-Object -Skip 1) -join '  ')",
  "Sign in:         $AdminEmail",
  $(if ($generatedPassword) { "Password:        $AdminPassword   (generated; change it at first sign-in)" } else { 'Password:        the one you entered' }),
  "Password:        OneNet vendor console (login onenet): $vendorPassword   (for OneNet's records; also in config\.env as VENDOR_CONSOLE_PASSWORD)",
  '',
  "Program:         $InstallDir",
  "Data:            $DataDir  (database, documents, backups, logs)",
  "Settings:        $configDir\.env   <-- keep a copy OFF this server (backup key)",
  "Services:        HR Payroll Database (localhost:$DbPort), HR Payroll Application",
  "Tools:           $toolsDir  (status, backup, restore, update, uninstall)",
  "Setup log:       $logFile"
)
($summary | Where-Object { $_ -notmatch '^Password:' }) | Set-Content -Path (Join-Path $configDir 'install-summary.txt') -Encoding UTF8

# The administrator password must not stay in a file: a password given in the config file is blanked there.
$configNote = ''
if ($ConfigFile -and $cfg['AdminPassword']) {
  try {
    $cfgPath = (Resolve-Path $ConfigFile).Path
    $bytes = [IO.File]::ReadAllBytes($cfgPath)
    $hasBom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
    $text = [IO.File]::ReadAllText($cfgPath)
    $blanked = [regex]::Replace($text, "(?m)^(\s*AdminPassword\s*=\s*)(?:'(?:[^']|'')*'|`"(?:[^`"``]|``.)*`")", "`$1''")
    [IO.File]::WriteAllText($cfgPath, $blanked, (New-Object Text.UTF8Encoding($hasBom)))
    if ((Import-PowerShellDataFile -Path $cfgPath)['AdminPassword']) { throw 'the password is still there' }
    $configNote = "The administrator password was removed from $cfgPath (AdminPassword = ''). Delete that file if it still holds other secrets (SMTP, PFX passphrase)."
  } catch {
    $configNote = "Could not remove the administrator password from ${ConfigFile}: $($_.Exception.Message). DELETE THAT FILE NOW."
  }
}
if ($configNote) { Write-Host ''; Write-Host "    $configNote" -ForegroundColor Yellow }

# The transcript (setup log) stops before the summary, so a generated password is shown on screen only, never logged.
Stop-Transcript | Out-Null
Write-Host ''
$summary | ForEach-Object { Write-Host $_ -ForegroundColor Green }
if ($generatedPassword) { Write-Host '(The password is shown only here, not written to the setup log or any file.)' -ForegroundColor Yellow }
