"""Windows launcher. The installed shortcuts run this file with pythonw.exe."""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import http.client
import json
import os
import subprocess
import sys
import threading
import time
import traceback
from contextlib import contextmanager
from ctypes import wintypes
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RUNTIME = ROOT / ".runtime"
HOST = "127.0.0.1"
TITLE = "科研日程本"
kernel = ctypes.WinDLL("kernel32", use_last_error=True)
kernel.CreateEventW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.BOOL, wintypes.LPCWSTR]
kernel.CreateEventW.restype = wintypes.HANDLE
kernel.OpenEventW.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR]
kernel.OpenEventW.restype = wintypes.HANDLE
kernel.CloseHandle.argtypes = [wintypes.HANDLE]
kernel.SetEvent.argtypes = [wintypes.HANDLE]
kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
kernel.WaitForSingleObject.restype = wintypes.DWORD


def show_error(message):
    ctypes.windll.user32.MessageBoxW(None, str(message), TITLE, 0x10 | 0x10000)


def open_page(port):
    try:
        os.startfile(f"http://{HOST}:{port}/")
    except OSError:
        show_error(f"无法打开默认浏览器，请访问 http://{HOST}:{port}/")


def event_name(port):
    # Windows releases the named event when its last handle is closed.
    key = hashlib.sha256(os.fsencode(os.path.normcase(str(ROOT)))).hexdigest()[:32]
    return fr"Local\ResearchDaybook-{key}-{port}"


@contextmanager
def instance(port):
    ctypes.set_last_error(0)
    handle = kernel.CreateEventW(None, True, False, event_name(port))
    error = ctypes.get_last_error()
    if not handle:
        raise ctypes.WinError(error)
    try:
        yield handle, error == 183  # ERROR_ALREADY_EXISTS
    finally:
        kernel.CloseHandle(handle)


def check_server(port):
    # Direct loopback only. Do not use system proxies or follow redirects.
    conn = http.client.HTTPConnection(HOST, port, timeout=0.35)
    try:
        # Windows retries refused connections for ~2s. A fresh launch can
        # bind immediately instead. A successful TCP handshake must identify
        # this project before anything is opened in the browser.
        try:
            conn.connect()
        except (ConnectionRefusedError, TimeoutError):
            return False
        conn.sock.settimeout(2)
        conn.request("GET", "/api/health")
        response = conn.getresponse()
        body = json.loads(response.read(8192))
    except (OSError, http.client.HTTPException, ValueError):
        raise RuntimeError(f"端口 {port} 未返回有效响应，请稍后重试或检查端口占用。") from None
    finally:
        conn.close()
    if (response.status != 200 or not isinstance(body, dict)
            or body.get("application") != "research-daybook" or not body.get("ok")
            or body.get("projectRoot") != str(ROOT)):
        raise RuntimeError(f"端口 {port} 已被其他应用或其他日程本占用，未启动第二个服务。")
    return True


def wait_ready(port, process):
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        try:
            if check_server(port):
                return
        except RuntimeError:
            if process.poll() is not None:
                raise
        if process.poll() is not None:
            break
        time.sleep(0.18)
    raise RuntimeError("日程本未能就绪。请检查 .runtime/daybook-error.log 后重试。")


def stop_desktop(port):
    name = event_name(port)
    deadline = time.monotonic() + 30
    sent = False
    while time.monotonic() < deadline:
        handle = kernel.OpenEventW(2, False, name)  # EVENT_MODIFY_STATE
        if not handle:
            if ctypes.get_last_error() != 2:  # ERROR_FILE_NOT_FOUND
                raise ctypes.WinError(ctypes.get_last_error())
            if not sent and check_server(port):
                raise RuntimeError("当前服务不由托盘管理，请在原窗口按 Ctrl+C 或停止原登录任务。")
            print("Research Daybook stopped." if sent else "Research Daybook is not running.")
            return
        try:
            if not sent and not kernel.SetEvent(handle):
                raise ctypes.WinError()
            sent = True
        finally:
            kernel.CloseHandle(handle)
        time.sleep(0.2)
    raise RuntimeError("日程本尚未退出，请检查是否有文件操作或连接仍在进行。")


