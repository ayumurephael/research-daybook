"""Read one validated Linux file. Only a small JPEG or an empty response leaves the worker."""
import io
import json
import os
import stat
import sys


def revision(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid,
            info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def read_image(request):
    root, path = request["root"], request["path"]
    if not root.startswith("/") or len(root) > 4096 or len(path) > 4096:
        raise ValueError
    parts = root[1:].split("/") + path.split("/")
    for part in parts:
        if (not part or part in {".", "..", ".research-daybook-trash"} or
                part.startswith(".daybook-upload-") or any(ord(c) < 32 or ord(c) == 127 for c in part)):
            raise ValueError
        part.encode("utf-8")  # Reject unpaired surrogates before filesystem encoding.
    expected = tuple(request[key] for key in ("size", "modified", "uid", "gid", "mode"))
    if (not all(type(n) is int for n in expected) or not 0 < expected[0] <= 32 * 1024**2 or
            not stat.S_ISREG(expected[-1]) or not path.lower().endswith((".jpg", ".jpeg", ".png", ".webp"))):
        raise ValueError

    # Pin every directory, including each component of the configured login root.
    flags = getattr(os, "O_PATH", os.O_RDONLY) | os.O_DIRECTORY | os.O_NOFOLLOW
    directory = os.open("/" + parts[0], flags)
    try:
        for name in parts[1:-1]:
            child = os.open(name, flags, dir_fd=directory)
            os.close(directory)
            directory = child
        name = parts[-1]
        before = os.stat(name, dir_fd=directory, follow_symlinks=False)
        if (before.st_size, int(before.st_mtime), before.st_uid, before.st_gid, before.st_mode) != expected:
            raise ValueError
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY
        with os.fdopen(os.open(name, flags, dir_fd=directory), "rb") as source:
            key = revision(before)
            if revision(os.fstat(source.fileno())) != key:
                raise ValueError
            data = source.read(before.st_size + 1)
            if (len(data) != before.st_size or revision(os.fstat(source.fileno())) != key or
                    revision(os.stat(name, dir_fd=directory, follow_symlinks=False)) != key):
                raise ValueError
            return data
    finally:
        os.close(directory)


def thumbnail(data):
    from PIL import Image, ImageOps

    resample = getattr(Image, "Resampling", Image).LANCZOS
    with Image.open(io.BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as source:
        if source.width * source.height > 40_000_000:
            raise ValueError
        source.thumbnail((960, 960), resample)
        rgba = ImageOps.exif_transpose(source).convert("RGBA")
        image = Image.new("RGB", rgba.size, "white")
        image.paste(rgba, mask=rgba.getchannel("A"))
    while True:
        output = io.BytesIO()
        image.save(output, "JPEG", quality=75)
        if output.tell() <= 240 * 1024:
            return output.getvalue()
        side = int(max(image.size) * 0.8)
        image.thumbnail((side, side), resample)


def main():
    import resource
    import signal
    import warnings

    signal.alarm(12)
    limit = min([5] + [n for n in resource.getrlimit(resource.RLIMIT_CPU) if n >= 0])
    resource.setrlimit(resource.RLIMIT_CPU, (limit, limit))
    # A decoder such as WebP may allocate a canvas before Image.open returns dimensions.
    memory = min([1024**3] + [n for n in resource.getrlimit(resource.RLIMIT_AS) if n >= 0])
    resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
    warnings.simplefilter("ignore")
    request = json.loads(sys.stdin.readline(65536))
    sys.stdout.buffer.write(thumbnail(read_image(request)))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(1)
