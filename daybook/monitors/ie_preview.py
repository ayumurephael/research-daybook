"""Bounded reads and read-only decoders for the remote file viewer."""

from __future__ import annotations

import codecs
import re
import threading
import time
from collections import OrderedDict

VIEW_LIMIT = 32 * 1024 * 1024
_BOM = (
    (codecs.BOM_UTF32_LE, "utf-32", "UTF-32 LE"),
    (codecs.BOM_UTF32_BE, "utf-32", "UTF-32 BE"),
    (codecs.BOM_UTF16_LE, "utf-16", "UTF-16 LE"),
    (codecs.BOM_UTF16_BE, "utf-16", "UTF-16 BE"),
    (codecs.BOM_UTF8, "utf-8-sig", "UTF-8 BOM"),
)


def decode_text(data, truncated):
    """Preserve UTF-8 edits. Other encodings are strictly read-only."""
    def decode(codec):
        return codecs.getincrementaldecoder(codec)().decode(data, final=not truncated)

    for bom, codec, label in _BOM:
        if data.startswith(bom):
            text = decode(codec)
            break
    else:
        try:
            text, label = decode("utf-8"), "UTF-8"
        except UnicodeDecodeError:
            text, label = decode("gb18030"), "GB18030 / GBK"
    if "\0" in text or (not label.startswith("UTF-8") and re.search(r"[\x01-\x07\x0e-\x1a\x1c-\x1f]", text)):
        raise ValueError("非文本文件")
    return text, label


def read_bounded(source, item, *, prefix=b'', progress=None):
    size = item["size"]
    if size is None or size < 0:
        raise ValueError("服务器未返回有效的文件大小，请刷新目录后重试。")
    if size > VIEW_LIMIT:
        raise ValueError("文件超过 32 MiB，请下载原文件查看。")
    # The SFTP prefetch end offset is absolute. Stay below the SSH channel
    # window, with at most 56 in-flight requests, including after a hover.
    chunks = bytearray(prefix)
    changed = "读取期间文件大小已变化，请重新读取。"
    while len(chunks) < size:
        end = min(size, len(chunks) + 1792 * 1024)
        if end - len(chunks) > 32 * 1024:
            source.prefetch(file_size=end)
        while len(chunks) < end:
            packet = source.read(min(64 * 1024, end - len(chunks)))
            if not packet:
                raise ValueError(changed)
            chunks.extend(packet)
            if progress:
                progress(packet)
    if source.read(1):
        raise ValueError(changed)
    return bytes(chunks)


# Reopen and authorize the SFTP file before every page. Only reuse bytes when
# the caller presents the matching revision. An explicit reload always rereads.
_pdf_cache = OrderedDict()
_cache_lock = threading.Lock()


def pdf_bytes(source, item, scope, revision):
    if revision and revision != item["rev"]:
        raise ValueError("PDF 已更新，请重新读取后再翻页。")
    key = (*scope, item["path"], item["rev"])
    with _cache_lock:
        now = time.monotonic()
        for stale in [k for k, (expires, _) in _pdf_cache.items() if expires <= now]:
            del _pdf_cache[stale]
        if revision and key in _pdf_cache:
            _pdf_cache.move_to_end(key)
            return _pdf_cache[key][1]
    raw = read_bounded(source, item)
    with _cache_lock:
        _pdf_cache[key] = (time.monotonic() + 120, raw)
        _pdf_cache.move_to_end(key)
        while len(_pdf_cache) > 2:
            _pdf_cache.popitem(last=False)
    return raw
