'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isElectron = !!window.api;

/* ---------- Desktop app only: real PC scan, no fake data ---------- */
if (!isElectron) {
  document.body.innerHTML =
    '<div class="desktop-required"><div class="desktop-required-card">' +
    '<div class="desktop-required-icon"><svg viewBox="0 0 100 100" aria-hidden="true"><path d="M18 24h64v15H58v42H42V39H18z" fill="#fff"/><path d="M63 44l18 11-18 11z" fill="#a21caf"/></svg></div>' +
    '<h1>TOFI Launcher</h1>' +
    '<p>Open <b>TOFI Launcher.exe</b> — this app scans your real PC.</p>' +
    '<p class="desktop-required-sub">Your specs, installed games and background apps are read ' +
    'directly from your computer by the desktop app. Nothing is shown in the browser.</p>' +
    '</div></div>';
  throw new Error('TOFI Launcher must run as the desktop app.');
}
const bridge = window.api; // NOTE: never name this `api` — contextBridge's window.api global makes `const api` a SyntaxError in Electron (all buttons dead).

/* ---------- State ---------- */
let specs = null, store = { games: [], ignoredGames: [], settings: { theme: 'light', scanFolders: [] } };
let runningIds = new Set(), selectedPreset = {}, recCache = {};

function toast(msg, ms = 3800) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(t._h); t._h = setTimeout(() => t.hidden = true, ms);
}
async function persist() { try { await bridge.saveStore(store); } catch (e) { toast('Could not save: ' + e.message); } }
/* Every IPC call gets a timeout so a hung main-process task can never
   leave the UI dead: buttons always re-enable and errors are shown. */
function withTimeout(promise, ms, label) {
  return Promise.race([promise, new Promise((_, reject) =>
    setTimeout(() => reject(new Error(label + ' timed out — try again.')), ms))]);
}
/* Wrap a button handler: instant feedback, busy state, error toast, always re-enable. */
function busy(btn, label, fn) {
  return async (...args) => {
    if (btn.disabled) return;
    const old = btn.textContent;
    btn.disabled = true; if (label) btn.textContent = label;
    try { await fn(...args); }
    catch (e) { toast('⚠️ ' + (e && e.message ? e.message : e), 5500); }
    finally { btn.disabled = false; if (!label || btn.textContent === label) btn.textContent = old; }
  };
}
function rec(game) {
  const key = game.name + '|' + (specs && specs.gpu);
  if (!recCache[key]) recCache[key] = window.GLEngine.recommend(specs, game.name);
  return recCache[key];
}
function coverStyle(game) {
  let hash = 0; for (const c of game.name) hash = (hash * 31 + c.charCodeAt(0)) % 75;
  const hue = 250 + hash; // purple family only (violet -> magenta)
  return 'background:linear-gradient(150deg,hsl(' + hue + ',72%,50%),hsl(' + (hue + 35) + ',78%,32%))';
}
function initials(name) { return name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase(); }
function artSrc(src) {
  if (!src) return null;
  if (/^(https?:|data:)/i.test(src)) return src;
  return 'file:///' + String(src).replace(/\\/g, '/').replace(/^\/+/, '');
}
/* Epic-style banner: every card banner fills the portrait area
   edge-to-edge (object-fit:cover, center) — portrait art first, wide
   art center-cropped to fill, exe icon centered on the purple gradient
   (which fills the area), initials last. Fallback chain steps on img
   error: local portrait -> CDN portrait -> wide header/capsule -> icon. */
function coverHTML(game, cls) {
  const mode = cls === 'drawer-cover' ? 'drawer' : 'card';
  const steps = window.GLBanners.artSteps(game, mode)
    .map(st => ({ src: artSrc(st.src), fit: st.fit, kind: st.kind }));
  const first = steps[0];
  const rest = steps.slice(1);
  const inner = '<span class="cover-initials">' + esc(initials(game.name)) + '</span>' +
    (first
      ? '<img class="cover-img fit-cover' + (first.kind === 'icon' ? ' fit-icon' : '') + '" alt=""' +
          (first.src ? ' src="' + esc(first.src) + '"' : '') +
          ' data-steps="' + esc(JSON.stringify(rest)) + '"' +
          ' data-exe="' + esc(game.exePath || '') + '"' +
          ' onerror="window.__coverErr(this)">'
      : '');
  return '<div class="' + cls + '" style="' + coverStyle(game) + '">' + inner + '</div>';
}
window.__iconCache = {};
window.__coverErr = async function (img) {
  let steps = [];
  try { steps = JSON.parse(img.dataset.steps || '[]'); } catch {}
  while (steps.length) {
    const step = steps.shift();
    img.dataset.steps = JSON.stringify(steps);
    img.className = 'cover-img fit-cover' + (step.kind === 'icon' ? ' fit-icon' : '');
    if (step.kind === 'icon') {
      try {
        const exe = img.dataset.exe;
        if (exe && !(exe in window.__iconCache)) {
          window.__iconCache[exe] = bridge.gameIcon(exe).catch(() => null);
        }
        const icon = exe ? await window.__iconCache[exe] : null;
        if (icon) { img.src = icon;
          const ini = img.parentElement && img.parentElement.querySelector('.cover-initials');
          if (ini) ini.style.visibility = 'hidden';
          return; }
      } catch {}
      continue; // no icon -> initials underneath on purple gradient
    }
    img.src = step.src; // onerror fires again if this step also fails
    return;
  }
  img.remove();
};
function fmtPlaytime(min) {
  if (!min) return 'Never played';
  if (min < 60) return min + ' min played';
  return (Math.round(min / 6) / 10) + ' h played';
}
function fmtDate(ts) { return ts ? new Date(ts).toLocaleDateString() : '—'; }

