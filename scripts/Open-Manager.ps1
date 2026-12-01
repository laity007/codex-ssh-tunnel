[CmdletBinding()]
param([string]$CodexExecutable, [ValidateSet('auto','en','zh')][string]$Language = 'auto')

$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe -CommandType Application -TotalCount 1).Source
if (-not $CodexExecutable) { $CodexExecutable = (Get-Command codex.exe -CommandType Application -TotalCount 1).Source }
$manager = Join-Path $PSScriptRoot 'plugins\codex-ssh-tunnel\manager\manager.ps1'
$windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
& $windowsPowerShell -NoProfile -STA -File $manager -NodeExecutable $node -CodexExecutable $CodexExecutable -Language $Language
exit $LASTEXITCODE
