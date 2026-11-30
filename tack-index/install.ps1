# タックインデックス印刷 を このパソコンに入れて、デスクトップにアイコンを作る
$ErrorActionPreference = 'Stop'
$src  = Split-Path -Parent $MyInvocation.MyCommand.Path
$dest = Join-Path $env:LOCALAPPDATA 'TackIndex'
Write-Host 'タックインデックス印刷 を入れています…'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Force (Join-Path $src 'index.html') $dest
Copy-Item -Force (Join-Path $src 'manifest.webmanifest') $dest
Copy-Item -Force (Join-Path $src 'sw.js') $dest
New-Item -ItemType Directory -Force -Path (Join-Path $dest 'icons') | Out-Null
Copy-Item -Force (Join-Path $src 'icons\*') (Join-Path $dest 'icons')

# Edge（なければ Chrome）を「アプリの窓」で開く
$cands = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
$browser = $cands | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
$page = Join-Path $dest 'index.html'
$url  = ([System.Uri]$page).AbsoluteUri

$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop 'タックインデックス印刷.lnk'
$sh = New-Object -ComObject WScript.Shell
$lnk = $sh.CreateShortcut($lnkPath)
if ($browser) {
  $lnk.TargetPath = $browser
  $lnk.Arguments  = "--app=`"$url`""
} else {
  $lnk.TargetPath = $page
}
$lnk.WorkingDirectory = $dest
$lnk.IconLocation = (Join-Path $dest 'icons\icon.ico') + ',0'
$lnk.Description = 'コクヨのタックインデックスに文字を印刷'
$lnk.Save()

# スタートメニューにも
$startDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
Copy-Item -Force $lnkPath (Join-Path $startDir 'タックインデックス印刷.lnk')

Write-Host ''
Write-Host 'できました。デスクトップの「タックインデックス印刷」をダブルクリックして使ってください。'
