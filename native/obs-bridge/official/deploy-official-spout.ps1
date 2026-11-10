[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$InputsDirectory,
  [Parameter(Mandatory = $true)][string]$OutputDir
)
$ErrorActionPreference = 'Stop'
function Digest([string]$File) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($File)
  try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
  finally { $stream.Dispose(); $sha.Dispose() }
}
function Assert-PlainPath([string]$Path, [switch]$File, [switch]$Directory) {
  $cursor = [IO.Path]::GetFullPath($Path)
  while ($cursor) {
    if (Test-Path -LiteralPath $cursor) {
      $item = Get-Item -LiteralPath $cursor -Force
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Spout linked path: $cursor" }
    }
    $parent = Split-Path $cursor -Parent
    if ($parent -eq $cursor) { break }
    $cursor = $parent
  }
  if ($File -and -not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "Spout requires file: $Path" }
  if ($Directory -and -not (Test-Path -LiteralPath $Path -PathType Container)) { throw "Spout requires directory: $Path" }
}
function Assert-Relative([string]$Path) {
  if (-not $Path -or $Path -match '[\\:\x00-\x1f<>"|?*]') { throw "Unsafe Spout path: $Path" }
  foreach ($part in $Path.Split('/')) {
    if (-not $part -or $part -in @('.', '..') -or $part -match '[. ]$' -or
        $part -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)') { throw "Unsafe Spout path: $Path" }
  }
}
$inputsPath = Join-Path $PSScriptRoot 'spout-inputs.json'
$pinsPath = Join-Path $PSScriptRoot '..\..\..\scripts\obs-official-inputs.json'
Assert-PlainPath $inputsPath -File
Assert-PlainPath $pinsPath -File
Assert-PlainPath $PSCommandPath -File
$inputs = Get-Content -LiteralPath $inputsPath -Raw | ConvertFrom-Json
$pins = Get-Content -LiteralPath $pinsPath -Raw | ConvertFrom-Json
if ($inputs.schema -ne 3 -or $inputs.releaseReady -ne $false -or $inputs.compiledPlugin -cne 'obs-plugins/64bit/win-spout.dll' -or $inputs.inputIdentity.provider -cne 'pinned-spout-source' -or
    $inputs.files -isnot [Array] -or -not $inputs.files.Count) { throw 'Invalid Spout inputs' }
