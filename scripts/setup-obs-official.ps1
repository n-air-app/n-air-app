[CmdletBinding()]
param([string]$InputsDirectory, [string]$PresetName = 'obs-bridge-official', [string]$BinaryDirectory)
. (Join-Path $PSScriptRoot 'obs-bridge-setup-common.ps1')
. (Join-Path $PSScriptRoot 'acquire-obs-official-assets.ps1')
function Test-ObsOfficialManifestHash([string]$Path, [string]$Hash) {
  $text = [IO.File]::ReadAllText($Path, [Text.UTF8Encoding]::new($false, $true)).Replace("`r`n", "`n")
  $candidates = @($text)
  # Accept zero/one final newline only; preserve all other whitespace/content.
  if (-not $text.EndsWith("`n")) { $candidates += $text + "`n" }
  elseif (-not $text.EndsWith("`n`n")) { $candidates += $text.Substring(0, $text.Length - 1) }
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    foreach ($candidate in $candidates) {
      foreach ($value in @($candidate, $candidate.Replace("`n", "`r`n"))) {
        $actual = [BitConverter]::ToString($sha.ComputeHash([Text.UTF8Encoding]::new($false).GetBytes($value))).Replace('-', '')
        if ($Hash -eq $actual) { return $true }
      }
    }
    return $false
  } finally { $sha.Dispose() }
}
function Invoke-ObsOfficialRuntimeStage {
  param([string]$Root, [string]$NodeExecutable, [string]$Helper, [string]$InputsDirectory, [string]$BinaryDirectory, [switch]$EnablePlugins)
  $runtimeRoot = Join-Path $BinaryDirectory 'official-runtime'
  Assert-NoReparsePoint $runtimeRoot
  $spoutReceipt = Join-Path $runtimeRoot 'bin\64bit\spout-provenance.json'
  Assert-NoReparsePoint $spoutReceipt
  $legacySpout = $false
  if (Test-Path -LiteralPath $spoutReceipt) {
    $legacySpout = (Get-Content -LiteralPath $spoutReceipt -Raw | ConvertFrom-Json).schema -eq 1
  }
  $beforePlugins = $EnablePlugins -and (Test-Path -LiteralPath $spoutReceipt) -and -not $legacySpout -and -not (Test-Path -LiteralPath (Join-Path $runtimeRoot 'bin\64bit\plugins-provenance.json'))
  if (-not (Test-Path -LiteralPath $runtimeRoot) -or -not (Test-Path -LiteralPath $spoutReceipt) -or $legacySpout -or $beforePlugins) {
    $replaceRuntime = Test-Path -LiteralPath $runtimeRoot
    $verifyPrevious = if ($beforePlugins) { 'verify-before-plugins' } elseif ($legacySpout) { 'verify-legacy-spout' } else { 'verify-before-spout' }
    if ($replaceRuntime) {
      & $NodeExecutable $Helper $verifyPrevious $InputsDirectory $runtimeRoot | Out-Host
      if ($LASTEXITCODE -ne 0) { throw 'Existing previous runtime verification failed; runtime preserved' }
    }
    $stage = "$runtimeRoot.stage"
    $previousRuntime = if ($beforePlugins) { "$runtimeRoot.before-plugins-backup" } elseif ($legacySpout) { "$runtimeRoot.schema1-spout-backup" } else { "$runtimeRoot.before-spout" }
    Assert-NoReparsePoint $stage
    Assert-NoReparsePoint $previousRuntime
    if (Test-Path -LiteralPath $stage) { throw 'Incomplete official runtime preserved; inspect staging directory' }
    if ($replaceRuntime -and (Test-Path -LiteralPath $previousRuntime)) { throw 'Previous official runtime preserved; inspect backup directory' }
    New-Item -ItemType Directory -Path $stage | Out-Null
    & $NodeExecutable $Helper prepare $InputsDirectory $stage | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Official runtime preparation failed' }
    & (Join-Path $Root 'native\obs-bridge\official\deploy-official-rtvc.ps1') -InputsDirectory $InputsDirectory -OutputDir (Join-Path $stage 'bin\64bit') | Out-Host
    & (Join-Path $Root 'native\obs-bridge\official\deploy-official-spout.ps1') -InputsDirectory $InputsDirectory -OutputDir (Join-Path $stage 'bin\64bit') | Out-Host
    if ($EnablePlugins) {
      & $NodeExecutable (Join-Path $Root 'bin\obs-bridge-plugins.js') prepare $InputsDirectory $stage | Out-Host
      if ($LASTEXITCODE -ne 0) { throw 'Official plugin preparation failed; previous runtime preserved' }
    }
    & $NodeExecutable $Helper verify-prepared $InputsDirectory $stage | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Official runtime verification failed' }
    if ($replaceRuntime) {
      # Recheck immediately before commit. Never repair altered old files.
      & $NodeExecutable $Helper $verifyPrevious $InputsDirectory $runtimeRoot | Out-Host
      if ($LASTEXITCODE -ne 0) { throw 'Previous runtime changed during staging; runtime preserved' }
      Move-SetupDirectory $runtimeRoot $previousRuntime
      try { Move-SetupDirectory $stage $runtimeRoot }
      catch { Move-SetupDirectory $previousRuntime $runtimeRoot; throw }
      if ($legacySpout) { Write-Host "Verified schema1 Spout runtime migrated to schema2 prepared runtime; original preserved at $previousRuntime" }
      elseif ($beforePlugins) { Write-Host "Verified Spout runtime migrated to NDI/motion prepared runtime; original preserved at $previousRuntime" }
      else { Remove-Item -LiteralPath $previousRuntime -Recurse -Force }
    } else { Move-SetupDirectory $stage $runtimeRoot }
  }
  & $NodeExecutable $Helper verify-prepared $InputsDirectory $runtimeRoot | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'Existing official runtime verification failed' }
  return $runtimeRoot
}
# Dot-source after the common acquisition helpers. Never configures/builds OBS.
function Invoke-ObsOfficialSetup {
  [CmdletBinding()]
  param([string]$InputsDirectory, [string]$PresetName = 'obs-bridge-official', [string]$BinaryDirectory)
  $root = Split-Path $PSScriptRoot -Parent
  $manifestPath = Join-Path $PSScriptRoot 'obs-official-inputs.json'
  $commonPath = Join-Path $PSScriptRoot 'obs-bridge-setup-inputs.json'
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $common = Get-Content -LiteralPath $commonPath -Raw | ConvertFrom-Json
  if ($env:OS -ne 'Windows_NT') { throw 'Official OBS setup requires Windows x64' }
  foreach ($tool in @('node.exe', 'git.exe', 'curl.exe', 'tar.exe')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Missing tool: $tool" }
  }
  $node = & node.exe -p 'JSON.stringify({version:process.versions.node,arch:process.arch,execPath:process.execPath})' | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $node.arch -ne 'x64' -or [version]$node.version -lt [version]$common.node.minimumVersion -or [int]$node.version.Split('.')[0] -notin $common.node.supportedMajors) { throw 'Use supported x64 Node 24/26' }
  if ($PresetName -ne 'obs-bridge-official') { throw 'Official experiment owns only obs-bridge-official' }
  if (-not $InputsDirectory) { $InputsDirectory = Join-Path $root '.local\obs-official-30.2.3-inputs' }
  if (-not $BinaryDirectory) { $BinaryDirectory = Join-Path $root 'native\obs-bridge\build-official-30.2.3-ninja' }
  $script:inputsRoot = [IO.Path]::GetFullPath($InputsDirectory)
  $binary = [IO.Path]::GetFullPath($BinaryDirectory)
  if ([IO.Path]::GetFileName($script:inputsRoot) -ne 'obs-official-30.2.3-inputs' -or [IO.Path]::GetFileName($binary) -ne 'build-official-30.2.3-ninja') { throw 'Official inputs/build require independent directory names' }
  if ($binary.StartsWith($script:inputsRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or $script:inputsRoot.StartsWith($binary + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Inputs/build must not overlap' }
  Assert-NoReparsePoint $script:inputsRoot
  Assert-NoReparsePoint $binary
  $presetFile = Join-Path $root 'native\obs-bridge\CMakeUserPresets.json'
  Assert-NoReparsePoint $presetFile
  $document = Get-PresetDocument $presetFile $PresetName
  foreach ($collection in @('configurePresets', 'buildPresets', 'testPresets')) {
    if (-not $document.PSObject.Properties[$collection]) { continue }
    foreach ($preset in @($document.$collection | Where-Object name -eq $PresetName)) {
      if (-not $preset.vendor.PSObject.Properties['n-air-app/obs-official-setup/1'] -or $preset.vendor.'n-air-app/obs-official-setup/1'.owner -ne 'setup-obs-official.ps1') { throw 'Refusing non-official preset' }
    }
  }
  $manifestHash = Get-ObsManifestHash $manifestPath
  if (Test-Path -LiteralPath $binary) {
    Assert-Tree $binary
    Require-File (Join-Path $binary 'obs-official-build-owner.txt')
    if (-not (Test-ObsOfficialManifestHash $manifestPath (Get-Content -LiteralPath (Join-Path $binary 'obs-official-build-owner.txt') -Raw).Trim())) { throw 'Refusing unowned/differently pinned official build' }
  }
  $identity = @{ owner = 'setup-obs-official.ps1'; schemaVersion = 1; manifestSha256 = $manifestHash; commonManifestSha256 = Get-ObsManifestHash $commonPath }
  $marker = Join-Path $script:inputsRoot 'setup-owner.json'
  if (Test-Path -LiteralPath $script:inputsRoot) {
    Assert-Tree $script:inputsRoot
    if (-not (Test-Path -LiteralPath $marker)) {
      # A fresh setup may reuse downloads, never extracted inputs or ownership
      # receipts. Cache names and every acquired byte are checked below.
      if (@(Get-ChildItem -LiteralPath $script:inputsRoot -Force | Where-Object { $_.Name -ne 'cache' -or -not $_.PSIsContainer }).Count) { throw 'Refusing unowned official inputs' }
    } else {
      $previous = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
      foreach ($key in $identity.Keys) {
        $matchesIdentity = $previous.PSObject.Properties[$key] -and $previous.$key -eq $identity[$key]
        if ($previous.PSObject.Properties[$key] -and $key -eq 'manifestSha256') { $matchesIdentity = Test-ObsOfficialManifestHash $manifestPath $previous.$key }
        if ($previous.PSObject.Properties[$key] -and $key -eq 'commonManifestSha256') { $matchesIdentity = Test-ObsOfficialManifestHash $commonPath $previous.$key }
        if (-not $matchesIdentity) { throw "Official identity changed: $key" }
      }
    }
  } else { New-Item -ItemType Directory -Path $script:inputsRoot | Out-Null }
  if (-not (Test-Path -LiteralPath $marker)) { Write-Json $marker $identity }
  $components = @('official-original', 'prebuilt', 'qt6', 'sdk', 'node-sdk', 'json', 'preview-resources')
  $allowed = @('setup-owner.json', 'cache', 'obs-source', 'obs-source.stage', 'obs-source.receipt.json', 'spout-source', 'spout-source.stage', 'spout-source.receipt.json', 'inputs.cmake', 'toolchain.json', 'plugins-parent', 'plugins-parent.receipt.json', 'ndi-source', 'ndi-source.receipt.json', 'motion-source', 'motion-source.receipt.json', 'plugin-pthread', 'plugin-pthread.receipt.json', 'plugin-pthread.origin.json')
  $allowed += @('rtvc-assets', 'rtvc-assets.stage')
  foreach ($name in $components) { $allowed += @($name, "$name.stage", "$name.receipt.json") }
  foreach ($item in @(Get-ChildItem -LiteralPath $script:inputsRoot -Force)) {
    if ($item.Name -notin $allowed) { throw "Unknown official input: $($item.Name)" }
    if ($item.Name.EndsWith('.stage')) { throw "Incomplete official input preserved for inspection: $($item.FullName)" }
  }
  $tools = Get-ObsPinnedTools $manifest.toolchain
  $compilerDirectory = Split-Path $tools.compiler
  $tools.dumpbin = Join-Path $compilerDirectory 'dumpbin.exe'
  $tools.librarian = Join-Path $compilerDirectory 'lib.exe'
  Require-File $tools.dumpbin
  Require-File $tools.librarian
  $cache = Join-Path $script:inputsRoot 'cache'
  New-Item -ItemType Directory -Path $cache -Force | Out-Null
  $upstreamCache = Join-Path $root '.local\obs-upstream-30.2.3-inputs\cache'
  $previewManifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'obs-upstream-preview-inputs.json') -Raw | ConvertFrom-Json
  $specs = @($manifest.runtime, $manifest.dependencies.prebuilt, $manifest.dependencies.qt6, $common.json) + @($previewManifest.files)
  $rtvcPins = Get-Content -LiteralPath (Join-Path $root 'native\obs-bridge\patches\rtvc-inputs.json') -Raw | ConvertFrom-Json
  $specs += @($rtvcPins.inputIdentity.downloads)
  $sdkVersion = $common.node.sdkVersion
  $cacheNames = @($specs | ForEach-Object file) + @("node-$sdkVersion-SHASUMS256.txt", "node-$sdkVersion-node-v$sdkVersion-headers.tar.gz", "node-$sdkVersion-win-x64-node.lib")
  $allowedCache = @($cacheNames)
  foreach ($name in $cacheNames) { $allowedCache += @("$name.download", "$name.headers.download", "$name.size.json", "$name.receipt.json") }
  foreach ($item in @(Get-ChildItem -LiteralPath $cache -Force)) {
    if ($item.PSIsContainer -or $item.Name -notin $allowedCache) { throw "Unknown official cache: $($item.Name)" }
  }
  # Cache reuse copies only immutable archives/files after full pins, never a
  # mutable investigation extraction or an arbitrary previously generated SDK.
  foreach ($spec in $specs) {
    $cached = Join-Path $cache $spec.file
    $candidate = if ($spec.file -eq $manifest.runtime.file) { Join-Path $root ".local\obs-official-investigation\$($spec.file)" } else { Join-Path $upstreamCache $spec.file }
    if (-not (Test-Path -LiteralPath $cached) -and (Test-Path -LiteralPath $candidate)) {
      Assert-NoReparsePoint $candidate
      Assert-Download $candidate $spec.sha256 $spec.bytes
      Copy-Item -LiteralPath $candidate -Destination $cached
    }
  }
  $runtimeArchive = Get-PinnedDownload $manifest.runtime $cache
  Invoke-ObsOfficialAssetAcquisition -Root $root -InputsDirectory $script:inputsRoot -NodeExecutable $node.execPath | Out-Null
  $original = Ensure-Component 'official-original' { param($stage) Expand-VerifiedArchive $runtimeArchive $stage }
  $depsArchive = Get-PinnedDownload $manifest.dependencies.prebuilt $cache
  $deps = Ensure-Component 'prebuilt' { param($stage) Expand-VerifiedArchive $depsArchive $stage }
  $qtArchive = Get-PinnedDownload $manifest.dependencies.qt6 $cache
  $qt = Ensure-Component 'qt6' { param($stage) Expand-VerifiedArchive $qtArchive $stage }
  $source = Join-Path $script:inputsRoot 'obs-source'
  $sourceReceipt = "$source.receipt.json"
  if (-not (Test-Path -LiteralPath $source)) {
    if ((Test-Path -LiteralPath $sourceReceipt) -or (Test-Path -LiteralPath "$source.stage")) { throw 'Partial official source preserved; use fresh inputs' }
    $cachedSource = Join-Path $root '.local\obs-upstream-30.2.3-inputs\obs-source'
    $repository = $manifest.source.repository
    if (Test-Path -LiteralPath $cachedSource) { Assert-ObsSdkSource $cachedSource $manifest.source; $repository = $cachedSource }
    Invoke-Git $root @('-c', 'core.autocrlf=false', 'clone', '--no-hardlinks', '--quiet', '--depth', '1', '--branch', $manifest.source.tag, $repository, "$source.stage") | Out-Null
    # Restore the canonical remote after an independently verified local clone.
    Invoke-Git "$source.stage" @('remote', 'set-url', 'origin', $manifest.source.repository) | Out-Null
    Invoke-Git "$source.stage" @('-c', 'core.autocrlf=false', 'submodule', 'update', '--init', '--recursive', '--depth', '1') | Out-Null
    Assert-ObsSdkSource "$source.stage" $manifest.source
    Move-SetupDirectory "$source.stage" $source
    Write-Json $sourceReceipt $manifest.source
  }
  Require-File $sourceReceipt
  $receipt = Get-Content -LiteralPath $sourceReceipt -Raw | ConvertFrom-Json
  if ($receipt.commit -ne $manifest.source.commit -or $receipt.repository -ne $manifest.source.repository) { throw 'Official SDK source receipt mismatch' }
  Assert-ObsSdkSource $source $manifest.source
  $spoutPins = Get-Content -LiteralPath (Join-Path $root 'native\obs-bridge\official\spout-inputs.json') -Raw | ConvertFrom-Json
  $spoutSource = Join-Path $script:inputsRoot 'spout-source'
  $spoutReceipt = "$spoutSource.receipt.json"
  $helper = Join-Path $root 'bin\obs-bridge-official.js'
  if (-not (Test-Path -LiteralPath $spoutSource)) {
    if ((Test-Path -LiteralPath $spoutReceipt) -or (Test-Path -LiteralPath "$spoutSource.stage")) { throw 'Partial Spout source preserved; use fresh inputs' }
    Invoke-Git $root @('-c', 'core.autocrlf=false', 'clone', '--no-checkout', $spoutPins.pluginSource.repository, "$spoutSource.stage") | Out-Null
    Invoke-Git "$spoutSource.stage" @('-c', 'core.autocrlf=false', 'checkout', '--detach', $spoutPins.pluginSource.revision) | Out-Null
    Invoke-Git "$spoutSource.stage" @('-c', 'core.autocrlf=false', 'submodule', 'update', '--init', '--recursive') | Out-Null
    # No in-place reset/repair of an existing checkout. Commit, recursive
    # identity, ignored files and helper ABI are verified by the shared verifier.
    Move-SetupDirectory "$spoutSource.stage" $spoutSource
    # Keep the complete receipt in Node JSON. Windows PowerShell 5 can serialize
    # a ConvertFrom-Json array as { value: [...], Count: ... } when nested.
    $receiptJson = & $node.execPath $helper spout-source-receipt $spoutSource
    if ($LASTEXITCODE -ne 0) { throw 'Spout source inventory failed' }
    Write-Utf8 $spoutReceipt (($receiptJson -join "`n") + "`n")
  }
  & $node.execPath $helper verify-spout-source $script:inputsRoot | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'Pinned Spout source verification failed' }
  $pluginsHelper = Join-Path $root 'bin\obs-bridge-plugins.js'
  & $node.execPath $pluginsHelper acquire $script:inputsRoot | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'Pinned NDI/motion source acquisition failed' }
    $pthread = Ensure-Component 'plugin-pthread' {
      param($stage)
      New-ImportLibrary (Join-Path $original 'bin\64bit\w32-pthreads.dll') (Join-Path $stage 'w32-pthreads.lib') $tools
    }
    # Node writes the entire receipt: no PS5 ConvertFrom-Json array round trip.
    & $node.execPath $pluginsHelper pthread-receipt $script:inputsRoot | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Official pthread provenance verification failed' }
  $buildspec = (Get-Content -LiteralPath (Join-Path $source 'buildspec.json') -Raw | ConvertFrom-Json).dependencies.prebuilt
  if ($buildspec.version -ne $manifest.dependencies.prebuilt.version -or $buildspec.hashes.'windows-x64' -ne $manifest.dependencies.prebuilt.sha256) { throw 'Official SDK dependencies do not match source buildspec' }
  $qtBuildspec = (Get-Content -LiteralPath (Join-Path $source 'buildspec.json') -Raw | ConvertFrom-Json).dependencies.qt6
  if ($qtBuildspec.version -ne $manifest.dependencies.qt6.version -or $qtBuildspec.hashes.'windows-x64' -ne $manifest.dependencies.qt6.sha256) { throw 'Official Qt dependencies do not match source buildspec' }
  foreach ($name in @('avcodec', 'avformat', 'avutil')) { Require-File (Join-Path $deps "lib\$name.lib") }
  $headers = Get-NodeDownload $sdkVersion "node-v$sdkVersion-headers.tar.gz" $cache $common.node.distribution
  $library = Get-NodeDownload $sdkVersion 'win-x64/node.lib' $cache $common.node.distribution
  $nodeSdk = Ensure-Component 'node-sdk' { param($stage) Expand-VerifiedArchive $headers $stage; Copy-Item -LiteralPath $library -Destination (Join-Path $stage 'node.lib') }
  $jsonHeader = Get-PinnedDownload $common.json $cache
  $json = Ensure-Component 'json' { param($stage) New-Item -ItemType Directory -Path (Join-Path $stage 'nlohmann') | Out-Null; Copy-Item -LiteralPath $jsonHeader -Destination (Join-Path $stage 'nlohmann\json.hpp') }
  $previewDownloads = @{}
  foreach ($spec in $previewManifest.files) { $previewDownloads[$spec.destination] = Get-PinnedDownload $spec $cache }
  Ensure-Component 'preview-resources' {
    param($stage)
    foreach ($spec in $previewManifest.files) { Copy-Item -LiteralPath $previewDownloads[$spec.destination] -Destination (Join-Path $stage $spec.destination) }
  } | Out-Null
  $sdk = Ensure-Component 'sdk' {
    param($stage)
    $include = Join-Path $stage 'include'
    $lib = Join-Path $stage 'lib'
    New-Item -ItemType Directory -Path $include, $lib | Out-Null
    $libobs = Join-Path $source 'libobs'
    Get-ChildItem -LiteralPath $libobs -File -Filter '*.h' | Copy-Item -Destination $include
    foreach ($directory in @('callback', 'graphics', 'media-io', 'util')) {
      foreach ($header in @(Get-ChildItem -LiteralPath (Join-Path $libobs $directory) -Recurse -File -Filter '*.h')) {
        $target = Join-Path $include $header.FullName.Substring($libobs.Length + 1)
        New-Item -ItemType Directory -Path (Split-Path $target) -Force | Out-Null
        Copy-Item -LiteralPath $header.FullName -Destination $target
      }
    }
    foreach ($name in @('pthread.h', 'sched.h', 'semaphore.h')) { Copy-Item -LiteralPath (Join-Path $source "deps\w32-pthreads\$name") -Destination $include }
    $helperPath = (Join-Path $root 'bin\obs-bridge-official.js').Replace('\', '/')
    $headerText = & $node.execPath -e 'process.stdout.write(require(process.argv[1]).configHeader)' $helperPath
    if ($LASTEXITCODE -ne 0) { throw 'Official config header generation failed' }
    Write-Utf8 (Join-Path $include 'obsconfig.h') (($headerText -join "`n") + "`n")
    New-ImportLibrary (Join-Path $original 'bin\64bit\obs.dll') (Join-Path $lib 'obs.lib') $tools
  }
  $helper = Join-Path $root 'bin\obs-bridge-official.js'
  if (-not (Test-Path -LiteralPath $binary)) {
    New-Item -ItemType Directory -Path $binary | Out-Null
    Write-Utf8 (Join-Path $binary 'obs-official-build-owner.txt') ($manifestHash + "`n")
  }
  & $node.execPath $pluginsHelper derive $script:inputsRoot $binary | Out-Host
  if ($LASTEXITCODE -ne 0) { throw 'Official derived plugin source verification failed' }
  $runtimeRoot = Invoke-ObsOfficialRuntimeStage -Root $root -NodeExecutable $node.execPath -Helper $helper -InputsDirectory $script:inputsRoot -BinaryDirectory $binary -EnablePlugins
  $values = [ordered]@{
    NODE_INCLUDE_DIR = Join-Path $nodeSdk "node-v$sdkVersion\include\node"; NODE_LIBRARY = Join-Path $nodeSdk 'node.lib'; NODE_EXECUTABLE = $node.execPath
    JSON_INCLUDE_DIR = $json; OBS_SDK_ROOT = $sdk; OBS_UPSTREAM_DEPS_DIR = $deps
    OBS_OFFICIAL_QT_DIR = $qt
    OBS_OFFICIAL_INPUTS_DIR = $script:inputsRoot; OBS_RUNTIME_DIR = Join-Path $runtimeRoot 'bin\64bit'
  }
  $text = "# Generated official imported runtime; no OBS source build.`nset(OBS_USE_OFFICIAL_RUNTIME ON CACHE BOOL `"Official runtime`" FORCE)`nset(OBS_BUILD_UPSTREAM OFF CACHE BOOL `"No source build`" FORCE)`nset(OBS_ENABLE_MUX_SDK OFF CACHE BOOL `"No fork patches`" FORCE)`n"
  foreach ($key in $values.Keys) { $text += ('set({0} "{1}" CACHE STRING "Pinned official input" FORCE)' -f $key, (ConvertTo-CmakePath $values[$key])) + "`n" }
  $inputsFile = Join-Path $script:inputsRoot 'inputs.cmake'
  Write-Utf8 $inputsFile $text
  $environment = [ordered]@{}
  foreach ($key in @('INCLUDE', 'LIB', 'LIBPATH', 'PATH', 'WindowsSDKVersion', 'WindowsSdkDir', 'VCToolsVersion', 'VCToolsInstallDir')) { $environment[$key] = $tools.environment[$key] }
  $environment.PATH = "$(Split-Path $node.execPath);$($environment.PATH)"
  $environment.CMAKE_GENERATOR = 'Ninja'
  $environment.CMAKE_GENERATOR_TOOLSET = $null
  $environment.CMAKE_GENERATOR_PLATFORM = $null
  $vendor = @{ 'n-air-app/obs-bridge-setup/1' = @{ owner = 'setup-obs-bridge.ps1'; inputsDirectory = $script:inputsRoot }; 'n-air-app/obs-official-setup/1' = @{ owner = 'setup-obs-official.ps1' } }
  $preset = @{ name = $PresetName; inherits = 'obs-bridge-official-base'; displayName = 'OBS bridge - official prebuilt 30.2.3 (experimental)'; generator = 'Ninja'; binaryDir = $binary; vendor = $vendor; environment = $environment
    cacheVariables = @{ OBS_BRIDGE_INPUTS_FILE = $inputsFile; CMAKE_BUILD_TYPE = 'RelWithDebInfo'; CMAKE_C_COMPILER = $tools.compiler; CMAKE_CXX_COMPILER = $tools.compiler; CMAKE_MAKE_PROGRAM = $tools.ninja; CMAKE_SYSTEM_VERSION = $manifest.toolchain.windowsSdkVersion } }
  foreach ($collection in @('configurePresets', 'buildPresets', 'testPresets')) {
    $others = if ($document.PSObject.Properties[$collection]) { @($document.$collection | Where-Object name -ne $PresetName) } else { @() }
    $entry = if ($collection -eq 'configurePresets') { $preset } else { @{ name = $PresetName; configurePreset = $PresetName; vendor = $vendor; configuration = 'RelWithDebInfo' } }
    if ($collection -eq 'testPresets') { $entry.execution = @{ jobs = 1; noTestsAction = 'error' }; $entry.output = @{ outputOnFailure = $true } }
    $document | Add-Member -NotePropertyName $collection -NotePropertyValue @($others + $entry) -Force
  }
  Write-Json (Join-Path $script:inputsRoot 'toolchain.json') @{ schemaVersion = 1; visualStudio = $tools.visualStudio; devcmd = $tools.devcmd; cmake = $tools.cmake; ninja = $tools.ninja; compiler = $tools.compiler; nodeExecutable = $node.execPath; nodeVersion = $node.version; environment = $environment; inputsFile = $inputsFile; presetName = $PresetName }
  $presetStage = "$presetFile.obs-official-stage"
  if (Test-Path -LiteralPath $presetStage) { throw 'Unowned official preset stage' }
  try { Write-Json $presetStage $document; Move-Item -LiteralPath $presetStage -Destination $presetFile -Force } finally { if (Test-Path -LiteralPath $presetStage) { Remove-Item -LiteralPath $presetStage -Force } }
  Write-Host 'Official runtime prepared/verified, no OBS compilation or runtime acceptance performed.'
  return [pscustomobject]@{ presetName = $PresetName; binaryDirectory = $binary; supplier = 'official'; version = '30.2.3' }
}
if ($MyInvocation.InvocationName -ne '.') {
  & (Join-Path $PSScriptRoot 'setup-obs-bridge.ps1') -Supplier official -InputsDirectory $InputsDirectory -PresetName $PresetName -BinaryDirectory $BinaryDirectory
}