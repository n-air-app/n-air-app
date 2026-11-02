[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$RuntimeDirectory)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) -Parent
. (Join-Path $root 'scripts\setup-obs-bridge.ps1')
$runtime = [IO.Path]::GetFullPath($RuntimeDirectory)
if ([IO.Path]::GetFileName($runtime) -ne 'upstream-runtime' -or [IO.Path]::GetFileName((Split-Path $runtime -Parent)) -ne 'build-upstream') { throw 'Refusing non-upstream runtime output' }
Assert-Tree $runtime
# Reinstalling does not remove modules staged by an earlier configuration.
$frontendTools = Join-Path $runtime 'core\frontend-tools'
if (Test-Path -LiteralPath $frontendTools) { Remove-Item -LiteralPath $frontendTools -Recurse -Force }
Write-Host 'Headless upstream runtime excludes frontend-tools (including stale installs).'
