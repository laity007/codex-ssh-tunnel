[CmdletBinding()]
param([string]$CodexExecutable)

$ErrorActionPreference = 'Stop'
$runtimeHelper = Join-Path $PSScriptRoot 'plugins\codex-ssh-tunnel\manager\Resolve-Runtime.ps1'
if (-not (Test-Path -LiteralPath $runtimeHelper -PathType Leaf)) {
    $runtimeHelper = Join-Path (Split-Path -Parent $PSScriptRoot) 'plugins\codex-ssh-tunnel\manager\Resolve-Runtime.ps1'
}
. $runtimeHelper

$CodexExecutable = Resolve-CodexExecutable -ExplicitPath $CodexExecutable
$node = Resolve-NodeExecutable

$marketplace = 'codex-ssh-tunnel-local'
$plugin = "codex-ssh-tunnel@$marketplace"
$root = (Resolve-Path -LiteralPath $PSScriptRoot).Path
if (-not (Test-Path -LiteralPath (Join-Path $root '.agents\plugins\marketplace.json') -PathType Leaf)) {
    $parentRoot = (Resolve-Path -LiteralPath (Split-Path -Parent $root)).Path
    if (Test-Path -LiteralPath (Join-Path $parentRoot '.agents\plugins\marketplace.json') -PathType Leaf) {
        $root = $parentRoot
    } else {
        throw 'Extract the complete marketplace package before running this installer.'
    }
}

$marketplaces = & $CodexExecutable plugin marketplace list --json
if ($LASTEXITCODE -ne 0) { throw 'Failed to read Codex marketplace configuration.' }
$previous = ($marketplaces | ConvertFrom-Json).marketplaces | Where-Object name -eq $marketplace
$moved = $previous -and [IO.Path]::GetFullPath($previous.root) -ne $root
if ($moved) {
    $serviceStopper = Join-Path $root 'plugins\codex-ssh-tunnel\core\stop-broker.mjs'
    & $node $serviceStopper
    if ($LASTEXITCODE -ne 0) { throw 'Could not stop the existing SSH service before replacing the plugin.' }
    & $CodexExecutable plugin marketplace remove $marketplace
    if ($LASTEXITCODE -ne 0) { throw 'Failed to replace the existing codex-ssh-tunnel marketplace.' }
}
try {
    if (-not $previous -or $moved) {
        & $CodexExecutable plugin marketplace add $root
        if ($LASTEXITCODE -ne 0) { throw 'Failed to register the local marketplace.' }
    }
    & $CodexExecutable plugin add $plugin
    if ($LASTEXITCODE -ne 0) { throw 'Failed to install the local plugin.' }
} catch {
    if ($moved -and (Test-Path -LiteralPath $previous.root -PathType Container)) {
        & $CodexExecutable plugin marketplace remove $marketplace
        & $CodexExecutable plugin marketplace add $previous.root
        if ($LASTEXITCODE -eq 0) { & $CodexExecutable plugin add $plugin }
    }
    throw
}

Write-Output 'Open a new local Codex project chat to find SSH Workbench.'
