'use strict';
// Page and app: UI chrome, toolbar controls, zoom, opening / saving images, shortcuts and start-up.
// Loaded in order editor.js -> tools.js -> app.js (they share one scope; see README).

/* ==========================================================================
   Page UI: theme toggle, message banner, dialogs and popover menus.
   ========================================================================== */

// ---- Theme (dark by default, light via body.light-mode) ----
const THEME_KEY = 'web-image-editor-theme';
function applyTheme(light) { document.body.classList.toggle('light-mode', light); }
try { applyTheme(localStorage.getItem(THEME_KEY) === 'light'); } catch (e) {}
$('themeBtn').onclick = () => {
  const light = !document.body.classList.contains('light-mode');
  applyTheme(light);
  try { localStorage.setItem(THEME_KEY, light ? 'light' : 'dark'); } catch (e) {}
};

// ---- Floating message banner (success / info fade after 2 s, warning / error after 3.5 s) ----
const MESSAGE_DURATION_SHORT = 2000, MESSAGE_DURATION_LONG = 3500;
function showMessage(message, type = 'error') {
  const area = $('message-area');
  area.textContent = message;
  area.className = 'message-area ' + type;
  if (area.timeoutId) clearTimeout(area.timeoutId);
  area.timeoutId = setTimeout(() => area.classList.add('hidden'),
    (type === 'success' || type === 'info') ? MESSAGE_DURATION_SHORT : MESSAGE_DURATION_LONG);
}

// ---- Info dialog (closes on a click outside it) ----
const infoDlg = $('infoDlg');
$('infoBtn').onclick = () => infoDlg.showModal();
$('infoCloseX').onclick = () => infoDlg.close();
$('infoCloseBtn').onclick = () => infoDlg.close();
infoDlg.onclick = e => {
  const rect = infoDlg.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
    infoDlg.close();
  }
};

// ---- Confirmation dialog ----
let onYes = null;
function ask(text, yesLabel, fn) {
  $('dlgText').textContent = text; $('dlgYes').textContent = yesLabel; onYes = fn;
  $('dlg').showModal();
}
$('dlgNo').onclick = () => $('dlg').close();
$('dlgYes').onclick = () => { $('dlg').close(); if (onYes) onYes(); };

// ---- Popover menus (Image and Download) ----
const popovers = [];   // close functions of every popover
function makePopover(btn, pop) {
  const isOpen = () => !pop.classList.contains('hide');
  const close = () => { pop.classList.add('hide'); btn.setAttribute('aria-expanded', 'false'); };
  popovers.push(close);
  btn.onclick = () => {
    if (isOpen()) { close(); return; }
    popovers.forEach(f => f());
    pop.classList.remove('hide');
    const r = btn.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    let top = r.bottom + 6;
    if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 6);
    pop.style.left = Math.min(Math.max(8, r.left), Math.max(8, innerWidth - w - 8)) + 'px';
    pop.style.top = top + 'px';
    btn.setAttribute('aria-expanded', 'true');
  };
  pop.addEventListener('click', e => { if (e.target.closest('button')) close(); }); // after the button's own action
  document.addEventListener('pointerdown', e => { if (isOpen() && !pop.contains(e.target) && !btn.contains(e.target)) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && isOpen()) close(); });
}
makePopover($('imageBtn'), $('imagePop'));
makePopover($('downloadBtn'), $('downloadPop'));
addEventListener('resize', () => popovers.forEach(f => f()));

/* ==========================================================================
   Toolbar controls: tool, shape fill, size, colour palette and eyedropper.
   ========================================================================== */

// ---- Tool ----
function selectTool(name) {
  tool = name;
  document.querySelectorAll('#tools button').forEach(x => x.setAttribute('aria-pressed', x.dataset.tool === name));
  syncFillUI();
  saveSettings();
}
$('tools').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (textActive()) placeText();
  const next = b.dataset.tool;
  if (tool === 'crop' && next !== 'crop') closeCrop();            // switching to another tool drops the box
  selectTool(next);
  if (eyedropActive) setEyedrop(false);
});

