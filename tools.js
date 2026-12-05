'use strict';
// Canvas tools: text, inserted image, crop / canvas size, edge handles and pointer input.
// Loaded in order editor.js -> tools.js -> app.js (they share one scope; see README).

/* ==========================================================================
   Text tool: a hidden textarea holds the text and caret, the text itself
   is painted on the canvas with a dashed box, selection, caret and handles.
   Side handles change the wrap width, corner handles scale the text.
   ========================================================================== */

let textCanvasPos = null;               // top-left of the text being edited (canvas px), null = no text open
const textActive = () => !!textCanvasPos;
let caretOn = true, caretTimer = 0;
let textSize = 6, textResize = null;    // in-progress text size (Size x image scale), corner / side drag state
let textBoxW = null;                    // wrap width of the text being edited (null = wrap at the image edge)
let textSY = 1;                         // vertical stretch (always 1 now; older stretched text still draws with its own sy)
let textDrag = null;                    // [dx, dy] from the pointer to the text's corner while it is dragged

function refocusText() { if (textActive()) textInput.focus({ preventScroll: true }); }

// Wrap width: the width you dragged the box to, otherwise the text wraps at the right edge of the image
function curWrap() {
  if (textBoxW) return textBoxW;
  const fs = textPx(textSize);
  return Math.max(fs * 6, baseCv.width - textCanvasPos[0] - fs * 0.3);
}

// Box around the in-progress text: used for drawing, handles and hit-testing
function textBox() {
  const m = layoutText(textInput.value, textSize, curWrap());
  return { x: textCanvasPos[0], y: textCanvasPos[1], w: textBoxW || Math.max(m.w, m.fs * 4), h: m.h * textSY, fs: m.fs, lines: m.lines };
}
const textHandles = () => {
  const t = textBox(), pad = 5 * pxScale();
  const x1 = t.x - pad, y1 = t.y - pad, x2 = t.x + t.w + pad, y2 = t.y + t.h + pad, mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
  return [['nw', x1, y1], ['ne', x2, y1], ['sw', x1, y2], ['se', x2, y2], ['w', x1, my], ['e', x2, my]];
};
const textHandleHit = p => nearestHandle(textHandles(), p);

function hitTestText(p) {
  if (!textActive()) return false;
  const t = textBox(), pad = 12;
  return inBox(p, { x: t.x - pad, y: t.y - pad, w: t.w + 2 * pad, h: t.h + 2 * pad });
}

// Dashed box, selection, handles and blinking caret so the in-progress text is easy to see and grab
function drawTextBox(c) {
  const t = textBox(), k = pxScale(), pad = 5 * k, lh = t.fs * TEXT_LINE * textSY;
  c.save();
  drawFrame(c, t.x - pad, t.y - pad, t.w + pad * 2, t.h + pad * 2, 2 * k, 6 * k);
  c.font = textFont(t.fs);
  const s = textInput.selectionStart, e = textInput.selectionEnd;
  if (s !== e) { // selection highlight, visual line by visual line
    c.fillStyle = 'rgba(52, 152, 219, 0.35)';
    t.lines.forEach((l, i) => {
      const ls = l.start, le = ls + l.t.length, next = t.lines[i + 1];
      const nl = !!next && next.start > le && s <= le && e > le;   // selection includes the line break
      const a = Math.min(Math.max(s, ls), le), b = Math.max(a, Math.min(e, le));
      if (a < b || nl) {
        const x0 = c.measureText(l.t.slice(0, a - ls)).width;
        const x1 = c.measureText(l.t.slice(0, b - ls)).width + (nl ? t.fs * 0.3 : 0);
        c.fillRect(t.x + x0, t.y + i * lh, x1 - x0, lh);
      }
    });
  }
  if (caretOn) {
    const caret = textInput.selectionDirection === 'backward' ? s : e;
    let li = 0;
    t.lines.forEach((l, i) => { if (l.start <= caret) li = i; });
    const l = t.lines[li];
    const cx = t.x + c.measureText(l.t.slice(0, caret - l.start)).width + 1 * k, cy = t.y + li * lh;
    c.lineCap = 'butt';
    c.strokeStyle = '#000000'; c.lineWidth = 3.5 * k;
    c.beginPath(); c.moveTo(cx, cy); c.lineTo(cx, cy + t.fs * 1.15 * textSY); c.stroke();
    c.strokeStyle = '#ffffff'; c.lineWidth = 1.5 * k;
    c.beginPath(); c.moveTo(cx, cy); c.lineTo(cx, cy + t.fs * 1.15 * textSY); c.stroke();
  }
  drawHandles(c, textHandles(), k);
  c.restore();
}

