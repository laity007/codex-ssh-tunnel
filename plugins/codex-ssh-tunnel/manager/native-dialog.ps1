[CmdletBinding()]
param([string]$Language = 'auto')

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, System.Windows.Forms

$utf8 = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

$rawLine = [Console]::In.ReadLine()
if ([string]::IsNullOrWhiteSpace($rawLine)) {
    [Console]::Out.WriteLine('{"errorCode":"NATIVE_MANAGER_INVALID_REQUEST"}')
    exit 1
}
$request = $rawLine | ConvertFrom-Json

$effectiveLang = if ($request.PSObject.Properties['language'] -and $request.language) { [string]$request.language } else { $Language }
$useZh = $effectiveLang -eq 'zh-CN' -or $effectiveLang -eq 'zh' -or
    ($effectiveLang -eq 'auto' -and [Globalization.CultureInfo]::CurrentUICulture.Name -like 'zh*')

$translations = @{}
if ($useZh) {
    $localePath = Join-Path $PSScriptRoot 'zh-CN.json'
    if (Test-Path -LiteralPath $localePath) {
        $locale = Get-Content -Raw -Encoding UTF8 -LiteralPath $localePath | ConvertFrom-Json
        foreach ($entry in $locale.PSObject.Properties) {
            $translations[$entry.Name] = [string]$entry.Value
        }
    }
}

function T([string]$key, [object[]]$fmt = @()) {
    $template = if ($translations.ContainsKey($key)) { $translations[$key] } else { $key }
    if ($fmt -and $fmt.Count -gt 0) { return [string]::Format($template, $fmt) }
    return $template
}

function StrVal($value, [string]$fallback = '') {
    if ($null -ne $value -and ([string]$value).Length -gt 0) { return [string]$value }
    return $fallback
}

function ErrCode($errRecord, [string]$fallback = 'MANAGEMENT_REQUEST_FAILED') {
    if ($errRecord -and $errRecord.Exception -and $errRecord.Exception.Data['Code']) {
        return [string]$errRecord.Exception.Data['Code']
    }
    return $fallback
}

$start = [Diagnostics.ProcessStartInfo]::new()
$start.FileName = [string]$request.nodeExecutable
$start.Arguments = '"' + [string]$request.managerStdioPath + '"'
if ($request.codexExecutable) { $start.Arguments += ' "' + [string]$request.codexExecutable + '"' }
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$start.StandardOutputEncoding = $utf8
$process = [Diagnostics.Process]::Start($start)

function Send-Req([string]$method, [hashtable]$parameters = @{}, [switch]$GuardProject) {
    $payload = @{}
    foreach ($k in $parameters.Keys) { $payload[$k] = $parameters[$k] }
    if ($GuardProject -and $request.projectRoot -and $request.threadId) {
        $payload['expectedProjectRoot'] = [string]$request.projectRoot
        $payload['threadId'] = [string]$request.threadId
        if ($request.codexExecutable) { $payload['codexExecutable'] = [string]$request.codexExecutable }
    }
    $json = ConvertTo-Json -InputObject @{ method = $method; params = $payload } -Depth 10 -Compress
    $bytes = $utf8.GetBytes($json + "`n")
    $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $process.StandardInput.BaseStream.Flush()
    $reply = $process.StandardOutput.ReadLine()
    if (-not $reply) { throw [InvalidOperationException]::new('MANAGEMENT_PROCESS_CLOSED') }
    $parsed = $reply | ConvertFrom-Json
    if (-not $parsed.ok) {
        $ex = [InvalidOperationException]::new([string]$parsed.code)
        $ex.Data['Code'] = [string]$parsed.code
        throw $ex
    }
    return $parsed.result
}

function Format-ErrorCode([string]$code) {
    switch ($code) {
        'GRANT_CONFLICT' { return T 'Conflict detected: data changed in another view. Refresh and retry.' }
        'HOST_CONFLICT' { return T 'Conflict detected: data changed in another view. Refresh and retry.' }
        'HOST_PROJECT_CHANGED' { return T 'Active Codex chat switched to another project. Action aborted safely.' }
        'HOST_KEY_UNCONFIRMED' { return T 'Review the new host fingerprint below, then test again.' }
        'HOST_KEY_CHANGED' { return T 'The host key changed. Verify the new fingerprint independently before trusting it.' }
        'SSH_IDENTITY_FILE_UNAVAILABLE' { return T 'Check that the selected private key file exists and is readable.' }
        'SSH_AUTHENTICATION_FAILED' { return T 'The host rejected the selected credential.' }
        'SECRET_UNAVAILABLE' { return T 'The saved credential is unavailable. Re-enter it and save the host.' }
        'INVALID_HOST' { return T 'Enter a name, address, SSH user, and a valid port.' }
        'INVALID_IDENTITY_FILE' { return T 'Choose an absolute private key file path.' }
        'INVALID_SECRET_INPUT' { return T 'Enter a new credential or clear the saved one.' }
        'SSH_CONNECTION_TIMEOUT' { return T 'The SSH handshake timed out.' }
        'FINGERPRINT_CHALLENGE_UNAVAILABLE' { return T 'The fingerprint request changed or expired. Test the connection again.' }
        default { return T 'Action failed ({0}).' @($code) }
    }
}

