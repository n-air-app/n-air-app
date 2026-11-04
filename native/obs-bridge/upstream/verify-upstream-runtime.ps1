[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$RuntimeDirectory,
  [Parameter(Mandatory = $true)][string]$SourceDirectory
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) -Parent
. (Join-Path $root 'scripts\setup-obs-bridge.ps1')
$runtime = [IO.Path]::GetFullPath($RuntimeDirectory)
if ([IO.Path]::GetFileName($runtime) -ne 'upstream-runtime' -or [IO.Path]::GetFileName((Split-Path $runtime -Parent)) -ne 'build-upstream-30.2.3-ninja') { throw 'Refusing non-upstream runtime output' }
Assert-Tree $runtime
$provenancePath = Join-Path $runtime 'bin\64bit\upstream-runtime-provenance.json'
# A failed re-verification must not leave an earlier successful receipt behind.
if (Test-Path -LiteralPath $provenancePath) { Remove-Item -LiteralPath $provenancePath -Force }
$source = [IO.Path]::GetFullPath($SourceDirectory)
$inputs = Split-Path $source -Parent
if ([IO.Path]::GetFileName($source) -ne 'obs-source' -or [IO.Path]::GetFileName($inputs) -ne 'obs-upstream-30.2.3-inputs') { throw 'Runtime provenance requires verified upstream source inputs' }
& (Join-Path $PSScriptRoot 'prepare-upstream-build.ps1') -InputsDirectory $inputs -BinaryDirectory (Split-Path $runtime -Parent) -CheckOnly
$manifest = Get-Content -LiteralPath (Join-Path $root 'scripts\obs-upstream-inputs.json') -Raw | ConvertFrom-Json
if (Test-Path -LiteralPath (Join-Path $runtime 'obs-plugins\64bit\frontend-tools.dll')) { throw 'Frontend-only module present in headless runtime: frontend-tools' }
foreach ($file in @('bin\64bit\obs.dll', 'bin\64bit\w32-pthreads.dll', 'bin\64bit\obs-frontend-api.dll', 'bin\64bit\libobs-opengl.dll', 'bin\64bit\libobs-d3d11.dll', 'bin\64bit\obs-ffmpeg-mux.exe', 'bin\64bit\Qt6Widgets.dll', 'bin\64bit\Qt6Gui.dll', 'bin\64bit\Qt6Core.dll', 'data\libobs\default.effect')) { Require-File (Join-Path $runtime $file) }
foreach ($plugin in @('image-source', 'obs-browser', 'obs-ffmpeg', 'obs-filters', 'obs-outputs', 'obs-x264', 'obs-text', 'text-freetype2', 'obs-transitions', 'win-capture', 'win-dshow', 'win-wasapi', 'rtmp-services')) { Require-File (Join-Path $runtime "obs-plugins\64bit\$plugin.dll") }
Require-File (Join-Path $runtime 'obs-plugins\64bit\obs-browser-page.exe')
Require-File (Join-Path $runtime 'obs-plugins\64bit\libcef.dll')
$licenses = Join-Path $runtime 'licenses'
New-Item -ItemType Directory -Path $licenses -Force | Out-Null
$copying = Join-Path $SourceDirectory 'COPYING'
Require-File $copying
Copy-Item -LiteralPath $copying -Destination (Join-Path $licenses 'OBS-COPYING') -Force
foreach ($directory in @((Join-Path $SourceDirectory 'plugins\obs-browser'), (Join-Path $SourceDirectory 'plugins\win-dshow\libdshowcapture'))) {
  foreach ($file in @(Get-ChildItem -LiteralPath $directory -File | Where-Object Name -match '^(LICENSE|COPYING|NOTICE)')) {
    Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $licenses ((Split-Path $directory -Leaf) + '-' + $file.Name)) -Force
  }
}
& (Join-Path $PSScriptRoot 'install-preview-resources.ps1') -InputsDirectory $inputs -RuntimeDirectory $runtime
Write-Json $provenancePath ([ordered]@{
  version = $manifest.source.tag
  commit = $manifest.source.commit
  obsSha256 = (Get-FileHash -LiteralPath (Join-Path $runtime 'bin\64bit\obs.dll') -Algorithm SHA256).Hash.ToLowerInvariant()
  muxHelperSha256 = (Get-FileHash -LiteralPath (Join-Path $runtime 'bin\64bit\obs-ffmpeg-mux.exe') -Algorithm SHA256).Hash.ToLowerInvariant()
})
Write-Host 'Upstream installed core binaries/data/layout and provenance verified. Live startup/streaming/recording still require runtime tests.'
