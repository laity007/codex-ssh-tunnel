[CmdletBinding()]
param([string]$NodeExecutable, [string]$CodexExecutable, [ValidateSet('auto','en','zh')][string]$Language = 'auto')

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, System.Windows.Forms
$runtimeHelper = Join-Path $PSScriptRoot 'Resolve-Runtime.ps1'
if (Test-Path -LiteralPath $runtimeHelper -PathType Leaf) {
    . $runtimeHelper
    $NodeExecutable = Resolve-NodeExecutable -ExplicitPath $NodeExecutable
    $CodexExecutable = Resolve-CodexExecutable -ExplicitPath $CodexExecutable -Optional
} else {
    if (-not $NodeExecutable) {
        $cmd = Get-Command node.exe -CommandType Application -TotalCount 1 -ErrorAction SilentlyContinue
        if ($cmd) { $NodeExecutable = $cmd.Source }
        elseif ($env:ProgramFiles -and (Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'nodejs\node.exe') -PathType Leaf)) {
            $NodeExecutable = Join-Path $env:ProgramFiles 'nodejs\node.exe'
        }
    }
    if (-not $CodexExecutable) {
        $cmd = Get-Command codex.exe -CommandType Application -TotalCount 1 -ErrorAction SilentlyContinue
        if ($cmd) { $CodexExecutable = $cmd.Source }
    }
    $NodeExecutable = (Resolve-Path -LiteralPath $NodeExecutable).Path
    if ($CodexExecutable) { $CodexExecutable = (Resolve-Path -LiteralPath $CodexExecutable).Path }
}
$backend = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\core\manager-stdio.mjs')).Path
$translations = @{}
$markup = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'manager.xaml')
if ($Language -eq 'zh' -or ($Language -eq 'auto' -and [Globalization.CultureInfo]::CurrentUICulture.Name -like 'zh*')) {
    $locale = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'zh-CN.json') | ConvertFrom-Json
    foreach ($entry in $locale.PSObject.Properties) {
        $translations[$entry.Name] = [string]$entry.Value
        $before = [Security.SecurityElement]::Escape($entry.Name)
        $after = [Security.SecurityElement]::Escape([string]$entry.Value)
        foreach ($attribute in 'Content','Text','AutomationProperties.Name') {
            $markup = $markup.Replace(('{0}="{1}"' -f $attribute,$before), ('{0}="{1}"' -f $attribute,$after))
        }
    }
}
function Translate-Ui([string]$text) {
    if ($translations.ContainsKey($text)) { return $translations[$text] }
    return $text
}
$window = [Windows.Markup.XamlReader]::Parse($markup)
$ui = @{}
foreach ($name in 'HostList','NewHost','DeleteHost','HostName','Address','Port','Username','Auth','KeyFile',
    'BrowseKey','Secret','ClearSecret','Pinned','SaveHost','ChooseProject','ProjectRoot','GrantHost','CheckHost',
    'RevokeHost','GrantList','PendingList','ConfirmFingerprint','DeclineFingerprint','Refresh','Status',
    'BrowseOpenSsh','OpenSshPreview','OpenSshEntries','OpenSshWarnings','ApplyOpenSsh') {
    $ui[$name] = $window.FindName($name)
}

$start = [Diagnostics.ProcessStartInfo]::new()
$start.FileName = $NodeExecutable
$start.Arguments = '"' + $backend + '"'
if ($CodexExecutable) { $start.Arguments += ' "' + $CodexExecutable + '"' }
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$start.StandardOutputEncoding = [Text.Encoding]::UTF8
$process = [Diagnostics.Process]::Start($start)
$utf8 = [Text.UTF8Encoding]::new($false)

