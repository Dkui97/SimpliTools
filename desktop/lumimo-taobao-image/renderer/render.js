/* 版式合成：与 template.py 对齐的 Canvas 实现（无 DOM 之外依赖） */
(() => {
  'use strict';

  const FONT_FAMILIES = {
    georgia: 'Georgia, "Times New Roman", serif',
    times: '"Times New Roman", Times, serif',
    constan: 'Constantia, Georgia, serif',
    arial: 'Arial, Helvetica, sans-serif',
    msyh: '"Microsoft YaHei", "PingFang SC", sans-serif',
    msyhbd: '"Microsoft YaHei", "PingFang SC", sans-serif',
    simhei: 'SimHei, "Microsoft YaHei", sans-serif',
    simsun: 'SimSun, "Microsoft YaHei", serif',
    pingfang: '"PingFang SC", "Microsoft YaHei", sans-serif'
  };

  function fontFamily(names, fallback) {
    const first = Array.isArray(names) ? names[0] : names;
    const key = String(first || '')
      .replace(/\.[^.]+$/, '')
      .toLowerCase();
    return FONT_FAMILIES[key] || fallback;
  }

  function median(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] || 0;
  }

  function edgeMedianColor(ctx, w, h) {
    const data = ctx.getImageData(0, 0, w, h).data;
    const rs = [];
    const gs = [];
    const bs = [];
    const push = (x, y) => {
      const i = (y * w + x) * 4;
      rs.push(data[i]);
      gs.push(data[i + 1]);
      bs.push(data[i + 2]);
    };

    const rows = new Set();
    for (let y = 0; y < 3 && y < h; y += 1) {
      rows.add(y);
      rows.add(h - 1 - y);
    }
    rows.forEach((y) => {
      for (let x = 0; x < w; x += 1) push(x, y);
    });

    const cols = new Set();
    for (let x = 0; x < 3 && x < w; x += 1) {
      cols.add(x);
      cols.add(w - 1 - x);
    }
    cols.forEach((x) => {
      for (let y = 0; y < h; y += 1) push(x, y);
    });

    return `rgb(${median(rs)}, ${median(gs)}, ${median(bs)})`;
  }

  function preparePhoto(img, w, h, mode) {
    const W = img.naturalWidth;
    const H = img.naturalHeight;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (mode === 'contain') {
      const scale = Math.min(w / W, h / H);
      const nw = Math.max(Math.round(W * scale), 1);
      const nh = Math.max(Math.round(H * scale), 1);

      const small = document.createElement('canvas');
      small.width = nw;
      small.height = nh;
      const sctx = small.getContext('2d', { willReadFrequently: true });
      sctx.imageSmoothingEnabled = true;
      sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(img, 0, 0, nw, nh);

      ctx.fillStyle = edgeMedianColor(sctx, nw, nh);
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(small, Math.floor((w - nw) / 2), Math.floor((h - nh) / 2));
      return canvas;
    }

    const target = w / h;
    let sx = 0;
    let sy = 0;
    let sw = W;
    let sh = H;
    if (W / H > target) {
      sw = H * target;
      sx = (W - sw) / 2;
    } else {
      sh = W / target;
      sy = (H - sh) / 2;
    }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
    return canvas;
  }

  function drawFog(ctx, W, H, cfg) {
    const h = Math.min(cfg.height, H);
    for (let y = 0; y < h; y += 1) {
      const a = cfg.opacity * Math.pow(1 - y / Math.max(h - 1, 1), cfg.power);
      ctx.fillStyle = `rgba(255, 255, 255, ${a.toFixed(4)})`;
      ctx.fillRect(0, y, W, 1);
    }
  }

  function drawTracked(ctx, cx, baseline, text, font, tracking, color) {
    const chars = [...text];
    ctx.font = font;
    const widths = chars.map((ch) => ctx.measureText(ch).width);
    const total =
      widths.reduce((sum, w) => sum + w, 0) + tracking * Math.max(chars.length - 1, 0);
    let x = cx - total / 2;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = color;
    chars.forEach((ch, i) => {
      ctx.fillText(ch, x, baseline);
      x += widths[i] + tracking;
    });
  }

  function draw(ctx, tpl, brand, img, fitMode) {
    const CW = tpl.canvas[0];
    const CH = tpl.canvas[1];
    const [px, py, pw, ph] = tpl.photo_box;

    ctx.clearRect(0, 0, CW, CH);
    ctx.fillStyle = tpl.bg || '#FFFFFF';
    ctx.fillRect(0, 0, CW, CH);

    ctx.drawImage(preparePhoto(img, pw, ph, fitMode || tpl.photo_fit), px, py);
    if (tpl.fog) drawFog(ctx, CW, CH, tpl.fog);

    const enFont = `${tpl.en_size}px ${fontFamily(brand.en_font, 'Georgia, serif')}`;
    const cnFont = `${tpl.cn_size}px ${fontFamily(brand.cn_font, '"Microsoft YaHei", sans-serif')}`;

    drawTracked(ctx, CW / 2, tpl.en_baseline, brand.en, enFont, tpl.en_tracking, brand.en_color);
    drawTracked(ctx, CW / 2, tpl.cn_baseline, brand.cn, cnFont, tpl.cn_tracking, brand.cn_color);
  }

  window.LumimoRender = { draw, preparePhoto, fontFamily };
})();
