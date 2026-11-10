# Independent official overlays; never reads installed obs-studio-node assets.
function Assert-OfficialAssetRelative([string]$Path) {
  if (-not $Path -or $Path -match '[:\x00-\x1f<>"|?*]') { throw "Unsafe asset path: $Path" }
  foreach ($part in ($Path -split '[\\/]')) {
    if (-not $part -or $part -in @('.', '..') -or $part -match '[. ]$' -or
        $part -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)') { throw "Unsafe asset path: $Path" }
  }
}
function Invoke-ObsOfficialAssetAcquisition {
  param([string]$Root, [string]$InputsDirectory, [string]$NodeExecutable)
  $pinsPath = Join-Path $Root 'native\obs-bridge\patches\rtvc-inputs.json'
  $helper = Join-Path $Root 'bin\obs-bridge-rtvc.js'
  $receiptHelper = Join-Path $Root 'bin\obs-bridge-asset-receipt.js'
  Assert-NoReparsePoint $pinsPath
  Assert-NoReparsePoint $helper
  Assert-NoReparsePoint $receiptHelper
  $pins = Get-Content -LiteralPath $pinsPath -Raw | ConvertFrom-Json
  & $NodeExecutable $receiptHelper validate-pins $pinsPath
  if ($LASTEXITCODE -ne 0) { throw 'Invalid independent RTVC pins' }
  Assert-NoReparsePoint $InputsDirectory
  if (-not (Test-Path -LiteralPath $InputsDirectory -PathType Container)) { throw 'Asset inputs directory must exist' }
  $directory = Join-Path $InputsDirectory 'rtvc-assets'
  $stage = "$directory.stage"
  $cache = Join-Path $InputsDirectory 'cache'
  foreach ($item in @($directory, $stage, $cache)) { Assert-NoReparsePoint $item }
  if (-not (Test-Path -LiteralPath $cache -PathType Container)) { throw 'Asset cache directory must exist' }
  if (Test-Path -LiteralPath $stage) { throw 'Incomplete RTVC input preserved; inspect stage' }
  if (Test-Path -LiteralPath $directory) {
    & $NodeExecutable $helper verify-input $directory $pinsPath
    if ($LASTEXITCODE -ne 0) { throw 'Existing RTVC input mismatch; inputs preserved' }
    # Also verify every cached download; an input receipt cannot bless altered archives.
    foreach ($spec in $pins.inputIdentity.downloads) {
      $archive = Join-Path $cache $spec.file
      Assert-NoReparsePoint $archive
      Assert-Download $archive $spec.sha256 $spec.bytes
    }
    return $directory
  }
  $downloads = @{}
  foreach ($spec in $pins.inputIdentity.downloads) {
    $archive = Join-Path $cache $spec.file
    Assert-NoReparsePoint $archive
    Assert-NoReparsePoint "$archive.download"
    if (Test-Path -LiteralPath "$archive.download") { throw 'Incomplete asset download preserved; inspect cache' }
    $downloads[$spec.url] = Get-PinnedDownload $spec $cache
  }
  New-Item -ItemType Directory -Path $stage | Out-Null
  # Extraction stays inside the preserved transaction stage. Validate ALL ZIP
  # entries before extraction, then reject links and verify each selected DLL.
  $expanded = Join-Path $stage 'archive'
  New-Item -ItemType Directory -Path $expanded | Out-Null
  foreach ($spec in $pins.inputIdentity.downloads) {
    if ($spec.file.EndsWith('.zip')) {
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $zip = [IO.Compression.ZipFile]::OpenRead($downloads[$spec.url])
      try {
        if (-not $zip.Entries.Count) { throw 'Empty RTVC archive' }
        $seen = @{}
        foreach ($entry in $zip.Entries) {
          Assert-OfficialAssetRelative $entry.FullName
          $kind = ($entry.ExternalAttributes -shr 16) -band 61440
          if ($entry.FullName -match '[\\/]' -or $entry.FullName -cnotmatch '\.dll$' -or
              $kind -notin @(0, 32768) -or ($entry.ExternalAttributes -band 1040) -or
              $seen.ContainsKey($entry.FullName)) { throw 'Unsafe or duplicate RTVC ZIP entry' }
          $seen[$entry.FullName] = $true
        }
        foreach ($entry in $zip.Entries) {
          $sourceStream = $entry.Open()
          $targetStream = [IO.File]::Open((Join-Path $expanded $entry.FullName), [IO.FileMode]::CreateNew)
          try { $sourceStream.CopyTo($targetStream) }
          finally { $targetStream.Dispose(); $sourceStream.Dispose() }
        }
      } finally { $zip.Dispose() }
    }
  }
  foreach ($file in $pins.files) {
    Assert-OfficialAssetRelative $file.source
    $spec = @($pins.inputIdentity.downloads | Where-Object url -eq $file.origin)[0]
    $source = if ($spec.file.EndsWith('.zip')) { Join-Path $expanded ([IO.Path]::GetFileName($file.source)) } else { $downloads[$file.origin] }
    Assert-NoReparsePoint $source
    Assert-Download $source $file.sha256 $file.size
    $destination = Join-Path $stage $file.source
    Assert-NoReparsePoint $destination
    New-Item -ItemType Directory -Path (Split-Path $destination -Parent) -Force | Out-Null
    Copy-Item -LiteralPath $source -Destination $destination
  }
  Remove-Item -LiteralPath $expanded -Recurse -Force
  # Do not round-trip nested arrays through Windows PowerShell 5 JSON.
  & $NodeExecutable $receiptHelper create-input-receipt $pinsPath (Join-Path $stage 'rtvc-input-provenance.json')
  if ($LASTEXITCODE -ne 0) { throw 'RTVC input receipt generation failed' }
  & $NodeExecutable $helper verify-input $stage $pinsPath
  if ($LASTEXITCODE -ne 0) { throw 'Acquired RTVC input verification failed; stage preserved' }
  Move-SetupDirectory $stage $directory
  return $directory
}