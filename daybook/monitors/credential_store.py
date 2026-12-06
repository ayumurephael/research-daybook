"""Windows Credential Manager for the user's own Group GPU key passphrase."""
import ctypes
from ctypes import wintypes as w
import os
import getpass

from daybook import config  # Load this project's local environment before choosing the credential target.

TARGET = "ResearchDaybook/GroupGPU/" + os.environ.get("GROUP_GPU_SSH_HOST", "gpu")


class Credential(ctypes.Structure):
    _fields_ = [("Flags", w.DWORD), ("Type", w.DWORD), ("TargetName", w.LPWSTR),
                ("Comment", w.LPWSTR), ("LastWritten", w.FILETIME),
                ("CredentialBlobSize", w.DWORD), ("CredentialBlob", ctypes.POINTER(ctypes.c_ubyte)),
                ("Persist", w.DWORD), ("AttributeCount", w.DWORD), ("Attributes", ctypes.c_void_p),
                ("TargetAlias", w.LPWSTR), ("UserName", w.LPWSTR)]


def _api():
    if os.name != "nt":
        raise RuntimeError("此设备未提供 Windows 凭据管理器。")
    api = ctypes.WinDLL("advapi32", use_last_error=True)
    api.CredWriteW.argtypes = [ctypes.POINTER(Credential), w.DWORD]
    api.CredWriteW.restype = w.BOOL
    api.CredReadW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, ctypes.POINTER(ctypes.POINTER(Credential))]
    api.CredReadW.restype = w.BOOL
    api.CredFree.argtypes = [ctypes.c_void_p]
    api.CredDeleteW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD]
    api.CredDeleteW.restype = w.BOOL
    return api


def read():
    if os.name != "nt":
        return None
    api = _api()
    pointer = ctypes.POINTER(Credential)()
    if not api.CredReadW(TARGET, 1, 0, ctypes.byref(pointer)):
        if ctypes.get_last_error() in (1168, 1312):
            return None
        raise RuntimeError("无法读取当前 Windows 用户的组内连接凭据。")
    try:
        value = pointer.contents
        return ctypes.string_at(value.CredentialBlob, value.CredentialBlobSize).decode("utf-8")
    finally:
        api.CredFree(pointer)


def write(secret):
    if not isinstance(secret, str) or not 1 <= len(secret.encode("utf-8")) <= 2560:
        raise ValueError("密钥密码短语为空或过长。")
    api = _api()
    raw = secret.encode("utf-8")
    blob = (ctypes.c_ubyte * len(raw)).from_buffer_copy(raw)
    value = Credential()
    value.Type, value.Persist = 1, 2
    value.TargetName, value.UserName = TARGET, getpass.getuser()
    value.Comment = "Research Daybook Group GPU SSH key unlock"
    value.CredentialBlobSize = len(raw)
    value.CredentialBlob = ctypes.cast(blob, ctypes.POINTER(ctypes.c_ubyte))
    try:
        if not api.CredWriteW(ctypes.byref(value), 0):
            raise RuntimeError("无法保存到当前 Windows 用户的凭据管理器。")
    finally:
        ctypes.memset(blob, 0, len(raw))


def delete():
    api = _api()
    if not api.CredDeleteW(TARGET, 1, 0) and ctypes.get_last_error() != 1168:
        raise RuntimeError("无法移除本应用保存的组内连接凭据。")