// ---- Shape fill: Outline / Filled, only for Box and Circle ----
function syncFillUI() {
  const on = tool === 'rect' || tool === 'circle';
  document.querySelectorAll('#fillOpts button').forEach(x => {
    x.disabled = !on;
    x.setAttribute('aria-pressed', (x.dataset.fill === '1') === fillShapes);
  });
}
$('fillOpts').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  fillShapes = b.dataset.fill === '1';
  syncFillUI();
  saveSettings();
});

// ---- Size: slider (logarithmic, so small sizes are easy to hit) and number box stay in sync ----
// Allowed range 1 - 48 (whole numbers), standard size 6.
const SIZE_MIN = 1, SIZE_MAX = 48, SIZE_DEFAULT = 6, SLIDER_STEPS = 200;
const sizeSlider = $('sizeSlider'), sizeBox = $('size');
const sizeFromSlider = p => SIZE_MIN * Math.pow(SIZE_MAX / SIZE_MIN, p / SLIDER_STEPS);
const sliderFromSize = v => Math.log(v / SIZE_MIN) / Math.log(SIZE_MAX / SIZE_MIN) * SLIDER_STEPS;
const roundSize = v => Math.round(v);
const clampSize = v => clampTo(v, SIZE_MIN, SIZE_MAX);
const sizeOk = v => Number.isInteger(v) && v >= SIZE_MIN && v <= SIZE_MAX;
let lastGoodSize = SIZE_DEFAULT;
const scaled = () => lastGoodSize * imgScale();   // the Size setting in canvas px for the current image
// The green fill runs up to the thumb (Firefox draws it natively; other browsers use --p in the CSS gradient)
const paintSlider = () => sizeSlider.style.setProperty('--p', sizeSlider.value / SLIDER_STEPS);

function setSize(v, from) {
  v = roundSize(clampSize(v));
  lastGoodSize = v;
  if (from !== 'box') sizeBox.value = v;
  if (from !== 'slider') sizeSlider.value = sliderFromSize(v);
  sizeBox.classList.remove('invalid');
  paintSlider();
  if (textActive()) { textSize = scaled(); redraw(); } // Size also sets the font size of the text being edited
  saveSettings();
}
// Reflect the size of the in-progress text (e.g. after dragging a corner handle) in the Size control
function syncSizeUI() {
  const v = roundSize(clampSize(textSize / imgScale()));
  lastGoodSize = v; sizeBox.value = v; sizeSlider.value = sliderFromSize(v);
  sizeBox.classList.remove('invalid');
  paintSlider();
}
sizeSlider.addEventListener('input', () => setSize(sizeFromSlider(+sizeSlider.value), 'slider'));
sizeSlider.addEventListener('change', () => refocusText());
$('sizeDown').onclick = () => { setSize(lastGoodSize - 1); refocusText(); };
$('sizeUp').onclick = () => { setSize(lastGoodSize + 1); refocusText(); };

// While typing: apply valid whole numbers immediately, flag decimals and anything out of range
sizeBox.addEventListener('input', () => {
  const raw = sizeBox.value.trim(), v = parseFloat(raw);
  if (raw !== '' && sizeOk(v)) setSize(v, 'box');
  else sizeBox.classList.toggle('invalid', raw !== '');
});
// On commit: round decimals, clamp out-of-range numbers, restore the last good size for empty / invalid input
function commitSizeBox() {
  const v = parseFloat(sizeBox.value);
  setSize(isFinite(v) ? v : lastGoodSize);
}
sizeBox.addEventListener('change', commitSizeBox);
sizeBox.addEventListener('blur', commitSizeBox);
sizeBox.addEventListener('keydown', e => {
  e.stopPropagation(); // keep Enter / Esc / Ctrl+Z here instead of triggering overlay or undo shortcuts
  if (e.key === 'Enter') { e.preventDefault(); commitSizeBox(); sizeBox.blur(); refocusText(); }
  else if (e.key === 'Escape') { e.preventDefault(); sizeBox.value = lastGoodSize; sizeBox.classList.remove('invalid'); sizeBox.blur(); refocusText(); }
});

