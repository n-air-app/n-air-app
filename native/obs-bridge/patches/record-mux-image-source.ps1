[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$SourceDir,
  [Parameter(Mandatory = $true)][string]$BuiltImageSource
)
$ErrorActionPreference = 'Stop'
$inputs = Get-Content (Join-Path $PSScriptRoot 'mux-sdk-inputs.json') -Raw | ConvertFrom-Json
function Digest([string]$File) { return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() }
function TextDigest([string]$File) {
  $bytes = [Text.Encoding]::UTF8.GetBytes([IO.File]::ReadAllText($File).Replace("`r`n", "`n"))
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}
$commit = & git -C $SourceDir rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $commit -ne $inputs.commit -or
    (TextDigest (Join-Path $SourceDir 'plugins\image-source\obs-slideshow.c')) -ne $inputs.patchedSlideshowSha256 -or
    (TextDigest (Join-Path $SourceDir 'CMakeLists.txt')) -ne (TextDigest (Join-Path $PSScriptRoot 'libobs-only.cmake'))) {
  throw 'Image source build receipt requires the prepared pinned source and wrapper'
}
$patch = Join-Path $PSScriptRoot 'obs-30.2.4sl41-slideshow-transition-ownership.patch'
& git -C $SourceDir apply --reverse --check $patch
if ($LASTEXITCODE -ne 0) { throw 'Slideshow ownership patch is not applied' }
@{
  tag = $inputs.tag
  commit = $inputs.commit
  imageSourceSha256 = (Digest $BuiltImageSource)
  baselineImageSourceSha256 = $inputs.baselineImageSourceSha256
  slideshowPatchSha256 = (Digest $patch)
  slideshowSourceSha256 = $inputs.patchedSlideshowSha256
  imageSourceWrapperSha256 = (Digest (Join-Path $PSScriptRoot 'libobs-only.cmake'))
} | ConvertTo-Json | Set-Content -LiteralPath ($BuiltImageSource + '.provenance.json') -Encoding UTF8