// ---- Open / cancel / place ----
function openTextEditor(canvasX, canvasY) {
  textCanvasPos = [canvasX, canvasY];
  textSize = scaled();
  textBoxW = null;
  textSY = 1;
  textInput.value = '';
  caretOn = true;
  clearInterval(caretTimer);
  caretTimer = setInterval(() => { caretOn = !caretOn; redraw(); }, 530);
  redraw();
  setTimeout(refocusText, 10);
}

function cancelTextEditor() {
  clearInterval(caretTimer);
  textCanvasPos = null;
  textDrag = null;
  textResize = null;
  textInput.blur();
  redraw();
}

function placeText() {
  if (!textActive()) return;
  const text = textInput.value.replace(/\s+$/, '');
  if (!text.trim()) { cancelTextEditor(); return; }
  pushOp({ tool: 'text', color: curColor(), size: textSize, a: [textCanvasPos[0], textCanvasPos[1]], text, bw: curWrap(), sy: textSY });
  rebuildBase();
  cancelTextEditor();
}

// ---- Resize with the handles ----
function startTextResize(mode) {
  const t = textBox();
  textResize = {
    mode,
    ax: mode.includes('w') ? t.x + t.w : t.x,   // the opposite edges stay put
    ay: mode.includes('n') ? t.y + t.h : t.y,
    w0: Math.max(1, t.w), h0: Math.max(1, t.h), size0: textSize, bw0: textBoxW
  };
}

// Left / right handles change the box width (the text wraps to fit, the size stays the same).
// Corner handles scale the text in proportion and update the Size control, so both always agree.
function updateTextResize(p) {
  const r = textResize, m = r.mode, pad = 5 * pxScale();
  if (m === 'e' || m === 'w') {
    const newW = m === 'e' ? p[0] - pad - r.ax : r.ax - p[0] - pad;
    textBoxW = Math.max(textPx(textSize) * 1.5, newW);
    textCanvasPos[0] = m === 'e' ? r.ax : r.ax - textBoxW;
  } else {
    const fx = (m.includes('e') ? p[0] - pad - r.ax : r.ax - p[0] - pad) / r.w0;
    const fy = (m.includes('s') ? p[1] - pad - r.ay : r.ay - p[1] - pad) / r.h0;
    const k = imgScale();
    // Whole Size steps, within the Size control's range, so the Size box shows exactly what is drawn
    const units = roundSize(clampSize(r.size0 * Math.max(fx, fy) / k));
    textSize = units * k;
    const f = textSize / r.size0;
    if (r.bw0) textBoxW = r.bw0 * f;          // a set box width scales with the text, so it wraps the same way
    syncSizeUI();
    const t = textBox();
    textCanvasPos[0] = m.includes('w') ? r.ax - t.w : r.ax;
    textCanvasPos[1] = m.includes('n') ? r.ay - t.h : r.ay;
  }
  redraw();
}

// ---- Pointer handling while text is open (called from the pointer input section below) ----
function textPointerDown(e) {
  const p = pos(e);
  const hh = textHandleHit(p);
  if (hh) {
    startTextResize(hh);
    cv.setPointerCapture(e.pointerId);
    cv.style.cursor = handleCursor(hh);
  } else if (hitTestText(p)) {
    textDrag = [p[0] - textCanvasPos[0], p[1] - textCanvasPos[1]];
    cv.setPointerCapture(e.pointerId);
    cv.style.cursor = 'grabbing';
  } else {
    placeText(); // click outside the text locks it in
  }
  e.preventDefault();
}

function textPointerMove(e) {
  const p = pos(e);
  if (textResize) { updateTextResize(p); return; }
  if (textDrag) {
    textCanvasPos[0] = clampTo(p[0] - textDrag[0], 0, baseCv.width - 10);
    textCanvasPos[1] = clampTo(p[1] - textDrag[1], 0, baseCv.height - 10);
    redraw();
    return;
  }
  const hh = textHandleHit(p);
  cv.style.cursor = hh ? handleCursor(hh) : hitTestText(p) ? 'grab' : 'crosshair';
}

// Ends a resize or move; false if neither was going on
function textPointerUp() {
  if (!textResize && !textDrag) return false;
  textResize = null; textDrag = null;
  cv.style.cursor = 'crosshair';
  refocusText();
  redraw();
  return true;
}

// ---- Keyboard ----
const syncCaret = () => { if (textActive()) { caretOn = true; redraw(); } };
textInput.addEventListener('input', syncCaret);
textInput.addEventListener('keyup', syncCaret);
document.addEventListener('selectionchange', () => { if (document.activeElement === textInput) syncCaret(); });
textInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); placeText(); } // plain Enter = new line
  else if (e.key === 'Escape') { e.preventDefault(); cancelTextEditor(); }
  else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    moveCaretVertically(e.key === 'ArrowUp' ? -1 : 1, e.shiftKey);
  }
});