/* ---------- Library ---------- */
function renderFilters() {
  const plats = [...new Set(store.games.map(g => g.platform))].sort();
  const genres = [...new Set(store.games.map(g => g.genre || 'Unknown'))].sort();
  const pf = $('#platformFilter'), gf = $('#genreFilter');
  const pv = pf.value, gv = gf.value;
  pf.innerHTML = '<option value="">All platforms</option>' + plats.map(p => '<option>' + esc(p) + '</option>').join('');
  gf.innerHTML = '<option value="">All genres</option>' + genres.map(p => '<option>' + esc(p) + '</option>').join('');
  pf.value = pv; gf.value = gv;
}
function visibleGames() {
  const q = $('#search').value.trim().toLowerCase();
  const plat = $('#platformFilter').value, genre = $('#genreFilter').value, sort = $('#sortBy').value;
  let list = store.games.filter(g =>
    (!q || g.name.toLowerCase().includes(q)) &&
    (!plat || g.platform === plat) &&
    (!genre || (g.genre || 'Unknown') === genre));
  list.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (sort === 'recent') return (b.lastPlayed || 0) - (a.lastPlayed || 0);
    if (sort === 'playtime') return (b.playtimeMin || 0) - (a.playtimeMin || 0);
    return a.name.localeCompare(b.name);
  });
  return list;
}
function renderLibrary() {
  renderFilters();
  const list = visibleGames();
  $('#emptyState').hidden = store.games.length > 0;
  $('#libraryMeta').textContent = store.games.length
    ? list.length + ' of ' + store.games.length + ' games' + (specs ? ' · recommendations for ' + specs.gpu + ' @ ' + specs.width + '×' + specs.height + (specs.refreshHz ? ' ' + specs.refreshHz + 'Hz' : '') : '')
    : '';
  $('#grid').innerHTML = list.map(g => {
    return '<article class="game-card" data-id="' + g.id + '">' +
      (runningIds.has(g.id) ? '<div class="running-badge">● RUNNING</div>'
        : g.driveOffline ? '<div class="offline-badge">💿 Drive offline</div>' : '') +
      '<button class="fav-btn ' + (g.favorite ? 'on' : '') + '" data-fav="' + g.id + '" title="Favorite">' + (g.favorite ? '★' : '☆') + '</button>' +
      coverHTML(g, 'cover') +
      '<div class="game-name" title="' + esc(g.name) + '">' + esc(g.name) + '</div>' +
      '<div class="game-sub">' + esc(g.platform) + ' · ' + esc(g.genre || 'Unknown') + (g.sizeGB ? ' · ' + g.sizeGB + ' GB' : '') + '</div>' +
      '<div class="card-foot">' +
        '<span class="playtime-chip">⏱ ' + fmtPlaytime(g.playtimeMin) + '</span>' +
        '<button class="play-btn" data-play="' + g.id + '"' + (g.driveOffline ? ' disabled title="Drive offline — reconnect the drive to play"' : '') + '>▶ Play</button>' +
      '</div></article>';
  }).join('');
  document.querySelectorAll('.game-card').forEach(card => {
    card.addEventListener('click', e => {
      if (e.target.closest('[data-fav],[data-play]')) return;
      openDetail(card.dataset.id);
    });
  });
  document.querySelectorAll('[data-fav]').forEach(b => b.addEventListener('click', async () => {
    const g = store.games.find(x => x.id === b.dataset.fav);
    g.favorite = !g.favorite; await persist(); renderLibrary();
  }));
  document.querySelectorAll('[data-play]').forEach(b => b.addEventListener('click', () => launch(b.dataset.play)));
}
async function launch(id) {
  const g = store.games.find(x => x.id === id);
  if (!g) return;
  if (g.driveOffline) { toast('💿 ' + g.name + ' is on a drive that is offline — reconnect it, then press Scan.', 5500); return; }
  toast('Launching ' + g.name + '…');
  let r;
  try { r = await withTimeout(bridge.launchGame(g), 20000, 'Launch'); }
  catch (e) { toast('⚠️ ' + e.message); return; }
  if (r.ok) {
    runningIds.add(id); g.lastPlayed = Date.now(); await persist();
    toast('Launching ' + g.name + '…'); renderLibrary();
  } else toast(r.error || 'Could not launch game.');
}

