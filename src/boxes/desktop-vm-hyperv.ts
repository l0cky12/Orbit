// This runs in Windows PowerShell 5.1, on this computer or over SSH. It must stay ASCII, because the console decodes it.
export const hyperV = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$q = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($request)) | ConvertFrom-Json
$name = $q.id
$running = @('Running', 'Starting', 'Stopping', 'Resuming')

function Get-Storage {
  if ($q.storage) { return $q.storage }
  return (Get-VMHost).VirtualMachinePath
}

function Get-Switch {
  $all = @(Get-VMSwitch)
  if ($q.network) { return $all | Where-Object { $_.Name -ceq $q.network } | Select-Object -First 1 }
  # The Default Switch has the same id on every Windows computer, but a translated name. Windows Server has none.
  $default = $all | Where-Object { $_.Id -eq 'c08cb7b8-9b3c-408e-8e30-5e16a3aeb444' } | Select-Object -First 1
  if ($default) { return $default }
  return $all | Where-Object { $_.SwitchType -eq 'External' } | Select-Object -First 1
}

function Test-Below([string]$path, [string]$folder) {
  if (-not $path) { return $false }
  $slash = [IO.Path]::DirectorySeparatorChar
  $base = [IO.Path]::GetFullPath($folder).TrimEnd($slash) + $slash
  return ([IO.Path]::GetFullPath($path).TrimEnd($slash) + $slash).StartsWith($base, [StringComparison]::OrdinalIgnoreCase)
}

function Stop-Now($vm) {
  if ($vm.State -ne 'Off') { Stop-VM -VM $vm -TurnOff -Force -WarningAction SilentlyContinue }
}

function Remove-Everything($vm) {
  if ($vm) {
    Stop-Now $vm
    # This keeps every disk. The ones in the folder of this VM go with the folder.
    Remove-VM -VM $vm -Force
  }
  # Hyper-V releases the files a moment after the VM is gone.
  for ($try = 1; $true; $try++) {
    try { Remove-Item -LiteralPath $root -Recurse -Force; return }
    catch { if ($try -ge 15 -or -not (Test-Path -LiteralPath $root)) { throw }; Start-Sleep -Seconds 1 }
  }
}

# Windows PowerShell has no xz, so the raw disk becomes a fixed VHD by the footer of the VHD specification.
function Add-Footer([string]$path) {
  $size = [BitConverter]::GetBytes([long](Get-Item -LiteralPath $path).Length)
  $seconds = [BitConverter]::GetBytes([uint32]([DateTime]::UtcNow - [DateTime]'2000-01-01').TotalSeconds)
  $sectors = [BitConverter]::ToInt64($size, 0) / 512
  $cylinders = [BitConverter]::GetBytes([uint16][Math]::Min(65535, [Math]::Floor($sectors / (16 * 63))))
  foreach ($number in $size, $seconds, $cylinders) { [Array]::Reverse($number) }
  $ascii = [Text.Encoding]::ASCII
  [byte[]]$footer = $ascii.GetBytes('conectix') + (0, 0, 0, 2) + (0, 1, 0, 0) + (,255 * 8) + $seconds + $ascii.GetBytes('win ') + (0, 10, 0, 0) +
    $ascii.GetBytes('Wi2k') + $size + $size + $cylinders + (16, 63) + (0, 0, 0, 2) + (,0 * 4) + [guid]::NewGuid().ToByteArray() + (,0 * 428)
  $sum = 0
  foreach ($byte in $footer) { $sum += $byte }
  $checksum = [BitConverter]::GetBytes([uint32](4294967295 - $sum))
  [Array]::Reverse($checksum)
  $checksum.CopyTo($footer, 64)
  $file = [IO.File]::Open($path, 'Append')
  try { $file.Write($footer, 0, $footer.Length) } finally { $file.Dispose() }
}

function Save-Image([string]$storage) {
  if (Test-Path -LiteralPath $q.image -PathType Leaf) { return 'ok' }
  Get-ChildItem -LiteralPath $storage -Directory -Filter 'skydocked-image-*' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-1) } |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  $work = Join-Path $storage ('skydocked-image-' + [guid]::NewGuid())
  New-Item -ItemType Directory -Path $work | Out-Null
  try {
    $raw = Join-Path $work 'image.vhd'
    $made = Join-Path $work 'image.vhdx'
    try {
      [Net.ServicePointManager]::SecurityProtocol = 'Tls12'
      Invoke-WebRequest -UseBasicParsing -Uri $q.url -OutFile $raw
    } catch { return 'no-download' }
    if ((Get-FileHash -Algorithm SHA512 -LiteralPath $raw).Hash -ne $q.sha512) { return 'no-download' }
    Add-Footer $raw
    Convert-VHD -Path $raw -DestinationPath $made -VHDType Dynamic
    if (-not (Test-Path -LiteralPath $q.image)) { Move-Item -LiteralPath $made -Destination $q.image }
    return 'ok'
  } finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  }
}