// Up / Down move between the wrapped (visual) lines, not just the lines you typed
function moveCaretVertically(dir, extend) {
  const m = layoutText(textInput.value, textSize, curWrap());   // leaves the text font set on ctx
  const back = textInput.selectionDirection === 'backward';
  const st = textInput.selectionStart, en = textInput.selectionEnd, caret = back ? st : en, anchor = back ? en : st;
  let li = 0;
  m.lines.forEach((l, i) => { if (l.start <= caret) li = i; });
  const ti = li + dir;
  let idx;
  if (ti < 0) idx = 0;
  else if (ti >= m.lines.length) idx = textInput.value.length;
  else {
    const l = m.lines[li], tl = m.lines[ti], nx = m.lines[ti + 1];
    const x = ctx.measureText(l.t.slice(0, caret - l.start)).width;
    let col = 0;
    while (col < tl.t.length && ctx.measureText(tl.t.slice(0, col + 1)).width <= x) col++;
    if (nx && nx.start === tl.start + tl.t.length && col >= tl.t.length) col = Math.max(0, tl.t.length - 1); // stay on this line
    idx = tl.start + col;
  }
  if (extend) textInput.setSelectionRange(Math.min(anchor, idx), Math.max(anchor, idx), idx < anchor ? 'backward' : 'forward');
  else textInput.setSelectionRange(idx, idx);
  syncCaret();
}

/* ==========================================================================
   Inserted image: floats above the picture until it is placed.
   Drag to move, drag the handles to resize (Shift on a corner keeps the
   proportions), click outside it or press Enter to place it, Esc cancels.
   An image larger than the canvas first grows the canvas to fit it.
   ========================================================================== */

const OV_MIN = 24;   // smallest size, and how much of it must stay on the canvas while moving
let ov = null;       // { im, x, y, w, h, ar, growOp } while an image is floating
let ovDrag = null;   // current move / resize drag

const ovHit = p => nearestHandle(boxHandles(ov), p) || (inBox(p, ov) ? 'move' : null);

function drawOverlay(c, u) {
  c.save();
  c.imageSmoothingQuality = 'high';
  c.drawImage(ov.im, ov.x, ov.y, ov.w, ov.h);
  c.restore();
  const k = pxScale();
  u.save();
  drawFrame(u, ov.x, ov.y, ov.w, ov.h, 2 * k, 6 * k);
  drawHandles(u, boxHandles(ov), k);
  u.restore();
}

function startOverlay(blob) {
  if (crop) cancelCrop();
  if (!img || !blob || !blob.type.startsWith('image/')) return;
  const url = URL.createObjectURL(blob), im = new Image();
  im.onload = () => {
    placeText();                // lock in any pending text first
    if (ov) placeOverlay();     // lock in a previous insert first
    const nw = im.naturalWidth, nh = im.naturalHeight;
    const W = baseCv.width, H = baseCv.height;
    let cw = W, ch = H, growOp = null;
    // An image larger than the canvas makes the canvas grow to fit it (the existing picture is centred in the new size, the new area uses
    // the "New area" fill from Crop / Canvas size). Smaller images are not scaled up and start at up to 60% of the canvas.
    if (nw > W || nh > H) {
      const tw = Math.min(Math.max(W, nw), Math.max(CV_MAX_SIDE, W));
      const th = Math.min(Math.max(H, nh), Math.max(CV_MAX_SIDE, H));
      if (tw * th <= Math.max(CV_MAX_AREA, W * H)) {
        growOp = { tool: 'canvas', cw: tw, ch: th, ox: Math.round((tw - W) / 2), oy: Math.round((th - H) / 2), fill: cropFill() };
        pushOp(growOp); rebuildBase();
        cw = tw; ch = th;
        showMessage('Canvas enlarged to ' + cw + ' × ' + ch + ' px to fit the image.', 'info');
      } else showMessage('Too large to enlarge the canvas (max ' + CV_MAX_SIDE + ' px per side, about 50 megapixels). The image was scaled to fit.', 'warning');
    }
    const s = growOp ? Math.min(1, cw / nw, ch / nh) : Math.min(1, cw * 0.6 / nw, ch * 0.6 / nh);
    const w = nw * s, h = nh * s;
    ov = { im, x: (cw - w) / 2, y: (ch - h) / 2, w, h, ar: nw / nh, growOp };
    ovDrag = null;
    cv.style.cursor = 'move';
    redrawNow();
    URL.revokeObjectURL(url);
  };
  im.onerror = () => { URL.revokeObjectURL(url); showMessage('Could not read that image. It may be damaged or in an unsupported format.', 'error'); };
  im.src = url;
}

