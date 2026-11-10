$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$tokens = $null
$parseErrors = $null
$startup = Join-Path $PSScriptRoot 'start-obs-bridge.ps1'
[System.Management.Automation.Language.Parser]::ParseFile($startup, [ref]$tokens, [ref]$parseErrors) | Out-Null
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('nair-start-fixture-' + [guid]::NewGuid())
$previousCache = $env:NAIR_CACHE_DIR
$previousAddon = $env:NAIR_WINDOWS_ADDON
$previousPath = $env:PATH
try {
  $scripts = Join-Path $fixture 'scripts'
  $binary = Join-Path $fixture 'build-official-30.2.3-ninja'
  New-Item -ItemType Directory -Path $scripts, $binary | Out-Null
  Copy-Item -LiteralPath $startup -Destination $scripts
  # Stub selection and command execution only; never read or mutate real inputs/receipts.
  [IO.File]::WriteAllText((Join-Path $scripts 'obs-bridge-selection.ps1'), @'
function Get-ObsBridgeSelection([string]$Root) {
  return [pscustomobject]@{ binaryDirectory = (Join-Path $Root 'build-official-30.2.3-ninja'); supplier = 'official'; version = '30.2.3'; presetName = 'obs-bridge-official' }
}
function Assert-NoReparsePoint([string]$Path) {}
'@)
  function pnpm {}
  $capture = @{ arguments = @(); cache = $null }
  function node {
    $global:LASTEXITCODE = 0
    if ($args[0] -eq '-p') { return '24.22.1' }
    $capture.arguments = @($args)
    $capture.cache = $env:NAIR_CACHE_DIR
  }
  $env:NAIR_CACHE_DIR = 'inherited-normal-profile'
  $env:NAIR_WINDOWS_ADDON = 'inherited-unverified-addon'
  $copy = Join-Path $scripts 'start-obs-bridge.ps1'
  & $copy -CheckOnly
  $defaultArguments = $capture.arguments
  if ($defaultArguments.Count -ne 3 -or $defaultArguments[1] -ne 'development-check' -or $defaultArguments[2] -ne $binary) { throw 'Default startup arguments' }
  if ($capture.cache) { throw 'Inherited profile was not isolated' }
  if ($env:NAIR_CACHE_DIR -ne 'inherited-normal-profile' -or $env:PATH -ne $previousPath) { throw 'Environment was not restored' }
  & $copy -CheckOnly -WindowsNative
  if (($capture.arguments -join '|') -ne ($defaultArguments -join '|')) { throw 'Compatibility switch changed startup behavior' }
  $profile = Join-Path $fixture 'isolated profile'
  & $copy -CheckOnly -ProfilePath $profile -RefreshStage
  if ($capture.arguments.Count -ne 4 -or $capture.arguments[3] -ne '--refresh-stage') { throw 'Refresh flag missing' }
  if ($capture.cache -ne $profile -or (Test-Path -LiteralPath $profile)) { throw 'CheckOnly created or used the wrong profile' }
  & $copy
  if ($capture.arguments[1] -ne 'development-start') { throw 'Normal startup did not use development-start' }
  if ($env:NAIR_WINDOWS_ADDON -ne 'inherited-unverified-addon') { throw 'Launcher mutated parent addon environment' }
  Write-Output 'Startup fixture checks passed.'
} finally {
  $env:NAIR_CACHE_DIR = $previousCache
  $env:NAIR_WINDOWS_ADDON = $previousAddon
  $env:PATH = $previousPath
  if (Test-Path -LiteralPath $fixture) { Remove-Item -LiteralPath $fixture -Recurse -Force }
}