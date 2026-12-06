function Find-DaybookPython {
    param([switch]$IgnoreVenv)
    $ProjectRoot = Split-Path -Parent $PSScriptRoot
    $Candidates = @()
    if (-not $IgnoreVenv) { $Candidates += (Join-Path $ProjectRoot ".venv\Scripts\python.exe") }
    if ($env:DAYBOOK_PYTHON) { $Candidates += $env:DAYBOOK_PYTHON }
    foreach ($Name in @("python", "python3")) {
        $Command = Get-Command $Name -ErrorAction SilentlyContinue
        if ($Command -and $Command.Source -notlike "*\WindowsApps\*") { $Candidates += $Command.Source }
    }
    $PyLauncher = Get-Command py -ErrorAction SilentlyContinue
    if ($PyLauncher) {
        $Resolved = & $PyLauncher.Source -3 -B -c "import sys; print(sys.executable)" 2>$null
        if ($LASTEXITCODE -eq 0) { $Candidates += $Resolved }
    }
    $Candidates += (Join-Path $env:USERPROFILE ".cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe")
    foreach ($Folder in @(Get-ChildItem -LiteralPath (Join-Path $env:LOCALAPPDATA "Programs\Python") -Directory -ErrorAction SilentlyContinue)) {
        $Candidates += (Join-Path $Folder.FullName "python.exe")
    }
    foreach ($Candidate in @($Candidates | Select-Object -Unique)) {
        if (-not $Candidate -or -not (Test-Path -LiteralPath $Candidate -PathType Leaf)) { continue }
        try {
            & $Candidate -B -c "import sys, sqlite3; sys.exit(0 if sys.version_info >= (3, 10) else 1)" 2>$null
            if ($LASTEXITCODE -eq 0) { return $Candidate }
        } catch { continue }
    }
    throw "No usable Python 3.10+ found. Install Python or set DAYBOOK_PYTHON to a real python.exe."
}