/* ---------- Detail drawer ---------- */
async function openDetail(id) {
  const g = store.games.find(x => x.id === id);
  if (!g) return;
  if (!specs) { toast('PC specs are still scanning — try again in a few seconds, or press Rescan in My PC.', 5000); return; }
  const r = rec(g);
  if (!selectedPreset[id]) selectedPreset[id] = r.bestFit;
  const cfg = await bridge.configStatus(g.name).catch(() => ({ supported: false }));
  const preset = r.presets.find(p => p.name === selectedPreset[id]);
  const reqRow = (label, mine, min, recV, unit) =>
    '<tr><td>' + label + '</td><td><b>' + esc(mine) + '</b></td><td>' + esc(min) + '</td><td>' + esc(recV) + '</td>' +
    '<td class="' + (unit ? 'ok' : 'bad') + '">' + (unit ? '✓' : '✗') + '</td></tr>';
  $('#drawer').innerHTML =
    '<button class="close-btn" id="drawerClose">✕</button>' +
    coverHTML(g, 'drawer-cover') +
    '<h1 style="margin-top:18px">' + esc(g.name) + '</h1>' +
    '<div class="meta">' + esc(g.platform) + ' · ' + esc(g.genre || 'Unknown') + (g.sizeGB ? ' · ' + g.sizeGB + ' GB' : '') +
      '<br>' + esc(g.exePath || g.installPath || '') +
      '<br>' + fmtPlaytime(g.playtimeMin) + ' · Last played: ' + fmtDate(g.lastPlayed) +
      (r.estimate ? '<br>⚠️ Unknown game — recommendation is a generic estimate from your GPU tier.' : '') + '</div>' +
    '<div class="meta" style="margin-top:14px">' + (r.meetsRec ? '✓ Meets recommended requirements for your PC' : r.meetsMin ? 'Meets minimum requirements, below recommended' : '⚠️ Below minimum requirements for your PC') + '</div>' +
    '<h3>Your PC vs requirements</h3><table class="compare"><tr><th></th><th>Yours</th><th>Minimum</th><th>Recommended</th><th></th></tr>' +
      reqRow('GPU', specs.gpu, 'Tier ' + r.requirements.min.gpu, 'Tier ' + r.requirements.rec.gpu, r.gpuTierScore >= r.requirements.rec.gpu) +
      reqRow('VRAM', specs.vramGB + ' GB', r.requirements.min.vram + ' GB', r.requirements.rec.vram + ' GB', specs.vramGB >= r.requirements.rec.vram) +
      reqRow('RAM', specs.ramGB + ' GB', r.requirements.min.ram + ' GB', r.requirements.rec.ram + ' GB', specs.ramGB >= r.requirements.rec.ram) +
    '</table>' +
    '<h3>Recommended graphics settings</h3><div class="presets">' +
      r.presets.map(p =>
        '<div class="preset ' + (p.name === selectedPreset[id] ? 'active' : '') + '" data-preset="' + p.name + '">' +
        (p.name === r.bestFit ? '<span class="best-tag">★ BEST FOR YOUR PC</span>' : '') +
        '<h4>' + p.name + '</h4><div class="fps">' + p.expectedFps + '</div>' +
        '<div class="meta">' + esc(p.upscaler) + '<br>RT: ' + esc(p.rayTracing) + '</div></div>').join('') +
    '</div>' +
    '<div class="reason">💡 ' + esc(r.reason) + '</div>' +
    '<div class="settings-list">' +
      [['Resolution', preset.resolution], ['Texture quality', preset.textures], ['Shadows', preset.shadows],
       ['Effects', preset.effects], ['Anti-aliasing', preset.antiAliasing], ['Ray tracing', preset.rayTracing],
       ['Upscaler', preset.upscaler], ['Frame rate cap', preset.fpsCap], ['V-Sync', preset.vsync],
       ['Expected performance', preset.expectedFps]]
       .map(([k, v]) => '<div><span>' + k + '</span><b>' + esc(v) + '</b></div>').join('') +
    '</div>' +
    (runningIds.has(id) ? '<div class="warn">⚠️ This game is currently running. Close it before applying settings.</div>' : '') +
    (g.driveOffline ? '<div class="warn">💿 Drive offline — this game is on a drive that is not connected right now. Reconnect it, then press Scan for games.</div>' : '') +
    '<div class="row">' +
      '<button class="neu-btn accent" id="drawerPlay"' + (g.driveOffline ? ' disabled' : '') + '>▶ Play</button>' +
      '<button class="neu-btn" id="drawerOptPlay"' + (g.driveOffline ? ' disabled' : '') + '>🚀 Optimize &amp; Play</button>' +
      (cfg.supported && cfg.path
        ? '<button class="neu-btn" id="applyBtn">Apply ' + selectedPreset[id] + ' to config</button>' +
          (cfg.hasBackup ? '<button class="neu-btn" id="restoreBtn">Restore backup</button>' : '')
        : '') +
      '<button class="neu-btn" id="copyBtn">📋 Copy checklist</button>' +
    '</div>' +
    (cfg.supported
      ? '<p class="hint">' + (cfg.path
          ? 'Config file: ' + esc(cfg.path) + '<br>Applying backs up the original first (timestamped). Game files are never modified.'
          : 'Config file not found yet — launch the game once so it creates it, then reopen this panel. Searched: ' + esc((cfg.searched || []).join(' · '))) + '</p>'
      : '<p class="hint">This game has no supported auto-config mapping — copy the checklist and set these values in-game.</p>') +
    '<h3>Manage</h3><div class="row">' +
      '<button class="neu-btn small" id="editBtn">✏️ Edit</button>' +
      '<button class="neu-btn small danger" id="removeBtn">🗑 Remove from library</button>' +
    '</div>';
  $('#drawer').hidden = false; $('#drawerOverlay').hidden = false;
  $('#drawerClose').onclick = closeDrawer;
  $('#drawerPlay').onclick = () => launch(id);
  $('#drawerOptPlay').onclick = () => optimizeAndPlay(g);
  document.querySelectorAll('[data-preset]').forEach(el => el.onclick = () => { selectedPreset[id] = el.dataset.preset; openDetail(id); });
  $('#copyBtn').onclick = async () => {
    const text = window.GLEngine.checklistText(r, selectedPreset[id]);
    try { await navigator.clipboard.writeText(text); toast('Checklist copied 📋'); }
    catch { toast(text, 8000); }
  };
  const applyBtn = $('#applyBtn');
  if (applyBtn) applyBtn.onclick = async () => {
    if (runningIds.has(id)) { toast('⚠️ Game is running — close it before applying settings.'); return; }
    const res = await bridge.applyPreset(g, preset);
    toast(res.ok ? 'Applied ✓ Changed: ' + res.changed.join(', ') + '. Backup saved.' : (res.error || 'Apply failed.'), 6000);
    if (res.ok) openDetail(id);
  };
  const restoreBtn = $('#restoreBtn');
  if (restoreBtn) restoreBtn.onclick = async () => {
    const res = await bridge.restoreConfig(g);
    toast(res.ok ? 'Original config restored ✓' : (res.error || 'Restore failed.'), 5000);
  };
  $('#editBtn').onclick = () => gameForm(g);
  $('#removeBtn').onclick = async () => {
    if (!confirm('Remove "' + g.name + '" from the library? Scans will not add it back (restore it anytime in Settings). Game files are not deleted.')) return;
    store.games = store.games.filter(x => x.id !== id);
    if (!Array.isArray(store.ignoredGames)) store.ignoredGames = [];
    if (!window.GLLibrary.isIgnored(g, store.ignoredGames)) store.ignoredGames.push(window.GLLibrary.ignoreEntry(g));
    await persist(); closeDrawer(); renderLibrary(); renderSettings();
    toast('Removed "' + g.name + '" — scans will not add it back. Restore it in Settings.');
  };
}
function closeDrawer() { $('#drawer').hidden = true; $('#drawerOverlay').hidden = true; }
$('#drawerOverlay').addEventListener('click', closeDrawer);

