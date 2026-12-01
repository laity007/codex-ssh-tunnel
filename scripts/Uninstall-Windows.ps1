[CmdletBinding(SupportsShouldProcess)]
param([string]$CodexExecutable)

$ErrorActionPreference = 'Stop'
if (-not $PSCmdlet.ShouldProcess('codex-ssh-tunnel', 'Stop the SSH service and uninstall the Codex plugin')) { return }
if (-not $CodexExecutable) { $CodexExecutable = (Get-Command codex.exe -CommandType Application -TotalCount 1).Source }
$node = (Get-Command node.exe -CommandType Application -TotalCount 1).Source

$marketplace = 'codex-ssh-tunnel-local'
$plugin = "codex-ssh-tunnel@$marketplace"
$serviceStopper = Join-Path $PSScriptRoot 'plugins\codex-ssh-tunnel\core\stop-broker.mjs'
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
