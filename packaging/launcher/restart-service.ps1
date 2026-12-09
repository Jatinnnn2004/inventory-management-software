$ServiceName = "KrishnaCollection"
Write-Host "Restarting $ServiceName Windows Service..."
Restart-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
if ($?) {
  Write-Host "Service restarted successfully."
} else {
  Start-Service -Name $ServiceName
}
Start-Sleep -Seconds 2
