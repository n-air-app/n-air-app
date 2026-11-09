. (Join-Path $PSScriptRoot 'obs-bridge-setup-common.ps1')
function Read-ObsBridgeSelection([string]$Root, [switch]$AllowObsolete) {
  $path = Join-Path $Root '.local\obs-bridge-selection.json'
  Assert-NoReparsePoint $path
  if (-not (Test-Path -LiteralPath $path)) {
    throw 'Bridge selection is missing. Run pnpm run native:setup first; no portable fallback is permitted.'
  }
  $selection = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
  Assert-ObsBridgeSelection $selection $path
  if (-not $AllowObsolete) { Assert-ObsBridgeOfficialSelection $selection }
  return $selection
}
function Get-ObsBridgeSelection([string]$Root) { Read-ObsBridgeSelection $Root }
function Assert-ObsBridgeSelection($Selection, [string]$Path) {
  foreach ($name in @('schemaVersion', 'owner', 'presetName', 'binaryDirectory', 'supplier', 'version')) {
    if (-not $Selection -or -not $Selection.PSObject.Properties[$name]) { throw "Invalid bridge selection: $Path. Run native:setup again." }
  }
  if ($selection.schemaVersion -ne 1 -or $selection.owner -ne 'setup-obs-bridge.ps1' -or
      $selection.presetName -isnot [string] -or $selection.binaryDirectory -isnot [string] -or
      $selection.version -isnot [string] -or $selection.supplier -isnot [string] -or
      $selection.presetName -notmatch '^[A-Za-z0-9][A-Za-z0-9_.-]*$' -or
      -not [IO.Path]::IsPathRooted($selection.binaryDirectory) -or
      $selection.supplier -notin @('current', 'streamlabs', 'upstream', 'official') -or -not $selection.version) {
    throw "Invalid bridge selection: $path. Run native:setup again."
  }
}
function Assert-ObsBridgeOfficialSelection($Selection) {
  if ($Selection.supplier -ne 'official' -or $Selection.presetName -ne 'obs-bridge-official' -or $Selection.version -ne '30.2.3' -or
      [IO.Path]::GetFileName($Selection.binaryDirectory.TrimEnd('\', '/')) -ne 'build-official-30.2.3-ninja') {
    throw 'Obsolete or unsupported bridge selection. Run pnpm run native:setup for official prebuilt OBS.'
  }
}
function Get-ObsBridgeSelectionHash([string]$Root) {
  $path = Join-Path $Root '.local\obs-bridge-selection.json'
  Assert-NoReparsePoint $path
  if (-not (Test-Path -LiteralPath $path)) { return '' }
  Read-ObsBridgeSelection $Root -AllowObsolete | Out-Null
  return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
}
function Write-ObsBridgeSelection([string]$Root, [string]$Preset, [string]$BinaryDirectory, [string]$Supplier, [string]$Version, [string]$ExpectedHash) {
  $path = Join-Path $Root '.local\obs-bridge-selection.json'
  Assert-NoReparsePoint $path
  if ((Get-ObsBridgeSelectionHash $Root) -ne $ExpectedHash) { throw 'Bridge selection changed during setup; existing selection preserved.' }
  $selection = [ordered]@{ schemaVersion = 1; owner = 'setup-obs-bridge.ps1'; presetName = $Preset; binaryDirectory = [IO.Path]::GetFullPath($BinaryDirectory); supplier = $Supplier; version = $Version }
  Assert-ObsBridgeSelection ([pscustomobject]$selection) $path
  Assert-ObsBridgeOfficialSelection ([pscustomobject]$selection)
  New-Item -ItemType Directory -Path (Split-Path $path) -Force | Out-Null
  $stage = "$path.setup-stage"
  Assert-NoReparsePoint $stage
  if (Test-Path -LiteralPath $stage) { throw "Unowned selection staging file exists: $stage" }
  try {
    Write-Json $stage $selection
    if ((Get-ObsBridgeSelectionHash $Root) -ne $ExpectedHash) { throw 'Bridge selection changed during setup; existing selection preserved.' }
    if (Test-Path -LiteralPath $path) { [IO.File]::Replace($stage, $path, [System.Management.Automation.Language.NullString]::Value) }
    else { [IO.File]::Move($stage, $path) }
  } finally { if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Force } }
}
