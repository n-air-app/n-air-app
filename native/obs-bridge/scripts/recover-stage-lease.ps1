param(
  [Parameter(Mandatory = $true)][string]$Resources,
  [Parameter(Mandatory = $true)][string]$Electron
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$resourcesPath = [IO.Path]::GetFullPath($Resources)
$leasePath = [IO.Path]::Combine($resourcesPath, '.obs-bridge-lease')
$stagePrefix = [IO.Path]::Combine($resourcesPath, 'obs-bridge') + [IO.Path]::DirectorySeparatorChar
$electronPath = [IO.Path]::GetFullPath($Electron)
$sha = [Security.Cryptography.SHA256]::Create()
try {
  $key = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($resourcesPath.ToLowerInvariant()))).Replace('-', '')
} finally {
  $sha.Dispose()
}
# Serialize recovery, including re-reading a lease acquired by another launcher.
$mutex = [Threading.Mutex]::new($false, "Global\N-Air-stage-lease-$key")
$held = $false
try {
  try {
    $held = $mutex.WaitOne(10000)
  } catch [Threading.AbandonedMutexException] {
    $held = $true
  }
  if (-not $held) { throw 'Another process is recovering this stage; retry after it finishes.' }
  if (-not [IO.File]::Exists($leasePath)) { return }
  $item = Get-Item -LiteralPath $leasePath -Force
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Lease symlinks are forbidden.' }
  $stream = [IO.File]::Open($leasePath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
  $reader = [IO.StreamReader]::new($stream)
  try {
    $lease = $reader.ReadToEnd() | ConvertFrom-Json
  } catch {
    throw "Invalid lease JSON at '$leasePath'; stop N Air and native build/start/test processes before inspecting it manually."
  } finally {
    $reader.Dispose()
  }
  if ($null -eq $lease.pid -or $lease.pid -isnot [int] -or $lease.pid -le 0) {
    throw 'Invalid lease; inspect it manually before retrying.'
  }
  $owner = $null
  try {
    $owner = [Diagnostics.Process]::GetProcessById($lease.pid)
  } catch [ArgumentException] {
    # Only a definitely absent PID permits recovery.
  }
  if ($null -ne $owner) {
    $owner.Dispose()
    throw "Stage is in use by launcher PID $($lease.pid); close it before retrying."
  }
  $processes = @(Get-CimInstance Win32_Process)
  foreach ($entry in $processes) {
    $executable = $entry.ExecutablePath
    if ([string]::IsNullOrEmpty($executable)) {
      if ($entry.Name -in @([IO.Path]::GetFileName($electronPath), 'obs_backend.exe', 'obs-ffmpeg-mux.exe')) {
        throw "Cannot inspect $($entry.Name) PID $($entry.ProcessId); stage recovery is blocked."
      }
      continue
    }
    if ($executable.Equals($electronPath, [StringComparison]::OrdinalIgnoreCase) -or
        $executable.StartsWith($stagePrefix, [StringComparison]::OrdinalIgnoreCase)) {
      throw "Stage may still be in use by $($entry.Name) PID $($entry.ProcessId); close it before retrying."
    }
  }
  [IO.File]::Delete($leasePath)
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
} finally {
  if ($held) { $mutex.ReleaseMutex() }
  $mutex.Dispose()
}
