"""Import a one-time DPAPI-encrypted seed under the actual desktop user."""
import argparse
import ctypes
from ctypes import wintypes as w
import json
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from daybook.monitors import credential_store


class Blob(ctypes.Structure):
    _fields_ = [("size", w.DWORD), ("data", ctypes.POINTER(ctypes.c_ubyte))]


def crypt(data, protect):
    api = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    source = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    incoming = Blob(len(data), ctypes.cast(source, ctypes.POINTER(ctypes.c_ubyte)))
    outgoing = Blob()
    fn = api.CryptProtectData if protect else api.CryptUnprotectData
    fn.argtypes = [ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
                  ctypes.c_void_p, w.DWORD, ctypes.POINTER(Blob)]
    fn.restype = w.BOOL
    try:
        # Machine binding permits import by the desktop user rather than the sandbox account.
        # The ciphertext file is separately restricted to that user, SYSTEM and its creator.
        if not fn(ctypes.byref(incoming), None, None, None, None, 5 if protect else 1, ctypes.byref(outgoing)):
            raise RuntimeError("Windows protected credential transfer failed.")
        try:
            return ctypes.string_at(outgoing.data, outgoing.size)
        finally:
            if not protect:
                ctypes.memset(outgoing.data, 0, outgoing.size)
            kernel.LocalFree(outgoing.data)
    finally:
        ctypes.memset(source, 0, len(data))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--prepare-seed")
    parser.add_argument("--owner")
    parser.add_argument("--import-seed")
    args = parser.parse_args()
    if args.prepare_seed:
        path = Path(args.prepare_seed).resolve()
        request = json.load(sys.stdin)
        encrypted = crypt(request["secret"].encode("utf-8"), True)
        path.write_bytes(encrypted)
        current = subprocess.run(["whoami", "/user", "/fo", "csv", "/nh"], capture_output=True, text=True, check=True).stdout
        import re
        sid = re.search(r"S-1-5-[0-9-]+", current).group(0)
        result = subprocess.run(["icacls", str(path), "/inheritance:r", "/grant:r", f"{args.owner}:F", f"*{sid}:F", "*S-1-5-18:F"], capture_output=True, check=False)
        if result.returncode:
            path.unlink(missing_ok=True)
            raise RuntimeError("Could not restrict the encrypted transfer file's permissions.")
        print(json.dumps({"prepared": True, "encrypted": True, "restricted": True}))
    elif args.import_seed:
        path = Path(args.import_seed).resolve()
        secret = crypt(path.read_bytes(), False).decode("utf-8")
        credential_store.write(secret)
        del secret
        path.unlink()
        print("Group GPU automatic connection credential saved to Windows Credential Manager.")
    else:
        parser.error("Choose a protected transfer operation.")


if __name__ == "__main__":
    main()
