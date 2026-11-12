$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$localFolder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'ClawClash\imagegen'
$keyFile = Join-Path $localFolder 'wokey-key.dpapi'

$form = New-Object System.Windows.Forms.Form
$form.Text = '巫师对决 · 配置 Wokey 生图密钥'
$form.ClientSize = New-Object System.Drawing.Size(580, 320)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)

$description = New-Object System.Windows.Forms.Label
$description.Location = New-Object System.Drawing.Point(24, 20)
$description.Size = New-Object System.Drawing.Size(530, 106)
$description.Text = "请填入你的 Wokey API 密钥，输入内容会隐藏。`r`n`r`n这里只做本机加密保存，不联网、不生图、不产生费用。`r`n密钥仅供 api.wokey.ai 使用，不写入项目或聊天。"
$form.Controls.Add($description)

$inputBox = New-Object System.Windows.Forms.TextBox
$inputBox.Location = New-Object System.Drawing.Point(24, 132)
$inputBox.Size = New-Object System.Drawing.Size(530, 30)
$inputBox.UseSystemPasswordChar = $true
$inputBox.MaxLength = 2048
$form.Controls.Add($inputBox)

$note = New-Object System.Windows.Forms.Label
$note.Location = New-Object System.Drawing.Point(24, 180)
$note.Size = New-Object System.Drawing.Size(530, 50)
$note.Text = "保存内容由当前 Windows 用户加密。若已有配置，会先保留加密备份。`r`n保存后回到聊天告诉 Agent：已保存密钥。"
$note.ForeColor = [System.Drawing.Color]::DimGray
$form.Controls.Add($note)

$saveButton = New-Object System.Windows.Forms.Button
$saveButton.Location = New-Object System.Drawing.Point(298, 254)
$saveButton.Size = New-Object System.Drawing.Size(156, 38)
$saveButton.Text = '保存到本机'
$form.Controls.Add($saveButton)

$cancelButton = New-Object System.Windows.Forms.Button
$cancelButton.Location = New-Object System.Drawing.Point(466, 254)
$cancelButton.Size = New-Object System.Drawing.Size(88, 38)
$cancelButton.Text = '取消'
$cancelButton.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.Controls.Add($cancelButton)
$form.AcceptButton = $saveButton
$form.CancelButton = $cancelButton

$saveButton.Add_Click({
    if ([string]::IsNullOrWhiteSpace($inputBox.Text)) {
        [void][System.Windows.Forms.MessageBox]::Show($form, '请先填入密钥。', '还没有填写', 'OK', 'Information')
        return
    }
    $secret = $null
    try {
        $secret = ConvertTo-SecureString -String $inputBox.Text.Trim() -AsPlainText -Force
        $encrypted = ConvertFrom-SecureString -SecureString $secret
        [void][System.IO.Directory]::CreateDirectory($localFolder)
        if ([System.IO.File]::Exists($keyFile)) {
            $backupFile = Join-Path $localFolder ('wokey-key-' + [Guid]::NewGuid().ToString('N') + '.dpapi.bak')
            [System.IO.File]::Copy($keyFile, $backupFile, $false)
        }
        [System.IO.File]::WriteAllText($keyFile, $encrypted, (New-Object System.Text.UTF8Encoding($false)))
        $inputBox.Clear()
        [void][System.Windows.Forms.MessageBox]::Show($form, "已加密保存到本机。`r`n`r`n没有发出生图请求，也没有产生费用。`r`n请回到聊天告诉 Agent：已保存密钥。", '保存成功', 'OK', 'Information')
        $form.DialogResult = [System.Windows.Forms.DialogResult]::OK
        $form.Close()
    }
    catch {
        [void][System.Windows.Forms.MessageBox]::Show($form, ('未能保存。请把这个错误类型告诉 Agent：' + $_.Exception.GetType().Name), '未保存成功', 'OK', 'Error')
    }
    finally {
        if ($null -ne $secret) { $secret.Dispose() }
    }
})
$form.Add_Shown({ $inputBox.Focus() })
try {
    [void]$form.ShowDialog()
}
finally {
    $inputBox.Clear()
    $form.Dispose()
}
