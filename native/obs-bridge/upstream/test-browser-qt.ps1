param([string]$BinaryDirectory)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $BinaryDirectory) { $BinaryDirectory = Join-Path (Split-Path $PSScriptRoot -Parent) 'build-upstream\obs-build' }
$cache = Get-Content -LiteralPath (Join-Path $BinaryDirectory 'CMakeCache.txt') -Raw
foreach ($setting in @('ENABLE_FRONTEND:BOOL=OFF', 'ENABLE_BROWSER:BOOL=ON', 'ENABLE_BROWSER_PANELS:BOOL=OFF')) {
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
[xml]$project = Get-Content -LiteralPath (Join-Path $BinaryDirectory 'plugins\obs-browser\obs-browser.vcxproj') -Raw
$group = @($project.Project.ItemDefinitionGroup | Where-Object { $_.Condition -match 'RelWithDebInfo\|x64' })
if ($group.Count -ne 1) { throw 'Expected one RelWithDebInfo x64 browser compile configuration' }
$compilerIncludes = @($group[0].ClCompile.AdditionalIncludeDirectories -split ';')
$compilerIncludes += @([regex]::Matches($group[0].ClCompile.AdditionalOptions, '/external:I\s+"([^"]+)"') | ForEach-Object { $_.Groups[1].Value })
if (-not (Test-ApplicationHeader $compilerIncludes)) {
  throw 'MSVC browser project cannot locate QApplication'
}
foreach ($library in @('Qt6Widgets.lib', 'Qt6Gui.lib', 'Qt6Core.lib')) {
  if (-not $group[0].Link.AdditionalDependencies.Contains($library)) { throw "MSVC browser project missing $library" }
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
[xml]$bundleProject = Get-Content -LiteralPath (Join-Path $BinaryDirectory 'nair-obs-runtime-bundle.vcxproj') -Raw
$projectReferences = @($bundleProject.SelectNodes("//*[local-name()='ProjectReference']"))
if (-not @($projectReferences | Where-Object { $_.GetAttribute('Include') -match 'obs-browser-helper[.]vcxproj$' }).Count) {
  throw 'Generated runtime bundle project does not build the browser helper'
}
$browserInstall = Get-Content -LiteralPath (Join-Path $BinaryDirectory 'plugins\obs-browser\cmake_install.cmake') -Raw
if (-not $browserInstall.Contains('obs-browser-page.exe')) { throw 'Browser install rule missing page executable' }
$verifier = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'verify-upstream-runtime.ps1') -Raw
if (-not $verifier.Contains('core\obs-browser\obs-browser-page.exe')) { throw 'Runtime verifier disagrees with upstream browser executable name' }
Write-Host 'PASS headless browser Qt headers/links/install rules and all runtime executable build dependencies (configure regression, not a build test)'
