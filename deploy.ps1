# Installs the built .eap on the camera and starts it. The camera and its admin account come from
# camera.env in this folder (never committed):
#   ip: 10.0.0.48
#   username: root
#   password: ...
# Few calls on purpose: AXIS OS blocks a client for minutes after about 5 requests to the same URL
# in 30 seconds (System.PreventDoSAttack).
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Test-Path camera.env)) { throw 'Create camera.env first (ip, username, password)' }
$cfg = @{}
Get-Content camera.env | Where-Object { $_ -match '^\s*([A-Za-z_]+)\s*[:=]\s*(.*)$' } | ForEach-Object { $cfg[$Matches[1].ToLower()] = $Matches[2].Trim() }
$eap = Get-ChildItem build -Filter *.eap | Sort-Object LastWriteTime | Select-Object -Last 1
if (-not $eap) { throw 'No .eap found. Run .\build.ps1 first' }
$auth = "$($cfg.username):$($cfg.password)"
$base = "https://$($cfg.ip)/axis-cgi/applications"

function Invoke-Camera([string]$what, [string[]]$curlArgs, [int]$seconds = 60) {
  $out = curl.exe -sS -k -m $seconds --anyauth -u $auth @curlArgs
  if ($LASTEXITCODE) { throw "$what failed: curl exit $LASTEXITCODE" }
  "$out".Trim()
}

# The app is not signed, so the camera must accept unsigned apps (AXIS OS 12 refuses them by default).
Write-Host 'Allowing unsigned apps:' (Invoke-Camera 'AllowUnsigned' @("$base/config.cgi?action=set&name=AllowUnsigned&value=true"))
# Stop a running copy first; an error here only means it was not running or not installed.
Write-Host 'Stopping the old version:' (Invoke-Camera 'Stop' @("$base/control.cgi?action=stop&package=microservices"))
Write-Host "Installing $($eap.Name) on $($cfg.ip)"
# Installing can take minutes while the camera is busy; cutting it short leaves no app at all.
$answer = Invoke-Camera 'Upload' @('-F', "packfil=@build/$($eap.Name)", "$base/upload.cgi") 600
Write-Host $answer
if ($answer -notmatch '^OK') { throw "The camera refused the package: $answer" }
# "Error: 6" means already running, which is fine.
Write-Host 'Starting:' (Invoke-Camera 'Start' @("$base/control.cgi?action=start&package=microservices"))
Write-Host ''
Write-Host "Open https://$($cfg.ip)/local/microservices/ui/"
Write-Host "App log: https://$($cfg.ip)/axis-cgi/admin/systemlog.cgi?appname=microservices"
