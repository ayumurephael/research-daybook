param([switch]$StartNow)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$ScriptPath = Join-Path $PSScriptRoot 'start_daybook.ps1'
$TaskName = 'ResearchDaybook'
$Account = [Security.Principal.WindowsIdentity]::GetCurrent().Name

# Use the desktop user's interactive session so the SSH keys and VPN are available.
$Arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $ScriptPath + '" -NoBrowser -Foreground'
$Action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $Arguments -WorkingDirectory $ProjectRoot
$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $Account
$Principal = New-ScheduledTaskPrincipal -UserId $Account -LogonType Interactive -RunLevel Limited
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings `
    -Description 'Start Research Daybook in the background, in the current Windows session.' -Force | Out-Null
if ($StartNow) { Start-ScheduledTask -TaskName $TaskName }
Write-Host "Registered Research Daybook at sign-in for $Account."
