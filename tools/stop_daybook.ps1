$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $ProjectRoot
. (Join-Path $PSScriptRoot "find_python.ps1")
$Python = Find-DaybookPython
$env:PYTHONUTF8 = "1"
$Port = & $Python -B -c "import app, os; print(os.environ.get('DAYBOOK_PORT', '8765'))"
if ($LASTEXITCODE -ne 0 -or $Port -notmatch '^\d+$') { throw "Unable to load Daybook configuration." }
try { $Health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2 }
catch { Write-Host "Research Daybook is not running."; exit 0 }
if ($Health.application -ne "research-daybook" -or $Health.projectRoot -ne $ProjectRoot) {
    throw "The service on port $Port belongs to another application or project."
}
$DaybookProcess = Get-Process -Id $Health.pid -ErrorAction Stop
$BasePython = & $Python -B -c "import sys; print(sys._base_executable)"
if ($LASTEXITCODE -ne 0 -or $DaybookProcess.Path -notin @($Python, $BasePython)) {
    throw "The service process does not match the project Python runtime."
}
Stop-Process -Id $Health.pid
Write-Host "Research Daybook stopped."
