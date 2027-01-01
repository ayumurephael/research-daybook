"""Read-only previews for in-memory OOXML files. No attachment storage or external links."""
from io import BytesIO
import re
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

MIB = 1024 * 1024
MAX_ROWS, MAX_COLS = 300, 40
MAX_SHEETS, MAX_BLOCKS = 8, 1000
MAX_CELLS, MAX_CHARS = 60_000, 240_000
_EXCEL_PART = re.compile(
    r"(?:\[Content_Types\]\.xml|xl/(?:workbook\.xml|_rels/workbook\.xml\.rels|"
    r"styles\.xml|sharedStrings\.xml|worksheets/[^/]+\.xml))"
)


class _PreviewError(ValueError):
    """A validation message safe to show to the user."""


def _check_package(package):
    parts = package.infolist()
    if len(parts) > 2048 or sum(p.file_size for p in parts) > 96 * MIB:
        raise _PreviewError("Office 文档解压后过大或部件过多，请下载查看。")
    if len(set(package.namelist())) != len(parts) or "[Content_Types].xml" not in package.namelist():
        raise _PreviewError("Office 文档的内部结构无效。")
    for part in parts:
        if part.flag_bits & 1:
            raise _PreviewError("加密文档无法预览，请下载查看。")
        if (part.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                or part.file_size > max(MIB, 250 * part.compress_size)):
            raise _PreviewError("文档压缩方式或压缩比例超出预览范围。")


def _xml(package, name):
    if package.getinfo(name).file_size > 8 * MIB:
        raise _PreviewError("文档单个 XML 部件超过 8 MiB，请下载查看。")
    data = package.read(name)
    # Accept ordinary UTF-8 OOXML only. DTDs and custom entities are never needed.
    if (b"\0" in data or b"<!DOCTYPE" in data or b"<!ENTITY" in data
            or re.match(br"""<\?xml[^?]*encoding\s*=\s*['"](?!utf-?8['"])""",
                        data.removeprefix(b"\xef\xbb\xbf"), re.I)):
        raise _PreviewError("不支持此文档的 XML 编码、DTD 或自定义实体。")
    # Limit package metadata before openpyxl constructs styles and sheet objects.
    if name == "xl/workbook.xml" and len(re.findall(br"<(?:[\w.-]+:)?sheet\b", data)) > 128:
        raise _PreviewError("工作表过多，请下载查看。")
    if data.count(b"<") > (400_000 if name.startswith("xl/worksheets/") else 180_000):
        raise _PreviewError("文档内部结构过于复杂，请下载查看。")
    return data


class _Budget:
    def __init__(self):
        self.chars = MAX_CHARS
        self.cells = MAX_CELLS
        self.truncated = False

    def text(self, value, limit=2048):
        value = "" if value is None else str(value)
        length = min(self.chars, limit)
        if len(value) > length:
            self.truncated = True
            value = value[:length - 1] + "…" if length else ""
        self.chars -= len(value)
        return value

    def full(self):
        return not self.cells or not self.chars


def _level(style):
    if not style:
        return 0
    if style.lower() in {"title", "标题"}:
        return 1
    match = re.fullmatch(r"(?:heading|标题)\s*([1-9])", style, re.I)
    return min(6, int(match[1])) if match else 0


def _word(package):
    from docx.oxml import parse_xml
    from docx.oxml.ns import qn
    from docx.text.paragraph import Paragraph

    # Only read the body and style names. Do not traverse relationships or expand merged cells.
    styles = {}
    if "word/styles.xml" in package.namelist():
        for style in parse_xml(_xml(package, "word/styles.xml")).findall(qn("w:style")):
            styles[style.styleId] = _level(style.name_val)
    body = parse_xml(_xml(package, "word/document.xml")).body
    blocks, budget = [], _Budget()
    for node in body:
        if len(blocks) >= MAX_BLOCKS or budget.full():
            budget.truncated = True
            break
        if node.tag == qn("w:p"):
            text = Paragraph(node, None).text
            if text.strip():
                level = styles.get(node.style) or _level(node.style)
                blocks.append(dict(type="paragraph", text=budget.text(text, 16_000), level=level))
        elif node.tag == qn("w:tbl"):
            rows = []
            for tr in node.tr_lst:
                if len(rows) >= MAX_ROWS or budget.full():
                    budget.truncated = True
                    break
                row = []
                for cell in tr.tc_lst:
                    if len(row) >= MAX_COLS or budget.full():
                        budget.truncated = True
                        break
                    row.append(budget.text("\n".join(Paragraph(p, None).text for p in cell.p_lst)))
                    budget.cells -= 1
                rows.append(row)
            if rows:
                blocks.append(dict(type="table", rows=rows))
    return dict(kind="word", blocks=blocks, truncated=budget.truncated)


def _workbook(package):
    from openpyxl import load_workbook

    # Repack only inspected XML. Exclude embedded files, VBA, drawings and external data.
    source = BytesIO()
    total = 0
    with ZipFile(source, "w") as clean:
        for part in package.infolist():
            if not _EXCEL_PART.fullmatch(part.filename):
                continue
            total += part.file_size
            if total > 32 * MIB:
                raise _PreviewError("工作簿数据超过预览容量，请下载查看。")
            clean.writestr(part.filename, _xml(package, part.filename))
    book = load_workbook(source, read_only=True, data_only=False, keep_links=False)
    sheets, budget, truncated = [], _Budget(), False
    try:
        for sheet in book.worksheets:
            if sheet.sheet_state != "visible":
                continue
            if len(sheets) >= MAX_SHEETS or budget.full():
                truncated = True
                break
            rows = []
            budget.truncated = (sheet.max_column or 0) > MAX_COLS or (sheet.max_row or 0) > MAX_ROWS
            cells = sheet.iter_rows(max_row=MAX_ROWS + 1, max_col=MAX_COLS + 1, values_only=True)
            for values in cells:
                if len(rows) >= MAX_ROWS or budget.full():
                    budget.truncated = True
                    break
                if values[MAX_COLS] is not None:
                    budget.truncated = True
                values = list(values[:MAX_COLS])
                while values and values[-1] is None:
                    values.pop()
                if len(values) > budget.cells:
                    budget.truncated = True
                    values = values[:budget.cells]
                budget.cells -= len(values)
                rows.append([budget.text(getattr(v, "text", v)) for v in values])
            while rows and not rows[-1]:
                rows.pop()
            sheets.append(dict(name=budget.text(sheet.title, 128), rows=rows, truncated=budget.truncated))
            truncated |= budget.truncated
    finally:
        book.close()
    if not sheets:
        raise _PreviewError("此工作簿没有可见的工作表。")
    return dict(kind="workbook", sheets=sheets, truncated=truncated)


def parse_office(raw: bytes, ext: str) -> dict:
    """Extract display-only text and tables. Never execute or recalculate formulas."""
    if ext not in (".docx", ".xlsx"):
        raise _PreviewError("只支持 DOCX 和 XLSX 预览。")
    if not isinstance(raw, bytes) or not raw.startswith(b"PK\x03\x04"):
        raise _PreviewError("Office 文档格式无效或已加密，请下载查看。")
    if len(raw) > 32 * MIB or raw.count(b"PK\x01\x02") > 2048:
        raise _PreviewError("文档超过 32 MiB 或部件过多，请下载查看。")
    try:
        with ZipFile(BytesIO(raw)) as package:
            _check_package(package)
            return _word(package) if ext == ".docx" else _workbook(package)
    except _PreviewError:
        raise
    except Exception as exc:
        raise ValueError("无法解析 Office 文档，请检查格式或下载查看。") from exc
