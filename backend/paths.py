"""Resource and persistent data paths for both dev mode and frozen macOS .app bundles."""

from __future__ import annotations

import os
import sys
from pathlib import Path


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def get_resource_dir() -> Path:
    """Return directory containing read-only bundled assets (frontend/, models/)."""
    if is_frozen() and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS)
    return Path(__file__).resolve().parent.parent


def get_data_dir() -> Path:
    """Return writable persistent directory for user books and reading progress."""
    override = os.environ.get("KOMA_DATA_DIR")
    if override:
        return Path(override).expanduser()
    if is_frozen():
        return Path.home() / "Library" / "Application Support" / "Koma Cinema"
    return Path(__file__).resolve().parent.parent / "data"


RESOURCE_DIR = get_resource_dir()
DATA_DIR = get_data_dir()
BOOKS_DIR = DATA_DIR / "books"
FRONTEND_DIR = RESOURCE_DIR / "frontend"
MODEL_PATH = RESOURCE_DIR / "models" / "manga109_yolo" / "v2023.12.07_m_yv11" / "model.onnx"
