param([string]$BinaryDirectory)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $BinaryDirectory) { $BinaryDirectory = Join-Path (Split-Path $PSScriptRoot -Parent) 'build-upstream-30.2.3-ninja' }
$externalProject = Get-Content -LiteralPath (Join-Path $BinaryDirectory 'obs_upstream_runtime-prefix\src\obs_upstream_runtime-stamp\obs_upstream_runtime-install-RelWithDebInfo-impl.cmake') -Raw
$runtimeCommand = '--component;Runtime'
$sharedCommand = '--component;Unspecified'
$runtimeIndex = $externalProject.IndexOf($runtimeCommand)
$sharedIndex = $externalProject.IndexOf($sharedCommand)
$verifyIndex = $externalProject.IndexOf('verify-upstream-runtime.ps1')
if ($runtimeIndex -lt 0 -or $sharedIndex -le $runtimeIndex -or $verifyIndex -le $sharedIndex) {
  throw 'Generated ExternalProject must install Runtime and Unspecified before verification'
}
$artifacts = @{
  'libobs' = 'obs.dll'
  'deps\w32-pthreads' = 'w32-pthreads.dll'
  'UI\obs-frontend-api' = 'obs-frontend-api.dll'
  'libobs-opengl' = 'libobs-opengl.dll'
}
$verifier = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'verify-upstream-runtime.ps1') -Raw
foreach ($entry in $artifacts.GetEnumerator()) {
  $script = Get-Content -LiteralPath (Join-Path $BinaryDirectory "obs-build\$($entry.Key)\cmake_install.cmake") -Raw
  $blocks = [regex]::Matches($script, '(?s)if\(CMAKE_INSTALL_COMPONENT STREQUAL "Unspecified" OR NOT CMAKE_INSTALL_COMPONENT\).*?file\(INSTALL DESTINATION "\$\{CMAKE_INSTALL_PREFIX\}/bin/64bit" TYPE SHARED_LIBRARY FILES "([^"]+)"\)')
  $matching = @($blocks | Where-Object { [IO.Path]::GetFileName($_.Groups[1].Value) -eq $entry.Value })
  if ($matching.Count -ne 1) { throw "Official shared-library component mapping changed: $($entry.Value)" }
  if (-not (Test-Path -LiteralPath $matching[0].Groups[1].Value -PathType Leaf)) { throw "Built shared library missing: $($entry.Value)" }
  if (-not $verifier.Contains("bin\64bit\$($entry.Value)")) { throw "Runtime verifier missing: $($entry.Value)" }
}
Write-Host 'PASS official Unspecified shared-library mappings, built DLLs, verifier contract and generated install command order (not an install/build test)'
