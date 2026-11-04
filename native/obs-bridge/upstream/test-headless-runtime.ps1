param([string]$BinaryDirectory)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $BinaryDirectory) { $BinaryDirectory = Join-Path (Split-Path $PSScriptRoot -Parent) 'build-upstream-30.2.3-ninja' }
$child = Join-Path $BinaryDirectory 'obs-build'
$cache = Get-Content -LiteralPath (Join-Path $child 'CMakeCache.txt') -Raw
if ($cache -notmatch '(?m)^CMAKE_GENERATOR_PLATFORM:INTERNAL=\r?$' -or
    $cache -notmatch '(?m)^CMAKE_HAVE_LIBC_PTHREAD:INTERNAL=') {
  throw 'Ninja compiler checks must complete without a Visual Studio generator platform'
}
$install = Get-Content -LiteralPath (Join-Path $child 'UI\cmake_install.cmake') -Raw
if ($install.Contains('frontend-tools/cmake_install.cmake')) { throw 'Frontend tools remains in official install traversal' }
$graph = Get-Content -LiteralPath (Join-Path $child 'build.ninja') -Raw
$bundle = [regex]::Match($graph, '(?m)^build nair-obs-runtime-bundle[.]exe:.*$').Value
if (-not $bundle -or $bundle.Contains('frontend-tools')) { throw 'Invalid headless bundle dependency graph' }
$projects = @(
  @('get-graphics-offsets', 'graphics-hook'),
  @('inject-helper', 'get-graphics-offsets'),
  @('obs-virtualcam-module', 'inject-helper')
)
foreach ($edge in $projects) {
  $rule = [regex]::Match($graph, "(?m)^build cmake_object_order_depends_target_$($edge[0]):.*$").Value
  if (-not $rule.Contains($edge[1])) { throw "Missing nested-build serialization edge: $($edge[0]) -> $($edge[1])" }
}
$external = Get-Content -LiteralPath (Join-Path $BinaryDirectory 'obs_upstream_runtime-prefix\src\obs_upstream_runtime-stamp\obs_upstream_runtime-install-RelWithDebInfo-impl.cmake') -Raw
if ($external.IndexOf('prune-upstream-runtime.ps1') -lt 0 -or $external.IndexOf('prune-upstream-runtime.ps1') -gt $external.IndexOf('verify-upstream-runtime.ps1')) { throw 'Cleanup not scheduled before verification' }
$fixture = Join-Path $BinaryDirectory 'headless-cleanup-test\build-upstream-30.2.3-ninja\upstream-runtime'
if (Test-Path -LiteralPath $fixture) { throw 'Existing test fixture preserved' }
try {
  New-Item -ItemType Directory -Path (Join-Path $fixture 'obs-plugins\64bit') -Force | Out-Null
  Set-Content -LiteralPath (Join-Path $fixture 'obs-plugins\64bit\obs-browser.dll') -Value 'fixture'
  Set-Content -LiteralPath (Join-Path $fixture 'obs-plugins\64bit\frontend-tools.dll') -Value 'fixture'
  & (Join-Path $PSScriptRoot 'prune-upstream-runtime.ps1') -RuntimeDirectory $fixture
  if ((Test-Path -LiteralPath (Join-Path $fixture 'obs-plugins\64bit\frontend-tools.dll')) -or -not (Test-Path -LiteralPath (Join-Path $fixture 'obs-plugins\64bit\obs-browser.dll'))) { throw 'Cleanup removed incorrect paths' }
} finally { Remove-Item -LiteralPath (Join-Path $BinaryDirectory 'headless-cleanup-test') -Recurse -Force }
Write-Host 'PASS generated headless install/bundle graph, serialized x86 build edges and stale frontend cleanup (no build)'
