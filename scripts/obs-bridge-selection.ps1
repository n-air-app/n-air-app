function Get-ObsBridgeSelection([string]$Root) {
  $path = Join-Path $Root '.local\obs-bridge-selection.json'
  foreach ($candidate in @((Split-Path $path), $path)) {
    if ((Test-Path -LiteralPath $candidate) -and ((Get-Item -LiteralPath $candidate -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Refusing linked selection path: $candidate" }
  }
  if (-not (Test-Path -LiteralPath $path)) {
    return [pscustomobject]@{ presetName = 'obs-bridge-local'; binaryDirectory = (Join-Path $Root 'native\obs-bridge\build-portable'); supplier = 'current'; version = '30.2.4sl41' }
  }
  $selection = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
  Assert-ObsBridgeSelection $selection $path
  return $selection
}
function Assert-ObsBridgeSelection($Selection, [string]$Path) {
  if ($selection.schemaVersion -ne 1 -or $selection.owner -ne 'setup-obs-bridge.ps1' -or
      $selection.presetName -notmatch '^[A-Za-z0-9][A-Za-z0-9_.-]*$' -or
      -not [IO.Path]::IsPathRooted($selection.binaryDirectory) -or
      $selection.supplier -notin @('current', 'streamlabs', 'upstream', 'official') -or -not $selection.version) {
    throw "Invalid bridge selection: $path. Run native:setup again."
  }
}
function Write-ObsBridgeSelection([string]$Root, [string]$Preset, [string]$BinaryDirectory, [string]$Supplier, [string]$Version) {
  $path = Join-Path $Root '.local\obs-bridge-selection.json'
  Assert-NoReparsePoint $path
  if (Test-Path -LiteralPath $path) { Get-ObsBridgeSelection $Root | Out-Null }
  $selection = [ordered]@{ schemaVersion = 1; owner = 'setup-obs-bridge.ps1'; presetName = $Preset; binaryDirectory = [IO.Path]::GetFullPath($BinaryDirectory); supplier = $Supplier; version = $Version }
  Assert-ObsBridgeSelection $selection $path
  New-Item -ItemType Directory -Path (Split-Path $path) -Force | Out-Null
  $stage = "$path.setup-stage"
  if (Test-Path -LiteralPath $stage) { throw "Unowned selection staging file exists: $stage" }
  try {
    Write-Json $stage $selection
    Move-Item -LiteralPath $stage -Destination $path -Force
  } finally { if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Force } }
}
