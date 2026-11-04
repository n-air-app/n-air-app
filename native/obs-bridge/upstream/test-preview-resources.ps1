param([string]$InputsDirectory, [string]$BinaryDirectory)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) -Parent
$actualInputs = if ($InputsDirectory) { $InputsDirectory } else { Join-Path $root '.local\obs-upstream-30.2.3-inputs' }
$actualBinary = if ($BinaryDirectory) { $BinaryDirectory } else { Join-Path $root 'native\obs-bridge\build-upstream-30.2.3-ninja' }
. (Join-Path $root 'scripts\setup-obs-bridge.ps1')
$manifest = Get-Content -LiteralPath (Join-Path $root 'scripts\obs-upstream-preview-inputs.json') -Raw | ConvertFrom-Json
$installer = Join-Path $PSScriptRoot 'install-preview-resources.ps1'
$runtime = Join-Path $actualBinary 'upstream-runtime'
& $installer -InputsDirectory $actualInputs -RuntimeDirectory $runtime
foreach ($spec in $manifest.files) {
  $path = if ($spec.destination.EndsWith('.png')) { Join-Path $runtime ('bin\64bit\resources\' + $spec.destination) } else { Join-Path $runtime ('licenses\preview-' + $spec.destination) }
  Assert-Download $path $spec.sha256 $spec.bytes
}
Write-Host 'PASS actual runtime contains pinned preview PNGs and unchanged OSN GPLv2/Roboto Apache2 licenses'
$cmakeInputs = Get-Content -LiteralPath (Join-Path $actualInputs 'inputs.cmake') -Raw
if ($cmakeInputs -notmatch 'set\(OBS_PREVIEW_RESOURCES_DIR "[^"]+/preview-resources"') { throw 'Setup preview resources contract missing' }
$integration = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'upstream-runtime.cmake') -Raw
if ($integration -notmatch '(?s)INSTALL_COMMAND.*install-preview-resources\.ps1.*-InputsDirectory "\$\{upstream_inputs\}" -RuntimeDirectory "\$\{OBS_UPSTREAM_INSTALL_DIR\}".*verify-upstream-runtime\.ps1') { throw 'ExternalProject install must deploy preview resources before runtime verification' }
Write-Host 'PASS setup input and persistent CMake install deployment contracts'
$fixture = Join-Path $root ('.local\preview-test-' + [Guid]::NewGuid().ToString('N'))
try {
  $fixtureInputs = Join-Path $fixture 'obs-upstream-30.2.3-inputs'
  $preview = Join-Path $fixtureInputs 'preview-resources'
  $fixtureRuntime = Join-Path $fixture 'build-upstream-30.2.3-ninja\upstream-runtime'
  New-Item -ItemType Directory -Path $fixtureInputs, $fixtureRuntime -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $actualInputs 'preview-resources') -Destination $preview -Recurse
  Write-Json (Join-Path $fixtureInputs 'preview-resources.receipt.json') (Get-Inventory $preview)
  & $installer -InputsDirectory $fixtureInputs -RuntimeDirectory $fixtureRuntime
  $target = Join-Path $fixtureRuntime 'bin\64bit\resources\roboto.png'
  Remove-Item -LiteralPath $target
  & $installer -InputsDirectory $fixtureInputs -RuntimeDirectory $fixtureRuntime
  Require-File $target
  Write-Host 'PASS repeated install restores missing runtime asset without acquiring any OSN binaries'
  $tampered = Join-Path $preview 'roboto.png'
  [IO.File]::WriteAllBytes($tampered, [byte[]]@(1, 2, 3))
  # Even a rewritten local inventory cannot bypass the committed upstream asset pin.
  Write-Json (Join-Path $fixtureInputs 'preview-resources.receipt.json') (Get-Inventory $preview)
  $before = (Get-FileHash -LiteralPath $target).Hash
  $rejected = $false
  try { & $installer -InputsDirectory $fixtureInputs -RuntimeDirectory $fixtureRuntime } catch {
    if ($_.Exception.Message -notmatch 'Download (size|SHA256) mismatch') { throw }
    $rejected = $true
  }
  if (-not $rejected -or (Get-FileHash -LiteralPath $target).Hash -ne $before) { throw 'Tampered preview source was deployed' }
  Write-Host 'PASS tampered input rejected before modifying runtime assets'
} finally {
  if (Test-Path -LiteralPath $fixture) { Assert-Tree $fixture; Remove-Item -LiteralPath $fixture -Recurse -Force }
}
