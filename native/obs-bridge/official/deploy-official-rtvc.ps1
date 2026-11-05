[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$BaselinePackage,
  [Parameter(Mandatory = $true)][string]$OutputDir
)
$ErrorActionPreference = 'Stop'
$inputsPath = Join-Path $PSScriptRoot '..\patches\rtvc-inputs.json'
$inputs = Get-Content -LiteralPath $inputsPath -Raw | ConvertFrom-Json
$pins = Get-Content (Join-Path $PSScriptRoot '..\..\..\scripts\obs-official-inputs.json') -Raw | ConvertFrom-Json
$base = (Resolve-Path -LiteralPath $BaselinePackage).Path.TrimEnd('\')
$output = [IO.Path]::GetFullPath($OutputDir).TrimEnd('\')
function Digest([string]$File) { return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() }
if ($output -eq $base -or $output.StartsWith($base + '\', [StringComparison]::OrdinalIgnoreCase) -or
    $base.StartsWith($output + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'RTVC output must be separate from baseline' }
$package = Get-Content (Join-Path $base 'package.json') -Raw | ConvertFrom-Json
if ("$($package.name)@$($package.version)" -ne $inputs.baselinePackage) { throw 'Baseline package version mismatch' }
foreach ($file in $inputs.files) {
  $source = Join-Path $base $file.source
  if ((Get-Item -LiteralPath $source).Length -ne $file.size -or (Digest $source) -ne $file.sha256) { throw "Pinned RTVC input mismatch: $($file.source)" }
}
$provenance = Get-Content (Join-Path $output 'official-runtime-provenance.json') -Raw | ConvertFrom-Json
if ($provenance.supplier -ne 'official' -or $provenance.version -ne $pins.source.tag -or
    $provenance.sdkSourceCommit -ne $pins.source.commit -or $provenance.runtimeArchiveSha256 -ne $pins.runtime.sha256 -or
    $provenance.obsSha256 -ne (Digest (Join-Path $output 'obs.dll')) -or
    $provenance.muxHelperSha256 -ne (Digest (Join-Path $output 'obs-ffmpeg-mux.exe'))) { throw 'RTVC deploy requires pinned official provenance' }
if ((Split-Path $output -Leaf) -ne '64bit' -or (Split-Path (Split-Path $output -Parent) -Leaf) -ne 'bin') { throw 'RTVC requires bin\64bit layout' }
$runtimeRoot = Split-Path (Split-Path $output -Parent) -Parent
function Destination($File) {
  if ($File.destination.StartsWith('obs-plugins\')) { return Join-Path $runtimeRoot $File.destination }
  return Join-Path $output $File.destination
}
foreach ($file in $inputs.files) {
  $destination = Destination $file
  if (Test-Path -LiteralPath $destination) { throw "Official RTVC destination must be absent: $destination" }
}
foreach ($file in $inputs.files) {
  $destination = Destination $file
  New-Item -ItemType Directory -Path (Split-Path $destination -Parent) -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $base $file.source) -Destination $destination
  if ((Digest $destination) -ne $file.sha256) { throw "Deployed RTVC asset mismatch: $destination" }
}
[ordered]@{
  schema = 1
  baselinePackage = $inputs.baselinePackage
  pluginVersion = $inputs.pluginVersion
  runtimeVersion = $inputs.runtimeVersion
  builtObsSha256 = $provenance.obsSha256
  inputsSha256 = (Digest $inputsPath)
  deployScriptSha256 = (Digest $PSCommandPath)
  files = $inputs.files
} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $output 'rtvc-provenance.json') -Encoding UTF8