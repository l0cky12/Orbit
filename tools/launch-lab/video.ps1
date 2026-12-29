# Films one launch of each side on the desktop, and puts them next to each other with a timer that starts when the app starts.
param([Parameter(Mandatory)][string]$Out, [Parameter(Mandatory)][ValidateSet('warm', 'cold')][string]$State, [string]$Empty)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force $Out | Out-Null
# Defender forgets what it scanned when its settings change, so the first launch after that is not an ordinary one.
node scripts/bench-launch.mjs --app before=artifacts/apps/before --app after=artifacts/apps/after --seed artifacts/apps/before/agentd/dist --profile large --label check --runs 2 | Out-Host
  $films = foreach ($side in 'before', 'after') {
    $film = "$Out/$state-$side.mkv"
    $log = "$Out/$state-$side.log"
    # The capture runs for the whole time, so that both sides pay the same for it.
    $camera = Start-Process ffmpeg -PassThru -WindowStyle Hidden -RedirectStandardError $log -ArgumentList "-y -f gdigrab -framerate 30 -t 110 -i desktop -c:v libx264 -preset ultrafast -crf 20 $film"
    Start-Sleep 3
    [string[]]$extra = if ($state -eq 'cold') { '--before-each', $Empty }
    node scripts/bench-launch.mjs --app "$side=artifacts/apps/$side" --seed artifacts/apps/before/agentd/dist --profile large --label "video-$state" --runs 1 --hold 4000 --out "$Out/video.jsonl" @extra | Out-Host
    $camera.WaitForExit()
    $record = Get-Content "$Out/video.jsonl" -Tail 1 | ConvertFrom-Json -DateKind String
    $launched = [DateTimeOffset]::Parse($record.at).ToUnixTimeMilliseconds() / 1000
    $filmed = [double]([regex]::Match((Get-Content $log -Raw), 'start: ([\d.]+)').Groups[1].Value)
    @{ side = $side; film = $film; from = $launched - $filmed; record = $record }
  }
  $length = [math]::Ceiling(($films.record.C | Measure-Object -Maximum).Maximum / 1000 + 1.5)
  $filters = foreach ($n in 0, 1) {
    $style = "fontfile='C\:/Windows/Fonts/consola.ttf':fontcolor=white:box=1:boxcolor=black:boxborderw=10"
    "[${n}:v]setpts=PTS-STARTPTS,fps=30,scale=960:-2,drawtext=${style}:fontsize=30:x=16:y=16:text='$($films[$n].side)  %{pts\:flt} s'[v$n]"
  }
  $from = $films | ForEach-Object { $_.from.ToString('0.000', [cultureinfo]::InvariantCulture) }
  ffmpeg -y -loglevel warning -ss $from[0] -t $length -i $films[0].film -ss $from[1] -t $length -i $films[1].film -filter_complex "$($filters -join ';');[v0][v1]hstack" -c:v libx264 -crf 20 -pix_fmt yuv420p -movflags +faststart "$Out/$state.mp4"
  if ($LASTEXITCODE) { throw "No $state video" }