function placeOverlay() {
  if (!ov) return;
  pushOp({ tool: 'image', im: ov.im, x: ov.x, y: ov.y, w: ov.w, h: ov.h, growOp: ov.growOp });
  ov = null; ovDrag = null;
  cv.style.cursor = idleCursor();
  rebuildBase();
  redrawNow();
}

function cancelOverlay() {
  if (!ov) return;
  if (ov.growOp && ops[ops.length - 1] === ov.growOp) { ops.pop(); rebuildBase(); }   // take back the canvas growth that came with it
  ov = null; ovDrag = null;
  cv.style.cursor = idleCursor();
  redrawNow();
}

// ---- Dragging ----
function ovStartDrag(hit, p) {
  if (hit === 'move') { ovDrag = { mode: 'move', ox: p[0] - ov.x, oy: p[1] - ov.y }; return; }
  // Resize: the sides not being dragged stay fixed
  ovDrag = { mode: hit, L: ov.x, R: ov.x + ov.w, T: ov.y, B: ov.y + ov.h };
}

function ovUpdateDrag(p, keepRatio) {
  const m = ovDrag.mode;
  if (m === 'move') {
    ov.x = clampTo(p[0] - ovDrag.ox, OV_MIN - ov.w, cv.width - OV_MIN);
    ov.y = clampTo(p[1] - ovDrag.oy, OV_MIN - ov.h, cv.height - OV_MIN);
  } else {
    let { L, R, T, B } = ovDrag;
    if (m.includes('w')) L = Math.min(p[0], R - OV_MIN);
    if (m.includes('e')) R = Math.max(p[0], L + OV_MIN);
    if (m.includes('n')) T = Math.min(p[1], B - OV_MIN);
    if (m.includes('s')) B = Math.max(p[1], T + OV_MIN);
    if (keepRatio && m.length === 2) { // Shift on a corner: keep the original proportions
      const w = Math.max(R - L, (B - T) * ov.ar), h = w / ov.ar;
      if (m.includes('w')) L = R - w; else R = L + w;
      if (m.includes('n')) T = B - h; else B = T + h;
    }
    ov.x = L; ov.y = T; ov.w = R - L; ov.h = B - T;
  }
  redraw();
}

// ---- Pointer handling while an image floats (called from the pointer input section below) ----
function overlayPointerDown(e) {
  const p = pos(e), hit = ovHit(p);
  if (hit) {
    ovStartDrag(hit, p);
    cv.setPointerCapture(e.pointerId);
    cv.style.cursor = hit === 'move' ? 'grabbing' : handleCursor(hit);
  } else {
    placeOverlay(); // click outside the image locks it in
  }
  e.preventDefault();
}

function overlayPointerMove(e) {
  const p = pos(e);
  if (ovDrag) ovUpdateDrag(p, e.shiftKey);
  else { const h = ovHit(p); cv.style.cursor = h ? handleCursor(h) : 'crosshair'; }
}

function overlayPointerUp() {
  if (ovDrag) { ovDrag = null; cv.style.cursor = 'move'; redrawNow(); }
}

addEventListener('keydown', e => {
  if (!ov || dialogOpen()) return;
  if (e.key === 'Enter') { e.preventDefault(); placeOverlay(); }
  else if (e.key === 'Escape') { e.preventDefault(); cancelOverlay(); }
});
addEventListener('resize', () => { if (ov) redraw(); });

/* ==========================================================================
   Crop / Canvas size: choose the part to keep, and drag the box past the
   picture's edges to ADD canvas there.

   Applying adds one 'canvas' step (new size, where the picture sits, fill for
   the new area), so Undo, Clear and rebuildBase() already handle it.
   The box is kept in picture pixels and may reach outside the picture
   (negative x / y, or beyond the width / height). While it is open the
   visible canvas has a margin of cropM px around the picture so that area
   can be seen and reached.
   ========================================================================== */

const CROP_MIN = 16;
let crop = null;               // the box {x, y, w, h} in picture px, null when closed
let cropDrag = null;           // current move / resize / draw drag
let cropM = 0;                 // margin (canvas px) shown around the picture while the box is open
let toolBeforeCrop = 'pen';    // tool to go back to when the box closes

const cropMin = () => Math.min(CROP_MIN, baseCv.width, baseCv.height);
const cropBaseMargin = () => Math.max(24, Math.round(0.1 * Math.max(baseCv.width, baseCv.height)));
const toCrop = p => [p[0] - cropM, p[1] - cropM];            // canvas px -> picture px
const cropFill = () => $('cropFillMode').value === 'color' ? $('cropFillColor').value : null;   // fill for new area (null = transparent)

