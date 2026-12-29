# One controlled experiment per call, on a disposable Windows machine with administrator rights.
param([Parameter(Mandatory)][string]$Name, [string[]]$Sides = $(if ($Name -eq 'parts') { 'before', 'bundle', 'helper', 'page', 'uncompiled', 'after' } else { 'before', 'after' }))
$ErrorActionPreference = 'Stop'
$out = "artifacts/results"; New-Item -ItemType Directory -Force $out | Out-Null
$apps = $Sides | ForEach-Object { '--app', "$_=artifacts/apps/$_" }
$common = @('scripts/bench-launch.mjs') + $apps + @('--seed', 'artifacts/apps/before/agentd/dist', '--profile', $(if ($Name -eq 'warm-empty') { 'empty' } else { 'large' }), '--label', $Name, '--out', "$out/$Name.jsonl")
$empty = "& '$PWD/tools/launch-lab/empty-cache.ps1'"
function Set-Defender([bool]$On) {
  if ($On) {
    $have = Get-MpPreference
    foreach ($path in $have.ExclusionPath) { Remove-MpPreference -ExclusionPath $path }
    foreach ($process in $have.ExclusionProcess) { Remove-MpPreference -ExclusionProcess $process }
    foreach ($extension in $have.ExclusionExtension) { Remove-MpPreference -ExclusionExtension $extension }
  }
  Set-MpPreference -DisableRealtimeMonitoring (-not $On) -DisableBehaviorMonitoring (-not $On) -DisableIOAVProtection (-not $On)
  foreach ($try in 1..30) { if ((Get-MpComputerStatus).RealTimeProtectionEnabled -eq $On) { break }; Start-Sleep 1 }
  Get-MpComputerStatus | Select-Object AMRunningMode, RealTimeProtectionEnabled, BehaviorMonitorEnabled, AMProductVersion | Format-List | Out-String | Write-Host
  if ((Get-MpComputerStatus).RealTimeProtectionEnabled -ne $On) { throw "Defender did not switch to $On" }
}
# One quick launch first: without a page to measure, the rest would only waste time.
node @common --runs 1 --label check --out "$out/check.jsonl"
if ($LASTEXITCODE) { throw 'The benchmark cannot reach the page' }
switch ($Name) {
  'warm-large' { Set-Defender $true; node @common --runs 20 }
  'warm-empty' { Set-Defender $true; node @common --runs 20 }
  'parts' { Set-Defender $true; node @common --runs 7 }
  'empty-cache' { Set-Defender $true; node @common --runs 8 --before-each $empty }
  'fresh-copy' { Set-Defender $true; node @common --runs 6 --fresh-copy }
  'web' { Set-Defender $true; node @common --runs 2 --web-trace "$out/traces" --hold 12000; node @common --runs 2 --label cpu --cpu-prof; Copy-Item artifacts/launch/cpu $out -Recurse }
  'video' { Set-Defender $true; choco install ffmpeg -y --no-progress | Select-Object -Last 3; ./tools/launch-lab/video.ps1 $out $empty }
  'trace' {
    Set-Defender $true
    foreach ($side in $Sides) {
      foreach ($state in 'fresh', 'warm') {
        $start = "wpr.exe -start GeneralProfile -start DiskIO -start FileIO -filemode; wpr.exe -start `"`$env:SystemRoot\System32\WindowsPowerShell\v1.0\Modules\DefenderPerformance\MSFT_MpPerformanceRecording.wprp!Scans.Light`" -filemode -instancename MSFT_MpPerformanceRecording"
        [string[]]$extra = if ($state -eq 'fresh') { '--fresh-copy' }
        node scripts/bench-launch.mjs --app "$side=artifacts/apps/$side" --seed artifacts/apps/before/agentd/dist --profile large --label "trace-$state" --out "$out/trace.jsonl" --runs 1 --before-each $start @extra
        wpr.exe -stop "$PWD\$out\$side-$state.etl"
        wpr.exe -stop "$PWD\$out\$side-$state-defender.etl" -instancename MSFT_MpPerformanceRecording
        Get-MpPerformanceReport -Path "$PWD\$out\$side-$state-defender.etl" -TopFiles 40 -TopExtensions 20 -TopProcesses 20 -TopScans 40 | Out-File "$out/$side-$state-defender.txt" -Width 260
      }
    }
  }
}
# A failed launch is a result too. It stays in the file with its errors.
exit 0
