'use strict';
// Editor core: shared state, rendering and undo / redo.
// Loaded in order editor.js -> tools.js -> app.js (they share one scope; see README).
//
// The scripts are plain (non-module) scripts, so their top-level names are shared. That keeps the editor
// working when index.html is opened straight from disk (file://). A file only runs setup code that needs
// earlier files; everything that needs the whole app runs from the start-up section at the end of app.js.

/* ==========================================================================
   Core: DOM helper, canvases, shared editor state and small geometry helpers.
   ========================================================================== */

const $ = id => document.getElementById(id);

// ---- Canvases ----
const cv = $('cv'), ctx = cv.getContext('2d', { willReadFrequently: true });   // what is shown, copied and downloaded
const uiCv = $('uiCv'), uiCtx = uiCv.getContext('2d');                          // UI-only layer (never exported or copied)
// Offscreen canvas holding the committed image + finished annotations, so the whole history is not
// re-drawn on every pointermove (the main source of sluggishness).
const baseCv = document.createElement('canvas');
const baseCtx = baseCv.getContext('2d', { willReadFrequently: true });
const cvWrap = $('cvWrap');
const textInput = $('textInput');

// ---- Limits ----
const CV_MAX_SIDE = 8000, CV_MAX_AREA = 50e6;   // largest canvas Crop / Canvas size / auto-grow may produce
const HANDLE_HIT = 16;                          // grab radius of a handle, in screen px
const HANDLE_SIZE = 10;                         // drawn handle size, in screen px

// ---- Document state ----
let img = null;            // the opened picture (HTMLImageElement)
let ops = [];              // committed steps: annotations, inserted images and 'canvas' (size) steps
let redoStack = [];        // groups of ops taken back by Undo, newest last (cleared by any new edit)
let cur = null;            // the annotation being drawn right now
let tool = 'pen';          // selected tool
let fillShapes = false;    // Box / Circle: filled instead of outline
let transparentSel = false;   // true when the transparent (erase) swatch is the active colour
let eyedropActive = false;

// Unsaved-work tracking: what ops looked like at the last Download / Copy (or image load)
let savedLen = 0, savedLast;
const markSaved = () => { savedLen = ops.length; savedLast = ops[ops.length - 1]; };

function pushOp(o) { ops.push(o); redoStack = []; }
function curColor() { return transparentSel ? 'transparent' : $('color').value; }

// ---- Coordinates ----
const clampTo = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const pxScale = () => cv.width / Math.max(1, cv.getBoundingClientRect().width);   // canvas px per screen px
// Pointer position in canvas pixels
const pos = e => {
  const r = cv.getBoundingClientRect();
  return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height];
};
// Image-size dependent scale for everything driven by the Size control (pen width, font size, censor blocks)
function imgScale() { return img ? Math.max(1, img.naturalWidth / 1000) : 1; }

// ---- Handles and frames (inserted image, crop box, text box) ----
// Eight handles around a box: [name, x, y]
const boxHandles = ({ x, y, w, h }) => {
  const mx = x + w / 2, my = y + h / 2;
  return [['nw', x, y], ['ne', x + w, y], ['sw', x, y + h], ['se', x + w, y + h],
          ['n', mx, y], ['s', mx, y + h], ['w', x, my], ['e', x + w, my]];
};
const inBox = (p, b) => p[0] >= b.x && p[0] <= b.x + b.w && p[1] >= b.y && p[1] <= b.y + b.h;

// Name of the handle closest to p (within the grab radius), or null
function nearestHandle(handles, p) {
  let best = null, bd = HANDLE_HIT * pxScale();
  for (const [n, cx, cy] of handles) {
    const d = Math.hypot(p[0] - cx, p[1] - cy);
    if (d <= bd) { bd = d; best = n; }
  }
  return best;
}

const handleCursor = h => h === 'move' ? 'move'
  : (h === 'n' || h === 's') ? 'ns-resize'
  : (h === 'e' || h === 'w') ? 'ew-resize'
  : (h === 'nw' || h === 'se') ? 'nwse-resize' : 'nesw-resize';

// Cursor over the canvas when nothing is being dragged
const idleCursor = () => eyedropActive ? 'copy' : 'crosshair';

// White line under a black dashed line: visible on any background
function drawFrame(c, x, y, w, h, lineWidth, dash) {
  c.lineWidth = lineWidth;
  c.strokeStyle = '#ffffff'; c.setLineDash([]);
  c.strokeRect(x, y, w, h);
  c.strokeStyle = '#000000'; c.setLineDash([dash, dash]);
  c.strokeRect(x, y, w, h);
  c.setLineDash([]);
}

