# Common guards for official bridge setup and execution.
function Require-File([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "Required file missing: $Path" }
}
function Assert-NoReparsePoint([string]$Path) {
  $current = [IO.Path]::GetFullPath($Path)
  while ($current) {
    if ((Test-Path -LiteralPath $current) -and ((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Refusing reparse point: $current" }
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
  if (Test-Path -LiteralPath $path) { Assert-Download $path $InputSpec.sha256 $InputSpec.bytes; return $path }
  $partial = "$path.download"
  if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force }
  try {
    & curl.exe --fail --location --silent --show-error --retry 2 --proto '=https' --proto-redir '=https' $InputSpec.url --output $partial
    if ($LASTEXITCODE -ne 0) { throw "Download failed: $($InputSpec.url)" }
    Assert-Download $partial $InputSpec.sha256 $InputSpec.bytes
    Move-Item -LiteralPath $partial -Destination $path
  } finally { if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force } }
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
  $path = Join-Path $Cache ("node-$Version-" + $File.Replace('/', '-'))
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
    if (-not $expected.ContainsKey($entry.path) -or $expected[$entry.path].bytes -ne $entry.bytes -or $expected[$entry.path].sha256 -ne $entry.sha256) { throw "Modified setup input: $Directory/$($entry.path)" }
  }
}
function Move-SetupDirectory([string]$Stage, [string]$Destination) {
  Assert-Tree $Stage
  Assert-NoReparsePoint $Destination
  if (Test-Path -LiteralPath $Destination) { throw "Refusing existing setup destination: $Destination" }
  # Atomic directory rename, not a merge of hidden .git files.
  for ($attempt = 0; $attempt -lt 10; $attempt++) {
    try { [IO.Directory]::Move($Stage, $Destination); return } catch [IO.IOException] {
      if ($attempt -eq 9 -or (Test-Path -LiteralPath $Destination)) { throw }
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
  Move-SetupDirectory $stage $destination
  Write-Json $receipt $inventory
  return $destination
}
function Invoke-Git([string]$Directory, [string[]]$Arguments) {
  $previousPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    $output = & git.exe -C $Directory @Arguments 2>&1
    $exitCode = $LASTEXITCODE
  } finally { $ErrorActionPreference = $previousPreference }
  if ($exitCode -ne 0) { throw "git failed ($($Arguments -join ' ')): $output" }
  return ($output -join "`n")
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
        if (-not $preset.PSObject.Properties['vendor'] -or -not $preset.vendor.PSObject.Properties['n-air-app/obs-bridge-setup/1'] -or $preset.vendor.'n-air-app/obs-bridge-setup/1'.owner -ne 'setup-obs-bridge.ps1') { throw "Refusing to overwrite user-owned preset: $Name ($collection)" }
      }
    }
    return $document
  }
  return [pscustomobject]@{ version = 3; configurePresets = @() }
}
function ConvertTo-CmakePath([string]$Value) {
  $value = $Value.Replace('\', '/')
  if ($value -match '[\r\n;"$]') { throw "Path cannot be represented safely in CMake: $Value" }
  return $value
}
function Get-ObsManifestHash([string]$Path, [switch]$CrLf) {
  $text = [IO.File]::ReadAllText($Path, [Text.UTF8Encoding]::new($false, $true)).Replace("`r`n", "`n")
  if ($CrLf) { $text = $text.Replace("`n", "`r`n") }
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash([Text.UTF8Encoding]::new($false).GetBytes($text))).Replace('-', '') } finally { $sha.Dispose() }
}
function Get-ObsPinnedTools($Spec) {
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
    $versionOutput = @(& $cmake --version)
    $cmakeExitCode = $LASTEXITCODE
    $version = $versionOutput | Select-Object -First 1
    if ($cmakeExitCode -ne 0 -or $version -notmatch 'cmake version (\d+\.\d+\.\d+)' -or [version]$matches[1] -lt [version]$Spec.minimumCmakeVersion) { continue }
    return @{ visualStudio = $vs; devcmd = $devcmd; cmake = $cmake; ninja = $ninja; compiler = $compiler; environment = $environment }
  }
  throw "OBS 30.2.3 requires supported VS 2026 (18.x), MSVC $($Spec.msvcVersion) x64/x86, Windows SDK $($Spec.windowsSdkVersion), and CMake >= $($Spec.minimumCmakeVersion). No unpinned toolset fallback is permitted."
}
function Assert-ObsSdkSource([string]$Source, $Spec) {
  Assert-Tree $Source
  if ((Invoke-Git $Source @('rev-parse', 'HEAD')) -ne $Spec.commit -or (Invoke-Git $Source @('rev-parse', "$($Spec.tag)^{commit}")) -ne $Spec.commit) { throw 'SDK source HEAD/tag pin mismatch; checkout is never reset' }
  if (Invoke-Git $Source @('status', '--porcelain', '--untracked-files=all', '--ignored')) { throw 'SDK source is modified or contains generated files; use fresh inputs' }
  foreach ($line in ((Invoke-Git $Source @('submodule', 'status', '--recursive')) -split "`n")) {
    if ($line -and $line[0] -ne ' ') { throw "SDK submodule is missing or not pinned: $line" }
  }
  $presets = Get-Content -LiteralPath (Join-Path $Source 'CMakePresets.json') -Raw | ConvertFrom-Json
  $windows = @($presets.configurePresets | Where-Object name -eq 'windows-x64')
  if ($windows.Count -ne 1 -or $windows[0].generator -ne 'Visual Studio 17 2022') { throw 'Pinned source does not declare the OBS 30 VS 2022/v143 baseline' }
}