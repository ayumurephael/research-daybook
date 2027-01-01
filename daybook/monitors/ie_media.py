"""Bounded, read-only image and PDF previews, without creating files on disk."""
from contextlib import closing
from io import BytesIO
import math
import re
import threading

from daybook.monitors.ie_preview import VIEW_LIMIT

# All process-local PDFium users must hold this for the entire document lifetime.
PDF_LOCK = threading.RLock()
MAX_PIXELS = 40_000_000
FORMATS = {
    ".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".webp": "WEBP",
    ".gif": "GIF", ".bmp": "BMP", ".tif": "TIFF", ".tiff": "TIFF", ".ico": "ICO",
}
IMAGE_TYPES = set(FORMATS) | {".svg"}


class _PreviewError(ValueError):
    pass


def _check(raw):
    if not isinstance(raw, bytes) or not raw:
        raise _PreviewError("文件为空，无法预览。")
    if len(raw) > VIEW_LIMIT:
        raise _PreviewError("预览文件不能超过 32 MiB，请下载查看。")


def _dimensions(width, height):
    if not (0 < width <= 32768 and 0 < height <= 32768 and width * height <= MAX_PIXELS):
        raise _PreviewError("图片尺寸超出预览范围，最多支持 4000 万像素。")


def _png(image):
    with BytesIO() as result:
        image.save(result, "PNG", compress_level=3)
        if result.tell() > VIEW_LIMIT:
            raise _PreviewError("转换后的图片过大，请下载原始文件查看。")
        return result.getvalue()


def _svg(raw):
    # lxml is installed with python-docx. Parse without loading the standard SVG
    # external DTD used by Matplotlib. Never return the prolog or a live document.
    from lxml import etree

    if b"\0" in raw or b"<!ENTITY" in raw or raw.count(b"<") > 150_000:
        raise _PreviewError("此 SVG 使用了不支持的实体、编码或复杂结构。")
    parser = etree.XMLParser(resolve_entities=False, load_dtd=False, no_network=True,
                             remove_comments=True, remove_pis=True)
    root = etree.fromstring(raw, parser)
    if root.tag == "svg":
        root.set("xmlns", "http://www.w3.org/2000/svg")
    elif root.tag != "{http://www.w3.org/2000/svg}svg":
        raise _PreviewError("无法识别 SVG 图像。")
    # Convert common absolute lengths to CSS pixels, including Matplotlib's pt.
    units = {"": 1, "px": 1, "pt": 96/72, "cm": 96/2.54, "mm": 96/25.4, "in": 96}
    dims = []
    for attr in ("width", "height"):
        value = root.get(attr, "").strip()
        match = re.fullmatch(r"(\+?[\d.]+(?:e[+-]?\d+)?)(px|pt|cm|mm|in)?", value, re.I)
        if match:
            size = float(match[1]) * units[(match[2] or "").lower()]
            _dimensions(size, 1)
            dims.append(size)
    if len(dims) == 2:
        _dimensions(*dims)
    # Keep local paint/clip references (url(#id)); discard remote CSS resources.
    external = re.compile(r"""@import|url\s*\(\s*["']?(?![\s"'#])""", re.I)
    for node in root.iter():
        tag = etree.QName(node).localname.lower()
        if tag in {"script", "foreignobject", "iframe", "embed", "object", "set"} or tag.startswith("animate"):
            raise _PreviewError("此 SVG 包含交互或动态内容，请下载查看。")
        for key, value in list(node.attrib.items()):
            name = etree.QName(key).localname.lower()
            if name.startswith("on"):
                raise _PreviewError("此 SVG 包含事件脚本，无法安全预览。")
            if name in {"style", "fill", "stroke", "filter", "clip-path", "mask", "cursor"} and external.search(value):
                del node.attrib[key]
            elif name in {"src", "href", "base"} and not value.startswith("#"):
                if tag != "image" or not re.match(r"data:image/(png|jpeg|gif|webp);base64,", value, re.I):
                    del node.attrib[key]
        if tag == "style" and node.text and external.search(node.text):
            raise _PreviewError("此 SVG 引用了外部样式，请下载查看。")
    # Consumer must use an <img> data URL, never inline markup.
    return etree.tostring(root, encoding="utf-8"), "image/svg+xml"


def image_bytes(raw: bytes, ext: str) -> tuple[bytes, str]:
    """Preserve browser-native formats and animated GIFs. Convert other first frames."""
    from PIL import Image

    _check(raw)
    try:
        if ext == ".svg":
            return _svg(raw)
        fmt = FORMATS.get(ext)
        if not fmt:
            raise _PreviewError("不支持这种图片格式，请下载查看。")
        with Image.open(BytesIO(raw), formats=[fmt]) as im:
            _dimensions(*im.size)
            if fmt in {"PNG", "JPEG", "WEBP", "GIF"}:
                im.verify()
                return raw, "image/" + fmt.lower()
            with im.convert("RGBA") as converted:
                return _png(converted), "image/png"
    except _PreviewError:
        raise
    except Exception as exc:
        raise ValueError("图片损坏、尺寸过大或格式与扩展名不匹配。") from exc


def pdf_page(raw: bytes, page: int) -> tuple[bytes, int]:
    """Render one 1-based page, with a 2400 px long-edge cap and no form scripts."""
    import pypdfium2 as pdfium

    _check(raw)
    if not raw.startswith(b"%PDF-") or type(page) is not int or page < 1:
        raise ValueError("需要有效的 PDF 文件，页码从 1 开始。")
    try:
        with PDF_LOCK, closing(pdfium.PdfDocument(raw)) as doc:
            total = len(doc)
            if not total or page > total:
                raise _PreviewError(f"页码超出范围，文档共 {total} 页。")
            with closing(doc[page - 1]) as current:
                size = current.get_size()
                if not all(math.isfinite(v) and v > 0 for v in size):
                    raise _PreviewError("PDF 页面尺寸无效。")
                scale = min(2.0, math.nextafter(2400.0 / max(size), 0.0))
                with closing(current.render(scale=scale, may_draw_forms=False)) as bitmap:
                    with bitmap.to_pil() as image:
                        return _png(image), total
    except _PreviewError:
        raise
    except Exception as exc:
        raise ValueError("无法读取 PDF，文件可能已损坏或需要密码。") from exc
