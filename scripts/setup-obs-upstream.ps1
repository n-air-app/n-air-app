# Dot-source after setup-obs-bridge.ps1's shared acquisition helpers. Setup never configures/builds OBS.
function Get-ObsUpstreamManifestHash([string]$Path, [switch]$CrLf) {
  $text = [IO.File]::ReadAllText($Path, [Text.UTF8Encoding]::new($false, $true)).Replace("`r`n", "`n")
  if ($CrLf) { $text = $text.Replace("`n", "`r`n") }
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash([Text.UTF8Encoding]::new($false).GetBytes($text))).Replace('-', '') } finally { $sha.Dispose() }
}
function Test-ObsUpstreamManifestHash([string]$Path, [string]$Hash) {
  # Accept historical CRLF receipts without accepting any content edits.
  return $Hash -eq (Get-ObsUpstreamManifestHash $Path) -or $Hash -eq (Get-ObsUpstreamManifestHash $Path -CrLf)
}
function Get-ObsUpstreamTools($Spec) {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  Require-File $vswhere
  $installations = @(& $vswhere -products '*' -version "[$($Spec.visualStudioMajor).0,$($Spec.visualStudioMajor + 1).0)" -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 Microsoft.VisualStudio.Component.VC.CMake.Project -property installationPath)
  foreach ($vs in $installations) {
    $devcmd = Join-Path $vs 'Common7\Tools\VsDevCmd.bat'
    $cmake = Join-Path $vs 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
    $ninja = Join-Path $vs 'Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja\ninja.exe'
    if (-not (Test-Path -LiteralPath $devcmd) -or -not (Test-Path -LiteralPath $cmake) -or -not (Test-Path -LiteralPath $ninja)) { continue }
    $lines = & $env:ComSpec /d /s /c ('call "{0}" -no_logo -arch=x64 -host_arch=x64 -vcvars_ver={1} -winsdk={2} >nul && set' -f $devcmd, $Spec.msvcVersion, $Spec.windowsSdkVersion)
    if ($LASTEXITCODE -ne 0) { continue }
    $environment = @{}
    foreach ($line in $lines) { if ($line -match '^([^=]+)=(.*)$') { $environment[$matches[1]] = $matches[2] } }
    if (-not $environment.ContainsKey('VCToolsVersion') -or $environment.VCToolsVersion.TrimEnd('\') -ne $Spec.msvcVersion) { continue }
    if (-not $environment.ContainsKey('WindowsSDKVersion') -or $environment.WindowsSDKVersion.TrimEnd('\') -ne $Spec.windowsSdkVersion) { continue }
    $compiler = Join-Path $environment.VCToolsInstallDir 'bin\Hostx64\x64\cl.exe'
    Require-File $compiler
    Require-File (Join-Path $environment.VCToolsInstallDir 'bin\Hostx64\x86\cl.exe')
    Require-File (Join-Path $environment.WindowsSdkDir "Include\$($Spec.windowsSdkVersion)\um\Windows.h")
    # Drain native stdout before selecting a line: Windows PowerShell can terminate
    # cmake early for Select-Object -First and set LASTEXITCODE to -1.
    $versionOutput = @(& $cmake --version)
    $cmakeExitCode = $LASTEXITCODE
    $version = $versionOutput | Select-Object -First 1
    if ($cmakeExitCode -ne 0 -or $version -notmatch 'cmake version (\d+\.\d+\.\d+)' -or [version]$matches[1] -lt [version]$Spec.minimumCmakeVersion) { continue }
    return @{ visualStudio = $vs; devcmd = $devcmd; cmake = $cmake; ninja = $ninja; compiler = $compiler; environment = $environment }
  }
  throw "OBS 30.2.3 requires supported VS 2026 (18.x), MSVC $($Spec.msvcVersion) x64/x86, Windows SDK $($Spec.windowsSdkVersion), and CMake >= $($Spec.minimumCmakeVersion). No unpinned toolset fallback is permitted."
}
function Assert-ObsUpstreamSource([string]$Source, $Spec) {
  Assert-Tree $Source
  if ((Invoke-Git $Source @('rev-parse', 'HEAD')) -ne $Spec.commit -or (Invoke-Git $Source @('rev-parse', "$($Spec.tag)^{commit}")) -ne $Spec.commit) { throw 'Upstream source HEAD/tag pin mismatch; checkout is never reset' }
  if (Invoke-Git $Source @('status', '--porcelain', '--untracked-files=all', '--ignored')) { throw 'Upstream source is modified or contains generated files; use fresh inputs' }
  foreach ($line in ((Invoke-Git $Source @('submodule', 'status', '--recursive')) -split "`n")) {
    if ($line -and $line[0] -ne ' ') { throw "Upstream submodule is missing or not pinned: $line" }
  }
  $presets = Get-Content -LiteralPath (Join-Path $Source 'CMakePresets.json') -Raw | ConvertFrom-Json
  $windows = @($presets.configurePresets | Where-Object name -eq 'windows-x64')
  if ($windows.Count -ne 1 -or $windows[0].generator -ne 'Visual Studio 17 2022') { throw 'Pinned source does not declare the OBS 30 VS 2022/v143 baseline' }
}
function Set-ObsUpstreamPreset([string]$Path, [string]$Name, $Preset) {
  $owner = 'n-air-app/obs-upstream-setup/1'
  $document = if (Test-Path -LiteralPath $Path) { Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json } else { [pscustomobject]@{ version = 3 } }
  if ($document.version -lt 3 -or $document.version -gt 10) { throw 'Unsupported CMakeUserPresets schema' }
  foreach ($collection in @('configurePresets', 'buildPresets', 'testPresets')) {
    $others = @()
    if ($document.PSObject.Properties[$collection]) {
      if ($document.$collection -isnot [Array]) { throw "Invalid preset collection: $collection" }
      $existing = @($document.$collection | Where-Object name -eq $Name)
      if ($existing.Count -gt 1) { throw "Duplicate upstream preset: $Name" }
      if ($existing.Count -eq 1 -and (-not $existing[0].PSObject.Properties['vendor'] -or -not $existing[0].vendor.PSObject.Properties[$owner] -or $existing[0].vendor.$owner.owner -ne 'setup-obs-upstream.ps1')) { throw "Refusing to overwrite user/Streamlabs preset: $Name" }
      $others = @($document.$collection | Where-Object name -ne $Name)
    }
    $entry = if ($collection -eq 'configurePresets') { $Preset } elseif ($collection -eq 'buildPresets') {
      @{ name = $Name; configurePreset = $Name; configuration = 'RelWithDebInfo'; vendor = @{ $owner = @{ owner = 'setup-obs-upstream.ps1' } } }
    } else {
      @{ name = $Name; configurePreset = $Name; configuration = 'RelWithDebInfo'; execution = @{ jobs = 1; noTestsAction = 'error' }; output = @{ outputOnFailure = $true }; vendor = @{ $owner = @{ owner = 'setup-obs-upstream.ps1' } } }
    }
    # All suppliers expose the common compile contract while retaining supplier ownership.
    $entry.vendor['n-air-app/obs-bridge-setup/1'] = @{ owner = 'setup-obs-bridge.ps1' }
    if ($collection -eq 'configurePresets' -and $entry.vendor[$owner].Contains('inputsDirectory')) {
      $entry.vendor['n-air-app/obs-bridge-setup/1']['inputsDirectory'] = $entry.vendor[$owner].inputsDirectory
    }
    $document | Add-Member -NotePropertyName $collection -NotePropertyValue @($others + $entry) -Force
  }
  $stage = "$Path.obs-upstream-stage"
  if (Test-Path -LiteralPath $stage) { throw "Existing preset staging file: $stage" }
  try { Write-Json $stage $document; Move-Item -LiteralPath $stage -Destination $Path -Force } finally { if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Force } }
}
function Invoke-ObsUpstreamSetup {
  [CmdletBinding()]
  param([string]$InputsDirectory, [string]$PresetName = 'obs-bridge-upstream', [string]$BinaryDirectory)
  $root = Split-Path $PSScriptRoot -Parent
  $manifestPath = Join-Path $PSScriptRoot 'obs-upstream-inputs.json'
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $common = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'obs-bridge-setup-inputs.json') -Raw | ConvertFrom-Json
  if ($env:OS -ne 'Windows_NT') { throw 'OBS upstream setup requires Windows x64' }
  foreach ($tool in @('node.exe', 'git.exe', 'curl.exe', 'tar.exe')) { if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Required tool missing: $tool" } }
  $node = (& node.exe -p 'JSON.stringify({version:process.versions.node,arch:process.arch,execPath:process.execPath})' | ConvertFrom-Json)
  if ($node.arch -ne 'x64' -or [version]$node.version -lt [version]$common.node.minimumVersion -or [int]$node.version.Split('.')[0] -notin $common.node.supportedMajors) { throw 'Run setup with supported x64 Node 24/26' }
  $tools = Get-ObsUpstreamTools $manifest.toolchain
  if (-not $InputsDirectory) { $InputsDirectory = Join-Path $root '.local\obs-upstream-30.2.3-inputs' }
  if (-not $BinaryDirectory) { $BinaryDirectory = Join-Path $root 'native\obs-bridge\build-upstream-30.2.3-ninja' }
  $script:inputsRoot = [IO.Path]::GetFullPath($InputsDirectory)
  $binary = [IO.Path]::GetFullPath($BinaryDirectory)
  # Dedicated namespaces prevent an upstream setup from repurposing existing portable inputs/builds.
  if ([IO.Path]::GetFileName($script:inputsRoot) -ne 'obs-upstream-30.2.3-inputs' -or [IO.Path]::GetFileName($binary) -ne 'build-upstream-30.2.3-ninja') { throw 'Use separate obs-upstream-30.2.3-inputs and build-upstream-30.2.3-ninja directories' }
  if ($binary.StartsWith($script:inputsRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or $script:inputsRoot.StartsWith($binary + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Inputs/build directories must not overlap' }
  Assert-NoReparsePoint $script:inputsRoot
  Assert-NoReparsePoint $binary
  $presetFile = Join-Path $root 'native\obs-bridge\CMakeUserPresets.json'
  # Validate preset ownership before any downloads/writes.
  if (Test-Path -LiteralPath $presetFile) {
    $document = Get-Content -LiteralPath $presetFile -Raw | ConvertFrom-Json
    foreach ($collection in @('configurePresets', 'buildPresets', 'testPresets')) {
      if (-not $document.PSObject.Properties[$collection]) { continue }
      foreach ($preset in @($document.$collection | Where-Object name -eq $PresetName)) {
        if (-not $preset.PSObject.Properties['vendor'] -or -not $preset.vendor.PSObject.Properties['n-air-app/obs-upstream-setup/1']) { throw "Refusing existing non-upstream preset: $PresetName" }
      }
    }
  }
  if (Test-Path -LiteralPath $binary) {
    $buildMarker = Join-Path $binary 'obs-upstream-build-owner.txt'
    Require-File $buildMarker
    if ((Get-Content -LiteralPath $buildMarker -Raw).Trim() -ne $manifest.source.commit) { throw 'Refusing unowned or differently pinned upstream build directory' }
  }
  $identity = @{ owner = 'setup-obs-upstream.ps1'; schemaVersion = 1; manifestSha256 = Get-ObsUpstreamManifestHash $manifestPath; commonManifestSha256 = Get-ObsUpstreamManifestHash (Join-Path $PSScriptRoot 'obs-bridge-setup-inputs.json') }
  $marker = Join-Path $script:inputsRoot 'setup-owner.json'
  if (Test-Path -LiteralPath $script:inputsRoot) {
    Assert-Tree $script:inputsRoot
    if (-not (Test-Path -LiteralPath $marker)) { if (@(Get-ChildItem -LiteralPath $script:inputsRoot -Force).Count -gt 0) { throw 'Refusing unowned upstream inputs' } } else {
      $previous = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
      foreach ($key in $identity.Keys) {
        $matchesIdentity = $previous.PSObject.Properties[$key] -and $previous.$key -eq $identity[$key]
        if ($previous.PSObject.Properties[$key] -and $key -eq 'manifestSha256') { $matchesIdentity = Test-ObsUpstreamManifestHash $manifestPath $previous.$key }
        if ($previous.PSObject.Properties[$key] -and $key -eq 'commonManifestSha256') { $matchesIdentity = Test-ObsUpstreamManifestHash (Join-Path $PSScriptRoot 'obs-bridge-setup-inputs.json') $previous.$key }
        if (-not $matchesIdentity) { throw "Upstream input identity changed ($key); use fresh inputs" }
      }
    }
  } else { New-Item -ItemType Directory -Path $script:inputsRoot | Out-Null }
  if (-not (Test-Path -LiteralPath $marker)) { Write-Json $marker $identity }
  $cache = Join-Path $script:inputsRoot 'cache'
  New-Item -ItemType Directory -Path $cache -Force | Out-Null
  $source = Join-Path $script:inputsRoot 'obs-source'
  $sourceReceipt = "$source.receipt.json"
  if (-not (Test-Path -LiteralPath $source)) {
    if (Test-Path -LiteralPath $sourceReceipt) { throw 'Source receipt without checkout' }
    $stage = "$source.stage"
    if (Test-Path -LiteralPath $stage) { throw 'Incomplete upstream checkout preserved; use fresh inputs' }
    & git.exe -c core.autocrlf=false clone --quiet --depth 1 --branch $manifest.source.tag $manifest.source.repository $stage
    if ($LASTEXITCODE -ne 0) { throw 'Pinned upstream clone failed' }
    if ((Invoke-Git $stage @('rev-parse', 'HEAD')) -ne $manifest.source.commit) { throw 'Upstream source commit mismatch' }
    Invoke-Git $stage @('-c', 'core.autocrlf=false', 'submodule', 'update', '--init', '--recursive', '--depth', '1') | Out-Null
    Assert-ObsUpstreamSource $stage $manifest.source
    Move-SetupDirectory $stage $source
    Write-Json $sourceReceipt $manifest.source
  }
  Require-File $sourceReceipt
  $receipt = Get-Content -LiteralPath $sourceReceipt -Raw | ConvertFrom-Json
  if ($receipt.commit -ne $manifest.source.commit -or $receipt.repository -ne $manifest.source.repository) { throw 'Source receipt does not match pin' }
  Assert-ObsUpstreamSource $source $manifest.source
  $sourcePresets = Get-Content -LiteralPath (Join-Path $source 'CMakePresets.json') -Raw | ConvertFrom-Json
  $official = (Get-Content -LiteralPath (Join-Path $source 'buildspec.json') -Raw | ConvertFrom-Json).dependencies
  $depPaths = @{}
  foreach ($name in @('prebuilt', 'prebuiltX86', 'qt6', 'cef')) {
    $spec = $manifest.dependencies.$name
    $officialName = if ($name -eq 'prebuiltX86') { 'prebuilt' } else { $name }
    $platform = if ($name -eq 'prebuiltX86') { 'windows-x86' } else { 'windows-x64' }
    if ($official.$officialName.hashes.$platform -ne $spec.sha256 -or $official.$officialName.version -ne $spec.version) { throw "Dependency pin differs from upstream: $name" }
    if ($name -eq 'cef' -and $official.cef.revision.'windows-x64' -ne $spec.revision) { throw 'CEF revision differs from upstream' }
    $archive = Get-PinnedDownload $spec $cache
    $depPaths[$name] = Ensure-Component $name { param($stage) Expand-VerifiedArchive $archive $stage }
  }
  Require-File (Join-Path $depPaths.prebuilt 'share\obs-deps\VERSION')
  Require-File (Join-Path $depPaths.qt6 'lib\cmake\Qt6\Qt6Config.cmake')
  $cef = $depPaths.cef
  if (-not (Test-Path -LiteralPath (Join-Path $cef 'cmake\FindCEF.cmake'))) {
    $candidates = @(Get-ChildItem -LiteralPath $cef -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'cmake\FindCEF.cmake') })
    if ($candidates.Count -ne 1) { throw 'Ambiguous CEF archive layout' }
    $cef = $candidates[0].FullName
  }
  $sdkVersion = $common.node.sdkVersion
  $headers = Get-NodeDownload $sdkVersion "node-v$sdkVersion-headers.tar.gz" $cache $common.node.distribution
  $library = Get-NodeDownload $sdkVersion 'win-x64/node.lib' $cache $common.node.distribution
  $nodeSdk = Ensure-Component 'node-sdk' { param($stage) Expand-VerifiedArchive $headers $stage; Copy-Item -LiteralPath $library -Destination (Join-Path $stage 'node.lib') }
  $jsonHeader = Get-PinnedDownload $common.json $cache
  $json = Ensure-Component 'json' { param($stage) New-Item -ItemType Directory -Path (Join-Path $stage 'nlohmann') | Out-Null; Copy-Item -LiteralPath $jsonHeader -Destination (Join-Path $stage 'nlohmann\json.hpp') }
  $previewManifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'obs-upstream-preview-inputs.json') -Raw | ConvertFrom-Json
  $previewDownloads = @{}
  foreach ($spec in $previewManifest.files) { $previewDownloads[$spec.destination] = Get-PinnedDownload $spec $cache }
  $preview = Ensure-Component 'preview-resources' {
    param($stage)
    foreach ($spec in $previewManifest.files) { Copy-Item -LiteralPath $previewDownloads[$spec.destination] -Destination (Join-Path $stage $spec.destination) }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'obs-upstream-preview-inputs.json') -Destination (Join-Path $stage 'preview-inputs.json')
  }
  foreach ($spec in $previewManifest.files) { Assert-Download (Join-Path $preview $spec.destination) $spec.sha256 $spec.bytes }
  $rtvcPackage = Join-Path $root 'node_modules\obs-studio-node'
  & (Join-Path $root 'native\obs-bridge\patches\deploy-mux-rtvc.ps1') -BaselinePackage $rtvcPackage -OutputDir (Join-Path $binary 'upstream-runtime\bin\64bit') -CheckInputsOnly
  $values = [ordered]@{
    OBS_UPSTREAM_RTVC_BASELINE_PACKAGE = $rtvcPackage
    OBS_PREVIEW_RESOURCES_DIR = $preview
    NODE_INCLUDE_DIR = (Join-Path $nodeSdk "node-v$sdkVersion\include\node"); NODE_LIBRARY = (Join-Path $nodeSdk 'node.lib'); NODE_EXECUTABLE = $node.execPath
    JSON_INCLUDE_DIR = $json; OBS_UPSTREAM_SOURCE_DIR = $source; OBS_UPSTREAM_DEPS_DIR = $depPaths.prebuilt; OBS_UPSTREAM_X86_DEPS_DIR = $depPaths.prebuiltX86; OBS_UPSTREAM_QT_DIR = $depPaths.qt6; OBS_UPSTREAM_CEF_DIR = $cef
    OBS_UPSTREAM_VS_DIR = $tools.visualStudio
  }
  $text = "# Generated by setup-obs-upstream.ps1 (no configure or build).`n" + 'set(OBS_BUILD_UPSTREAM ON CACHE BOOL "Build upstream OBS" FORCE)' + "`n"
  foreach ($key in $values.Keys) { $text += ('set({0} "{1}" CACHE STRING "Pinned upstream input" FORCE)' -f $key, (ConvertTo-CmakePath $values[$key])) + "`n" }
  $inputsFile = Join-Path $script:inputsRoot 'inputs.cmake'
  Write-Utf8 $inputsFile $text
  $environment = [ordered]@{}
  foreach ($key in @('INCLUDE', 'LIB', 'LIBPATH', 'PATH')) { $environment[$key] = $tools.environment[$key] }
  foreach ($key in @('WindowsSDKVersion', 'WindowsSdkDir', 'VCToolsVersion', 'VCToolsInstallDir')) { $environment[$key] = $tools.environment[$key] }
  $environment['CMAKE_GENERATOR'] = 'Ninja'
  $environment['CMAKE_GENERATOR_TOOLSET'] = $null
  $environment['CMAKE_GENERATOR_PLATFORM'] = $null
  $x86Lines = & $env:ComSpec /d /s /c ('call "{0}" -no_logo -arch=x86 -host_arch=x64 -vcvars_ver={1} -winsdk={2} >nul && set' -f $tools.devcmd, $manifest.toolchain.msvcVersion, $manifest.toolchain.windowsSdkVersion)
  if ($LASTEXITCODE -ne 0) { throw 'Pinned x86 MSVC environment unavailable' }
  $x86Environment = @{}
  foreach ($line in $x86Lines) { if ($line -match '^([^=]+)=(.*)$') { $x86Environment[$matches[1]] = $matches[2] } }
  if ($x86Environment.VCToolsVersion.TrimEnd('\') -ne $manifest.toolchain.msvcVersion -or $x86Environment.WindowsSDKVersion.TrimEnd('\') -ne $manifest.toolchain.windowsSdkVersion) { throw 'Pinned x86 toolchain changed' }
  $x86Toolchain = Join-Path $script:inputsRoot 'x86-toolchain.cmake'
  $x86Text = "# Generated pinned x86 environment (no source modifications).`n"
  foreach ($key in @('INCLUDE', 'LIB', 'LIBPATH', 'PATH')) { $x86Text += ('set(ENV{{{0}}} [==[{1}]==])' -f $key, $x86Environment[$key]) + "`n" }
  $x86Compiler = ConvertTo-CmakePath (Join-Path $x86Environment.VCToolsInstallDir 'bin\Hostx64\x86\cl.exe')
  foreach ($language in @('C', 'CXX')) { $x86Text += ('set(CMAKE_{0}_COMPILER "{1}" CACHE FILEPATH "Pinned x86 compiler" FORCE)' -f $language, $x86Compiler) + "`n" }
  $x86Launcher = Join-Path $script:inputsRoot 'x86-toolchain.cmd'
  $launcherText = "@echo off`r`n"
  foreach ($key in @('INCLUDE', 'LIB', 'LIBPATH', 'PATH')) { $launcherText += ('set "{0}={1}"' -f $key, $x86Environment[$key].Replace('%', '%%')) + "`r`n" }
  $launcherText += "%*`r`nexit /b %errorlevel%`r`n"
  Write-Utf8 $x86Launcher $launcherText
  foreach ($language in @('C', 'CXX')) {
    foreach ($phase in @('COMPILER', 'LINKER')) { $x86Text += ('set(CMAKE_{0}_{1}_LAUNCHER "{2}" CACHE STRING "Pinned x86 environment" FORCE)' -f $language, $phase, (ConvertTo-CmakePath $x86Launcher)) + "`n" }
  }
  Write-Utf8 $x86Toolchain $x86Text
  $preset = [ordered]@{
    name = $PresetName; displayName = 'OBS bridge - upstream 30.2.3 Windows x64'; generator = 'Ninja'; binaryDir = $binary
    vendor = @{ 'n-air-app/obs-upstream-setup/1' = @{ owner = 'setup-obs-upstream.ps1'; inputsDirectory = $script:inputsRoot } }
    cacheVariables = @{ OBS_BRIDGE_INPUTS_FILE = $inputsFile; CMAKE_BUILD_TYPE = 'RelWithDebInfo'; CMAKE_C_COMPILER = $tools.compiler; CMAKE_CXX_COMPILER = $tools.compiler; CMAKE_MAKE_PROGRAM = $tools.ninja; CMAKE_SYSTEM_VERSION = $manifest.toolchain.windowsSdkVersion; OBS_UPSTREAM_X86_TOOLCHAIN = $x86Toolchain }
    environment = $environment
  }
  Write-Json (Join-Path $script:inputsRoot 'toolchain.json') @{ schemaVersion = 1; visualStudio = $tools.visualStudio; devcmd = $tools.devcmd; cmake = $tools.cmake; ninja = $tools.ninja; compiler = $tools.compiler; nodeExecutable = $node.execPath; nodeVersion = $node.version; environment = $environment; inputsFile = $inputsFile; presetName = $PresetName }
  if (-not (Test-Path -LiteralPath $binary)) { New-Item -ItemType Directory -Path $binary | Out-Null }
  Write-Utf8 (Join-Path $binary 'obs-upstream-build-owner.txt') ($manifest.source.commit + "`n")
  Set-ObsUpstreamPreset $presetFile $PresetName $preset
  Write-Host "Upstream 30.2.3 inputs verified: $inputsFile. No build/runtime validation performed."
  return [pscustomobject]@{ presetName = $PresetName; binaryDirectory = $binary; supplier = 'upstream'; version = '30.2.3' }
}
