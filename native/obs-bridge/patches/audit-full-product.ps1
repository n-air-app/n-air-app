[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$SourceDir,
  [Parameter(Mandatory = $true)][string]$CacheDir,
  [Parameter(Mandatory = $true)][string]$ReportPath
)
$ErrorActionPreference = 'Stop'
$manifest = Get-Content (Join-Path $PSScriptRoot 'full-product-inputs.json') -Raw | ConvertFrom-Json
$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
$CacheDir = (Resolve-Path -LiteralPath $CacheDir).Path
$ReportPath = [IO.Path]::GetFullPath($ReportPath)
foreach ($root in @($SourceDir, $CacheDir)) {
  if ($ReportPath -eq $root -or $ReportPath.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Product audit report must be outside input trees'
  }
  Get-ChildItem -LiteralPath $root -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | ForEach-Object { throw 'Product audit input reparse point' }
}
if (Test-Path -LiteralPath $ReportPath) { throw 'Refusing to overwrite product audit evidence' }
function Git([string]$Directory, [string[]]$Arguments) {
  $result = & git.exe -C $Directory @Arguments 2>&1
  if ($LASTEXITCODE -ne 0) { throw "Product source git check failed: $result" }
  return ($result -join "`n")
}
if ((Git $SourceDir @('rev-parse', 'HEAD')) -ne $manifest.sourceCommit -or (Git $SourceDir @('status', '--porcelain'))) { throw 'Product source HEAD mismatch or dirty source' }
$modules = New-Object 'System.Collections.Generic.List[object]'
function Check-Modules([string]$Directory, [string]$Prefix) {
  foreach ($line in ((Git $Directory @('ls-tree', '-r', 'HEAD')) -split "`n")) {
    if ($line -notmatch '^160000 commit ([0-9a-f]{40})\t(.+)$') { continue }
    $commit = $Matches[1]
    $relative = $Matches[2]
    if ($relative -match '^plugins/mac-') { continue }
    $path = Join-Path $Directory $relative
    if (-not (Test-Path (Join-Path $path '.git')) -or (Git $path @('rev-parse', 'HEAD')) -ne $commit -or (Git $path @('status', '--porcelain'))) { throw "Missing, dirty or unpinned product submodule: $Prefix$relative" }
    $modules.Add([ordered]@{ path = "$Prefix$relative"; commit = $commit })
    Check-Modules $path "$Prefix$relative/"
  }
}
Check-Modules $SourceDir ''
$buildspec = Get-Content (Join-Path $SourceDir 'buildspec.json') -Raw | ConvertFrom-Json
$archives = @($manifest.archives | ForEach-Object {
  $file = Join-Path $CacheDir $_.file
  if ($_.sha256 -ne $buildspec.dependencies.($_.name).hashes.'windows-x64'.ToLowerInvariant()) { throw 'Product archive pin disagrees with fixed buildspec' }
  if (-not (Test-Path $file -PathType Leaf) -or (Get-Item $file).Length -ne $_.bytes -or (Get-FileHash $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $_.sha256) { throw "Product archive verification failed: $($_.name)" }
  $_
})
$report = [ordered]@{
  schemaVersion = 1
  status = 'fixed-inputs-verified-full-build-blocked'
  complete = $false
  sourceCommit = $manifest.sourceCommit
  productManifestSha256 = (Get-FileHash (Join-Path $PSScriptRoot 'full-product-inputs.json') -Algorithm SHA256).Hash.ToLowerInvariant()
  buildspecSha256 = (Get-FileHash (Join-Path $SourceDir 'buildspec.json') -Algorithm SHA256).Hash.ToLowerInvariant()
  submodules = @($modules.ToArray())
  verifiedArchives = $archives
  criteria = $manifest.criteria
  unresolved = $manifest.unresolved
}
[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($ReportPath)) | Out-Null
[IO.File]::WriteAllText($ReportPath, ($report | ConvertTo-Json -Depth 10), (New-Object Text.UTF8Encoding($false)))
Write-Output "Verified $($modules.Count) fixed submodules and $($archives.Count) buildspec archives; Full remains blocked: $ReportPath"
