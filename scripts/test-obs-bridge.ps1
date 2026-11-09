[CmdletBinding()]
param(
  [string]$PresetName,
  [string]$TestRegex = ''
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'compile-obs-bridge.ps1') -PresetName $PresetName
function Test-ObsBridge([string]$Root, [string]$Ctest, [string]$Preset, [string]$Regex) {
  $arguments = @('--preset', $Preset, '--output-on-failure', '--no-tests=error', '--parallel', '1')
  if ($Regex) { $arguments += @('--tests-regex', $Regex) }
  Invoke-BridgeCompileCommand $Ctest $arguments (Join-Path $Root 'native\obs-bridge') 'Native tests (run pnpm run native:compile first if build artifacts are missing)'
}
function Invoke-ObsBridgeTest {
  $root = Split-Path $PSScriptRoot -Parent
  $selection = Get-ObsBridgeSelection $root
  if (-not $PresetName) { $script:PresetName = $selection.presetName }
  Assert-BridgeCompileNode
  $toolchain = Get-BridgeCompileToolchain $root $PresetName
  $ctest = Join-Path (Split-Path $toolchain.cmake -Parent) 'ctest.exe'
  Require-File $ctest
  Test-ObsBridge $root $ctest $PresetName $TestRegex
}
if ($MyInvocation.InvocationName -ne '.') { Invoke-ObsBridgeTest }
