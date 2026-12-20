# Koma Cinema（コマ）— Kindle 风格日漫 Guided View 电影式阅读器

把任意日本漫画 PDF 变成 **Kindle Guided View** 一样「一次一格」的电影式阅读体验。内置本地开源日漫 AI 分格模型（Apple Silicon CoreML 硬件加速），100% 离线运行，支持 Mac 独立软件、iPad / 手机局域网扫码同看、以及投屏 Apple TV 躺沙发追漫。

## 核心特性

- **本地 AI 自动分格（100% 离线）**：基于 Manga109 训练的 `YOLOv11-m` ONNX 模型 + 递归 XY-Cut 算法，自动按日本漫画 **从右到左、从上到下（RTL）** 排序，并智能保护破格对白气泡不被裁切。
- **纯正 Kindle 实心取景窗运镜**：
  - 同页格间采用 `680ms` 平滑镜头平移缩放 + 同步变形实心取景窗（无残留淡出）；
  - 跨页采用 `560ms` 舒缓交叉淡入淡出；
  - **智能自适应底色**：白底页自动纯白纸感、黑夜/回忆页自动平滑渐变纯黑；默认 **100% 贴边铺满**。
- **Kindle + B站漫画丝滑交互**：
  - 点击书架漫画自动进入原生全屏（整页模式）；
  - **双击任意画框**精准推镜放大进入单格，**再次双击**平滑退回整页；
  - 整页下**单击画面**呼出圆角磨砂控制栏，退出全屏一步直回书架。
- **电影式自动播放（Cinema Auto-Play）**：
  - 按每格面积智能动态分配停留时长（大格多停、小特写快切），支持 `0.65x ~ 1.85x` 倍速调节；
  - 开启后画面零遮挡、自动防熄屏，手动操作即暂停。
- **跨设备无缝联动**：
  - 打开 Mac 版软件即自动启动局域网服务，点击「iPad / 手机访问」扫码即可在浏览器同步阅读；
  - Mac 或 iPad 隔空投屏到 Apple TV，开启自动播放即可大屏追漫。

---

## 下载安装（Apple Silicon Mac）

直接前往右侧 **[Releases](https://github.com/manuones/koma-cinema/releases)** 下载最新版 **`Koma-Cinema-macOS-arm64.dmg`**（已内置 80MB 日漫 AI 分格模型，开箱即用无需联网下载）。

1. 双击 `.dmg`，将 **`Koma Cinema.app`** 拖入 `Applications（应用程序）`。
2. 首次打开如遇 macOS 提示“无法验证开发者”或“已损坏”：
   - **方法 A**：按住 `Control` 键点击图标 → 选择「打开」→ 再次点击「打开」。
   - **方法 B**：在终端运行一次：
     ```bash
     xattr -cr "/Applications/Koma Cinema.app"
     ```
3. 书库与阅读进度默认保存在 `~/Library/Application Support/Koma Cinema/`，后续升级覆盖新版本不会丢失数据。

---

## 从源码运行与打包（开发者）

需要 Python 3.11+ 与 [uv](https://docs.astral.sh/uv/)：

```bash
# 1. 安装依赖
uv sync

# 2. 下载日漫分格模型（约 80MB，保存到 models/）
.venv/bin/python -c "
from huggingface_hub import hf_hub_download
for fn in ['labels.json', 'model_type.json', 'threshold.json', 'model.onnx']:
    hf_hub_download('deepghs/manga109_yolo', f'v2023.12.07_m_yv11/{fn}', local_dir='models/manga109_yolo')
"

# 3. 启动 Mac 桌面窗口版（或 ./run.sh 启动纯 Web 服务）
.venv/bin/python desktop_app.py

# 4. 重新打包 .app 与 .dmg
./scripts/build_mac_app.sh
```

## 致谢

- 漫画分格检测模型：[deepghs/manga109_yolo](https://huggingface.co/deepghs/manga109_yolo)（基于 Manga109 数据集训练）
- 桌面端与后端技术栈：FastAPI · PyMuPDF · ONNX Runtime (CoreML) · pywebview
