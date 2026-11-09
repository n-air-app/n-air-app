[CmdletBinding()]
param(
  [string]$PresetName
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'obs-bridge-setup-common.ps1')
. (Join-Path $PSScriptRoot 'obs-bridge-selection.ps1')
function Invoke-BridgeCompileCommand([string]$Executable, [string[]]$Arguments, [string]$WorkingDirectory, [string]$Stage) {
  Push-Location $WorkingDirectory
  try {
    & $Executable @Arguments | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "$Stage failed with exit code $LASTEXITCODE" }
  } finally { Pop-Location }
}
function Build-ObsBridge([string]$Root, [string]$Cmake, [string]$Preset) {
  $native = Join-Path $Root 'native\obs-bridge'
  Invoke-BridgeCompileCommand $Cmake @('--preset', $Preset) $native 'Native configure'
  Invoke-BridgeCompileCommand $Cmake @('--build', '--preset', $Preset) $native 'Native build'
  $document = Get-PresetDocument (Join-Path $native 'CMakeUserPresets.json') $Preset
  $binary = ($document.configurePresets | Where-Object name -eq $Preset).binaryDir
  $binary = $binary.Replace('${sourceDir}', $native)
  Invoke-BridgeCompileCommand 'node.exe' @((Join-Path $Root 'bin\obs-bridge-package-cli.js'), 'development-stage', $binary) $Root 'Native stage'
  Invoke-BridgeCompileCommand 'pnpm.cmd' @('run', 'compile') $Root 'Application compile'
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
  Get-Command pnpm.cmd -ErrorAction Stop | Out-Null
  Build-ObsBridge $root $toolchain.cmake $PresetName
  Write-Output 'OBS bridge and application assets built. Run pnpm run native:start.'
}
if ($MyInvocation.InvocationName -ne '.') { Invoke-ObsBridgeCompile }
