[CmdletBinding()]
param(
  [string]$ProfilePath,
  [string]$NodeDirectory,
  [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $ProfilePath) {
  $ProfilePath = Join-Path $root '.local\nair-obs\manual-profile'
}
$ProfilePath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ProfilePath)
$variables = @{
  NAIR_OBS_BACKEND = 'bridge'
  NAIR_OBS_BRIDGE_ADDON = Join-Path $root 'native\obs-bridge\build\obs_bridge.node'
  NAIR_OBS_BRIDGE_BACKEND = Join-Path $root 'native\obs-bridge\build\obs_backend.exe'
  NAIR_OBS_BRIDGE_RUNTIME = Join-Path $root 'native\obs-bridge\build\mux-core-runtime'
  NAIR_CACHE_DIR = $ProfilePath
}
foreach ($name in @('NAIR_OBS_BRIDGE_ADDON', 'NAIR_OBS_BRIDGE_BACKEND', 'NAIR_OBS_BRIDGE_RUNTIME')) {
  if (-not (Test-Path -LiteralPath $variables[$name])) {
    throw "Required bridge resource is missing: $($variables[$name])"
  }
}

$previous = @{}
foreach ($name in $variables.Keys) {
  $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
$previousPath = $env:PATH
try {
  if ($NodeDirectory) {
    if (-not (Test-Path -LiteralPath (Join-Path $NodeDirectory 'node.exe'))) {
      throw "Node executable is missing in: $NodeDirectory"
    }
    $env:PATH = "$NodeDirectory;$env:PATH"
  }
  $nodeVersion = & node -p 'process.versions.node'
  if ($LASTEXITCODE -ne 0 -or [version]$nodeVersion -lt [version]'24.14.0' -or [version]$nodeVersion -ge [version]'25.0.0') {
    throw "Node.js >=24.14.0 <25 is required (current: $nodeVersion). Use -NodeDirectory to select Node.js 24."
  }
  Get-Command pnpm -ErrorAction Stop | Out-Null
  Write-Host "OBS backend: bridge"
  Write-Host "Profile: $ProfilePath"
  if ($CheckOnly) {
    Write-Host 'Startup prerequisites checked. Application was not launched.'
    return
  }
  if (-not (Test-Path -LiteralPath $ProfilePath)) {
    New-Item -ItemType Directory -Path $ProfilePath -Force | Out-Null
  }
  foreach ($name in $variables.Keys) {
    [Environment]::SetEnvironmentVariable($name, $variables[$name], 'Process')
  }
  Push-Location $root
  try {
    & pnpm start
    if ($LASTEXITCODE -ne 0) {
      throw "N Air exited with code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }
} finally {
  foreach ($name in $previous.Keys) {
    if ($null -eq $previous[$name]) {
      Remove-Item -LiteralPath "Env:\$name" -ErrorAction SilentlyContinue
    } else {
      [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
    }
  }
  $env:PATH = $previousPath
}
