$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'obs-bridge-selection.ps1')
function Assert-Rejected([scriptblock]$Action, [string]$Pattern) {
  try { & $Action | Out-Null } catch {
    if ($_.Exception.Message -notmatch $Pattern) { throw }
    return
  }
  throw "Expected rejection: $Pattern"
}
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('obs-selection-test-' + [guid]::NewGuid())
try {
  $path = Join-Path $fixture '.local\obs-bridge-selection.json'
  $binary = Join-Path $fixture 'build-official-30.2.3-ninja'
  Assert-Rejected { Get-ObsBridgeSelection $fixture } 'selection is missing'
  if ((Get-ObsBridgeSelectionHash $fixture) -ne '') { throw 'Missing selection hash' }
  Write-ObsBridgeSelection $fixture 'obs-bridge-official' $binary 'official' '30.2.3' ''
  if ((Get-ObsBridgeSelection $fixture).supplier -ne 'official') { throw 'Initial official selection' }
  foreach ($supplier in @('current', 'streamlabs', 'upstream')) {
    Write-Json $path @{ schemaVersion = 1; owner = 'setup-obs-bridge.ps1'; presetName = 'obs-bridge-local'; binaryDirectory = (Join-Path $fixture 'build-portable'); supplier = $supplier; version = 'obsolete' }
    Assert-Rejected { Get-ObsBridgeSelection $fixture } 'Obsolete or unsupported'
    $hash = Get-ObsBridgeSelectionHash $fixture
    Assert-Rejected { Write-ObsBridgeSelection $fixture 'obs-bridge-official' $binary 'official' '30.2.3' 'wrong' } 'selection changed'
    if ((Get-ObsBridgeSelectionHash $fixture) -ne $hash) { throw 'Old selection changed after rejection' }
    Write-ObsBridgeSelection $fixture 'obs-bridge-official' $binary 'official' '30.2.3' $hash
    if ((Get-ObsBridgeSelection $fixture).binaryDirectory -ne $binary) { throw 'Official replacement failed' }
    if (Test-Path -LiteralPath "$path.setup-stage") { throw 'Selection stage leaked' }
  }
  $hash = Get-ObsBridgeSelectionHash $fixture
  Write-Utf8 "$path.setup-stage" 'unowned'
  Assert-Rejected { Write-ObsBridgeSelection $fixture 'obs-bridge-official' $binary 'official' '30.2.3' $hash } 'Unowned selection'
  if ((Get-Content -LiteralPath "$path.setup-stage" -Raw) -ne 'unowned') { throw 'Unowned stage changed' }
  Remove-Item -LiteralPath "$path.setup-stage"
  $invalid = @{ schemaVersion = 1; owner = 'setup-obs-bridge.ps1'; presetName = 'obs-bridge-official'; binaryDirectory = $binary; supplier = 'unknown'; version = '30.2.3' }
  Write-Json $path $invalid
  Assert-Rejected { Get-ObsBridgeSelectionHash $fixture } 'Invalid bridge selection'
  $invalid.supplier = 'official'
  $invalid.version = 'unsupported'
  Write-Json $path $invalid
  Assert-Rejected { Get-ObsBridgeSelection $fixture } 'Obsolete or unsupported'
  Assert-Rejected { Write-ObsBridgeSelection $fixture 'obs-bridge-official' $binary 'official' '30.2.3' $hash } 'selection changed'
  Write-Json $path @{ schemaVersion = 1 }
  Assert-Rejected { Get-ObsBridgeSelectionHash $fixture } 'Invalid bridge selection'
  Write-Utf8 $path '{invalid'
  Assert-Rejected { Get-ObsBridgeSelectionHash $fixture } 'JSON|primitive|Invalid'
  Write-ObsBridgeSelection (Join-Path $fixture 'compile') 'obs-bridge-official' $binary 'official' '30.2.3' ''
  . (Join-Path $PSScriptRoot 'compile-obs-bridge.ps1')
  Assert-Rejected { Get-BridgeCompileToolchain (Join-Path $fixture 'compile') 'obs-bridge-local' } 'Preset must match'
  Assert-Rejected { Get-BridgeCompileToolchain (Join-Path $fixture 'missing') 'obs-bridge-local' } 'selection is missing'
  . (Join-Path $PSScriptRoot 'setup-obs-bridge.ps1') -Supplier streamlabs
  Assert-Rejected { Invoke-SelectedObsBridgeSetup } 'Deprecated or unsupported'
  if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'setup-obs-upstream.ps1')) { throw 'Obsolete setup entry remains' }
  Write-Output 'Selection regression checks passed.'
} finally {
  if (Test-Path -LiteralPath $fixture) { Remove-Item -LiteralPath $fixture -Recurse -Force }
}