# HR & Payroll - Fingerprint Bridge setup for an HR PC (U.are.U 4500 / HID DigitalPersona, SecuGen Hamster)
#
# Run Setup-Bridge.cmd as administrator on EVERY PC where staff open the HR portal in a browser to enroll
# fingerprints or test the reader (the PC with the USB reader plugged in - not the server, unless the browser
# runs on the server itself). It:
#   1. installs the bridge to C:\HRPayroll-Bridge (and the Microsoft VC++ runtime if missing),
#   2. writes allowed-origins.txt with the HR portal address(es) - the bridge refuses every web page that is
#      not listed there, which is what "WebSocket connection to ws://127.0.0.1:15896 failed" means,
#   3. removes old bridge services/tasks, starts the bridge at every Windows login (in the user session,
#      where the reader SDK can see the device) and starts it now,
#   4. allows the portal to reach the bridge in Chrome and Edge (Local Network Access policy),
#   5. tests it exactly like the browser does and shows the readers found.
#
#   Setup-Bridge.cmd                                  asks the portal address
#   Setup-Bridge.cmd -Portal "http://170.101.101.55:8080,http://192.168.1.10:8080"
#   Setup-Bridge.cmd -Test                            only tests an installed bridge
param([string]$Portal = '', [string]$InstallDir = 'C:\HRPayroll-Bridge', [switch]$Test)
$ErrorActionPreference = 'Stop'
$Port = 15896

function Step($m) { Write-Host ''; Write-Host "==> $m" -ForegroundColor Cyan }
function Ok($m) { Write-Host "OK  $m" -ForegroundColor Green }
function Warn($m) { Write-Host "!!  $m" -ForegroundColor Yellow }
function Fail($m) { Write-Host ''; Write-Host "ERROR: $m" -ForegroundColor Red; exit 1 }
# Runs a Windows command and ignores its messages. Windows PowerShell 5.1 turns any text a command writes to
# stderr into a terminating error under ErrorActionPreference=Stop (e.g. schtasks "cannot find the file" when
# there is no old task to delete), so the preference is relaxed for the call.
function Invoke-Native {
  $exe = $args[0]; $rest = @($args | Select-Object -Skip 1)
  $saved = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & $exe @rest 2>&1 | Out-Null } catch { } finally { $ErrorActionPreference = $saved }
}

function Normalize-Origin([string]$u) {
  $u = $u.Trim().TrimEnd('/')
  if (-not $u) { return '' }
  if ($u -notmatch '^[a-z][a-z0-9+.-]*://') { $u = 'http://' + $u }
  try { $x = [Uri]$u } catch { return '' }
  $o = $x.Scheme + '://' + $x.Host
  if (-not $x.IsDefaultPort) { $o += ':' + $x.Port }
  return $o.ToLower()
}

