"""Fixed, isolated Python worker sent to the authenticated Linux file server."""
import errno
import hashlib
import json
import os
import pwd
import re
import sqlite3
import stat
import sys
import time
from contextlib import closing, contextmanager


class Changed(Exception):
    pass


def write_frame(data):
    print(json.dumps(data, ensure_ascii=True), flush=True)


class Counts:
    def __init__(self, emit):
        self.emit = emit
        self.scanned = 0
        self.removed = 0
        self.total = None
        self.last = 0

    def send(self, phase, force=False, **extra):
        now = time.monotonic()
        if force or now - self.last >= 0.25:
            self.emit(dict(phase=phase, scanned=self.scanned, removed=self.removed, total=self.total, **extra))
            self.last = now


def valid_name(name):
    if (not name or name in {".", "..", ".research-daybook-trash"} or "/" in name or
            name.startswith(".daybook-upload-") or any(ord(ch) < 32 or ord(ch) == 127 for ch in name)):
        raise Changed("目录中有受保护或无效的项目名称。")


@contextmanager
def directory_at(base, path):
    fd = os.dup(base)
    try:
        for part in path.split("/") if path else ():
            next_fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = next_fd
        yield fd
    finally:
        os.close(fd)


def signature(st):
    # Some network filesystems return inode numbers above SQLite's signed integer range.
    return (st.st_dev, str(st.st_ino), st.st_mode, st.st_uid, st.st_gid, st.st_size, st.st_mtime_ns)


def listed_revision(path, st):
    identity = (path, st.st_mode, st.st_size, int(st.st_mtime), st.st_uid, st.st_gid)
    return hashlib.sha256(repr(identity).encode("utf-8")).hexdigest()[:24]


def nested_mounts(target):
    points = set()
    with open("/proc/self/mountinfo", "rb") as mounts:
        for line in mounts:
            field = re.sub(br"\\([0-7]{3})", lambda m: bytes([int(m.group(1), 8)]), line.split()[4])
            path = os.fsdecode(field)
            if path == target or path.startswith(target + "/"):
                points.add(path)
    return points


def check_anchor(fd, absolute, identity):
    if signature(os.fstat(fd))[:2] != identity or os.path.realpath("/proc/self/fd/%d" % fd) != absolute:
        raise Changed("目录已移走或被替换，请核对后再操作。")


def scan(plan, root_fd, target, root_stat, counts):
    plan.execute("""CREATE TABLE nodes (id INTEGER PRIMARY KEY, parent INTEGER, path TEXT, folder INTEGER,
                    dev INTEGER, ino TEXT, mode INTEGER, uid INTEGER, gid INTEGER, size INTEGER, mtime INTEGER)""")
    insert = "INSERT INTO nodes(parent,path,folder,dev,ino,mode,uid,gid,size,mtime) VALUES(?,?,?,?,?,?,?,?,?,?)"
    plan.execute(insert, (None, "", 1) + signature(root_stat))
    counts.scanned = 1
    counts.send("scanning", True)
    cursor = 0
    while True:
        row = plan.execute("SELECT id,path,dev,ino FROM nodes WHERE id>? AND folder=1 ORDER BY id LIMIT 1",
                           (cursor,)).fetchone()
        if row is None:
            break
        cursor, path, dev, ino = row
        absolute = os.path.join(target, path) if path else target
        with directory_at(root_fd, path) as fd:
            check_anchor(fd, absolute, (dev, ino))
            # Python 3.6 supports openat but not scandir(fd). procfs keeps this
            # iterator anchored to the already verified open directory.
            with os.scandir("/proc/self/fd/%d" % fd) as children:
                for child in children:
                    valid_name(child.name)
                    st = child.stat(follow_symlinks=False)
                    if st.st_dev != root_stat.st_dev:
                        raise Changed("目录包含单独挂载的文件系统，请先核对挂载位置。")
                    relative = os.path.join(path, child.name)
                    plan.execute(insert, (cursor, relative, stat.S_ISDIR(st.st_mode)) + signature(st))
                    counts.scanned += 1
                    counts.send("scanning")
    plan.commit()


