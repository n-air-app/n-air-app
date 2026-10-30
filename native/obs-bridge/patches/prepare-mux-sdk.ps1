[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$SourceDir,
  [Parameter(Mandatory = $true)][string]$DepsDir,
  [Parameter(Mandatory = $true)][string]$SdkDir,
  [Parameter(Mandatory = $true)][string]$RuntimeDir,
  [switch]$CheckOnly,
  [switch]$BuildCoreFromSource
)
$ErrorActionPreference = 'Stop'
$inputs = Get-Content (Join-Path $PSScriptRoot 'mux-sdk-inputs.json') -Raw | ConvertFrom-Json
function Invoke-Git([string[]]$Arguments) {
  $result = & git -C $SourceDir @Arguments 2>&1
  if ($LASTEXITCODE -ne 0) { throw "git $($Arguments -join ' ') failed: $result" }
  return ($result -join "`n")
}
function Get-TextHash([string]$Text) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text.Replace("`r`n", "`n"))))).Replace('-', '').ToLowerInvariant()
  } finally { $sha.Dispose() }
}
function Require-File([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "Missing fixed SDK input: $Path" }
}
$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
if ((Invoke-Git @('rev-parse', 'HEAD')) -ne $inputs.commit -or
    (Invoke-Git @('rev-parse', "$($inputs.tag)^{commit}")) -ne $inputs.commit) {
  throw 'Source HEAD/tag does not match the fixed mux SDK commit'
}
$untracked = Invoke-Git @('ls-files', '--others')
foreach ($file in ($untracked -split "`n")) {
  if ($file -and $file -ne 'cmake/.CMakeBuildNumber') {
    throw "Unexpected SDK source change (including ignored files): $file"
  }
}
$dirty = Invoke-Git @('status', '--porcelain', '--untracked-files=all')
foreach ($line in ($dirty -split "`n")) {
  if ($line -and $line -notin @(' M CMakeLists.txt', ' M libobs/util/pipe-windows.c', ' M libobs/obs-source-transition.c', ' M plugins/image-source/obs-slideshow.c')) {
    throw "Unexpected SDK source change (old experimental patches are forbidden): $line"
  }
}
$pipe = Join-Path $SourceDir 'libobs\util\pipe-windows.c'
$wrapper = Join-Path $SourceDir 'CMakeLists.txt'
$pipeHash = Get-TextHash ([IO.File]::ReadAllText($pipe))
if ($pipeHash -notin @($inputs.upstreamPipeSha256, $inputs.patchedPipeSha256)) {
  throw 'pipe-windows.c does not match either the pinned upstream or mux-only patch'
}
$transition = Join-Path $SourceDir 'libobs\obs-source-transition.c'
$transitionHash = Get-TextHash ([IO.File]::ReadAllText($transition))
if ($transitionHash -notin @($inputs.upstreamTransitionSha256, $inputs.patchedTransitionSha256)) {
  throw 'obs-source-transition.c does not match the pinned upstream or ownership patch'
}
$slideshow = Join-Path $SourceDir 'plugins\image-source\obs-slideshow.c'
$slideshowHash = Get-TextHash ([IO.File]::ReadAllText($slideshow))
if ($slideshowHash -notin @($inputs.upstreamSlideshowSha256, $inputs.patchedSlideshowSha256)) {
  throw 'obs-slideshow.c does not match the pinned upstream or ownership patch'
}
$expectedWrapper = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'libobs-only.cmake'))
$actualWrapper = [IO.File]::ReadAllText($wrapper)
if ($actualWrapper.Replace("`r`n", "`n") -ne $expectedWrapper.Replace("`r`n", "`n")) {
  $upstreamWrapper = Invoke-Git @('show', 'HEAD:CMakeLists.txt')
  if ($actualWrapper.Replace("`r`n", "`n").TrimEnd("`n") -ne $upstreamWrapper.TrimEnd("`n") -and
      (Get-TextHash $actualWrapper) -notin @($inputs.previousWrapperSha256, $inputs.previousCoreWrapperSha256)) {
    throw 'CMakeLists.txt is neither the pinned upstream nor an approved mux-only wrapper'
  }
}
foreach ($file in @('include\obs.h', 'include\util\pipe.h', 'lib\obs.lib')) {
  Require-File (Join-Path $SdkDir $file)
}
if (-not $BuildCoreFromSource) { Require-File (Join-Path $SdkDir 'lib\w32-pthreads.lib') }
if ($BuildCoreFromSource) {
  foreach ($file in @('deps\w32-pthreads\pthread.c', 'deps\w32-pthreads\pthread.h',
      'deps\w32-pthreads\sched.h', 'deps\w32-pthreads\semaphore.h',
      'deps\w32-pthreads\cmake\legacy.cmake')) {
    Require-File (Join-Path $SourceDir $file)
  }
}
foreach ($file in @('include\jansson.h', 'include\zlib.h', 'include\uthash.h',
    'include\libavcodec\avcodec.h', 'include\libavformat\avformat.h',
    'lib\jansson.lib', 'lib\zlib.lib', 'lib\avcodec.lib', 'lib\avformat.lib',
    'lib\avutil.lib', 'lib\swscale.lib', 'lib\swresample.lib')) {
  Require-File (Join-Path $DepsDir $file)
}
if (-not $BuildCoreFromSource) { Require-File (Join-Path $RuntimeDir 'w32-pthreads.dll') }
foreach ($file in @('obs.dll', 'obs-ffmpeg-mux.exe', 'avcodec-61.dll',
    'avformat-61.dll', 'avutil-59.dll', 'swresample-5.dll', 'swscale-8.dll', 'zlib.dll')) {
  Require-File (Join-Path $RuntimeDir $file)
}
$runtimeHash = (Get-FileHash -LiteralPath (Join-Path $RuntimeDir 'obs.dll') -Algorithm SHA256).Hash.ToLowerInvariant()
if ($runtimeHash -eq $inputs.referencePatchedObsSha256) {
  $original = Join-Path $RuntimeDir 'obs.original.dll'
  Require-File $original
  if ((Get-FileHash -LiteralPath $original -Algorithm SHA256).Hash.ToLowerInvariant() -ne $inputs.baselineObsSha256) {
    throw 'Legacy patched runtime does not retain the pinned original obs.dll'
  }
} elseif ($runtimeHash -ne $inputs.baselineObsSha256) {
  throw 'Runtime obs.dll does not match the pinned baseline (or documented legacy patched fixture)'
}
$patches = @(
  @{ Path = (Join-Path $PSScriptRoot 'obs-30.2.4sl41-windows-mux-drain.patch'); Apply = ($pipeHash -eq $inputs.upstreamPipeSha256) },
  @{ Path = (Join-Path $PSScriptRoot 'obs-30.2.4sl41-transition-clear-ownership.patch'); Apply = ($transitionHash -eq $inputs.upstreamTransitionSha256) },
  @{ Path = (Join-Path $PSScriptRoot 'obs-30.2.4sl41-slideshow-transition-ownership.patch'); Apply = ($slideshowHash -eq $inputs.upstreamSlideshowSha256) }
)
# Validate every patch before changing any source, including migration from mux-only inputs.
foreach ($patch in $patches) {
  if ($patch.Apply) {
    Invoke-Git @('apply', '--check', $patch.Path) | Out-Null
  } else {
    Invoke-Git @('apply', '--reverse', '--check', $patch.Path) | Out-Null
  }
}
if (-not $CheckOnly) {
  foreach ($patch in $patches) {
    if ($patch.Apply) { Invoke-Git @('apply', $patch.Path) | Out-Null }
  }
  [IO.File]::WriteAllText($wrapper, $expectedWrapper.Replace("`r`n", "`n"), (New-Object Text.UTF8Encoding $false))
  if ((Get-TextHash ([IO.File]::ReadAllText($pipe))) -ne $inputs.patchedPipeSha256) {
    throw 'Applied mux patch hash mismatch'
  }
  if ((Get-TextHash ([IO.File]::ReadAllText($transition))) -ne $inputs.patchedTransitionSha256) {
    throw 'Applied transition ownership patch hash mismatch'
  }
  if ((Get-TextHash ([IO.File]::ReadAllText($slideshow))) -ne $inputs.patchedSlideshowSha256) {
    throw 'Applied slideshow ownership patch hash mismatch'
  }
}
Write-Output "Fixed mux SDK inputs verified: $($inputs.tag) / $($inputs.commit); runtime=$runtimeHash; checkOnly=$CheckOnly"
