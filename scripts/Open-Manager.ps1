[CmdletBinding()]
param([string]$CodexExecutable, [ValidateSet('auto','en','zh')][string]$Language = 'auto')

$ErrorActionPreference = 'Stop'
$runtimeHelper = Join-Path $PSScriptRoot 'plugins\codex-ssh-tunnel\manager\Resolve-Runtime.ps1'
if (-not (Test-Path -LiteralPath $runtimeHelper -PathType Leaf)) {
    $runtimeHelper = Join-Path (Split-Path -Parent $PSScriptRoot) 'plugins\codex-ssh-tunnel\manager\Resolve-Runtime.ps1'
}
. $runtimeHelper

$node = Resolve-NodeExecutable
$CodexExecutable = Resolve-CodexExecutable -ExplicitPath $CodexExecutable -Optional
$manager = Resolve-PluginSubPath -BaseDir $PSScriptRoot -RelativePath 'manager\manager.ps1'
$windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$argsList = @('-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', $manager, '-NodeExecutable', $node, '-Language', $Language)
if ($CodexExecutable) { $argsList += @('-CodexExecutable', $CodexExecutable) }
& $windowsPowerShell @argsList
exit $LASTEXITCODE
