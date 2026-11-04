[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$InputsDirectory,
  [Parameter(Mandatory = $true)][string]$BinaryDirectory,
  [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) -Parent
$upstreamInputsArgument = $InputsDirectory
$upstreamBinaryArgument = $BinaryDirectory
. (Join-Path $root 'scripts\setup-obs-bridge.ps1')
. (Join-Path $root 'scripts\setup-obs-upstream.ps1')
$InputsDirectory = $upstreamInputsArgument
$BinaryDirectory = $upstreamBinaryArgument
$manifest = Get-Content -LiteralPath (Join-Path $root 'scripts\obs-upstream-inputs.json') -Raw | ConvertFrom-Json
$inputs = [IO.Path]::GetFullPath($InputsDirectory)
$binary = [IO.Path]::GetFullPath($BinaryDirectory)
if ([IO.Path]::GetFileName($inputs) -ne 'obs-upstream-30.2.3-inputs' -or [IO.Path]::GetFileName($binary) -ne 'build-upstream-30.2.3-ninja') { throw 'Upstream build must use dedicated upstream input/build namespaces' }
Assert-NoReparsePoint $inputs
Assert-NoReparsePoint $binary
$identity = Get-Content -LiteralPath (Join-Path $inputs 'setup-owner.json') -Raw | ConvertFrom-Json
if ($identity.owner -ne 'setup-obs-upstream.ps1' -or -not (Test-ObsUpstreamManifestHash (Join-Path $root 'scripts\obs-upstream-inputs.json') $identity.manifestSha256) -or -not (Test-ObsUpstreamManifestHash (Join-Path $root 'scripts\obs-bridge-setup-inputs.json') $identity.commonManifestSha256)) { throw 'Upstream build inputs do not match setup manifests' }
if (-not (Test-Path -LiteralPath $binary)) {
  if ($CheckOnly) { throw 'Upstream build has not been prepared' }
  New-Item -ItemType Directory -Path $binary | Out-Null
}
Assert-Tree $binary
$source = Join-Path $inputs 'obs-source'
Assert-ObsUpstreamSource $source $manifest.source
foreach ($name in @('prebuilt', 'prebuiltX86', 'qt6', 'cef', 'node-sdk', 'json')) {
  $directory = Join-Path $inputs $name
  Require-File (Join-Path $inputs "$name.receipt.json")
  Assert-Inventory $directory (Get-Content -LiteralPath (Join-Path $inputs "$name.receipt.json") -Raw | ConvertFrom-Json)
}
$previewManifest = Get-Content -LiteralPath (Join-Path $root 'scripts\obs-upstream-preview-inputs.json') -Raw | ConvertFrom-Json
$preview = Join-Path $inputs 'preview-resources'
Require-File (Join-Path $inputs 'preview-resources.receipt.json')
Assert-Inventory $preview (Get-Content -LiteralPath (Join-Path $inputs 'preview-resources.receipt.json') -Raw | ConvertFrom-Json)
foreach ($spec in $previewManifest.files) { Assert-Download (Join-Path $preview $spec.destination) $spec.sha256 $spec.bytes }
$marker = Join-Path $binary 'obs-upstream-build-owner.txt'
if (Test-Path -LiteralPath $marker) {
  if ((Get-Content -LiteralPath $marker -Raw).Trim() -ne $manifest.source.commit) { throw 'Build directory source pin changed' }
} elseif (@(Get-ChildItem -LiteralPath $binary -Force | Where-Object { $_.Name -notin @('CMakeFiles', 'CMakeCache.txt', '.cmake', 'Testing') }).Count -gt 0) {
  throw 'Refusing to repurpose non-upstream build outputs'
}
if ($CheckOnly) { Require-File $marker } else { Write-Utf8 $marker ($manifest.source.commit + "`n") }
$workingSource = Join-Path $binary 'obs-source'
if (-not (Test-Path -LiteralPath $workingSource)) {
  if ($CheckOnly) { throw 'Upstream source mirror is missing' }
  New-Item -ItemType Directory -Path $workingSource | Out-Null
  # Unmodified source mirror keeps upstream-generated .deps/build_x86 out of verified inputs.
  & robocopy.exe $source $workingSource /E /XD .git /XF .git /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw 'Unable to mirror upstream source' }
  Write-Utf8 (Join-Path $workingSource 'nair-source-receipt.txt') ($manifest.source.commit + "`n")
} else {
  $receipt = Join-Path $workingSource 'nair-source-receipt.txt'
  Require-File $receipt
  if ((Get-Content -LiteralPath $receipt -Raw).Trim() -ne $manifest.source.commit) { throw 'Incomplete/differently pinned working source preserved' }
  # Check every original file, including pinned recursive submodules; never repair edits silently.
  foreach ($file in @(Get-ChildItem -LiteralPath $source -File -Recurse -Force | Where-Object { $_.FullName -notmatch '[\\/]\.git([\\/]|$)' })) {
    $relative = $file.FullName.Substring($source.Length + 1)
    $mirror = Join-Path $workingSource $relative
    Require-File $mirror
    if ((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $mirror).Hash) { throw "Modified upstream working source: $relative" }
  }
}
$deps = Join-Path $workingSource '.deps'
if (-not (Test-Path -LiteralPath $deps)) {
  if ($CheckOnly) { throw 'Upstream dependency mirror is missing' }
  New-Item -ItemType Directory -Path $deps | Out-Null
}
foreach ($name in @('prebuilt', 'prebuiltX86', 'qt6')) {
  $spec = $manifest.dependencies.$name
  $architecture = if ($name -eq 'prebuiltX86') { 'x86' } else { 'x64' }
  $kind = if ($name -eq 'qt6') { 'qt6' } else { 'prebuilt' }
  $destinationName = if ($name -eq 'qt6') { "obs-deps-qt6-$($spec.version)-$architecture" } else { "obs-deps-$($spec.version)-$architecture" }
  $destination = Join-Path $deps $destinationName
  if (-not (Test-Path -LiteralPath $destination)) {
    if ($CheckOnly) { throw "Missing dependency mirror: $name" }
    New-Item -ItemType Directory -Path $destination | Out-Null
    & robocopy.exe (Join-Path $inputs $name) $destination /E /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Unable to stage dependency: $name" }
  }
  Assert-Inventory $destination (Get-Content -LiteralPath (Join-Path $inputs "$name.receipt.json") -Raw | ConvertFrom-Json)
  $archive = Join-Path $inputs "cache\$($spec.file)"
  Assert-Download $archive $spec.sha256 $spec.bytes
  $targetArchive = Join-Path $deps $spec.file
  if (-not (Test-Path -LiteralPath $targetArchive)) {
    if ($CheckOnly) { throw "Missing staged archive: $name" }
    Copy-Item -LiteralPath $archive -Destination $targetArchive
  }
  Assert-Download $targetArchive $spec.sha256 $spec.bytes
  $hashMarker = Join-Path $deps ".dependency_${kind}_${architecture}.sha256"
  if (Test-Path -LiteralPath $hashMarker) {
    if ((Get-Content -LiteralPath $hashMarker -Raw).Trim() -ne $spec.sha256) { throw "Dependency mirror identity changed: $name" }
  } elseif ($CheckOnly) { throw "Dependency hash marker is missing: $name" } else { Write-Utf8 $hashMarker $spec.sha256 }
}
$cefMarker = Join-Path $deps '.dependency_cef_x64.sha256'
if (Test-Path -LiteralPath $cefMarker) {
  if ((Get-Content -LiteralPath $cefMarker -Raw).Trim() -ne $manifest.dependencies.cef.sha256) { throw 'CEF mirror identity changed' }
} elseif ($CheckOnly) { throw 'CEF hash marker is missing' } else { Write-Utf8 $cefMarker $manifest.dependencies.cef.sha256 }
Write-Host 'Verified unmodified upstream source and official dependency mirror ready (no build).'
