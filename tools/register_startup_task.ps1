param([switch]$StartNow)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$ScriptPath = Join-Path $ProjectRoot 'desktop.pyw'
$Launcher = Join-Path $ProjectRoot '.venv\Scripts\pythonw.exe'
if (-not (Test-Path -LiteralPath $Launcher)) { throw "Run setup_daybook.ps1 first." }
$TaskName = 'ResearchDaybook'
$Account = [Security.Principal.WindowsIdentity]::GetCurrent().Name

# Use the desktop user's interactive session so the SSH keys and VPN are available.
$Arguments = '-B -X utf8 "' + $ScriptPath + '" --no-browser'
$Action = New-ScheduledTaskAction -Execute $Launcher -Argument $Arguments -WorkingDirectory $ProjectRoot
$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $Account
$Principal = New-ScheduledTaskPrincipal -UserId $Account -LogonType Interactive -RunLevel Limited
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings `
    -Description 'Start Research Daybook in the background, in the current Windows session.' -Force | Out-Null
if ($StartNow) { Start-ScheduledTask -TaskName $TaskName }
Write-Host "Registered Research Daybook at sign-in for $Account."
