# -*- mode: python ; coding: utf-8 -*-

from pathlib import Path
from PyInstaller.utils.hooks import collect_all

ROOT = Path(SPECPATH)

datas = [
    (str(ROOT / "frontend"), "frontend"),
    (
        str(ROOT / "models" / "manga109_yolo" / "v2023.12.07_m_yv11"),
        "models/manga109_yolo/v2023.12.07_m_yv11",
    ),
]
binaries = []
hiddenimports = [
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.http.httptools_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "webview.platforms.cocoa",
    "qrcode.image.svg",
    "multipart",
    "python_multipart",
    "backend",
    "backend.app",
    "backend.detector",
    "backend.processor",
    "backend.paths",
]

for pkg in ("onnxruntime", "pymupdf", "webview"):
    p_datas, p_bins, p_hidden = collect_all(pkg)
    datas += p_datas
    binaries += p_bins
    hiddenimports += p_hidden

a = Analysis(
    [str(ROOT / "desktop_app.py")],
    pathex=[str(ROOT)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["tkinter", "matplotlib", "scipy", "pytest"],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="Koma Cinema",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch="arm64",
    codesign_identity="-",
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="Koma Cinema",
)

app = BUNDLE(
    coll,
    name="Koma Cinema.app",
    icon=str(ROOT / "build_assets" / "AppIcon.icns"),
    bundle_identifier="com.komacinema.reader",
    info_plist={
        "CFBundleName": "Koma Cinema",
        "CFBundleDisplayName": "Koma Cinema",
        "CFBundleShortVersionString": "1.0.0",
        "CFBundleVersion": "1.0.0",
        "NSHighResolutionCapable": True,
        "LSMinimumSystemVersion": "13.0",
        "NSLocalNetworkUsageDescription": "允许同一 Wi-Fi 下的 iPad 和手机通过浏览器访问 Koma Cinema 漫画书架。",
        "NSAppTransportSecurity": {
            "NSAllowsArbitraryLoads": True,
            "NSAllowsLocalNetworking": True,
        },
    },
)