// ---- Colour palette: five editable swatches plus a fixed transparent (erase) swatch ----
const DEFAULT_PALETTE = ['#ff1a1a', '#000000', '#ffffff', '#00c853', '#ffe600'];
const PALETTE_KEY = 'web-image-editor-palette';
function loadPalette() {
  try {
    const p = JSON.parse(localStorage.getItem(PALETTE_KEY));
    if (Array.isArray(p) && p.length === DEFAULT_PALETTE.length && p.every(c => /^#[0-9a-f]{6}$/i.test(c))) return p;
  } catch (e) {}
  return DEFAULT_PALETTE.slice();
}
function savePalette() {
  try { localStorage.setItem(PALETTE_KEY, JSON.stringify(palette)); } catch (e) {}
}
let palette = loadPalette(), sel = 0;   // sel = index of the selected swatch

// A colour choice changed: update the swatches, remember it and recolour the text being edited
function colorChanged() {
  renderSwatches();
  saveSettings();
  if (textActive()) redraw();
  refocusText();
}

function renderSwatches() {
  const box = $('swatches');
  box.innerHTML = '';
  palette.forEach((c, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    const on = !transparentSel && i === sel;
    b.className = 'swatch' + (on ? ' selected' : '');
    b.style.background = c;
    b.title = c.toUpperCase() + (on ? ' (selected)' : '');
    b.setAttribute('aria-label', 'Color ' + (i + 1) + ', ' + c);
    b.setAttribute('aria-pressed', on);
    b.onclick = () => {
      sel = i;
      transparentSel = false;
      $('color').value = palette[i];
      colorChanged();
    };
    box.appendChild(b);
  });
  // Fixed transparent swatch: draws by erasing to transparency
  const t = document.createElement('button');
  t.type = 'button';
  t.className = 'swatch swatch-clear' + (transparentSel ? ' selected' : '');
  t.title = 'Transparent (erases)' + (transparentSel ? ' (selected)' : '');
  t.setAttribute('aria-label', 'Transparent');
  t.setAttribute('aria-pressed', transparentSel);
  t.onclick = () => {
    transparentSel = true;
    if (eyedropActive) setEyedrop(false);
    colorChanged();
  };
  box.appendChild(t);
  // Edit / eyedropper only apply to normal swatches
  $('color').disabled = transparentSel;
  $('eyedropBtn').disabled = transparentSel;
  document.querySelector('.edit-color').classList.toggle('disabled', transparentSel);
}

$('color').addEventListener('input', () => {
  palette[sel] = $('color').value;
  savePalette();
  const b = $('swatches').children[sel];
  if (b) { b.style.background = palette[sel]; b.title = palette[sel].toUpperCase() + ' (selected)'; }
  if (textActive()) redraw();
});
$('resetPalette').onclick = () => {
  palette = DEFAULT_PALETTE.slice();
  savePalette();
  $('color').value = palette[sel];
  renderSwatches();
  if (textActive()) redraw();
};

// ---- Eyedropper: the next click on the image copies that pixel into the selected swatch ----
function setEyedrop(on) {
  eyedropActive = !!on;
  const btn = $('eyedropBtn');
  btn.setAttribute('aria-pressed', eyedropActive ? 'true' : 'false');
  btn.classList.toggle('active', eyedropActive);
  if (img) cv.style.cursor = idleCursor();
}
$('eyedropBtn').onclick = () => {
  if (textActive()) placeText();
  setEyedrop(!eyedropActive);
};

function sampleColor(p) {
  const x = clampTo(Math.floor(p[0]), 0, baseCv.width - 1);
  const y = clampTo(Math.floor(p[1]), 0, baseCv.height - 1);
  const d = baseCtx.getImageData(x, y, 1, 1).data;
  const hex = '#' + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join('');
  palette[sel] = hex;
  $('color').value = hex;
  savePalette();
  renderSwatches();
}

/* ==========================================================================
   Zoom & pan: buttons, Ctrl/Cmd + wheel, + / - / 0 keys, Space + drag,
   middle-mouse drag, and two-finger pan / pinch on touch screens.
   ========================================================================== */

const ZOOM_MIN = 0.05, ZOOM_MAX = 16;
let zoom = null;                       // null = fit to window, otherwise displayed scale (1 = 100%)
const stage = $('stage');
const shownScale = () => cv.getBoundingClientRect().width / Math.max(1, cv.width);

function updateZoomUI() {
  const has = !!img;
  $('zoomLabel').textContent = has ? Math.round(shownScale() * 100) + '%' : '100%';
  for (const id of ['zoomIn', 'zoomOut', 'zoomLabel', 'zoomFit']) $(id).disabled = !has;
}

function applyZoom() {
  if (zoom == null) { cv.style.width = ''; cv.style.maxWidth = ''; stage.classList.remove('zoomed'); }
  else { cv.style.width = (cv.width * zoom) + 'px'; cv.style.maxWidth = 'none'; stage.classList.add('zoomed'); }
  updateZoomUI();
}

// Zoom to z (null = fit), keeping the point under (cx, cy) in client coords fixed
function setZoom(z, cx, cy) {
  if (!img) return;
  const before = cv.getBoundingClientRect(), sr = stage.getBoundingClientRect();
  if (cx == null) { // default anchor: centre of the visible part of the stage
    cx = (Math.max(sr.left, 0) + Math.min(sr.right, innerWidth)) / 2;
    cy = (Math.max(sr.top, 0) + Math.min(sr.bottom, innerHeight)) / 2;
  }
  const fx = (cx - before.left) / Math.max(1, before.width), fy = (cy - before.top) / Math.max(1, before.height);
  zoom = z == null ? null : clampTo(z, ZOOM_MIN, ZOOM_MAX);
  applyZoom();
  if (zoom == null) { stage.scrollLeft = 0; stage.scrollTop = 0; }
  else {
    const after = cv.getBoundingClientRect();
    stage.scrollLeft += after.left + fx * after.width - cx;
    stage.scrollTop += after.top + fy * after.height - cy;
  }
  redraw();
}

$('zoomIn').onclick = () => setZoom(shownScale() * 1.25);
$('zoomOut').onclick = () => setZoom(shownScale() / 1.25);
$('zoomLabel').onclick = () => setZoom(1);
$('zoomFit').onclick = () => setZoom(null);

// Ctrl/Cmd + wheel (also trackpad pinch) zooms around the pointer
stage.addEventListener('wheel', e => {
  if (!(e.ctrlKey || e.metaKey) || !img) return;
  e.preventDefault();
  setZoom(shownScale() * Math.pow(1.0015, -e.deltaY), e.clientX, e.clientY);
}, { passive: false });

// The handles / dashed boxes are sized in screen pixels, so redraw when the displayed size changes
new ResizeObserver(() => { updateZoomUI(); if (ov || textActive() || crop) redraw(); }).observe(cv);

// ---- Panning: Space + drag, middle mouse, or two fingers (which also pinch-zoom) ----
let spaceDown = false, pan = null, pinch = null;
const touches = new Map(); // pointerId -> [clientX, clientY]

// Each returns true when it handled the event, so the canvas tools ignore it
function panBegin(e) {
  if (e.pointerType === 'touch') {
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.size === 2) {
      cur = null; ovDrag = null; textDrag = null; textResize = null; // abandon the one-finger action
      cropAbortDrag();
      redraw();
      const [a, b] = [...touches.values()];
      pinch = { d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, s0: shownScale(), mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2 };
      return true;
    }
    return touches.size > 2;
  }
  if (spaceDown || e.button === 1) {
    pan = { x: e.clientX, y: e.clientY, sl: stage.scrollLeft, st: stage.scrollTop };
    cv.setPointerCapture(e.pointerId);
    cv.style.cursor = 'grabbing';
    e.preventDefault();
    return true;
  }
  return false;
}

function panMove(e) {
  if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (!pinch) return false;
    const [a, b] = [...touches.values()];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    setZoom(pinch.s0 * d / pinch.d0, mx, my);
    stage.scrollLeft -= mx - pinch.mx;
    stage.scrollTop -= my - pinch.my;
    pinch.mx = mx; pinch.my = my;
    return true;
  }
  if (pan) {
    stage.scrollLeft = pan.sl - (e.clientX - pan.x);
    stage.scrollTop = pan.st - (e.clientY - pan.y);
    return true;
  }
  if (spaceDown && !cur && !ovDrag && !textResize && !textDrag) { cv.style.cursor = 'grab'; return true; }
  return false;
}

