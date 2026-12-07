$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Resolve-Runtime.ps1')
$node = Resolve-NodeExecutable
if (-not (Get-Command codex.exe -CommandType Application -ErrorAction SilentlyContinue)) {
    $codex = Resolve-CodexExecutable -Optional
    if ($codex) { $env:Path = (Split-Path -Parent $codex) + [IO.Path]::PathSeparator + $env:Path }
}
& $node (Join-Path (Split-Path -Parent $PSScriptRoot) 'probe\server.mjs')
exit $LASTEXITCODE