/* ---------- Add / edit form ---------- */
function gameForm(existing) {
  const g = existing || { name: '', platform: 'PC', genre: 'Unknown', exePath: '', cover: null };
  $('#modal').innerHTML =
    '<h2>' + (existing ? 'Edit game' : 'Add game manually') + '</h2>' +
    '<div class="field"><label>Game executable (.exe)</label><div class="row">' +
      '<input id="fExe" value="' + esc(g.exePath || '') + '" placeholder="C:\\Games\\MyGame\\game.exe" style="flex:1">' +
      '<button class="neu-btn small" id="fBrowse">Browse…</button></div></div>' +
    '<div class="field"><label>Name</label><input id="fName" value="' + esc(g.name) + '" placeholder="Game name"></div>' +
    '<div class="field"><label>Platform</label><select id="fPlatform">' +
      ['PC', 'Steam', 'Epic Games', 'GOG', 'Xbox', 'Other'].map(p => '<option ' + (g.platform === p ? 'selected' : '') + '>' + p + '</option>').join('') + '</select></div>' +
    '<div class="field"><label>Genre</label><input id="fGenre" value="' + esc(g.genre || 'Unknown') + '"></div>' +
    '<div class="field"><label>Custom cover image (optional)</label><div class="row">' +
      '<input id="fCover" value="' + esc(g.cover || '') + '" placeholder="No cover — gradient will be generated" style="flex:1">' +
      '<button class="neu-btn small" id="fCoverBrowse">Browse…</button></div></div>' +
    '<div class="row" style="justify-content:flex-end;margin-top:18px">' +
      '<button class="neu-btn" id="fCancel">Cancel</button>' +
      '<button class="neu-btn accent" id="fSave">' + (existing ? 'Save' : 'Add game') + '</button></div>';
  $('#modalOverlay').hidden = false;
  const close = () => $('#modalOverlay').hidden = true;
  $('#fCancel').onclick = close;
  $('#fBrowse').onclick = async () => {
    const p = await bridge.pickExe();
    if (p) {
      $('#fExe').value = p;
      if (!$('#fName').value) $('#fName').value = p.split(/[\\/]/).pop().replace(/\.exe$/i, '').replace(/[_-]/g, ' ');
    }
  };
  $('#fCoverBrowse').onclick = async () => { const p = await bridge.pickImage(); if (p) $('#fCover').value = p; };
  $('#fSave').onclick = async () => {
    const name = $('#fName').value.trim(), exePath = $('#fExe').value.trim();
    if (!name || !exePath) { toast('Name and executable are required.'); return; }
    const db = window.GLEngine.findGame(name);
    const data = { name, exePath, platform: $('#fPlatform').value,
      genre: $('#fGenre').value.trim() || (db ? db.genre : 'Unknown'),
      cover: $('#fCover').value.trim() || null,
      installPath: exePath.replace(/[\\/][^\\/]*$/, '') };
    const art = window.GLBanners.deriveArt({ name, cover: data.cover });
    data.appid = art.appid;
    if (!data.cover) data.cover = art.cover;
    data.banner = art.banner;
    if (existing) Object.assign(existing, data);
    else store.games.push({ id: 'g' + Date.now().toString(36), sizeGB: null, favorite: false,
      lastPlayed: null, playtimeMin: 0, addedAt: Date.now(), ...data });
    recCache = {};
    // Explicitly adding a game un-ignores it.
    if (Array.isArray(store.ignoredGames)) {
      const probe = { id: existing ? existing.id : null, ...data };
      store.ignoredGames = store.ignoredGames.filter(e => !window.GLLibrary.isIgnored(probe, [e]));
    }
    await persist(); close(); renderLibrary(); renderSettings(); toast(existing ? 'Game updated ✓' : 'Game added ✓');
    if (existing) openDetail(existing.id);
  };
}

/* ---------- My PC ---------- */
function renderSpecs() {
  if (!specs) {
    $('#specsGrid').innerHTML = '<div class="spec-card"><div class="icon">⏳</div><div class="label">Scanning</div>' +
      '<div class="value">Reading your PC specs…</div><div class="sub">If this does not finish, press Rescan.</div></div>';
    return;
  }
  const cards = [
    ['🖥️', 'GPU', specs.gpu, specs.vramGB ? specs.vramGB + ' GB VRAM' : 'Shared system memory (integrated)'],
    ['🧠', 'CPU', specs.cpu, specs.cpuCores + ' threads'],
    ['💾', 'RAM', specs.ramGB + ' GB', ''],
    ['📺', 'Display', specs.width + '×' + specs.height, (specs.refreshHz || '—') + ' Hz'],
    ['🪟', 'Operating system', specs.os, ''],
    ...(specs.storage || []).map(d => ['💿', 'Storage ' + d.drive, d.freeGB + ' GB free', 'of ' + d.totalGB + ' GB']),
  ];
  $('#specsGrid').innerHTML = cards.map(([icon, label, value, sub]) =>
    '<div class="spec-card"><div class="icon">' + icon + '</div><div class="label">' + esc(label) + '</div>' +
    '<div class="value">' + esc(value) + '</div>' + (sub ? '<div class="sub">' + esc(sub) + '</div>' : '') + '</div>').join('');
}

/* ---------- Optimize PC ---------- */
const OPT = window.GLOptimize;
let optGroups = [], optSelected = new Set(), optTempScan = null, optTempSelected = new Set(), optLoaded = false;

function confirmModal(title, bodyHTML, confirmLabel) {
  return new Promise(resolve => {
    $('#modal').innerHTML = '<h2>' + esc(title) + '</h2><div style="line-height:1.6;font-size:14.5px">' + bodyHTML + '</div>' +
      '<div class="row" style="justify-content:flex-end;margin-top:20px">' +
      '<button class="neu-btn" id="cmCancel">Cancel</button>' +
      '<button class="neu-btn accent" id="cmOk">' + esc(confirmLabel) + '</button></div>';
    $('#modalOverlay').hidden = false;
    const done = v => { $('#modalOverlay').hidden = true; resolve(v); };
    $('#cmCancel').onclick = () => done(false);
    $('#cmOk').onclick = () => done(true);
  });
}

function selectedGroups() { return optGroups.filter(g => optSelected.has(g.name.toLowerCase())); }
function selectedPids() { return selectedGroups().flatMap(g => g.pids); }

