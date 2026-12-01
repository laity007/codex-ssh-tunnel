[CmdletBinding()]
param([string]$CodexExecutable)

$ErrorActionPreference = 'Stop'
if (-not $CodexExecutable) { $CodexExecutable = (Get-Command codex.exe -CommandType Application -TotalCount 1).Source }
$node = (Get-Command node.exe -CommandType Application -TotalCount 1).Source
$runtimeVersion = [version]((& $node --version).TrimStart('v'))
if ($LASTEXITCODE -ne 0 -or $runtimeVersion -lt [version]'22.13') { throw 'Node.js 22.13 or later is required.' }

$marketplace = 'codex-ssh-tunnel-local'
$plugin = "codex-ssh-tunnel@$marketplace"
$root = (Resolve-Path -LiteralPath $PSScriptRoot).Path
if (-not (Test-Path -LiteralPath (Join-Path $root '.agents\plugins\marketplace.json') -PathType Leaf)) {
    throw 'Extract the complete marketplace package before running this installer.'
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
