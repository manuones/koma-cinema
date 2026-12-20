(() => {
  "use strict";

  // ==================== PERSISTENT SETTINGS ====================
  const SETTINGS_KEY = "koma_cinema_settings_v3";
  const ANIM_PRESETS = {
    kindle: { panMs: 680, fadeMs: 560, maskMs: 360 },
    cinema: { panMs: 880, fadeMs: 700, maskMs: 420 },
    fast: { panMs: 420, fadeMs: 340, maskMs: 220 },
    none: { panMs: 0, fadeMs: 0, maskMs: 0 },
  };
  const defaultSettings = {
    direction: "rtl", // "rtl" (manga: Left/TapLeft/SwipeRight = Next) | "ltr"
    animation: "kindle", // "kindle" | "cinema" | "fast" | "none"
    backdrop: "auto", // "auto" (Kindle adaptive white/black) | "white" | "black"
    autoPlaySpeed: 1, // multiplier for smart area-based cinema auto-play
    padding: 1, // 1 = 100% edge-to-edge contain like Kindle
  };

  function loadSettings() {
    try {
      const merged = { ...defaultSettings, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") };
      if (!ANIM_PRESETS[merged.animation]) merged.animation = "kindle";
      return merged;
    } catch {
      return { ...defaultSettings };
    }
  }

  function saveSettings(s) {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    } catch {}
  }

  // ==================== APP STATE ====================
  const state = {
    settings: loadSettings(),
    books: [],
    shelfPollTimer: null,
    activeBook: null,
    readerPollTimer: null,
    pageIndex: 0,
    panelIndex: 0,
    fullPageMode: false,
    hudVisible: false,
    enteredFullscreen: false,
    autoPlaying: false,
    autoPlayTimer: null,
    wakeLock: null,
    activeSlot: "A",
    renderedPageIndex: -1,
    maskSettleTimer: null,
    cleanupSlotTimer: null,
    preloaded: new Set(),
    pageToneCache: new Map(), // url -> "light" | "dark"
    saveProgressTimer: null,
    wheelLockUntil: 0,
    toastTimer: null,
  };

  // ==================== DOM REFS ====================
  const $ = (id) => document.getElementById(id);
  const shelfView = $("shelfView");
  const booksGrid = $("booksGrid");
  const emptyState = $("emptyState");
  const fileInput = $("fileInput");
  const dragOverlay = $("dragOverlay");
  const lanBtn = $("lanBtn");
  const lanModal = $("lanModal");
  const qrBox = $("qrBox");
  const lanUrlText = $("lanUrlText");

  const readerView = $("readerView");
  const slotA = $("slotA");
  const slotB = $("slotB");
  const touchLayer = $("touchLayer");
  const toastEl = $("toast");

  const backBtn = $("backBtn");
  const readerTitle = $("readerTitle");
  const readerSub = $("readerSub");
  const modeToggleBtn = $("modeToggleBtn");
  const modeToggleLabel = $("modeToggleLabel");
  const autoPlayBtn = $("autoPlayBtn");
  const autoPlayIcon = $("autoPlayIcon");
  const autoPlayLabel = $("autoPlayLabel");
  const settingsBtn = $("settingsBtn");
  const settingsModal = $("settingsModal");
  const fullscreenBtn = $("fullscreenBtn");
  const fullscreenTopBtn = $("fullscreenTopBtn");
  const fullscreenTopLabel = $("fullscreenTopLabel");
  const fullscreenDockLabel = $("fullscreenDockLabel");
  const prevPageBtn = $("prevPageBtn");
  const nextPageBtn = $("nextPageBtn");
  const pageCounter = $("pageCounter");
  const panelCounter = $("panelCounter");
  const pageSlider = $("pageSlider");
  const navHintText = $("navHintText");

  const directionSelect = $("directionSelect");
  const animSelect = $("animSelect");
  const backdropSelect = $("backdropSelect");
  const autoPlaySpeedSelect = $("autoPlaySpeedSelect");
  const paddingSelect = $("paddingSelect");

  // ==================== UTILITIES ====================
  function showToast(msg, duration = 1800) {
    toastEl.textContent = msg;
    toastEl.classList.remove("hidden");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => toastEl.classList.add("hidden"), duration);
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  }

  function pageImageUrl(bookId, filename) {
    return `/api/books/${encodeURIComponent(bookId)}/pages/${encodeURIComponent(filename)}`;
  }

  // ==================== BOOKSHELF ====================
  async function fetchBooks() {
    try {
      const res = await fetch("/api/books");
      if (!res.ok) return;
      const data = await res.json();
      state.books = data.books || [];
      renderBookshelf();

      const hasProcessing = state.books.some((b) => b.status === "processing");
      if (hasProcessing && !state.shelfPollTimer) {
        state.shelfPollTimer = setInterval(fetchBooks, 2000);
      } else if (!hasProcessing && state.shelfPollTimer) {
        clearInterval(state.shelfPollTimer);
        state.shelfPollTimer = null;
      }
    } catch (err) {
      console.error("Failed to fetch books", err);
    }
  }

  function renderBookshelf() {
    if (!state.books.length) {
      booksGrid.innerHTML = "";
      emptyState.classList.remove("hidden");
      return;
    }
    emptyState.classList.add("hidden");

    booksGrid.innerHTML = state.books
      .map((book) => {
        const isProc = book.status === "processing";
        const isErr = book.status === "error";
        const total = Math.max(book.totalPages || 1, 1);
        const proc = book.processedPages || 0;
        const progPage = (book.progress && book.progress.pageIndex) || 0;

        let badgeHtml = "";
        if (isProc) {
          badgeHtml = `<span class="book-badge processing">AI 分格 ${proc}/${total}</span>`;
        } else if (isErr) {
          badgeHtml = `<span class="book-badge error">处理失败</span>`;
        } else {
          badgeHtml = `<span class="book-badge">${book.totalPanels} 格 · ${total} 页</span>`;
        }

        const coverHtml = book.hasCover
          ? `<img src="/api/books/${encodeURIComponent(book.id)}/cover" alt="${escapeHtml(book.title)}" loading="lazy" />`
          : `<div class="cover-placeholder">漫</div>`;

        const barPct = isProc
          ? Math.round((proc / total) * 100)
          : Math.min(100, Math.round(((progPage + 1) / total) * 100));

        const subLeft = isProc
          ? proc > 0
            ? "可立即开始阅读"
            : "正在渲染首页..."
          : `已读 ${progPage + 1} / ${total} 页`;

        const subRight = isProc ? `${barPct}%` : `${Math.round(((progPage + 1) / total) * 100)}%`;

        return `
          <article class="book-card" data-book-id="${escapeHtml(book.id)}">
            <div class="book-cover-wrap">
              ${coverHtml}
              ${badgeHtml}
              <button class="book-delete-btn" data-delete-id="${escapeHtml(book.id)}" title="删除漫画" type="button">✕</button>
            </div>
            <div class="book-meta">
              <div class="book-title" title="${escapeHtml(book.title)}">${escapeHtml(book.title)}</div>
              <div class="book-sub">
                <span>${subLeft}</span>
                <span>${subRight}</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill ${isProc ? "processing" : ""}" style="width: ${barPct}%"></div>
              </div>
            </div>
          </article>
        `;
      })
      .join("");
  }

  booksGrid.addEventListener("click", async (e) => {
    const delBtn = e.target.closest("[data-delete-id]");
    if (delBtn) {
      e.stopPropagation();
      const id = delBtn.dataset.deleteId;
      const book = state.books.find((b) => b.id === id);
      if (confirm(`确定要从书架删除「${book ? book.title : id}」吗？`)) {
        await fetch(`/api/books/${encodeURIComponent(id)}`, { method: "DELETE" });
        fetchBooks();
      }
      return;
    }

    const card = e.target.closest(".book-card");
    if (!card) return;
    const id = card.dataset.bookId;
    // Must request fullscreen synchronously inside the user click gesture
    enterFullscreen();
    openBook(id);
  });

  // ==================== PDF UPLOAD & DRAG/DROP ====================
  async function uploadFiles(files) {
    const pdfs = Array.from(files).filter((f) => f.name.toLowerCase().endsWith(".pdf"));
    if (!pdfs.length) {
      alert("请选择 PDF 格式的漫画文件");
      return;
    }
    for (const file of pdfs) {
      const form = new FormData();
      form.append("file", file);
      try {
        const res = await fetch("/api/books/upload", { method: "POST", body: form });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          alert(err.detail || `上传 ${file.name} 失败`);
        }
      } catch (err) {
        alert(`上传 ${file.name} 失败: ${err.message}`);
      }
    }
    fetchBooks();
  }

  fileInput.addEventListener("change", () => {
    if (fileInput.files && fileInput.files.length) {
      uploadFiles(fileInput.files);
      fileInput.value = "";
    }
  });

  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => {
    if (!readerView.classList.contains("hidden")) return;
    e.preventDefault();
    dragDepth++;
    dragOverlay.classList.remove("hidden");
  });
  window.addEventListener("dragover", (e) => {
    if (!readerView.classList.contains("hidden")) return;
    e.preventDefault();
  });
  window.addEventListener("dragleave", (e) => {
    if (!readerView.classList.contains("hidden")) return;
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dragOverlay.classList.add("hidden");
  });
  window.addEventListener("drop", (e) => {
    if (!readerView.classList.contains("hidden")) return;
    e.preventDefault();
    dragDepth = 0;
    dragOverlay.classList.add("hidden");
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      uploadFiles(e.dataTransfer.files);
    }
  });

  // ==================== LAN QR MODAL ====================
  lanBtn.addEventListener("click", async () => {
    lanModal.classList.remove("hidden");
    qrBox.textContent = "生成中...";
    try {
      const res = await fetch("/api/network");
      const data = await res.json();
      qrBox.innerHTML = data.qrSvg;
      lanUrlText.textContent = data.lanUrl;
    } catch {
      qrBox.textContent = "获取局域网地址失败";
    }
  });

  document.addEventListener("click", (e) => {
    const closeId = e.target.dataset && e.target.dataset.close;
    if (closeId) {
      $(closeId).classList.add("hidden");
    }
  });

  // ==================== CINEMA READER ====================
  async function openBook(bookId) {
    try {
      const res = await fetch(`/api/books/${encodeURIComponent(bookId)}`);
      if (!res.ok) {
        alert("无法打开该漫画");
        return;
      }
      const book = await res.json();
      if (!book.pages || !book.pages.length) {
        alert("首页正在 AI 分格中，请稍等 1-2 秒再点开！");
        return;
      }

      state.activeBook = book;
      state.preloaded.clear();
      // Start in Single-Page Fullscreen mode (like Kindle / Bilibili Manga)
      state.fullPageMode = true;
      state.hudVisible = false;
      state.enteredFullscreen = isFullscreenActive();

      const prog = book.progress || { pageIndex: 0, panelIndex: 0 };
      state.pageIndex = Math.min(Math.max(0, prog.pageIndex || 0), book.pages.length - 1);
      const curPanels = book.pages[state.pageIndex].panels || [];
      state.panelIndex = Math.min(Math.max(0, prog.panelIndex || 0), Math.max(0, curPanels.length - 1));

      shelfView.classList.add("hidden");
      readerView.classList.remove("hidden");
      setHudVisible(false);
      updateSettingsUI();
      syncFullscreenUI();

      // Clear stage slots
      clearTimeout(state.maskSettleTimer);
      clearTimeout(state.cleanupSlotTimer);
      slotA.innerHTML = "";
      slotB.innerHTML = "";
      slotA.className = "stage-slot";
      slotB.className = "stage-slot";
      state.activeSlot = "A";
      state.renderedPageIndex = -1;

      renderCurrentFrame(false);
      preloadAround(state.pageIndex);
      showToast("双击任意画框进入单格 · 单击呼出菜单", 2400);

      if (book.status === "processing") {
        startReaderPolling(bookId);
      }
    } catch (err) {
      console.error(err);
      alert("加载漫画失败");
    }
  }

  function startReaderPolling(bookId) {
    stopReaderPolling();
    state.readerPollTimer = setInterval(async () => {
      if (!state.activeBook || state.activeBook.id !== bookId) {
        stopReaderPolling();
        return;
      }
      try {
        const res = await fetch(`/api/books/${encodeURIComponent(bookId)}`);
        if (!res.ok) return;
        const fresh = await res.json();
        state.activeBook = fresh;
        updateHudMeta();
        if (fresh.status !== "processing") {
          stopReaderPolling();
          showToast("全书 AI 分格已完成");
        }
      } catch {}
    }, 2500);
  }

  function stopReaderPolling() {
    if (state.readerPollTimer) {
      clearInterval(state.readerPollTimer);
      state.readerPollTimer = null;
    }
  }

  function closeReader() {
    if (!state.activeBook && readerView.classList.contains("hidden")) return;
    stopAutoPlay(true);
    flushProgress();
    stopReaderPolling();
    clearTimeout(state.maskSettleTimer);
    clearTimeout(state.cleanupSlotTimer);
    clearTimeout(singleTapTimer);
    state.enteredFullscreen = false;
    state.activeBook = null;
    state.renderedPageIndex = -1;
    readerView.classList.add("hidden");
    shelfView.classList.remove("hidden");
    exitFullscreenOnly();
    fetchBooks();
  }

  function setHudVisible(visible) {
    if (visible && state.autoPlaying) {
      stopAutoPlay(true);
    }
    state.hudVisible = visible;
    readerView.classList.toggle("hud-hidden", !visible);
  }

  // ==================== KINDLE ADAPTIVE PAGE TONE ====================
  const _toneCanvas = document.createElement("canvas");
  _toneCanvas.width = 32;
  _toneCanvas.height = 32;
  const _toneCtx = _toneCanvas.getContext("2d", { willReadFrequently: true });

  function analyzeImageTone(imgEl) {
    try {
      _toneCtx.drawImage(imgEl, 0, 0, 32, 32);
      const data = _toneCtx.getImageData(0, 0, 32, 32).data;
      let sum = 0;
      let count = 0;
      // Sample 3px outer border perimeter of the page (where paper/bleed lives)
      for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
          if (x < 3 || x >= 29 || y < 3 || y >= 29) {
            const i = (y * 32 + x) * 4;
            const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            sum += lum;
            count++;
          }
        }
      }
      const avg = count ? sum / count : 255;
      return avg < 115 ? "dark" : "light";
    } catch {
      return "light";
    }
  }

  function applyReaderBackdrop(url, imgEl) {
    const mode = state.settings.backdrop || "auto";
    if (mode === "white") {
      readerView.classList.remove("theme-dark");
      return;
    }
    if (mode === "black") {
      readerView.classList.add("theme-dark");
      return;
    }
    if (state.pageToneCache.has(url)) {
      readerView.classList.toggle("theme-dark", state.pageToneCache.get(url) === "dark");
      return;
    }
    const resolveFromImg = (el) => {
      const tone = analyzeImageTone(el);
      state.pageToneCache.set(url, tone);
      // Only apply if this page is still the active page
      if (state.activeBook && state.activeBook.pages[state.pageIndex]) {
        const curUrl = pageImageUrl(state.activeBook.id, state.activeBook.pages[state.pageIndex].image);
        if (curUrl === url && (state.settings.backdrop || "auto") === "auto") {
          readerView.classList.toggle("theme-dark", tone === "dark");
        }
      }
    };
    if (imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
      resolveFromImg(imgEl);
    } else if (imgEl) {
      imgEl.addEventListener("load", () => resolveFromImg(imgEl), { once: true });
    }
  }

  function preloadAround(pageIdx) {
    const book = state.activeBook;
    if (!book || !book.pages) return;
    const indices = [pageIdx, pageIdx + 1, pageIdx + 2, pageIdx + 3, pageIdx - 1];
    for (const idx of indices) {
      if (idx < 0 || idx >= book.pages.length) continue;
      const url = pageImageUrl(book.id, book.pages[idx].image);
      if (!state.preloaded.has(url)) {
        state.preloaded.add(url);
        const img = new Image();
        img.onload = () => {
          if (!state.pageToneCache.has(url)) {
            state.pageToneCache.set(url, analyzeImageTone(img));
          }
        };
        img.src = url;
      }
    }
  }

  function computeCameraGeometry(page, panel) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const fill = state.fullPageMode ? 1 : state.settings.padding || 1;
    const box = state.fullPageMode ? { x: 0, y: 0, w: 1, h: 1 } : panel;

    const px = box.x * page.width;
    const py = box.y * page.height;
    const pw = Math.max(box.w * page.width, 1);
    const ph = Math.max(box.h * page.height, 1);

    const scale = Math.min((vw * fill) / pw, (vh * fill) / ph);
    const dispW = pw * scale;
    const dispH = ph * scale;

    const boxLeft = (vw - dispW) * 0.5;
    const boxTop = (vh - dispH) * 0.5;
    const tx = boxLeft - px * scale;
    const ty = boxTop - py * scale;

    return { vw, vh, scale, tx, ty, boxLeft, boxTop, dispW, dispH };
  }

  function formatClipInset(geom) {
    const top = Math.max(0, Math.round(geom.boxTop));
    const right = Math.max(0, Math.round(geom.vw - (geom.boxLeft + geom.dispW)));
    const bottom = Math.max(0, Math.round(geom.vh - (geom.boxTop + geom.dispH)));
    const left = Math.max(0, Math.round(geom.boxLeft));
    return `inset(${top}px ${right}px ${bottom}px ${left}px)`;
  }

  function createPageSlotDom(page, geom) {
    const clip = document.createElement("div");
    clip.className = "kindle-clip no-pan";
    clip.style.clipPath = formatClipInset(geom);

    const img = document.createElement("img");
    img.className = "page-camera-img no-pan";
    img.src = pageImageUrl(state.activeBook.id, page.image);
    img.width = page.width;
    img.height = page.height;
    img.draggable = false;
    img.style.width = `${page.width}px`;
    img.style.height = `${page.height}px`;
    img.style.transform = `translate3d(${geom.tx}px, ${geom.ty}px, 0) scale(${geom.scale})`;

    clip.appendChild(img);
    return clip;
  }

  function renderCurrentFrame(animate = true) {
    const book = state.activeBook;
    if (!book || !book.pages || !book.pages.length) return;

    const page = book.pages[state.pageIndex];
    if (!page) return;
    const panels = page.panels && page.panels.length ? page.panels : [{ x: 0, y: 0, w: 1, h: 1 }];
    if (state.panelIndex >= panels.length) state.panelIndex = panels.length - 1;
    if (state.panelIndex < 0) state.panelIndex = 0;

    const panel = panels[state.panelIndex];
    const geom = computeCameraGeometry(page, panel);
    const preset = ANIM_PRESETS[state.settings.animation] || ANIM_PRESETS.kindle;

    const currentSlot = state.activeSlot === "A" ? slotA : slotB;
    const otherSlot = state.activeSlot === "A" ? slotB : slotA;

    const isSamePage =
      state.renderedPageIndex === state.pageIndex &&
      currentSlot.querySelector(".kindle-clip") !== null;

    if (isSamePage) {
      // ===== SAME PAGE: Pure Kindle Solid Morphing Aperture + Camera Pan & Zoom =====
      const clip = currentSlot.querySelector(".kindle-clip");
      const img = currentSlot.querySelector(".page-camera-img");

      if (animate && preset.panMs > 0) {
        clip.classList.remove("no-pan");
        img.classList.remove("no-pan");
        void img.offsetWidth;
        clip.style.clipPath = formatClipInset(geom);
        img.style.transform = `translate3d(${geom.tx}px, ${geom.ty}px, 0) scale(${geom.scale})`;
      } else {
        clip.classList.add("no-pan");
        img.classList.add("no-pan");
        clip.style.clipPath = formatClipInset(geom);
        img.style.transform = `translate3d(${geom.tx}px, ${geom.ty}px, 0) scale(${geom.scale})`;
      }
    } else {
      // ===== CROSS PAGE (or initial open): Smooth Kindle Crossfade =====
      clearTimeout(state.cleanupSlotTimer);
      const useFade = animate && preset.fadeMs > 0;

      otherSlot.className = useFade ? "stage-slot" : "stage-slot no-fade";
      otherSlot.innerHTML = "";
      otherSlot.appendChild(createPageSlotDom(page, geom));

      void otherSlot.offsetWidth;

      currentSlot.className = useFade ? "stage-slot leaving" : "stage-slot no-fade leaving";
      otherSlot.className = useFade ? "stage-slot active" : "stage-slot no-fade active";

      // Enable smooth pan + aperture morph for subsequent moves on this page
      const newClip = otherSlot.querySelector(".kindle-clip");
      const newImg = otherSlot.querySelector(".page-camera-img");
      applyReaderBackdrop(pageImageUrl(book.id, page.image), newImg);
      requestAnimationFrame(() => {
        if (newClip) newClip.classList.remove("no-pan");
        if (newImg) newImg.classList.remove("no-pan");
      });

      const oldSlotRef = currentSlot;
      state.cleanupSlotTimer = setTimeout(() => {
        if (!oldSlotRef.classList.contains("active")) {
          oldSlotRef.innerHTML = "";
        }
      }, useFade ? preset.fadeMs + 80 : 30);

      state.activeSlot = state.activeSlot === "A" ? "B" : "A";
      state.renderedPageIndex = state.pageIndex;
    }

    updateHudMeta();
    preloadAround(state.pageIndex);
    scheduleSaveProgress();
  }

  function updateHudMeta() {
    const book = state.activeBook;
    if (!book) return;
    const page = book.pages[state.pageIndex];
    const panelCount = (page && page.panels && page.panels.length) || 1;
    const readyCount = book.pages.length;
    const totalCount = book.totalPages || readyCount;

    readerTitle.textContent = book.title;
    readerSub.textContent =
      book.status === "processing"
        ? `后台 AI 分格中 (${readyCount}/${totalCount} 页)`
        : state.fullPageMode
        ? "整页全屏 · 双击任意画框进入单格"
        : "Guided View 单格 · 双击退回整页";

    readerView.classList.toggle("mode-fullpage", state.fullPageMode);
    modeToggleBtn.classList.toggle("active", !state.fullPageMode);
    modeToggleLabel.textContent = state.fullPageMode ? "进入单格模式" : "退回整页模式";

    pageCounter.textContent = `P.${state.pageIndex + 1} / ${totalCount}`;
    panelCounter.textContent = state.fullPageMode ? "整页" : `格 ${state.panelIndex + 1} / ${panelCount}`;

    pageSlider.max = String(Math.max(0, readyCount - 1));
    pageSlider.value = String(state.pageIndex);
    syncFullscreenUI();
  }

  function scheduleSaveProgress() {
    clearTimeout(state.saveProgressTimer);
    state.saveProgressTimer = setTimeout(flushProgress, 450);
  }

  function flushProgress() {
    if (!state.activeBook) return;
    const bookId = state.activeBook.id;
    fetch(`/api/books/${encodeURIComponent(bookId)}/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pageIndex: state.pageIndex, panelIndex: state.panelIndex }),
    }).catch(() => {});
  }

  // ==================== CINEMA AUTO-PLAY ====================
  async function requestWakeLock() {
    if (!("wakeLock" in navigator) || state.wakeLock) return;
    try {
      state.wakeLock = await navigator.wakeLock.request("screen");
      state.wakeLock.addEventListener("release", () => {
        state.wakeLock = null;
      });
    } catch {}
  }

  function releaseWakeLock() {
    if (state.wakeLock) {
      try {
        state.wakeLock.release();
      } catch {}
      state.wakeLock = null;
    }
  }

  function syncAutoPlayUI() {
    if (!autoPlayBtn) return;
    autoPlayBtn.classList.toggle("active", state.autoPlaying);
    autoPlayLabel.textContent = state.autoPlaying ? "暂停播放" : "自动播放";
    autoPlayIcon.innerHTML = state.autoPlaying
      ? '<rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" />'
      : '<polygon points="6 4 20 12 6 20 6 4" />';
  }

  function computeAutoPlayDelayMs(transitionMs) {
    const book = state.activeBook;
    const page = book && book.pages[state.pageIndex];
    const panels = (page && page.panels) || [];
    const panel = panels[state.panelIndex] || { w: 1, h: 1 };
    const area = Math.max(0.01, Math.min(1, (panel.w || 1) * (panel.h || 1)));
    // Dynamic dwell: small close-ups ~2.4s, medium panels ~3.7s, big splashes ~5.8s
    const baseSec = Math.max(2.2, Math.min(6.0, 1.8 + Math.sqrt(area) * 4.2));
    const speed = parseFloat(state.settings.autoPlaySpeed) || 1;
    return Math.round((baseSec * 1000) / speed) + (transitionMs || 0);
  }

  function scheduleNextAutoPlayTick(transitionMs = 0) {
    clearTimeout(state.autoPlayTimer);
    if (!state.autoPlaying || !state.activeBook || state.fullPageMode) return;
    const delay = computeAutoPlayDelayMs(transitionMs);
    state.autoPlayTimer = setTimeout(() => {
      if (!state.autoPlaying || !state.activeBook || state.fullPageMode) return;
      const prevPage = state.pageIndex;
      const advanced = stepNext(false);
      if (!advanced) {
        stopAutoPlay(true);
        showToast("已自动播放到最后一格");
        return;
      }
      const preset = ANIM_PRESETS[state.settings.animation] || ANIM_PRESETS.kindle;
      const transMs = state.pageIndex === prevPage ? preset.panMs : preset.fadeMs;
      scheduleNextAutoPlayTick(transMs);
    }, delay);
  }

  function startAutoPlay() {
    if (!state.activeBook) return;
    if (state.fullPageMode) {
      state.fullPageMode = false;
      renderCurrentFrame(true);
    }
    state.autoPlaying = true;
    setHudVisible(false);
    syncAutoPlayUI();
    requestWakeLock();
    const preset = ANIM_PRESETS[state.settings.animation] || ANIM_PRESETS.kindle;
    scheduleNextAutoPlayTick(preset.panMs);
    showToast("电影式自动播放已开启", 1500);
  }

  function stopAutoPlay(silent = false) {
    const wasPlaying = state.autoPlaying;
    state.autoPlaying = false;
    clearTimeout(state.autoPlayTimer);
    state.autoPlayTimer = null;
    releaseWakeLock();
    syncAutoPlayUI();
    if (wasPlaying && !silent) {
      showToast("已暂停自动播放", 1200);
    }
  }

  function toggleAutoPlay() {
    if (state.autoPlaying) stopAutoPlay(false);
    else startAutoPlay();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && state.autoPlaying) {
      stopAutoPlay(true);
    }
  });

  // ==================== NAVIGATION ====================
  function stepNext(isManual = true) {
    const book = state.activeBook;
    if (!book || !book.pages.length) return false;
    if (isManual && state.autoPlaying) stopAutoPlay(true);

    if (state.fullPageMode) {
      if (state.pageIndex < book.pages.length - 1) {
        state.pageIndex++;
        state.panelIndex = 0;
        renderCurrentFrame(true);
        return true;
      } else {
        showToast(book.status === "processing" ? "下一页正在 AI 分格中，请稍候..." : "已经是最后一页了");
        return false;
      }
    }

    const page = book.pages[state.pageIndex];
    const panels = page.panels || [];
    if (state.panelIndex < panels.length - 1) {
      state.panelIndex++;
      renderCurrentFrame(true);
      return true;
    } else if (state.pageIndex < book.pages.length - 1) {
      // Direct spoiler-free jump straight into first panel of next page!
      state.pageIndex++;
      state.panelIndex = 0;
      renderCurrentFrame(true);
      return true;
    } else {
      if (isManual) {
        showToast(book.status === "processing" ? "下一页正在 AI 分格中，请稍候..." : "已经是最后一格了");
      }
      return false;
    }
  }

  function stepPrev(isManual = true) {
    const book = state.activeBook;
    if (!book || !book.pages.length) return false;
    if (isManual && state.autoPlaying) stopAutoPlay(true);

    if (state.fullPageMode) {
      if (state.pageIndex > 0) {
        state.pageIndex--;
        state.panelIndex = 0;
        renderCurrentFrame(true);
        return true;
      } else {
        showToast("已经是第一页了");
        return false;
      }
    }

    if (state.panelIndex > 0) {
      state.panelIndex--;
      renderCurrentFrame(true);
      return true;
    } else if (state.pageIndex > 0) {
      state.pageIndex--;
      const prevPanels = book.pages[state.pageIndex].panels || [];
      state.panelIndex = Math.max(0, prevPanels.length - 1);
      renderCurrentFrame(true);
      return true;
    } else {
      showToast("已经是第一格了");
      return false;
    }
  }

  function hasDesktopBridge() {
    return Boolean(window.pywebview && window.pywebview.api && typeof window.pywebview.api.set_fullscreen === "function");
  }

  function isFullscreenActive() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function enterFullscreen() {
    if (hasDesktopBridge()) {
      try {
        window.pywebview.api.set_fullscreen(true);
      } catch {}
      return;
    }
    if (isFullscreenActive()) return;
    const el = document.documentElement;
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (req) {
      try {
        const p = req.call(el);
        if (p && typeof p.catch === "function") p.catch(() => {});
      } catch {}
    }
  }

  function exitFullscreenOnly() {
    if (hasDesktopBridge()) {
      try {
        window.pywebview.api.set_fullscreen(false);
      } catch {}
      return;
    }
    if (!isFullscreenActive()) return;
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (exit) {
      try {
        const p = exit.call(document);
        if (p && typeof p.catch === "function") p.catch(() => {});
      } catch {}
    }
  }

  function syncFullscreenUI() {
    if (fullscreenTopLabel) fullscreenTopLabel.textContent = "退出全屏";
    if (fullscreenDockLabel) fullscreenDockLabel.textContent = "退出全屏";
  }

  function handleFullscreenChange() {
    const fs = isFullscreenActive();
    syncFullscreenUI();
    if (fs) {
      state.enteredFullscreen = true;
      if (state.activeBook) {
        setTimeout(() => renderCurrentFrame(false), 60);
      }
    } else if (state.activeBook && state.enteredFullscreen) {
      // Exited fullscreen (Esc / iPad Chrome native X) -> go straight back to bookshelf!
      closeReader();
    }
  }

  document.addEventListener("fullscreenchange", handleFullscreenChange);
  document.addEventListener("webkitfullscreenchange", handleFullscreenChange);

  function hitTestPanel(clientX, clientY) {
    const book = state.activeBook;
    if (!book || !book.pages[state.pageIndex]) return 0;
    const page = book.pages[state.pageIndex];
    const panels = page.panels && page.panels.length ? page.panels : [{ x: 0, y: 0, w: 1, h: 1 }];
    if (panels.length <= 1) return 0;

    // Compute full-page viewport transform to map (clientX, clientY) -> normalized [0, 1] page coords
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const scale = Math.min(vw / Math.max(page.width, 1), vh / Math.max(page.height, 1));
    const dispW = page.width * scale;
    const dispH = page.height * scale;
    const tx = (vw - dispW) * 0.5;
    const ty = (vh - dispH) * 0.5;

    const nx = (clientX - tx) / dispW;
    const ny = (clientY - ty) / dispH;

    // 1. Direct hit inside a panel box (prefer smallest area if overlapping)
    let bestHit = -1;
    let bestArea = Infinity;
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i];
      if (nx >= p.x && nx <= p.x + p.w && ny >= p.y && ny <= p.y + p.h) {
        const area = p.w * p.h;
        if (area < bestArea) {
          bestArea = area;
          bestHit = i;
        }
      }
    }
    if (bestHit >= 0) return bestHit;

    // 2. Fallback: nearest panel box edge (if user double-clicked on a white gutter)
    let nearestIdx = 0;
    let nearestDist = Infinity;
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i];
      const dx = nx < p.x ? p.x - nx : nx > p.x + p.w ? nx - (p.x + p.w) : 0;
      const dy = ny < p.y ? p.y - ny : ny > p.y + p.h ? ny - (p.y + p.h) : 0;
      const d = dx * dx + dy * dy;
      if (d < nearestDist) {
        nearestDist = d;
        nearestIdx = i;
      }
    }
    return nearestIdx;
  }

  function enterPanelAtPoint(clientX, clientY) {
    const idx = hitTestPanel(clientX, clientY);
    state.panelIndex = idx;
    state.fullPageMode = false;
    setHudVisible(false);
    renderCurrentFrame(true);
  }

  function exitToFullPage() {
    if (state.autoPlaying) stopAutoPlay(true);
    state.fullPageMode = true;
    setHudVisible(false);
    renderCurrentFrame(true);
  }

  function toggleFullPage() {
    if (state.fullPageMode) {
      state.fullPageMode = false;
      setHudVisible(false);
      renderCurrentFrame(true);
    } else {
      exitToFullPage();
    }
  }

  // ==================== CONTROLS & GESTURES ====================
  backBtn.addEventListener("click", closeReader);
  autoPlayBtn.addEventListener("click", toggleAutoPlay);
  modeToggleBtn.addEventListener("click", toggleFullPage);
  settingsBtn.addEventListener("click", () => settingsModal.classList.remove("hidden"));
  fullscreenBtn.addEventListener("click", closeReader);
  fullscreenTopBtn.addEventListener("click", closeReader);

  prevPageBtn.addEventListener("click", () => {
    const book = state.activeBook;
    if (!book || state.pageIndex <= 0) return;
    if (state.autoPlaying) stopAutoPlay(true);
    state.pageIndex--;
    state.panelIndex = 0;
    renderCurrentFrame(true);
  });

  nextPageBtn.addEventListener("click", () => {
    const book = state.activeBook;
    if (!book || state.pageIndex >= book.pages.length - 1) return;
    if (state.autoPlaying) stopAutoPlay(true);
    state.pageIndex++;
    state.panelIndex = 0;
    renderCurrentFrame(true);
  });

  pageSlider.addEventListener("input", () => {
    const target = parseInt(pageSlider.value, 10);
    if (!Number.isNaN(target) && state.activeBook && target < state.activeBook.pages.length) {
      if (state.autoPlaying) stopAutoPlay(true);
      state.pageIndex = target;
      state.panelIndex = 0;
      renderCurrentFrame(false);
    }
  });

  // Unified single-tap vs double-tap handler (Desktop mouse + iPad/iPhone touch)
  let suppressNextClick = false;
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let singleTapTimer = null;

  function handleTapAction(clientX, clientY, zone) {
    const now = Date.now();
    const dist = Math.hypot(clientX - lastTapX, clientY - lastTapY);
    const isDoubleTap = now - lastTapTime < 280 && dist < 44;

    if (isDoubleTap) {
      clearTimeout(singleTapTimer);
      singleTapTimer = null;
      lastTapTime = 0;

      if (state.fullPageMode) {
        // Kindle behavior: double-tap any panel in full-page view -> zoom into that panel!
        enterPanelAtPoint(clientX, clientY);
      } else {
        // Kindle behavior: double-tap in panel view -> smoothly zoom back out to full page!
        exitToFullPage();
      }
      return;
    }

    lastTapTime = now;
    lastTapX = clientX;
    lastTapY = clientY;

    clearTimeout(singleTapTimer);
    singleTapTimer = setTimeout(() => {
      singleTapTimer = null;
      if (state.fullPageMode) {
        // Bilibili Manga behavior: single-tap in full-page view toggles top/bottom HUD!
        setHudVisible(!state.hudVisible);
      } else {
        if (zone === "center") {
          setHudVisible(!state.hudVisible);
          return;
        }
        if (state.hudVisible) {
          setHudVisible(false);
          return;
        }
        const isRtl = state.settings.direction === "rtl";
        if (zone === "left") {
          isRtl ? stepNext() : stepPrev();
        } else if (zone === "right") {
          isRtl ? stepPrev() : stepNext();
        }
      }
    }, 220);
  }

  touchLayer.addEventListener("click", (e) => {
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    const zone = e.target.dataset && e.target.dataset.zone;
    if (!zone) return;
    handleTapAction(e.clientX, e.clientY, zone);
  });

  // Touch swipe gestures for iPad / iPhone
  let touchStartX = 0;
  let touchStartY = 0;
  let touchStartTime = 0;

  touchLayer.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchStartTime = Date.now();
    },
    { passive: true }
  );

  touchLayer.addEventListener(
    "touchend",
    (e) => {
      if (!e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      const dt = Date.now() - touchStartTime;
      if (dt < 600 && Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        suppressNextClick = true;
        clearTimeout(singleTapTimer);
        lastTapTime = 0;
        const isRtl = state.settings.direction === "rtl";
        // RTL manga: swipe right (dx > 0) = turning page left-to-right = Next
        if (dx > 0) {
          isRtl ? stepNext() : stepPrev();
        } else {
          isRtl ? stepPrev() : stepNext();
        }
      }
    },
    { passive: true }
  );

  // Mouse wheel navigation (debounced for smooth trackpad/wheel)
  readerView.addEventListener(
    "wheel",
    (e) => {
      if (!state.activeBook || !settingsModal.classList.contains("hidden")) return;
      e.preventDefault();
      const now = Date.now();
      if (now < state.wheelLockUntil) return;
      if (Math.abs(e.deltaY) < 12 && Math.abs(e.deltaX) < 12) return;
      state.wheelLockUntil = now + 260;
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (delta > 0) stepNext();
      else stepPrev();
    },
    { passive: false }
  );

  // Keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    if (!state.activeBook) return;
    if (!settingsModal.classList.contains("hidden")) {
      if (e.key === "Escape") settingsModal.classList.add("hidden");
      return;
    }

    const isRtl = state.settings.direction === "rtl";
    switch (e.key) {
      case "ArrowLeft":
        e.preventDefault();
        isRtl ? stepNext() : stepPrev();
        break;
      case "ArrowRight":
        e.preventDefault();
        isRtl ? stepPrev() : stepNext();
        break;
      case " ":
      case "Enter":
      case "PageDown":
      case "ArrowDown":
        e.preventDefault();
        stepNext();
        break;
      case "Backspace":
      case "PageUp":
      case "ArrowUp":
        e.preventDefault();
        stepPrev();
        break;
      case "p":
      case "P":
        e.preventDefault();
        toggleAutoPlay();
        break;
      case "f":
      case "F":
        e.preventDefault();
        toggleFullPage();
        break;
      case "g":
      case "G":
        e.preventDefault();
        fullscreenBtn.click();
        break;
      case "h":
      case "H":
        e.preventDefault();
        setHudVisible(!state.hudVisible);
        break;
      case "Escape":
        e.preventDefault();
        if (state.hudVisible) setHudVisible(false);
        else closeReader();
        break;
    }
  });

  // Re-fit panel smoothly on window resize / iPad rotation
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    if (!state.activeBook) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => renderCurrentFrame(false), 80);
  });

  // ==================== SETTINGS BINDINGS ====================
  function applyAnimTimingVars() {
    const preset = ANIM_PRESETS[state.settings.animation] || ANIM_PRESETS.kindle;
    readerView.style.setProperty("--pan-ms", `${preset.panMs}ms`);
    readerView.style.setProperty("--fade-ms", `${preset.fadeMs}ms`);
    readerView.style.setProperty("--mask-ms", `${preset.maskMs}ms`);
  }

  function updateSettingsUI() {
    directionSelect.value = state.settings.direction;
    animSelect.value = state.settings.animation;
    backdropSelect.value = state.settings.backdrop || "auto";
    autoPlaySpeedSelect.value = String(state.settings.autoPlaySpeed || 1);
    paddingSelect.value = String(state.settings.padding || 1);
    applyAnimTimingVars();
    syncAutoPlayUI();

    const isRtl = state.settings.direction === "rtl";
    navHintText.textContent = isRtl
      ? "整页：双击画框进单格 · 单击呼出菜单 ｜ 单格：←/点左 下一格 · P 自动播放 · 双击退整页"
      : "整页：双击画框进单格 · 单击呼出菜单 ｜ 单格：→/点右 下一格 · P 自动播放 · 双击退整页";
  }

  directionSelect.addEventListener("change", () => {
    state.settings.direction = directionSelect.value;
    saveSettings(state.settings);
    updateSettingsUI();
  });

  animSelect.addEventListener("change", () => {
    state.settings.animation = animSelect.value;
    saveSettings(state.settings);
    applyAnimTimingVars();
  });

  backdropSelect.addEventListener("change", () => {
    state.settings.backdrop = backdropSelect.value;
    saveSettings(state.settings);
    if (state.activeBook && state.activeBook.pages[state.pageIndex]) {
      const url = pageImageUrl(state.activeBook.id, state.activeBook.pages[state.pageIndex].image);
      const curSlot = state.activeSlot === "A" ? slotA : slotB;
      applyReaderBackdrop(url, curSlot.querySelector(".page-camera-img"));
    }
  });

  autoPlaySpeedSelect.addEventListener("change", () => {
    state.settings.autoPlaySpeed = parseFloat(autoPlaySpeedSelect.value) || 1;
    saveSettings(state.settings);
    if (state.autoPlaying) {
      scheduleNextAutoPlayTick(0);
    }
  });

  paddingSelect.addEventListener("change", () => {
    state.settings.padding = parseFloat(paddingSelect.value) || 1;
    saveSettings(state.settings);
    renderCurrentFrame(false);
  });

  // ==================== INIT ====================
  updateSettingsUI();
  fetchBooks();
})();
