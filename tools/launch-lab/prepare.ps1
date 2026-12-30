# Unpacks both apps.
$ErrorActionPreference = 'Stop'
foreach ($app in 'before', 'after') { New-Item -ItemType Directory -Force "artifacts/apps/$app" | Out-Null; tar -xf "built/$app.tar" -C "artifacts/apps/$app" }
