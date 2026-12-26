"""Directory deletion jobs outlive their initiating browser request."""
import posixpath
import threading
import time
import uuid
from http import HTTPStatus

from daybook.monitors.ie_files import GROUP_PREFIX, FileWorkspaceError, path_parts


class DirectoryDeleteJobs:
    def __init__(self):
        self.lock = threading.Lock()
        self.jobs = {}

    def _prune(self, now):
        for key in [key for key, job in self.jobs.items()
                    if job["phase"] in {"complete", "failed"} and now - job["updated"] > 3600]:
            del self.jobs[key]

    def list(self, account, port, root):
        with self.lock:
            self._prune(time.time())
            return {"jobs": [job.copy() for job in reversed(list(self.jobs.values()))
                             if job["account"] == account and str(job["port"]) == str(port) and job["root"] == root]}

    def start(self, workspace, activity, payload):
        account, port, root, path = (payload.get(k) for k in ("account", "port", "root", "path"))
        _, _, port = workspace.target(account, port)
        parts = path_parts(path)
        if (not parts or not isinstance(root, str) or not root.startswith("/") or root == "/"
                or posixpath.normpath(root) != root or payload.get("confirm") != parts[-1]
                or payload.get("kind") != "directory" or not isinstance(payload.get("rev"), str)):
            raise FileWorkspaceError("请重新核对目录、版本和完整文件夹名称。")
        try:
            key = str(uuid.UUID(payload.get("requestId", "")))
        except (ValueError, AttributeError, TypeError):
            raise FileWorkspaceError("删除请求标识无效。") from None
        if account.startswith(GROUP_PREFIX):
            with workspace.connect(account, port, root) as files:
                files.require_writable()
        revision = payload["rev"]
        scope = (account, port, root, path)
        now = time.time()
        with self.lock:
            self._prune(now)
            for job in self.jobs.values():
                matches = scope == (job["account"], job["port"], job["root"], job["path"])
                if job["id"] == key:
                    if not matches or job["rev"] != revision:
                        raise FileWorkspaceError("此请求标识已用于其他项目。", HTTPStatus.CONFLICT)
                    return job.copy()
                if matches and job["phase"] not in {"complete", "failed"}:
                    return job.copy()
            job = dict(id=key, account=account, port=port, root=root, path=path, rev=revision, phase="connecting",
                       started=now, updated=now, scanned=0, removed=0, total=None, message="")
            self.jobs[key] = job
            worker = threading.Thread(target=self._run, args=(workspace, activity, job), daemon=True)
            try:
                worker.start()
            except RuntimeError:
                del self.jobs[key]
                raise
            return job.copy()

    def _run(self, workspace, activity, job):
        path, account, port, root = (job[k] for k in ("path", "account", "port", "root"))

        def progress(phase, scanned, removed, total):
            with self.lock:
                job.update(phase=phase, scanned=scanned, removed=removed, total=total, updated=time.time())

        try:
            with workspace.connect(account, port, root) as files, workspace.changing(files.root, "delete", {"path": path}):
                result = files.permanent_delete(path, job["rev"], posixpath.basename(path), "directory", progress=progress)
            activity.record(account, port, root, result, "delete")
            with self.lock:
                job.update(phase="complete", updated=time.time())
        except Exception as exc:
            message = str(exc) if isinstance(exc, FileWorkspaceError) else "文件服务中断，请核对远程目录。"
            with self.lock:
                job.update(phase="failed", updated=time.time(), message=message)
