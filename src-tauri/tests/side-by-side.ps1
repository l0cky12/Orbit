# Runs Skydocked and Skydocked Nightly together with the data folders that users have, and checks that they share nothing.
# It installs and removes both, so run it only on a computer without them.
param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][string]$NightlyInstaller, [Parameter(Mandatory)][string]$Screenshot)
$ErrorActionPreference = 'Stop'

$links = 'HKCU:\Software\Classes\orbit-bot\shell\open\command'
$apps = @{
	Stable  = @{ Name = 'Skydocked'; Program = 'skydocked'; Id = 'io.github.l0cky12.Orbit'; Home = "$env:USERPROFILE\.agentd" }
	Nightly = @{ Name = 'Skydocked Nightly'; Program = 'skydocked-nightly'; Id = 'io.github.l0cky12.Orbit.Nightly'; Home = "$env:USERPROFILE\.agentd-nightly" }
}
foreach ($app in $apps.Values) {
	$app.Folder = Join-Path $env:LOCALAPPDATA $app.Name
	foreach ($path in $app.Folder, $app.Home, "$env:APPDATA\$($app.Id)") { if (Test-Path $path) { throw "$path exists already" } }
}
Remove-Item Env:AGENTD_HOME -ErrorAction Ignore

function Wait-Until([string]$What, [scriptblock]$Test, [int]$Seconds = 60) {
	$end = (Get-Date).AddSeconds($Seconds)
	while ((Get-Date) -lt $end) {
		$found = try { & $Test } catch { $null }
		if ($found) { return $found }
		Start-Sleep -Milliseconds 500
	}
	throw "Timed out: $What"
}

function Invoke-Agentd($App, [string]$Method, [string]$Route, $Body) {
	$url = (Get-Content "$($App.Home)\endpoint.json" -Raw | ConvertFrom-Json).url
	$request = @{ Method = $Method; Uri = "$url$Route"; Headers = @{ Authorization = "Bearer $(Get-Content "$($App.Home)\token")" }; TimeoutSec = 10 }
	if ($null -ne $Body) { $request += @{ ContentType = 'application/json'; Body = ConvertTo-Json $Body -Depth 9 } }
	Invoke-RestMethod @request
}

function Start-App($App) {
	Start-Process "$($App.Folder)\$($App.Program).exe" -WorkingDirectory $env:SystemRoot
	Wait-Until "the agentd of $($App.Name) answers" { Invoke-Agentd $App GET '/v1/health' } | Out-Null
	Wait-Until "the window of $($App.Name) appears" { Get-Process $App.Program | Where-Object MainWindowTitle -eq $App.Name } | Out-Null
}

function Stop-App($App) {
	Get-Process $App.Program | Stop-Process -Force
	Wait-Until "$($App.Name) stops" { -not (Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$($App.Folder)\*" }) } | Out-Null
}

function New-Chat($App, [string]$Title) { Invoke-Agentd $App POST '/v1/sessions' @{ title = $Title } | Out-Null }
function Get-Chats($App) { ConvertTo-Json (Invoke-Agentd $App GET '/v1/sessions') -Depth 9 }

# One line for each file of the user and of the installed program, with its content.
function Get-Fingerprint($App) {
	$files = Get-ChildItem $App.Home, "$env:APPDATA\$($App.Id)", $App.Folder -Recurse -File -Force | Sort-Object FullName
	if (-not $files) { throw "$($App.Name) has no files" }
	($files | ForEach-Object { "$((Get-FileHash $_.FullName).Hash) $($_.FullName)" }) -join "`n"
}

$stable, $nightly = $apps.Stable, $apps.Nightly
New-Item -ItemType Directory $stable.Home | Out-Null
Set-Content "$($stable.Home)\config.json" '{"provider":{"kind":"fake"}}'

Start-Process $Installer -ArgumentList '/S' -Wait
$opens = (Get-Item $links).GetValue('')
Start-App $stable
New-Chat $stable 'Only in Skydocked'
Stop-App $stable
$before = Get-Fingerprint $stable

# Nightly, alone: installing, using and stopping it must leave the other app's files as they were.
Start-Process $NightlyInstaller -ArgumentList '/S' -Wait
Start-App $nightly
New-Chat $nightly 'Only in Nightly'
Stop-App $nightly
if ((Get-Fingerprint $stable) -ne $before) { throw 'Skydocked Nightly changed the files of Skydocked' }

# Both at once, and installing Nightly again must not close Skydocked.
Start-App $stable
$running = (Get-Process $stable.Program).Id
Start-App $nightly
Start-Sleep 5
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$screen = [Windows.Forms.SystemInformation]::VirtualScreen
$picture = New-Object Drawing.Bitmap $screen.Width, $screen.Height
[Drawing.Graphics]::FromImage($picture).CopyFromScreen($screen.Location, [Drawing.Point]::Empty, $screen.Size)
$picture.Save((Join-Path $PWD $Screenshot))
$chats = @{ Stable = Get-Chats $stable; Nightly = Get-Chats $nightly }
if ($chats.Stable -notmatch 'Only in Skydocked' -or $chats.Stable -match 'Only in Nightly') { throw "Skydocked has the wrong chats: $($chats.Stable)" }
if ($chats.Nightly -notmatch 'Only in Nightly' -or $chats.Nightly -match 'Only in Skydocked') { throw "Skydocked Nightly has the wrong chats: $($chats.Nightly)" }
Stop-App $nightly
Start-Process $NightlyInstaller -ArgumentList '/S' -Wait
if ((Get-Process $stable.Program).Id -ne $running) { throw 'Installing Skydocked Nightly restarted Skydocked' }
if ((Get-Item $links).GetValue('') -ne $opens) { throw 'Skydocked Nightly took over the links to Bot templates' }

Stop-App $stable
$before = Get-Fingerprint $stable
Start-Process "$($nightly.Folder)\uninstall.exe" -ArgumentList '/S' -Wait
Wait-Until 'Skydocked Nightly is removed' { -not (Test-Path $nightly.Folder) } | Out-Null
if ((Get-Fingerprint $stable) -ne $before) { throw 'Removing Skydocked Nightly changed the files of Skydocked' }
if ((Get-Item $links).GetValue('') -ne $opens) { throw 'Removing Skydocked Nightly changed the links to Bot templates' }
Start-App $stable
if ((Get-Chats $stable) -notmatch 'Only in Skydocked') { throw 'Skydocked lost its chat' }
Stop-App $stable
Start-Process "$($stable.Folder)\uninstall.exe" -ArgumentList '/S' -Wait
"$(($before -split "`n").Count) files of Skydocked stayed identical. Both apps ran together, and each had only its own chat."
