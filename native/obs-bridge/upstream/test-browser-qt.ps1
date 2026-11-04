param([string]$BinaryDirectory)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $BinaryDirectory) { $BinaryDirectory = Join-Path (Split-Path $PSScriptRoot -Parent) 'build-upstream-30.2.3-ninja\obs-build' }
$cache = Get-Content -LiteralPath (Join-Path $BinaryDirectory 'CMakeCache.txt') -Raw
foreach ($setting in @('ENABLE_UI:BOOL=OFF', 'ENABLE_BROWSER:BOOL=ON', 'ENABLE_BROWSER_PANELS:BOOL=OFF')) {
  if (-not $cache.Contains($setting)) { throw "Expected headless browser setting: $setting" }
}
$evidence = Get-Content -LiteralPath (Join-Path $BinaryDirectory 'nair-browser-qt-RelWithDebInfo.txt') -Raw
if ($evidence -notmatch '(?m)^links=.*Qt6::Widgets') { throw 'Browser target missing Qt6::Widgets linkage' }
function Test-ApplicationHeader([string[]]$Directories) {
  foreach ($directory in $Directories) {
    # Generated text may use CRLF; MSVC external include paths may be quoted.
    $path = $directory.Trim().Trim('"')
    if ($path -and $path -notmatch '^%\(|^\$\(' -and (Test-Path -LiteralPath (Join-Path $path 'QApplication'))) {
      return $true
    }
  }
  return $false
}
$includes = (($evidence -split '\r?\n' | Where-Object { $_.StartsWith('includes=') }) -replace '^includes=', '') -split ';'
if (-not (Test-ApplicationHeader $includes)) {
  throw 'Browser target cannot locate QApplication through its generated include directories'
}
$graph = Get-Content -LiteralPath (Join-Path $BinaryDirectory 'build.ninja') -Raw
$compile = [regex]::Match($graph, '(?ms)^build .*obs-browser[.]dir.*browser-app[.]cpp[.]obj:.*?(?=\r?\n\r?\n)').Value
$compilerIncludes = @([regex]::Matches($compile, '(?:-external:I|-I)(?:"([^"]+)"|([^\s]+))') | ForEach-Object {
  if ($_.Groups[1].Success) { $_.Groups[1].Value } else { $_.Groups[2].Value }
})
if (-not (Test-ApplicationHeader $compilerIncludes)) { throw 'Ninja browser compiler cannot locate QApplication' }
$link = [regex]::Match($graph, '(?ms)^build plugins\\obs-browser\\obs-browser[.]dll:.*?(?=\r?\n\r?\n)').Value
foreach ($library in @('Qt6Widgets.lib', 'Qt6Gui.lib', 'Qt6Core.lib')) {
  if (-not $link.Contains($library)) { throw "Ninja browser link rule missing $library" }
}
$install = Get-Content -LiteralPath (Join-Path $BinaryDirectory 'cmake_install.cmake') -Raw
foreach ($library in @('Qt6Widgets.dll', 'Qt6Gui.dll', 'Qt6Core.dll', 'qwindows.dll')) {
  if (-not $install.Contains($library)) { throw "Runtime install rules missing $library" }
}
$dependencyEvidence = Get-Content -LiteralPath (Join-Path $BinaryDirectory 'nair-runtime-dependencies-RelWithDebInfo.txt')
$executables = (($dependencyEvidence | Where-Object { $_.StartsWith('executables=') }) -replace '^executables=', '').Trim() -split ';'
$dependencies = (($dependencyEvidence | Where-Object { $_.StartsWith('dependencies=') }) -replace '^dependencies=', '').Trim() -split ';'
if ('obs-browser-helper' -notin $executables) { throw 'Runtime executable registry missing browser helper' }
foreach ($executable in $executables) {
  if ($executable -notin $dependencies) { throw "Runtime bundle missing executable dependency: $executable" }
}
$bundle = [regex]::Match($graph, '(?m)^build nair-obs-runtime-bundle[.]exe:.*$').Value
if (-not $bundle.Contains('obs-browser-page.exe')) {
  throw 'Generated Ninja runtime bundle does not build the browser helper'
}
$browserInstall = Get-Content -LiteralPath (Join-Path $BinaryDirectory 'plugins\obs-browser\cmake_install.cmake') -Raw
if (-not $browserInstall.Contains('obs-browser-page.exe')) { throw 'Browser install rule missing page executable' }
$verifier = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'verify-upstream-runtime.ps1') -Raw
if (-not $verifier.Contains('obs-plugins\64bit\obs-browser-page.exe')) { throw 'Runtime verifier disagrees with upstream browser executable name' }
Write-Host 'PASS headless browser Qt headers/links/install rules and all runtime executable build dependencies (configure regression, not a build test)'