def start_background(port, no_browser):
    if check_server(port):
        if not no_browser:
            open_page(port)
        return
    pythonw = Path(sys.executable).with_name("pythonw.exe")
    command = [str(pythonw), "-B", "-X", "utf8", str(ROOT / "desktop.pyw"), "--no-browser"]
    process = subprocess.Popen(command, cwd=ROOT, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               creationflags=subprocess.CREATE_NO_WINDOW)
    wait_ready(port, process)
    print(f"Research Daybook is running at http://{HOST}:{port}/")
    if not no_browser:
        open_page(port)


def set_up_logs():
    RUNTIME.mkdir(exist_ok=True)
    for name, filename in (("stderr", "daybook-error.log"), ("stdout", "daybook.log")):
        path = RUNTIME / filename
        if path.exists() and path.stat().st_size > 5 * 1024 * 1024:
            path.replace(path.with_suffix(".log.1"))
        setattr(sys, name, path.open("a", encoding="utf-8", errors="backslashreplace", buffering=1))


def run_tray(port, handle, no_browser):
    import pystray
    from PIL import Image
    from daybook import server

    def launch_browser():
        threading.Thread(target=open_page, args=(port,), name="open-daybook", daemon=True).start()

    def request_exit():
        if not kernel.SetEvent(handle):
            raise ctypes.WinError()

    image = Image.open(ROOT / "static" / "images" / "book.ico")
    menu = pystray.Menu(
        pystray.MenuItem("打开科研日程本", launch_browser, default=True),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("退出日程本", request_exit),
    )
    tray = pystray.Icon("ResearchDaybook", image, TITLE, menu)
    ready = threading.Event()

    def setup(icon):
        icon.visible = True
        ready.set()

    # On Windows the notification icon can own a separate message loop.
    # The HTTP loop stays on the main thread, with one shared shutdown path.
    with server.running_server(HOST, port) as httpd:
        thread = threading.Thread(target=tray.run, args=(setup,), name="daybook-tray", daemon=True)
        thread.start()
        try:
            if not ready.wait(8):
                raise RuntimeError("无法加载系统托盘，请稍后重试。")
            if not no_browser:
                launch_browser()
            httpd.timeout = 0.35
            while kernel.WaitForSingleObject(handle, 0) == 258:  # WAIT_TIMEOUT
                if not thread.is_alive():
                    raise RuntimeError("托盘意外关闭，请重新打开日程本。")
                httpd.handle_request()
            # Do not interrupt a remote write or a recursive deletion mid-operation.
            while server.pending_file_writes():
                time.sleep(0.25)
        finally:
            tray.stop()
            thread.join(timeout=3)
            image.close()
    print("Research Daybook stopped.")


def main():
    os.chdir(ROOT)
    from daybook import config  # loads local settings without starting monitors
    port = int(os.environ.get("DAYBOOK_PORT", "8765"))
    if not 1 <= port <= 65535:
        raise ValueError("DAYBOOK_PORT 必须是 1 到 65535 之间的端口。")
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-browser", action="store_true")
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument("--start", action="store_true", help="Launch the tray from a console.")
    actions.add_argument("--stop", action="store_true", help="Ask the tray to exit.")
    args = parser.parse_args()
    if args.stop:
        return stop_desktop(port)
    if args.start:
        return start_background(port, args.no_browser)
    # A second click must not keep a quitting owner's event alive.
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        with instance(port) as (handle, exists):
            exiting = kernel.WaitForSingleObject(handle, 0) == 0
            if not exists:
                if not check_server(port):
                    set_up_logs()
                    return run_tray(port, handle, args.no_browser)
                if not args.no_browser:
                    open_page(port)
                return
        if not exiting and check_server(port):
            if not args.no_browser:
                open_page(port)
            return
        time.sleep(0.2)
    raise RuntimeError("日程本仍在启动或退出，请稍后重试。")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        try:
            RUNTIME.mkdir(exist_ok=True)
            with (RUNTIME / "daybook-error.log").open("a", encoding="utf-8") as log:
                traceback.print_exc(file=log)
        except OSError:
            pass
        detail = str(exc) if isinstance(exc, RuntimeError) else "启动失败，请检查项目环境与端口配置。"
        message = f"{detail}\n\n日志位置\n{RUNTIME / 'daybook-error.log'}"
        if sys.executable.lower().endswith("pythonw.exe"):
            if "--no-browser" not in sys.argv:
                show_error(message)
        else:
            print(message, file=sys.stderr)
        sys.exit(1)
