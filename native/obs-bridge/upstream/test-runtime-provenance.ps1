param([string]$BinaryDirectory, [string]$SourceDirectory)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) -Parent
if (-not $BinaryDirectory) { $BinaryDirectory = Join-Path $root 'native\obs-bridge\build-upstream' }
if (-not $SourceDirectory) { $SourceDirectory = Join-Path $root '.local\obs-upstream-inputs\obs-source' }
$runtime = Join-Path $BinaryDirectory 'upstream-runtime'
$receiptPath = Join-Path $runtime 'bin\64bit\upstream-runtime-provenance.json'
$verifier = Join-Path $PSScriptRoot 'verify-upstream-runtime.ps1'
& $verifier -RuntimeDirectory $runtime -SourceDirectory $SourceDirectory
$receipt = Get-Content -LiteralPath $receiptPath -Raw | ConvertFrom-Json
if (@($receipt.PSObject.Properties).Count -ne 4 -or $receipt.version -ne '33.0.1' -or $receipt.commit -ne '65c320b46e1af5c7a555161aea6182cdf7a8c524') { throw 'Runtime provenance identity/schema mismatch' }
foreach ($entry in @(@('obsSha256', 'obs.dll'), @('muxHelperSha256', 'obs-ffmpeg-mux.exe'))) {
  $hash = (Get-FileHash -LiteralPath (Join-Path $runtime "bin\64bit\$($entry[1])") -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($receipt.($entry[0]) -cne $hash) { throw "Runtime provenance digest mismatch: $($entry[0])" }
}
Write-Host 'PASS real source/input verification issues exact upstream runtime provenance and binary digests'
try {
  $rejected = $false
  try { & $verifier -RuntimeDirectory $runtime -SourceDirectory $root } catch {
    if ($_.Exception.Message -notmatch 'requires verified upstream source inputs') { throw }
    $rejected = $true
  }
  if (-not $rejected -or (Test-Path -LiteralPath $receiptPath)) { throw 'Invalid source verification retained/issued provenance' }
  Write-Host 'PASS invalid source rejected and previous runtime provenance invalidated'
} finally {
  # Leave the installed runtime with a freshly verified receipt, even on failure.
  & $verifier -RuntimeDirectory $runtime -SourceDirectory $SourceDirectory
}
