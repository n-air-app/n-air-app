[CmdletBinding()]
param(
  [string]$InputsDirectory,
  [string]$PresetName = 'obs-bridge-official',
  [string]$BinaryDirectory,
  [string]$Supplier = 'official'
)
$ErrorActionPreference = 'Stop'
# pnpm/PowerShell 7 can pass its module path into Windows PowerShell 5.1, including child processes.
$nativeModules = Join-Path $PSHOME 'Modules'
$env:PSModulePath = "$nativeModules;$env:PSModulePath"
Import-Module (Join-Path $nativeModules 'Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1')
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'obs-bridge-setup-common.ps1')
. (Join-Path $PSScriptRoot 'obs-bridge-selection.ps1')
function Invoke-SelectedObsBridgeSetup {
  if ($Supplier -ne 'official') { throw "Deprecated or unsupported OBS supplier: $Supplier. Run pnpm run native:setup for official prebuilt OBS." }
  $root = Split-Path $PSScriptRoot -Parent
  # Setup alone accepts valid obsolete selections, committing only on success.
  $selectionHash = Get-ObsBridgeSelectionHash $root
  . (Join-Path $PSScriptRoot 'setup-obs-official.ps1') -InputsDirectory $InputsDirectory -PresetName $PresetName -BinaryDirectory $BinaryDirectory
  $ready = Invoke-ObsOfficialSetup -InputsDirectory $InputsDirectory -PresetName $PresetName -BinaryDirectory $BinaryDirectory
  Write-ObsBridgeSelection $root $ready.presetName $ready.binaryDirectory $ready.supplier $ready.version $selectionHash
  Write-Output "Selected OBS configuration: $($ready.supplier) ($($ready.presetName))"
}
if ($MyInvocation.InvocationName -ne '.') { Invoke-SelectedObsBridgeSetup }
