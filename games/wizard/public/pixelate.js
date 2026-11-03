'use strict';
// 浏览器本地像素化与外观选择器。原图始终留在浏览器，确认时只上传32×48立绘与48×48头像。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WizardPixelate = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const NAMES = ['星辉学徒', '赤焰术士', '林语德鲁伊', '霜原先知', '夜影游侠', '晨曦修士', '雷鸣老者', '沙海旅人', '潮汐巫女', '齿轮发明家', '月下猫巫', '南瓜灯小鬼'];
  const PREFIX = '/api/games/wizard/me/appearance/';
  const clamp = (n, min, max) => Math.max(min, Math.min(max, Number.isFinite(+n) ? +n : min));
  const presetUrl = (n) => '/games/wizard/sprites/wizard-' + String(clamp(n, 1, 12)).padStart(2, '0') + '.png';
  function cropRect(width, height, options = {}) {
    const zoom = clamp(options.zoom == null ? 1 : options.zoom, 1, 4);
    const w = Math.min(width, height * 2 / 3) / zoom, h = w * 1.5;
    return { x: (width - w) * clamp(options.x == null ? 50 : options.x, 0, 100) / 100,
      y: (height - h) * clamp(options.y == null ? 50 : options.y, 0, 100) / 100, width: w, height: h };
  }
  function validateSource({ type, width, height }) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(type)) return '请选择 PNG、JPG 或 WebP 图片';
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 32 || height < 48) return '原图太小，至少需要 32 像素宽、48 像素高';
    if (width > 16384 || height > 16384 || width * height > 64000000) return '原图太大，请先缩小到 6400 万像素以内';
    return null;
  }
  function fitSourceSize(width, height) {
    const factor = Math.min(1, 1600 / Math.max(width, height));
    // 两边使用同一比例；短边不足输出尺寸时由后面的区域采样放大，不在这里拉伸。
    return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
  }
  function average(source, crop) {
    const out = new Uint8ClampedArray(32 * 48 * 4);
    for (let y = 0; y < 48; y++) for (let x = 0; x < 32; x++) {
      const x0 = crop.x + x * crop.width / 32, x1 = crop.x + (x + 1) * crop.width / 32;
      const y0 = crop.y + y * crop.height / 48, y1 = crop.y + (y + 1) * crop.height / 48;
      let r = 0, g = 0, b = 0, alpha = 0, weight = 0;
      for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++) for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++) {
        if (xx < 0 || yy < 0 || xx >= source.width || yy >= source.height) continue;
        const w = Math.max(0, Math.min(xx + 1, x1) - Math.max(xx, x0)) * Math.max(0, Math.min(yy + 1, y1) - Math.max(yy, y0));
        const i = (yy * source.width + xx) * 4, a = source.data[i + 3] / 255;
        r += source.data[i] * w * a; g += source.data[i + 1] * w * a; b += source.data[i + 2] * w * a; alpha += a * w; weight += w;
      }
      const i = (y * 32 + x) * 4;
      if (weight && alpha / weight >= .5) { out[i] = r / alpha; out[i + 1] = g / alpha; out[i + 2] = b / alpha; out[i + 3] = 255; }
    }
    return out;
  }
  function removeBackground(data) {
    const corners = [0, 31, 47 * 32, 48 * 32 - 1].map((n) => Array.from(data.subarray(n * 4, n * 4 + 3)));
    let bg = corners[0], best = -1;
    for (const c of corners) {
      const score = corners.filter((d) => c.reduce((sum, v, i) => sum + (v - d[i]) ** 2, 0) < 46 ** 2).length;
      if (score > best) { bg = c; best = score; }
    }
    const seen = new Uint8Array(32 * 48), queue = [];
    const add = (x, y) => {
      if (x < 0 || x >= 32 || y < 0 || y >= 48) return;
      const n = y * 32 + x, i = n * 4;
      if (seen[n]) return; seen[n] = 1;
      if (data[i + 3] && bg.reduce((sum, v, k) => sum + (v - data[i + k]) ** 2, 0) > 46 ** 2) return;
      queue.push(n); data.fill(0, i, i + 4);
    };
    for (let x = 0; x < 32; x++) { add(x, 0); add(x, 47); }
    for (let y = 0; y < 48; y++) { add(0, y); add(31, y); }
    for (let q = 0; q < queue.length; q++) { const n = queue[q], x = n % 32, y = Math.floor(n / 32); add(x - 1, y); add(x + 1, y); add(x, y - 1); add(x, y + 1); }
  }
  function quantize(data, limit) {
    const histogram = new Map();
    for (let i = 0; i < data.length; i += 4) if (data[i + 3]) {
      const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
      if (!histogram.has(key)) histogram.set(key, { c: [data[i], data[i + 1], data[i + 2]], count: 0 });
      histogram.get(key).count++;
    }
    let boxes = [Array.from(histogram.values())];
    while (boxes.length < limit) {
      let chosen = -1, axis = 0, score = -1;
      boxes.forEach((box, i) => {
        if (box.length < 2) return;
        for (let a = 0; a < 3; a++) {
          const span = Math.max(...box.map((p) => p.c[a])) - Math.min(...box.map((p) => p.c[a]));
          const s = span * box.reduce((sum, p) => sum + p.count, 0);
          if (s > score) { score = s; chosen = i; axis = a; }
        }
      });
      if (chosen < 0) break;
      const box = boxes[chosen].slice().sort((a, b) => a.c[axis] - b.c[axis]);
      const half = box.reduce((sum, p) => sum + p.count, 0) / 2;
      let n = 0, cut = 1;
      for (let i = 0; i < box.length - 1; i++) { n += box[i].count; cut = i + 1; if (n >= half) break; }
      boxes.splice(chosen, 1, box.slice(0, cut), box.slice(cut));
    }
    const palette = boxes.filter((b) => b.length).map((box) => {
      const total = box.reduce((sum, p) => sum + p.count, 0);
      return [0, 1, 2].map((k) => Math.round(box.reduce((sum, p) => sum + p.c[k] * p.count, 0) / total));
    });
    for (let i = 0; i < data.length; i += 4) if (data[i + 3]) {
      let chosen = palette[0], best = Infinity;
      for (const c of palette) { const d = c.reduce((sum, v, k) => sum + (v - data[i + k]) ** 2, 0); if (d < best) { best = d; chosen = c; } }
      data[i] = chosen[0]; data[i + 1] = chosen[1]; data[i + 2] = chosen[2];
    }
  }
  function pixelate(source, crop, options = {}) {
    const data = average(source, crop), max = [8, 12, 16].includes(+options.colors) ? +options.colors : 16;
    if (options.removeBackground) removeBackground(data);
    const transparent = data.some((value, i) => i % 4 === 3 && value === 0);
    quantize(data, max - (transparent ? 1 : 0) - (options.outline && transparent ? 1 : 0));
    if (options.outline && transparent) {
      const original = data.slice();
      for (let y = 0; y < 48; y++) for (let x = 0; x < 32; x++) {
        const i = (y * 32 + x) * 4;
        if (!original[i + 3] && [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].some(([xx, yy]) => xx >= 0 && xx < 32 && yy >= 0 && yy < 48 && original[(yy * 32 + xx) * 4 + 3])) data.set([11, 14, 26, 255], i);
      }
    }
    return { width: 32, height: 48, data };
  }
  function squareAvatar(sprite) {
    const data = new Uint8ClampedArray(48 * 48 * 4);
    if (!sprite.data.some((v, i) => i % 4 === 3 && v === 0)) for (let i = 0; i < data.length; i += 4) data.set(sprite.data.subarray(0, 4), i);
    for (let y = 0; y < 48; y++) data.set(sprite.data.subarray(y * 128, (y + 1) * 128), (y * 48 + 8) * 4);
    return { width: 48, height: 48, data };
  }
  function createDraft(submit) {
    let choice = null, closed = false, busy = false;
    return {
      stagePreset(preset) { if (!closed && !busy && Number.isInteger(preset) && preset >= 1 && preset <= 12) choice = { url: PREFIX + 'preset', body: { preset } }; },
      stageUpload(body) { if (!closed && !busy) choice = { url: PREFIX + 'upload', body: { spriteDataUrl: body.spriteDataUrl, avatarDataUrl: body.avatarDataUrl } }; },
      clear() { if (!closed && !busy) choice = null; },
      cancel() { if (!busy) { closed = true; choice = null; } },
      async confirm() {
        if (closed || busy || !choice) return { ok: false, error: '请先选择外观或生成预览' };
        busy = true;
        try { const r = await submit(choice.url, choice.body); if (r.ok) { closed = true; choice = null; } return r; }
        catch { return { ok: false, error: '保存没有完成，请检查网络后重试' }; }
        finally { busy = false; }
      },
    };
  }
  let activeClose = null;
  function open({ appearance = { kind: 'preset', preset: 1 }, submit, onSaved = () => {} }) {
    if (activeClose) activeClose();
    const $ = (id) => document.getElementById(id), modal = $('wzAppearanceModal');
    if (!modal) return;
    const draft = createDraft(submit), previousFocus = document.activeElement;
    let source = null, image = null, preview = null, busy = false, generation = 0, pointer = null;
    const listeners = [];
    const listen = (el, type, fn) => { el.addEventListener(type, fn); listeners.push([el, type, fn]); };
    function close() {
      if (busy) return;
      generation++; draft.cancel(); source = image = preview = null;
      modal.classList.add('hidden');
      for (const [el, type, fn] of listeners) el.removeEventListener(type, fn);
      activeClose = null;
      if (previousFocus && previousFocus.focus) previousFocus.focus();
    }
    activeClose = close;
    function error(message) { $('wzAppearanceError').textContent = message || ''; }
    function selectPreset(n) {
      source = image = preview = null; generation++; draft.stagePreset(n);
      $('wzUploadEditor').classList.add('hidden'); $('wzAppearanceConfirm').disabled = false;
      $('wzAppearanceSummary').textContent = '已选：' + NAMES[n - 1] + '，确认后生效'; error('');
      modal.querySelectorAll('[data-wz-preset]').forEach((b) => { b.setAttribute('aria-pressed', String(+b.dataset.wzPreset === n)); });
    }
    $('wzAppearancePresets').innerHTML = NAMES.map((name, i) => `<button type="button" class="wz-preset" data-wz-preset="${i + 1}" aria-pressed="false"><span class="wz-preset-sprite" style="background-image:url('${presetUrl(i + 1)}')"></span><span>${name}</span></button>`).join('');
    modal.querySelectorAll('[data-wz-preset]').forEach((button) => listen(button, 'click', () => selectPreset(+button.dataset.wzPreset)));
    $('wzUploadEditor').classList.add('hidden'); $('wzAppearanceError').textContent = '';
    $('wzAppearanceConfirm').disabled = true; $('wzAppearanceConfirm').textContent = '确认使用';
    $('wzAppearanceSummary').textContent = '选择一个预设，或上传自己的图；确认后才保存。';
    $('wzAppearanceFile').value = '';
    if (appearance.kind === 'preset') selectPreset(clamp(appearance.preset || 1, 1, 12));
    function pixelsToCanvas(pixels, canvas) {
      canvas.width = pixels.width; canvas.height = pixels.height;
      const ctx = canvas.getContext('2d'), im = ctx.createImageData(pixels.width, pixels.height);
      im.data.set(pixels.data); ctx.putImageData(im, 0, 0);
    }
    function redraw() {
      if (!source || !image) return;
      const crop = cropRect(source.width, source.height, { zoom: +$('wzCropZoom').value, x: +$('wzCropX').value, y: +$('wzCropY').value });
      const cv = $('wzCropCanvas'), ctx = cv.getContext('2d'), scale = Math.min(cv.width / source.width, cv.height / source.height);
      const dx = (cv.width - source.width * scale) / 2, dy = (cv.height - source.height * scale) / 2;
      ctx.clearRect(0, 0, cv.width, cv.height); ctx.fillStyle = '#151a2e'; ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(image, dx, dy, source.width * scale, source.height * scale);
      const x = dx + crop.x * scale, y = dy + crop.y * scale, w = crop.width * scale, h = crop.height * scale;
      ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(0, 0, cv.width, y); ctx.fillRect(0, y + h, cv.width, cv.height - y - h); ctx.fillRect(0, y, x, h); ctx.fillRect(x + w, y, cv.width - x - w, h);
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.strokeRect(x, y, w, h);
      preview = pixelate(source, crop, { colors: +$('wzColorLimit').value, removeBackground: $('wzRemoveBackground').checked, outline: $('wzAddOutline').checked });
      pixelsToCanvas(preview, $('wzPixelPreview'));
      const stage = $('wzPixelStage'), sc = stage.getContext('2d');
      sc.imageSmoothingEnabled = false; sc.fillStyle = '#0b0e1a'; sc.fillRect(0, 0, stage.width, stage.height);
      sc.fillStyle = '#343e63'; sc.beginPath(); sc.moveTo(12, 104); sc.lineTo(112, 68); sc.lineTo(212, 104); sc.lineTo(112, 140); sc.closePath(); sc.fill();
      sc.drawImage($('wzPixelPreview'), 80, 14, 64, 96);
      const colors = new Set(); for (let i = 0; i < preview.data.length; i += 4) colors.add(Array.from(preview.data.subarray(i, i + 4)).join(','));
      $('wzAppearanceSummary').textContent = `预览：32×48 · ${colors.size} 色；确认后才上传。`;
      const avatar = document.createElement('canvas'); pixelsToCanvas(squareAvatar(preview), avatar);
      draft.stageUpload({ spriteDataUrl: $('wzPixelPreview').toDataURL('image/png'), avatarDataUrl: avatar.toDataURL('image/png') });
      $('wzAppearanceConfirm').disabled = false;
    }
    listen($('wzAppearanceFile'), 'change', async (event) => {
      const file = event.target.files && event.target.files[0]; event.target.value = '';
      if (!file || busy) return;
      generation++; draft.clear(); source = image = preview = null;
      $('wzUploadEditor').classList.add('hidden'); $('wzAppearanceConfirm').disabled = true;
      $('wzAppearanceSummary').textContent = '正在读取图片，生成预览后才可确认。';
      modal.querySelectorAll('[data-wz-preset]').forEach((button) => button.setAttribute('aria-pressed', 'false'));
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return error('请选择 PNG、JPG 或 WebP 图片');
      if (file.size > 10 * 1024 * 1024) return error('原图超过 10MB，请先缩小图片');
      const token = generation, url = URL.createObjectURL(file), img = new Image();
      try {
        await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url; });
        if (token !== generation) return;
        const message = validateSource({ type: file.type, width: img.naturalWidth, height: img.naturalHeight });
        if (message) return error(message);
        // 原图只在浏览器解码，先等比缩至1600以内再做区域平均，避免每次拖动处理巨量像素。
        const buffer = document.createElement('canvas'), size = fitSourceSize(img.naturalWidth, img.naturalHeight);
        buffer.width = size.width; buffer.height = size.height;
        const ctx = buffer.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0, buffer.width, buffer.height);
        source = { width: buffer.width, height: buffer.height, data: ctx.getImageData(0, 0, buffer.width, buffer.height).data }; image = buffer;
        $('wzCropZoom').value = '1'; $('wzCropX').value = '50'; $('wzCropY').value = '50'; $('wzColorLimit').value = '16';
        $('wzRemoveBackground').checked = false; $('wzAddOutline').checked = false;
        modal.querySelectorAll('[data-wz-preset]').forEach((button) => button.setAttribute('aria-pressed', 'false'));
        $('wzUploadEditor').classList.remove('hidden'); error(''); redraw();
        $('wzUploadEditor').scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } catch { if (token === generation) error('这张图片无法打开，请换一张 PNG、JPG 或 WebP 图片'); }
      finally { URL.revokeObjectURL(url); }
    });
    for (const id of ['wzCropZoom', 'wzCropX', 'wzCropY', 'wzColorLimit', 'wzRemoveBackground', 'wzAddOutline']) listen($(id), 'input', () => { if (!busy) redraw(); });
    const cropCanvas = $('wzCropCanvas');
    listen(cropCanvas, 'pointerdown', (event) => {
      if (!source || busy) return;
      pointer = { x: event.clientX, y: event.clientY, cropX: +$('wzCropX').value, cropY: +$('wzCropY').value };
      cropCanvas.setPointerCapture(event.pointerId); event.preventDefault();
    });
    listen(cropCanvas, 'pointermove', (event) => {
      if (!pointer || !source || busy) return;
      const r = cropCanvas.getBoundingClientRect(), scale = Math.min(cropCanvas.width / source.width, cropCanvas.height / source.height);
      const c = cropRect(source.width, source.height, { zoom: +$('wzCropZoom').value });
      $('wzCropX').value = String(clamp(pointer.cropX + (event.clientX - pointer.x) * cropCanvas.width / r.width / scale / Math.max(1, source.width - c.width) * 100, 0, 100));
      $('wzCropY').value = String(clamp(pointer.cropY + (event.clientY - pointer.y) * cropCanvas.height / r.height / scale / Math.max(1, source.height - c.height) * 100, 0, 100));
      redraw();
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) listen(cropCanvas, type, () => { pointer = null; });
    listen($('wzAppearanceCancel'), 'click', close); listen($('wzAppearanceClose'), 'click', close);
    listen(modal, 'click', (event) => { if (event.target === modal) close(); });
    listen(modal, 'keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key === 'Tab') {
        const focusable = Array.from(modal.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled])')).filter((el) => el.getClientRects().length);
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    });
    listen($('wzAppearanceConfirm'), 'click', async () => {
      if (busy) return;
      busy = true; generation++; error('');
      const controls = Array.from(modal.querySelectorAll('button, input, select'));
      controls.forEach((el) => { el.disabled = true; }); $('wzAppearanceConfirm').textContent = '保存中…';
      const result = await draft.confirm();
      busy = false; controls.forEach((el) => { el.disabled = false; }); $('wzAppearanceConfirm').textContent = '确认使用';
      if (result.ok) { close(); await onSaved(result); }
      else error(result.error || '外观没有保存，请重试');
    });
    modal.classList.remove('hidden'); $('wzAppearanceClose').focus();
    return { close };
  }
  return { NAMES, presetUrl, cropRect, validateSource, fitSourceSize, pixelate, squareAvatar, createDraft, open };
});