// Small white squares with a black border; k = canvas px per screen px
function drawHandles(c, handles, k) {
  const hs = HANDLE_SIZE * k;
  c.lineWidth = 1.5 * k; c.fillStyle = '#ffffff'; c.strokeStyle = '#000000';
  for (const [, cx, cy] of handles) {
    c.fillRect(cx - hs / 2, cy - hs / 2, hs, hs);
    c.strokeRect(cx - hs / 2, cy - hs / 2, hs, hs);
  }
}

// ---- Focus / dialogs ----
const dialogOpen = () => [...document.querySelectorAll('dialog')].some(d => d.open);
const typingIn = t => !!(t && t.closest && t.closest('input, textarea, select, [contenteditable]'));

/* ==========================================================================
   Rendering: drawing annotations, rebuilding the committed layer and
   painting the visible canvas (coalesced to one paint per frame).
   ========================================================================== */

// ---- Censor: average-colour blocks, so the original under them cannot be recovered ----
function censor(targetCtx, rx, ry, rw, rh, size) {
  const x = Math.max(0, Math.floor(rx)), y = Math.max(0, Math.floor(ry));
  // Clip the far edge too, so cutting off the part outside the image doesn't shift the box over
  const w = Math.min(targetCtx.canvas.width, Math.ceil(rx + rw)) - x, h = Math.min(targetCtx.canvas.height, Math.ceil(ry + rh)) - y;
  if (w < 2 || h < 2) return;
  const blk = Math.max(6 * imgScale(), size * 2);
  const d = targetCtx.getImageData(x, y, w, h).data;
  for (let by = 0; by < h; by += blk) {
    for (let bx = 0; bx < w; bx += blk) {
      const bw = Math.min(blk, w - bx), bh = Math.min(blk, h - by);
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = Math.floor(by); yy < Math.floor(by + bh); yy++) {
        for (let xx = Math.floor(bx); xx < Math.floor(bx + bw); xx++) {
          const i = (yy * w + xx) * 4;
          r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
        }
      }
      if (!n) continue;
      targetCtx.fillStyle = `rgb(${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)})`;
      targetCtx.fillRect(x + bx, y + by, Math.ceil(bw) + 1, Math.ceil(bh) + 1);
    }
  }
}

// ---- Text: font px per Size unit, line height factor, multi-line layout ----
const TEXT_UNIT = 6, TEXT_LINE = 1.25;
const textPx = size => Math.max(6, size * TEXT_UNIT);
const textFont = fs => `bold ${fs}px Arial, Helvetica, sans-serif`;

// Lay text out for a wrap width bw (null = no wrapping). Every visual line remembers where it starts in the
// text, so the caret and the selection can be mapped onto wrapped lines. Leaves the text font set on ctx.
function layoutText(text, size, bw) {
  const fs = textPx(size);
  ctx.font = textFont(fs);
  const mw = str => ctx.measureText(str).width;
  const lines = [];
  let base = 0;
  for (const ln of (text || '').split('\n')) {
    if (!bw) lines.push({ t: ln, start: base });
    else {
      let cur = '', curStart = base;
      const flush = () => { lines.push({ t: cur, start: curStart }); curStart += cur.length; cur = ''; };
      for (const tok of ln.match(/\S+\s*|\s+/g) || ['']) {
        if (cur && mw((cur + tok).trimEnd()) > bw) flush();
        if (!cur && mw(tok.trimEnd()) > bw) {   // a single word wider than the box is broken up
          for (const ch of tok) { if (cur && mw(cur + ch) > bw) flush(); cur += ch; }
        } else cur += tok;
      }
      flush();
    }
    base += ln.length + 1;
  }
  let w = 0;
  for (const l of lines) w = Math.max(w, mw(l.t.trimEnd()));
  return { fs, lines, w, h: (lines.length - 1) * fs * TEXT_LINE + fs * 1.3 };
}

function drawTextOn(c, o) {
  const m = layoutText(o.text, o.size, o.bw);
  c.save();
  if (o.color === 'transparent') { c.globalCompositeOperation = 'destination-out'; c.fillStyle = '#000000'; }
  else c.fillStyle = o.color;
  c.textBaseline = 'top';
  c.font = textFont(m.fs);
  c.translate(o.a[0], o.a[1]);
  c.scale(1, o.sy || 1);
  m.lines.forEach((l, i) => c.fillText(l.t, 0, i * m.fs * TEXT_LINE));
  c.restore();
}

