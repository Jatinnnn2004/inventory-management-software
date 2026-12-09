$DataDir = Join-Path $env:ProgramData "KrishnaCollection"
$AppDir = Split-Path -Parent $PSScriptRoot
$NodeExe = Join-Path $AppDir "runtime\node.exe"
if (-not (Test-Path $NodeExe)) { $NodeExe = "node" }

$env:KC_PACKAGED = "true"
$env:KC_DATA_DIR = $DataDir
$env:KC_APP_ROOT = $AppDir

& $NodeExe -e "const { createBackupSnapshot } = require('$($AppDir.Replace('\','\\'))\\backend\\src\\utils\\backup'); createBackupSnapshot(undefined, { reason: 'startmenu' }).then(r => { console.log('Backup created:', r.filePath); process.exit(0); }).catch(e => { console.error(e); process.exit(1); });"
Read-Host "Press Enter to close"
