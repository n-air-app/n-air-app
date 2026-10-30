[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$BuiltImageSource,
  [Parameter(Mandatory = $true)][string]$OutputDir
)
$ErrorActionPreference = 'Stop'
$inputs = Get-Content (Join-Path $PSScriptRoot 'mux-sdk-inputs.json') -Raw | ConvertFrom-Json
$built = (Resolve-Path -LiteralPath $BuiltImageSource).Path
$output = (Resolve-Path -LiteralPath $OutputDir).Path
$record = Join-Path $output 'mux-sdk-provenance.json'
$provenance = Get-Content -LiteralPath $record -Raw | ConvertFrom-Json
function Digest([string]$File) { return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() }
if ($provenance.tag -ne $inputs.tag -or $provenance.commit -ne $inputs.commit -or
    $provenance.baselineObsSha256 -ne $inputs.baselineObsSha256 -or
    $provenance.builtObsSha256 -ne (Digest (Join-Path $output 'obs.dll')) -or
    $provenance.muxHelperSha256 -ne (Digest (Join-Path $output 'obs-ffmpeg-mux.exe'))) {
  throw 'Image source deploy requires a verified mux runtime'
}
$destination = Join-Path $output 'obs-plugins\64bit\image-source.dll'
$before = Digest $destination
if ($before -ne $inputs.baselineImageSourceSha256 -and $before -ne $provenance.imageSourceSha256) {
  throw 'Destination image-source.dll is neither the pinned baseline nor the recorded patched plugin'
}
$builtHash = Digest $built
$receipt = Get-Content -LiteralPath ($built + '.provenance.json') -Raw | ConvertFrom-Json
if ($receipt.tag -ne $inputs.tag -or $receipt.commit -ne $inputs.commit -or
    $receipt.imageSourceSha256 -ne $builtHash -or
    $receipt.baselineImageSourceSha256 -ne $inputs.baselineImageSourceSha256 -or
    $receipt.slideshowSourceSha256 -ne $inputs.patchedSlideshowSha256 -or
    $receipt.slideshowPatchSha256 -ne (Digest (Join-Path $PSScriptRoot 'obs-30.2.4sl41-slideshow-transition-ownership.patch')) -or
    $receipt.imageSourceWrapperSha256 -ne (Digest (Join-Path $PSScriptRoot 'libobs-only.cmake'))) {
  throw 'Built image-source.dll receipt does not match the pinned ownership build'
}
if ($builtHash -eq $inputs.baselineImageSourceSha256) { throw 'Built image-source.dll unexpectedly equals baseline' }
# Opening exclusively fails before copying if the renderer/backend still holds the plugin.
$lock = [IO.File]::Open($destination, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
$lock.Dispose()
Copy-Item -LiteralPath $built -Destination $destination -Force
if ((Digest $destination) -ne $builtHash) { throw 'Deployed image-source.dll hash mismatch' }
foreach ($entry in @{
    imageSourceSha256 = $builtHash
    baselineImageSourceSha256 = $inputs.baselineImageSourceSha256
    slideshowPatchSha256 = (Digest (Join-Path $PSScriptRoot 'obs-30.2.4sl41-slideshow-transition-ownership.patch'))
    slideshowSourceSha256 = $inputs.patchedSlideshowSha256
    imageSourceWrapperSha256 = $receipt.imageSourceWrapperSha256
  }.GetEnumerator()) {
  $provenance | Add-Member -NotePropertyName $entry.Key -NotePropertyValue $entry.Value -Force
}
$provenance | ConvertTo-Json | Set-Content -LiteralPath $record -Encoding UTF8
Write-Output "Pinned image-source plugin deployed: $destination; sha256=$builtHash"
