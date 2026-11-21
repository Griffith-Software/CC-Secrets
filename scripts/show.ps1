# CC Secrets: the window that shows one secret's value to the person, so they
# can copy it or write it down (Windows). Nothing is written to standard
# output: the value is seen only in the window.
#
# Reads one line on standard input: base64 of UTF-8 JSON
#   { "name": "UPLOAD_KEY_PASSWORD", "label": "Project: My App", "value": "..." }

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())) | ConvertFrom-Json

$font = New-Object System.Drawing.Font('Segoe UI', 9)
$bold = New-Object System.Drawing.Font('Segoe UI', 9, [System.Drawing.FontStyle]::Bold)

$form = New-Object System.Windows.Forms.Form
$form.Text = 'CC Secrets'
$form.Font = $font
$form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::Dpi
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.ClientSize = New-Object System.Drawing.Size(440, 196)

function Add-Label($text, $y, $useFont) {
    $label = New-Object System.Windows.Forms.Label
    $label.Text = $text
    $label.Font = $useFont
    $label.Location = New-Object System.Drawing.Point(16, $y)
    $label.Size = New-Object System.Drawing.Size(408, 20)
    $label.AutoEllipsis = $true
    $form.Controls.Add($label)
    return $label
}

[void](Add-Label $request.name 14 $bold)
$from = Add-Label $request.label 34 $font
$from.ForeColor = [System.Drawing.SystemColors]::GrayText

[void](Add-Label 'Value' 64 $font)
$value = New-Object System.Windows.Forms.TextBox
$value.Location = New-Object System.Drawing.Point(16, 86)
$value.Size = New-Object System.Drawing.Size(408, 24)
$value.ReadOnly = $true
$value.UseSystemPasswordChar = $true
$value.Text = $request.value
$form.Controls.Add($value)

$show = New-Object System.Windows.Forms.CheckBox
$show.Text = 'Show Value'
$show.Location = New-Object System.Drawing.Point(16, 118)
$show.Size = New-Object System.Drawing.Size(200, 24)
$show.Add_CheckedChanged({ $value.UseSystemPasswordChar = -not $show.Checked })
$form.Controls.Add($show)

# Copy keeps the value out of clipboard history (Win+V) and cloud clipboard
# sync, and clears the clipboard after 30 seconds unless something else was
# copied since. If the window closes first, a small hidden process does the
# clearing; it is given only the clipboard's change number, not the value.
$clearAfter = 30
Add-Type -Namespace CCSecrets -Name Clip -MemberDefinition '[DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();'
$script:copiedSeq = $null
$script:copiedAt = $null

function New-Flag([int]$number) {
    return [IO.MemoryStream]::new([BitConverter]::GetBytes($number))
}

$copy = New-Object System.Windows.Forms.Button
$copy.Text = 'Copy'
$copy.Location = New-Object System.Drawing.Point(252, 154)
$copy.Size = New-Object System.Drawing.Size(82, 28)
$form.Controls.Add($copy)

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = $clearAfter * 1000
$timer.Add_Tick({
    $timer.Stop()
    if ($null -ne $script:copiedSeq -and [CCSecrets.Clip]::GetClipboardSequenceNumber() -eq $script:copiedSeq) {
        [System.Windows.Forms.Clipboard]::Clear()
    }
    $script:copiedSeq = $null
    $copy.Text = 'Copy'
})

$copy.Add_Click({
    $data = New-Object System.Windows.Forms.DataObject
    $data.SetText($request.value)
    $data.SetData('ExcludeClipboardContentFromMonitorProcessing', (New-Flag 0))
    $data.SetData('CanIncludeInClipboardHistory', (New-Flag 0))
    $data.SetData('CanUploadToCloudClipboard', (New-Flag 0))
    [System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
    $script:copiedSeq = [CCSecrets.Clip]::GetClipboardSequenceNumber()
    $script:copiedAt = Get-Date
    $timer.Stop()
    $timer.Start()
    $copy.Text = 'Copied'
})

$close = New-Object System.Windows.Forms.Button
$close.Text = 'Close'
$close.Location = New-Object System.Drawing.Point(342, 154)
$close.Size = New-Object System.Drawing.Size(82, 28)
$close.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.Controls.Add($close)
$form.CancelButton = $close
$form.AcceptButton = $close

$form.Add_Shown({ $form.Activate(); $close.Focus() })
[void]$form.ShowDialog()
$timer.Stop()

if ($null -ne $script:copiedSeq) {
    $left = [Math]::Max(1, [int][Math]::Ceiling($clearAfter - ((Get-Date) - $script:copiedAt).TotalSeconds))
    $clear = @(
        "Start-Sleep -Seconds $left",
        "Add-Type -Namespace CCSecrets -Name Clip -MemberDefinition '[DllImport(""user32.dll"")] public static extern uint GetClipboardSequenceNumber();'",
        "if ([CCSecrets.Clip]::GetClipboardSequenceNumber() -eq $($script:copiedSeq)) { Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::Clear() }"
    ) -join '; '
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($clear))
    $shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    Start-Process -FilePath $shell -WindowStyle Hidden -ArgumentList @('-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', $encoded)
}
