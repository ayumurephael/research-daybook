$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $ProjectRoot
. (Join-Path $PSScriptRoot "find_python.ps1")
$Python = Find-DaybookPython
$env:PYTHONUTF8 = "1"
& $Python -B (Join-Path $ProjectRoot "desktop.pyw") --stop
exit $LASTEXITCODE