$outputResult = @{ status = 'CANCELLED' }

function New-DialogWindow([string]$titleText, [int]$width = 560, [int]$minHeight = 300) {
    $win = [Windows.Window]::new()
    $win.Title = $titleText
    $win.Width = $width
    $win.SizeToContent = 'Height'
    $win.MinHeight = $minHeight
    $win.MaxHeight = 760
    $win.WindowStartupLocation = 'CenterScreen'
    $win.ResizeMode = 'CanResizeWithGrip'
    $win.Topmost = $true
    $win.ShowInTaskbar = $true
    $win.Background = [Windows.Media.Brushes]::White
    return $win
}

function Add-Text([Windows.Controls.Panel]$parent, [string]$text, [switch]$Bold, [switch]$Muted, [double]$Size = 13, [string]$Color = '') {
    $tb = [Windows.Controls.TextBlock]::new()
    $tb.Text = $text
    $tb.TextWrapping = 'Wrap'
    $tb.FontSize = $Size
    $tb.Margin = [Windows.Thickness]::new(0, 0, 0, 6)
    if ($Bold) { $tb.FontWeight = 'SemiBold' }
    if ($Color) {
        $tb.Foreground = [Windows.Media.BrushConverter]::new().ConvertFromString($Color)
    } elseif ($Muted) {
        $tb.Foreground = [Windows.Media.BrushConverter]::new().ConvertFromString('#4B5563')
    }
    $null = $parent.Children.Add($tb)
    return $tb
}

function Add-Row([Windows.Controls.Grid]$grid, [int]$row, [string]$labelText, [Windows.UIElement]$control) {
    $rd = [Windows.Controls.RowDefinition]::new()
    $rd.Height = [Windows.GridLength]::Auto
    $null = $grid.RowDefinitions.Add($rd)
    $lbl = [Windows.Controls.TextBlock]::new()
    $lbl.Text = $labelText
    $lbl.VerticalAlignment = 'Center'
    $lbl.Margin = [Windows.Thickness]::new(0, 4, 12, 6)
    [Windows.Controls.Grid]::SetRow($lbl, $row)
    [Windows.Controls.Grid]::SetColumn($lbl, 0)
    $null = $grid.Children.Add($lbl)
    if ($control -is [Windows.FrameworkElement]) {
        $control.Margin = [Windows.Thickness]::new(0, 4, 0, 6)
    }
    [Windows.Controls.Grid]::SetRow($control, $row)
    [Windows.Controls.Grid]::SetColumn($control, 1)
    $null = $grid.Children.Add($control)
}

function Add-ButtonBar([Windows.Controls.Panel]$parent, [string]$okLabel, [string]$cancelLabel, [switch]$Danger) {
    $bar = [Windows.Controls.StackPanel]::new()
    $bar.Orientation = 'Horizontal'
    $bar.HorizontalAlignment = 'Right'
    $bar.Margin = [Windows.Thickness]::new(0, 14, 0, 0)
    $cancelBtn = [Windows.Controls.Button]::new()
    $cancelBtn.Content = $cancelLabel
    $cancelBtn.IsCancel = $true
    $cancelBtn.Padding = [Windows.Thickness]::new(14, 6, 14, 6)
    $cancelBtn.Margin = [Windows.Thickness]::new(0, 0, 8, 0)
    $cancelBtn.MinWidth = 84
    $okBtn = [Windows.Controls.Button]::new()
    $okBtn.Content = $okLabel
    $okBtn.IsDefault = $true
    $okBtn.Padding = [Windows.Thickness]::new(16, 6, 16, 6)
    $okBtn.MinWidth = 110
    if ($Danger) {
        $okBtn.Background = [Windows.Media.BrushConverter]::new().ConvertFromString('#B91C1C')
        $okBtn.Foreground = [Windows.Media.Brushes]::White
    } else {
        $okBtn.Background = [Windows.Media.BrushConverter]::new().ConvertFromString('#0F6CBD')
        $okBtn.Foreground = [Windows.Media.Brushes]::White
    }
    $null = $bar.Children.Add($cancelBtn)
    $null = $bar.Children.Add($okBtn)
    $null = $parent.Children.Add($bar)
    return @{ Bar = $bar; Ok = $okBtn; Cancel = $cancelBtn }
}

$ui = @{}
$window = $null