function fitCropMargin() {                                    // room for the current box, plus some to keep dragging outward
  const W = baseCv.width, H = baseCv.height;
  const over = Math.max(0, -crop.x, -crop.y, crop.x + crop.w - W, crop.y + crop.h - H);
  cropM = Math.ceil(over) + cropBaseMargin();
}
const defaultCrop = () => {
  const W = baseCv.width, H = baseCv.height;
  return { x: W * 0.1, y: H * 0.1, w: W * 0.8, h: H * 0.8 };   // inset a little so every handle is easy to grab
};
const cropHit = p => nearestHandle(boxHandles(crop), p) || (inBox(p, crop) ? 'move' : null);

// The box in whole pixels (may reach outside the picture)
function cropRect() {
  const x0 = Math.round(crop.x), y0 = Math.round(crop.y);
  const x1 = Math.round(crop.x + crop.w), y1 = Math.round(crop.y + crop.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
const cropOutside = r => r.x < 0 || r.y < 0 || r.x + r.w > baseCv.width || r.y + r.h > baseCv.height;

function drawCrop(u) {
  const W = baseCv.width, H = baseCv.height, m = cropM, k = pxScale();
  const { x, y, w, h } = crop;
  const r = cropRect(), outside = cropOutside(r);
  u.save();
  u.translate(m, m);                                   // from here on: picture pixels
  const fill = cropFill();
  if (outside && fill) {                               // preview the new area: fill colour inside the box, outside the picture
    u.save();
    u.beginPath(); u.rect(x, y, w, h); u.clip();
    u.fillStyle = fill;
    u.beginPath(); u.rect(x - 1, y - 1, w + 2, h + 2); u.rect(0, 0, W, H); u.fill('evenodd');
    u.restore();
  }
  u.fillStyle = 'rgba(0, 0, 0, 0.55)';                 // dim everything outside the box
  u.beginPath(); u.rect(-m, -m, W + 2 * m, H + 2 * m); u.rect(x, y, w, h); u.fill('evenodd');
  u.lineWidth = k; u.strokeStyle = 'rgba(255, 255, 255, 0.45)';   // rule-of-thirds guides
  u.beginPath();
  for (let i = 1; i < 3; i++) {
    u.moveTo(x + w * i / 3, y); u.lineTo(x + w * i / 3, y + h);
    u.moveTo(x, y + h * i / 3); u.lineTo(x + w, y + h * i / 3);
  }
  u.stroke();
  drawFrame(u, x, y, w, h, 2 * k, 6 * k);
  drawHandles(u, boxHandles(crop), k);
  u.restore();
  if (document.activeElement !== $('cropW')) $('cropW').value = r.w;
  if (document.activeElement !== $('cropH')) $('cropH').value = r.h;
  $('cropFill').classList.toggle('hide', !outside);    // the fill choice only matters when canvas is added
  $('cropMsg').textContent = '';
}

// ---- Open / close / apply ----
function startCrop() {
  if (!img) return;
  placeText(); placeOverlay();          // lock in anything still floating first
  crop = defaultCrop(); cropDrag = null; fitCropMargin();
  $('cropBar').classList.remove('hide');
  cv.style.cursor = 'crosshair';
  redrawNow();
}
function closeCrop() {                  // drop the box (does not change the selected tool)
  crop = null; cropDrag = null;
  $('cropBar').classList.add('hide');
  $('cropMsg').textContent = '';
  if (img) redrawNow();                 // gives the canvas back its normal size (no margin)
}
function cancelCrop() {                 // drop the box and go back to the tool that was active before
  if (!crop && tool !== 'crop') return;
  closeCrop();
  if (tool === 'crop') selectTool(toolBeforeCrop);
  redrawNow();
}
function applyCrop() {
  if (!crop) return;
  const r = cropRect(), W = baseCv.width, H = baseCv.height;
  if (r.w < 1 || r.h < 1) return;
  if (r.w > Math.max(CV_MAX_SIDE, W) || r.h > Math.max(CV_MAX_SIDE, H)) { $('cropMsg').textContent = 'Max ' + CV_MAX_SIDE + ' px per side.'; return; }
  if (r.w * r.h > Math.max(CV_MAX_AREA, W * H)) { $('cropMsg').textContent = 'Too large (max about 50 megapixels).'; return; }
  const whole = r.x === 0 && r.y === 0 && r.w === W && r.h === H;
  const fill = cropOutside(r) ? cropFill() : null;
  closeCrop();
  selectTool(toolBeforeCrop);
  if (!whole) {
    pushOp({ tool: 'canvas', cw: r.w, ch: r.h, ox: -r.x, oy: -r.y, fill });
    rebuildBase();
  }
  redrawNow();
}

// ---- Dragging ----
function cropStartDrag(hit, p) {
  if (hit === 'move') cropDrag = { mode: 'move', ox: p[0] - crop.x, oy: p[1] - crop.y };
  else cropDrag = { mode: hit, L: crop.x, R: crop.x + crop.w, T: crop.y, B: crop.y + crop.h };  // the opposite sides stay put
}
function cropStartDraw(p) {             // drag outside the box: draw a new one from this corner
  const x = clampTo(p[0], -cropM, baseCv.width + cropM), y = clampTo(p[1], -cropM, baseCv.height + cropM);
  cropDrag = { mode: 'draw', ax: x, ay: y, prev: crop };
  crop = { x, y, w: 0, h: 0 };
}
function cropUpdateDrag(p) {            // p in picture pixels; the box may go as far as the visible margin
  const m = cropM, W = baseCv.width, H = baseCv.height, mode = cropDrag.mode, min = cropMin();
  if (mode === 'move') {
    crop.x = clampTo(p[0] - cropDrag.ox, -m, W + m - crop.w);
    crop.y = clampTo(p[1] - cropDrag.oy, -m, H + m - crop.h);
  } else if (mode === 'draw') {
    const x = clampTo(p[0], -m, W + m), y = clampTo(p[1], -m, H + m);
    crop = { x: Math.min(x, cropDrag.ax), y: Math.min(y, cropDrag.ay), w: Math.abs(x - cropDrag.ax), h: Math.abs(y - cropDrag.ay) };
  } else {
    let { L, R, T, B } = cropDrag;
    if (mode.includes('w')) L = clampTo(p[0], -m, R - min);
    if (mode.includes('e')) R = clampTo(p[0], L + min, W + m);
    if (mode.includes('n')) T = clampTo(p[1], -m, B - min);
    if (mode.includes('s')) B = clampTo(p[1], T + min, H + m);
    crop = { x: L, y: T, w: R - L, h: B - T };
  }
  redraw();
}
function cropEndDrag() {
  const d = cropDrag; cropDrag = null;
  if (d.mode === 'draw' && (crop.w < cropMin() || crop.h < cropMin())) crop = d.prev || defaultCrop();  // a click or tiny drag keeps the old box
  fitCropMargin();                      // grow (or shrink) the margin so the box can keep being dragged outward
  cv.style.cursor = 'crosshair';
  redrawNow();
}
// A second finger cancels the drag (pinch-zoom takes over)
function cropAbortDrag() {
  if (!cropDrag) return;
  if (cropDrag.mode === 'draw') crop = cropDrag.prev || defaultCrop();
  cropDrag = null;
}

// ---- Pointer handling with the Crop tool (called from the pointer input section below) ----
function cropPointerDown(e) {
  if (!crop) startCrop();
  const cp = toCrop(pos(e));          // read after startCrop(): the canvas just got its margin
  const hit = crop && cropHit(cp);
  if (hit) { cropStartDrag(hit, cp); cv.style.cursor = hit === 'move' ? 'grabbing' : handleCursor(hit); }
  else cropStartDraw(cp);
  cv.setPointerCapture(e.pointerId);
  e.preventDefault();
}
function cropHover(e) {
  if (spaceDown) return;
  const h = cropHit(toCrop(pos(e)));
  cv.style.cursor = !h ? 'crosshair' : handleCursor(h);
}

// ---- Crop bar: typed width / height resize the box around its centre ----
function cropSetSize() {
  if (!crop) return;
  const W = baseCv.width, H = baseCv.height;
  const w = Math.round(+$('cropW').value), h = Math.round(+$('cropH').value);
  if (w >= 1 && h >= 1) {
    const nw = clampTo(w, cropMin(), Math.max(CV_MAX_SIDE, W)), nh = clampTo(h, cropMin(), Math.max(CV_MAX_SIDE, H));
    const cx = crop.x + crop.w / 2, cy = crop.y + crop.h / 2;
    crop = { x: Math.round(cx - nw / 2), y: Math.round(cy - nh / 2), w: nw, h: nh };
    fitCropMargin();
    redrawNow();
  }
  const r = cropRect();                 // show what was actually used (also puts back the old value after bad input)
  $('cropW').value = r.w; $('cropH').value = r.h;
}
for (const id of ['cropW', 'cropH']) {
  $(id).onchange = cropSetSize;
  $(id).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } });  // Enter commits the number
}
$('cropFillMode').onchange = () => { $('cropFillColor').disabled = $('cropFillMode').value !== 'color'; if (crop) redrawNow(); };
$('cropFillColor').oninput = () => { if (crop) redraw(); };