function renderOptProcesses() {
  const cats = [
    ['safe', '✅ Safe to throttle', 'Non-essential background apps — Auto Optimize throttles these gently (Efficiency Mode); they stay responsive.'],
    ['caution', '⚠️ Caution', 'Browsers and unknown apps — manual Pause freezes them (tabs/work) until resumed. Auto Optimize never touches these.'],
    ['protected', '🔒 Protected — never touched', 'Windows system processes, the launcher and any running game.'],
  ];
  $('#optProcList').innerHTML = cats.map(([cat, title, sub]) => {
    const rows = optGroups.filter(g => g.category === cat);
    if (!rows.length) return '';
    return '<div class="opt-head"><span>' + title + '</span><span class="meta">' + rows.length + ' apps</span></div>' +
      '<p class="hint" style="margin-top:-4px">' + sub + '</p>' +
      rows.map(g => {
        const key = g.name.toLowerCase();
        const sel = optSelected.has(key);
        const frozen = (g.suspendedPids || []).length > 0;
        const throttled = (g.throttledPids || []).length > 0;
        return '<div class="opt-row ' + cat + '">' +
          '<button class="opt-check ' + (sel ? 'on' : '') + (cat === 'protected' ? ' disabled' : '') + '"' +
            (cat === 'protected' ? ' disabled' : ' data-opt-check="' + esc(key) + '"') + '>✓</button>' +
          '<div class="grow"><div class="opt-name">' + esc(g.name) + (g.count > 1 ? ' <span class="opt-sub">×' + g.count + ' processes</span>' : '') + '</div>' +
          '<div class="opt-sub">' + esc(g.label) + ' · PID ' + g.pids.slice(0, 4).join(', ') + (g.pids.length > 4 ? '…' : '') + '</div></div>' +
          (frozen ? '<span class="paused-pill">⏸ HELD</span>' : '') +
          (throttled ? '<span class="throttled-pill">🍃 THROTTLED</span>' : '') +
          '<span class="cat-pill ' + cat + '">' + cat.toUpperCase() + '</span>' +
          '<div class="opt-stats"><b>' + OPT.fmtMB(g.ramMB) + '</b>' + g.cpuPct + '% CPU</div></div>';
      }).join('');
  }).join('') || '<p class="hint">No processes found.</p>';
  document.querySelectorAll('[data-opt-check]').forEach(b => b.onclick = () => {
    const k = b.dataset.optCheck;
    optSelected.has(k) ? optSelected.delete(k) : optSelected.add(k);
    renderOptProcesses();
  });
  const sel = selectedGroups();
  const ram = sel.reduce((s, g) => s + g.ramMB, 0);
  $('#optSelMeta').textContent = sel.length
    ? sel.length + ' app(s) selected · ' + OPT.fmtMB(ram) + ' RAM in selected apps'
    : 'Select apps above (safe ones are pre-selected)';
  const heldCount = optGroups.reduce((s, g) => s + (g.pausedPids || []).length, 0);
  $('#optResumeAllBtn').hidden = heldCount === 0;
  $('#optResumeAllBtn').textContent = '▶ Restore all held/throttled apps (' + heldCount + ')';
  const totalRam = optGroups.filter(g => g.category !== 'protected').reduce((s, g) => s + g.ramMB, 0);
  $('#optProcMeta').textContent = optGroups.length + ' apps · ' + OPT.fmtMB(totalRam) + ' in background apps';
}

async function refreshOptProcesses(preselectSafe) {
  $('#optProcList').innerHTML = '<p class="hint">Reading running processes…</p>';
  try {
    const r = await withTimeout(bridge.optProcesses(), 45000, 'Background-apps scan');
    optGroups = r.groups || [];
    if (r.state) { autoOptState = r.state; renderAutoOpt(); }
    if (preselectSafe) {
      optSelected = new Set(optGroups.filter(g => g.category === 'safe').map(g => g.name.toLowerCase()));
    } else {
      const names = new Set(optGroups.map(g => g.name.toLowerCase()));
      optSelected = new Set([...optSelected].filter(k => names.has(k)));
    }
    renderOptProcesses();
  } catch (e) {
    $('#optProcList').innerHTML = '<p class="hint">Could not read processes: ' + esc(e.message) + '</p>';
  }
}

function renderOptTemp() {
  if (!optTempScan) return;
  const byId = Object.fromEntries(optTempScan.map(t => [t.id, t]));
  $('#optTempList').innerHTML = OPT.TEMP_CATEGORIES.map(cat => {
    const s = byId[cat.id] || { sizeMB: 0, files: 0, available: false };
    const sel = optTempSelected.has(cat.id);
    return '<div class="opt-row">' +
      '<button class="opt-check ' + (sel ? 'on' : '') + '" data-temp-check="' + cat.id + '">✓</button>' +
      '<div class="grow"><div class="opt-name">' + cat.icon + ' ' + esc(cat.label) + (cat.defaultOn ? '' : ' <span class="opt-sub">(off by default)</span>') + '</div>' +
      '<div class="opt-sub">' + esc(cat.note) + '</div></div>' +
      '<div class="opt-stats"><b>' + (s.available ? OPT.fmtMB(s.sizeMB) : 'Not found') + '</b>' +
        (s.available ? s.files.toLocaleString() + ' files' + (s.capped ? ' (capped)' : '') : '') + '</div></div>';
  }).join('');
  document.querySelectorAll('[data-temp-check]').forEach(b => b.onclick = () => {
    const id = b.dataset.tempCheck;
    optTempSelected.has(id) ? optTempSelected.delete(id) : optTempSelected.add(id);
    renderOptTemp();
  });
  const total = [...optTempSelected].reduce((sum, id) => sum + ((byId[id] || {}).sizeMB || 0), 0);
  const btn = $('#optCleanBtn');
  btn.disabled = optTempSelected.size === 0 || total === 0;
  btn.textContent = '🧹 Clean selected' + (total ? ' (' + OPT.fmtMB(total) + ')' : '');
}

async function scanOptTemp() {
  const btn = $('#optScanTempBtn');
  btn.disabled = true; btn.textContent = '🔍 Scanning…';
  $('#optTempList').innerHTML = '<p class="hint">Measuring temp files and caches (nothing is deleted)…</p>';
  try {
    optTempScan = await withTimeout(bridge.optScanTemp(), 120000, 'Temp scan');
    if (!optTempSelected.size) {
      optTempSelected = new Set(OPT.TEMP_CATEGORIES.filter(c => c.defaultOn).map(c => c.id));
    }
    renderOptTemp();
  } catch (e) {
    $('#optTempList').innerHTML = '<p class="hint">Scan failed: ' + esc(e.message) + '</p>';
  }
  btn.disabled = false; btn.textContent = '🔍 Scan sizes';
}

async function cleanOptTemp(ids) {
  const results = await withTimeout(bridge.optCleanTemp(ids), 180000, 'Temp cleanup');
  const freed = results.reduce((s, r) => s + (r.freedMB || 0), 0);
  const deleted = results.reduce((s, r) => s + (r.deleted || 0), 0);
  const skipped = results.reduce((s, r) => s + (r.skipped || 0), 0);
  return { results, freed, deleted, skipped };
}

async function renderQuickWins() {
  try {
    const q = await bridge.optQuickWins();
    $('#optQuickWins').innerHTML =
      '<div class="opt-row"><div class="grow"><div class="opt-name">🎮 Windows Game Mode</div>' +
        '<div class="opt-sub">Tells Windows to prioritize your game and hold back updates/notifications.</div></div>' +
        '<button class="toggle ' + (q.gameMode ? 'on' : '') + '" id="qwGameMode" aria-label="Game Mode"></button></div>' +
      '<div class="opt-row"><div class="grow"><div class="opt-name">🔋 High Performance power plan</div>' +
        '<div class="opt-sub">' + (q.highPerformance
          ? 'Active now.' + (q.prevPowerPlan ? ' Your previous plan is saved — turn off to restore it.' : '')
          : 'Prevents CPU throttling while gaming. Your current plan is saved and restored when you turn this off.') + '</div></div>' +
        '<button class="toggle ' + (q.highPerformance ? 'on' : '') + '" id="qwPower" aria-label="High Performance"></button></div>' +
      '';
    $('#qwGameMode').onclick = async () => {
      const r = await bridge.optSetGameMode(!q.gameMode);
      toast(r.ok ? 'Game Mode ' + (!q.gameMode ? 'ON 🎮' : 'OFF') : 'Could not change Game Mode.');
      renderQuickWins();
    };
    $('#qwPower').onclick = async () => {
      const r = await bridge.optSetPowerPlan(!q.highPerformance);
      toast(r.ok ? (!q.highPerformance ? 'High Performance plan active 🔋' : 'Previous power plan restored ✓')
                 : (r.error || 'Could not change power plan.'));
      renderQuickWins();
    };
  } catch (e) {
    $('#optQuickWins').innerHTML = '<p class="hint">Quick wins unavailable: ' + esc(e.message) + '</p>';
  }
}

