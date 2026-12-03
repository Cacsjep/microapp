# Builds the Micro Services ACAP into build\*.eap: the editor (ui/, with Node), then the script engine,
# the host and the package inside the build container (Docker; no folder is shared with it).
#   .\build.ps1           everything
#   .\build.ps1 -Engine   only the script engine and the generated files in build\gen, for work on this PC
# Then .\deploy.ps1 installs it on the camera named in camera.env.
param([switch]$Engine)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

# Asked this way because a failing native command with redirected errors stops Windows PowerShell 5.1.
if (-not (docker images -q microservices-build)) {
  Write-Host 'Building the build image (once, takes a few minutes)'
  docker build -t microservices-build .
  if ($LASTEXITCODE) { throw 'docker build failed' }
}
if ($Engine) {
  bash scripts/docker-build.sh engine
  if ($LASTEXITCODE) { throw 'engine build failed' }
  return
}
Write-Host '1/2 Editor'
Push-Location ui
try {
  if (-not (Test-Path node_modules)) { npm install --no-audit --no-fund; if ($LASTEXITCODE) { throw 'npm install failed' } }
  npm run build
  if ($LASTEXITCODE) { throw 'UI build failed' }
} finally { Pop-Location }
Write-Host '2/2 Engine, host and package'
bash scripts/docker-build.sh
if ($LASTEXITCODE) { throw 'build failed' }
Get-ChildItem build -Filter *.eap | ForEach-Object { Write-Host "Built $($_.FullName)" }