try {
    switch ([string]$request.action) {
        'save_grants' {
            $window = New-DialogWindow (T 'Confirm Project Host Access') 540 280
            $rootPanel = [Windows.Controls.StackPanel]::new()
            $rootPanel.Margin = [Windows.Thickness]::new(18)
            $null = Add-Text $rootPanel ("{0}: {1}" -f (T 'Project'), $request.projectName) -Bold -Size 15
            $null = Add-Text $rootPanel ([string]$request.projectRoot) -Muted -Size 12
            if ($request.grantHosts -and $request.grantHosts.Count -gt 0) {
                $null = Add-Text $rootPanel (T 'Hosts to grant:') -Bold
                foreach ($h in $request.grantHosts) {
                    $null = Add-Text $rootPanel ("  + {0} ({1}@{2}:{3})" -f $h.name, $h.username, $h.host, $h.port) -Color '#166534'
                }
            }
            if ($request.revokeHosts -and $request.revokeHosts.Count -gt 0) {
                $null = Add-Text $rootPanel (T 'Hosts to revoke:') -Bold
                foreach ($h in $request.revokeHosts) {
                    $null = Add-Text $rootPanel ("  - {0} ({1}@{2}:{3})" -f $h.name, $h.username, $h.host, $h.port) -Color '#B91C1C'
                }
            }
            if ([int]$request.activeSessionCountToClose -gt 0) {
                $null = Add-Text $rootPanel (T 'Revoking access will close {0} active session(s) and stop ongoing transfers in this project.' @($request.activeSessionCountToClose)) -Color '#9A3412' -Bold
            }
            $ui.Status = Add-Text $rootPanel '' -Color '#B91C1C'
            $btns = Add-ButtonBar $rootPanel (T 'Confirm & Save') (T 'Cancel')
            $ui.Confirm = $btns.Ok
            $ui.Cancel = $btns.Cancel
            $ui.Confirm.Add_Click({
                try {
                    $params = @{
                        projectRoot = [string]$request.projectRoot
                        grantHostIds = @($request.grantHostIds)
                        revokeHostIds = @($request.revokeHostIds)
                    }
                    if ($request.expectedGrantToken) { $params['expectedGrantToken'] = [string]$request.expectedGrantToken }
                    if ($request.expectedHostVersions) { $params['expectedHostVersions'] = $request.expectedHostVersions }
                    $res = Send-Req 'applyProjectGrants' $params -GuardProject
                    $script:outputResult = @{ status = 'COMMITTED'; result = $res }
                    $window.DialogResult = $true
                    $window.Close()
                } catch {
                    $code = ErrCode $_
                    $ui.Status.Text = Format-ErrorCode $code
                    $script:outputResult = @{ status = $code }
                }
            })
            $window.Content = $rootPanel
        }
        'edit_host' {
            $isEdit = ($request.mode -eq 'edit')
            $h = $request.host
            $window = New-DialogWindow $(if ($isEdit) { T 'Edit SSH Host' } else { T 'Create SSH Host' }) 580 420
            $rootPanel = [Windows.Controls.StackPanel]::new()
            $rootPanel.Margin = [Windows.Thickness]::new(18)
            $null = Add-Text $rootPanel ("{0}: {1}" -f (T 'Project'), $request.projectName) -Bold -Size 14
            $null = Add-Text $rootPanel ([string]$request.projectRoot) -Muted -Size 12
            if ($isEdit) {
                $null = Add-Text $rootPanel (T 'Impact warning: {0} project grant(s) and {1} active session(s) reference this host. Changing endpoint, auth method, or key resets the trusted fingerprint.' @([int]$h.grantsCount, [int]$request.activeSessionsCount)) -Color '#9A3412'
            }
            $grid = [Windows.Controls.Grid]::new()
            $c1 = [Windows.Controls.ColumnDefinition]::new(); $c1.Width = [Windows.GridLength]::new(150)
            $c2 = [Windows.Controls.ColumnDefinition]::new(); $c2.Width = [Windows.GridLength]::new(1, 'Star')
            $null = $grid.ColumnDefinitions.Add($c1); $null = $grid.ColumnDefinitions.Add($c2)

            $ui.HostName = [Windows.Controls.TextBox]::new(); $ui.HostName.Text = StrVal $h.name
            $ui.Address = [Windows.Controls.TextBox]::new(); $ui.Address.Text = StrVal $h.host
            $ui.Port = [Windows.Controls.TextBox]::new(); $ui.Port.Text = StrVal $h.port '22'
            $ui.Username = [Windows.Controls.TextBox]::new(); $ui.Username.Text = StrVal $h.username
            $ui.Auth = [Windows.Controls.ComboBox]::new()
            $keyItem = [Windows.Controls.ComboBoxItem]::new(); $keyItem.Content = T 'Key file'; $keyItem.Tag = 'key'
            $pwdItem = [Windows.Controls.ComboBoxItem]::new(); $pwdItem.Content = T 'Password'; $pwdItem.Tag = 'password'
            $null = $ui.Auth.Items.Add($keyItem); $null = $ui.Auth.Items.Add($pwdItem)
            $ui.Auth.SelectedIndex = if ($h.authMethod -eq 'password') { 1 } else { 0 }

            $keyPanel = [Windows.Controls.DockPanel]::new()
            $ui.BrowseKey = [Windows.Controls.Button]::new(); $ui.BrowseKey.Content = T 'Browse'; $ui.BrowseKey.Padding = [Windows.Thickness]::new(10, 3, 10, 3)
            $ui.BrowseKey.Margin = [Windows.Thickness]::new(6, 0, 0, 0)
            [Windows.Controls.DockPanel]::SetDock($ui.BrowseKey, 'Right')
            $ui.KeyFile = [Windows.Controls.TextBox]::new(); $ui.KeyFile.Text = StrVal $h.identityFile
            $null = $keyPanel.Children.Add($ui.BrowseKey); $null = $keyPanel.Children.Add($ui.KeyFile)

            $ui.Secret = [Windows.Controls.PasswordBox]::new()
            $ui.ClearSecret = [Windows.Controls.CheckBox]::new()
            $ui.ClearSecret.Content = T 'Clear the saved password or passphrase'

            Add-Row $grid 0 (T 'Name') $ui.HostName
            Add-Row $grid 1 (T 'Address') $ui.Address
            Add-Row $grid 2 (T 'Port') $ui.Port
            Add-Row $grid 3 (T 'SSH user') $ui.Username
            Add-Row $grid 4 (T 'Authentication') $ui.Auth
            Add-Row $grid 5 (T 'Private key file') $keyPanel
            Add-Row $grid 6 (T 'Password or key passphrase') $ui.Secret
            Add-Row $grid 7 '' $ui.ClearSecret
            $null = $rootPanel.Children.Add($grid)
            if ($h.hasSecret) { $null = Add-Text $rootPanel (T 'Saved credential exists; leave blank to keep it.') -Muted -Size 12 }

            $ui.GrantCurrent = $null
            if (-not $isEdit -and $request.projectRoot) {
                $ui.GrantCurrent = [Windows.Controls.CheckBox]::new()
                $ui.GrantCurrent.Content = "{0} ({1})" -f (T 'Also grant access to current project'), $request.projectName
                $ui.GrantCurrent.Margin = [Windows.Thickness]::new(0, 6, 0, 0)
                $null = $rootPanel.Children.Add($ui.GrantCurrent)
            }
            $ui.Status = Add-Text $rootPanel '' -Color '#B91C1C'
            $btns = Add-ButtonBar $rootPanel (T 'Save host') (T 'Cancel')
            $ui.Confirm = $btns.Ok; $ui.Cancel = $btns.Cancel

            $syncAuth = {
                $isKey = ($ui.Auth.SelectedItem.Tag -eq 'key')
                $ui.KeyFile.IsEnabled = $isKey
                $ui.BrowseKey.IsEnabled = $isKey
            }
            $ui.Auth.Add_SelectionChanged($syncAuth)
            & $syncAuth

            $ui.BrowseKey.Add_Click({
                $dlg = [System.Windows.Forms.OpenFileDialog]::new()
                $dlg.Title = T 'Private key file'
                if ($dlg.ShowDialog() -eq 'OK') { $ui.KeyFile.Text = $dlg.FileName }
            })
            $ui.Confirm.Add_Click({
                $portValue = 0
                if (-not [int]::TryParse($ui.Port.Text, [ref]$portValue)) {
                    $ui.Status.Text = Format-ErrorCode 'INVALID_HOST'; return
                }
                try {
                    $params = @{
                        name = $ui.HostName.Text
                        host = $ui.Address.Text
                        port = $portValue
                        username = $ui.Username.Text
                        authMethod = [string]$ui.Auth.SelectedItem.Tag
                        identityFile = $ui.KeyFile.Text
                    }
                    if ($isEdit) {
                        $params['id'] = [string]$h.id
                        if ($null -ne $request.expectedEndpointVersion) {
                            $params['expectedEndpointVersion'] = [int]$request.expectedEndpointVersion
                        }
                    }
                    if ($ui.ClearSecret.IsChecked) { $params['removeSecret'] = $true }
                    elseif ($ui.Secret.Password.Length -gt 0) { $params['secret'] = $ui.Secret.Password }
                    $saved = Send-Req 'saveHost' $params -GuardProject
                    $granted = $false
                    if (-not $isEdit -and $ui.GrantCurrent -and $ui.GrantCurrent.IsChecked) {
                        $null = Send-Req 'grantHost' @{ hostId = [string]$saved.id; projectRoot = [string]$request.projectRoot } -GuardProject
                        $granted = $true
                    }
                    $script:outputResult = @{ status = 'COMMITTED'; hostId = [string]$saved.id; grantedCurrentProject = $granted }
                    $window.DialogResult = $true
                    $window.Close()
                } catch {
                    $code = ErrCode $_
                    $ui.Status.Text = Format-ErrorCode $code
                    $script:outputResult = @{ status = $code }
                }
            })
            $window.Content = $rootPanel
        }
        'delete_host' {
            $h = $request.host
            $window = New-DialogWindow (T 'Delete SSH Host') 520 230
            $rootPanel = [Windows.Controls.StackPanel]::new()
            $rootPanel.Margin = [Windows.Thickness]::new(18)
            $null = Add-Text $rootPanel ("{0}: {1}" -f (T 'Project'), $request.projectName) -Bold -Size 14
            $null = Add-Text $rootPanel (T "Delete '{0}' ({1}:{2})? This will permanently revoke {3} project grant(s) and close {4} active session(s)." @($h.name, $h.host, [int]$h.port, [int]$h.grantsCount, [int]$request.activeSessionsCount)) -Color '#B91C1C'
            $ui.Status = Add-Text $rootPanel '' -Color '#B91C1C'
            $btns = Add-ButtonBar $rootPanel (T 'Confirm Delete') (T 'Cancel') -Danger
            $ui.Confirm = $btns.Ok; $ui.Cancel = $btns.Cancel
            $ui.Confirm.Add_Click({
                try {
                    $res = Send-Req 'deleteHost' @{ hostId = [string]$h.id } -GuardProject
                    $script:outputResult = @{ status = 'COMMITTED'; deleted = [bool]$res.deleted; hostId = [string]$h.id }
                    $window.DialogResult = $true
                    $window.Close()
                } catch {
                    $code = ErrCode $_
                    $ui.Status.Text = Format-ErrorCode $code
                    $script:outputResult = @{ status = $code }
                }
            })
            $window.Content = $rootPanel
        }
        'import_openssh' {
            $window = New-DialogWindow (T 'Import OpenSSH Hosts') 620 460
            $rootPanel = [Windows.Controls.StackPanel]::new()
            $rootPanel.Margin = [Windows.Thickness]::new(18)
            $null = Add-Text $rootPanel ("{0}: {1}" -f (T 'Project'), $request.projectName) -Bold -Size 14
            $pathBar = [Windows.Controls.DockPanel]::new()
            $pathBar.Margin = [Windows.Thickness]::new(0, 4, 0, 8)
            $ui.BrowseConfig = [Windows.Controls.Button]::new(); $ui.BrowseConfig.Content = T 'Browse'; $ui.BrowseConfig.Margin = [Windows.Thickness]::new(6, 0, 0, 0); $ui.BrowseConfig.Padding = [Windows.Thickness]::new(10, 4, 10, 4)
            $ui.ReloadConfig = [Windows.Controls.Button]::new(); $ui.ReloadConfig.Content = T 'Reload'; $ui.ReloadConfig.Margin = [Windows.Thickness]::new(6, 0, 0, 0); $ui.ReloadConfig.Padding = [Windows.Thickness]::new(10, 4, 10, 4)
            [Windows.Controls.DockPanel]::SetDock($ui.BrowseConfig, 'Right')
            [Windows.Controls.DockPanel]::SetDock($ui.ReloadConfig, 'Right')
            $ui.ConfigPath = [Windows.Controls.TextBox]::new(); $ui.ConfigPath.Text = StrVal $request.openSshPath
            $null = $pathBar.Children.Add($ui.BrowseConfig); $null = $pathBar.Children.Add($ui.ReloadConfig); $null = $pathBar.Children.Add($ui.ConfigPath)
            $null = $rootPanel.Children.Add($pathBar)

            $scroll = [Windows.Controls.ScrollViewer]::new(); $scroll.MaxHeight = 250; $scroll.VerticalScrollBarVisibility = 'Auto'
            $ui.EntriesPanel = [Windows.Controls.StackPanel]::new()
            $scroll.Content = $ui.EntriesPanel
            $null = $rootPanel.Children.Add($scroll)

            $ui.GrantImported = [Windows.Controls.CheckBox]::new()
            $ui.GrantImported.Content = "{0} ({1})" -f (T 'Also grant imported hosts to current project'), $request.projectName
            $ui.GrantImported.Margin = [Windows.Thickness]::new(0, 10, 0, 0)
            $null = $rootPanel.Children.Add($ui.GrantImported)
            $ui.Status = Add-Text $rootPanel '' -Color '#B91C1C'

            $script:checkItems = @()
            function Render-Entries($entries) {
                $ui.EntriesPanel.Children.Clear()
                $script:checkItems = @()
                if (-not $entries -or $entries.Count -eq 0) {
                    $null = Add-Text $ui.EntriesPanel (T 'No literal host aliases were found.') -Muted
                    return
                }
                foreach ($entry in $entries) {
                    $cb = [Windows.Controls.CheckBox]::new()
                    $warnText = if ($entry.collision) {
                        " [" + (T 'Already saved') + "]"
                    } elseif ($entry.warnings -and $entry.warnings.Count -gt 0) {
                        " [" + ((@($entry.warnings) | ForEach-Object { $_.code }) -join ',') + "]"
                    } else { '' }
                    $authHint = if ($entry.identityFile) { $entry.identityFile } else { '(password)' }
                    $cb.Content = "{0} - {1}@{2}:{3} ({4}){5}" -f $entry.name, $entry.username, $entry.host, $entry.port, $authHint, $warnText
                    $cb.IsChecked = (-not $entry.collision) -and [bool]$entry.identityFile
                    $cb.Margin = [Windows.Thickness]::new(0, 3, 0, 3)
                    $null = $ui.EntriesPanel.Children.Add($cb)
                    $script:checkItems += @{ CheckBox = $cb; Entry = $entry }
                }
            }
            Render-Entries $request.entries

            $ui.BrowseConfig.Add_Click({
                $dlg = [System.Windows.Forms.OpenFileDialog]::new()
                $dlg.Title = T 'Select an OpenSSH configuration'
                if ($dlg.ShowDialog() -eq 'OK') {
                    $ui.ConfigPath.Text = $dlg.FileName
                    $ui.ReloadConfig.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
                }
            })
            $ui.ReloadConfig.Add_Click({
                try {
                    $res = Send-Req 'inspectOpenSsh' @{ path = $ui.ConfigPath.Text }
                    Render-Entries $res.entries
                    $ui.Status.Text = ''
                } catch {
                    $code = ErrCode $_
                    $ui.Status.Text = Format-ErrorCode $code
                }
            })

            $btns = Add-ButtonBar $rootPanel (T 'Import Selected') (T 'Cancel')
            $ui.Confirm = $btns.Ok; $ui.Cancel = $btns.Cancel
            $ui.Confirm.Add_Click({
                $selected = @($script:checkItems | Where-Object { $_.CheckBox.IsChecked })
                if ($selected.Count -eq 0) { $ui.Status.Text = T 'Select at least one host to import.'; return }
                $importedIds = @()
                try {
                    foreach ($item in $selected) {
                        $e = $item.Entry
                        $authMethod = if ($e.identityFile) { 'key' } else { 'password' }
                        $saved = Send-Req 'saveHost' @{
                            name = [string]$e.name; host = [string]$e.host; port = [int]$e.port; username = [string]$e.username
                            authMethod = $authMethod; identityFile = StrVal $e.identityFile
                        } -GuardProject
                        $importedIds += [string]$saved.id
                        if ($ui.GrantImported.IsChecked) {
                            $null = Send-Req 'grantHost' @{ hostId = [string]$saved.id; projectRoot = [string]$request.projectRoot } -GuardProject
                        }
                    }
                    $script:outputResult = @{ status = 'COMMITTED'; importedIds = $importedIds; grantedCurrentProject = [bool]$ui.GrantImported.IsChecked }
                    $window.DialogResult = $true
                    $window.Close()
                } catch {
                    $code = ErrCode $_
                    $ui.Status.Text = Format-ErrorCode $code
                    $script:outputResult = @{ status = $code }
                }
            })
            $window.Content = $rootPanel
        }
        'test_host' {
            $h = $request.host
            $window = New-DialogWindow (T 'Test SSH Connection (Host Library)') 560 320
            $rootPanel = [Windows.Controls.StackPanel]::new()
            $rootPanel.Margin = [Windows.Thickness]::new(18)
            $null = Add-Text $rootPanel ("{0} ({1}@{2}:{3})" -f $h.name, $h.username, $h.host, [int]$h.port) -Bold -Size 15
            $null = Add-Text $rootPanel (T 'Zero-grant test mode: no project grant or shared session is created.') -Muted -Size 12
            $ui.TestSummary = Add-Text $rootPanel (T 'Testing SSH handshake and authentication...')
            $ui.ChallengeBox = [Windows.Controls.Border]::new()
            $ui.ChallengeBox.BorderThickness = [Windows.Thickness]::new(1)
            $ui.ChallengeBox.BorderBrush = [Windows.Media.BrushConverter]::new().ConvertFromString('#D97706')
            $ui.ChallengeBox.Padding = [Windows.Thickness]::new(10)
            $ui.ChallengeBox.Margin = [Windows.Thickness]::new(0, 6, 0, 6)
            $ui.ChallengeBox.Visibility = 'Collapsed'
            $challengePanel = [Windows.Controls.StackPanel]::new()
            $ui.ChallengeTitle = Add-Text $challengePanel '' -Bold -Color '#92400E'
            $ui.NewFingerprint = Add-Text $challengePanel ''
            $ui.OldFingerprint = Add-Text $challengePanel '' -Muted
            $ui.ChallengeBox.Child = $challengePanel
            $null = $rootPanel.Children.Add($ui.ChallengeBox)
            $ui.Status = Add-Text $rootPanel '' -Color '#B91C1C'

            $bar = [Windows.Controls.StackPanel]::new(); $bar.Orientation = 'Horizontal'; $bar.HorizontalAlignment = 'Right'; $bar.Margin = [Windows.Thickness]::new(0, 12, 0, 0)
            $ui.Decline = [Windows.Controls.Button]::new(); $ui.Decline.Content = T 'Decline'; $ui.Decline.Padding = [Windows.Thickness]::new(12, 6, 12, 6); $ui.Decline.Margin = [Windows.Thickness]::new(0, 0, 8, 0); $ui.Decline.Visibility = 'Collapsed'
            $ui.TrustAndTest = [Windows.Controls.Button]::new(); $ui.TrustAndTest.Content = T 'Trust Fingerprint & Re-test Login'; $ui.TrustAndTest.Padding = [Windows.Thickness]::new(14, 6, 14, 6); $ui.TrustAndTest.Margin = [Windows.Thickness]::new(0, 0, 8, 0); $ui.TrustAndTest.Visibility = 'Collapsed'
            $ui.TrustAndTest.Background = [Windows.Media.BrushConverter]::new().ConvertFromString('#0F6CBD'); $ui.TrustAndTest.Foreground = [Windows.Media.Brushes]::White
            $ui.Retest = [Windows.Controls.Button]::new(); $ui.Retest.Content = T 'Retest'; $ui.Retest.Padding = [Windows.Thickness]::new(12, 6, 12, 6); $ui.Retest.Margin = [Windows.Thickness]::new(0, 0, 8, 0)
            $ui.CloseBtn = [Windows.Controls.Button]::new(); $ui.CloseBtn.Content = T 'Close'; $ui.CloseBtn.IsCancel = $true; $ui.CloseBtn.Padding = [Windows.Thickness]::new(14, 6, 14, 6)
            $null = $bar.Children.Add($ui.Decline); $null = $bar.Children.Add($ui.TrustAndTest); $null = $bar.Children.Add($ui.Retest); $null = $bar.Children.Add($ui.CloseBtn)
            $null = $rootPanel.Children.Add($bar)

            $script:pendingChallenge = $null
            function Run-TestHandshake {
                $ui.Status.Text = ''
                $ui.ChallengeBox.Visibility = 'Collapsed'
                $ui.TrustAndTest.Visibility = 'Collapsed'
                $ui.Decline.Visibility = 'Collapsed'
                try {
                    $res = Send-Req 'testHostConnection' @{ hostId = [string]$h.id; requestKey = [string]$request.projectRoot } -GuardProject
                    if ($res.status -eq 'CONNECTED') {
                        $ui.TestSummary.Text = T 'SSH authentication succeeded (0 grants created, 0 shared sessions left).'
                        $ui.TestSummary.Foreground = [Windows.Media.BrushConverter]::new().ConvertFromString('#166534')
                        $script:outputResult = @{ status = 'CONNECTED'; hostId = [string]$h.id }
                    } elseif ($res.status -eq 'HOST_KEY_UNCONFIRMED' -or $res.status -eq 'HOST_KEY_CHANGED') {
                        $script:pendingChallenge = $res.challenge
                        $ui.ChallengeTitle.Text = if ($res.status -eq 'HOST_KEY_CHANGED') { T 'Review Changed Host Fingerprint' } else { T 'Review New Host Fingerprint' }
                        $ui.NewFingerprint.Text = "{0}: {1}" -f (T 'New'), $res.challenge.fingerprint
                        $ui.OldFingerprint.Text = if ($res.challenge.previousFingerprint) { "{0}: {1}" -f (T 'Previous'), $res.challenge.previousFingerprint } else { '' }
                        $ui.TestSummary.Text = T 'Confirm after comparing the new fingerprint with a trusted source.'
                        $ui.ChallengeBox.Visibility = 'Visible'
                        $ui.TrustAndTest.Visibility = 'Visible'
                        $ui.Decline.Visibility = 'Visible'
                    }
                } catch {
                    $code = ErrCode $_
                    $ui.Status.Text = Format-ErrorCode $code
                    $script:outputResult = @{ status = $code; hostId = [string]$h.id }
                }
            }
            $ui.TrustAndTest.Add_Click({
                if (-not $script:pendingChallenge) { return }
                try {
                    $c = $script:pendingChallenge
                    $null = Send-Req 'confirmManagedFingerprint' @{
                        id = [string]$c.id; hostId = [string]$c.hostId
                        endpointVersion = [int]$c.endpointVersion; fingerprint = [string]$c.fingerprint
                        requestKey = [string]$request.projectRoot; retest = $true
                    } -GuardProject
                    $script:pendingChallenge = $null
                    $ui.ChallengeBox.Visibility = 'Collapsed'
                    $ui.TrustAndTest.Visibility = 'Collapsed'
                    $ui.Decline.Visibility = 'Collapsed'
                    $ui.TestSummary.Text = T 'SSH authentication succeeded (0 grants created, 0 shared sessions left).'
                    $ui.TestSummary.Foreground = [Windows.Media.BrushConverter]::new().ConvertFromString('#166534')
                    $script:outputResult = @{ status = 'CONNECTED'; trusted = $true; hostId = [string]$h.id; fingerprint = [string]$c.fingerprint }
                } catch {
                    $code = ErrCode $_
                    $ui.Status.Text = Format-ErrorCode $code
                    $script:outputResult = @{ status = $code }
                }
            })
            $ui.Decline.Add_Click({
                if (-not $script:pendingChallenge) { return }
                $null = Send-Req 'declineManagedFingerprint' @{ id = [string]$script:pendingChallenge.id }
                $script:pendingChallenge = $null
                $script:outputResult = @{ status = 'DECLINED'; hostId = [string]$h.id }
                $window.Close()
            })
            $ui.Retest.Add_Click({ Run-TestHandshake })
            $window.Add_ContentRendered({ Run-TestHandshake })
            $window.Content = $rootPanel
        }
        'review_fingerprint' {
            $c = $request.challenge
            $window = New-DialogWindow (T 'Verify host identity') 560 280
            $rootPanel = [Windows.Controls.StackPanel]::new()
            $rootPanel.Margin = [Windows.Thickness]::new(18)
            $null = Add-Text $rootPanel ("{0}: {1}" -f (T 'Project'), $request.projectName) -Bold -Size 14
            $null = Add-Text $rootPanel ("{0}: {1}:{2}" -f (T 'Host'), $c.host, [int]$c.port) -Bold
            $null = Add-Text $rootPanel ("{0}: {1}" -f (T 'New'), $c.fingerprint)
            if ($c.previousFingerprint) {
                $null = Add-Text $rootPanel ("{0}: {1}" -f (T 'Previous'), $c.previousFingerprint) -Muted
            }
            $null = Add-Text $rootPanel (T 'Confirm after comparing the new fingerprint with a trusted source.') -Color '#92400E'
            $ui.Status = Add-Text $rootPanel '' -Color '#B91C1C'
            $bar = [Windows.Controls.StackPanel]::new(); $bar.Orientation = 'Horizontal'; $bar.HorizontalAlignment = 'Right'; $bar.Margin = [Windows.Thickness]::new(0, 14, 0, 0)
            $ui.Cancel = [Windows.Controls.Button]::new(); $ui.Cancel.Content = T 'Cancel'; $ui.Cancel.IsCancel = $true; $ui.Cancel.Padding = [Windows.Thickness]::new(12, 6, 12, 6); $ui.Cancel.Margin = [Windows.Thickness]::new(0, 0, 8, 0)
            $ui.Decline = [Windows.Controls.Button]::new(); $ui.Decline.Content = T 'Decline'; $ui.Decline.Padding = [Windows.Thickness]::new(12, 6, 12, 6); $ui.Decline.Margin = [Windows.Thickness]::new(0, 0, 8, 0)
            $ui.Confirm = [Windows.Controls.Button]::new(); $ui.Confirm.Content = T 'Trust Fingerprint'; $ui.Confirm.IsDefault = $true; $ui.Confirm.Padding = [Windows.Thickness]::new(14, 6, 14, 6)
            $ui.Confirm.Background = [Windows.Media.BrushConverter]::new().ConvertFromString('#0F6CBD'); $ui.Confirm.Foreground = [Windows.Media.Brushes]::White
            $null = $bar.Children.Add($ui.Cancel); $null = $bar.Children.Add($ui.Decline); $null = $bar.Children.Add($ui.Confirm)
            $null = $rootPanel.Children.Add($bar)
            $ui.Confirm.Add_Click({
                try {
                    $null = Send-Req 'confirmFingerprint' @{ id = [string]$c.id; fingerprint = [string]$c.fingerprint } -GuardProject
                    $script:outputResult = @{ status = 'TRUSTED'; challengeId = [string]$c.id }
                    $window.DialogResult = $true
                    $window.Close()
                } catch {
                    $code = ErrCode $_
                    $ui.Status.Text = Format-ErrorCode $code
                    $script:outputResult = @{ status = $code }
                }
            })
            $ui.Decline.Add_Click({
                $null = Send-Req 'declineFingerprint' @{ id = [string]$c.id }
                $script:outputResult = @{ status = 'DECLINED'; challengeId = [string]$c.id }
                $window.Close()
            })
            $window.Content = $rootPanel
        }
        default {
            throw [InvalidOperationException]::new('UNKNOWN_MANAGEMENT_ACTION')
        }
    }
    $null = $window.ShowDialog()
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $outputResult -Depth 10 -Compress))
} catch {
    $code = ErrCode $_ $(if ($_.Exception.Message) { [string]$_.Exception.Message } else { 'NATIVE_MANAGER_FAILED' })
    if ($code -notmatch '^[A-Z0-9_]+$') { $code = 'NATIVE_MANAGER_FAILED' }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject @{ errorCode = $code } -Compress))
    exit 1
} finally {
    if ($process) {
        try { $process.StandardInput.Close() } catch {}
        if (-not $process.WaitForExit(2000)) { try { $process.Kill() } catch {} }
        $process.Dispose()
    }
}
