"""Launch script for Koma Cinema — Local Guided View Manga Reader."""

from __future__ import annotations

import argparse
import os
import uvicorn

from backend.app import _detect_lan_ip


def main() -> None:
    parser = argparse.ArgumentParser(description="Start Koma Cinema Manga Reader server")
    parser.add_argument("--host", default=os.environ.get("HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8765")))
    args = parser.parse_args()

    lan_ip = _detect_lan_ip()
    print("\n" + "=" * 56)
    print("  Koma Cinema — Guided View 日本漫画电影式阅读器")
    print("=" * 56)
    print(f"  Mac 本机访问 : http://localhost:{args.port}")
    print(f"  iPad/手机访问: http://{lan_ip}:{args.port}")
    print("=" * 56 + "\n", flush=True)

    uvicorn.run("backend.app:app", host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
