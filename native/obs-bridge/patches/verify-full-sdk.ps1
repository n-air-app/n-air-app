[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$InputReport,
  [Parameter(Mandatory = $true)][string]$SourceDir,
  [Parameter(Mandatory = $true)][string]$DepsDir
)
$ErrorActionPreference = 'Stop'
$report = Get-Content -LiteralPath $InputReport -Raw | ConvertFrom-Json
$pin = Get-Content (Join-Path $PSScriptRoot 'mux-sdk-inputs.json') -Raw | ConvertFrom-Json
$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
$DepsDir = (Resolve-Path -LiteralPath $DepsDir).Path
foreach ($root in @($SourceDir, $DepsDir)) {
  if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'SDK input root cannot be a reparse point' }
}
if ($report.schemaVersion -ne 1 -or $report.status -ne 'prepared-not-built' -or
    $report.requestedScope -notin @('Available', 'ProductPinned') -or $report.complete -ne $false -or
    $report.sourceCommit -ne $pin.commit -or $report.sourceTag -ne $pin.tag -or
    $report.preparedSource -ne $SourceDir -or $report.dependencyRoot -ne $DepsDir) {
  throw 'Invalid isolated SDK preparation report'
}
function Assert-Hash([string]$Path, [string]$Expected) {
  if ($Expected -notmatch '^[a-f0-9]{64}$' -or
      (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Expected) {
    throw "SDK input hash mismatch: $Path"
  }
}
Assert-Hash (Join-Path $PSScriptRoot 'full-sdk.cmake') $report.wrapperSha256
if ($report.requestedScope -eq 'ProductPinned') {
  $product = Get-Content (Join-Path $PSScriptRoot 'full-product-inputs.json') -Raw | ConvertFrom-Json
  if ($report.provenancePolicy -ne 'require_original_provenance' -or
      ($report.availablePlugins -join ',') -ne (($product.criteria.plugins | Where-Object { $_ -notin @('obs-openvr', 'sl-vst') }) -join ',') -or
      ($report.blockedTargets.target -join ',') -ne 'obs-openvr,sl-vst,win-streamlabs-vst' -or
      @($report.blockedTargets | Where-Object { $_.status -ne 'blocked' -or -not $_.reason }).Count -ne 0 -or
      ($report.criteria | ConvertTo-Json -Depth 8 -Compress) -ne ($product.criteria | ConvertTo-Json -Depth 8 -Compress)) { throw 'Invalid original provenance policy/target graph' }
  Assert-Hash (Join-Path $PSScriptRoot 'full-product-inputs.json') $report.productManifestSha256
  Assert-Hash (Join-Path $PSScriptRoot 'product-sdk-plugins.cmake') $report.pluginsWrapperSha256
} else {
  Assert-Hash (Join-Path $PSScriptRoot 'full-sdk-plugins.cmake') $report.pluginsWrapperSha256
}
Assert-Hash (Join-Path $SourceDir 'buildspec.json') $report.buildspecSha256
$expectedPatches = @('obs-30.2.4sl41-windows-mux-drain.patch', 'obs-30.2.4sl41-transition-clear-ownership.patch')
if (($report.patches.path -join ',') -ne ($expectedPatches -join ',')) { throw 'Invalid SDK patch inventory' }
foreach ($patch in $report.patches) {
  if ($patch.path -notin @('obs-30.2.4sl41-windows-mux-drain.patch', 'obs-30.2.4sl41-transition-clear-ownership.patch')) { throw 'Unknown SDK patch' }
  Assert-Hash (Join-Path $PSScriptRoot $patch.path) $patch.sha256
}
$head = & git -C $SourceDir rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $head -ne $pin.commit) { throw 'Prepared SDK HEAD mismatch' }
function Assert-Tree([string]$Root, $Files, [bool]$Source) {
  $actual = @(Get-ChildItem -LiteralPath $Root -Recurse -File -Force | Where-Object { -not $Source -or ($_.FullName -notmatch '[\\/]\.git([\\/]|$)' -and $_.FullName -ne (Join-Path $Root 'cmake\.CMakeBuildNumber')) })
  if (-not $Files.Count -or $actual.Count -ne $Files.Count) { throw "SDK input inventory mismatch: $Root" }
  Get-ChildItem -LiteralPath $Root -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | ForEach-Object { throw "SDK reparse point: $($_.FullName)" }
  $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  foreach ($file in $Files) {
    $path = [IO.Path]::GetFullPath((Join-Path $Root $file.path))
    if (-not $seen.Add($path)) { throw 'Duplicate SDK inventory path' }
    if (-not $path.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'SDK inventory path escapes input root' }
    Assert-Hash $path $file.sha256
  }
}
Assert-Tree $SourceDir $report.sourceFiles $true
Assert-Tree $DepsDir $report.dependencyFiles $false
Write-Output "Isolated $($report.requestedScope) SDK inputs verified (partial SDK only)"