# Opens a WebSocket to the bridge the way the browser does (with the portal as Origin), asks for the device list.
function Test-BridgeConnection([string]$origin) {
  $client = New-Object Net.Sockets.TcpClient
  try {
    $client.ReceiveTimeout = 15000; $client.SendTimeout = 5000
    $client.Connect('127.0.0.1', $Port)
    $s = $client.GetStream()
    $key = [Convert]::ToBase64String((1..16 | ForEach-Object { [byte](Get-Random -Max 256) }))
    $req = "GET / HTTP/1.1`r`nHost: 127.0.0.1:$Port`r`nUpgrade: websocket`r`nConnection: Upgrade`r`nSec-WebSocket-Key: $key`r`nSec-WebSocket-Version: 13`r`nOrigin: $origin`r`n`r`n"
    $b = [Text.Encoding]::ASCII.GetBytes($req); $s.Write($b, 0, $b.Length)
    $head = ''
    while ($head -notmatch "`r`n`r`n") { $c = $s.ReadByte(); if ($c -lt 0) { break }; $head += [char]$c }
    if ($head -notmatch '^HTTP/1\.1 101') { return @{ ok = $false; detail = ($head -split "`r`n")[0] } }
    $frames = @()
    $readFrame = {
      $b0 = $s.ReadByte(); $b1 = $s.ReadByte(); if ($b0 -lt 0 -or $b1 -lt 0) { return $null }
      $len = $b1 -band 0x7F
      if ($len -eq 126) { $len = ($s.ReadByte() -shl 8) -bor $s.ReadByte() }
      elseif ($len -eq 127) { $len = 0; for ($i = 0; $i -lt 8; $i++) { $len = ($len * 256) + $s.ReadByte() } }
      $buf = New-Object byte[] $len; $got = 0
      while ($got -lt $len) { $n = $s.Read($buf, $got, $len - $got); if ($n -le 0) { break }; $got += $n }
      return [Text.Encoding]::UTF8.GetString($buf, 0, $got)
    }
    $frames += (& $readFrame)
    $payload = [Text.Encoding]::UTF8.GetBytes('{"action":"GetDeviceList"}')
    $mask = 1..4 | ForEach-Object { [byte](Get-Random -Max 256) }
    $frame = New-Object Collections.Generic.List[byte]
    $frame.Add(0x81); $frame.Add([byte](0x80 -bor $payload.Length)); $frame.AddRange([byte[]]$mask)
    for ($i = 0; $i -lt $payload.Length; $i++) { $frame.Add([byte]($payload[$i] -bxor $mask[$i % 4])) }
    $s.Write($frame.ToArray(), 0, $frame.Count)
    $frames += (& $readFrame)
    return @{ ok = $true; detail = ($frames -join "`n") }
  } catch {
    return @{ ok = $false; detail = $_.Exception.Message }
  } finally { $client.Close() }
}

function Show-Test([string[]]$origins) {
  Step 'Testing the bridge the way the browser connects'
  $listening = $false
  for ($i = 0; $i -lt 15 -and -not $listening; $i++) {
    try { $t = New-Object Net.Sockets.TcpClient; $t.Connect('127.0.0.1', $Port); $t.Close(); $listening = $true } catch { Start-Sleep -Seconds 1 }
  }
  $log = Join-Path $InstallDir 'bin\bridge.log'
  if (-not $listening) {
    Warn "Nothing is listening on 127.0.0.1:$Port - the bridge did not start."
    if (Test-Path $log) { Write-Host '    Last lines of bridge.log:'; Get-Content $log -Tail 15 | ForEach-Object { Write-Host "      $_" } }
    Write-Host '    Common causes: antivirus quarantined URU4500Bridge.exe (allow it and run setup again),'
    Write-Host '    or the Microsoft VC++ runtime / .NET Framework 4.8 is missing.'
    return $false
  }
  Ok "The bridge is listening on 127.0.0.1:$Port"
  $all = $true
  foreach ($o in $origins) {
    $r = Test-BridgeConnection $o
    if ($r.ok) {
      Ok "Portal $o is accepted by the bridge"
      $devices = $r.detail -split "`n" | Select-Object -Last 1
      if ($devices -match '"sn"') {
        $names = [regex]::Matches($devices, '"name":"([^"]*)"') | ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique
        Ok ("Reader(s) found: " + ($names -join ', '))
      } else {
        Warn 'The bridge works, but NO fingerprint reader was found. Check:'
        Write-Host '      - the reader is plugged in (try another USB port; its light should be on),'
        Write-Host '      - its driver is installed: U.are.U 4500 -> "HID DigitalPersona" / "U.are.U" driver,'
        Write-Host '        SecuGen Hamster -> SecuGen USB driver (Device Manager must show it without a yellow mark).'
        Write-Host "      Bridge answer: $devices"
      }
    } else {
      $all = $false
      Warn "Portal $o was refused: $($r.detail)"
    }
  }
  return $all
}

# Origins the bridge refused recently ("Handshake refused: web origin not allowed (https://...)" in bridge.log)
# that are still not allowed: the address the browser really uses.
function Get-RefusedOrigins([string[]]$allowed) {
  $log = Join-Path $InstallDir 'bin\bridge.log'
  if (-not (Test-Path $log)) { return @() }
  $have = @($allowed | ForEach-Object { Normalize-Origin $_ })
  return @(Get-Content $log -Tail 400 | ForEach-Object { if ($_ -match 'web origin not allowed \(([^)]+)\)') { Normalize-Origin $Matches[1] } } |
    Where-Object { $_ -and $_ -match '^https?://' -and $have -notcontains $_ } | Select-Object -Unique)
}

