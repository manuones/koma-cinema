"""FastAPI backend for the Cinematic Guided View Manga Reader."""

from __future__ import annotations

import io
import logging
import os
import socket
import tempfile
from pathlib import Path

import qrcode
import qrcode.image.svg
from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .paths import FRONTEND_DIR
from .processor import BookProcessor

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

app = FastAPI(title="Koma Cinema — Guided View Manga Reader")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

processor = BookProcessor()


def _detect_lan_ip() -> str:
    """Return the local LAN IPv4 address for iPad/phone access."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.5)
        s.connect(("10.255.255.255", 1))
        ip = s.getsockname()[0]
        s.close()
        if ip and not ip.startswith("127."):
            return ip
    except Exception:
        pass
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127."):
                return ip
    except Exception:
        pass
    return "127.0.0.1"


class ProgressPayload(BaseModel):
    pageIndex: int
    panelIndex: int


@app.get("/api/network")
def get_network_info(request: Request) -> dict:
    lan_ip = _detect_lan_ip()
    port = request.url.port or int(os.environ.get("PORT", "8765"))
    lan_url = f"http://{lan_ip}:{port}"
    qr = qrcode.QRCode(border=1, box_size=6)
    qr.add_data(lan_url)
    qr.make(fit=True)
    img = qr.make_image(image_factory=qrcode.image.svg.SvgPathImage)
    buf = io.BytesIO()
    img.save(buf)
    svg_str = buf.getvalue().decode("utf-8")
    return {
        "lanIp": lan_ip,
        "port": port,
        "lanUrl": lan_url,
        "qrSvg": svg_str,
    }


@app.get("/api/books")
def list_books() -> dict:
    return {"books": processor.list_books()}


@app.post("/api/books/upload")
async def upload_book(file: UploadFile = File(...)) -> dict:
    filename = file.filename or "manga.pdf"
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="请上传 PDF 格式的漫画文件")

    title = Path(filename).stem
    with tempfile.NamedTemporaryFile(delete=False, suffix=".pdf") as tmp:
        tmp_path = Path(tmp.name)
        while True:
            chunk = await file.read(1024 * 1024)
            if not chunk:
                break
            tmp.write(chunk)

    try:
        manifest = processor.import_pdf(tmp_path, title=title, wait=False)
    except Exception as exc:
        logger.exception("Failed to import PDF %s", filename)
        raise HTTPException(status_code=400, detail=f"无法解析该 PDF 文件：{exc}") from exc
    finally:
        tmp_path.unlink(missing_ok=True)

    return {"book": manifest}


@app.get("/api/books/{book_id}")
def get_book(book_id: str) -> dict:
    book = processor.get_book(book_id)
    if not book:
        raise HTTPException(status_code=404, detail="未找到该漫画")
    return book


@app.put("/api/books/{book_id}/progress")
def update_progress(book_id: str, payload: ProgressPayload) -> dict:
    if not processor.book_dir(book_id).exists():
        raise HTTPException(status_code=404, detail="未找到该漫画")
    saved = processor.save_progress(book_id, payload.pageIndex, payload.panelIndex)
    return {"progress": saved}


@app.delete("/api/books/{book_id}")
def delete_book(book_id: str) -> dict:
    if not processor.delete_book(book_id):
        raise HTTPException(status_code=404, detail="未找到该漫画")
    return {"ok": True}


@app.get("/api/books/{book_id}/cover")
def get_cover(book_id: str):
    cover = processor.book_dir(book_id) / "cover.webp"
    if not cover.exists():
        raise HTTPException(status_code=404, detail="封面生成中")
    return FileResponse(cover, media_type="image/webp", headers={"Cache-Control": "public, max-age=3600"})


@app.get("/api/books/{book_id}/pages/{filename}")
def get_page_image(book_id: str, filename: str):
    if "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="非法文件名")
    img_path = processor.book_dir(book_id) / "pages" / filename
    if not img_path.exists():
        raise HTTPException(status_code=404, detail="页面尚未渲染完成")
    return FileResponse(
        img_path,
        media_type="image/webp",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


if FRONTEND_DIR.exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIR)), name="assets")


@app.get("/")
def serve_index():
    index = FRONTEND_DIR / "index.html"
    if not index.exists():
        return JSONResponse({"message": "Frontend not built yet"}, status_code=200)
    return FileResponse(index, media_type="text/html")