async function loadOptimize() {
  if (!optLoaded) {
    optLoaded = true;
    renderQuickWins();
  }
}

/** Optimize & Play: throttle selected safe apps (+ optional quick temp clean), launch, auto-restore on exit. */
async function optimizeAndPlay(game) {
  if (!optGroups.length) await refreshOptProcesses(true);
  const safeSel = selectedGroups().filter(g => g.category === 'safe');
  const heldPids = safeSel.flatMap(g => g.pids).filter(pid =>
    !(safeSel.some(g => (g.pausedPids || []).includes(pid))));
  const ok = await confirmModal('🚀 Optimize & Play — ' + game.name,
    (heldPids.length
      ? '<p>These background apps will be <b>throttled (Efficiency Mode)</b> while you play — ' +
        '<b>nothing is frozen or disabled</b> — and <b>restored to full speed when the game closes</b>:</p>' +
        '<p>' + safeSel.map(g => '🍃 ' + esc(g.name) + ' (' + OPT.fmtMB(g.ramMB) + ')').join('<br>') + '</p>'
      : '<p>No safe background apps are selected in Optimize PC, so nothing will be throttled. You can select apps there first.</p>') +
    '<label style="display:flex;gap:10px;align-items:center;margin-top:12px;cursor:pointer">' +
    '<input type="checkbox" id="opQuickClean" checked style="width:18px;height:18px"> Also quick-clean user temp + shader cache first</label>' +
    '<p class="hint">👆 Throttled apps stay responsive: click one and it opens instantly at full speed. Everything is restored when the game closes. System/Search processes are never touched.</p>',
    'Optimize & Play');
  if (!ok) return;
  const quickClean = $('#opQuickClean') ? $('#opQuickClean').checked : false;
  if (quickClean) {
    const r = await cleanOptTemp(['user-temp', 'shader-cache']);
    toast('Quick clean freed ' + OPT.fmtMB(r.freed) + ' 🧹');
    if (optTempScan) scanOptTemp();
  }
  if (heldPids.length) {
    const r = await bridge.optThrottle(heldPids, game.id);
    toast(r.ok ? 'Throttled ' + r.throttled.length + ' background process(es) 🍃 (' +
        (r.method === 'efficiency-mode' ? 'Efficiency Mode' : 'priority only') +
        ') — they stay responsive; all restored when the game closes.'
               : (r.error || 'Could not throttle apps.'));
    refreshOptProcesses(false);
  }
  launch(game.id);
}


/* ---------- Auto Optimize (gentle throttle + wake-on-click) ---------- */
let autoOptState = { autoOptimize: false, heldCount: 0, throttledCount: 0, suspendedCount: 0, heldApps: [], previousHeld: [] };
function renderAutoOpt() {
  const on = autoOptState.autoOptimize && autoOptState.heldCount > 0;
  const pill = $('#autoOptPill'), meta = $('#autoOptMeta');
  const btn = $('#autoOptBtn'), stop = $('#autoOptStopBtn'), lib = $('#autoOptBtnLib');
  if (pill) {
    pill.hidden = !on;
    pill.textContent = on
      ? '● Auto Optimize ON · ' + (autoOptState.throttledCount || autoOptState.heldCount) +
        ' process(es) throttled (' + autoOptState.heldApps.join(', ') +
        ') · nothing frozen — click any app, it opens instantly'
      : '';
  }
  if (meta) meta.textContent = on ? 'Throttled apps stay responsive and return to full speed when clicked.' : '';
  if (btn) btn.textContent = on ? '🚀 Auto Optimize (throttling ' + autoOptState.heldCount + ')' : '🚀 Auto Optimize';
  if (stop) stop.hidden = !on && autoOptState.heldCount === 0;
  if (lib) lib.textContent = on ? '🚀 Auto Optimize ON · ' + autoOptState.heldCount + ' throttled' : '🚀 Auto Optimize';
}
async function refreshAutoOpt() {
  try { autoOptState = await bridge.optState(); renderAutoOpt(); } catch {}
}
async function autoOptimizeStartUI() {
  toast('🚀 Auto Optimize: scanning background apps…');
  const r = await withTimeout(bridge.optAutoStart(), 90000, 'Auto Optimize');
  if (r && r.ok === false && r.error) { toast('⚠️ Auto Optimize: ' + r.error); return; }
  autoOptState = r; renderAutoOpt();
  if (optGroups.length) await refreshOptProcesses(false);
  toast(r.heldCount
    ? '🚀 Auto Optimize ON — ' + r.heldCount + ' process(es) throttled (' + r.heldApps.join(', ') +
      (r.method === 'priority-only' ? '; priority only on this PC' : '; Efficiency Mode') +
      '). Nothing is frozen — click any app and it opens instantly at full speed.'
    : 'Auto Optimize: no safe background apps found to throttle. System apps are protected.', 6500);
}
async function autoOptimizeStopUI() {
  const r = await withTimeout(bridge.optAutoStop(), 90000, 'Stop Auto Optimize');
  autoOptState = r; renderAutoOpt();
  if (optGroups.length) await refreshOptProcesses(false);
  toast('▶ Auto Optimize OFF — all apps restored to full speed (' + (r.resumed || []).length + ').');
}
if (bridge.onAppWoken) bridge.onAppWoken(async d => {
  toast('▶ ' + d.name + ' back to full speed — you opened it.', 4500);
  await refreshAutoOpt();
  if (optGroups.length) refreshOptProcesses(false);
});
if (bridge.onOptState) bridge.onOptState(state => { autoOptState = state; renderAutoOpt(); });