function Save-AllowedOrigins([string[]]$list) {
  $bin = Join-Path $InstallDir 'bin'
  $lines = @('# HR portal addresses allowed to use this fingerprint bridge (one per line). Written by Setup-Bridge.') + $list
  [IO.File]::WriteAllLines((Join-Path $bin 'allowed-origins.txt'), [string[]]$lines, (New-Object Text.UTF8Encoding $false))
}

# Chrome and Edge: let these portal addresses reach programs on this PC (Local Network Access).
function Set-BrowserPolicy([string[]]$list) {
  foreach ($browser in 'Google\Chrome', 'Microsoft\Edge') {
    $key = "HKLM:\SOFTWARE\Policies\$browser\LocalNetworkAccessAllowedForUrls"
    New-Item -Path $key -Force | Out-Null
    $props = @((Get-ItemProperty $key -ErrorAction SilentlyContinue).PSObject.Properties | Where-Object { $_.Name -match '^\d+$' })
    $have = @($props | ForEach-Object { [string]$_.Value })
    $next = 1 + [int](@($props | ForEach-Object { [int]$_.Name }) + 0 | Measure-Object -Maximum).Maximum
    foreach ($o in $list) { if ($have -notcontains $o) { New-ItemProperty $key -Name "$next" -Value $o -PropertyType String -Force | Out-Null; $next++ } }
  }
}

