"""Native macOS desktop entry point for Koma Cinema (pywebview + FastAPI LAN server)."""

from __future__ import annotations

import logging
import os
import socket
import threading
import time
import urllib.request

import uvicorn
import webview

from backend.app import app

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("koma.desktop")


def find_available_port(preferred: int = 8765) -> int:
    for port in range(preferred, preferred + 40):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("0.0.0.0", port))
                return port
            except OSError:
                continue
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("0.0.0.0", 0))
        return int(s.getsockname()[1])


def wait_for_server(port: int, timeout_s: float = 15.0) -> bool:
    url = f"http://127.0.0.1:{port}/api/books"
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=0.5) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.08)
    return False


class DesktopBridge:
    """JS-to-macOS bridge for native Cocoa fullscreen control."""

    def __init__(self) -> None:
        self.window: webview.Window | None = None
        self._is_fullscreen: bool = False

    def is_fullscreen(self) -> bool:
        return self._is_fullscreen

    def set_fullscreen(self, enable: bool) -> bool:
        if self.window is None:
            return False
        target = bool(enable)
        if target != self._is_fullscreen:
            try:
                self.window.toggle_fullscreen()
                self._is_fullscreen = target
            except Exception as exc:
                logger.warning("toggle_fullscreen failed: %s", exc)
        return self._is_fullscreen


def main() -> None:
    port = find_available_port(int(os.environ.get("PORT", "8765")))
    os.environ["PORT"] = str(port)

    config = uvicorn.Config(
        app,
        host="0.0.0.0",
        port=port,
        log_level="warning",
        access_log=False,
    )
    server = uvicorn.Server(config)

    server_thread = threading.Thread(target=server.run, name="koma-uvicorn", daemon=True)
    server_thread.start()

    if not wait_for_server(port):
        logger.error("Backend server failed to start on port %d", port)
        return

    bridge = DesktopBridge()
    window = webview.create_window(
        title="Koma Cinema",
        url=f"http://127.0.0.1:{port}/",
        js_api=bridge,
        width=1280,
        height=860,
        min_size=(900, 620),
        background_color="#f6f6f4",
        confirm_close=False,
    )
    bridge.window = window

    def on_closed() -> None:
        server.should_exit = True

    window.events.closed += on_closed

    try:
        webview.start(debug=False)
    finally:
        server.should_exit = True


if __name__ == "__main__":
    main()