/* ---------- Settings ---------- */
function renderSettings() {
  const folders = store.settings.scanFolders || [];
  $('#scanFolders').innerHTML = folders.length
    ? folders.map((f, i) => '<div class="folder-row"><span>' + esc(f) + '</span><button class="neu-btn small danger" data-del-folder="' + i + '">Remove</button></div>').join('')
    : '<p class="hint">No extra folders yet.</p>';
  document.querySelectorAll('[data-del-folder]').forEach(b => b.onclick = async () => {
    store.settings.scanFolders.splice(Number(b.dataset.delFolder), 1);
    await persist(); renderSettings();
  });
  const ignored = Array.isArray(store.ignoredGames) ? store.ignoredGames : [];
  $('#ignoredGames').innerHTML = ignored.length
    ? ignored.map((g, i) => '<div class="folder-row"><span>' + esc(g.name) + ' <span class="meta">· ' + esc(g.platform || 'PC') + '</span></span>' +
        '<button class="neu-btn small" data-restore-ignored="' + i + '">Restore</button></div>').join('')
    : '<p class="hint">No removed games.</p>';
  document.querySelectorAll('[data-restore-ignored]').forEach(b => b.onclick = async () => {
    const [entry] = store.ignoredGames.splice(Number(b.dataset.restoreIgnored), 1);
    await persist(); renderSettings();
    toast('Restored "' + entry.name + '" — scanning to add it back…');
    scanGamesUI();
  });
}
function applyTheme(theme) {
  document.body.classList.toggle('dark', theme === 'dark');
  $('#themeToggle').textContent = theme === 'dark' ? '☀️ Light mode' : '🌙 Dark mode';
  store.settings.theme = theme;
}

/* ---------- Wire up ---------- */
document.querySelectorAll('.nav-btn').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('.nav-btn').forEach(x => x.classList.toggle('active', x === b));
  ['library', 'mypc', 'optimize', 'settings'].forEach(v => $('#view-' + v).hidden = v !== b.dataset.view);
  if (b.dataset.view === 'settings') renderSettings();
  if (b.dataset.view === 'optimize') loadOptimize();
}));
['search', 'platformFilter', 'genreFilter', 'sortBy'].forEach(id =>
  $('#' + id).addEventListener('input', renderLibrary));
$('#addBtn').addEventListener('click', () => gameForm(null));
function removedGamesNote(removed) {
  if (!Array.isArray(removed) || !removed.length) return '';
  return ' Removed ' + removed.length + ' game(s) no longer on your PC: ' +
    removed.map(g => g.name).join(', ') + '.';
}
async function scanGamesUI() {
  const btn = $('#scanBtn');
  if (btn.disabled) return;
  btn.disabled = true; btn.textContent = '⟳ Scanning your PC…';
  $('#libraryMeta').textContent = 'Scanning your PC for installed games (Steam, Epic, GOG, Xbox, common folders)…';
  try {
    const r = await withTimeout(bridge.scanGames(), 90000, 'Game scan');
    store.games = r.games; recCache = {};
    renderLibrary();
    const removedNote = removedGamesNote(r.removedGames);
    toast((r.found
      ? 'Scan complete: ' + r.found + ' game(s) found on your PC, ' + r.added + ' new.'
      : 'Scan complete: no games found. Use “Add game” to browse to a game .exe yourself.') + removedNote,
      removedNote ? 7000 : 5500);
  } catch (e) { renderLibrary(); toast('⚠️ Scan failed: ' + e.message, 6000); }
  finally { btn.disabled = false; btn.textContent = '⟳ Scan for games'; }
}
$('#scanBtn').addEventListener('click', scanGamesUI);
$('#rescanBtn').addEventListener('click', busy($('#rescanBtn'), '⟳ Scanning…', async () => {
  specs = await withTimeout(bridge.getSpecs(), 30000, 'Specs scan');
  recCache = {}; renderSpecs(); renderLibrary(); toast('PC specs rescanned ✓');
}));
$('#themeToggle').addEventListener('click', async () => {
  applyTheme(store.settings.theme === 'dark' ? 'light' : 'dark'); await persist();
});
document.querySelectorAll('[data-theme-set]').forEach(b => b.addEventListener('click', async () => {
  applyTheme(b.dataset.themeSet); await persist();
}));
$('#addFolderBtn').addEventListener('click', async () => {
  const p = await bridge.pickFolder();
  if (p) { store.settings.scanFolders = [...(store.settings.scanFolders || []), p]; await persist(); renderSettings(); }
});
$('#resetBtn').addEventListener('click', async () => {
  if (!confirm('Reset the library? All games, favorites, playtime and removed-games list will be cleared.')) return;
  store.games = []; store.ignoredGames = []; await persist(); renderLibrary(); renderSettings(); toast('Library reset.');
});
/* Optimize PC buttons */
$('#optRefreshBtn').addEventListener('click', busy($('#optRefreshBtn'), '⟳ Scanning…', async () => { await refreshOptProcesses(!optGroups.length); renderQuickWins(); }));
$('#optPauseBtn').addEventListener('click', busy($('#optPauseBtn'), '⏳ Working…', async () => {
  const pids = selectedPids();
  if (!pids.length) { toast('Select at least one app to pause.'); return; }
  const r = await withTimeout(bridge.optPause(pids, null), 60000, 'Pause');
  toast(r.ok ? '⏸ Held (frozen) ' + r.paused.length + ' process(es). Click any held app to wake it, or Resume.'
             : (r.error || 'Pause failed.'), 5000);
  await refreshOptProcesses(false);
}));
$('#optResumeBtn').addEventListener('click', busy($('#optResumeBtn'), '⏳ Working…', async () => {
  const held = selectedGroups().flatMap(g => g.pausedPids || []);
  if (!held.length) { toast('None of the selected apps are held/throttled.'); return; }
  const r = await withTimeout(bridge.optResume(held), 60000, 'Resume');
  toast(r.ok ? '▶ Resumed ' + r.resumed.length + ' process(es).' : (r.error || 'Resume failed.'));
  await refreshOptProcesses(false);
}));
$('#optResumeAllBtn').addEventListener('click', busy($('#optResumeAllBtn'), '⏳ Working…', async () => {
  const r = await withTimeout(bridge.optResumeAll(), 60000, 'Resume all');
  toast(r.ok ? '▶ All held/throttled apps restored (' + r.resumed.length + ').' : (r.error || 'Nothing held.'));
  await refreshOptProcesses(false);
}));
$('#optCloseBtn').addEventListener('click', busy($('#optCloseBtn'), '⏳ Working…', async () => {
  const sel = selectedGroups();
  if (!sel.length) { toast('Select at least one app to close.'); return; }
  const ok = await confirmModal('Close selected apps?',
    '<p>These apps will be asked to close gracefully (unsaved work may prompt to save):</p><p>' +
    sel.map(g => '✕ ' + esc(g.name)).join('<br>') + '</p>' +
    '<p class="hint">Tip: Pause (hold) is safer — nothing is closed and apps resume exactly where they were.</p>',
    'Close apps');
  if (!ok) return;
  const r = await withTimeout(bridge.optClose(selectedPids()), 60000, 'Close apps');
  toast('Closed ' + (r.closed || []).length + ' process(es)' +
    ((r.failed || []).length ? ' · ' + r.failed.length + ' refused (may need saving first)' : '') + '.', 5000);
  await refreshOptProcesses(false);
}));
$('#autoOptBtn').addEventListener('click', busy($('#autoOptBtn'), '🚀 Optimizing…', autoOptimizeStartUI));
$('#autoOptBtnLib').addEventListener('click', busy($('#autoOptBtnLib'), '🚀 Optimizing…', autoOptimizeStartUI));
$('#autoOptStopBtn').addEventListener('click', busy($('#autoOptStopBtn'), '⏳ Resuming…', autoOptimizeStopUI));
$('#optScanTempBtn').addEventListener('click', busy($('#optScanTempBtn'), '🔍 Scanning…', scanOptTemp));
$('#optCleanBtn').addEventListener('click', async () => {
  if (!optTempScan || !optTempSelected.size) return;
  const byId = Object.fromEntries(optTempScan.map(t => [t.id, t]));
  const ids = [...optTempSelected];
  const total = ids.reduce((s, id) => s + ((byId[id] || {}).sizeMB || 0), 0);
  const labels = ids.map(id => {
    const cat = OPT.tempCategory(id);
    return (cat ? cat.icon + ' ' + cat.label : id) + ' — ' + OPT.fmtMB((byId[id] || {}).sizeMB || 0);
  });
  const ok = await confirmModal('Clean temp & cache?',
    '<p>The following will be permanently deleted (contents only, locked files skipped):</p><p>' +
    labels.map(esc).join('<br>') + '</p><p><b>Total: ' + OPT.fmtMB(total) + '</b></p>' +
    (ids.includes('recycle-bin') ? '<p class="warn">♻️ Recycle Bin will be emptied permanently.</p>' : ''),
    'Clean now');
  if (!ok) return;
  const btn = $('#optCleanBtn');
  btn.disabled = true; btn.textContent = '🧹 Cleaning…';
  const r = await cleanOptTemp(ids);
  toast('🧹 Freed ' + OPT.fmtMB(r.freed) + ' · ' + r.deleted.toLocaleString() + ' files deleted' +
    (r.skipped ? ' · ' + r.skipped.toLocaleString() + ' skipped (in use / needs admin)' : '') + '.', 6500);
  await scanOptTemp();
});
$('#modalOverlay').addEventListener('click', e => { if (e.target.id === 'modalOverlay') e.target.hidden = true; });
if (bridge.onGameClosed) bridge.onGameClosed(async d => {
  runningIds.delete(d.id);
  store = await bridge.loadStore(); delete store.removedGames;
  if (!Array.isArray(store.ignoredGames)) store.ignoredGames = [];
  renderLibrary();
  const g = store.games.find(x => x.id === d.id);
  if (g) toast(g.name + ' closed · total ' + fmtPlaytime(g.playtimeMin));
});

