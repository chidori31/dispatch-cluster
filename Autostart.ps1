param([Parameter(Mandatory=$true)][ValidateSet("Titan","Nomad","Remove")][string]$Mode)
$ErrorActionPreference='Stop'
$folder=[Environment]::GetFolderPath("Startup")
$link=Join-Path $folder "DispatchCluster.lnk"
if ($Mode -eq "Remove") {
 if(Test-Path $link){ Remove-Item -LiteralPath $link }
 exit
}
$shortcut=(New-Object -ComObject WScript.Shell).CreateShortcut($link)
$shortcut.TargetPath=(Get-Command node.exe).Source
$shortcut.WorkingDirectory=$PSScriptRoot
$shortcut.Arguments=if($Mode -eq "Titan"){'server.mjs'}else{'worker.mjs'}
$shortcut.WindowStyle=7
$shortcut.Save()