$('cropbtn').onclick = () => {          // Image menu > Crop / Canvas size: open the box
  if (!img) return;
  if (textActive()) placeText();
  if (tool !== 'crop') toolBeforeCrop = tool;
  selectTool('crop');
  if (eyedropActive) setEyedrop(false);
  $('cropbtn').blur();                  // so Enter applies instead of re-clicking the menu item
  if (!crop) startCrop();
};
$('cropApply').onclick = applyCrop;
$('cropCancel').onclick = cancelCrop;
addEventListener('keydown', e => {
  if (!crop || cropDrag || dialogOpen()) return;
  const t = e.target.tagName;
  if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') return;
  if (e.key === 'Enter' && t !== 'BUTTON') { e.preventDefault(); applyCrop(); }
  else if (e.key === 'Escape') { e.preventDefault(); cancelCrop(); }
});

/* ==========================================================================
   Edge handles: drag a side or corner of the picture to resize the canvas
   without opening Crop. Dragging outward adds canvas (filled with the
   "New area" choice from Crop / Canvas size), dragging inward crops.
   Shift on a corner keeps the proportions, Esc while dragging cancels.
   Applies as one 'canvas' step, like Crop.
   ========================================================================== */

const edgePreview = $('edgePreview'), edgeLabel = $('edgeLabel');
let edgeDrag = null;

