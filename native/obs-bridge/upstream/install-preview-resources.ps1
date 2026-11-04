[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$InputsDirectory,
  [Parameter(Mandatory = $true)][string]$RuntimeDirectory
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) -Parent
$inputs = [IO.Path]::GetFullPath($InputsDirectory)
$runtime = [IO.Path]::GetFullPath($RuntimeDirectory)
. (Join-Path $root 'scripts\setup-obs-bridge.ps1')
. (Join-Path $root 'scripts\setup-obs-upstream.ps1')
if ([IO.Path]::GetFileName($inputs) -ne 'obs-upstream-30.2.3-inputs' -or [IO.Path]::GetFileName($runtime) -ne 'upstream-runtime' -or [IO.Path]::GetFileName((Split-Path $runtime -Parent)) -ne 'build-upstream-30.2.3-ninja') { throw 'Preview deployment requires dedicated upstream input/runtime namespaces' }
Assert-Tree $inputs
Assert-Tree $runtime
$manifestPath = Join-Path $root 'scripts\obs-upstream-preview-inputs.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$preview = Join-Path $inputs 'preview-resources'
Assert-Inventory $preview (Get-Content -LiteralPath (Join-Path $inputs 'preview-resources.receipt.json') -Raw | ConvertFrom-Json)
if ((Get-ObsUpstreamManifestHash (Join-Path $preview 'preview-inputs.json')) -ne (Get-ObsUpstreamManifestHash $manifestPath)) { throw 'Preview input manifest does not match setup manifest' }
# Validate the complete set before modifying runtime outputs.
foreach ($spec in $manifest.files) { Assert-Download (Join-Path $preview $spec.destination) $spec.sha256 $spec.bytes }
$resources = Join-Path $runtime 'bin\64bit\resources'
$licenses = Join-Path $runtime 'licenses'
New-Item -ItemType Directory -Path $resources, $licenses -Force | Out-Null
foreach ($spec in $manifest.files) {
  $destination = if ($spec.destination.EndsWith('.png')) { Join-Path $resources $spec.destination } else { Join-Path $licenses ('preview-' + $spec.destination) }
  Copy-Item -LiteralPath (Join-Path $preview $spec.destination) -Destination $destination -Force
  Assert-Download $destination $spec.sha256 $spec.bytes
}
Copy-Item -LiteralPath (Join-Path $preview 'preview-inputs.json') -Destination (Join-Path $licenses 'preview-inputs.json') -Force
Write-Host 'Verified bridge preview PNGs and unchanged OSN/Roboto licenses installed (no OSN runtime).'
