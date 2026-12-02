[CmdletBinding(SupportsShouldProcess)]
param([string]$CodexExecutable)

$ErrorActionPreference = 'Stop'
if (-not $PSCmdlet.ShouldProcess('codex-ssh-tunnel', 'Stop the SSH service and uninstall the Codex plugin')) { return }
$runtimeHelper = Join-Path $PSScriptRoot 'plugins\codex-ssh-tunnel\manager\Resolve-Runtime.ps1'
if (-not (Test-Path -LiteralPath $runtimeHelper -PathType Leaf)) {
    $runtimeHelper = Join-Path (Split-Path -Parent $PSScriptRoot) 'plugins\codex-ssh-tunnel\manager\Resolve-Runtime.ps1'
}
. $runtimeHelper

$CodexExecutable = Resolve-CodexExecutable -ExplicitPath $CodexExecutable
$node = Resolve-NodeExecutable

$marketplace = 'codex-ssh-tunnel-local'
$plugin = "codex-ssh-tunnel@$marketplace"
$serviceStopper = Resolve-PluginSubPath -BaseDir $PSScriptRoot -RelativePath 'core\stop-broker.mjs'
& $node $serviceStopper
if ($LASTEXITCODE -ne 0) { throw 'Could not stop the local SSH service.' }

$marketplaces = & $CodexExecutable plugin marketplace list --json
if ($LASTEXITCODE -ne 0) { throw 'Failed to read Codex marketplace configuration.' }
$configured = ($marketplaces | ConvertFrom-Json).marketplaces | Where-Object name -eq $marketplace
if ($configured) {
    & $CodexExecutable plugin remove $plugin
    if ($LASTEXITCODE -ne 0) { throw 'Failed to uninstall the plugin.' }
    & $CodexExecutable plugin marketplace remove $marketplace
    if ($LASTEXITCODE -ne 0) { throw 'Failed to unregister the marketplace.' }
}
Write-Output 'The local host library and DPAPI-protected credentials are preserved.'
