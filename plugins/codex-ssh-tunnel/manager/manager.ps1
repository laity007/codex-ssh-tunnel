[CmdletBinding()]
param([string]$NodeExecutable, [string]$CodexExecutable)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, System.Windows.Forms

if (-not $NodeExecutable) {
    $NodeExecutable = (Get-Command node.exe -CommandType Application).Source
}
if (-not $CodexExecutable) {
    $CodexExecutable = (Get-Command codex.exe -CommandType Application -ErrorAction SilentlyContinue).Source
}
$NodeExecutable = (Resolve-Path -LiteralPath $NodeExecutable).Path
if ($CodexExecutable) { $CodexExecutable = (Resolve-Path -LiteralPath $CodexExecutable).Path }
$backend = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\core\manager-stdio.mjs')).Path
$window = [Windows.Markup.XamlReader]::Parse((Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'manager.xaml')))
$ui = @{}
foreach ($name in 'HostList','NewHost','DeleteHost','HostName','Address','Port','Username','Auth','KeyFile',
    'BrowseKey','Secret','ClearSecret','Pinned','SaveHost','ChooseProject','ProjectRoot','GrantHost','CheckHost',
    'RevokeHost','GrantList','PendingList','ConfirmFingerprint','DeclineFingerprint','Refresh','Status') {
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
            $messages[$code]
        } elseif ($code -cmatch '^[A-Z][A-Z0-9_]{3,60}$') {
            "Action failed ($code)."
        } else {
            'Action failed. Check the entered fields and make sure the manager is running.'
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
$ui.SaveHost.Add_Click({
    Invoke-ManagerAction {
        $port = 0
        if (-not [int]::TryParse($ui.Port.Text, [ref]$port)) { throw 'INVALID_HOST' }
        $parameters = @{
            name = $ui.HostName.Text; host = $ui.Address.Text; port = $port; username = $ui.Username.Text
            authMethod = [string]$ui.Auth.SelectedItem.Content; identityFile = $ui.KeyFile.Text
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
        $ui.Status.Text = 'Host saved.'
    }
})
$ui.DeleteHost.Add_Click({
    Invoke-ManagerAction {
        $hostEntry = $ui.HostList.SelectedItem
        $choice = [Windows.MessageBox]::Show($window, "Delete '$($hostEntry.name)' and its project grants?",
            'Delete host', 'YesNo', 'Warning', 'No')
        if ($choice -ne 'Yes') { return }
        $null = Send-ManagementRequest 'deleteHost' @{ hostId = $hostEntry.id }
        Refresh-Manager
        $ui.Status.Text = 'Host deleted.'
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
        $ui.Status.Text = 'Project access granted.'
    }
})
$ui.RevokeHost.Add_Click({
    Invoke-ManagerAction {
        $id = $ui.HostList.SelectedItem.id
        $root = $ui.GrantList.SelectedItem
        if (-not $root) { $ui.Status.Text = 'Select a saved project grant.'; return }
        $null = Send-ManagementRequest 'revokeHost' @{ hostId = $id; projectRoot = [string]$root }
        Refresh-Manager $id
        $ui.Status.Text = 'Project access revoked.'
    }
})
$ui.CheckHost.Add_Click({
    Invoke-ManagerAction {
        $id = $ui.HostList.SelectedItem.id
        try {
            $null = Send-ManagementRequest 'checkHost' @{ hostId = $id; projectRoot = $ui.ProjectRoot.Text }
            $ui.Status.Text = 'SSH authentication succeeded.'
        } finally {
            Refresh-Manager $id
        }
    }
})
$ui.ConfirmFingerprint.Add_Click({
    Invoke-ManagerAction {
        $pending = $ui.PendingList.SelectedItem
        if (-not $pending) { $ui.Status.Text = 'Select a pending fingerprint.'; return }
        $details = "Host: $($pending.host):$($pending.port)`nProject: $($pending.projectRoot)`nNew: $($pending.fingerprint)"
        if ($pending.previousFingerprint) { $details += "`nPrevious: $($pending.previousFingerprint)" }
        $details += "`n`nConfirm after comparing the new fingerprint with a trusted source."
        if ([Windows.MessageBox]::Show($window, $details, 'Verify host identity', 'YesNo', 'Warning', 'No') -ne 'Yes') {
            return
        }
        $null = Send-ManagementRequest 'confirmFingerprint' @{ id = $pending.id; fingerprint = $pending.fingerprint }
        Refresh-Manager $ui.HostList.SelectedItem.id
        $ui.Status.Text = 'Host key trusted. Test the SSH connection again.'
    }
})
$ui.DeclineFingerprint.Add_Click({
    Invoke-ManagerAction {
        $pending = $ui.PendingList.SelectedItem
        if (-not $pending) { $ui.Status.Text = 'Select a pending fingerprint.'; return }
        $null = Send-ManagementRequest 'declineFingerprint' @{ id = $pending.id }
        Refresh-Manager $ui.HostList.SelectedItem.id
        $ui.Status.Text = 'Host key declined.'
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