for (const h of ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']) {
  const d = document.createElement('div');
  d.className = 'edge-h'; d.dataset.h = h;
  d.title = 'Drag to change the canvas size (Shift on a corner keeps proportions)';
  cvWrap.appendChild(d);
}

function edgeRect(e) {                  // new canvas edges in picture pixels, relative to the current picture
  const g = edgeDrag, h = g.h, W = g.W, H = g.H, min = cropMin();
  const dx = (e.clientX - g.x0) / g.s, dy = (e.clientY - g.y0) / g.s;
  let L = 0, T = 0, R = W, B = H;
  if (h.includes('w')) L = clampTo(Math.round(dx), W - CV_MAX_SIDE, W - min);
  if (h.includes('e')) R = clampTo(Math.round(W + dx), min, CV_MAX_SIDE);
  if (h.includes('n')) T = clampTo(Math.round(dy), H - CV_MAX_SIDE, H - min);
  if (h.includes('s')) B = clampTo(Math.round(H + dy), min, CV_MAX_SIDE);
  if (e.shiftKey && h.length === 2) {   // keep the picture's proportions
    const f = Math.max((R - L) / W, (B - T) / H), nw = Math.round(W * f), nh = Math.round(H * f);
    if (h.includes('w')) L = R - nw; else R = L + nw;
    if (h.includes('n')) T = B - nh; else B = T + nh;
  }
  return { L, T, R, B };
}

function edgeShow(r) {
  const g = edgeDrag, c = cv.getBoundingClientRect(), s = c.width / cv.width;
  Object.assign(edgePreview.style, {
    left: c.left + r.L * s + 'px', top: c.top + r.T * s + 'px',
    width: (r.R - r.L) * s + 'px', height: (r.B - r.T) * s + 'px'
  });
  edgeLabel.textContent = (r.R - r.L) + ' × ' + (r.B - r.T) + ' px';
  edgeLabel.style.left = Math.min(innerWidth - 120, g.cx + 14) + 'px';
  edgeLabel.style.top = Math.max(4, g.cy - 30) + 'px';
}

function edgeStop() {
  if (!edgeDrag) return;
  edgeDrag.el.classList.remove('active');
  edgeDrag = null;
  edgePreview.classList.add('hide'); edgeLabel.classList.add('hide');
}

