# Unpacks both apps, and for the experiment 'parts' also mixes them so that each fix runs alone.
param([Parameter(Mandatory)][string]$Experiment)
$ErrorActionPreference = 'Stop'
function New-App([string]$Name) { New-Item -ItemType Directory -Force "artifacts/apps/$Name" | Out-Null }
foreach ($app in 'before', 'after') { New-App $app; tar -xf "built/$app.tar" -C "artifacts/apps/$app" }
if ($Experiment -ne 'parts') { return }
# Only the bundle, of the unchanged agentd.
New-App bundle; Copy-Item artifacts/apps/before/*.exe artifacts/apps/bundle
node tools/launch-lab/bundle-prototype.mjs artifacts/apps/before/agentd artifacts/apps/bundle/agentd
# Only the one storage helper and the sandbox check that runs beside the start. The code is not bundled.
New-App helper; Copy-Item artifacts/apps/before/* artifacts/apps/helper -Recurse
Copy-Item dist/* artifacts/apps/helper/agentd/dist -Recurse -Force
# Only the page that loads the open chat first and the shorter polling.
New-App page; Copy-Item artifacts/apps/after/*.exe artifacts/apps/page; Copy-Item artifacts/apps/before/agentd artifacts/apps/page -Recurse
# Everything without the code that is already compiled.
New-App uncompiled; Copy-Item artifacts/apps/after/* artifacts/apps/uncompiled -Recurse; Remove-Item artifacts/apps/uncompiled/agentd/dist/compiled -Recurse
