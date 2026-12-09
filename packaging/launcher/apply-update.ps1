Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = "Select Krishna Collection Offline Update (.kcupdate)"
$dialog.Filter = "Krishna Update Packages (*.kcupdate)|*.kcupdate|All files (*.*)|*.*"
if ($dialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) {
  exit 0
}

$DataDir = Join-Path $env:ProgramData "KrishnaCollection"
$AppDir = Split-Path -Parent $PSScriptRoot
$NodeExe = Join-Path $AppDir "runtime\node.exe"
if (-not (Test-Path $NodeExe)) { $NodeExe = "node" }

$env:KC_PACKAGED = "true"
$env:KC_DATA_DIR = $DataDir
$env:KC_APP_ROOT = $AppDir

$Worker = Join-Path $AppDir "backend\scripts\updater-worker.js"
& $NodeExe $Worker --package $dialog.FileName --app-root $AppDir
Read-Host "Update step finished. Press Enter to close"
