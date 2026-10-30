[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$InputReport,
  [Parameter(Mandatory = $true)][string]$BuildDir,
  [Parameter(Mandatory = $true)][string]$OutputDir
)
$ErrorActionPreference = 'Stop'
$report = Get-Content -LiteralPath $InputReport -Raw | ConvertFrom-Json
& (Join-Path $PSScriptRoot 'verify-full-sdk.ps1') -InputReport $InputReport -SourceDir $report.preparedSource -DepsDir $report.dependencyRoot
$expectedPlugins = @('coreaudio-encoder', 'image-source', 'obs-ffmpeg', 'obs-filters', 'obs-outputs', 'obs-text', 'obs-transitions', 'obs-webrtc', 'obs-x264', 'rtmp-services', 'text-freetype2', 'win-capture', 'win-wasapi')
if ($report.requestedScope -eq 'ProductPinned') {
  $expectedPlugins = @($report.criteria.plugins | Where-Object { $_ -notin @('obs-openvr', 'sl-vst') })
}
if (($report.availablePlugins -join ',') -ne ($expectedPlugins -join ',')) { throw 'Unexpected SDK plugin scope' }
$BuildDir = (Resolve-Path -LiteralPath $BuildDir).Path
$OutputDir = [IO.Path]::GetFullPath($OutputDir)
foreach ($inputRoot in @($BuildDir, $report.preparedSource, $report.dependencyRoot)) {
  if ($OutputDir -eq $inputRoot -or $OutputDir.StartsWith($inputRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or
      $inputRoot.StartsWith($OutputDir + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Output evidence must be isolated from build/source/dependency trees'
  }
}
Get-ChildItem -LiteralPath $BuildDir -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | ForEach-Object { throw 'SDK build reparse point' }
if (Test-Path -LiteralPath $OutputDir) { throw 'Refusing to overwrite full SDK evidence' }
$cachePath = Join-Path $BuildDir 'CMakeCache.txt'
$cacheText = Get-Content -LiteralPath $cachePath -Raw
$sourceHome = $report.preparedSource.Replace('\', '/')
if ($cacheText -notmatch ('(?m)^NAIR_FULL_SDK_SCOPE:[^=]+=' + [regex]::Escape($report.requestedScope) + '\r?$') -or
    $cacheText -notmatch ('(?m)^CMAKE_HOME_DIRECTORY:[^=]+=' + [regex]::Escape($sourceHome) + '\r?$')) { throw 'SDK build cache does not match prepared source/scope' }
$required = @('libobs\obs.dll', 'deps\w32-pthreads\w32-pthreads.dll')
foreach ($plugin in $report.availablePlugins) {
  $outputName = if ($plugin -eq 'motion-effect') { 'motion-transition' } else { $plugin }
  $required += "plugins\$plugin\$outputName.dll"
}
$required += @('plugins\obs-ffmpeg\ffmpeg-mux\obs-ffmpeg-mux.exe', 'libobs-d3d11\libobs-d3d11.dll', 'libobs-opengl\libobs-opengl.dll', 'libobs-winrt\libobs-winrt.dll', 'plugins\win-capture\graphics-hook\graphics-hook64.dll', 'plugins\win-capture\get-graphics-offsets\get-graphics-offsets64.exe', 'plugins\win-capture\inject-helper\inject-helper64.exe')
$targetResults = @()
if ($report.requestedScope -eq 'ProductPinned') {
  $required += @('plugins\obs-browser\obs-browser-page.exe', 'plugins\win-dshow\virtualcam-module\obs-virtualcam-module64.dll')
  foreach ($blocked in $report.blockedTargets) {
    $forbiddenName = switch ($blocked.target) { 'obs-openvr' { 'win-openvr.dll' }; 'sl-vst' { 'obs-vst.dll' }; 'win-streamlabs-vst' { 'win-streamlabs-vst.exe' } }
    if (Get-ChildItem -LiteralPath $BuildDir -Recurse -File -Filter $forbiddenName) { throw "Blocked provenance target unexpectedly exists: $($blocked.target)" }
    $targetResults += $blocked
  }
  foreach ($target in @($report.availablePlugins) + @($report.criteria.helpers | Where-Object { $_ -ne 'win-streamlabs-vst' })) {
    $outputName = switch ($target) { 'motion-effect' { 'motion-transition' }; default { $target } }
    $extension = if ($target -in @('obs-browser-page', 'obs-ffmpeg-mux', 'get-graphics-offsets64', 'inject-helper64')) { '.exe' } else { '.dll' }
    $matches = @(Get-ChildItem -LiteralPath (Join-Path $BuildDir 'plugins') -Recurse -File -Filter ($outputName + $extension))
    if ($matches.Count -ne 1) { throw "Product target output must be unique: $target" }
    $targetResults += [ordered]@{ target = $target; status = 'built'; path = $matches[0].FullName.Substring($BuildDir.Length + 1).Replace('\', '/'); sha256 = (Get-FileHash -LiteralPath $matches[0].FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
  }
}
foreach ($file in $required) {
  if (-not (Test-Path -LiteralPath (Join-Path $BuildDir $file) -PathType Leaf)) { throw "Missing source-built full SDK output: $file" }
}
[IO.Directory]::CreateDirectory($OutputDir) | Out-Null
$artifacts = @(Get-ChildItem -LiteralPath $BuildDir -Recurse -File | Where-Object {
  $_.Extension -in @('.dll', '.exe', '.lib') -and $_.FullName -notmatch '[\\/]CMakeFiles[\\/]'
} | Sort-Object FullName | ForEach-Object {
  $relative = $_.FullName.Substring($BuildDir.Length + 1)
  $destination = Join-Path $OutputDir $relative
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination)) | Out-Null
  Copy-Item -LiteralPath $_.FullName -Destination $destination
  $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  if ((Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hash) { throw 'SDK artifact copy mismatch' }
  [ordered]@{ path = $relative.Replace('\', '/'); sha256 = $hash }
})
$manifest = [ordered]@{
  schemaVersion = 1
  status = 'built-partial-sdk'
  complete = $false
  inputReportSha256 = (Get-FileHash -LiteralPath $InputReport -Algorithm SHA256).Hash.ToLowerInvariant()
  sourceCommit = $report.sourceCommit
  scope = $report.requestedScope
  provenancePolicy = $report.provenancePolicy
  targets = $targetResults
  prebuiltDependencies = $report.verifiedArchives
  missingInputs = $report.missingInputs
  excluded = $report.excluded
  artifacts = $artifacts
}
if ($report.requestedScope -eq 'ProductPinned') {
  $manifest.prebuiltUse = @(
    'CEF wrapper, Qt6, WebRTC, libmediasoupclient, OpenSSL and prebuilt dependency libraries are archive inputs, not source rebuilt by this entry point',
    'Spout libraries and NDI SDK inputs are from pinned plugin git trees, not separately source rebuilt',
    'VLC 3.0.8 headers only; rejected standalone VLC archive not used; runtime provenance/license acceptance pending'
  )
}
Copy-Item -LiteralPath $InputReport -Destination (Join-Path $OutputDir 'inputs.json')
$cache = @(Get-Content -LiteralPath (Join-Path $BuildDir 'CMakeCache.txt') | Where-Object { $_ -match '^(CMAKE_(BUILD_TYPE|C_COMPILER|CXX_COMPILER|GENERATOR|VS_WINDOWS_TARGET_PLATFORM_VERSION)|NAIR_FULL_SDK_SCOPE):' })
[IO.File]::WriteAllLines((Join-Path $OutputDir 'build-settings.txt'), $cache, (New-Object Text.UTF8Encoding($false)))
[IO.File]::WriteAllText((Join-Path $OutputDir 'provenance.json'), ($manifest | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
Write-Output "Source-built SDK artifacts recorded; not a complete SDK: $OutputDir"