// ---- Arrow: open V head with a sharp, mitered tip ----
// Everything stays inside the segment start -> tip: the round start cap is pulled in by half the line width, and
// the V's vertex is pulled back by the miter length, so the sharp point ends exactly at the end point and nothing
// sticks out past either end and gets clipped.
function drawArrow(c, x1, y1, x2, y2, s) {
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
  if (len < 0.01) return;
  const ux = dx / len, uy = dy / len;
  const ang = Math.atan2(dy, dx), spread = Math.PI / 8;       // half the head angle (22.5 deg): narrow = pointy
  const miter = (s / 2) / Math.sin(spread);                   // how far a mitered tip reaches beyond the vertex
  const tx = x2 - ux * miter, ty = y2 - uy * miter;           // V vertex
  const sx = x1 + ux * s / 2, sy = y1 + uy * s / 2;           // shaft start
  const room = Math.max(len - miter - s / 2, 0);              // space left behind the vertex
  if (room <= 0) { // too short for a shaft plus a mitered head: draw a small solid point so it never vanishes
    const L = Math.min(len, s * 2 + 4), hw = L * 0.4;
    c.beginPath();
    c.moveTo(x2, y2);
    c.lineTo(x2 - ux * L - uy * hw, y2 - uy * L + ux * hw);
    c.lineTo(x2 - ux * L + uy * hw, y2 - uy * L - ux * hw);
    c.closePath();
    c.fill();
    return;
  }
  // Barb length grows with the line width, but is capped at a share of the arrow's length (and by what fits at
  // all), so short arrows keep a proportionate head and a visible shaft instead of turning into a lone head.
  const head = Math.min(s * 4 + 6, len * 0.55, room / 0.95);
  c.beginPath();
  c.moveTo(sx, sy);
  c.lineTo(tx, ty);
  c.stroke();
  c.lineJoin = 'miter'; c.miterLimit = 10; c.lineCap = 'butt'; // flat barb ends: no scalloped back on thick arrows
  c.beginPath();
  c.moveTo(tx - head * Math.cos(ang - spread), ty - head * Math.sin(ang - spread));
  c.lineTo(tx, ty);
  c.lineTo(tx - head * Math.cos(ang + spread), ty - head * Math.sin(ang + spread));
  c.stroke();
}

// ---- One annotation step ----
function drawOpOn(c, o) {
  if (o.tool === 'image') {
    c.save();
    c.imageSmoothingQuality = 'high';
    c.drawImage(o.im, o.x, o.y, o.w, o.h);
    c.restore();
    return;
  }
  c.save();
  if (o.color === 'transparent' && o.tool !== 'censor') { c.globalCompositeOperation = 'destination-out'; c.strokeStyle = c.fillStyle = '#000000'; }
  else c.strokeStyle = c.fillStyle = o.color;
  c.lineWidth = o.size; c.lineCap = 'round'; c.lineJoin = 'round';
  const [x1, y1] = o.a, [x2, y2] = o.b || o.a;
  const rx = Math.min(x1, x2), ry = Math.min(y1, y2), rw = Math.abs(x2 - x1), rh = Math.abs(y2 - y1);
  switch (o.tool) {
    case 'arrow':
      drawArrow(c, x1, y1, x2, y2, o.size);
      break;
    case 'line':
      c.beginPath();
      c.moveTo(x1, y1);
      c.lineTo(x2, y2);
      c.stroke();
      break;
    case 'rect':
      if (o.fill) c.fillRect(rx, ry, rw, rh); else c.strokeRect(rx, ry, rw, rh);
      break;
    case 'circle':
      c.beginPath();
      c.ellipse(rx + rw / 2, ry + rh / 2, rw / 2, rh / 2, 0, 0, Math.PI * 2);
      if (o.fill) c.fill(); else c.stroke();
      break;
    case 'pen': {
      const pts = o.pts;
      c.beginPath();
      c.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
      if (pts.length === 1) c.lineTo(pts[0][0] + 0.01, pts[0][1]);
      c.stroke();
      break;
    }
    case 'censor':
      censor(c, rx, ry, rw, rh, o.size);
      break;
    case 'text':
      drawTextOn(c, o);
      break;
  }
  c.restore();
}