function panEnd(e) {
  let handled = false;
  if (e.pointerType === 'touch') {
    touches.delete(e.pointerId);
    if (pinch) { handled = true; if (touches.size < 2) pinch = null; }
  }
  if (pan) { pan = null; cv.style.cursor = spaceDown ? 'grab' : 'crosshair'; handled = true; }
  return handled;
}

// ---- Keyboard: + / - / 0 for zoom, hold Space to pan (ignored while typing or in dialogs) ----
const viewKeysOk = e => img && !e.ctrlKey && !e.metaKey && !e.altKey && !textActive() && !dialogOpen() &&
  (e.target === document.body || e.target === cv);
addEventListener('keydown', e => {
  if (!viewKeysOk(e)) return;
  if (e.key === '+' || e.key === '=') { e.preventDefault(); setZoom(shownScale() * 1.25); }
  else if (e.key === '-' || e.key === '_') { e.preventDefault(); setZoom(shownScale() / 1.25); }
  else if (e.key === '0') { e.preventDefault(); setZoom(null); }
  else if (e.code === 'Space') {
    e.preventDefault();
    if (!spaceDown) { spaceDown = true; if (!cur && !ovDrag) cv.style.cursor = 'grab'; }
  }
});
addEventListener('keyup', e => {
  if (e.code !== 'Space' || !spaceDown) return;
  spaceDown = false;
  if (!pan) cv.style.cursor = idleCursor();
});

