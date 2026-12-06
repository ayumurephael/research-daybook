from __future__ import annotations

import base64
import os
import subprocess
import threading


def show_native_notification(title: str, body: str) -> bool:
    """Show a fixed-purpose Windows notification without exposing a shell tool."""
    if os.name != 'nt':
        return False
    script = '\nAdd-Type -AssemblyName System.Windows.Forms\nAdd-Type -AssemblyName System.Drawing\n$notice = New-Object System.Windows.Forms.NotifyIcon\n$notice.Icon = [System.Drawing.SystemIcons]::Information\n$notice.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info\n$notice.BalloonTipTitle = $env:RESEARCH_DAYBOOK_NOTICE_TITLE\n$notice.BalloonTipText = $env:RESEARCH_DAYBOOK_NOTICE_BODY\n$notice.Visible = $true\n$notice.ShowBalloonTip(8000)\nWrite-Output "DAYBOOK_NOTIFICATION_DISPATCHED"\nStart-Sleep -Seconds 9\n$notice.Dispose()\n'.strip()
    encoded = base64.b64encode(script.encode('utf-16-le')).decode('ascii')
    environment = os.environ.copy()
    environment['RESEARCH_DAYBOOK_NOTICE_TITLE'] = str(title)[:100]
    environment['RESEARCH_DAYBOOK_NOTICE_BODY'] = str(body)[:700]
    creation_flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    process = subprocess.Popen(['powershell.exe', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=environment, creationflags=creation_flags)
    # Confirm that PowerShell reached ShowBalloonTip; a launched process alone is insufficient.
    received=[]
    reader=threading.Thread(target=lambda: received.append(process.stdout.readline()),daemon=True)
    reader.start(); reader.join(timeout=5)
    return bool(received and b"DAYBOOK_NOTIFICATION_DISPATCHED" in received[0])
