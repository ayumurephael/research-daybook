param([switch]$Remove)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Python = Join-Path $Root '.venv\Scripts\pythonw.exe'
$Entry = Join-Path $Root 'desktop.pyw'
$Icon = Join-Path $Root 'static\images\book.ico'
$Arguments = '-B -X utf8 "' + $Entry + '"'
$Name = '科研日程本.lnk'
$Shell = New-Object -ComObject WScript.Shell
if (-not $Remove) {
    foreach ($Item in @($Python, $Entry, $Icon)) {
        if (-not (Test-Path -LiteralPath $Item -PathType Leaf)) { throw "找不到 $Item，请先完成项目安装。" }
    }
}
$Destinations = foreach ($Place in 'DesktopDirectory','Programs') {
    $Dir = [Environment]::GetFolderPath($Place)
    if (-not $Dir -or -not (Test-Path -LiteralPath $Dir -PathType Container)) { throw "无法定位 $Place" }
    $Path = Join-Path $Dir $Name
    if (Test-Path -LiteralPath $Path) {
        $Existing = $Shell.CreateShortcut($Path)
        if ($Existing.TargetPath -ne $Python -or $Existing.Arguments -ne $Arguments) {
            throw "同名快捷方式属于其他程序，未做改动。$Path"
        }
    }
    $Path
}
foreach ($Path in $Destinations) {
    if ($Remove) {
        if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path }
    } else {
        $Link = $Shell.CreateShortcut($Path)
        $Link.TargetPath = $Python
        $Link.Arguments = $Arguments
        $Link.WorkingDirectory = $Root
        $Link.Description = '打开科研日程本。关闭网页后在系统托盘中继续运行。'
        $Link.IconLocation = "$Icon,0"
        $Link.Save()
    }
    Write-Host $Path
}
