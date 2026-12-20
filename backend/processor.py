"""Progressive PDF renderer and background AI panel extraction pipeline."""

from __future__ import annotations

import json
import logging
import os
import shutil
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional

import pymupdf
from PIL import Image

from .detector import MangaPanelDetector
from .paths import BOOKS_DIR, DATA_DIR, MODEL_PATH, RESOURCE_DIR

logger = logging.getLogger(__name__)

BASE_DIR = RESOURCE_DIR
BOOKS_DIR.mkdir(parents=True, exist_ok=True)


def _atomic_write_json(path: Path, data: dict) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _read_json(path: Path) -> Optional[dict]:
    if not path.exists():
        return None
    try:
        with path.open("r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


class BookProcessor:
    """Manages books, progressive background processing, and reading progress."""

    def __init__(self) -> None:
        self._detector: Optional[MangaPanelDetector] = None
        self._detector_lock = threading.Lock()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="manga-worker")
        self._active_jobs: Dict[str, threading.Event] = {}

    def get_detector(self) -> MangaPanelDetector:
        if self._detector is None:
            with self._detector_lock:
                if self._detector is None:
                    self._detector = MangaPanelDetector(MODEL_PATH)
        return self._detector

    def book_dir(self, book_id: str) -> Path:
        return BOOKS_DIR / book_id

    def manifest_path(self, book_id: str) -> Path:
        return self.book_dir(book_id) / "manifest.json"

    def progress_path(self, book_id: str) -> Path:
        return self.book_dir(book_id) / "progress.json"

    def list_books(self) -> List[dict]:
        books: List[dict] = []
        if not BOOKS_DIR.exists():
            return books
        for d in sorted(BOOKS_DIR.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
            if not d.is_dir():
                continue
            manifest = _read_json(d / "manifest.json")
            if not manifest:
                continue
            progress = _read_json(d / "progress.json") or {"pageIndex": 0, "panelIndex": 0, "updatedAt": 0}
            books.append(
                {
                    "id": manifest["id"],
                    "title": manifest["title"],
                    "status": manifest.get("status", "ready"),
                    "totalPages": manifest.get("totalPages", 0),
                    "processedPages": manifest.get("processedPages", 0),
                    "totalPanels": manifest.get("totalPanels", 0),
                    "createdAt": manifest.get("createdAt", 0),
                    "hasCover": (d / "cover.webp").exists(),
                    "error": manifest.get("error"),
                    "progress": progress,
                }
            )
        return books

    def get_book(self, book_id: str) -> Optional[dict]:
        manifest = _read_json(self.manifest_path(book_id))
        if not manifest:
            return None
        progress = _read_json(self.progress_path(book_id)) or {"pageIndex": 0, "panelIndex": 0, "updatedAt": 0}
        return {**manifest, "progress": progress}

    def save_progress(self, book_id: str, page_index: int, panel_index: int) -> dict:
        data = {
            "pageIndex": max(0, int(page_index)),
            "panelIndex": max(0, int(panel_index)),
            "updatedAt": time.time(),
        }
        _atomic_write_json(self.progress_path(book_id), data)
        return data

    def delete_book(self, book_id: str) -> bool:
        bdir = self.book_dir(book_id)
        if not bdir.exists():
            return False
        cancel_ev = self._active_jobs.get(book_id)
        if cancel_ev is not None:
            cancel_ev.set()
        shutil.rmtree(bdir, ignore_errors=True)
        return True

    def import_pdf(self, pdf_path: Path, title: Optional[str] = None, wait: bool = False) -> dict:
        """Create a book entry from a PDF file and enqueue progressive AI panel detection."""
        book_id = uuid.uuid4().hex[:10]
        bdir = self.book_dir(book_id)
        pages_dir = bdir / "pages"
        pages_dir.mkdir(parents=True, exist_ok=True)

        dest_pdf = bdir / "source.pdf"
        shutil.copy2(pdf_path, dest_pdf)

        book_title = (title or pdf_path.stem).strip() or "Untitled Manga"

        doc = pymupdf.open(str(dest_pdf))
        total_pages = len(doc)
        doc.close()

        manifest = {
            "id": book_id,
            "title": book_title,
            "status": "processing",
            "totalPages": total_pages,
            "processedPages": 0,
            "totalPanels": 0,
            "createdAt": time.time(),
            "error": None,
            "pages": [],
        }
        _atomic_write_json(self.manifest_path(book_id), manifest)
        _atomic_write_json(self.progress_path(book_id), {"pageIndex": 0, "panelIndex": 0, "updatedAt": time.time()})

        cancel_ev = threading.Event()
        self._active_jobs[book_id] = cancel_ev
        future = self._executor.submit(self._process_book_worker, book_id, cancel_ev)
        if wait:
            future.result()
            return self.get_book(book_id) or manifest
        return manifest

    def _process_book_worker(self, book_id: str, cancel_ev: threading.Event) -> None:
        bdir = self.book_dir(book_id)
        pdf_path = bdir / "source.pdf"
        pages_dir = bdir / "pages"
        manifest = _read_json(self.manifest_path(book_id))
        if not manifest:
            return

        t0 = time.time()
        try:
            detector = self.get_detector()
            doc = pymupdf.open(str(pdf_path))
            total_pages = len(doc)
            manifest["totalPages"] = total_pages
            pages_meta: List[dict] = []
            total_panels = 0

            for idx in range(total_pages):
                if cancel_ev.is_set() or not bdir.exists():
                    logger.info("Cancelled processing for book %s", book_id)
                    doc.close()
                    return

                page = doc[idx]
                rect = page.rect
                # Render crisp image ~1600px wide (max 2.2x zoom for Retina displays)
                target_w = 1600.0
                scale = min(2.2, max(1.2, target_w / max(rect.width, 1.0)))
                mat = pymupdf.Matrix(scale, scale)
                pix = page.get_pixmap(matrix=mat, alpha=False)
                img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)

                # Save cover thumbnail from page 0
                if idx == 0:
                    cover = img.copy()
                    cover.thumbnail((520, 780), Image.Resampling.LANCZOS)
                    cover.save(bdir / "cover.webp", "WEBP", quality=85)

                # Save full-res page image as WebP
                img_filename = f"{idx:04d}.webp"
                img.save(pages_dir / img_filename, "WEBP", quality=88, method=4)

                # Run AI panel detection + RTL sort
                panels = detector.detect_panels(img)
                panel_dicts = [p.to_dict() for p in panels]
                total_panels += len(panel_dicts)

                pages_meta.append(
                    {
                        "index": idx,
                        "image": img_filename,
                        "width": img.width,
                        "height": img.height,
                        "panels": panel_dicts,
                    }
                )

                # Flush progressively: page 0, 1, 2 immediately, then every 3 pages
                if idx < 3 or (idx + 1) % 3 == 0 or idx == total_pages - 1:
                    manifest["pages"] = pages_meta
                    manifest["processedPages"] = idx + 1
                    manifest["totalPanels"] = total_panels
                    if idx == total_pages - 1:
                        manifest["status"] = "ready"
                    _atomic_write_json(self.manifest_path(book_id), manifest)

            doc.close()
            elapsed = time.time() - t0
            logger.info(
                "Finished book %s (%d pages, %d panels) in %.1fs (%.0f ms/page)",
                book_id,
                total_pages,
                total_panels,
                elapsed,
                (elapsed / max(total_pages, 1)) * 1000.0,
            )
        except Exception as exc:
            logger.exception("Error processing book %s", book_id)
            if bdir.exists():
                manifest["status"] = "error"
                manifest["error"] = str(exc)
                _atomic_write_json(self.manifest_path(book_id), manifest)
        finally:
            self._active_jobs.pop(book_id, None)
