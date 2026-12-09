$ErrorActionPreference = "SilentlyContinue"
$DataDir = Join-Path $env:ProgramData "KrishnaCollection"
$ConfigPath = Join-Path $DataDir "config.json"
$AppDir = Split-Path -Parent $PSScriptRoot
$ClientConfigPath = Join-Path $AppDir "client\config.json"

$Port = 5050
if (Test-Path $ConfigPath) {
  try {
    $cfg = Get-Content $ConfigPath -Raw | ConvertFrom-Json
    if ($cfg.port) { $Port = [int]$cfg.port }
  } catch {}
}

$SupportPhone = ""
$ShopTitle = "Krishna Collection"
if (Test-Path $ClientConfigPath) {
  try {
    $cCfg = Get-Content $ClientConfigPath -Raw | ConvertFrom-Json
    if ($cCfg.support_phone) { $SupportPhone = $cCfg.support_phone }
    if ($cCfg.appTitle) { $ShopTitle = $cCfg.appTitle }
  } catch {}
}

$HealthUrl = "http://127.0.0.1:$Port/api/health"
$AppUrl = "http://localhost:$Port"

# Single-instance guard: prevent opening a second app window on rapid double-click
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinFocus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
}
"@

$existing = Get-Process chrome, msedge -ErrorAction SilentlyContinue | Where-Object {
  $_.MainWindowTitle -like "*$ShopTitle*" -and $_.MainWindowHandle -ne [IntPtr]::Zero
} | Select-Object -First 1
if ($existing) {
  [WinFocus]::ShowWindowAsync($existing.MainWindowHandle, 9) | Out-Null
  [WinFocus]::SetForegroundWindow($existing.MainWindowHandle) | Out-Null
  exit 0
}

function Test-ServerHealth {
  try {
    $resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 2
    return ($resp.StatusCode -eq 200)
  } catch {
    return $false
  }
}

if (-not (Test-ServerHealth)) {
  try {
    $svc = Get-Service -Name "KrishnaCollection" -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -ne "Running") {
      Start-Service -Name "KrishnaCollection"
    }
  } catch {}

  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    if (Test-ServerHealth) { break }
    Start-Sleep -Milliseconds 700
  }
}

if (-not (Test-ServerHealth)) {
  $LogsPath = Join-Path $DataDir "logs"
  $HelpHtml = Join-Path $env:TEMP "kc-app-not-running.html"
  $PhoneLine = if ($SupportPhone) { "Support Phone: <strong>$SupportPhone</strong>" } else { "Contact your system administrator or developer for support." }
  $Html = @"
<!DOCTYPE html><html><head><meta charset="utf-8"><title>$ShopTitle - Service Not Running</title>
<style>body{font-family:Segoe UI,sans-serif;background:#FAF5EC;color:#3E2723;padding:40px;max-width:640px;margin:auto}
.card{background:#fff;border:1px solid #E8D5B7;border-radius:10px;padding:24px}h1{color:#4E342E;margin-top:0}code{background:#F5EBDD;padding:3px 6px;border-radius:4px}</style>
</head><body><div class="card"><h1>$ShopTitle is not running</h1>
<p>The background service <code>KrishnaCollection</code> did not respond at <code>$HealthUrl</code> within 30 seconds.</p>
<p>Try opening <strong>Start Menu &rarr; Restart Krishna Collection Service</strong>, or inspect the logs folder:<br/><code>$LogsPath</code></p>
<p>$PhoneLine</p></div></body></html>
"@
  Set-Content -Path $HelpHtml -Value $Html -Encoding UTF8
  Start-Process $HelpHtml
  exit 1
}

$ChromeExe = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LocalAppData\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

$EdgeExe = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if ($ChromeExe) {
  Start-Process -FilePath $ChromeExe -ArgumentList "--app=$AppUrl"
} elseif ($EdgeExe) {
  Start-Process -FilePath $EdgeExe -ArgumentList "--app=$AppUrl"
} else {
  Start-Process $AppUrl
}