function New-Machine($switch) {
  New-Item -ItemType Directory -Path $root | Out-Null
  [IO.File]::WriteAllText($marker, $q.owner)
  try {
    $disk = Join-Path $root 'system.vhdx'
    $seed = Join-Path $root 'seed.iso'
    [IO.File]::WriteAllBytes($seed, [Convert]::FromBase64String($q.seed))
    Convert-VHD -Path $q.image -DestinationPath $disk -VHDType Dynamic
    # A copy of a read-only image is read-only too.
    Set-ItemProperty -LiteralPath $disk -Name IsReadOnly -Value $false
    if ((Get-VHD -Path $disk).Size -lt 32GB) { Resize-VHD -Path $disk -SizeBytes 32GB }
    $vm = New-VM -Name $name -Generation 2 -MemoryStartupBytes 4GB -VHDPath $disk -Path $root -SwitchName $switch.Name
    Set-VM -VM $vm -ProcessorCount 2 -StaticMemory -AutomaticStopAction ShutDown
    Add-VMDvdDrive -VM $vm -Path $seed
    $boot = Get-VMHardDiskDrive -VM $vm | Select-Object -First 1
    Set-VMFirmware -VM $vm -EnableSecureBoot On -SecureBootTemplate MicrosoftUEFICertificateAuthority -FirstBootDevice $boot
    Start-VM -VM $vm
  } catch {
    Remove-Everything (Get-VM | Where-Object { $_.Name -eq $name -and (Test-Below $_.ConfigurationLocation $root) } | Select-Object -First 1)
    throw
  }
}

function Invoke-Request {
  $all = @(Get-VM)
  $storage = Get-Storage
  $isOwnImage = [bool]$q.image
  if (-not $isOwnImage) { $q.image = Join-Path $storage 'skydocked-debian-13.vhdx' }
  if ('check', 'image', 'create' -contains $q.operation) {
    if (-not (Test-Path -LiteralPath $storage -PathType Container)) { return 'no-storage' }
    if ($q.operation -eq 'image') { return Save-Image $storage }
    $switch = Get-Switch
    if (-not $switch) { return 'no-network' }
    $isThere = (Test-Path -LiteralPath $q.image -PathType Leaf) -and [IO.Path]::GetExtension($q.image) -eq '.vhdx'
    if ($q.operation -eq 'check') { if ($isOwnImage -and -not $isThere) { return 'no-image' }; return 'ok' }
  }

  $script:root = Join-Path $storage $name
  $script:marker = Join-Path $root '.skydocked'
  $named = @($all | Where-Object { $_.Name -eq $name })
  $exists = Test-Path -LiteralPath $root
  if ($q.operation -eq 'create') {
    if ($exists -or $named.Count -gt 0) { return 'conflict' }
    if (-not $isThere) { return 'no-image' }
    New-Machine $switch
    return 'ok'
  }

  if ($exists) {
    # A link could lead the deletion out of the folder.
    if ((Get-Item -LiteralPath $root -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { return 'conflict' }
    if (-not (Test-Path -LiteralPath $marker -PathType Leaf) -or [IO.File]::ReadAllText($marker) -cne $q.owner) { return 'conflict' }
  }
  if ($named.Count -gt 1) { return 'conflict' }
  $vm = $named | Select-Object -First 1
  if ($vm -and -not ($exists -and (Test-Below $vm.ConfigurationLocation $root))) { return 'conflict' }

  if ($q.operation -eq 'destroy') {
    if ($exists) { Remove-Everything $vm }
    return 'ok'
  }
  if (-not $vm) { return 'missing' }

  $state = [string]$vm.State
  if ($q.operation -eq 'status') {
    if ($state -eq 'Off' -or $state -eq 'Saved') { return 'stopped' }
    if ($state -eq 'Starting' -or $state -eq 'Resuming') { return 'starting' }
    if ($state -eq 'Running' -or $state -eq 'Stopping') { return 'running' }
    return 'unhealthy'
  }
  if ($q.operation -eq 'guest') {
    if ($state -ne 'Running') { return 'waiting' }
    $address = @(Get-VMNetworkAdapter -VM $vm | ForEach-Object { $_.IPAddresses }) |
      Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' -and $_ -notmatch '^(0|127|169\.254)\.' } | Select-Object -First 1
    if ($address) { return $address + ':22' }
    return 'waiting'
  }
  if ($q.operation -eq 'start') {
    if ($state -eq 'Paused') { Resume-VM -VM $vm }
    elseif ($running -notcontains $state) { Start-VM -VM $vm }
  }
  if ($q.operation -eq 'stop' -and $state -ne 'Off' -and $state -ne 'Saved') {
    $job = Stop-VM -VM $vm -Force -AsJob
    Wait-Job $job -Timeout 60 | Out-Null
    # A guest that is still starting ignores the request.
    $vm = Get-VM -Id $vm.Id
    Stop-Now $vm
  }
  return 'ok'
}

try { Invoke-Request | Select-Object -Last 1 }
catch {
  if ($_.CategoryInfo.Category -eq 'PermissionDenied' -or $_.FullyQualifiedErrorId -match 'AccessDenied|AuthorizationManager') { 'denied' } else { 'failed' }
}
`;