$messages = @{
    HOST_NOT_AUTHORIZED = 'Grant this project access to the selected host first.'
    PROJECT_DIRECTORY_UNAVAILABLE = 'Choose an existing project folder.'
    HOST_KEY_UNCONFIRMED = 'Review the new host fingerprint below, then test again.'
    HOST_KEY_CHANGED = 'The host key changed. Verify the new fingerprint independently before trusting it.'
    SSH_IDENTITY_FILE_UNAVAILABLE = 'Check that the selected private key file exists and is readable.'
    SSH_AUTHENTICATION_FAILED = 'The host rejected the selected credential.'
    SECRET_UNAVAILABLE = 'The saved credential is unavailable. Re-enter it and save the host.'
    INVALID_HOST = 'Enter a name, address, SSH user, and a valid port.'
    INVALID_IDENTITY_FILE = 'Choose an absolute private key file path.'
    INVALID_SECRET_INPUT = 'Enter a new credential or clear the saved one.'
    SSH_CONNECTION_TIMEOUT = 'The SSH handshake timed out.'
    FINGERPRINT_CHALLENGE_UNAVAILABLE = 'The fingerprint request changed or expired. Test the connection again.'
}

function Send-ManagementRequest($method, $parameters = @{}) {
    $json = ConvertTo-Json -InputObject @{ method = $method; params = $parameters } -Depth 8 -Compress
    $bytes = $utf8.GetBytes($json + "`n")
    $inputStream = $process.StandardInput.BaseStream
    try {
        $inputStream.Write($bytes, 0, $bytes.Length)
        $inputStream.Flush()
    } finally {
        [Array]::Clear($bytes, 0, $bytes.Length)
    }
    $line = $process.StandardOutput.ReadLine()
    if (-not $line) { throw 'MANAGER_UNAVAILABLE' }
    $reply = ConvertFrom-Json -InputObject $line
    if (-not $reply.ok) { throw [string]$reply.code }
    return $reply.result
}

function Invoke-ManagerAction([scriptblock]$action) {
    try {
        & $action
    } catch {
        $code = $_.Exception.Message
        $ui.Status.Text = if ($messages.ContainsKey($code)) {
            Translate-Ui $messages[$code]
        } elseif ($code -cmatch '^[A-Z][A-Z0-9_]{3,60}$') {
            (Translate-Ui 'Action failed ({0}).') -f $code
        } else {
            Translate-Ui 'Action failed. Check the entered fields and make sure the manager is running.'
        }
    }
}

function Show-SelectedHost {
    $selected = $ui.HostList.SelectedItem
    $ui.HostName.Text = [string]$selected.name
    $ui.Address.Text = [string]$selected.host
    $ui.Port.Text = if ($selected) { [string]$selected.port } else { '22' }
    $ui.Username.Text = [string]$selected.username
    $ui.Auth.SelectedIndex = if ($selected.authMethod -eq 'password') { 1 } else { 0 }
    $ui.KeyFile.Text = [string]$selected.identityFile
    $ui.Secret.Clear()
    $ui.ClearSecret.IsChecked = $false
    $ui.Pinned.Text = if ($selected.fingerprint) { $selected.fingerprint } else { '' }
    $ui.GrantList.ItemsSource = if ($selected) { ,@($selected.grants) } else { $null }
    foreach ($name in 'DeleteHost','GrantHost','CheckHost','RevokeHost') { $ui[$name].IsEnabled = [bool]$selected }
}

function Refresh-Manager([string]$selectedId) {
    $snapshot = Send-ManagementRequest 'snapshot'
    $ui.HostList.ItemsSource = @($snapshot.hosts)
    $ui.HostList.SelectedItem = $snapshot.hosts | Where-Object id -eq $selectedId | Select-Object -First 1
    Show-SelectedHost
    $ui.PendingList.ItemsSource = @(
        foreach ($pending in $snapshot.pendingFingerprints) {
            $pending | Add-Member -NotePropertyName 'label' -NotePropertyValue "$($pending.name)  $($pending.fingerprint)"
            $pending
        }
    )
}