# The bridge reads allowed-origins.txt only when it starts. Started through Explorer so it runs as the
# logged-in user (not elevated), as it will at the next login.
function Restart-Bridge {
  $exe = Join-Path $InstallDir 'bin\URU4500Bridge.exe'
  Get-Process URU4500Bridge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
  Start-Process explorer.exe -ArgumentList "`"$exe`""
  Start-Sleep -Seconds 3
  if (-not (Get-Process URU4500Bridge -ErrorAction SilentlyContinue)) { Start-Process $exe -WorkingDirectory (Split-Path $exe); Start-Sleep -Seconds 2 }
}

# -- Elevation and package check ----------------------------------------------
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Fail 'Right-click Setup-Bridge.cmd and choose "Run as administrator".' }

# Kit number (VERSION.txt, raised by deploy\windows\build-bridge-kit.ps1 on every build), so a PC's bridge can be
# matched to the zip it came from.
function Read-KitVersion([string]$dir) {
  $f = Join-Path $dir 'VERSION.txt'
  if (Test-Path $f) { $v = (Get-Content $f -TotalCount 1).Trim(); if ($v) { return $v } }
  return 'unknown (before numbered kits)'
}
$KitVersion = Read-KitVersion $PSScriptRoot

if ($Test) {
  Write-Host "Installed bridge kit: $(Read-KitVersion $InstallDir)" -ForegroundColor White
  $file = Join-Path $InstallDir 'bin\allowed-origins.txt'
  if (-not (Test-Path $file)) { Fail "The bridge is not installed in $InstallDir. Run Setup-Bridge.cmd first." }
  $origins = @(Get-Content $file | ForEach-Object { ($_ -split '#')[0].Trim() } | Where-Object { $_ })
  $good = Show-Test $origins
  # What the bridge really saw: a browser page refused because its address is not in the list.
  $refused = @(Get-RefusedOrigins $origins)
  if ($refused.Count) {
    Write-Host ''
    Warn ("The browser on this PC was refused from: " + ($refused -join ', '))
    Write-Host '    That address is not in the bridge allow-list (the portal address changed, e.g. after switching to https).'
    $answer = Read-Host '    Add it now? [Y/n]'
    if ($answer -notmatch '^[nN]') {
      $origins = @($origins + $refused | Select-Object -Unique)
      Save-AllowedOrigins $origins
      Set-BrowserPolicy $origins
      Restart-Bridge
      Ok ('Allowed now: ' + ($origins -join ', '))
      $good = Show-Test $origins
    }
  } elseif ($good) {
    Write-Host ''
    Write-Host '    If the Biometric page still says "Connecting...": reload it now, then run this test again.'
    Write-Host '    No "refused" line after that means the BROWSER blocks the page from reaching this PC:'
    Write-Host '    close the browser completely, reopen it (not Incognito), and click Allow when it asks about'
    Write-Host '    devices / apps on this computer (padlock icon -> Site settings -> Local network access -> Allow).'
  }
  if ($good -and -not $refused.Count) { Write-Host ''; Ok 'Bridge OK. Reload the Biometric page in the browser (Ctrl+F5).' }
  exit 0
}

$pkgBin = Join-Path $PSScriptRoot 'bin'
foreach ($f in 'URU4500Bridge.exe', 'DPUruNet.dll', 'dpfj.dll', 'dpfpdd.dll', 'dpfr7.dll', 'dpfr6.dll') {
  if (-not (Test-Path (Join-Path $pkgBin $f))) { Fail "bin\$f is missing. Extract the WHOLE zip and run Setup-Bridge.cmd from the extracted folder." }
}
if (-not [Environment]::Is64BitOperatingSystem) { Fail 'This bridge needs 64-bit Windows.' }

# -- Portal address -------------------------------------------------------------
Write-Host ''
Write-Host "HR & Payroll - Fingerprint Bridge setup, kit $KitVersion" -ForegroundColor White
Write-Host 'Type the address staff use to open the HR portal in the browser on THIS PC, exactly as in the'
Write-Host 'address bar, e.g. https://170.101.101.55:8443 or https://hr.company.com. Several: separate with commas.'
$existing = @()
$oldFile = Join-Path $InstallDir 'bin\allowed-origins.txt'
if (Test-Path $oldFile) { $existing = @(Get-Content $oldFile | ForEach-Object { ($_ -split '#')[0].Trim() } | Where-Object { $_ }) }
$refusedNow = @(Get-RefusedOrigins $existing)
if (-not $Portal) {
  if ($refusedNow.Count) {
    Warn ("The browser on this PC was refused from: " + ($refusedNow -join ', ') + "  (press Enter to allow it)")
    $Portal = Read-Host "Portal address [Enter = $($refusedNow -join ', ')]"
    if (-not $Portal) { $Portal = $refusedNow -join ',' }
  } else {
    $hint = if ($existing.Count) { " [Enter = keep $($existing -join ', ')]" } else { '' }
    $Portal = Read-Host "Portal address$hint"
    if (-not $Portal -and $existing.Count) { $Portal = $existing -join ',' }
  }
}
$origins = @($Portal -split '[,;\s]+' | ForEach-Object { Normalize-Origin $_ } | Where-Object { $_ } | Select-Object -Unique)
if (-not $origins.Count) { Fail 'No portal address given. Run Setup-Bridge.cmd again and type the address from the browser.' }
# The same server is often opened by more than one name; keep what was there and add the new ones.
$origins = @(@($origins) + @($existing | ForEach-Object { Normalize-Origin $_ } | Where-Object { $_ }) | Select-Object -Unique)
Ok ("Portal address(es): " + ($origins -join ', '))

# -- Prerequisites --------------------------------------------------------------
Step 'Checking Windows prerequisites'
$net = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full' -ErrorAction SilentlyContinue).Release
if (-not $net -or $net -lt 461808) { Warn '.NET Framework 4.7.2 or newer was not found. Install .NET Framework 4.8 from Microsoft, then run this setup again.' } else { Ok '.NET Framework 4.x present' }
$vc = Test-Path (Join-Path $env:WINDIR 'System32\vcruntime140.dll')
if (-not $vc) {
  $redist = Join-Path $PSScriptRoot 'vcredist\vc_redist.x64.exe'
  if (Test-Path $redist) {
    Write-Host '    Installing the Microsoft Visual C++ runtime...'
    $p = Start-Process $redist -ArgumentList '/install', '/quiet', '/norestart' -Wait -PassThru
    if ($p.ExitCode -in 0, 1638, 3010) { Ok 'Microsoft Visual C++ runtime installed' } else { Warn "VC++ runtime installer returned $($p.ExitCode)." }
  } else { Warn 'Microsoft Visual C++ runtime (x64) is missing; install vc_redist.x64.exe from Microsoft if the reader is not found.' }
} else { Ok 'Microsoft Visual C++ runtime present' }

# -- Remove old copies ----------------------------------------------------------
Step 'Removing older bridge installs'
if (Get-Service URU4500Bridge -ErrorAction SilentlyContinue) {
  Invoke-Native sc.exe stop URU4500Bridge; Invoke-Native sc.exe delete URU4500Bridge
  Ok 'Old URU4500Bridge Windows service removed (a service cannot see U.are.U readers)'
}
Invoke-Native schtasks.exe /Delete /TN URU4500Bridge /F
Get-Process URU4500Bridge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1
foreach ($root in 'HKCU:', 'HKLM:') { Remove-ItemProperty "$root\Software\Microsoft\Windows\CurrentVersion\Run" -Name URU4500Bridge -ErrorAction SilentlyContinue }
$startup = Join-Path ([Environment]::GetFolderPath('CommonStartup')) 'URU4500Bridge.lnk'
if (Test-Path $startup) { Remove-Item $startup -Force }
Ok 'Done'

# -- Install --------------------------------------------------------------------
Step "Installing to $InstallDir"
$bin = Join-Path $InstallDir 'bin'
New-Item -ItemType Directory -Force $bin | Out-Null
# The zip may have been extracted straight into the install folder: then the files are already in place.
$sameFolder = (Resolve-Path $PSScriptRoot).Path.TrimEnd('\') -ieq (Resolve-Path $InstallDir).Path.TrimEnd('\')
if (-not $sameFolder) {
  Get-ChildItem $pkgBin -File | Where-Object { $_.Name -ne 'bridge.log' } | Copy-Item -Destination $bin -Force
  foreach ($f in 'Setup-Bridge.ps1', 'Setup-Bridge.cmd', 'Test-Bridge.cmd', 'Uninstall-Bridge.cmd', 'README.txt', 'VERSION.txt') { $p = Join-Path $PSScriptRoot $f; if (Test-Path $p) { Copy-Item $p $InstallDir -Force } }
}
Save-AllowedOrigins $origins
# Every Windows user of this PC runs the bridge and it writes bridge.log next to itself.
Invoke-Native icacls.exe $bin /grant '*S-1-5-32-545:(OI)(CI)M' /T /Q
Unblock-File -Path (Join-Path $bin '*') -ErrorAction SilentlyContinue
Ok 'Files copied, allowed-origins.txt written'

$exe = Join-Path $bin 'URU4500Bridge.exe'
New-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run' -Name URU4500Bridge -Value "`"$exe`"" -PropertyType String -Force | Out-Null
Ok 'Starts automatically at every Windows login (all users)'

# -- Browser permission ---------------------------------------------------------
Step 'Allowing the portal to reach the bridge in Chrome and Edge'
Set-BrowserPolicy $origins
Ok 'Policy set (takes effect after the browser is closed completely and opened again)'

# -- Start in the logged-in user's session ---------------------------------------
Step 'Starting the bridge'
Restart-Bridge

$good = Show-Test $origins
Write-Host ''
if ($good) {
  Write-Host '=====================================================================' -ForegroundColor Green
  Write-Host " Fingerprint bridge kit $KitVersion is installed and accepts the HR portal." -ForegroundColor Green
  Write-Host ' 1. Close the browser COMPLETELY (all windows) and open it again.'
  Write-Host ' 2. Open the portal -> Time & Attendance -> Biometric devices. It should say Connected.'
  Write-Host ' Test again any time: C:\HRPayroll-Bridge\Test-Bridge.cmd (as administrator)'
  Write-Host '=====================================================================' -ForegroundColor Green
} else {
  Write-Host 'Setup finished with problems - see the !! lines above.' -ForegroundColor Yellow
}
