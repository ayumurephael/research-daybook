"""Local attachment parsing and bounded, on-demand PDF/image vision input."""
import base64
import csv
import io
import json
import uuid
import zipfile
from pathlib import Path
from daybook import server as core

EXTENSIONS={".pdf",".docx",".txt",".md",".markdown",".csv",".xlsx",".png",".jpg",".jpeg",".gif",".webp",".bmp"}
MAX_FILE=20*1024*1024
MAX_TEXT=5_000_000


def uploads_dir():
    path=core.DATA_DIR/"uploads"; path.mkdir(parents=True,exist_ok=True)
    return path


def safe_path(relative):
    root=uploads_dir().resolve(); path=(root/relative).resolve()
    if not path.is_relative_to(root): raise ValueError("附件路径无效")
    return path


def validate_zip(path):
    with zipfile.ZipFile(path) as z:
        if len(z.infolist())>10000 or sum(x.file_size for x in z.infolist())>150*1024*1024:
            raise ValueError("压缩文档解压体积过大")


def image_data(path):
    from PIL import Image
    with Image.open(path) as image:
        image.seek(0); image.load(); image.thumbnail((2048,2048))
        if image.mode!="RGB":
            rgba=image.convert("RGBA"); background=Image.new("RGB",rgba.size,"white"); background.paste(rgba,mask=rgba.getchannel("A")); image=background
        output=io.BytesIO(); image.save(output,format="JPEG",quality=88)
    return "data:image/jpeg;base64,"+base64.b64encode(output.getvalue()).decode()


def parse_file(path,ext):
    metadata={}; text=""
    if ext in {".png",".jpg",".jpeg",".gif",".webp",".bmp"}:
        from PIL import Image
        with Image.open(path) as image:
            if image.width*image.height>40_000_000: raise ValueError("图片超过 4000 万像素")
            image.verify()
        with Image.open(path) as image: metadata={"width":image.width,"height":image.height,"frames":getattr(image,"n_frames",1)}
        return "",metadata,"image"
    if ext==".pdf":
        from pypdf import PdfReader
        pdf=PdfReader(path)
        if pdf.is_encrypted and not pdf.decrypt(""): raise ValueError("请先解密密码保护的 PDF")
        if len(pdf.pages)>500: raise ValueError("PDF 超过 500 页，请拆分后上传")
        pages=[]
        for i,page in enumerate(pdf.pages):
            value=page.extract_text() or ""
            pages.append({"page":i+1,"text":value})
        text="\n\n".join(f"[第 {p['page']} 页]\n{p['text']}" for p in pages)
        metadata={"pageCount":len(pages),"pages":pages,"scannedPages":[p["page"] for p in pages if len(p["text"].strip())<30]}
    elif ext==".docx":
        validate_zip(path)
        from docx import Document
        doc=Document(path)
        text="\n".join([p.text for p in doc.paragraphs]+["\t".join(c.text for c in row.cells) for table in doc.tables for row in table.rows])
        metadata={"paragraphs":len(doc.paragraphs),"tables":len(doc.tables)}
    elif ext==".xlsx":
        validate_zip(path)
        from openpyxl import load_workbook
        workbook=load_workbook(path,read_only=True,data_only=False)
        chunks=[]; cells=0; sheets=[]
        try:
            for sheet in workbook:
                rows=[]
                for row in sheet.iter_rows(values_only=True):
                    cells+=len(row)
                    if cells>300000: raise ValueError("表格超过 30 万单元格，请拆分上传")
                    rows.append("\t".join("" if v is None else str(v) for v in row))
                sheets.append({"name":sheet.title,"rows":len(rows)})
                chunks.append("[工作表 "+sheet.title+"]\n"+"\n".join(rows))
            text="\n\n".join(chunks); metadata={"sheets":sheets,"cells":cells,"formulas":"保留公式文本；未重新计算"}
        finally: workbook.close()
    else:
        raw=path.read_bytes()
        for encoding in (("utf-16",) if raw.startswith((b"\xff\xfe",b"\xfe\xff")) else ("utf-8-sig","gb18030")):
            try: text=raw.decode(encoding); break
            except UnicodeError: continue
        else: raise ValueError("无法识别文本编码，请使用 UTF-8")
        if "\x00" in text: raise ValueError("文件不是有效文本")
        if ext==".csv":
            rows=list(csv.reader(io.StringIO(text))); metadata={"rows":len(rows),"columns":max(map(len,rows),default=0)}
        else: metadata={"lines":len(text.splitlines())}
    if len(text)>MAX_TEXT: raise ValueError("解析文本超过 500 万字符，请拆分文件")
    return text,metadata,ext.lstrip(".")


