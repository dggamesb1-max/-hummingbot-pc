$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Vendor = Join-Path $Root "vendor"
$GwSrc = Join-Path $Vendor "gateway"
$NodeDir = Join-Path $Vendor "runtime-node"
$NodeVer = "v22.14.0"
$NodeBin = Join-Path $Root "vendor\runtime-node\node.exe"
if (-not (Test-Path $NodeBin)) { $NodeBin = "node" }

$env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" +
  [System.Environment]::GetEnvironmentVariable("Path", "User")
$env:PYTHONUTF8 = "1"

if (-not (Test-Path (Join-Path $GwSrc "package.json"))) {
  throw "Missing vendor/gateway. Run: npm run prepare:gateway"
}

Write-Host "Ensuring portable Node $NodeVer..."
New-Item -ItemType Directory -Force -Path $NodeDir | Out-Null
$nodeExe = Join-Path $NodeDir "node.exe"
if (-not (Test-Path $nodeExe)) {
  $zip = Join-Path $NodeDir "node.zip"
  $url = "https://nodejs.org/dist/$NodeVer/node-$NodeVer-win-x64.zip"
  Invoke-WebRequest -Uri $url -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath $NodeDir -Force
  $inner = Get-ChildItem $NodeDir -Directory | Where-Object { $_.Name -like "node-v*" } | Select-Object -First 1
  if ($inner) {
    Copy-Item -Force (Join-Path $inner.FullName "*") $NodeDir -Recurse
    Remove-Item -Recurse -Force $inner.FullName
  }
  Remove-Item $zip -Force -ErrorAction SilentlyContinue
}

Push-Location $GwSrc
try {
  if (-not (Test-Path "dist\index.js")) { pnpm build }
  if (-not (Test-Path "dist\src\templates\root.yml")) {
    New-Item -ItemType Directory -Force -Path "dist\src" | Out-Null
    Copy-Item -Recurse -Force "src\templates" "dist\src\templates"
  }
} finally {
  Pop-Location
}

Write-Host "Materializing Gateway (dereference symlinks) for blank-Windows packaging..."
$env:GW_FLAT_NAME = "gateway-pack"
$env:GW_NODE = $nodeExe
& $nodeExe (Join-Path $Root "scripts\flatten-gateway.js")
if ($LASTEXITCODE -ne 0) { throw "flatten-gateway failed" }

Write-Host "Runtime ready: vendor/gateway-pack + vendor/runtime-node/node.exe"
