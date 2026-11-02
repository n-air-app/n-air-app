param([string]$BinaryDirectory)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $BinaryDirectory) { $BinaryDirectory = Join-Path (Split-Path $PSScriptRoot -Parent) 'build-upstream' }
$child = Join-Path $BinaryDirectory 'obs-build'
$install = Get-Content -LiteralPath (Join-Path $child 'plugins\cmake_install.cmake') -Raw
if ($install.Contains('frontend-tools/cmake_install.cmake')) { throw 'Frontend tools remains in official install traversal' }
$modules = Get-Content -LiteralPath (Join-Path $child 'libobs\obs-core-modules.c') -Raw
if ($modules.Contains('"frontend-tools"') -or -not $modules.Contains('"obs-browser"')) { throw 'Headless core module registry incorrect' }
[xml]$bundle = Get-Content -LiteralPath (Join-Path $child 'nair-obs-runtime-bundle.vcxproj') -Raw
if (@($bundle.SelectNodes("//*[local-name()='ProjectReference']") | Where-Object { $_.GetAttribute('Include') -match 'frontend-tools' }).Count) { throw 'Bundle still builds frontend-tools' }
$projects = @(
  @('plugins\win-capture\get-graphics-offsets\get-graphics-offsets.vcxproj', 'graphics-hook'),
  @('plugins\win-capture\inject-helper\inject-helper.vcxproj', 'get-graphics-offsets'),
  @('plugins\win-dshow\virtualcam-module\obs-virtualcam-module.vcxproj', 'inject-helper')
)
foreach ($edge in $projects) {
  [xml]$project = Get-Content -LiteralPath (Join-Path $child $edge[0]) -Raw
  $references = @($project.SelectNodes("//*[local-name()='ProjectReference']") | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($_.GetAttribute('Include')) })
  if ($edge[1] -notin $references) { throw "Missing nested-build serialization edge: $($edge[0]) -> $($edge[1])" }
}
$external = Get-Content -LiteralPath (Join-Path $BinaryDirectory 'obs_upstream_runtime.vcxproj') -Raw
if ($external.IndexOf('prune-upstream-runtime.ps1') -lt 0 -or $external.IndexOf('prune-upstream-runtime.ps1') -gt $external.IndexOf('verify-upstream-runtime.ps1')) { throw 'Cleanup not scheduled before verification' }
$fixture = Join-Path $BinaryDirectory 'headless-cleanup-test\build-upstream\upstream-runtime'
if (Test-Path -LiteralPath $fixture) { throw 'Existing test fixture preserved' }
try {
  New-Item -ItemType Directory -Path (Join-Path $fixture 'core\frontend-tools') -Force | Out-Null
  New-Item -ItemType Directory -Path (Join-Path $fixture 'core\obs-browser') -Force | Out-Null
  Set-Content -LiteralPath (Join-Path $fixture 'core\frontend-tools\frontend-tools.dll') -Value 'fixture'
  & (Join-Path $PSScriptRoot 'prune-upstream-runtime.ps1') -RuntimeDirectory $fixture
  if ((Test-Path -LiteralPath (Join-Path $fixture 'core\frontend-tools')) -or -not (Test-Path -LiteralPath (Join-Path $fixture 'core\obs-browser'))) { throw 'Cleanup removed incorrect paths' }
} finally { Remove-Item -LiteralPath (Join-Path $BinaryDirectory 'headless-cleanup-test') -Recurse -Force }
Write-Host 'PASS generated headless install/core registry/bundle graph, serialized x86 build edges and stale frontend cleanup (no build)'
