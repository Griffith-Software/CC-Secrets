# CC Secrets: the window where a secret's value is typed (Windows).
#
# Reads one line on standard input: base64 of UTF-8 JSON
#   { "name": "STRIPE_KEY", "scopes": [{ "scope": "project", "label": "Project: My App" }], "selected": "project", "reason": "" }
# Writes base64 of UTF-8 JSON { "scope": "project", "value": "..." } on Save,
# and nothing on Cancel. Base64 both ways keeps every character intact
# whatever the console's code page is.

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
$form.ShowInTaskbar = $true
$form.ClientSize = New-Object System.Drawing.Size(440, 250)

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

[void](Add-Label 'Secret Name' 14 $font)
[void](Add-Label $request.name 34 $bold)

[void](Add-Label 'Value' 64 $font)
$value = New-Object System.Windows.Forms.TextBox
$value.Location = New-Object System.Drawing.Point(16, 86)
$value.Size = New-Object System.Drawing.Size(408, 24)
$value.UseSystemPasswordChar = $true
$form.Controls.Add($value)

[void](Add-Label 'Save To' 120 $font)
$scope = New-Object System.Windows.Forms.ComboBox
$scope.Location = New-Object System.Drawing.Point(16, 142)
$scope.Size = New-Object System.Drawing.Size(408, 24)
$scope.DropDownStyle = [System.Windows.Forms.ComboBoxStyle]::DropDownList
foreach ($item in $request.scopes) { [void]$scope.Items.Add($item.label) }
$selected = 0
for ($i = 0; $i -lt $request.scopes.Count; $i++) { if ($request.scopes[$i].scope -eq $request.selected) { $selected = $i } }
$scope.SelectedIndex = $selected
$form.Controls.Add($scope)

$note = Add-Label 'The value is encrypted on this computer and is not put in the chat.' 176 $font
$note.ForeColor = [System.Drawing.SystemColors]::GrayText

$save = New-Object System.Windows.Forms.Button
$save.Text = 'Save'
$save.Location = New-Object System.Drawing.Point(252, 208)
$save.Size = New-Object System.Drawing.Size(82, 28)
$save.Enabled = $false
$save.DialogResult = [System.Windows.Forms.DialogResult]::OK
$form.Controls.Add($save)
$form.AcceptButton = $save

$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = 'Cancel'
$cancel.Location = New-Object System.Drawing.Point(342, 208)
$cancel.Size = New-Object System.Drawing.Size(82, 28)
$cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.Controls.Add($cancel)
$form.CancelButton = $cancel

$value.Add_TextChanged({ $save.Enabled = $value.Text.Length -gt 0 })
$form.Add_Shown({ $form.Activate(); $value.Focus() })

if ($form.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK -and $value.Text.Length -gt 0) {
    $answer = @{ scope = $request.scopes[$scope.SelectedIndex].scope; value = $value.Text } | ConvertTo-Json -Compress
    [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($answer)))
}
