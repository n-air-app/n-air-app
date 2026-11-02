[CmdletBinding()]
param(
  [string]$ProfilePath,
  [string]$NodeDirectory,
  [string]$BuildDirectory,
  [switch]$WindowsNative,
  [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if ($ProfilePath) {
  $ProfilePath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ProfilePath)
}
. (Join-Path $PSScriptRoot 'obs-bridge-selection.ps1')
if (-not $BuildDirectory) {
  $selection = Get-ObsBridgeSelection $root
  $BuildDirectory = $selection.binaryDirectory
  Write-Host "OBS configuration: $($selection.supplier) $($selection.version) ($($selection.presetName))"
}
$BuildDirectory = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BuildDirectory)
$runtimeFile = Join-Path $BuildDirectory 'bridge-runtime-path.txt'
if (-not (Test-Path -LiteralPath $runtimeFile -PathType Leaf)) {
  throw "Configured runtime is missing: $runtimeFile. Run pnpm run native:setup, then pnpm run native:compile first."
}
$runtime = [IO.File]::ReadAllText($runtimeFile).Trim()
if (-not [IO.Path]::IsPathRooted($runtime)) { throw 'Configured bridge runtime must be absolute' }
$variables = @{
  NAIR_OBS_BACKEND = 'bridge'
  NAIR_OBS_BRIDGE_ADDON = Join-Path $BuildDirectory 'obs_bridge.node'
  NAIR_OBS_BRIDGE_BACKEND = Join-Path $BuildDirectory 'obs_backend.exe'
  NAIR_OBS_BRIDGE_RUNTIME = $runtime
  NAIR_WINDOWS_ADDON = if ($WindowsNative) { Join-Path $BuildDirectory 'nair_windows.node' } else { $null }
  NAIR_CACHE_DIR = if ($ProfilePath) { $ProfilePath } else { $null }
}
foreach ($name in @('NAIR_OBS_BRIDGE_ADDON', 'NAIR_OBS_BRIDGE_BACKEND', 'NAIR_OBS_BRIDGE_RUNTIME')) {
  if (-not (Test-Path -LiteralPath $variables[$name])) {
    throw "Required bridge resource is missing: $($variables[$name])"
  }
}
if ($WindowsNative -and -not (Test-Path -LiteralPath $variables.NAIR_WINDOWS_ADDON -PathType Leaf)) {
  throw "Windows addon is missing: $($variables.NAIR_WINDOWS_ADDON). Rebuild the native targets first."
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
  if ($LASTEXITCODE -ne 0 -or [version]$nodeVersion -lt [version]'24.14.0' -or ([version]$nodeVersion).Major -notin @(24, 26)) {
    throw "Node.js 24 (>=24.14.0) or 26 is required (current: $nodeVersion). Use -NodeDirectory to select a supported Node.js version."
  }
  Get-Command pnpm -ErrorAction Stop | Out-Null
  Write-Host "OBS backend: bridge"
  Write-Host "Windows functions: $(if ($WindowsNative) { 'nair_windows.node (experimental)' } else { 'existing native packages' })"
  if ($ProfilePath) {
    Write-Host "Profile: $(Join-Path $ProfilePath 'nair-client') (isolated)"
  } else {
    Write-Host 'Profile: normal N Air saved data (settings changes will be saved there)'
  }
  if ($CheckOnly) {
    Write-Host 'Startup prerequisites checked. Application was not launched.'
    return
  }
  if ($ProfilePath -and -not (Test-Path -LiteralPath $ProfilePath)) {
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