def remove_contents(plan, root_fd, target, counts):
    rows = plan.execute("""SELECT n.path,n.folder,n.dev,n.ino,n.mode,n.uid,n.gid,n.size,n.mtime,
                                  p.id,p.path,p.dev,p.ino
                           FROM nodes n JOIN nodes p ON n.parent=p.id ORDER BY n.id DESC""")
    # Each directory's children were inserted together. Reuse its checked handle for that group.
    from itertools import groupby
    for parent, children in groupby(rows, key=lambda row: row[9:]):
        _, relative, dev, ino = parent
        with directory_at(root_fd, relative) as fd:
            absolute = os.path.join(target, relative) if relative else target
            check_anchor(fd, absolute, (dev, ino))
            for row in children:
                name = os.path.basename(row[0])
                snapshot = row[2:9]
                current = signature(os.stat(name, dir_fd=fd, follow_symlinks=False))
                if current[:5] != snapshot[:5] or (not row[1] and current != snapshot):
                    raise Changed("扫描后项目已变化，已停止删除。")
                if row[1]:
                    os.rmdir(name, dir_fd=fd)
                else:
                    os.unlink(name, dir_fd=fd)
                counts.removed += 1
                counts.send("deleting")


def run(request, counts):
    root, path = request["root"], request["path"]
    parts = path.split("/")
    for part in parts:
        valid_name(part)
    if (not os.path.isabs(root) or root == "/" or os.path.realpath(root) != root or
            request["confirm"] != parts[-1] or pwd.getpwuid(os.geteuid()).pw_name != request["username"]):
        raise Changed("账号、根目录或确认名称不匹配。")
    target = os.path.join(root, path)
    if nested_mounts(target):
        raise Changed("目标本身或其中的项目是挂载点，请先核对。")
    base = os.open("/", os.O_RDONLY | os.O_DIRECTORY)
    try:
        parent = os.path.dirname(target)
        with directory_at(base, parent.lstrip("/")) as parent_fd, directory_at(parent_fd, parts[-1]) as root_fd:
            original = os.fstat(root_fd)
            if listed_revision(path, original) != request["rev"]:
                raise Changed("目录版本已变化，请刷新后再确认。")
            with closing(sqlite3.connect("")) as plan:
                scan(plan, root_fd, target, original, counts)
                current = os.stat(parts[-1], dir_fd=parent_fd, follow_symlinks=False)
                if signature(current) != signature(original) or nested_mounts(target):
                    raise Changed("扫描期间目录或挂载状态已变化。")
                counts.total = counts.scanned
                counts.send("deleting", True)
                remove_contents(plan, root_fd, target, counts)
                check_anchor(root_fd, target, signature(original)[:2])
                if signature(os.stat(parts[-1], dir_fd=parent_fd, follow_symlinks=False))[:2] != signature(original)[:2]:
                    raise Changed("所选目录已被替换。")
                os.rmdir(parts[-1], dir_fd=parent_fd)
                counts.removed += 1
                counts.send("complete", True)
    finally:
        os.close(base)


def main():
    if not os.path.isdir("/proc/self/fd") or not os.path.isfile("/proc/self/mountinfo"):
        return 2
    counts = Counts(write_frame)
    write_frame({"ready": 1})
    try:
        run(json.loads(sys.stdin.buffer.readline(131072)), counts)
    except Exception as exc:
        status = 409
        if isinstance(exc, Changed):
            message = str(exc)
        elif isinstance(exc, OSError):
            messages = {
                errno.EACCES: (403, "账号对该项目没有删除权限。"), errno.EPERM: (403, "文件系统拒绝删除该项目。"),
                errno.EROFS: (403, "目录所在的文件系统只读。"), errno.ENOENT: (409, "扫描到的项目已经消失。"),
                errno.ENOTEMPTY: (409, "目录中出现了新项目或仍被占用的文件。"), errno.EBUSY: (409, "文件系统报告项目正在使用。"),
                errno.ENOSPC: (507, "服务器临时目录空间不足。"),
            }
            status, message = messages.get(exc.errno, (502, "服务器文件系统未能完成操作。"))
        else:
            status, message = 502, "服务器未能完成目录扫描或删除。"
        counts.send("failed", True, status=status, message=message)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