$ui.HostList.Add_SelectionChanged({ Show-SelectedHost })
$ui.Auth.Add_SelectionChanged({
    $keyMode = $ui.Auth.SelectedIndex -eq 0
    $ui.KeyFile.IsEnabled = $keyMode
    $ui.BrowseKey.IsEnabled = $keyMode
})
$ui.NewHost.Add_Click({ $ui.HostList.SelectedIndex = -1; Show-SelectedHost; $null = $ui.HostName.Focus() })
$ui.BrowseOpenSsh.Add_Click({
    Invoke-ManagerAction {
        $picker = [Microsoft.Win32.OpenFileDialog]::new()
        $picker.CheckFileExists = $true
        $picker.Title = Translate-Ui 'Select an OpenSSH configuration'
        if ($picker.ShowDialog($window) -ne $true) { return }
        $preview = Send-ManagementRequest 'inspectOpenSsh' @{ path = $picker.FileName }
        $ui.OpenSshEntries.ItemsSource = @($preview.entries)
        $ui.OpenSshEntries.SelectedIndex = if ($preview.entries.Count) { 0 } else { -1 }
        $ui.OpenSshPreview.Visibility = 'Visible'
        $ui.Status.Text = Translate-Ui 'Review the selected host before saving it.'
    }
})
$ui.OpenSshEntries.Add_SelectionChanged({
    $entry = $ui.OpenSshEntries.SelectedItem
    $ui.ApplyOpenSsh.IsEnabled = [bool]$entry
    $warnings = @($entry.warnings | ForEach-Object {
        if ($_.line) { "$($_.code) (line $($_.line))" } else { $_.code }
    })
    $ui.OpenSshWarnings.Text = if ($warnings.Count) {
        (Translate-Ui 'Check directives that are not applied: ') + ($warnings -join ', ')
    } elseif ($entry) { "$($entry.username)@$($entry.host):$($entry.port)" }
    else { Translate-Ui 'No literal host aliases were found.' }
})
$ui.ApplyOpenSsh.Add_Click({
    Invoke-ManagerAction {
        $entry = $ui.OpenSshEntries.SelectedItem
        if (-not $entry) { return }
        if ($entry.warnings.Count) {
            $choice = [Windows.MessageBox]::Show($window,
                (Translate-Ui 'The import does not apply these directives. Confirm the direct endpoint and the identity file before using the settings.'),
                (Translate-Ui 'Review OpenSSH import'), 'YesNo', 'Warning', 'No')
            if ($choice -ne 'Yes') { return }
        }
        $ui.HostList.SelectedIndex = -1
        Show-SelectedHost
        $ui.HostName.Text = $entry.alias
        $ui.Address.Text = $entry.host
        $ui.Username.Text = $entry.username
        $ui.Port.Text = [string]$entry.port
        $ui.KeyFile.Text = $entry.identityFile
        $ui.Status.Text = Translate-Ui 'Settings copied. Review the endpoint and save the host.'
    }
})
$ui.SaveHost.Add_Click({
    Invoke-ManagerAction {
        $port = 0
        if (-not [int]::TryParse($ui.Port.Text, [ref]$port)) { throw 'INVALID_HOST' }
        $parameters = @{
            name = $ui.HostName.Text; host = $ui.Address.Text; port = $port; username = $ui.Username.Text
            authMethod = [string]$ui.Auth.SelectedItem.Tag; identityFile = $ui.KeyFile.Text
            removeSecret = [bool]$ui.ClearSecret.IsChecked
        }
        if ($ui.HostList.SelectedItem) { $parameters.id = $ui.HostList.SelectedItem.id }
        if ($ui.Secret.Password.Length -gt 0) { $parameters.secret = $ui.Secret.Password }
        try {
            $saved = Send-ManagementRequest 'saveHost' $parameters
        } finally {
            $ui.Secret.Clear()
            $parameters.Remove('secret')
        }
        Refresh-Manager $saved.id
        $ui.Status.Text = Translate-Ui 'Host saved.'
    }
})
$ui.DeleteHost.Add_Click({
    Invoke-ManagerAction {
        $hostEntry = $ui.HostList.SelectedItem
        $detail = (Translate-Ui "Delete '{0}' and its project grants?") -f $hostEntry.name
        $choice = [Windows.MessageBox]::Show($window, $detail, (Translate-Ui 'Delete host'), 'YesNo', 'Warning', 'No')
        if ($choice -ne 'Yes') { return }
        $null = Send-ManagementRequest 'deleteHost' @{ hostId = $hostEntry.id }
        Refresh-Manager
        $ui.Status.Text = Translate-Ui 'Host deleted.'
    }
})
$ui.BrowseKey.Add_Click({
    $picker = [Microsoft.Win32.OpenFileDialog]::new()
    $picker.CheckFileExists = $true
    if ($picker.ShowDialog($window) -eq $true) { $ui.KeyFile.Text = $picker.FileName }
})
$ui.ChooseProject.Add_Click({
    $picker = [Windows.Forms.FolderBrowserDialog]::new()
    try {
        $picker.ShowNewFolderButton = $false
        if ($picker.ShowDialog() -eq 'OK') { $ui.ProjectRoot.Text = $picker.SelectedPath }
    } finally { $picker.Dispose() }
})
$ui.GrantHost.Add_Click({
    Invoke-ManagerAction {
        $id = $ui.HostList.SelectedItem.id
        $grant = Send-ManagementRequest 'grantHost' @{ hostId = $id; projectRoot = $ui.ProjectRoot.Text }
        $ui.ProjectRoot.Text = $grant.projectRoot
        Refresh-Manager $id
        $ui.Status.Text = Translate-Ui 'Project access granted.'
    }
})
$ui.RevokeHost.Add_Click({
    Invoke-ManagerAction {
        $id = $ui.HostList.SelectedItem.id
        $root = $ui.GrantList.SelectedItem
        if (-not $root) { $ui.Status.Text = Translate-Ui 'Select a saved project grant.'; return }
        $null = Send-ManagementRequest 'revokeHost' @{ hostId = $id; projectRoot = [string]$root }
        Refresh-Manager $id
        $ui.Status.Text = Translate-Ui 'Project access revoked.'
    }
})
$ui.CheckHost.Add_Click({
    Invoke-ManagerAction {
        $id = $ui.HostList.SelectedItem.id
        try {
            $null = Send-ManagementRequest 'checkHost' @{ hostId = $id; projectRoot = $ui.ProjectRoot.Text }
            $ui.Status.Text = Translate-Ui 'SSH authentication succeeded.'
        } finally {
            Refresh-Manager $id
        }
    }
})
$ui.ConfirmFingerprint.Add_Click({
    Invoke-ManagerAction {
        $pending = $ui.PendingList.SelectedItem
        if (-not $pending) { $ui.Status.Text = Translate-Ui 'Select a pending fingerprint.'; return }
        $details = "{0}: {1}:{2}`n{3}: {4}`n{5}: {6}" -f (Translate-Ui 'Host'), $pending.host, $pending.port,
            (Translate-Ui 'Project'), $pending.projectRoot, (Translate-Ui 'New'), $pending.fingerprint
        if ($pending.previousFingerprint) { $details += "`n{0}: {1}" -f (Translate-Ui 'Previous'), $pending.previousFingerprint }
        $details += "`n`n" + (Translate-Ui 'Confirm after comparing the new fingerprint with a trusted source.')
        if ([Windows.MessageBox]::Show($window, $details, (Translate-Ui 'Verify host identity'), 'YesNo', 'Warning', 'No') -ne 'Yes') {
            return
        }
        $null = Send-ManagementRequest 'confirmFingerprint' @{ id = $pending.id; fingerprint = $pending.fingerprint }
        Refresh-Manager $ui.HostList.SelectedItem.id
        $ui.Status.Text = Translate-Ui 'Host key trusted. Test the SSH connection again.'
    }
})
$ui.DeclineFingerprint.Add_Click({
    Invoke-ManagerAction {
        $pending = $ui.PendingList.SelectedItem
        if (-not $pending) { $ui.Status.Text = Translate-Ui 'Select a pending fingerprint.'; return }
        $null = Send-ManagementRequest 'declineFingerprint' @{ id = $pending.id }
        Refresh-Manager $ui.HostList.SelectedItem.id
        $ui.Status.Text = Translate-Ui 'Host key declined.'
    }
})
$ui.Refresh.Add_Click({ Invoke-ManagerAction { Refresh-Manager $ui.HostList.SelectedItem.id } })

try {
    Invoke-ManagerAction { Refresh-Manager }
    $null = $window.ShowDialog()
} finally {
    $process.StandardInput.Close()
    if (-not $process.WaitForExit(2000)) { $process.Kill() }
    $process.Dispose()
}
