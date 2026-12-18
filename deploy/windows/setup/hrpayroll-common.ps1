# Shared helpers for the HR & Payroll Windows tools (dot-sourced).
$ErrorActionPreference = 'Stop'

function Get-HRInstall([string]$InstallDir) {
  $candidates = @()
  if ($InstallDir) { $candidates += $InstallDir }
  $candidates += (Split-Path -Parent $PSScriptRoot)   # tools\ -> install folder
  # The registered service knows where the install lives: <install>\service\HRPayrollApp.exe
  try {
    $svc = Get-CimInstance Win32_Service -Filter "Name='HRPayrollApp'" -ErrorAction Stop
    if ($svc -and $svc.PathName) {
      $exe = $svc.PathName.Trim().Trim('"')
      if ($exe -match '^(.+?\.exe)') { $exe = $Matches[1].Trim('"') }
      $candidates += (Split-Path -Parent (Split-Path -Parent $exe))
    }
  } catch {}
  # Otherwise X:\HRPayroll on any fixed drive
  try {
    foreach ($d in (Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' -ErrorAction Stop)) { $candidates += "$($d.DeviceID)\HRPayroll" }
  } catch { $candidates += 'C:\HRPayroll' }
  foreach ($dir in ($candidates | Where-Object { $_ } | Select-Object -Unique)) {
    $file = Join-Path $dir 'config\install.json'
    if (Test-Path $file) {
      $info = Get-Content $file -Raw | ConvertFrom-Json
      $release = Get-Content (Join-Path $dir 'config\release.json') -Raw | ConvertFrom-Json
      $info | Add-Member -NotePropertyName releasePath -NotePropertyValue $release.releasePath -Force
      $info | Add-Member -NotePropertyName release -NotePropertyValue $release.release -Force
      $info | Add-Member -NotePropertyName nodeExe -NotePropertyValue (Join-Path $dir 'runtime\node\node.exe') -Force
      $info | Add-Member -NotePropertyName pgBin -NotePropertyValue (Join-Path $dir 'runtime\pgsql\bin') -Force
      return $info
    }
  }
  throw 'HR & Payroll installation not found (config\install.json). Pass -InstallDir.'
}

function Invoke-HRNode($install, [string]$script, [string[]]$arguments = @(), [hashtable]$envVars = @{}) {
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = $install.nodeExe
  $all = @($script) + $arguments
  $psi.Arguments = ($all | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
  $psi.WorkingDirectory = $install.configDir
  $psi.UseShellExecute = $false; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.CreateNoWindow = $true
  foreach ($k in $envVars.Keys) { $psi.EnvironmentVariables[$k] = [string]$envVars[$k] }
  $p = [Diagnostics.Process]::Start($psi)
  $out = $p.StandardOutput.ReadToEndAsync(); $err = $p.StandardError.ReadToEndAsync()
  $p.WaitForExit()
  $text = ($out.Result + $err.Result).Trim()
  if ($p.ExitCode -ne 0) { throw "$script failed (exit $($p.ExitCode)): $text" }
  return $text
}

function Test-HRHealth($install, [int]$tries = 30) {
  $url = if ($install.httpsPort) { "https://localhost:$($install.httpsPort)/api/health" } else { "http://127.0.0.1:$($install.appPort)/api/health" }
  for ($i = 0; $i -lt $tries; $i++) {
    $code = & curl.exe -k -s -o NUL -w '%{http_code}' $url 2>$null
    if ($code -eq '200') { return $true }
    Start-Sleep -Seconds 1
  }
  return $false
}

function Stop-HRApp($install) {
  if ($install.portable) {
    $pidFile = Join-Path $install.configDir 'portable.pid'
    if (Test-Path $pidFile) { Stop-Process -Id ([int](Get-Content $pidFile)) -Force -ErrorAction SilentlyContinue; Remove-Item $pidFile -Force }
  } else { Stop-Service HRPayrollApp -ErrorAction SilentlyContinue }
}

function Start-HRApp($install) {
  if ($install.portable) {
    $log = Join-Path $install.dataDir 'logs\app'
    $proc = Start-Process -FilePath $install.nodeExe -ArgumentList 'start.cjs' -WorkingDirectory $install.configDir -WindowStyle Hidden -PassThru -RedirectStandardOutput "$log\app.out.log" -RedirectStandardError "$log\app.err.log"
    Set-Content -Path (Join-Path $install.configDir 'portable.pid') -Value $proc.Id
  } else { Start-Service HRPayrollApp }
}

# Folder permissions of a server installation (not portable). Both folders stop inheriting from the drive root
# (C:\ lets Authenticated Users change files on client Windows, and Users create files on Windows Server), because
# SYSTEM runs tools\hrpayroll-backup.ps1 and runtime\node\node.exe from here every night:
#   program folder: Administrators and SYSTEM full control, Users read and run. config\ keeps its own stricter
#                   permissions (Administrators, SYSTEM, NETWORK SERVICE read only).
#   data folder:    Administrators and SYSTEM full control, NETWORK SERVICE (the account of both services) read on
#                   the folder and modify on pgdata, documents, imports, backups and logs. Nobody else.
# Safe to run again (update): explicit permissions on sub folders are kept; inherited ones follow the new parent.
function Set-HRFolderPermissions([string]$installRoot, [string]$dataDir) {
  $admins = '*S-1-5-32-544'; $system = '*S-1-5-18'; $users = '*S-1-5-32-545'; $netsvc = '*S-1-5-20'
  & icacls $installRoot /inheritance:r /grant:r "${admins}:(OI)(CI)F" "${system}:(OI)(CI)F" "${users}:(OI)(CI)RX" /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Could not set the permissions of $installRoot (icacls exit $LASTEXITCODE)." }
  & icacls $dataDir /inheritance:r /grant:r "${admins}:(OI)(CI)F" "${system}:(OI)(CI)F" "${netsvc}:(OI)(CI)RX" /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Could not set the permissions of $dataDir (icacls exit $LASTEXITCODE)." }
  foreach ($sub in @('pgdata', 'documents', 'imports', 'backups', 'logs')) {
    $path = Join-Path $dataDir $sub
    if (Test-Path $path) {
      & icacls $path /grant "${netsvc}:(OI)(CI)M" /Q | Out-Null
      if ($LASTEXITCODE -ne 0) { throw "Could not set the permissions of $path (icacls exit $LASTEXITCODE)." }
    }
  }
}

# Memory for the embedded database, sized to this server. SQL Server (CyberAP) often runs on the same machine,
# so the share is smaller when an MSSQL service exists. Returns the settings as name -> value.
# No effective_io_concurrency: Windows has no posix_fadvise, PostgreSQL accepts only 0 there and REFUSES TO START
# with any other value in postgresql.conf.
function Get-HRMemoryPlan {
  $ramMb = [math]::Floor((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1MB)
  $sqlServer = @(Get-Service -Name 'MSSQL*' -ErrorAction SilentlyContinue).Count -gt 0
  $clamp = { param($value, $min, $max) [math]::Max($min, [math]::Min($max, [math]::Floor($value))) }
  $shared = & $clamp ($ramMb * $(if ($sqlServer) { 0.10 } else { 0.20 })) 256 4096
  $cache = & $clamp ($ramMb * $(if ($sqlServer) { 0.25 } else { 0.50 })) 1024 16384
  $maint = & $clamp ($ramMb * 0.05) 128 1024
  $work = $(if ($ramMb -ge 16000) { 32 } else { 16 })
  return [ordered]@{
    shared_buffers = "${shared}MB"; effective_cache_size = "${cache}MB"; work_mem = "${work}MB"; maintenance_work_mem = "${maint}MB"
    random_page_cost = '1.1'; ramMb = $ramMb; sqlServer = $sqlServer
  }
}

# Applies Get-HRMemoryPlan with ALTER SYSTEM (database superuser from config\database-admin.txt).
# Returns $true when the database service must restart for shared_buffers to take effect.
function Set-HRDatabaseMemory($install) {
  $plan = Get-HRMemoryPlan
  $adminFile = Join-Path $install.configDir 'database-admin.txt'
  if (-not (Test-Path $adminFile)) { Write-Host '    (database admin file not found: memory left as it is)'; return $false }
  $env:PGPASSWORD = ((Get-Content $adminFile) | Where-Object { $_ -like 'password=*' }) -replace '^password=', ''
  try {
    $psql = Join-Path $install.pgBin 'psql.exe'
    foreach ($name in @('shared_buffers', 'effective_cache_size', 'work_mem', 'maintenance_work_mem', 'random_page_cost')) {
      & $psql -h localhost -p $install.dbPort -U postgres -d postgres -q -v ON_ERROR_STOP=1 -c "ALTER SYSTEM SET $name = '$($plan[$name])'" 2>&1 | Out-Null
    }
    & $psql -h localhost -p $install.dbPort -U postgres -d postgres -q -t -A -c "SELECT pg_reload_conf()" 2>&1 | Out-Null
    $pending = & $psql -h localhost -p $install.dbPort -U postgres -d postgres -t -A -c "SELECT count(*) FROM pg_settings WHERE pending_restart" 2>$null
    Write-Host ("    Database memory: cache {0}, planner {1}, work {2} (server RAM {3} MB{4})" -f $plan.shared_buffers, $plan.effective_cache_size, $plan.work_mem, $plan.ramMb, $(if ($plan.sqlServer) { ', SQL Server present' } else { '' }))
    return ([int]("0$pending".Trim()) -gt 0)
  } finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
}
