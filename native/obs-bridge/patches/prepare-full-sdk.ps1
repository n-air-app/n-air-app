[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$SourceDir,
  [Parameter(Mandatory = $true)][string]$DepsDir,
  [Parameter(Mandatory = $true)][string]$OutputSource,
  [Parameter(Mandatory = $true)][string]$ReportPath,
  [ValidateSet('Audit', 'Available', 'Full')][string]$Scope = 'Audit'
)
$ErrorActionPreference = 'Stop'
$inputs = Get-Content (Join-Path $PSScriptRoot 'mux-sdk-inputs.json') -Raw | ConvertFrom-Json
$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
$DepsDir = (Resolve-Path -LiteralPath $DepsDir).Path
$OutputSource = [IO.Path]::GetFullPath($OutputSource)
$ReportPath = [IO.Path]::GetFullPath($ReportPath)
foreach ($destination in @($OutputSource, $ReportPath)) {
  foreach ($fixed in @($SourceDir, $DepsDir)) {
    if ($destination -eq $fixed -or $destination.StartsWith($fixed + '\', [StringComparison]::OrdinalIgnoreCase) -or
        $fixed.StartsWith($destination + '\', [StringComparison]::OrdinalIgnoreCase)) {
      throw 'Full SDK output/report must be isolated from fixed source and dependencies'
    }
  }
}
if ($ReportPath.StartsWith($OutputSource + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Report must be outside prepared source' }
foreach ($root in @($SourceDir, $DepsDir)) {
  if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'SDK input root cannot be a reparse point' }
}
function Invoke-FixedGit([string]$Directory, [string[]]$Arguments) {
  $result = & git -C $Directory @Arguments 2>&1
  if ($LASTEXITCODE -ne 0) { throw "git $($Arguments -join ' ') failed: $result" }
  return ($result -join "`n")
}
function Hash([string]$Path) {
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}
if ((Invoke-FixedGit $SourceDir @('rev-parse', 'HEAD')) -ne $inputs.commit -or
    (Invoke-FixedGit $SourceDir @('rev-parse', "$($inputs.tag)^{commit}")) -ne $inputs.commit) {
  throw 'Full SDK source HEAD/tag mismatch'
}
$submodules = @()
$missing = @()
foreach ($line in ((Invoke-FixedGit $SourceDir @('ls-tree', '-r', 'HEAD')) -split "`n")) {
  if ($line -match '^160000 commit ([0-9a-f]{40})\t(.+)$') {
    $commit = $Matches[1]
    $path = $Matches[2]
    if ($path -match '^plugins/mac-') { continue }
    $directory = Join-Path $SourceDir $path
    $present = Test-Path -LiteralPath (Join-Path $directory 'CMakeLists.txt') -PathType Leaf
    if ($present) {
      if ((Invoke-FixedGit $directory @('rev-parse', 'HEAD')) -ne $commit -or (Invoke-FixedGit $directory @('status', '--porcelain'))) {
        throw "Unpinned or dirty full SDK submodule: $path"
      }
    } else { $missing += "source:$path@$commit" }
    $submodules += [ordered]@{ path = $path; commit = $commit; present = $present }
  }
}
foreach ($marker in @('lib\cmake\Qt6\Qt6Config.cmake', 'include\cef_version.h', 'lib\libcef.lib', 'lib\libvlc.lib', 'lib\libfdk-aac.lib')) {
  if (-not (Test-Path -LiteralPath (Join-Path $DepsDir $marker) -PathType Leaf)) { $missing += "dependency:$marker" }
}
$missing += 'toolchain:MSVC ATL atlbase.h (obs-qsv11; not provided by fixed inputs)'
$missing += 'scope:complete Windows plugin/browser/helper graph and x86 inputs are not validated'
Get-ChildItem -LiteralPath $DepsDir -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | ForEach-Object { throw "Dependency reparse point: $($_.FullName)" }
$dependencyFiles = @(Get-ChildItem -LiteralPath $DepsDir -Recurse -File | Sort-Object FullName | ForEach-Object {
  if ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Dependency reparse point: $($_.FullName)" }
  [ordered]@{ path = $_.FullName.Substring($DepsDir.Length + 1).Replace('\', '/'); sha256 = Hash $_.FullName }
})
$patchFiles = @('obs-30.2.4sl41-windows-mux-drain.patch', 'obs-30.2.4sl41-transition-clear-ownership.patch')
$patches = @($patchFiles | ForEach-Object { [ordered]@{ path = $_; sha256 = Hash (Join-Path $PSScriptRoot $_) } })
$buildspec = Get-Content (Join-Path $SourceDir 'buildspec.json') -Raw | ConvertFrom-Json
$archivePins = @($buildspec.dependencies.PSObject.Properties | ForEach-Object {
  [ordered]@{ name = $_.Name; version = $_.Value.version; sha256 = $_.Value.hashes.'windows-x64'; revision = $_.Value.revision.'windows-x64' }
})
$report = [ordered]@{
  schemaVersion = 1
  status = 'input-audit'
  requestedScope = $Scope
  complete = $false
  sourceCommit = $inputs.commit
  sourceTag = $inputs.tag
  submodules = $submodules
  missingInputs = $missing
  excluded = @('OBS desktop UI', 'Lua/Python scripting', 'x86 capture hooks/helpers', 'optional external encoder/SDK runtime redistributables')
  availablePlugins = @('coreaudio-encoder', 'image-source', 'obs-ffmpeg', 'obs-filters', 'obs-outputs', 'obs-text', 'obs-transitions', 'obs-webrtc', 'obs-x264', 'rtmp-services', 'text-freetype2', 'win-capture', 'win-wasapi')
  preparedSource = $OutputSource
  dependencyRoot = $DepsDir
  pluginsWrapperSha256 = Hash (Join-Path $PSScriptRoot 'full-sdk-plugins.cmake')
  dependencyFiles = $dependencyFiles
  patches = $patches
  wrapperSha256 = Hash (Join-Path $PSScriptRoot 'full-sdk.cmake')
  buildspecSha256 = Hash (Join-Path $SourceDir 'buildspec.json')
  dependencyArchivePins = $archivePins
  dependencyArchiveVerified = $false
}
if ($Scope -eq 'Available' -and ((Test-Path -LiteralPath $OutputSource) -or (Test-Path -LiteralPath $ReportPath))) { throw 'Prepared source/report already exists; refusing to overwrite it' }
[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($ReportPath)) | Out-Null
[IO.File]::WriteAllText($ReportPath, ($report | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
if ($Scope -eq 'Audit') { Write-Output "Input audit written: $ReportPath"; return }
if ($Scope -eq 'Full' -and $missing.Count) { throw "Full SDK blocked by missing pinned inputs: $($missing -join ', ')" }
if (Test-Path -LiteralPath $OutputSource) { throw 'Output source already exists; refusing to overwrite it (use a new isolated directory)' }
[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($OutputSource)) | Out-Null
& git clone --quiet --no-hardlinks --no-checkout -- $SourceDir $OutputSource
if ($LASTEXITCODE -ne 0) { throw 'Offline full SDK source clone failed' }
Invoke-FixedGit $OutputSource @('checkout', '--quiet', '--detach', $inputs.commit) | Out-Null
if ($Scope -eq 'Full') {
  foreach ($module in $submodules) {
    $directory = Join-Path $OutputSource $module.path
    & git clone --quiet --no-hardlinks --no-checkout -- (Join-Path $SourceDir $module.path) $directory
    if ($LASTEXITCODE -ne 0) { throw "Offline submodule clone failed: $($module.path)" }
    Invoke-FixedGit $directory @('checkout', '--quiet', '--detach', $module.commit) | Out-Null
  }
}
foreach ($patch in $patchFiles) {
  Invoke-FixedGit $OutputSource @('apply', '--check', (Join-Path $PSScriptRoot $patch)) | Out-Null
}
foreach ($patch in $patchFiles) { Invoke-FixedGit $OutputSource @('apply', (Join-Path $PSScriptRoot $patch)) | Out-Null }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'full-sdk.cmake') -Destination (Join-Path $OutputSource 'CMakeLists.txt')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'full-sdk-plugins.cmake') -Destination (Join-Path $OutputSource 'plugins\CMakeLists.txt')
$report.sourceFiles = @(Get-ChildItem -LiteralPath $OutputSource -Recurse -File -Force | Where-Object { $_.FullName -notmatch '[\\/]\.git[\\/]' } | Sort-Object FullName | ForEach-Object {
  [ordered]@{ path = $_.FullName.Substring($OutputSource.Length + 1).Replace('\', '/'); sha256 = Hash $_.FullName }
})
$report.status = 'prepared-not-built'
[IO.File]::WriteAllText($ReportPath, ($report | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
Write-Output "Isolated $Scope SDK prepared (not a complete SDK): $OutputSource"