/* ==========================================================================
   Getting images in and out: open (file picker, paste, drop), blank canvas,
   insert, download (PNG / JPG) and copy to the clipboard.
   ========================================================================== */

// ---- Open ----
const openPicker = () => $('file').click();
$('empty').onclick = openPicker;
$('empty').onkeydown = e => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPicker(); } };

function load(blob) {
  if (!blob) return;
  if (!blob.type.startsWith('image/')) { showMessage('That file is not an image.', 'warning'); return; }
  const url = URL.createObjectURL(blob), im = new Image();
  im.onerror = () => { URL.revokeObjectURL(url); showMessage('Could not read that image. It may be damaged or in an unsupported format.', 'error'); };
  im.onload = () => {
    img = im;
    cv.width = im.naturalWidth; cv.height = im.naturalHeight;
    baseCv.width = cv.width; baseCv.height = cv.height;
    ops = []; cur = null; redoStack = []; markSaved();
    ov = null; ovDrag = null;
    closeCrop();
    zoom = null; applyZoom();
    rebuildBase();
    cancelTextEditor(); // clears text UI and paints clean base
    $('empty').classList.add('hide'); $('stage').classList.remove('hide');
    for (const id of ['insertimg', 'cropbtn', 'copy']) $(id).disabled = false;
    updateZoomUI();
    redrawNow();
    if (tool === 'crop') startCrop();   // Crop tool was already selected: open the box on the new image
    URL.revokeObjectURL(url);
  };
  im.src = url;
}
$('file').onchange = e => { load(e.target.files[0]); e.target.value = ''; };
$('newimg').onclick = () => { if (ops.length || ov) ask('Import another image? Your annotations will be lost.', 'Import', openPicker); else openPicker(); };

