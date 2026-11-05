[CmdletBinding()]
param(
  [string]$InputsDirectory,
  [string]$RtvcBaselinePackage,
  [string]$PresetName,
  [string]$BinaryDirectory,
  [ValidateSet('current', 'streamlabs', 'upstream', 'official')]
  [string]$Supplier = 'current'
)
$ErrorActionPreference = 'Stop'
# pnpm/PowerShell 7 can pass its module path into Windows PowerShell 5.1, including child processes.
$nativeModules = Join-Path $PSHOME 'Modules'
$env:PSModulePath = "$nativeModules;$env:PSModulePath"
Import-Module (Join-Path $nativeModules 'Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1')
Set-StrictMode -Version Latest
# Functions are intentionally independent of acquisition so guards can be tested offline.
function Require-File([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "Required file missing: $Path" }
}
function Assert-NoReparsePoint([string]$Path) {
  $current = [IO.Path]::GetFullPath($Path)
  while ($current) {
    if (Test-Path -LiteralPath $current) {
      if ((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Refusing reparse point: $current"
      }
    }
    $current = [IO.Path]::GetDirectoryName($current)
  }
}
function Assert-Tree([string]$Path) {
  Assert-NoReparsePoint $Path
  foreach ($item in @(Get-ChildItem -LiteralPath $Path -Recurse -Force)) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Refusing reparse point: $($item.FullName)" }
  }
}
function Write-Utf8([string]$Path, [string]$Text) {
  [IO.File]::WriteAllText($Path, $Text, (New-Object Text.UTF8Encoding($false)))
}
function Write-Json([string]$Path, $Value) { Write-Utf8 $Path ($Value | ConvertTo-Json -Depth 50) }
function Assert-Download([string]$Path, [string]$Sha256, [long]$Bytes) {
  Require-File $Path
  if ($Bytes -le 0 -or (Get-Item -LiteralPath $Path).Length -ne $Bytes) { throw "Download size mismatch: $Path" }
  if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Sha256) { throw "Download SHA256 mismatch: $Path" }
}
function Get-PinnedDownload($InputSpec, [string]$Cache) {
  $path = Join-Path $Cache $InputSpec.file
  if (Test-Path -LiteralPath $path) {
    Assert-Download $path $InputSpec.sha256 $InputSpec.bytes
    return $path
  }
  $partial = "$path.download"
  # Only the marked setup root owns these partial downloads. Never promote before verification.
  if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force }
  try {
    & curl.exe --fail --location --silent --show-error --retry 2 --proto '=https' --proto-redir '=https' $InputSpec.url --output $partial
    if ($LASTEXITCODE -ne 0) { throw "Download failed: $($InputSpec.url)" }
    Assert-Download $partial $InputSpec.sha256 $InputSpec.bytes
    Move-Item -LiteralPath $partial -Destination $path
  } finally {
    if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force }
  }
  return $path
}
function Get-NodeDownload([string]$Version, [string]$File, [string]$Cache, [string]$Distribution) {
  $sumsFile = Join-Path $Cache "node-$Version-SHASUMS256.txt"
  $sumsReceipt = "$sumsFile.receipt.json"
  if (Test-Path -LiteralPath $sumsFile) {
    Require-File $sumsReceipt
    $record = Get-Content -LiteralPath $sumsReceipt -Raw | ConvertFrom-Json
    Assert-Download $sumsFile $record.sha256 $record.bytes
  } else {
    $partial = "$sumsFile.download"
    try {
      & curl.exe --fail --location --silent --show-error --retry 2 --proto '=https' --proto-redir '=https' "$Distribution/v$Version/SHASUMS256.txt" --output $partial
      if ($LASTEXITCODE -ne 0) { throw 'Official Node SHASUMS256 download failed' }
      $length = (Get-Item -LiteralPath $partial).Length
      if ($length -lt 64 -or $length -gt 1048576) { throw 'Invalid official Node SHASUMS256 size' }
      $record = @{ bytes = $length; sha256 = (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash; url = "$Distribution/v$Version/SHASUMS256.txt" }
      Move-Item -LiteralPath $partial -Destination $sumsFile
      Write-Json $sumsReceipt $record
    } finally { if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force } }
  }
  $lines = @(Get-Content -LiteralPath $sumsFile | Where-Object { $_ -match ('^[0-9a-f]{64}\s+' + [regex]::Escape($File) + '$') })
  if ($lines.Count -ne 1) { throw "Missing or ambiguous official Node checksum: $File" }
  $hash = ($lines[0] -split '\s+')[0]
  $localName = "node-$Version-" + $File.Replace('/', '-')
  $path = Join-Path $Cache $localName
  $sizeFile = "$path.size.json"
  if (Test-Path -LiteralPath $path) {
    Require-File $sizeFile
    $size = Get-Content -LiteralPath $sizeFile -Raw | ConvertFrom-Json
    Assert-Download $path $hash $size.bytes
    return $path
  }
  $partial = "$path.download"
  $headers = "$path.headers.download"
  try {
    & curl.exe --fail --location --silent --show-error --retry 2 --proto '=https' --proto-redir '=https' "$Distribution/v$Version/$File" --dump-header $headers --output $partial
    if ($LASTEXITCODE -ne 0) { throw "Matching Node SDK download failed: $File" }
    # Official SHASUMS pins identity; Content-Length additionally rejects truncated transfers.
    $lengths = @(Get-Content -LiteralPath $headers | Where-Object { $_ -match '^Content-Length:\s*(\d+)\s*$' })
    if ($lengths.Count -eq 0) { throw "Missing Node SDK Content-Length: $File" }
    $bytes = [long](($lengths[-1] -split ':', 2)[1].Trim())
    if ($bytes -gt 104857600) { throw 'Node SDK download exceeds size limit' }
    Assert-Download $partial $hash $bytes
    Write-Json $sizeFile @{ bytes = $bytes; sha256 = $hash; url = "$Distribution/v$Version/$File" }
    Move-Item -LiteralPath $partial -Destination $path
  } finally {
    foreach ($fileToRemove in @($partial, $headers)) {
      if (Test-Path -LiteralPath $fileToRemove) { Remove-Item -LiteralPath $fileToRemove -Force }
    }
  }
  return $path
}
function Expand-VerifiedArchive([string]$Archive, [string]$Destination) {
  $entries = @(& tar.exe -tf $Archive)
  if ($LASTEXITCODE -ne 0 -or $entries.Count -eq 0) { throw 'Cannot list archive' }
  foreach ($entry in $entries) {
    if ($entry -match '(^[/\\]|^[A-Za-z]:|(^|[/\\])\.\.([/\\]|$))') { throw "Unsafe archive entry: $entry" }
  }
  & tar.exe -xf $Archive -C $Destination
  if ($LASTEXITCODE -ne 0) { throw "Archive extraction failed: $Archive" }
  Assert-Tree $Destination
}
function Select-BaseRuntimeFiles([string]$Stage) {
  Assert-Tree $Stage
  $runtime = Join-Path $Stage 'obs-studio-node'
  Require-File (Join-Path $runtime 'obs.dll')
  foreach ($entry in @(Get-ChildItem -LiteralPath $Stage -Force)) {
    if ($entry.Name -ne 'obs-studio-node') { Remove-Item -LiteralPath $entry.FullName -Recurse -Force }
  }
  foreach ($entry in @(Get-ChildItem -LiteralPath $runtime -Force)) {
    $keep = if ($entry.PSIsContainer) { $entry.Name -in @('obs-plugins', 'data', 'resources', 'licenses') } else {
      $entry.Extension -in @('.dll', '.exe') -or $entry.Name -match '^(LICENSE|COPYING|NOTICE)([.-].*)?$'
    }
    if (-not $keep) { Remove-Item -LiteralPath $entry.FullName -Recurse -Force }
  }
}
function Resolve-RtvcBaseline([string]$Root, [string]$ExplicitPackage, [string]$OutputDirectory) {
  $candidate = if ($ExplicitPackage) { $ExplicitPackage } else { Join-Path $Root 'node_modules\obs-studio-node' }
  try {
    $package = (Resolve-Path -LiteralPath $candidate).Path
    & (Join-Path $Root 'native\obs-bridge\patches\deploy-mux-rtvc.ps1') -BaselinePackage $package -OutputDir $OutputDirectory -CheckInputsOnly | Out-Null
    return $package
  } catch {
    if ($ExplicitPackage) { throw }
    Write-Warning "RTVC baseline unavailable or not verified; voice functionality is disabled. Install the matching obs-studio-node package or specify -RtvcBaselinePackage. $($_.Exception.Message)"
    return ''
  }
}
function Get-Inventory([string]$Directory) {
  return @(Get-ChildItem -LiteralPath $Directory -Recurse -File -Force | Sort-Object FullName | ForEach-Object {
    @{ path = $_.FullName.Substring($Directory.Length + 1).Replace('\', '/'); bytes = $_.Length; sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
  })
}
function Assert-Inventory([string]$Directory, $Inventory) {
  Assert-Tree $Directory
  $actual = @(Get-Inventory $Directory)
  if ($actual.Count -ne @($Inventory).Count) { throw "Unknown or partial setup inputs: $Directory" }
  $expected = @{}
  foreach ($entry in $Inventory) { $expected[$entry.path] = $entry }
  foreach ($entry in $actual) {
    if (-not $expected.ContainsKey($entry.path) -or $expected[$entry.path].bytes -ne $entry.bytes -or $expected[$entry.path].sha256 -ne $entry.sha256) {
      throw "Modified setup input: $Directory/$($entry.path)"
    }
  }
}
function Move-SetupDirectory([string]$Stage, [string]$Destination) {
  Assert-Tree $Stage
  Assert-NoReparsePoint $Destination
  if (Test-Path -LiteralPath $Destination) { throw "Refusing existing setup destination: $Destination" }
  # Move-Item can partially move hidden .git files on Windows. Rename the directory
  # atomically instead; never merge or delete either side after a failed promotion.
  for ($attempt = 0; $attempt -lt 10; $attempt++) {
    try { [IO.Directory]::Move($Stage, $Destination); return } catch [IO.IOException] {
      if ($attempt -eq 9 -or (Test-Path -LiteralPath $Destination)) { throw }
      # Git checkout can leave short-lived scanner handles that deny directory rename.
      Start-Sleep -Milliseconds 500
    }
  }
}
function Ensure-Component([string]$Name, [scriptblock]$Create) {
  $destination = Join-Path $script:inputsRoot $Name
  $receipt = Join-Path $script:inputsRoot "$Name.receipt.json"
  if (Test-Path -LiteralPath $destination) {
    Require-File $receipt
    Assert-Inventory $destination (Get-Content -LiteralPath $receipt -Raw | ConvertFrom-Json)
    return $destination
  }
  if (Test-Path -LiteralPath $receipt) { throw "Partial component receipt without files: $receipt" }
  $stage = Join-Path $script:inputsRoot "$Name.stage"
  if (Test-Path -LiteralPath $stage) { Assert-Tree $stage; Remove-Item -LiteralPath $stage -Recurse -Force }
  New-Item -ItemType Directory -Path $stage | Out-Null
  & $Create $stage
  Assert-Tree $stage
  $inventory = Get-Inventory $stage
  # Promote files before receipt: interruption refuses to trust a partial component on retry.
  Move-SetupDirectory $stage $destination
  Write-Json $receipt $inventory
  return $destination
}
function Invoke-Git([string]$Directory, [string[]]$Arguments) {
  $previousPreference = $ErrorActionPreference
  try {
    # Windows PowerShell wraps native stderr as errors even for successful Git progress.
    $ErrorActionPreference = 'Continue'
    $output = & git.exe -C $Directory @Arguments 2>&1
    $exitCode = $LASTEXITCODE
  } finally { $ErrorActionPreference = $previousPreference }
  if ($exitCode -ne 0) { throw "git failed ($($Arguments -join ' ')): $output" }
  return ($output -join "`n")
}
function Get-VsTools {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  Require-File $vswhere
  $installations = @(& $vswhere -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 Microsoft.VisualStudio.Component.VC.CMake.Project -property installationPath)
  if ($LASTEXITCODE -ne 0) { throw 'vswhere failed' }
  foreach ($vs in $installations) {
    $devcmd = Join-Path $vs 'Common7\Tools\VsDevCmd.bat'
    $cmake = Join-Path $vs 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
    $ninja = Join-Path $vs 'Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja\ninja.exe'
    if (-not (Test-Path -LiteralPath $devcmd) -or -not (Test-Path -LiteralPath $cmake) -or -not (Test-Path -LiteralPath $ninja)) { continue }
    $lines = & $env:ComSpec /d /s /c ('call "{0}" -no_logo -arch=x64 -host_arch=x64 -vcvars_ver=14.44 >nul && set' -f $devcmd)
    if ($LASTEXITCODE -ne 0) { continue }
    $environment = @{}
    foreach ($line in $lines) { if ($line -match '^([^=]+)=(.*)$') { $environment[$matches[1]] = $matches[2] } }
    if (-not $environment.ContainsKey('VCToolsInstallDir') -or -not $environment.ContainsKey('WindowsSdkDir') -or -not $environment.ContainsKey('WindowsSDKVersion')) { continue }
    if (-not $environment.ContainsKey('VCToolsVersion') -or $environment.VCToolsVersion -notmatch '^14\.44\.') { continue }
    $tools = Join-Path $environment.VCToolsInstallDir 'bin\Hostx64\x64'
    $sdk = Join-Path $environment.WindowsSdkDir ('Include\' + $environment.WindowsSDKVersion.TrimEnd('\'))
    if (-not (Test-Path -LiteralPath (Join-Path $sdk 'um\Windows.h')) -or -not (Test-Path -LiteralPath (Join-Path $sdk 'ucrt\stdio.h'))) { continue }
    foreach ($file in @('cl.exe', 'dumpbin.exe', 'lib.exe')) { Require-File (Join-Path $tools $file) }
    return @{ visualStudio = $vs; devcmd = $devcmd; cmake = $cmake; ninja = $ninja; compiler = (Join-Path $tools 'cl.exe'); dumpbin = (Join-Path $tools 'dumpbin.exe'); librarian = (Join-Path $tools 'lib.exe'); environment = $environment }
  }
  throw 'Install Visual Studio Desktop development with C++, MSVC v143 14.44 (VS 2022 17.14) x64/x86 build tools, Windows SDK, and CMake/Ninja tools'
}
function New-ImportLibrary([string]$Dll, [string]$Output, $Tools) {
  $exports = @(& $Tools.dumpbin /nologo /exports $Dll)
  if ($LASTEXITCODE -ne 0) { throw "dumpbin failed: $Dll" }
  $names = @($exports | ForEach-Object {
    if ($_ -match '^\s*\d+\s+[0-9A-Fa-f]+\s+[0-9A-Fa-f]{8,16}\s+(\S+)') { $matches[1] }
  } | Sort-Object -Unique)
  if ($names.Count -eq 0) { throw "DLL has no named exports: $Dll" }
  $definition = "$Output.def"
  Write-Utf8 $definition ("LIBRARY `"$([IO.Path]::GetFileName($Dll))`"`nEXPORTS`n" + ($names -join "`n") + "`n")
  & $Tools.librarian /nologo /machine:x64 "/def:$definition" "/out:$Output" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Import library generation failed: $Output" }
  Require-File $Output
}
function Get-PresetDocument([string]$Path, [string]$Name) {
  if (Test-Path -LiteralPath $Path) {
    $document = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
    if (-not $document.PSObject.Properties['version'] -or $document.version -lt 3 -or $document.version -gt 10) { throw 'Incompatible CMakeUserPresets schema (supported: 3 through 10)' }
    foreach ($collection in @('configurePresets', 'buildPresets', 'testPresets')) {
      if (-not $document.PSObject.Properties[$collection]) { continue }
      if ($document.$collection -isnot [Array]) { throw "Incompatible $collection; expected array" }
      $existing = @($document.$collection | Where-Object { $_.name -eq $Name })
      if ($existing.Count -gt 1) { throw "Duplicate preset: $Name" }
      if ($existing.Count -eq 1) {
        $preset = $existing[0]
        if (-not $preset.PSObject.Properties['vendor'] -or -not $preset.vendor.PSObject.Properties['n-air-app/obs-bridge-setup/1'] -or $preset.vendor.'n-air-app/obs-bridge-setup/1'.owner -ne 'setup-obs-bridge.ps1') {
          throw "Refusing to overwrite user-owned preset: $Name ($collection)"
        }
      }
    }
    return $document
  }
  return [pscustomobject]@{ version = 3; configurePresets = @() }
}
function Set-OwnedPreset([string]$Path, [string]$Name, $Preset) {
  $document = Get-PresetDocument $Path $Name
  foreach ($collection in @('configurePresets', 'buildPresets', 'testPresets')) {
    $others = @()
    if ($document.PSObject.Properties[$collection]) { $others = @($document.$collection | Where-Object { $_.name -ne $Name }) }
    $entry = if ($collection -eq 'configurePresets') { $Preset } else {
      @{ name = $Name; configurePreset = $Name; vendor = @{ 'n-air-app/obs-bridge-setup/1' = @{ owner = 'setup-obs-bridge.ps1' } } }
    }
    $document | Add-Member -NotePropertyName $collection -NotePropertyValue @($others + $entry) -Force
  }
  $stage = "$Path.obs-bridge-setup-stage"
  if (Test-Path -LiteralPath $stage) { throw "Unowned preset staging file exists: $stage" }
  try {
    Write-Json $stage $document
    Move-Item -LiteralPath $stage -Destination $Path -Force
  } finally { if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Force } }
}
function ConvertTo-CmakePath([string]$Value) {
  $value = $Value.Replace('\', '/')
  if ($value -match '[\r\n;"$]') { throw "Path cannot be represented safely in CMake: $Value" }
  return $value
}
function Invoke-ObsBridgeSetup {
  if ($env:OS -ne 'Windows_NT') { throw 'obs-bridge setup requires Windows x64' }
  foreach ($tool in @('node.exe', 'git.exe', 'curl.exe', 'tar.exe')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Required tool missing: $tool" }
  }
  $root = Split-Path $PSScriptRoot -Parent
  $manifestPath = Join-Path $PSScriptRoot 'obs-bridge-setup-inputs.json'
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $node = & node.exe -p 'JSON.stringify({version:process.versions.node,arch:process.arch,platform:process.platform,execPath:process.execPath})' | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $node.platform -ne 'win32' -or $node.arch -ne 'x64' -or [version]$node.version -lt [version]$manifest.node.minimumVersion -or ([version]$node.version).Major -notin $manifest.node.supportedMajors) {
    throw 'Use Windows x64 Node.js 24 (>=24.14.0) or 26 for setup and builds'
  }
  $sdkVersion = $manifest.node.sdkVersion
  if ($PresetName -notmatch '^[A-Za-z0-9][A-Za-z0-9_.-]*$' -or $PresetName -eq 'obs-bridge-portable-base') { throw 'Invalid or reserved preset name' }
  $presetFile = Join-Path $root 'native\obs-bridge\CMakeUserPresets.json'
  Assert-NoReparsePoint $presetFile
  Get-PresetDocument $presetFile $PresetName | Out-Null
  $committedPresets = Get-Content -LiteralPath (Join-Path $root 'native\obs-bridge\CMakePresets.json') -Raw | ConvertFrom-Json
  $base = @($committedPresets.configurePresets | Where-Object name -eq 'obs-bridge-portable-base')
  if ($base.Count -ne 1 -or -not $base[0].hidden -or $base[0].generator -ne 'Ninja') { throw 'Missing or incompatible committed obs-bridge-portable-base preset' }
  $tools = Get-VsTools
  foreach ($name in @('INCLUDE', 'LIB', 'LIBPATH', 'PATH')) {
    if (-not $tools.environment.ContainsKey($name) -or -not $tools.environment[$name]) { throw "Missing VS environment: $name" }
    [Environment]::SetEnvironmentVariable($name, $tools.environment[$name], 'Process')
  }
  $nodeDirectory = Split-Path $node.execPath -Parent
  $tools.environment.PATH = "$nodeDirectory;$($tools.environment.PATH)"
  $env:PATH = $tools.environment.PATH
  $prebuiltManifestPath = Join-Path $root $manifest.prebuiltManifest.Replace('/', '\')
  $product = Get-Content -LiteralPath $prebuiltManifestPath -Raw | ConvertFrom-Json
  if ($product.sourceCommit -ne $manifest.source.commit) { throw 'Source and prebuilt manifest commit mismatch' }
  $prebuilt = @($product.archives | Where-Object name -eq 'prebuilt')
  if ($prebuilt.Count -ne 1) { throw 'Expected exactly one pinned prebuilt archive' }
  if (-not $InputsDirectory) { $InputsDirectory = Join-Path $root '.local\obs-bridge-inputs' }
  $script:inputsRoot = [IO.Path]::GetFullPath($InputsDirectory)
  Assert-NoReparsePoint $script:inputsRoot
  $identity = @{ owner = 'setup-obs-bridge.ps1'; schemaVersion = 1; nodeVersion = $sdkVersion; manifestSha256 = (Get-FileHash -LiteralPath $manifestPath).Hash; prebuiltManifestSha256 = (Get-FileHash -LiteralPath $prebuiltManifestPath).Hash }
  $marker = Join-Path $script:inputsRoot 'setup-owner.json'
  if (Test-Path -LiteralPath $script:inputsRoot) {
    if (-not (Test-Path -LiteralPath $marker)) {
      if (@(Get-ChildItem -LiteralPath $script:inputsRoot -Force).Count -gt 0) { throw "Refusing unowned inputs directory: $script:inputsRoot" }
    } else {
      Assert-Tree $script:inputsRoot
      $previous = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
      foreach ($key in $identity.Keys) {
        if (-not $previous.PSObject.Properties[$key] -or $previous.$key -ne $identity[$key]) { throw "Setup identity changed ($key); use a fresh -InputsDirectory" }
      }
    }
  } else { New-Item -ItemType Directory -Path $script:inputsRoot | Out-Null }
  if (-not (Test-Path -LiteralPath $marker)) { Write-Json $marker $identity }
  $allowed = @('setup-owner.json', 'cache', 'obs-source', 'obs-source.stage', 'obs-source.receipt.json', 'deps', 'deps.stage', 'deps.receipt.json', 'runtime', 'runtime.stage', 'runtime.receipt.json', 'node-sdk', 'node-sdk.stage', 'node-sdk.receipt.json', 'json', 'json.stage', 'json.receipt.json', 'sdk', 'sdk.stage', 'sdk.receipt.json', 'inputs.cmake', 'toolchain.json')
  foreach ($item in @(Get-ChildItem -LiteralPath $script:inputsRoot -Force)) {
    if ($item.Name -notin $allowed) { throw "Unknown setup input: $($item.FullName)" }
  }
  $cache = Join-Path $script:inputsRoot 'cache'
  New-Item -ItemType Directory -Path $cache -Force | Out-Null
  $cacheNames = @($prebuilt[0].file, $manifest.runtime.file, $manifest.json.file,
    "node-$sdkVersion-SHASUMS256.txt", "node-$sdkVersion-node-v$sdkVersion-headers.tar.gz", "node-$sdkVersion-win-x64-node.lib")
  $allowedCache = @($cacheNames)
  foreach ($name in $cacheNames) { $allowedCache += @("$name.download", "$name.headers.download", "$name.size.json", "$name.receipt.json") }
  foreach ($item in @(Get-ChildItem -LiteralPath $cache -Force)) {
    if ($item.PSIsContainer -or $item.Name -notin $allowedCache) { throw "Unknown setup cache input: $($item.FullName)" }
  }
  $source = Join-Path $script:inputsRoot 'obs-source'
  $sourceReceipt = Join-Path $script:inputsRoot 'obs-source.receipt.json'
  if ((Test-Path -LiteralPath $source) -and -not (Test-Path -LiteralPath $sourceReceipt)) {
    throw 'Incomplete source promotion without receipt; preserving checkout and staging. Use a fresh -InputsDirectory; never deleting or merging a partial checkout.'
  }
  if (-not (Test-Path -LiteralPath $source)) {
    if (Test-Path -LiteralPath $sourceReceipt) { throw 'Source receipt exists without checkout' }
    $stage = Join-Path $script:inputsRoot 'obs-source.stage'
    if (Test-Path -LiteralPath $stage) { Assert-Tree $stage; Remove-Item -LiteralPath $stage -Recurse -Force }
    & git.exe -c core.autocrlf=false clone --quiet --no-checkout --depth 1 --branch $manifest.source.tag $manifest.source.repository $stage
    if ($LASTEXITCODE -ne 0) { throw 'Pinned OBS source clone failed' }
    if ((Invoke-Git $stage @('rev-parse', 'HEAD')) -ne $manifest.source.commit) { throw 'Pinned OBS source commit mismatch' }
    Invoke-Git $stage @('-c', 'core.autocrlf=false', 'checkout', '--quiet', '--detach', $manifest.source.commit) | Out-Null
    Move-SetupDirectory $stage $source
    Write-Json $sourceReceipt $manifest.source
  }
  Require-File $sourceReceipt
  $recordedSource = Get-Content -LiteralPath $sourceReceipt -Raw | ConvertFrom-Json
  if ($recordedSource.commit -ne $manifest.source.commit -or $recordedSource.repository -ne $manifest.source.repository) { throw 'Unrecognized source receipt' }
  if ((Invoke-Git $source @('rev-parse', 'HEAD')) -ne $manifest.source.commit -or (Invoke-Git $source @('rev-parse', "$($manifest.source.tag)^{commit}")) -ne $manifest.source.commit) { throw 'Pinned source HEAD/tag mismatch; never resetting a checkout' }
  foreach ($line in ((Invoke-Git $source @('status', '--porcelain', '--untracked-files=all')) -split "`n")) {
    if ($line -and $line -notin @(' M CMakeLists.txt', ' M libobs/util/pipe-windows.c', ' M libobs/obs-source-transition.c', ' M plugins/image-source/obs-slideshow.c')) {
      throw "Unexpected source edit; never resetting a checkout: $line"
    }
  }
  foreach ($line in ((Invoke-Git $source @('ls-files', '--others')) -split "`n")) {
    if ($line -and $line -ne 'cmake/.CMakeBuildNumber') { throw "Unexpected source file: $line" }
  }
  $depsArchive = Get-PinnedDownload $prebuilt[0] $cache
  $deps = Ensure-Component 'deps' { param($stage) Expand-VerifiedArchive $depsArchive $stage; Require-File (Join-Path $stage 'include\jansson.h'); Require-File (Join-Path $stage 'lib\avcodec.lib') }
  $runtimeArchive = Get-PinnedDownload $manifest.runtime $cache
  $runtimeContainer = Ensure-Component 'runtime' { param($stage) Expand-VerifiedArchive $runtimeArchive $stage; Select-BaseRuntimeFiles $stage }
  $runtime = Join-Path $runtimeContainer 'obs-studio-node'
  $preview = Join-Path $runtime 'resources'
  foreach ($name in @('roboto.png', 'overflow-night-mode.png', 'overflow-day-mode.png')) { Require-File (Join-Path $preview $name) }
  $muxManifest = Get-Content -LiteralPath (Join-Path $root 'native\obs-bridge\patches\mux-sdk-inputs.json') -Raw | ConvertFrom-Json
  if ((Get-FileHash -LiteralPath (Join-Path $runtime 'obs.dll')).Hash -ne $muxManifest.baselineObsSha256) { throw 'Archive libobs does not match mux baseline' }
  $nodeHeaders = Get-NodeDownload $sdkVersion "node-v$sdkVersion-headers.tar.gz" $cache $manifest.node.distribution
  $nodeLib = Get-NodeDownload $sdkVersion 'win-x64/node.lib' $cache $manifest.node.distribution
  $nodeSdk = Ensure-Component 'node-sdk' {
    param($stage)
    Expand-VerifiedArchive $nodeHeaders $stage
    Copy-Item -LiteralPath $nodeLib -Destination (Join-Path $stage 'node.lib')
    Require-File (Join-Path $stage "node-v$sdkVersion\include\node\node_api.h")
  }
  $jsonHeader = Get-PinnedDownload $manifest.json $cache
  $json = Ensure-Component 'json' {
    param($stage)
    New-Item -ItemType Directory -Path (Join-Path $stage 'nlohmann') | Out-Null
    Copy-Item -LiteralPath $jsonHeader -Destination (Join-Path $stage 'nlohmann\json.hpp')
  }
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
    Write-Utf8 (Join-Path $include 'obsconfig.h') @'
#pragma once
#define OBS_DATA_PATH "../../data"
#define OBS_PLUGIN_PATH "../../obs-plugins/64bit"
#define OBS_PLUGIN_DESTINATION "obs-plugins/64bit"
#define OBS_RELEASE_CANDIDATE 0
#define OBS_BETA 0
'@
    New-ImportLibrary (Join-Path $runtime 'obs.dll') (Join-Path $lib 'obs.lib') $tools
    New-ImportLibrary (Join-Path $runtime 'w32-pthreads.dll') (Join-Path $lib 'w32-pthreads.lib') $tools
    Require-File (Join-Path $include 'obs-config.h')
    Require-File (Join-Path $include 'util\simde\x86\sse2.h')
  }
  # Accept only upstream or the existing, explicitly pinned mux preparation state; do not restore user edits.
  & (Join-Path $root 'native\obs-bridge\patches\prepare-mux-sdk.ps1') -SourceDir $source -DepsDir $deps -SdkDir $sdk -RuntimeDir $runtime -BuildCoreFromSource -CheckOnly | Out-Null
  $values = [ordered]@{
    NODE_INCLUDE_DIR = Join-Path $nodeSdk "node-v$sdkVersion\include\node"
    NODE_LIBRARY = Join-Path $nodeSdk 'node.lib'
    NODE_EXECUTABLE = $node.execPath
    JSON_INCLUDE_DIR = $json
    OBS_SDK_ROOT = $sdk
    OBS_MUX_SOURCE_DIR = $source
    OBS_MUX_DEPS_DIR = $deps
    OBS_MUX_BASE_RUNTIME_DIR = $runtime
    OBS_PREVIEW_RESOURCES_DIR = $preview
  }
  $values.OBS_MUX_RTVC_BASELINE_PACKAGE = Resolve-RtvcBaseline $root $RtvcBaselinePackage (Join-Path $script:inputsRoot 'rtvc-check-output')
  $cmakeText = "# Generated by setup-obs-bridge.ps1; all inputs are explicit and local.`n"
  foreach ($key in $values.Keys) {
    $type = if ($key -in @('NODE_LIBRARY', 'NODE_EXECUTABLE')) { 'FILEPATH' } else { 'PATH' }
    $cmakeText += 'set({0} "{1}" CACHE {2} "Portable obs-bridge setup input" FORCE)' -f $key, (ConvertTo-CmakePath $values[$key]), $type
    $cmakeText += "`n"
  }
  $inputsFile = Join-Path $script:inputsRoot 'inputs.cmake'
  Write-Utf8 $inputsFile $cmakeText
  $presetEnvironment = [ordered]@{}
  foreach ($name in @('INCLUDE', 'LIB', 'LIBPATH', 'PATH')) { $presetEnvironment[$name] = $tools.environment[$name] }
  $preset = [ordered]@{
    name = $PresetName
    displayName = 'OBS bridge - portable Windows x64 inputs'
    inherits = 'obs-bridge-portable-base'
    vendor = @{ 'n-air-app/obs-bridge-setup/1' = @{ owner = 'setup-obs-bridge.ps1'; inputsDirectory = $script:inputsRoot } }
    cacheVariables = [ordered]@{ CMAKE_C_COMPILER = $tools.compiler; CMAKE_CXX_COMPILER = $tools.compiler; CMAKE_MAKE_PROGRAM = $tools.ninja; NODE_EXECUTABLE = $node.execPath; OBS_BRIDGE_INPUTS_FILE = $inputsFile }
    environment = $presetEnvironment
  }
  if ($BinaryDirectory) { $preset.binaryDir = [IO.Path]::GetFullPath($BinaryDirectory) }
  Write-Json (Join-Path $script:inputsRoot 'toolchain.json') @{ schemaVersion = 1; visualStudio = $tools.visualStudio; devcmd = $tools.devcmd; cmake = $tools.cmake; ninja = $tools.ninja; compiler = $tools.compiler; nodeExecutable = $node.execPath; nodeVersion = $node.version; environment = $presetEnvironment; inputsFile = $inputsFile; presetName = $PresetName }
  Set-OwnedPreset $presetFile $PresetName $preset
  Write-Output "Portable OBS inputs ready: $inputsFile"
  Write-Output "CMake Tools configure preset: $PresetName (Ninja; detected MSVC/Windows SDK environment)"
  Write-Output 'Inputs ready. Run pnpm run native:compile, then pnpm run native:start.'
  Write-Output 'No build, application install, authentication change, or runtime plugin deployment was performed.'
}
. (Join-Path $PSScriptRoot 'obs-bridge-selection.ps1')
function Invoke-SelectedObsBridgeSetup {
  $root = Split-Path $PSScriptRoot -Parent
  if (-not $PresetName) { $script:PresetName = if ($Supplier -eq 'current') { 'obs-bridge-local' } else { "obs-bridge-$Supplier" } }
  if (-not $BinaryDirectory) {
    $script:BinaryDirectory = Join-Path $root $(if ($Supplier -eq 'current') { 'native\obs-bridge\build-portable' } elseif ($Supplier -in @('upstream', 'official')) { "native\obs-bridge\build-${Supplier}-30.2.3-ninja" } else { "native\obs-bridge\build-$Supplier" })
  }
  if ($Supplier -eq 'official') {
    . (Join-Path $PSScriptRoot 'setup-obs-official.ps1') -InputsDirectory $InputsDirectory -PresetName $PresetName -BinaryDirectory $BinaryDirectory
    $ready = Invoke-ObsOfficialSetup -InputsDirectory $InputsDirectory -PresetName $PresetName -BinaryDirectory $BinaryDirectory
    Write-ObsBridgeSelection $root $ready.presetName $ready.binaryDirectory $ready.supplier $ready.version
  } elseif ($Supplier -eq 'upstream') {
    . (Join-Path $PSScriptRoot 'setup-obs-upstream.ps1')
    $ready = Invoke-ObsUpstreamSetup -InputsDirectory $InputsDirectory -PresetName $PresetName -BinaryDirectory $BinaryDirectory
    Write-ObsBridgeSelection $root $ready.presetName $ready.binaryDirectory $ready.supplier $ready.version
  } else {
    if (-not $InputsDirectory -and $Supplier -eq 'streamlabs') { $script:InputsDirectory = Join-Path $root '.local\obs-streamlabs-inputs' }
    Invoke-ObsBridgeSetup
    Write-ObsBridgeSelection $root $PresetName $BinaryDirectory $Supplier '30.2.4sl41'
  }
  Write-Output "Selected OBS configuration: $Supplier ($PresetName)"
}
if ($MyInvocation.InvocationName -ne '.') { Invoke-SelectedObsBridgeSetup }
