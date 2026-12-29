$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $ProjectRoot
. (Join-Path $PSScriptRoot "find_python.ps1")
$Python = Find-DaybookPython -IgnoreVenv
$env:PYTHONUTF8 = "1"
$TempDir = Join-Path $ProjectRoot ".runtime\tmp"
New-Item -ItemType Directory -Force -Path $TempDir | Out-Null
$env:TEMP = $TempDir
$env:TMP = $TempDir
& $Python -m venv .venv
if ($LASTEXITCODE -ne 0) { throw "Unable to create the project Python environment." }
$VenvPython = Join-Path $ProjectRoot ".venv\Scripts\python.exe"
& $VenvPython -m pip install -r (Join-Path $ProjectRoot "requirements.txt")
if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed." }
Write-Host "Ready. Run tools\daybook_shortcuts.ps1 for desktop and Start menu shortcuts, or double-click run_daybook.bat."