// ---- Paste / drop: with an image already open, the new image is inserted as a floating overlay ----
const addImage = f => { if (!f) return; if (img) startOverlay(f); else load(f); };
addEventListener('paste', e => {
  for (const it of e.clipboardData.items) if (it.type.startsWith('image/')) { addImage(it.getAsFile()); break; }
});
let dragDepth = 0;
const setDropOver = on => { $('empty').classList.toggle('over', on); $('stage').classList.toggle('over', on && !!img); };
const hasFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
addEventListener('dragenter', e => { if (hasFiles(e)) { dragDepth++; setDropOver(true); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) setDropOver(false); });
addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; setDropOver(false);
  const f = Array.from(e.dataTransfer.files).find(f => f.type.startsWith('image/'));
  if (!f && e.dataTransfer.files.length) showMessage('Drop an image file (PNG, JPG, GIF, WebP).', 'warning');
  addImage(f);
});
$('insertimg').onclick = () => $('fileInsert').click();
$('fileInsert').onchange = e => { startOverlay(e.target.files[0]); e.target.value = ''; };

// ---- Blank canvas of a chosen size ----
const blankDlg = $('blankDlg');
function makeBlank(w, h, bg) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  if (bg) {                       // null = fully transparent
    const g = c.getContext('2d');
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
  }
  c.toBlob(b => b ? load(b) : showMessage('Could not create the blank image.', 'error'), 'image/png');
}
function createBlank() {
  const clamp = v => clampTo(Math.round(+v) || 0, 16, 6000);
  const w = clamp($('blankW').value), h = clamp($('blankH').value);
  const bg = $('blankBg').value === 'transparent' ? null : $('blankColor').value;
  blankDlg.close();
  if (ops.length || ov) ask('Replace this image? Your annotations will be lost.', 'Replace', () => makeBlank(w, h, bg));
  else makeBlank(w, h, bg);
}
$('blankBtn').onclick = e => { e.stopPropagation(); blankDlg.showModal(); };
$('blankimg').onclick = () => blankDlg.showModal();
$('blankPresets').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  $('blankW').value = b.dataset.w; $('blankH').value = b.dataset.h;
};
$('blankBg').onchange = () => { $('blankColor').disabled = $('blankBg').value !== 'color'; };
$('blankNo').onclick = () => blankDlg.close();
$('blankYes').onclick = createBlank;
blankDlg.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); createBlank(); } });

// ---- Export ----
let lastFormat = 'png';   // format of the last download, used by Ctrl+S

// Lock in anything still being edited, so the export shows exactly the finished picture
function finishEditing() {
  if (crop) cancelCrop();
  placeText();
  placeOverlay();
  redrawNow();
}

function downloadCanvas(type, extension, quality) {
  finishEditing();
  lastFormat = extension; saveSettings(); markSaved();
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const a = document.createElement('a');
  a.download = 'annotated-' + stamp + '.' + extension;
  let src = cv;
  if (type === 'image/jpeg') {     // JPG has no alpha: flatten onto white
    src = document.createElement('canvas');
    src.width = cv.width; src.height = cv.height;
    const g = src.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, src.width, src.height);
    g.drawImage(cv, 0, 0);
  }
  a.href = src.toDataURL(type, quality);
  a.click();
}
$('save').onclick = () => downloadCanvas('image/png', 'png');
$('saveJpg').onclick = () => downloadCanvas('image/jpeg', 'jpg', 0.95);

const canCopy = !!(navigator.clipboard && window.ClipboardItem);
function copyImage() {
  finishEditing();
  const len = ops.length, last = ops[len - 1];
  cv.toBlob(b => {
    if (!b) { showMessage('Could not copy the image.', 'error'); return; }
    navigator.clipboard.write([new ClipboardItem({ 'image/png': b })])
      .then(() => { savedLen = len; savedLast = last; showMessage('Image copied to clipboard', 'info'); })
      .catch(() => showMessage('The browser blocked copying. Use Download instead.', 'error'));
  });
}
if (!canCopy) $('copy').classList.add('hide');
else {
  $('copy').onclick = copyImage;
  $('copy').title += ' (Ctrl+C)';
}

