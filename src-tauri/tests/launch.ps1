# Installs Skydocked for the current user, checks the window, agentd and the command sandbox, and removes Skydocked.
# It replaces an installed Skydocked, so run it only on a computer without one.
param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][string]$Screenshot, [switch]$Nightly)
$ErrorActionPreference = 'Stop'

$name, $program = if ($Nightly) { 'Skydocked Nightly', 'skydocked-nightly' } else { 'Skydocked', 'skydocked' }
$folder = Join-Path $env:LOCALAPPDATA $name
$registry = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$name"
$links = 'HKCU:\Software\Classes\orbit-bot'
$newLinks = 'HKCU:\Software\Classes\skydocked-bot'
$startup = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$startupName = 'io.github.l0cky12.Orbit'
$shortcut = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\$name.lnk"
if (Test-Path $folder) { throw "$folder exists already" }

$env:AGENTD_HOME = Join-Path ([IO.Path]::GetTempPath()) "skydocked launch $PID"
New-Item -ItemType Directory $env:AGENTD_HOME | Out-Null
Set-Content "$env:AGENTD_HOME\config.json" '{"port":0,"provider":{"kind":"fake"}}'

function Wait-Until([string]$What, [scriptblock]$Test, [int]$Seconds = 60) {
	$end = (Get-Date).AddSeconds($Seconds)
	while ((Get-Date) -lt $end) {
		$found = try { & $Test } catch { $null }
		if ($found) { return $found }
		Start-Sleep -Milliseconds 500
	}
	throw "Timed out: $What"
}

function Invoke-Agentd([string]$Method, [string]$Route, $Body) {
	$url = (Get-Content "$env:AGENTD_HOME\endpoint.json" -Raw | ConvertFrom-Json).url
	$request = @{ Method = $Method; Uri = "$url$Route"; Headers = @{ Authorization = "Bearer $(Get-Content "$env:AGENTD_HOME\token")" }; TimeoutSec = 10 }
	if ($null -ne $Body) { $request += @{ ContentType = 'application/json'; Body = ConvertTo-Json $Body -Depth 9 } }
	Invoke-RestMethod @request
}

function Get-Installed { Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$folder\*" } }

function Start-Skydocked {
	Start-Process "$folder\$program.exe" -WorkingDirectory $env:SystemRoot
	Wait-Until 'agentd answers' { Invoke-Agentd GET '/v1/health' } | Out-Null
	Wait-Until 'the window appears' { Get-Process $program | Where-Object MainWindowTitle -eq $name }
}

function Save-Screenshot {
	Add-Type -AssemblyName System.Windows.Forms, System.Drawing
	$screen = [Windows.Forms.SystemInformation]::VirtualScreen
	$picture = New-Object Drawing.Bitmap $screen.Width, $screen.Height
	[Drawing.Graphics]::FromImage($picture).CopyFromScreen($screen.Location, [Drawing.Point]::Empty, $screen.Size)
	$picture.Save((Join-Path $PWD $Screenshot))
}

function Test-CommandSandbox {
	$session = (Invoke-Agentd POST '/v1/sessions' @{}).id
	$command = @{ program = 'cmd.exe'; args = @('/d', '/c', 'cd & echo made> made.txt & type ..\token C:\Windows\System32\config\SAM') }
	Invoke-Agentd POST "/v1/sessions/$session/messages" @{ text = "call run_command $(ConvertTo-Json $command -Compress)" } | Out-Null
	$call = Wait-Until 'the command waits for approval' { (Invoke-Agentd GET "/v1/sessions/$session").approvals[0].callId }
	Invoke-Agentd POST "/v1/sessions/$session/approvals/$call" @{ decision = 'approve'; note = '' } | Out-Null
	Wait-Until 'the turn ends' { (Invoke-Agentd GET "/v1/sessions/$session").lastTurn } | Out-Null
	$result = (Invoke-Agentd GET "/v1/sessions/$session/events").events | Where-Object kind -eq 'tool_result'
	if ($result.output -notlike "exit code 1`nstdout:`nW:\*") { throw "Unexpected output of the command: $($result.output)" }
	if (-not (Test-Path "$env:AGENTD_HOME\workspace\made.txt")) { throw 'The command did not write to the workspace' }
}

# Makes the installed Skydocked look like Orbit, which had another program name, and leaves it running.
function Set-Orbit {
	Copy-Item "$folder\$program.exe" "$folder\orbit.exe"
	Remove-Item "$folder\$program.exe"
	Set-ItemProperty $registry MainBinaryName 'orbit.exe'
	$shell = New-Object -ComObject WScript.Shell
	$link = $shell.CreateShortcut($shortcut)
	$link.TargetPath = "$folder\orbit.exe"
	$link.Save()
	Start-Process "$folder\orbit.exe" -WorkingDirectory $env:SystemRoot
	Wait-Until 'agentd of Orbit answers' { Invoke-Agentd GET '/v1/health' } | Out-Null
	# The copy is the new version, which moves the login entry when it starts. The old version would not.
	Set-ItemProperty $startup $startupName "`"\\?\$folder\orbit.exe`" --at-login"
}

function Test-OrbitIsReplaced {
	if (Get-Process orbit -ErrorAction Ignore) { throw 'The update left Orbit running' }
	if (Test-Path "$folder\orbit.exe") { throw 'The update left orbit.exe' }
	$starts = (Get-Item $startup).GetValue($startupName)
	if ($starts -ne "`"$folder\$program.exe`" --at-login") { throw "Windows starts $starts at login" }
	$target = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut).TargetPath
	if ($target -ne "$folder\$program.exe") { throw "The shortcut opens $target" }
	Remove-ItemProperty $startup $startupName
}

foreach ($run in 'install', 'update from Orbit') {
	$updates = $run -eq 'update from Orbit' -and -not $Nightly
	if ($updates) { Set-Orbit }
	Start-Process $Installer -ArgumentList '/S' -Wait
	foreach ($path in "$folder\$program.exe", "$folder\node.exe", "$folder\agentd\dist\orbit-storage.exe", $registry, $shortcut) {
		if (-not (Test-Path $path)) { throw "$run did not create $path" }
	}
	if ($updates) { Test-OrbitIsReplaced }
	if ($Nightly) {
		if (Test-Path $links) { throw 'Skydocked Nightly took over the links to Bot templates' }
		continue
	}
	foreach ($key in $links, $newLinks) { if (-not (Test-Path $key)) { throw "$run did not create $key" } }
	$opens = (Get-Item "$links\shell\open\command").GetValue('')
	if ($opens -notmatch [regex]::Escape("$folder\skydocked.exe") -or $opens -notmatch '%1') { throw "A link to a Bot template opens $opens" }
}

Start-Skydocked | Out-Null
Test-CommandSandbox
Start-Sleep 5
Save-Screenshot
foreach ($run in 1..2) {
	Get-Process $program | Stop-Process -Force
	Wait-Until "agentd stops with $name" { -not (Get-Installed) } 30 | Out-Null
	if ($run -eq 1) { Start-Skydocked | Out-Null }
}

Start-Process "$folder\uninstall.exe" -ArgumentList '/S' -Wait
Wait-Until "$name is removed" { -not ((Test-Path $folder) -or (Test-Path $registry) -or (Test-Path $links) -or (Test-Path $newLinks) -or (Test-Path $shortcut)) } | Out-Null
if (-not (Test-Path "$env:AGENTD_HOME\workspace\made.txt")) { throw "Removing $name deleted the files of the user" }
"$name installs, runs commands in the sandbox, stops agentd with the app, and leaves only the files of the user."
