[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'plugins\codex-ssh-tunnel\manager\Resolve-Runtime.ps1')
$node = Resolve-NodeExecutable
$stage = & $node (Join-Path $PSScriptRoot 'stage-plugin.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Plugin staging failed.' }
$manifest = Get-Content -Raw (Join-Path $stage 'plugins\codex-ssh-tunnel\.codex-plugin\plugin.json') | ConvertFrom-Json
$zipName = "codex-ssh-tunnel-$($manifest.version)-windows.zip"
$archive = Join-Path (Split-Path -Parent $stage) $zipName
if (Test-Path -LiteralPath $archive) { throw "The archive already exists. Move it before rebuilding $zipName." }

Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $stage, $archive, [System.IO.Compression.CompressionLevel]::Optimal, $false)
$package = [System.IO.Compression.ZipFile]::OpenRead($archive)
try {
    $entryNames = $package.Entries.FullName.Replace('\','/')
    foreach ($required in '.agents/plugins/marketplace.json','plugins/codex-ssh-tunnel/.mcp.json',
        'plugins/codex-ssh-tunnel/manager/Start-Mcp.cmd','plugins/codex-ssh-tunnel/manager/Start-Mcp.ps1',
        'Install-Windows.ps1','Uninstall-Windows.ps1','Open-Manager.ps1','dependencies.json','LICENSE','UPSTREAM-NOTICE') {
        if ($required -cnotin $entryNames) { throw "Missing archive entry: $required" }
    }
    $unexpected = $entryNames | Where-Object {
        $_ -match '(^|/)(hosts\.sqlite|m0-fixtures\.json|auth\.json|id_rsa|id_ed25519|\.env|fixtures)(/|$)' -or
        $_ -match '\.node$'
    }
    if ($unexpected) { throw "Unexpected release archive entries: $($unexpected -join ', ')" }
} finally { $package.Dispose() }
$hash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText($archive + '.sha256', "$hash  $zipName`n", [Text.Encoding]::ASCII)
Write-Output $archive
Write-Output $hash