/* ==========================================================================
   Keyboard shortcuts (Ctrl+Z / Y / S / C and single-key tool keys) and the
   shortcut hints in the tooltips. Feature-specific keys (Enter / Esc for the
   crop box, inserted image and text, + / - / 0 / Space for zoom) live with
   their feature.
   ========================================================================== */

const TOOL_KEYS = { p: 'pen', a: 'arrow', l: 'line', b: 'rect', c: 'circle', x: 'censor', t: 'text' };
const toolButton = name => document.querySelector('#tools button[data-tool="' + name + '"]');

// Ctrl / Cmd shortcuts
addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || dialogOpen()) return;
  const k = e.key.toLowerCase();
  if (k === 'z' || k === 'y') {
    if (e.target === textInput) return;   // the text box has its own undo while typing
    e.preventDefault();
    if (k === 'y' || e.shiftKey) redo(); else undo();
  } else if (k === 's' && !e.shiftKey) {   // Ctrl+S: download in the last used format
    e.preventDefault();
    if (img) $(lastFormat === 'jpg' ? 'saveJpg' : 'save').click();
  } else if (k === 'c' && !e.shiftKey && img && canCopy && !typingIn(e.target) && !textActive() &&
             !String(getSelection && getSelection()).length) {   // Ctrl+C with nothing else to copy: copy the image
    e.preventDefault(); copyImage();
  }
});

// Single-key shortcuts (ignored while typing, editing text or in dialogs)
addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || dialogOpen() || textActive() || typingIn(e.target)) return;
  const k = e.key.toLowerCase();
  if (TOOL_KEYS[k]) {
    const b = toolButton(TOOL_KEYS[k]);
    if (b) { e.preventDefault(); b.click(); }
  } else if (k === 'i') {
    if (!$('eyedropBtn').disabled) { e.preventDefault(); $('eyedropBtn').click(); }
  } else if (e.key === '[' || e.key === ']') {
    e.preventDefault(); setSize(lastGoodSize + (e.key === ']' ? 1 : -1));
  }
});

// Shortcut hints in the tooltips
for (const [k, t] of Object.entries(TOOL_KEYS)) {
  const b = toolButton(t);
  if (b) b.title += ' (' + k.toUpperCase() + ')';
}
$('eyedropBtn').title += ' (I)';
$('sizeDown').title += ' ([)';
$('sizeUp').title += ' (])';
$('undo').title = 'Remove the last annotation (Ctrl+Z). Redo: Ctrl+Y';
$('save').title = 'Ctrl+S downloads in the format you used last';
$('saveJpg').title = 'Ctrl+S downloads in the format you used last';

/* ==========================================================================
   Start-up: remembered settings and the initial state of the controls.
   Runs last, so everything else is available here.
   ========================================================================== */

// ---- Remembered settings (tool, size, shape fill, colour swatch, download format) ----
const SETTINGS_KEY = 'web-image-editor-settings';
let settingsReady = false;   // nothing is saved until the stored settings have been restored

function saveSettings() {
  if (!settingsReady) return;
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      tool: tool === 'crop' ? toolBeforeCrop : tool, size: lastGoodSize, fill: fillShapes,
      sel, transparent: transparentSel, format: lastFormat
    }));
  } catch (e) {}
}

function restoreSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {};
    if (Object.values(TOOL_KEYS).includes(s.tool)) selectTool(s.tool);
    if (sizeOk(s.size)) setSize(s.size);
    if (typeof s.fill === 'boolean') fillShapes = s.fill;
    if (Number.isInteger(s.sel) && s.sel >= 0 && s.sel < palette.length) sel = s.sel;
    if (typeof s.transparent === 'boolean') transparentSel = s.transparent;
    if (s.format === 'png' || s.format === 'jpg') lastFormat = s.format;
  } catch (e) {}
}

// ---- Initial state ----
setSize(SIZE_DEFAULT);
restoreSettings();
$('color').value = palette[sel];
syncFillUI();
renderSwatches();
settingsReady = true;