def upload(payload):
    name=Path(str(payload.get("filename") or "attachment")).name
    ext=Path(name).suffix.lower()
    if ext not in EXTENSIONS: raise ValueError("暂不支持该格式；支持 PDF、DOCX、TXT/MD、CSV/XLSX 和常见图片")
    try: raw=base64.b64decode(payload.get("data",""),validate=True)
    except Exception as exc: raise ValueError("附件编码无效") from exc
    if not raw or len(raw)>MAX_FILE: raise ValueError("单个文件须为 1 byte 至 20 MiB")
    uid=str(uuid.uuid4()); folder=uploads_dir()/uid; folder.mkdir()
    relative=uid+"/original"+ext; path=safe_path(relative); path.write_bytes(raw)
    try:
        text,metadata,kind=parse_file(path,ext)
        cid=str(payload.get("conversationId") or "").strip() or None
        with core.connect() as conn:
            if cid and not conn.execute("SELECT 1 FROM agent_conversations WHERE id=?",(cid,)).fetchone(): raise ValueError("附件会话不存在")
            conn.execute("INSERT INTO agent_uploads VALUES (?,?,?,?,?,?,?,?,?)",(uid,cid,name,relative,kind,len(raw),text,json.dumps(metadata,ensure_ascii=False),core.now_iso()))
        return info(uid)
    except Exception:
        path.unlink(missing_ok=True); folder.rmdir()
        raise


def row(upload_id,conversation_id=None):
    with core.connect() as conn: result=conn.execute("SELECT * FROM agent_uploads WHERE id=?",(str(upload_id),)).fetchone()
    if not result: raise ValueError("附件不存在")
    value=dict(result)
    if conversation_id is not None and value["conversation_id"] not in {None,conversation_id}: raise ValueError("附件不属于当前会话")
    value["metadata"]=json.loads(value["metadata"]); return value


def info(upload_id):
    value=row(upload_id); metadata={k:v for k,v in value["metadata"].items() if k!="pages"}
    return {"id":value["id"],"name":value["name"],"kind":value["kind"],"bytes":value["bytes"],
            "characters":len(value["extracted"]),"metadata":metadata,"status":"ready","url":f"/api/agent/uploads/{value['id']}/file"}


def associate(ids,conversation_id):
    for uid in ids:
        row(uid,conversation_id)
        with core.connect() as conn: conn.execute("UPDATE agent_uploads SET conversation_id=? WHERE id=? AND conversation_id IS NULL",(conversation_id,uid))


def read_attachment(upload_id,start=0,length=12000,pages=None,vision=False,conversation_id=None):
    value=row(upload_id,conversation_id); text=value["extracted"]
    start=max(0,int(start)); length=max(1,min(int(length),30000))
    result={"id":value["id"],"name":value["name"],"kind":value["kind"],
            "text":text[start:start+length],"offset":start,"totalCharacters":len(text),"hasMore":start+length<len(text)}
    images=[]
    if value["kind"]=="image":
        images=[{"page":1,"image_url":image_data(safe_path(value["path"]))}]
    if value["kind"]=="pdf" and pages:
        selected=sorted(set(int(p) for p in pages))
        if len(selected)>8: raise ValueError("一次最多读取 8 个 PDF 页；可以分批读取")
        all_pages=value["metadata"]["pages"]
        if any(p<1 or p>len(all_pages) for p in selected): raise ValueError("PDF 页码超出范围")
        result["pages"]=[all_pages[p-1] for p in selected]
        if vision:
            from daybook.monitors.ie_media import PDF_LOCK
            with PDF_LOCK:
                import pypdfium2 as pdfium
                pdf=pdfium.PdfDocument(safe_path(value["path"]))
                try:
                    for p in selected:
                        page=pdf[p-1]
                        try:
                            bitmap=page.render(scale=1.5)
                            try:
                                image=bitmap.to_pil(); image.thumbnail((2048,2048))
                                buffer=io.BytesIO(); image.convert("RGB").save(buffer,"JPEG",quality=88)
                                images.append({"page":p,"image_url":"data:image/jpeg;base64,"+base64.b64encode(buffer.getvalue()).decode()})
                            finally: bitmap.close()
                        finally: page.close()
                finally: pdf.close()
    if images: result["_vision"]=images
    return result


def initial_content(ids,conversation_id):
    parts=[]
    for uid in ids:
        value=row(uid,conversation_id)
        pages=[1] if value["kind"]=="pdf" and value["metadata"]["pageCount"] else None
        result=read_attachment(uid,length=8000,pages=pages,vision=bool(pages),conversation_id=conversation_id)
        images=result.pop("_vision",[])
        parts.append({"type":"text","text":"附件资料（完整内容可用 read_attachment 分页读取）：\n"+json.dumps(result,ensure_ascii=False)})
        for image in images:
            parts.append({"type":"text","text":f"附件 {value['name']} 第 {image['page']} 页"})
            parts.append({"type":"image_url","image_url":{"url":image["image_url"]}})
    return parts
