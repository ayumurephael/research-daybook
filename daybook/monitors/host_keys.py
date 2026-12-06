"""Strict SSH host verification, with explicit first-use fingerprint approval."""
import base64
import hashlib
import threading
import paramiko

_lock=threading.Lock()
_pending={}

def known_hosts_path():
    from daybook import server
    path=server.DATA_DIR/"ssh"/"known_hosts"
    path.parent.mkdir(parents=True,exist_ok=True)
    return path

def fingerprint(key):
    return "SHA256:"+base64.b64encode(hashlib.sha256(key.asbytes()).digest()).decode().rstrip("=")

class HostKeyApprovalNeeded(RuntimeError):
    def __init__(self,host,key):
        self.details={"host":host,"algorithm":key.get_name(),"fingerprint":fingerprint(key)}
        super().__init__("首次连接需要核对并确认 SSH 主机指纹："+host+" "+self.details["fingerprint"])

class ApprovalPolicy(paramiko.MissingHostKeyPolicy):
    def missing_host_key(self,client,hostname,key):
        with _lock: _pending[hostname]=key
        raise HostKeyApprovalNeeded(hostname,key)

def configure(client):
    client.load_system_host_keys()
    path=known_hosts_path()
    if path.exists(): client.load_host_keys(str(path))
    client.set_missing_host_key_policy(ApprovalPolicy())

def pending():
    with _lock:
        return [{"host":host,"algorithm":key.get_name(),"fingerprint":fingerprint(key)} for host,key in _pending.items()]

def approve(host,expected):
    with _lock:
        key=_pending.get(host)
        if key is None or fingerprint(key)!=expected: raise ValueError("指纹已变化或不在待确认清单，请刷新 GPU 后重新核对")
        path=known_hosts_path(); keys=paramiko.HostKeys()
        if path.exists(): keys.load(str(path))
        keys.add(host,key.get_name(),key); keys.save(str(path))
        _pending.pop(host,None)
    return {"approved":host,"fingerprint":expected}
