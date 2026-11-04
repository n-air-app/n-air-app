# Offline guards only: no downloads, configure, build, or selection writes.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) -Parent
. (Join-Path $root 'scripts\setup-obs-bridge.ps1')
. (Join-Path $root 'scripts\setup-obs-upstream.ps1')
function Assert-Rejected([scriptblock]$Operation, [string]$Message) {
  $rejected = $false
  try { & $Operation | Out-Null } catch {
    if ($_.Exception.Message -notmatch $Message) { throw }
    $rejected = $true
  }
  if (-not $rejected) { throw "Expected rejection: $Message" }
}
$scratch = Join-Path $root '.local\obs-upstream-guard-check'
if (Test-Path -LiteralPath $scratch) { throw 'Existing guard test scratch directory is preserved' }
New-Item -ItemType Directory -Path $scratch | Out-Null
try {
  $lf = Join-Path $scratch 'manifest-lf.json'
  $crlf = Join-Path $scratch 'manifest-crlf.json'
  Write-Utf8 $lf "{`n  `"version`": 1`n}`n"
  Write-Utf8 $crlf "{`r`n  `"version`": 1`r`n}`r`n"
  if ((Get-ObsUpstreamManifestHash $lf) -ne (Get-ObsUpstreamManifestHash $crlf)) { throw 'Manifest hash depends on line endings' }
  foreach ($path in @($lf, $crlf)) {
    if (-not (Test-ObsUpstreamManifestHash $path (Get-FileHash $lf).Hash) -or -not (Test-ObsUpstreamManifestHash $path (Get-FileHash $crlf).Hash)) { throw 'Historical manifest receipt rejected' }
  }
  Write-Utf8 $crlf "{`r`n  `"version`": 2`r`n}`r`n"
  if (Test-ObsUpstreamManifestHash $crlf (Get-FileHash $lf).Hash) { throw 'Modified manifest content accepted' }
  Write-Host 'PASS manifest hashes accept LF/CRLF receipts and reject content edits'
  $file = Join-Path $scratch 'CMakeUserPresets.json'
  $owner = 'n-air-app/obs-upstream-setup/1'
  Write-Json $file @{ version = 3; configurePresets = @(@{ name = 'keep'; generator = 'Ninja'; binaryDir = 'untouched' }); buildPresets = @(); testPresets = @() }
  $preset = @{ name = 'test-upstream'; vendor = @{ $owner = @{ owner = 'setup-obs-upstream.ps1' } } }
  Set-ObsUpstreamPreset $file 'test-upstream' $preset
  Set-ObsUpstreamPreset $file 'test-upstream' $preset
  $document = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
  if (($document.configurePresets | Where-Object name -eq 'keep').binaryDir -ne 'untouched' -or @($document.configurePresets | Where-Object name -eq 'test-upstream').Count -ne 1) { throw 'Preset preservation/idempotence failed' }
  Write-Host 'PASS unrelated preset preserved and owned preset idempotent'
  Write-Json $file @{ version = 3; configurePresets = @(@{ name = 'foreign' }); buildPresets = @(); testPresets = @() }
  $before = (Get-FileHash -LiteralPath $file).Hash
  Assert-Rejected { Set-ObsUpstreamPreset $file 'foreign' @{ name = 'foreign' } } 'Refusing to overwrite'
  if ((Get-FileHash -LiteralPath $file).Hash -ne $before) { throw 'Foreign preset changed' }
  Write-Host 'PASS foreign preset rejected unchanged'
  $old = Join-Path $scratch 'old-inputs'
  Assert-Rejected { Invoke-ObsUpstreamSetup -InputsDirectory $old } 'Use separate obs-upstream-30.2.3-inputs'
  if (Test-Path -LiteralPath $old) { throw 'Non-upstream namespace was created' }
  Write-Host 'PASS non-upstream namespace rejected before writes'
  Assert-Rejected { Invoke-ObsUpstreamSetup -InputsDirectory (Join-Path $root '.local\obs-upstream-inputs') } 'Use separate obs-upstream-30.2.3-inputs'
  Assert-Rejected { Invoke-ObsUpstreamSetup -BinaryDirectory (Join-Path $root 'native\obs-bridge\build-upstream') } 'Use separate obs-upstream-30.2.3-inputs'
  Write-Host 'PASS OBS 33 input/build namespaces rejected before writes'
  $unowned = Join-Path $scratch 'obs-upstream-30.2.3-inputs'
  New-Item -ItemType Directory -Path $unowned | Out-Null
  $foreign = Join-Path $unowned 'foreign.txt'
  Write-Utf8 $foreign 'preserve'
  Assert-Rejected { Invoke-ObsUpstreamSetup -InputsDirectory $unowned } 'Refusing unowned upstream inputs'
  if ((Get-Content -LiteralPath $foreign -Raw) -ne 'preserve') { throw 'Foreign input changed' }
  Write-Host 'PASS unowned inputs rejected unchanged'
  $inventory = @(Get-Inventory $unowned)
  Write-Utf8 $foreign 'modified'
  Assert-Rejected { Assert-Inventory $unowned $inventory } 'Modified setup input'
  Write-Host 'PASS receipt rejects tampered content'
  $spec = Get-Content -LiteralPath (Join-Path $root 'scripts\obs-upstream-inputs.json') -Raw | ConvertFrom-Json
  1..3 | ForEach-Object {
    $tools = Get-ObsUpstreamTools $spec.toolchain
    if ($tools.compiler -notlike "*\VC\Tools\MSVC\$($spec.toolchain.msvcVersion)\bin\Hostx64\x64\cl.exe") { throw 'Pinned compiler discovery changed' }
  }
  Write-Host 'PASS repeated pinned toolchain discovery succeeds in the current shell'
  $spec.toolchain.msvcVersion = '99.99.99999'
  Assert-Rejected { Get-ObsUpstreamTools $spec.toolchain } 'No unpinned toolset fallback is permitted'
  Write-Host 'PASS unavailable pinned toolset rejected without fallback'
  # Exercise the real supplier-neutral consumer without invoking any build commands.
  $compileRoot = Join-Path $scratch 'compile-contract'
  $compileNative = Join-Path $compileRoot 'native\obs-bridge'
  New-Item -ItemType Directory -Path $compileNative -Force | Out-Null
  $compileFile = Join-Path $compileNative 'CMakeUserPresets.json'
  $inputs = Join-Path $compileRoot 'obs-upstream-30.2.3-inputs'
  New-Item -ItemType Directory -Path $inputs | Out-Null
  $existingDocument = Get-Content -LiteralPath (Join-Path $root 'native\obs-bridge\CMakeUserPresets.json') -Raw | ConvertFrom-Json
  $existingPreset = @($existingDocument.configurePresets | Where-Object name -eq 'obs-bridge-upstream')
  if ($existingPreset.Count -ne 1) { throw 'Run upstream setup before contract tests' }
  $realInputs = $existingPreset[0].vendor.'n-air-app/obs-bridge-setup/1'.inputsDirectory
  $toolchain = Get-Content -LiteralPath (Join-Path $realInputs 'toolchain.json') -Raw | ConvertFrom-Json
  $toolchain.presetName = 'test-upstream'
  Write-Json (Join-Path $inputs 'toolchain.json') $toolchain
  $generated = @{ name = 'test-upstream'; environment = $toolchain.environment; vendor = @{ $owner = @{ owner = 'setup-obs-upstream.ps1'; inputsDirectory = $inputs } } }
  Set-ObsUpstreamPreset $compileFile 'test-upstream' $generated
  . (Join-Path $root 'scripts\compile-obs-bridge.ps1')
  $loaded = Get-BridgeCompileToolchain $compileRoot 'test-upstream'
  if ($loaded.compiler -ne $toolchain.compiler -or $loaded.cmake -ne $toolchain.cmake) { throw 'Common compile contract changed toolchain' }
  Write-Host 'PASS upstream-generated preset/toolchain accepted by real common compile consumer'
  Write-Json $compileFile @{ version = 3; configurePresets = @(@{ name = 'foreign' }); buildPresets = @(); testPresets = @() }
  Assert-Rejected { Get-BridgeCompileToolchain $compileRoot 'foreign' } 'Refusing to overwrite user-owned preset'
  Write-Host 'PASS common compile consumer rejects user-owned preset'
} finally {
  Remove-Item -LiteralPath $scratch -Recurse -Force
}
