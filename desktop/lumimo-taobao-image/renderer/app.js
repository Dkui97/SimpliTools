/* LUMIMO 图片模板 · 渲染层 UI 与批处理（合成逻辑在 render.js） */
(() => {
  'use strict';

  const api = window.lumimo;
  const $ = (id) => document.getElementById(id);

  const els = {
    list: $('file-list'),
    empty: $('empty'),
    countLabel: $('count-label'),
    clearAll: $('clear-all'),
    pickFiles: $('pick-files'),
    pickFolder: $('pick-folder'),
    sidebar: $('dropzone'),
    previewCard: $('preview-card'),
    previewCanvas: $('preview-canvas'),
    previewEmpty: $('preview-empty'),
    previewBadge: $('preview-badge'),
    kindSeg: $('kind-seg'),
    fitSeg: $('fit-seg'),
    pattern: $('pattern'),
    outDir: $('out-dir'),
    changeOut: $('change-out-dir'),
    openOut: $('open-out-dir'),
    skipExisting: $('skip-existing'),
    generate: $('generate'),
    progressRow: $('progress-row'),
    progressFill: $('progress-fill'),
    status: $('status'),
    footerStatus: $('footer-status'),
    toast: $('toast'),
    version: $('app-version')
  };

  const state = {
    spec: null,
    items: [],
    kind: 'main',
    fit: 'auto',
    pattern: '{stem}',
    outDir: '',
    outDirManual: false,
    skipExisting: false,
    selected: -1,
    busy: false,
    previewToken: 0
  };

  let previewImage = null; // { path, img }
  let toastTimer = null;

  /* ---------------- 通用 ---------------- */

  function toast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    requestAnimationFrame(() => els.toast.classList.add('show'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.classList.remove('show');
      setTimeout(() => {
        els.toast.hidden = true;
      }, 220);
    }, 2200);
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片解码失败'));
      img.src = src;
    });
  }

  function drawTemplate(ctx, tpl, img, fitMode) {
    window.LumimoRender.draw(ctx, tpl, state.spec.brand, img, fitMode);
  }

  /* ---------------- 列表 ---------------- */

  function formatSize(size, bytes) {
    const parts = [];
    if (size && size[0] && size[1]) parts.push(`${size[0]} × ${size[1]}`);
    if (bytes) parts.push(`${(bytes / 1024 / 1024).toFixed(1)} MB`);
    return parts.join(' · ') || '尺寸未知';
  }

  function renderList() {
    els.list.textContent = '';
    state.items.forEach((item, index) => {
      const li = document.createElement('li');
      li.className = 'file-row' + (index === state.selected ? ' active' : '');
      li.dataset.index = String(index);
      li.tabIndex = 0;

      const thumb = document.createElement('img');
      thumb.className = 'thumb';
      thumb.src = item.thumb;
      thumb.alt = '';
      thumb.loading = 'lazy';

      const meta = document.createElement('div');
      meta.className = 'file-meta';

      const name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = item.name;
      name.title = item.path;

      const sub = document.createElement('span');
      sub.className = 'file-sub';
      sub.textContent = formatSize(item.size, item.bytes);

      meta.append(name, sub);

      const remove = document.createElement('button');
      remove.className = 'row-remove';
      remove.dataset.action = 'remove';
      remove.setAttribute('aria-label', `移除 ${item.name}`);
      remove.innerHTML =
        '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8"/></svg>';

      li.append(thumb, meta, remove);
      els.list.appendChild(li);
    });

    els.empty.hidden = state.items.length > 0;
    els.countLabel.textContent = `${state.items.length} 张`;
    els.list.hidden = state.items.length === 0;
  }

  function updateControls() {
    els.generate.disabled = state.busy || state.items.length === 0;
    els.clearAll.disabled = state.items.length === 0;
    els.outDir.textContent = state.outDir || '尚未选择图片';
    els.outDir.title = state.outDir || '';
    els.openOut.disabled = !state.outDir || state.busy;
    els.changeOut.disabled = state.busy;
    els.pickFiles.disabled = state.busy;
    els.pickFolder.disabled = state.busy;
  }

  /* ---------------- 预览 ---------------- */

  function clearPreview() {
    els.previewCanvas.hidden = true;
    els.previewEmpty.hidden = false;
    els.previewBadge.hidden = true;
  }

  async function renderPreview() {
    const item = state.items[state.selected];
    if (!item) {
      clearPreview();
      return;
    }

    const token = (state.previewToken += 1);
    try {
      if (!previewImage || previewImage.path !== item.path) {
        const img = await loadImage(await api.raw(item.path));
        previewImage = { path: item.path, img };
      }
      if (token !== state.previewToken) return;

      const tpl = state.spec.templates[state.kind];
      els.previewCanvas.width = tpl.canvas[0];
      els.previewCanvas.height = tpl.canvas[1];
      drawTemplate(
        els.previewCanvas.getContext('2d'),
        tpl,
        previewImage.img,
        state.fit === 'auto' ? null : state.fit
      );
      els.previewCanvas.hidden = false;
      els.previewEmpty.hidden = true;
      els.previewBadge.hidden = false;
      els.previewBadge.textContent = `${tpl.canvas[0]} × ${tpl.canvas[1]}`;
    } catch (err) {
      clearPreview();
      toast(`预览失败：${err.message}`);
    }
  }

  /* ---------------- 文件管理 ---------------- */

  async function refreshOutDir() {
    if (state.outDirManual) return;
    state.outDir = await api.defaultOutDir(state.items.map((item) => item.path));
  }

  async function addItems(incoming) {
    const known = new Set(state.items.map((item) => item.path));
    const fresh = incoming.filter((item) => !known.has(item.path));
    if (!fresh.length) {
      if (incoming.length) toast('这些图片已经在列表里了');
      return;
    }

    state.items.push(...fresh);
    if (state.selected < 0) state.selected = state.items.length - fresh.length;
    await refreshOutDir();
    renderList();
    updateControls();
    await renderPreview();
    toast(`已添加 ${fresh.length} 张图片`);
  }

  async function removeAt(index) {
    state.items.splice(index, 1);
    if (!state.items.length) {
      state.selected = -1;
      previewImage = null;
      state.outDirManual = false;
      state.outDir = '';
    } else if (state.selected >= state.items.length) {
      state.selected = state.items.length - 1;
    } else if (index < state.selected) {
      state.selected -= 1;
    }
    if (state.items[state.selected]?.path !== previewImage?.path) previewImage = null;
    await refreshOutDir();
    renderList();
    updateControls();
    await renderPreview();
  }

  async function clearAll() {
    state.items = [];
    state.selected = -1;
    state.outDir = '';
    state.outDirManual = false;
    previewImage = null;
    renderList();
    updateControls();
    clearPreview();
  }

  /* ---------------- 生成 ---------------- */

  function buildName(index, itemName, taken) {
    const stem = itemName.replace(/\.[^.]+$/, '');
    const base =
      state.pattern
        .replace(/\{nn\}/g, String(index).padStart(2, '0'))
        .replace(/\{n\}/g, String(index))
        .replace(/\{stem\}/g, stem)
        .replace(/[\\/:*?"<>|]/g, '_')
        .trim() || stem;

    let name = `${base}.jpg`;
    let dup = 2;
    while (taken.has(name.toLowerCase())) {
      name = `${base}_${dup}.jpg`;
      dup += 1;
    }
    taken.add(name.toLowerCase());
    return name;
  }

  function setProgress(ratio, text) {
    els.progressFill.style.width = `${Math.round(ratio * 100)}%`;
    if (text) els.status.textContent = text;
  }

  function setBusy(busy) {
    state.busy = busy;
    els.generate.textContent = busy ? '正在生成…' : '开始生成';
    updateControls();
  }

  async function generate() {
    if (state.busy || !state.items.length) return;
    if (!state.outDir) {
      toast('请先选择出图文件夹');
      return;
    }

    const tpl = state.spec.templates[state.kind];
    const total = state.items.length;
    const taken = new Set();
    const failed = [];
    let saved = 0;
    let skipped = 0;

    els.footerStatus.hidden = true;
    els.status.classList.remove('error', 'success');
    els.progressRow.hidden = false;
    setProgress(0, `准备生成 ${total} 张…`);
    setBusy(true);

    try {
      for (let i = 0; i < total; i += 1) {
        const item = state.items[i];
        setProgress(i / total, `正在生成 ${i + 1}/${total} · ${item.name}`);
        try {
          const img = await loadImage(await api.raw(item.path));
          const canvas = document.createElement('canvas');
          canvas.width = tpl.canvas[0];
          canvas.height = tpl.canvas[1];
          drawTemplate(
            canvas.getContext('2d'),
            tpl,
            img,
            state.fit === 'auto' ? null : state.fit
          );
          const result = await api.save({
            dir: state.outDir,
            name: buildName(i + 1, item.name, taken),
            dataUrl: canvas.toDataURL('image/jpeg', 0.96),
            overwrite: !state.skipExisting
          });
          if (result.status === 'saved') saved += 1;
          else skipped += 1;
        } catch (err) {
          failed.push(`${item.name}：${err && err.message ? err.message : err}`);
        }
        setProgress((i + 1) / total, `已完成 ${i + 1}/${total}`);
      }
    } finally {
      setBusy(false);
    }

    const summary = [`完成 ${saved} 张`];
    if (skipped) summary.push(`跳过 ${skipped} 张`);
    if (failed.length) summary.push(`失败 ${failed.length} 张`);
    els.status.textContent = summary.join(' · ');
    els.status.classList.add(failed.length ? 'error' : 'success');

    if (failed.length) {
      els.footerStatus.hidden = false;
      els.footerStatus.className = 'status footer-status error';
      els.footerStatus.textContent = failed.slice(0, 2).join('；');
      toast(`有 ${failed.length} 张生成失败`);
    } else {
      toast(`已输出 ${saved} 张到「出图」`);
    }
  }

  /* ---------------- 模板分段 ---------------- */

  function buildKindSegments() {
    els.kindSeg.textContent = '';
    Object.entries(state.spec.templates).forEach(([key, tpl]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.kind = key;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', key === state.kind ? 'true' : 'false');
      const label = document.createElement('span');
      label.textContent = tpl.label || key;
      const size = document.createElement('span');
      size.className = 'seg-size';
      size.textContent = `${tpl.canvas[0]}×${tpl.canvas[1]}`;
      btn.append(label, size);
      els.kindSeg.appendChild(btn);
    });
  }

  function syncSegments() {
    els.kindSeg.querySelectorAll('button').forEach((btn) => {
      btn.setAttribute('aria-checked', btn.dataset.kind === state.kind ? 'true' : 'false');
    });
    els.fitSeg.querySelectorAll('button').forEach((btn) => {
      btn.setAttribute('aria-checked', btn.dataset.fit === state.fit ? 'true' : 'false');
    });
  }

  /* ---------------- 事件 ---------------- */

  function bindEvents() {
    els.pickFiles.addEventListener('click', async () => {
      const result = await api.pickImages();
      if (!result.canceled) await addItems(result.items);
    });

    els.pickFolder.addEventListener('click', async () => {
      const result = await api.pickFolder();
      if (result.canceled) return;
      if (!result.items.length) toast('这个文件夹里没有可用的图片');
      else await addItems(result.items);
    });

    els.list.addEventListener('click', (event) => {
      const row = event.target.closest('.file-row');
      if (!row) return;
      const index = Number(row.dataset.index);
      if (event.target.closest('[data-action="remove"]')) {
        removeAt(index);
        return;
      }
      state.selected = index;
      previewImage = null;
      renderList();
      renderPreview();
    });

    els.list.addEventListener('keydown', (event) => {
      const row = event.target.closest('.file-row');
      if (!row) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        row.click();
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        removeAt(Number(row.dataset.index));
      }
    });

    els.clearAll.addEventListener('click', clearAll);

    els.kindSeg.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-kind]');
      if (!btn || btn.dataset.kind === state.kind) return;
      state.kind = btn.dataset.kind;
      syncSegments();
      renderPreview();
    });

    els.fitSeg.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-fit]');
      if (!btn || btn.dataset.fit === state.fit) return;
      state.fit = btn.dataset.fit;
      syncSegments();
      renderPreview();
    });

    els.pattern.addEventListener('input', () => {
      state.pattern = els.pattern.value || '{stem}';
    });

    els.skipExisting.addEventListener('click', () => {
      state.skipExisting = !state.skipExisting;
      els.skipExisting.setAttribute('aria-checked', state.skipExisting ? 'true' : 'false');
    });

    els.changeOut.addEventListener('click', async () => {
      const picked = await api.pickOutDir(state.outDir);
      if (!picked) return;
      state.outDir = picked;
      state.outDirManual = true;
      updateControls();
    });

    els.openOut.addEventListener('click', async () => {
      if (!state.outDir) return;
      const error = await api.reveal(state.outDir);
      if (error) toast(`打不开文件夹：${error}`);
    });

    els.generate.addEventListener('click', generate);

    $('win-close').addEventListener('click', () => api.win.close());
    $('win-min').addEventListener('click', () => api.win.minimize());
    $('win-max').addEventListener('click', () => api.win.maximize());

    window.addEventListener('dragover', (event) => event.preventDefault());
    window.addEventListener('drop', (event) => event.preventDefault());

    els.sidebar.addEventListener('dragover', (event) => {
      event.preventDefault();
      els.sidebar.classList.add('dragover');
    });
    els.sidebar.addEventListener('dragleave', (event) => {
      if (!els.sidebar.contains(event.relatedTarget)) els.sidebar.classList.remove('dragover');
    });
    els.sidebar.addEventListener('drop', async (event) => {
      event.preventDefault();
      els.sidebar.classList.remove('dragover');
      const paths = [...(event.dataTransfer?.files || [])]
        .map((file) => api.pathForFile(file))
        .filter(Boolean);
      if (!paths.length) return;
      const items = await api.addPaths(paths);
      if (!items.length) toast('没有识别到可用的图片');
      else await addItems(items);
    });

    window.addEventListener('keydown', (event) => {
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        els.pickFiles.click();
      }
      if (mod && event.key === 'Enter') {
        event.preventDefault();
        generate();
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (!state.items.length || event.target === els.pattern) return;
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const next = Math.min(
          Math.max((state.selected < 0 ? 0 : state.selected) + step, 0),
          state.items.length - 1
        );
        if (next === state.selected) return;
        state.selected = next;
        previewImage = null;
        renderList();
        renderPreview();
      }
    });
  }

  /* ---------------- 启动 ---------------- */

  async function boot() {
    state.spec = await api.spec();
    const info = await api.info();
    els.version.textContent = `v${info.version}`;

    buildKindSegments();
    syncSegments();
    bindEvents();
    renderList();
    updateControls();
    clearPreview();
  }

  boot().catch((err) => {
    els.previewEmpty.querySelector('.empty-sub').textContent = `启动失败：${err.message}`;
  });
})();
