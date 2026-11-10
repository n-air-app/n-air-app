[CmdletBinding()]
param(
  [string]$PresetName
)
$ErrorActionPreference = 'Stop'
# pnpm/PowerShell 7 can pass incompatible module paths into Windows PowerShell.
$nativeModules = Join-Path $PSHOME 'Modules'
$env:PSModulePath = "$nativeModules;$env:PSModulePath"
Import-Module (Join-Path $nativeModules 'Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1')
. (Join-Path $PSScriptRoot 'obs-bridge-setup-common.ps1')
. (Join-Path $PSScriptRoot 'obs-bridge-selection.ps1')
function Invoke-BridgeCompileCommand([string]$Executable, [string[]]$Arguments, [string]$WorkingDirectory, [string]$Stage) {
  Push-Location $WorkingDirectory
  try {
    & $Executable @Arguments | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "$Stage failed with exit code $LASTEXITCODE" }
  } finally { Pop-Location }
}
function Get-BridgeConfigureState([string]$Root, [string]$Cmake, [string]$Preset) {
  $native = Join-Path $Root 'native\obs-bridge'
  $presetFile = Join-Path $native 'CMakeUserPresets.json'
  $document = Get-PresetDocument $presetFile $Preset
  $selected = @($document.configurePresets | Where-Object name -eq $Preset)[0]
  $binary = $selected.binaryDir.Replace('${sourceDir}', $native)
  $inputs = $selected.vendor.'n-air-app/obs-bridge-setup/1'.inputsDirectory
  $toolchainFile = Join-Path $inputs 'toolchain.json'
  $toolchain = Get-Content -LiteralPath $toolchainFile -Raw | ConvertFrom-Json
  $files = @($presetFile, (Join-Path $native 'CMakePresets.json'), $toolchainFile,
    $toolchain.inputsFile,
    (Join-Path $native 'CMakeLists.txt'), (Join-Path $Root 'native\windows-addon\CMakeLists.txt'))
  $files += @(Get-ChildItem -LiteralPath (Join-Path $native 'official') -Filter '*.cmake' -File | ForEach-Object FullName)
  $files += @(Get-ChildItem -LiteralPath (Join-Path $Root 'bin') -Filter 'obs-bridge-*.js' -File | ForEach-Object FullName)
  $files += @(Get-ChildItem -LiteralPath (Join-Path $Root 'scripts') -Filter 'obs-*-inputs.json' -File | ForEach-Object FullName)
  $signature = @($Preset, [IO.Path]::GetFullPath($native), [IO.Path]::GetFullPath($binary))
  foreach ($file in ($files | Sort-Object -Unique)) {
    Assert-NoReparsePoint $file
    Require-File $file
    $signature += "$file=$((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash)"
  }
  # External tools may live behind nvm junctions. Hash the bytes reached through
  # their configured paths; link-target/content changes invalidate this memo.
  # Reparse guards above remain mandatory for owned recipes and input files.
  foreach ($file in (@($Cmake, $toolchain.ninja, $toolchain.compiler, $toolchain.nodeExecutable) | Sort-Object -Unique)) {
    Require-File $file
    $signature += "$file=$((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash)"
  }
  $signature = $signature -join "`n"
  $marker = Join-Path $binary '.nair-configure-state.json'
  $cache = Join-Path $binary 'CMakeCache.txt'
  $ninja = Join-Path $binary 'build.ninja'
  foreach ($file in @($marker, $cache, $ninja)) { Assert-NoReparsePoint $file }
  $reuse = $false
  if ((Test-Path -LiteralPath $marker -PathType Leaf) -and (Test-Path -LiteralPath $cache -PathType Leaf) -and (Test-Path -LiteralPath $ninja -PathType Leaf)) {
    try {
      $saved = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
      $reuse = $saved.schema -eq 1 -and $saved.signature -ceq $signature -and $saved.cacheSha256 -eq (Get-FileHash -LiteralPath $cache -Algorithm SHA256).Hash
    } catch { $reuse = $false }
  }
  return @{ reuse = $reuse; marker = $marker; cache = $cache; signature = $signature }
}
function Save-BridgeConfigureState($State) {
  # Compatibility memo only; never a substitute for provenance verification.
  Write-Json $State.marker @{ schema = 1; signature = $State.signature; cacheSha256 = (Get-FileHash -LiteralPath $State.cache -Algorithm SHA256).Hash }
}
function Build-ObsBridge([string]$Root, [string]$Cmake, [string]$Preset) {
  $native = Join-Path $Root 'native\obs-bridge'
  $configure = Get-BridgeConfigureState $Root $Cmake $Preset
  if (-not $configure.reuse) { Invoke-BridgeCompileCommand $Cmake @('--preset', $Preset) $native 'Native configure' }
  Invoke-BridgeCompileCommand $Cmake @('--build', '--preset', $Preset) $native 'Native build'
  Save-BridgeConfigureState $configure
  $document = Get-PresetDocument (Join-Path $native 'CMakeUserPresets.json') $Preset
  $binary = ($document.configurePresets | Where-Object name -eq $Preset).binaryDir
  $binary = $binary.Replace('${sourceDir}', $native)
  Invoke-BridgeCompileCommand 'node.exe' @((Join-Path $Root 'bin\obs-bridge-package-cli.js'), 'development-stage', $binary) $Root 'Native stage'
}
function Get-BridgeCompileToolchain([string]$Root, [string]$Preset) {
  $selection = Get-ObsBridgeSelection $Root
  if ($Preset -ne $selection.presetName) { throw 'Preset must match the official setup selection. Run pnpm run native:setup first.' }
  $presetFile = Join-Path $Root 'native\obs-bridge\CMakeUserPresets.json'
  Assert-NoReparsePoint $presetFile
  if (-not (Test-Path -LiteralPath $presetFile)) { throw 'Run pnpm run native:setup first.' }
  $document = Get-PresetDocument $presetFile $Preset
  $presets = @($document.configurePresets | Where-Object name -eq $Preset)
  if ($presets.Count -ne 1) { throw "Preset $Preset is missing. Run native:setup with that -PresetName first." }
  $officialOwner = 'n-air-app/obs-official-setup/1'
  if (-not $presets[0].vendor.PSObject.Properties[$officialOwner] -or $presets[0].vendor.$officialOwner.owner -ne 'setup-obs-official.ps1') { throw 'Selected preset is not owned by official setup.' }
  $binary = $presets[0].binaryDir.Replace('${sourceDir}', (Join-Path $Root 'native\obs-bridge'))
  if ([IO.Path]::GetFullPath($binary).TrimEnd('\', '/') -ne [IO.Path]::GetFullPath($selection.binaryDirectory).TrimEnd('\', '/')) { throw 'Preset build directory does not match the setup selection.' }
  Assert-NoReparsePoint $binary
  $inputs = $presets[0].vendor.'n-air-app/obs-bridge-setup/1'.inputsDirectory
  if (-not $inputs) { throw 'Setup inputs are missing. Run pnpm run native:setup first.' }
  $toolchainFile = Join-Path $inputs 'toolchain.json'
  Assert-NoReparsePoint $toolchainFile
  if (-not (Test-Path -LiteralPath $toolchainFile -PathType Leaf)) { throw "Setup toolchain is missing: $toolchainFile. Run pnpm run native:setup first." }
  $toolchain = Get-Content -LiteralPath $toolchainFile -Raw | ConvertFrom-Json
  if ($toolchain.schemaVersion -ne 1 -or $toolchain.presetName -ne $Preset) { throw 'Setup toolchain does not match the selected preset. Run native:setup again.' }
  foreach ($name in @('inputsFile', 'cmake', 'ninja', 'compiler', 'nodeExecutable')) { Require-File $toolchain.$name }
  foreach ($name in @('INCLUDE', 'LIB', 'LIBPATH', 'PATH')) {
    if (-not $toolchain.environment.$name -or $toolchain.environment.$name -ne $presets[0].environment.$name) { throw "Setup environment mismatch ($name). Run native:setup again." }
  }
  return $toolchain
}
function Assert-BridgeCompileNode {
  $manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'obs-bridge-setup-inputs.json') -Raw | ConvertFrom-Json
  $node = & node.exe -p 'JSON.stringify({version:process.versions.node,arch:process.arch,platform:process.platform})' | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $node.platform -ne 'win32' -or $node.arch -ne 'x64' -or [version]$node.version -lt [version]$manifest.node.minimumVersion -or ([version]$node.version).Major -notin $manifest.node.supportedMajors) {
    throw 'Use Windows x64 Node.js 24 (>=24.14.0) or 26 for setup and builds'
  }
}
function Invoke-ObsBridgeCompile {
  $root = Split-Path $PSScriptRoot -Parent
  $selection = Get-ObsBridgeSelection $root
  if (-not $PresetName) { $script:PresetName = $selection.presetName }
  Assert-BridgeCompileNode
  $toolchain = Get-BridgeCompileToolchain $root $PresetName
  Build-ObsBridge $root $toolchain.cmake $PresetName
  Write-Output 'Native bridge and Windows addon built; development stage refreshed. Build N Air assets separately with pnpm run compile before starting.'
}
if ($MyInvocation.InvocationName -ne '.') { Invoke-ObsBridgeCompile }
