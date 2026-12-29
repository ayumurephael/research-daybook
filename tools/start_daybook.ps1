param([switch]$NoBrowser, [switch]$Foreground)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $ProjectRoot
. (Join-Path $PSScriptRoot "find_python.ps1")
$Python = Find-DaybookPython
$env:PYTHONUTF8 = "1"

if ($Foreground) {
    $Arguments = @("-B", "-u", (Join-Path $ProjectRoot "app.py"))
    if (-not $NoBrowser) { $Arguments += "--open" }
} else {
    $Arguments = @("-B", (Join-Path $ProjectRoot "desktop.pyw"), "--start")
    if ($NoBrowser) { $Arguments += "--no-browser" }
}
& $Python @Arguments
exit $LASTEXITCODE
