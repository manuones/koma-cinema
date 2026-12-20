#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"

echo "==> 1. Cleaning previous build artifacts..."
rm -rf "$ROOT/build_pyi" "$ROOT/dist"

echo "==> 2. Building Koma Cinema.app with PyInstaller..."
export PYINSTALLER_CONFIG_DIR="$ROOT/build_pyi/cache"
mkdir -p "$PYINSTALLER_CONFIG_DIR"
"$ROOT/.venv/bin/pyinstaller" \
  --noconfirm \
  --clean \
  --workpath "$ROOT/build_pyi" \
  --distpath "$ROOT/dist" \
  "$ROOT/KomaCinema.spec"

APP_PATH="$ROOT/dist/Koma Cinema.app"
if [ ! -d "$APP_PATH" ]; then
  echo "ERROR: $APP_PATH was not created!"
  exit 1
fi

echo "==> 3. Re-applying ad-hoc codesign cleanly..."
codesign --force --deep --sign - "$APP_PATH"

echo "==> 4. Staging DMG folder..."
DMG_STAGE="$ROOT/build_pyi/dmg_stage"
rm -rf "$DMG_STAGE"
mkdir -p "$DMG_STAGE"
cp -R "$APP_PATH" "$DMG_STAGE/"
ln -s /Applications "$DMG_STAGE/Applications"

cat > "$DMG_STAGE/首次打开说明.txt" <<'EOF'
Koma Cinema — Kindle 风格日漫 Guided View 阅读器（Apple Silicon Mac 版）
================================================================

安装方法：
1. 将「Koma Cinema.app」拖入右侧「Applications（应用程序）」文件夹。
2. 首次打开如遇 macOS 提示“无法验证开发者”或“已损坏”：
   - 方法 A：按住 Control 键点击图标 -> 选择「打开」-> 再次点击「打开」。
   - 方法 B：打开终端运行一次：
     xattr -cr "/Applications/Koma Cinema.app"
   之后即可直接双击打开。

iPad / 手机同看：
- 打开 Mac 版 Koma Cinema 后，点击书架右上角「iPad / 手机访问」，用 iPad 或手机相机扫码即可在浏览器同步阅读。
- 想在 Apple TV 观看时，直接将 Mac 或 iPad 屏幕镜像（隔空播放）到 Apple TV，再开启单格「自动播放」即可。

书库数据位置：
- 导入的漫画与阅读进度保存在：~/Library/Application Support/Koma Cinema/
- 以后升级覆盖新版本 App 不会丢失任何漫画和阅读进度。
EOF

DMG_OUT="$ROOT/dist/Koma-Cinema-macOS-arm64.dmg"
echo "==> 5. Creating compressed DMG: $DMG_OUT ..."
hdiutil create \
  -volname "Koma Cinema" \
  -srcfolder "$DMG_STAGE" \
  -ov \
  -format UDZO \
  "$DMG_OUT"

echo "==> Build complete!"
ls -lh "$DMG_OUT"
du -sh "$APP_PATH"
