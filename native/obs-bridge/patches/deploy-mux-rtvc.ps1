[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$BaselinePackage,
  [Parameter(Mandatory = $true)][string]$OutputDir,
  [switch]$CheckInputsOnly,
  [switch]$Upstream
)
$ErrorActionPreference = 'Stop'
$inputsPath = Join-Path $PSScriptRoot 'rtvc-inputs.json'
$inputs = Get-Content -LiteralPath $inputsPath -Raw | ConvertFrom-Json
$muxInputs = Get-Content (Join-Path $PSScriptRoot 'mux-sdk-inputs.json') -Raw | ConvertFrom-Json
$base = (Resolve-Path -LiteralPath $BaselinePackage).Path.TrimEnd('\')
$output = [IO.Path]::GetFullPath($OutputDir).TrimEnd('\')
function Digest([string]$File) { return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() }
if ($output -eq $base -or $output.StartsWith($base + '\', [StringComparison]::OrdinalIgnoreCase) -or
    $base.StartsWith($output + '\', [StringComparison]::OrdinalIgnoreCase)) {
  throw 'RTVC output must be separate from the baseline package'
}
$package = Get-Content (Join-Path $base 'package.json') -Raw | ConvertFrom-Json
if ("$($package.name)@$($package.version)" -ne $inputs.baselinePackage) { throw 'Baseline package version mismatch' }
foreach ($file in $inputs.files) {
  $source = Join-Path $base $file.source
  if ((Get-Item -LiteralPath $source).Length -ne $file.size -or (Digest $source) -ne $file.sha256) {
    throw "Pinned RTVC input mismatch: $($file.source)"
  }
}
if ($CheckInputsOnly) {
  Write-Output 'Pinned RTVC inputs verified without changing the runtime'
  return
}
if ($Upstream) {
  $upstreamInputs = Get-Content (Join-Path $PSScriptRoot '..\..\..\scripts\obs-upstream-inputs.json') -Raw | ConvertFrom-Json
  $provenance = Get-Content (Join-Path $output 'upstream-runtime-provenance.json') -Raw | ConvertFrom-Json
  if ($provenance.version -ne $upstreamInputs.source.tag -or $provenance.commit -ne $upstreamInputs.source.commit -or
      $provenance.obsSha256 -ne (Digest (Join-Path $output 'obs.dll')) -or
      $provenance.muxHelperSha256 -ne (Digest (Join-Path $output 'obs-ffmpeg-mux.exe'))) {
    throw 'RTVC deploy requires a verified upstream runtime'
  }
  if ((Split-Path $output -Leaf) -ne '64bit' -or (Split-Path (Split-Path $output -Parent) -Leaf) -ne 'bin') {
    throw 'RTVC deploy requires the upstream bin\64bit layout'
  }
  $obsSha256 = $provenance.obsSha256
  $runtimeRoot = Split-Path (Split-Path $output -Parent) -Parent
} else {
  $provenance = Get-Content (Join-Path $output 'mux-sdk-provenance.json') -Raw | ConvertFrom-Json
  if ($provenance.tag -ne $muxInputs.tag -or $provenance.commit -ne $muxInputs.commit -or
      $provenance.baselineObsSha256 -ne $muxInputs.baselineObsSha256 -or
      $provenance.builtObsSha256 -ne (Digest (Join-Path $output 'obs.dll')) -or
      $provenance.muxHelperSha256 -ne (Digest (Join-Path $output 'obs-ffmpeg-mux.exe'))) {
    throw 'RTVC deploy requires a verified mux runtime'
  }
  $obsSha256 = $provenance.builtObsSha256
  $runtimeRoot = $output
}
function Destination($File) {
  if ($File.destination.StartsWith('obs-plugins\')) { return Join-Path $runtimeRoot $File.destination }
  return Join-Path $output $File.destination
}
# Validate every existing destination before making any changes.
foreach ($file in $inputs.files) {
  $destination = Destination $file
  if (Test-Path -LiteralPath $destination) {
    if ((Digest $destination) -ne $file.sha256) { throw "Existing RTVC destination mismatch: $destination" }
    $lock = [IO.File]::Open($destination, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    $lock.Dispose()
  }
}
foreach ($file in $inputs.files) {
  $destination = Destination $file
  New-Item -ItemType Directory -Path (Split-Path $destination -Parent) -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $base $file.source) -Destination $destination -Force
  if ((Digest $destination) -ne $file.sha256) { throw "Deployed RTVC asset mismatch: $destination" }
}
[ordered]@{
  schema = 1
  baselinePackage = $inputs.baselinePackage
  pluginVersion = $inputs.pluginVersion
  runtimeVersion = $inputs.runtimeVersion
  builtObsSha256 = $obsSha256
  inputsSha256 = (Digest $inputsPath)
  deployScriptSha256 = (Digest $PSCommandPath)
  files = $inputs.files
} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $output 'rtvc-provenance.json') -Encoding UTF8
Write-Output "Pinned RTVC plugin, VVFX and oneMKL deployed: $output"
