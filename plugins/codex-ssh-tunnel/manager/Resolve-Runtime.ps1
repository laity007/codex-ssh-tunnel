function Resolve-NodeExecutable {
    param([string]$ExplicitPath)

    if ($ExplicitPath) {
        if (Test-Path -LiteralPath $ExplicitPath -PathType Leaf) {
            return (Resolve-Path -LiteralPath $ExplicitPath).Path
        }
        $explicitCmd = Get-Command $ExplicitPath -CommandType Application -TotalCount 1 -ErrorAction SilentlyContinue
        if ($explicitCmd -and $explicitCmd.Source) { return $explicitCmd.Source }
        throw "Node.js executable not found at: $ExplicitPath"
    }

    $candidates = New-Object 'System.Collections.Generic.List[string]'
    $cmd = Get-Command node.exe -CommandType Application -TotalCount 1 -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { $candidates.Add($cmd.Source) }

    $staticPaths = @(
        $(if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'nodejs\node.exe' }),
        $(if (${env:ProgramFiles(x86)}) { Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe' }),
        $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe' }),
        $(if ($env:NVM_SYMLINK) { Join-Path $env:NVM_SYMLINK 'node.exe' }),
        $(if ($env:VOLTA_HOME) { Join-Path $env:VOLTA_HOME 'bin\node.exe' }),
        $(if ($env:FNM_MULTISHELL_PATH) { Join-Path $env:FNM_MULTISHELL_PATH 'node.exe' }),
        $(if ($env:USERPROFILE) { Join-Path $env:USERPROFILE 'scoop\shims\node.exe' }),
        $(if ($env:ProgramData) { Join-Path $env:ProgramData 'chocolatey\bin\node.exe' })
    )
    foreach ($p in $staticPaths) {
        if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) { $candidates.Add($p) }
    }

    foreach ($candidate in ($candidates | Select-Object -Unique)) {
        try {
            $verText = (& $candidate --version 2>$null)
            if ($LASTEXITCODE -eq 0 -and $verText) {
                $ver = [version]($verText.Trim().TrimStart('v').Split('-')[0])
                if ($ver -ge [version]'22.13') {
                    return (Resolve-Path -LiteralPath $candidate).Path
                }
            }
        } catch {}
    }

    throw 'Node.js 22.13 or later is required. Install Node.js or pass -NodeExecutable / add it to PATH.'
}

function Resolve-CodexExecutable {
    param([string]$ExplicitPath, [switch]$Optional)

    if ($ExplicitPath) {
        if (Test-Path -LiteralPath $ExplicitPath -PathType Leaf) {
            return (Resolve-Path -LiteralPath $ExplicitPath).Path
        }
        $explicitCmd = Get-Command $ExplicitPath -CommandType Application -TotalCount 1 -ErrorAction SilentlyContinue
        if ($explicitCmd -and $explicitCmd.Source) { return $explicitCmd.Source }
        throw "Codex executable not found at: $ExplicitPath"
    }

    $candidates = New-Object 'System.Collections.Generic.List[string]'
    if ($env:CODEX_SSH_TUNNEL_PROBE_CODEX -and (Test-Path -LiteralPath $env:CODEX_SSH_TUNNEL_PROBE_CODEX -PathType Leaf)) {
        $candidates.Add($env:CODEX_SSH_TUNNEL_PROBE_CODEX)
    }
    $cmd = Get-Command codex.exe -CommandType Application -TotalCount 1 -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { $candidates.Add($cmd.Source) }

    if ($env:LOCALAPPDATA) {
        $binRoot = Join-Path $env:LOCALAPPDATA 'OpenAI\Codex\bin'
        if (Test-Path -LiteralPath $binRoot -PathType Container) {
            Get-ChildItem -LiteralPath $binRoot -Directory -ErrorAction SilentlyContinue |
                Sort-Object LastWriteTimeUtc -Descending |
                ForEach-Object {
                    $exe = Join-Path $_.FullName 'codex.exe'
                    if (Test-Path -LiteralPath $exe -PathType Leaf) { $candidates.Add($exe) }
                }
        }
        $localProg = Join-Path $env:LOCALAPPDATA 'Programs\Codex\codex.exe'
        if (Test-Path -LiteralPath $localProg -PathType Leaf) { $candidates.Add($localProg) }
    }

    try {
        $appx = Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue |
            Sort-Object Version -Descending | Select-Object -First 1
        if ($appx -and $appx.InstallLocation) {
            $exe = Join-Path $appx.InstallLocation 'app\resources\codex.exe'
            if (Test-Path -LiteralPath $exe -PathType Leaf) { $candidates.Add($exe) }
        }
    } catch {}

    if ($env:ProgramFiles) {
        try {
            $winApps = Join-Path $env:ProgramFiles 'WindowsApps'
            if (Test-Path -LiteralPath $winApps -PathType Container) {
                Get-ChildItem -LiteralPath $winApps -Filter 'OpenAI.Codex_*' -Directory -ErrorAction SilentlyContinue |
                    Sort-Object Name -Descending |
                    ForEach-Object {
                        $exe = Join-Path $_.FullName 'app\resources\codex.exe'
                        if (Test-Path -LiteralPath $exe -PathType Leaf) { $candidates.Add($exe) }
                    }
            }
        } catch {}
    }

    foreach ($npmPkgRoot in @(
        $(if ($env:APPDATA) { Join-Path $env:APPDATA 'npm\node_modules\@openai\codex' }),
        $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'npm\node_modules\@openai\codex' }),
        $(if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'nodejs\node_modules\@openai\codex' })
    )) {
        if ($npmPkgRoot -and (Test-Path -LiteralPath $npmPkgRoot -PathType Container)) {
            Get-ChildItem -LiteralPath $npmPkgRoot -Recurse -File -Filter 'codex.exe' -ErrorAction SilentlyContinue |
                Select-Object -First 1 |
                ForEach-Object { $candidates.Add($_.FullName) }
        }
    }

    foreach ($candidate in ($candidates | Select-Object -Unique)) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
    }

    if ($Optional) { return $null }
    throw 'Codex CLI (codex.exe) was not found. Pass -CodexExecutable or install Codex Desktop / CLI.'
}

function Resolve-PluginSubPath {
    param([string]$BaseDir, [string]$RelativePath)
    $direct = Join-Path $BaseDir (Join-Path 'plugins\codex-ssh-tunnel' $RelativePath)
    if (Test-Path -LiteralPath $direct) { return $direct }
    $repoRel = Join-Path (Split-Path -Parent $BaseDir) (Join-Path 'plugins\codex-ssh-tunnel' $RelativePath)
    if (Test-Path -LiteralPath $repoRel) { return $repoRel }
    throw "Required plugin file not found: $RelativePath"
}
