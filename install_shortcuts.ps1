# Puts a Cyrus icon on the desktop and in the Start menu. Safe to run again, for example after moving this folder.
$shell = New-Object -ComObject WScript.Shell
foreach ($place in 'Desktop', 'Programs') {
    $link = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath($place)) 'Cyrus.lnk'))
    $link.TargetPath = "$PSScriptRoot\.venv\Scripts\pythonw.exe"
    $link.Arguments = "`"$PSScriptRoot\app.pyw`""
    $link.WorkingDirectory = $PSScriptRoot
    $link.IconLocation = "$PSScriptRoot\web\icon.ico"
    $link.Description = 'Cyrus, your local AI'
    $link.Save()
    $link.FullName
}
