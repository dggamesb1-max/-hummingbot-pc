$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Vendor = Join-Path $Root "vendor"
$Gw = Join-Path $Vendor "gateway"
$Ready = Join-Path $Vendor "gateway-READY.txt"
$GatewayBranch = "development"
$Passphrase = "hummingbot"
$GitBash = @(
  "${env:ProgramFiles}\Git\bin\bash.exe",
  "${env:ProgramFiles(x86)}\Git\bin\bash.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

$env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" +
  [System.Environment]::GetEnvironmentVariable("Path", "User")
$env:PYTHONUTF8 = "1"

New-Item -ItemType Directory -Force -Path $Vendor | Out-Null

function Assert-Cmd([string]$Name) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Missing command: $Name"
  }
}

function Ensure-Pnpm {
  if (Get-Command pnpm.cmd -ErrorAction SilentlyContinue) { return (Get-Command pnpm.cmd).Source }
  if (Get-Command pnpm -ErrorAction SilentlyContinue) { return (Get-Command pnpm).Source }
  Assert-Cmd npm
  Write-Host "Installing pnpm globally..."
  npm install -g pnpm
  return (Get-Command pnpm.cmd).Source
}

Assert-Cmd node
Assert-Cmd git

$nodeVer = node -v
Write-Host "Node $nodeVer"
$nodeMajor = [int]($nodeVer -replace '^v', '' -split '\.' | Select-Object -First 1)
if ($nodeMajor -lt 22) {
  Write-Warning "Gateway requires Node >= 22 (engines in package.json). Install OpenJS.NodeJS.22 via winget and re-run."
}

if (-not (Test-Path (Join-Path $Gw ".git"))) {
  Write-Host "Cloning hummingbot/gateway (branch $GatewayBranch)..."
  if (Test-Path $Gw) { Remove-Item -Recurse -Force $Gw }
  git clone --depth 1 -b $GatewayBranch https://github.com/hummingbot/gateway.git $Gw
} else {
  Write-Host "Gateway repo exists; pulling latest on $GatewayBranch..."
  Push-Location $Gw
  git fetch --depth 1 origin $GatewayBranch
  git checkout $GatewayBranch 2>$null
  git reset --hard "origin/$GatewayBranch"
  Pop-Location
}

$pnpmCmd = Ensure-Pnpm
Write-Host "Using pnpm: $pnpmCmd"

Push-Location $Gw
try {
  Write-Host "pnpm install..."
  & $pnpmCmd install
  if ($LASTEXITCODE -ne 0) {
    Write-Warning "pnpm install failed; retrying with --force (USB/native modules)..."
    & $pnpmCmd install --force
  }

  Write-Host "pnpm build..."
  & $pnpmCmd build

  $tplSrc = Join-Path $Gw "src\templates"
  $tplDst = Join-Path $Gw "dist\src\templates"
  if ((Test-Path $tplSrc) -and -not (Test-Path (Join-Path $tplDst "server.yml"))) {
    New-Item -ItemType Directory -Force -Path (Split-Path $tplDst) | Out-Null
    Copy-Item -Recurse -Force $tplSrc $tplDst
    Write-Host "Templates copied to dist/src/templates (Windows fallback)"
  }

  if ($GitBash) {
    Write-Host "gateway-setup.sh --with-defaults..."
    & $GitBash ./gateway-setup.sh --with-defaults
  } else {
    Write-Warning "Git Bash not found; skip setup:with-defaults or run interactively after installing Git for Windows."
  }
} finally {
  Pop-Location
}

$size = (Get-ChildItem $Gw -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
$sizeMb = [math]::Round(($size / 1MB), 1)
$commit = try { git -C $Gw rev-parse --short HEAD } catch { "unknown" }

@"
Gateway prepared: $Gw
Branch: $GatewayBranch @ $commit
SizeMB: $sizeMb
Start: cd vendor/gateway && pnpm start --passphrase=$Passphrase --dev
Port: 15888
Node: $nodeVer
PreparedAt: $(Get-Date -Format o)
"@ | Set-Content -Path $Ready -Encoding UTF8

Write-Host "Done. See $Ready"