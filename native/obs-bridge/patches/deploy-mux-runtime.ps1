[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$BaseRuntime,
  [Parameter(Mandatory = $true)][string]$BuiltObs,
  [Parameter(Mandatory = $true)][string]$OutputDir
)
$ErrorActionPreference = 'Stop'
$inputs = Get-Content (Join-Path $PSScriptRoot 'mux-sdk-inputs.json') -Raw | ConvertFrom-Json
$base = (Resolve-Path -LiteralPath $BaseRuntime).Path.TrimEnd('\')
$output = [IO.Path]::GetFullPath($OutputDir).TrimEnd('\')
if ($output -eq $base -or $output.StartsWith($base + '\', [StringComparison]::OrdinalIgnoreCase) -or
    $base.StartsWith($output + '\', [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Output runtime must be separate from the baseline runtime'
}
if (-not (Test-Path -LiteralPath $BuiltObs -PathType Leaf)) { throw "Missing built libobs: $BuiltObs" }
$baseline = Join-Path $base 'obs.dll'
$baselineHash = (Get-FileHash -LiteralPath $baseline -Algorithm SHA256).Hash.ToLowerInvariant()
if ($baselineHash -eq $inputs.referencePatchedObsSha256) {
  $baseline = Join-Path $base 'obs.original.dll'
  $baselineHash = (Get-FileHash -LiteralPath $baseline -Algorithm SHA256).Hash.ToLowerInvariant()
}
if ($baselineHash -ne $inputs.baselineObsSha256) { throw 'Baseline obs.dll hash mismatch' }
$builtHash = (Get-FileHash -LiteralPath $BuiltObs -Algorithm SHA256).Hash.ToLowerInvariant()
if ($builtHash -eq $inputs.baselineObsSha256) { throw 'Built libobs unexpectedly equals the unpatched baseline' }
New-Item -ItemType Directory -Path $output -Force | Out-Null
foreach ($entry in (Get-ChildItem -LiteralPath $base)) {
  if ($entry.Name -notin @('obs.dll', 'obs.original.dll', 'mux-sdk-provenance.json')) {
    Copy-Item -LiteralPath $entry.FullName -Destination $output -Recurse -Force
  }
}
Copy-Item -LiteralPath $BuiltObs -Destination (Join-Path $output 'obs.dll') -Force
if ((Get-FileHash -LiteralPath (Join-Path $output 'obs.dll') -Algorithm SHA256).Hash.ToLowerInvariant() -ne $builtHash) {
  throw 'Deployed obs.dll hash mismatch'
}
[ordered]@{
  tag = $inputs.tag
  commit = $inputs.commit
  baselineObsSha256 = $baselineHash
  builtObsSha256 = $builtHash
  patchSha256 = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'obs-30.2.4sl41-windows-mux-drain.patch')).Hash.ToLowerInvariant()
  wrapperSha256 = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot 'libobs-only.cmake')).Hash.ToLowerInvariant()
  muxHelperSha256 = (Get-FileHash -LiteralPath (Join-Path $output 'obs-ffmpeg-mux.exe')).Hash.ToLowerInvariant()
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $output 'mux-sdk-provenance.json') -Encoding UTF8
Write-Output "Mux runtime deployed without modifying the baseline: $output; obs.dll=$builtHash"
