$ErrorActionPreference = "Stop"
Unregister-ScheduledTask -TaskName "ResearchDaybook" -Confirm:$false
Write-Host "Removed startup task: ResearchDaybook"