(async function init() {
  // UI is already bound above. Each startup step is isolated with a timeout:
  // if specs or scan fail/hang, the app stays fully usable and says so.
  renderLibrary(); renderSpecs(); renderSettings();
  try {
    store = await withTimeout(bridge.loadStore(), 10000, 'Loading library');
    if (!store || !Array.isArray(store.games)) store = { games: [], ignoredGames: [], settings: { theme: 'light', scanFolders: [] } };
    if (!store.settings) store.settings = { theme: 'light', scanFolders: [] };
    if (!Array.isArray(store.ignoredGames)) store.ignoredGames = [];
    const removedOnLaunch = store.removedGames; delete store.removedGames;
    if (removedOnLaunch && removedOnLaunch.length) {
      setTimeout(() => toast('🗑' + removedGamesNote(removedOnLaunch), 7000), 600);
    }
    applyTheme(store.settings.theme || 'light');
    // Backfill banner art for games saved before banners existed.
    let artChanged = false;
    for (const g of store.games) {
      const art = window.GLBanners.deriveArt(g);
      if (!g.appid && art.appid) { g.appid = art.appid; artChanged = true; }
      if (!g.cover && art.cover) { g.cover = art.cover; artChanged = true; }
      if (!g.banner && art.banner) { g.banner = art.banner; artChanged = true; }
    }
    if (artChanged) persist();
    renderLibrary(); renderSettings();
    await refreshAutoOpt();
    if (autoOptState.previousHeld && autoOptState.previousHeld.length) {
      const names = [...new Set(autoOptState.previousHeld.map(h => h.name))].join(', ');
      const ok = await confirmModal('Held apps from last session',
        '<p>These apps were held/throttled when TOFI Launcher last closed and may still be paused or throttled:</p>' +
        '<p>⏸ ' + esc(names) + '</p><p>Restore them to full speed now? (Verified by process name first.)</p>',
        '▶ Restore them');
      if (ok) {
        const r = await bridge.optResumePrevious();
        autoOptState = r; renderAutoOpt();
        toast('▶ Restored ' + (r.resumed || []).length + ' held/throttled process(es) from last session.');
      } else {
        autoOptState = await bridge.optDismissPrevious(); renderAutoOpt();
      }
    }
  } catch (e) { toast('⚠️ Could not load your library: ' + e.message, 6000); }
  $('#libraryMeta').textContent = 'Scanning your PC specs…';
  try {
    specs = await withTimeout(bridge.getSpecs(), 30000, 'Specs scan');
    recCache = {}; renderSpecs(); renderLibrary();
  } catch (e) {
    $('#libraryMeta').textContent = '';
    renderSpecs();
    toast('⚠️ Specs scan failed: ' + e.message + ' Press Rescan in My PC to retry.', 7000);
  }
  try { runningIds = new Set(await withTimeout(bridge.runningGames(), 5000, 'Running check')); renderLibrary(); } catch {}
  // First launch (empty library): automatically scan the PC for installed games.
  if (!store.games.length) scanGamesUI();
})();
