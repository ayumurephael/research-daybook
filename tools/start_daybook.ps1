param([switch]$NoBrowser, [switch]$Foreground)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $ProjectRoot
. (Join-Path $PSScriptRoot "find_python.ps1")
$Python = Find-DaybookPython
$env:PYTHONUTF8 = "1"
$RuntimeDir = Join-Path $ProjectRoot ".runtime"
New-Item -ItemType Directory -Force -Path $RuntimeDir | Out-Null
$Port = & $Python -B -c "import app, os; print(os.environ.get('DAYBOOK_PORT', '8765'))"
if ($LASTEXITCODE -ne 0 -or $Port -notmatch '^\d+$') { throw "Unable to load Daybook configuration." }
$Url = "http://127.0.0.1:$Port"

function Get-DaybookHealth {
    try { Invoke-RestMethod -Uri "$Url/api/health" -TimeoutSec 2 } catch { return $null }
}

$Health = Get-DaybookHealth
if ($Health -and $Health.application -eq "research-daybook" -and $Health.projectRoot -eq $ProjectRoot) {
    Write-Host "Research Daybook is already running at $Url"
    if (-not $NoBrowser) { & $Python -B -c "import webbrowser; webbrowser.open('$Url')" }
    exit 0
}

$AppPath = Join-Path $ProjectRoot "app.py"
$Arguments = @("-B", "-u", "`"$AppPath`"")
if (-not $NoBrowser) { $Arguments += "--open" }
if ($Foreground) {
    $ForegroundArguments = @()
    if (-not $NoBrowser) { $ForegroundArguments += "--open" }
    & $Python -B $AppPath @ForegroundArguments
    exit $LASTEXITCODE
}

$Process = Start-Process -FilePath $Python -ArgumentList $Arguments -WorkingDirectory $ProjectRoot `
    -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $RuntimeDir "daybook.log") `
    -RedirectStandardError (Join-Path $RuntimeDir "daybook-error.log")
for ($Attempt = 0; $Attempt -lt 20; $Attempt++) {
    Start-Sleep -Milliseconds 300
    $Health = Get-DaybookHealth
    if ($Health -and $Health.application -eq "research-daybook" -and $Health.projectRoot -eq $ProjectRoot) {
        Write-Host "Research Daybook is running at $Url"
        exit 0
    }
    if ($Process.HasExited) { break }
}
$ErrorLog = Join-Path $RuntimeDir "daybook-error.log"
if (Test-Path -LiteralPath $ErrorLog) { Get-Content -LiteralPath $ErrorLog -Tail 15 | Write-Host }
throw "Daybook did not start. Check $ErrorLog (port $Port may be in use)."
