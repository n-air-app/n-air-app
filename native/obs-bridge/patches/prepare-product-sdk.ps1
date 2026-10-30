[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$SourceDir,
  [Parameter(Mandatory = $true)][string]$CacheDir,
  [Parameter(Mandatory = $true)][string]$DepsDir,
  [Parameter(Mandatory = $true)][string]$OutputSource,
  [Parameter(Mandatory = $true)][string]$ReportPath
)
$ErrorActionPreference = 'Stop'
$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
$DepsDir = (Resolve-Path -LiteralPath $DepsDir).Path
$OutputSource = [IO.Path]::GetFullPath($OutputSource)
$ReportPath = [IO.Path]::GetFullPath($ReportPath)
foreach ($output in @($OutputSource, $ReportPath)) {
  foreach ($inputRoot in @($SourceDir, $DepsDir, (Resolve-Path $CacheDir).Path)) {
    if ($output -eq $inputRoot -or $output.StartsWith($inputRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or $inputRoot.StartsWith($output + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Product output must be isolated from inputs' }
  }
  if (Test-Path -LiteralPath $output) { throw 'Refusing to overwrite prepared product input/evidence' }
  $ancestor = [IO.Path]::GetDirectoryName($output)
  while ($ancestor) {
    if ((Test-Path -LiteralPath $ancestor) -and ((Get-Item -LiteralPath $ancestor).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Product output ancestor cannot be a reparse point' }
    $ancestor = [IO.Path]::GetDirectoryName($ancestor)
  }
}
if ($ReportPath -eq $OutputSource -or $ReportPath.StartsWith($OutputSource + '\', [StringComparison]::OrdinalIgnoreCase) -or $OutputSource.StartsWith($ReportPath + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Report must be outside prepared source' }
$auditPath = $ReportPath + '.audit.json'
& (Join-Path $PSScriptRoot 'audit-full-product.ps1') -SourceDir $SourceDir -CacheDir $CacheDir -ReportPath $auditPath
$audit = Get-Content -LiteralPath $auditPath -Raw | ConvertFrom-Json
function Git([string]$Directory, [string[]]$Arguments) {
  $result = & git.exe -C $Directory @Arguments 2>&1
  if ($LASTEXITCODE -ne 0) { throw "Offline product git failed: $result" }
  return ($result -join "`n")
}
function Clone-Fixed([string]$InputPath, [string]$OutputPath, [string]$Commit) {
  Git $InputPath @('clone', '--quiet', '--no-hardlinks', '--no-checkout', '--', $InputPath, $OutputPath) | Out-Null
  Git $OutputPath @('checkout', '--quiet', '--detach', $Commit) | Out-Null
}
[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($OutputSource)) | Out-Null
Clone-Fixed $SourceDir $OutputSource $audit.sourceCommit
foreach ($module in $audit.submodules) { Clone-Fixed (Join-Path $SourceDir $module.path) (Join-Path $OutputSource $module.path) $module.commit }
function Hash([string]$Path) { return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
$patches = @('obs-30.2.4sl41-windows-mux-drain.patch', 'obs-30.2.4sl41-transition-clear-ownership.patch')
foreach ($patch in $patches) { Git $OutputSource @('apply', '--check', (Join-Path $PSScriptRoot $patch)) | Out-Null }
foreach ($patch in $patches) { Git $OutputSource @('apply', (Join-Path $PSScriptRoot $patch)) | Out-Null }
Copy-Item (Join-Path $PSScriptRoot 'full-sdk.cmake') (Join-Path $OutputSource 'CMakeLists.txt')
Copy-Item (Join-Path $PSScriptRoot 'product-sdk-plugins.cmake') (Join-Path $OutputSource 'plugins\CMakeLists.txt')
function Inventory([string]$Root, [bool]$Source) {
  Get-ChildItem -LiteralPath $Root -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | ForEach-Object { throw 'Product input reparse point' }
  return @(Get-ChildItem -LiteralPath $Root -Recurse -File -Force | Where-Object { -not $Source -or $_.FullName -notmatch '[\\/]\.git([\\/]|$)' } | Sort-Object FullName | ForEach-Object {
    [ordered]@{ path = $_.FullName.Substring($Root.Length + 1).Replace('\', '/'); sha256 = Hash $_.FullName }
  })
}
$manifest = Get-Content (Join-Path $PSScriptRoot 'full-product-inputs.json') -Raw | ConvertFrom-Json
$report = [ordered]@{
  schemaVersion = 1; status = 'prepared-not-built'; requestedScope = 'ProductPinned'; complete = $false
  provenancePolicy = 'require_original_provenance'; sourceCommit = $audit.sourceCommit; sourceTag = '30.2.4sl41'
  preparedSource = $OutputSource; dependencyRoot = $DepsDir
  wrapperSha256 = Hash (Join-Path $PSScriptRoot 'full-sdk.cmake')
  pluginsWrapperSha256 = Hash (Join-Path $PSScriptRoot 'product-sdk-plugins.cmake')
  productManifestSha256 = Hash (Join-Path $PSScriptRoot 'full-product-inputs.json')
  buildspecSha256 = Hash (Join-Path $OutputSource 'buildspec.json')
  patches = @($patches | ForEach-Object { [ordered]@{ path = $_; sha256 = Hash (Join-Path $PSScriptRoot $_) } })
  sourceFiles = Inventory $OutputSource $true; dependencyFiles = Inventory $DepsDir $false
  submodules = $audit.submodules; verifiedArchives = $audit.verifiedArchives
  availablePlugins = @($manifest.criteria.plugins | Where-Object { $_ -notin @('obs-openvr', 'sl-vst') })
  blockedTargets = @(
    [ordered]@{ target = 'obs-openvr'; status = 'blocked'; reason = 'OpenVR SDK original revision/attestation absent; mutable master forbidden' },
    [ordered]@{ target = 'sl-vst'; status = 'blocked'; reason = 'Required Crashpad archive has no authenticated upstream hash; measured hash adoption forbidden' },
    [ordered]@{ target = 'win-streamlabs-vst'; status = 'blocked'; reason = 'Required Crashpad archive has no authenticated upstream hash; measured hash adoption forbidden' }
  )
  criteria = $manifest.criteria; excluded = $manifest.criteria.excludedOptional
}
[IO.File]::WriteAllText($ReportPath, ($report | ConvertTo-Json -Depth 12), (New-Object Text.UTF8Encoding($false)))
Write-Output "ProductPinned offline input prepared; complete=false; OpenVR/VST blocked: $ReportPath"