$base = [IO.Path]::GetFullPath((Join-Path $InputsDirectory 'spout-source')).TrimEnd('\')
$sdk = Join-Path $base $inputs.sdkSource.path
$output = [IO.Path]::GetFullPath($OutputDir).TrimEnd('\')
if ((Split-Path $output -Leaf) -ne '64bit' -or (Split-Path (Split-Path $output -Parent) -Leaf) -ne 'bin') { throw 'Spout requires bin\64bit layout' }
$runtimeRoot = Split-Path (Split-Path $output -Parent) -Parent
Assert-PlainPath $base -Directory
Assert-PlainPath $InputsDirectory -Directory
Assert-PlainPath $runtimeRoot -Directory
Assert-PlainPath $output -Directory
$inputRoot = [IO.Path]::GetFullPath($InputsDirectory).TrimEnd('\')
if ($runtimeRoot -eq $inputRoot -or $runtimeRoot.StartsWith($inputRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or
  $inputRoot.StartsWith($runtimeRoot + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Spout runtime must be separate from inputs' }
  & node.exe (Join-Path $PSScriptRoot '..\..\..\bin\obs-bridge-official.js') verify-spout-source $InputsDirectory
  if ($LASTEXITCODE -ne 0) { throw 'Spout independent source verification failed' }
$provenancePath = Join-Path $output 'official-runtime-provenance.json'
$obsPath = Join-Path $output 'obs.dll'
$muxPath = Join-Path $output 'obs-ffmpeg-mux.exe'
foreach ($file in @($provenancePath, $obsPath, $muxPath)) { Assert-PlainPath $file -File }
$provenance = Get-Content -LiteralPath $provenancePath -Raw | ConvertFrom-Json
if ($provenance.schemaVersion -ne 1 -or $provenance.releaseReady -ne $false -or $provenance.supplier -cne 'official' -or
    $provenance.version -cne $pins.source.tag -or $provenance.sdkSourceCommit -cne $pins.source.commit -or
    $provenance.runtimeArchiveSha256 -cne $pins.runtime.sha256 -or
    $provenance.obsSha256 -cne (Digest $obsPath) -or $provenance.muxHelperSha256 -cne (Digest $muxPath)) {
  throw 'Spout deploy requires pinned official provenance'
}
$receiptPath = Join-Path $output 'spout-provenance.json'
Assert-PlainPath $receiptPath
if (Test-Path -LiteralPath $receiptPath) { throw 'Spout receipt must be absent' }
if (Test-Path -LiteralPath (Join-Path $runtimeRoot $inputs.compiledPlugin)) { throw 'Compiled Spout destination must be absent' }
$destinations = @{ 'bin/64bit/spout-provenance.json' = $true; 'obs-plugins/64bit/win-spout.dll' = $true }
$sources = @{}
$plan = @()
# Validate every source, destination and existing ancestor BEFORE any mkdir/copy.
foreach ($file in $inputs.files) {
  Assert-Relative $file.source
  Assert-Relative $file.destination
  if ($file.origin -cnotin @('sdk', 'source', 'license') -or $file.size -isnot [ValueType] -or
      $file.size -le 0 -or $file.size -gt 9007199254740991 -or [math]::Floor($file.size) -ne $file.size -or
      $file.sha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid Spout asset pin' }
  if ($file.origin -eq 'license') {
    if (-not $file.destination.StartsWith('licenses/spout/', [StringComparison]::Ordinal)) { throw 'Invalid Spout license destination' }
    $source = Join-Path $PSScriptRoot $file.source
  } else {
    if ($file.destination -cnotmatch '^(obs-plugins/64bit/|bin/64bit/|data/obs-plugins/win-spout/locale/)') { throw 'Invalid Spout destination' }
    $sourceRoot = if ($file.origin -eq 'sdk') { $sdk } else { $base }
    $source = Join-Path $sourceRoot $file.source
  }
  $key = "$($file.origin)/$($file.source)"
  if ($destinations.ContainsKey($file.destination) -or $sources.ContainsKey($key)) { throw 'Duplicate Spout asset' }
  $destinations[$file.destination] = $true
  $sources[$key] = $true
  $destination = Join-Path $runtimeRoot $file.destination
  Assert-PlainPath $source -File
  Assert-PlainPath $destination
  if ((Get-Item -LiteralPath $source).Length -ne $file.size -or (Digest $source) -cne $file.sha256) { throw "Pinned Spout input mismatch: $($file.source)" }
  if (Test-Path -LiteralPath $destination) { throw "Spout destination must be absent: $destination" }
  # An existing file in a parent path is also a collision, not a mkdir error.
  $parent = Split-Path $destination -Parent
  while ($parent -ne $runtimeRoot) {
    if ((Test-Path -LiteralPath $parent) -and -not (Test-Path -LiteralPath $parent -PathType Container)) { throw "Spout parent collision: $parent" }
    $parent = Split-Path $parent -Parent
  }
  $plan += @{ source = $source; destination = $destination; pin = $file }
}
foreach ($destination in $destinations.Keys) {
  foreach ($other in $destinations.Keys) {
    if ($other.StartsWith($destination + '/', [StringComparison]::OrdinalIgnoreCase)) { throw 'Spout path overlap' }
  }
}
foreach ($entry in $plan) {
  Assert-PlainPath $entry.source -File
  Assert-PlainPath $entry.destination
  if ((Get-Item -LiteralPath $entry.source).Length -ne $entry.pin.size -or
      (Digest $entry.source) -cne $entry.pin.sha256) { throw 'Spout source changed during deploy' }
  if (Test-Path -LiteralPath $entry.destination) { throw 'Spout destination appeared during deploy' }
  New-Item -ItemType Directory -Path (Split-Path $entry.destination -Parent) -Force | Out-Null
  Copy-Item -LiteralPath $entry.source -Destination $entry.destination
  if ((Get-Item -LiteralPath $entry.destination).Length -ne $entry.pin.size -or
      (Digest $entry.destination) -cne $entry.pin.sha256) { throw "Deployed Spout asset mismatch: $($entry.destination)" }
}
& node.exe (Join-Path $PSScriptRoot '..\..\..\bin\obs-bridge-asset-receipt.js') create-spout-deploy-receipt $inputsPath $PSCommandPath $provenance.obsSha256 $receiptPath
if ($LASTEXITCODE -ne 0) { throw 'Spout provenance generation failed' }