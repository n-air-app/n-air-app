[CmdletBinding()]
param(
  [string]$ProfilePath,
  [string]$NodeDirectory,
  [string]$BuildDirectory,
  [switch]$WindowsNative,
  [switch]$RefreshStage,
  [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if ($ProfilePath) {
  $ProfilePath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ProfilePath)
}
. (Join-Path $PSScriptRoot 'obs-bridge-selection.ps1')
$selection = Get-ObsBridgeSelection $root
if (-not $BuildDirectory) {
  $BuildDirectory = $selection.binaryDirectory
}
$BuildDirectory = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BuildDirectory)
if ($BuildDirectory.TrimEnd('\', '/') -ne [IO.Path]::GetFullPath($selection.binaryDirectory).TrimEnd('\', '/')) { throw 'BuildDirectory must match the official setup selection. Run pnpm run native:setup first.' }
Assert-NoReparsePoint $BuildDirectory
Write-Host "OBS configuration: $($selection.supplier) $($selection.version) ($($selection.presetName))"
$variables = @{
  NAIR_CACHE_DIR = if ($ProfilePath) { $ProfilePath } else { $null }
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
    Write-Host 'Startup prerequisites will be verified without launching.'
  }
  if (-not $CheckOnly -and $ProfilePath -and -not (Test-Path -LiteralPath $ProfilePath)) {
    New-Item -ItemType Directory -Path $ProfilePath -Force | Out-Null
  }
  foreach ($name in $variables.Keys) {
    [Environment]::SetEnvironmentVariable($name, $variables[$name], 'Process')
  }
  Push-Location $root
  try {
    $operation = if ($CheckOnly) { 'development-check' } else { 'development-start' }
    $arguments = @((Join-Path $root 'bin\obs-bridge-package-cli.js'), $operation, $BuildDirectory)
    if ($WindowsNative) { $arguments += '--windows-native' }
    if ($RefreshStage) { $arguments += '--refresh-stage' }
    & node @arguments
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
