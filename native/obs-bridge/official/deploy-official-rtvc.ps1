[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$InputsDirectory,
  [Parameter(Mandatory = $true)][string]$OutputDir
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\..\..\scripts\obs-bridge-setup-common.ps1')
. (Join-Path $PSScriptRoot '..\..\..\scripts\acquire-obs-official-assets.ps1')
$inputsPath = Join-Path $PSScriptRoot '..\patches\rtvc-inputs.json'
$pinsPath = Join-Path $PSScriptRoot '..\..\..\scripts\obs-official-inputs.json'
foreach ($file in @($inputsPath, $pinsPath, $PSCommandPath)) { Assert-NoReparsePoint $file; Require-File $file }
$inputs = Get-Content -LiteralPath $inputsPath -Raw | ConvertFrom-Json
$pins = Get-Content -LiteralPath $pinsPath -Raw | ConvertFrom-Json
$base = [IO.Path]::GetFullPath((Join-Path $InputsDirectory 'rtvc-assets')).TrimEnd('\')
$output = [IO.Path]::GetFullPath($OutputDir).TrimEnd('\')
function Digest([string]$File) { return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() }
if ((Split-Path $output -Leaf) -ne '64bit' -or (Split-Path (Split-Path $output -Parent) -Leaf) -ne 'bin') { throw 'RTVC requires bin\64bit layout' }
$runtimeRoot = Split-Path (Split-Path $output -Parent) -Parent
Assert-Tree $base
Assert-Tree $runtimeRoot
$inputRoot = [IO.Path]::GetFullPath($InputsDirectory).TrimEnd('\')
if ($runtimeRoot -eq $inputRoot -or $runtimeRoot.StartsWith($inputRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or
  $inputRoot.StartsWith($runtimeRoot + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'RTVC output must be separate from inputs' }
& node.exe (Join-Path $PSScriptRoot '..\..\..\bin\obs-bridge-rtvc.js') verify-input $base $inputsPath
if ($LASTEXITCODE -ne 0) { throw 'RTVC independent input verification failed' }
foreach ($file in $inputs.files) {
  $source = Join-Path $base $file.source
  if ((Get-Item -LiteralPath $source).Length -ne $file.size -or (Digest $source) -ne $file.sha256) { throw "Pinned RTVC input mismatch: $($file.source)" }
}
$provenance = Get-Content (Join-Path $output 'official-runtime-provenance.json') -Raw | ConvertFrom-Json
if ($provenance.schemaVersion -ne 1 -or $provenance.releaseReady -ne $false -or $provenance.supplier -ne 'official' -or $provenance.version -ne $pins.source.tag -or
    $provenance.sdkSourceCommit -ne $pins.source.commit -or $provenance.runtimeArchiveSha256 -ne $pins.runtime.sha256 -or
    $provenance.obsSha256 -ne (Digest (Join-Path $output 'obs.dll')) -or
    $provenance.muxHelperSha256 -ne (Digest (Join-Path $output 'obs-ffmpeg-mux.exe'))) { throw 'RTVC deploy requires pinned official provenance' }
function Destination($File) {
  if ($File.destination.StartsWith('obs-plugins\')) { return Join-Path $runtimeRoot $File.destination }
  return Join-Path $output $File.destination
}
$receiptPath = Join-Path $output 'rtvc-provenance.json'
Assert-NoReparsePoint $receiptPath
if (Test-Path -LiteralPath $receiptPath) { throw 'RTVC receipt must be absent' }
foreach ($file in $inputs.files) {
  $destination = Destination $file
  Assert-NoReparsePoint $destination
  if (Test-Path -LiteralPath $destination) { throw "Official RTVC destination must be absent: $destination" }
  $parent = Split-Path $destination -Parent
  while ($parent -ne $runtimeRoot) {
    if ((Test-Path -LiteralPath $parent) -and -not (Test-Path -LiteralPath $parent -PathType Container)) { throw "RTVC parent collision: $parent" }
    $parent = Split-Path $parent -Parent
  }
}
foreach ($file in $inputs.files) {
  $destination = Destination $file
  Assert-NoReparsePoint (Join-Path $base $file.source)
  Assert-NoReparsePoint $destination
  Assert-Download (Join-Path $base $file.source) $file.sha256 $file.size
  if (Test-Path -LiteralPath $destination) { throw "RTVC destination appeared during deploy: $destination" }
  New-Item -ItemType Directory -Path (Split-Path $destination -Parent) -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $base $file.source) -Destination $destination
  Assert-Download $destination $file.sha256 $file.size
}
& node.exe (Join-Path $PSScriptRoot '..\..\..\bin\obs-bridge-asset-receipt.js') create-rtvc-deploy-receipt $inputsPath $PSCommandPath $provenance.obsSha256 $receiptPath
if ($LASTEXITCODE -ne 0) { throw 'RTVC provenance generation failed' }