cvWrap.addEventListener('pointerdown', e => {
  const el = e.target.closest('.edge-h');
  if (!el || !img || crop || e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  placeText(); placeOverlay();          // lock in anything still floating first
  if (eyedropActive) setEyedrop(false);
  const c = cv.getBoundingClientRect();
  edgeDrag = { el, h: el.dataset.h, x0: e.clientX, y0: e.clientY, cx: e.clientX, cy: e.clientY,
               s: c.width / cv.width, W: baseCv.width, H: baseCv.height, r: null };
  el.classList.add('active');
  el.setPointerCapture(e.pointerId);
  edgeDrag.r = { L: 0, T: 0, R: edgeDrag.W, B: edgeDrag.H };
  edgeShow(edgeDrag.r);
  edgePreview.classList.remove('hide'); edgeLabel.classList.remove('hide');
});
cvWrap.addEventListener('pointermove', e => {
  if (!edgeDrag) return;
  edgeDrag.cx = e.clientX; edgeDrag.cy = e.clientY;
  edgeDrag.r = edgeRect(e);
  edgeShow(edgeDrag.r);
});
cvWrap.addEventListener('pointerup', () => {
  if (!edgeDrag) return;
  const { L, T, R, B } = edgeDrag.r, W = edgeDrag.W, H = edgeDrag.H, w = R - L, h = B - T;
  edgeStop();
  if (L === 0 && T === 0 && w === W && h === H) return;
  if (w > Math.max(CV_MAX_SIDE, W) || h > Math.max(CV_MAX_SIDE, H)) { showMessage('Max ' + CV_MAX_SIDE + ' px per side.'); return; }
  if (w * h > Math.max(CV_MAX_AREA, W * H)) { showMessage('That canvas is too large (max about 50 megapixels).'); return; }
  const added = L < 0 || T < 0 || R > W || B > H;
  pushOp({ tool: 'canvas', cw: w, ch: h, ox: -L, oy: -T, fill: added ? cropFill() : null });
  rebuildBase(); redrawNow();
});
cvWrap.addEventListener('pointercancel', edgeStop);
addEventListener('keydown', e => { if (edgeDrag && e.key === 'Escape') { e.preventDefault(); edgeStop(); } });

/* ==========================================================================
   Pointer input on the canvas. Panning gets the first say, then whatever is
   being edited (inserted image, text, crop box), then the selected tool.
   ========================================================================== */

cv.addEventListener('pointerdown', e => {
  if (!img || panBegin(e)) return;
  if (ov) { overlayPointerDown(e); return; }
  if (textActive()) { textPointerDown(e); return; }

  const p = pos(e);
  if (tool === 'text') { openTextEditor(p[0], p[1]); return; }
  if (eyedropActive) { sampleColor(p); return; }
  if (tool === 'crop') { cropPointerDown(e); return; }

  // Start a new annotation
  cv.setPointerCapture(e.pointerId);
  cur = { tool, color: curColor(), size: scaled(), fill: fillShapes, a: p, b: p, pts: [p] };
  redraw();
});

cv.addEventListener('pointermove', e => {
  if (panMove(e)) return;
  if (ov) { overlayPointerMove(e); return; }
  if (cropDrag) { cropUpdateDrag(toCrop(pos(e))); return; }
  if (tool === 'crop' && crop) { cropHover(e); return; }
  if (textActive()) { textPointerMove(e); return; }
  if (!cur) { if (img) cv.style.cursor = idleCursor(); return; }
  extendStroke(pos(e), e.shiftKey);
});

// Move the end point of the annotation being drawn to p
function extendStroke(p, shift) {
  if (shift) {
    const dx = p[0] - cur.a[0], dy = p[1] - cur.a[1];
    if (cur.tool === 'line' || cur.tool === 'arrow') {   // Shift: snap the direction to steps of 45 degrees
      const step = Math.PI / 4, ang = Math.round(Math.atan2(dy, dx) / step) * step, len = Math.hypot(dx, dy);
      p[0] = cur.a[0] + Math.cos(ang) * len; p[1] = cur.a[1] + Math.sin(ang) * len;
    } else if (cur.tool === 'rect' || cur.tool === 'circle') {   // Shift: perfect square / circle
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      p[0] = cur.a[0] + (dx < 0 ? -d : d); p[1] = cur.a[1] + (dy < 0 ? -d : d);
    }
  }
  if (cur.tool === 'arrow') { // keep the whole arrow inside the image so the head is never cut off at the edge
    p[0] = clampTo(p[0], 0, baseCv.width);
    p[1] = clampTo(p[1], 0, baseCv.height);
  }
  cur.b = p;
  if (cur.tool === 'pen') {   // skip points closer than 1.5 px to the previous one
    const last = cur.pts[cur.pts.length - 1];
    if (!last || (p[0] - last[0]) ** 2 + (p[1] - last[1]) ** 2 > 2.25) cur.pts.push(p);
  }
  redraw();
}

function pointerEnd(e) {
  if (panEnd(e)) return;
  if (cropDrag) { cropEndDrag(); return; }
  if (ov) { overlayPointerUp(); return; }
  if (textPointerUp()) return;
  if (!cur) return;
  // Commit the annotation (a click without a drag only counts for Paint, as a dot)
  const moved = Math.hypot(cur.b[0] - cur.a[0], cur.b[1] - cur.a[1]) > 3;
  if (moved || cur.tool === 'pen') {
    pushOp(cur);
    rebuildBase();
  }
  cur = null;
  redrawNow();
}
cv.addEventListener('pointerup', pointerEnd);
cv.addEventListener('pointercancel', pointerEnd);