// ---- Committed layer: image + finished ops, including canvas-size steps. Call only when ops change. ----
const stepCv = document.createElement('canvas'); // scratch for canvas-size steps
function rebuildBase() {
  if (!img) return;
  baseCv.width = img.naturalWidth; baseCv.height = img.naturalHeight; // resizing also clears
  baseCtx.drawImage(img, 0, 0);
  for (const o of ops) {
    if (o.tool === 'canvas') {
      // New canvas size: the current picture is placed at (ox, oy), new area gets the fill (null = transparent), overflow is cropped
      stepCv.width = o.cw; stepCv.height = o.ch;
      const g = stepCv.getContext('2d');
      if (o.fill) { g.fillStyle = o.fill; g.fillRect(0, 0, o.cw, o.ch); }
      g.drawImage(baseCv, o.ox, o.oy);
      baseCv.width = o.cw; baseCv.height = o.ch;
      baseCtx.drawImage(stepCv, 0, 0);
    } else drawOpOn(baseCtx, o);
  }
}

// ---- Visible canvas: committed layer + whatever is in progress, and the UI layer on top ----
function redrawImmediate() {
  if (!img) return;
  const cm = crop ? cropM : 0, ew = baseCv.width + 2 * cm, eh = baseCv.height + 2 * cm;
  if (cv.width !== ew || cv.height !== eh) {   // follows the committed canvas size (after Crop / Canvas size / Undo), plus the crop margin while the box is open
    cv.width = ew; cv.height = eh;
    if (zoom != null) applyZoom();
  }
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.drawImage(baseCv, cm, cm);
  if (uiCv.width !== cv.width || uiCv.height !== cv.height) { uiCv.width = cv.width; uiCv.height = cv.height; }
  uiCtx.clearRect(0, 0, uiCv.width, uiCv.height);

  if (cur) {
    drawOpOn(ctx, cur);
    if (cur.tool === 'censor') {   // dashed outline of the area being censored
      const x = Math.min(cur.a[0], cur.b[0]), y = Math.min(cur.a[1], cur.b[1]);
      const w = Math.abs(cur.b[0] - cur.a[0]), h = Math.abs(cur.b[1] - cur.a[1]);
      const lw = Math.max(2, cv.width / 500);
      uiCtx.save();
      drawFrame(uiCtx, x, y, w, h, lw, lw * 4);
      uiCtx.restore();
    }
  }

  if (ov) drawOverlay(ctx, uiCtx);
  if (crop) drawCrop(uiCtx);

  if (textActive()) {
    drawTextOn(ctx, {
      tool: 'text',
      color: curColor(),
      size: textSize,
      a: textCanvasPos,
      text: textInput.value || '',
      bw: curWrap(),
      sy: textSY
    });
    drawTextBox(uiCtx);
  }

  cvWrap.classList.toggle('edges-off', !!crop || !!ov);   // the crop box / inserted image have their own handles

  const has = ops.length > 0 || !!ov || textActive() || !!crop;
  $('undo').disabled = !has;
  $('clear').disabled = !has;
  for (const id of ['save', 'saveJpg', 'downloadBtn']) $(id).disabled = false;
}

// Coalesce multiple pointer events into one paint per frame
let rafId = 0;
function redraw() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    redrawImmediate();
  });
}

function redrawNow() {
  if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  redrawImmediate();
}

/* ==========================================================================
   History: Undo, Redo, Clear and the leave-page warning.
   ========================================================================== */

// Undo first cancels whatever is still being edited; otherwise it removes the last step
function undo() {
  if (ov) { cancelOverlay(); return; }
  if (textActive()) { cancelTextEditor(); return; }
  if (crop) { cancelCrop(); return; }
  const last = ops.pop();
  if (!last) return;
  const group = [last];
  if (last.growOp && ops[ops.length - 1] === last.growOp) group.unshift(ops.pop());   // an image that enlarged the canvas undoes in one step
  redoStack.push(group);
  rebuildBase(); redrawNow();
}

// Redo puts back the last group Undo took away
function redo() {
  if (!redoStack.length) return;
  if (ov || textActive() || crop) return;   // something is still being edited: Undo / Esc handles it
  ops.push(...redoStack.pop());
  rebuildBase(); redrawNow();
}

function clearAll() {
  ops = []; redoStack = [];
  cancelOverlay(); cancelTextEditor(); cancelCrop();
  rebuildBase(); redrawNow();
}

$('undo').onclick = undo;
$('clear').onclick = () => ask('Clear all annotations? This removes everything you drew.', 'Clear all', clearAll);

// Ask before leaving the page with edits that were not downloaded or copied
addEventListener('beforeunload', e => {
  const dirty = ov || textActive() || ops.length !== savedLen || ops[ops.length - 1] !== savedLast;
  if (img && dirty) { e.preventDefault(); e.returnValue = ''; }
});
