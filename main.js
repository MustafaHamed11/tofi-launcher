const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile, spawn } = require('child_process');
const engine = require('./src/engine');
const parsers = require('./src/parsers');
const optimize = require('./src/optimize');
const banners = require('./src/banners');
const library = require('./src/library');

const isWin = process.platform === 'win32';
app.setName('TOFI Launcher');
let win = null;
const running = new Map(); // gameId -> {pid, exeName, startedAt}
const pausedApps = new Map(); // pid -> {name, pausedAt, viaGameId, auto, mode:'suspended'|'throttled', prevPriority, eco, wasThrottled}
let autoOptimize = false;      // Auto Optimize mode on/off
let previousHeld = [];         // held apps from a previous launcher session (offer resume)
let fgWatcher = null;          // persistent PowerShell foreground-window watcher
let lastForegroundKey = '';

function storePath() { return path.join(app.getPath('userData'), 'library.json'); }
function loadStore() {
  try { return JSON.parse(fs.readFileSync(storePath(), 'utf8')); }
  catch { return { games: [], settings: { theme: 'light', scanFolders: [] } }; }
}
function saveStore(s) { fs.mkdirSync(path.dirname(storePath()), { recursive: true }); fs.writeFileSync(storePath(), JSON.stringify(s, null, 2)); }

/** Deleted/uninstalled games disappear: validate every game's files on
    disk. Games on a disconnected drive are kept + flagged driveOffline
    (Play disabled) instead of being deleted. Returns removed list. */
function pruneStore(store) {
  if (!store || !Array.isArray(store.games)) return [];
  const { games, removed } = library.pruneLibrary(store.games, p => fs.existsSync(p));
  store.games = games;
  if (!Array.isArray(store.ignoredGames)) store.ignoredGames = [];
  return removed;
}

function run(cmd, args, timeout = 15000) {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? '' : String(stdout || ''));
    });
  });
}

/* ---------------- Specs ---------------- */
async function getSpecs() {
  const cpus = os.cpus();
  const specs = {
    cpu: cpus[0] ? cpus[0].model.trim() : 'Unknown CPU',
    cpuCores: cpus.length,
    ramGB: Math.round(os.totalmem() / 1073741824),
    os: os.type() + ' ' + os.release(),
    gpu: null, vramGB: null, width: null, height: null, refreshHz: null,
    storage: [],
  };
  if (isWin) {
    const ps = [
      "$ErrorActionPreference='SilentlyContinue';",
      "$g=Get-CimInstance Win32_VideoController | Sort-Object AdapterRAM -Descending | Select-Object -First 1;",
      "$m=Get-CimInstance Win32_VideoController | Select-Object -First 1;",
      "$d=Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,Size,FreeSpace;",
      "$o=Get-CimInstance Win32_OperatingSystem;",
      "[pscustomobject]@{gpu=$g.Name;vram=$g.AdapterRAM;width=$g.CurrentHorizontalResolution;height=$g.CurrentVerticalResolution;refresh=$g.CurrentRefreshRate;os=$o.Caption+' build '+$o.BuildNumber;drives=@($d)} | ConvertTo-Json -Depth 4",
    ].join(' ');
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 12000);
    try {
      const j = JSON.parse(out);
      specs.gpu = j.gpu || null;
      // AdapterRAM is uint32 and caps ~4GB on some drivers; use known VRAM table fallback
      specs.vramGB = j.vram ? Math.round(j.vram / 1073741824) : null;
      const knownVram = [[/rtx\s*5070/i, 12], [/rtx\s*5080/i, 16], [/rtx\s*5090/i, 32], [/rtx\s*5060/i, 8],
        [/rtx\s*4090/i, 24], [/rtx\s*4080/i, 16], [/rtx\s*4070/i, 12], [/rtx\s*4060/i, 8], [/rtx\s*3060/i, 12],
        [/rx\s*7900\s*xtx/i, 24], [/rx\s*7800/i, 16], [/rx\s*7600/i, 8]];
      for (const [re, gb] of knownVram) if (specs.gpu && re.test(specs.gpu)) { specs.vramGB = gb; break; }
      specs.width = j.width || null; specs.height = j.height || null;
      specs.refreshHz = j.refresh || null;
      if (j.os) specs.os = j.os;
      specs.storage = (Array.isArray(j.drives) ? j.drives : [j.drives]).filter(Boolean).map(d => ({
        drive: d.DeviceID, totalGB: Math.round(d.Size / 1073741824), freeGB: Math.round(d.FreeSpace / 1073741824),
      }));
    } catch { /* fall through with partial specs */ }
  } else {
    try {
      const st = fs.statfsSync('/');
      specs.storage = [{ drive: '/', totalGB: Math.round(st.blocks * st.bsize / 1073741824), freeGB: Math.round(st.bavail * st.bsize / 1073741824) }];
    } catch {}
  }
  if (!specs.gpu) { specs.gpu = 'Unknown GPU'; specs.vramGB = specs.vramGB || 8; }
  if (!specs.width) { specs.width = 1920; specs.height = 1080; specs.refreshHz = specs.refreshHz || 60; }
  return specs;
}

/* ---------------- Scanning ---------------- */
async function regQuery(key, value) {
  if (!isWin) return '';
  const args = ['query', key]; if (value) args.push('/v', value);
  return run('reg.exe', args, 8000);
}
function regValue(out, name) {
  const m = out.match(new RegExp(name + '\\s+REG_\\w+\\s+(.+)', 'i'));
  return m ? m[1].trim() : null;
}
function safeReaddir(p) { try { return fs.readdirSync(p, { withFileTypes: true }); } catch { return []; } }
const tick = () => new Promise(r => setImmediate(r)); // keep main process responsive during scans
async function findExe(dir, depth = 1) {
  const skip = /unins|setup|crash|redist|vcredist|dxsetup|easyanticheat|battleye/i;
  let best = null, seen = 0;
  const walk = async (d, dep) => {
    for (const e of safeReaddir(d)) {
      if (++seen > 3000) return; // cap: never crawl huge trees
      if (seen % 200 === 0) await tick();
      if (e.isFile() && /\.exe$/i.test(e.name) && !skip.test(e.name)) {
        const full = path.join(d, e.name);
        try { const sz = fs.statSync(full).size; if (!best || sz > best.size) best = { path: full, size: sz }; } catch {}
      } else if (e.isDirectory() && dep > 0 && !/^(redist|_commonredist|support)$/i.test(e.name)) {
        await walk(path.join(d, e.name), dep - 1);
      }
    }
  };
  await walk(dir, depth);
  return best ? best.path : null;
}
function dirSizeGB(dir) {
  // shallow best-effort, capped
  let total = 0, count = 0;
  const walk = d => {
    for (const e of safeReaddir(d)) {
      if (count > 4000) return;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else { count++; try { total += fs.statSync(full).size; } catch {} }
    }
  };
  walk(dir);
  return Math.round(total / 107374182.4) / 10;
}
function mkGame(name, platform, exePath, installPath, sizeGB, appid) {
  const db = engine.findGame(name);
  const art = banners.deriveArt({ name, appid: appid || null });
  return {
    id: Buffer.from((exePath || name).toLowerCase()).toString('base64url').slice(0, 24),
    name, platform, exePath: exePath || null, installPath: installPath || null,
    sizeGB: sizeGB != null ? sizeGB : null, genre: db ? db.genre : 'Unknown',
    appid: art.appid, cover: art.cover, banner: art.banner,
    favorite: false, lastPlayed: null, playtimeMin: 0, addedAt: Date.now(),
  };
}

/** Local Steam librarycache art for an appid, across known layouts.
    Newer Steam: appcache/librarycache/<appid>/<hash>/library_600x900.jpg
    Older/other: steamapps/librarycache/<appid>/header.jpg etc. */
function steamLocalArt(steamPath, libs, appid) {
  if (!appid) return { cover: null, banner: null };
  const roots = [
    path.join(steamPath, 'appcache', 'librarycache', String(appid)),
    ...libs.map(lib => path.join(lib, 'steamapps', 'librarycache', String(appid))),
    path.join(steamPath, 'steamapps', 'librarycache', String(appid)),
  ];
  const dirs = [];
  for (const r of roots) {
    dirs.push(r);
    for (const e of safeReaddir(r)) if (e.isDirectory()) dirs.push(path.join(r, e.name));
  }
  const pick = names => {
    for (const d of dirs) for (const n of names) {
      const f = path.join(d, n);
      if (fs.existsSync(f)) return f;
    }
    return null;
  };
  return {
    cover: pick(['library_600x900.jpg', 'library_600x900.png']), // portrait only — wide art goes to banner
    banner: pick(['header.jpg', 'capsule_616x353.jpg', 'library_hero.jpg', 'library_600x900.jpg']),
  };
}

async function scanGames(extraFolders) {
  const found = [];
  if (!isWin) return found;
  // Steam
  try {
    const steamPath = regValue(await regQuery('HKCU\\Software\\Valve\\Steam', 'SteamPath'), 'SteamPath')
      || 'C:\\Program Files (x86)\\Steam';
    let libs = [steamPath];
    const vdf = path.join(steamPath, 'steamapps', 'libraryfolders.vdf');
    if (fs.existsSync(vdf)) libs = [...new Set([...libs, ...parsers.steamLibraries(fs.readFileSync(vdf, 'utf8'))])];
    for (const lib of libs) {
      const appsDir = path.join(lib, 'steamapps');
      for (const e of safeReaddir(appsDir)) {
        if (!/^appmanifest_\d+\.acf$/i.test(e.name)) continue;
        try {
          const man = parsers.parseAppManifest(fs.readFileSync(path.join(appsDir, e.name), 'utf8'));
          if (!man.name || /redistributable|proton|runtime/i.test(man.name)) continue;
          const install = path.join(appsDir, 'common', man.installdir || '');
          const appid = banners.isValidAppid(man.appid);
          const local = steamLocalArt(steamPath, libs, appid);
          const g = mkGame(man.name, 'Steam', await findExe(install, 1), install,
            man.sizeBytes ? Math.round(man.sizeBytes / 107374182.4) / 10 : null, appid);
          // Local cache art wins over CDN (works offline); CDN stays the fallback.
          if (local.cover) g.cover = local.cover;
          if (local.banner) g.banner = local.banner;
          found.push(g);
        } catch {}
      }
    }
  } catch {}
  // Epic
  try {
    const manDir = 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests';
    for (const e of safeReaddir(manDir)) {
      if (!e.name.endsWith('.item')) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(manDir, e.name), 'utf8'));
        if (!j.DisplayName || !j.InstallLocation) continue;
        const exe = j.LaunchExecutable ? path.join(j.InstallLocation, j.LaunchExecutable) : await findExe(j.InstallLocation, 1);
        found.push(mkGame(j.DisplayName, 'Epic Games', exe, j.InstallLocation,
          j.InstallSize ? Math.round(j.InstallSize / 107374182.4) / 10 : null));
      } catch {}
    }
  } catch {}
  // GOG
  try {
    const out = await regQuery('HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games');
    const subkeys = out.split(/\r?\n/).map(s => s.trim()).filter(s => /GOG\.com\\Games\\/i.test(s));
    for (const key of subkeys) {
      const detail = await regQuery(key);
      const name = regValue(detail, 'gameName');
      const exe = regValue(detail, 'exe');
      const dir = regValue(detail, 'path');
      if (name) found.push(mkGame(name, 'GOG', exe && dir ? path.join(dir, exe) : await findExe(dir || '', 1), dir, null));
    }
  } catch {}
  // Xbox + common folders (shallow)
  const folderRoots = [
    { root: 'C:\\XboxGames', platform: 'Xbox' },
    { root: 'C:\\Games', platform: 'PC' },
    { root: 'D:\\Games', platform: 'PC' },
    { root: 'E:\\Games', platform: 'PC' },
    ...(extraFolders || []).map(root => ({ root, platform: 'PC' })),
  ];
  const scanDeadline = Date.now() + 60000; // hard budget: scan always finishes
  for (const { root, platform } of folderRoots) {
    for (const e of safeReaddir(root)) {
      if (Date.now() > scanDeadline) break;
      if (!e.isDirectory()) continue;
      const dir = path.join(root, e.name);
      const exe = await findExe(dir, 1);
      if (exe) found.push(mkGame(e.name.replace(/[._]/g, ' '), platform, exe, dir, null));
      await tick();
    }
  }
  // dedupe by exe path / name
  const seen = new Set(); const out = [];
  for (const g of found) {
    const k = (g.exePath || g.name).toLowerCase();
    if (seen.has(k)) continue; seen.add(k); out.push(g);
  }
  return out;
}


/** Backfill Steam appid/art for games saved before appid capture existed.
    Matches manifests by install folder or exact name. Cheap: manifests only. */
async function backfillSteamAppids(store) {
  if (!isWin || !store || !Array.isArray(store.games)) return false;
  const missing = store.games.filter(g => !g.appid && (g.platform === 'Steam' || !banners.appidForName(g.name)));
  if (!missing.length) return false;
  try {
    const steamPath = regValue(await regQuery('HKCU\\Software\\Valve\\Steam', 'SteamPath'), 'SteamPath')
      || 'C:\\Program Files (x86)\\Steam';
    let libs = [steamPath];
    const vdf = path.join(steamPath, 'steamapps', 'libraryfolders.vdf');
    if (fs.existsSync(vdf)) libs = [...new Set([...libs, ...parsers.steamLibraries(fs.readFileSync(vdf, 'utf8'))])];
    const manifests = [];
    for (const lib of libs) {
      const appsDir = path.join(lib, 'steamapps');
      for (const e of safeReaddir(appsDir)) {
        if (!/^appmanifest_\d+\.acf$/i.test(e.name)) continue;
        try {
          const man = parsers.parseAppManifest(fs.readFileSync(path.join(appsDir, e.name), 'utf8'));
          if (man.appid) manifests.push({ ...man, install: path.join(appsDir, 'common', man.installdir || '') });
        } catch {}
      }
    }
    if (!manifests.length) return false;
    const norm = x => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    let changed = false;
    for (const g of store.games) {
      if (g.appid) continue;
      const gp = String(g.installPath || g.exePath || '').toLowerCase();
      const hit = manifests.find(m =>
        (m.installdir && gp.includes('\\common\\' + m.installdir.toLowerCase())) ||
        norm(m.name) === norm(g.name));
      if (!hit) continue;
      g.appid = banners.isValidAppid(hit.appid);
      const local = steamLocalArt(steamPath, libs, g.appid);
      const art = banners.deriveArt(g);
      // Replace missing/wide-cropped cover with portrait art chain inputs.
      if (!g.cover || banners.isWideArt(g.cover)) g.cover = local.cover || art.cover;
      if (!g.banner || banners.isPortraitArt(g.banner)) g.banner = local.banner || art.banner;
      if (g.platform !== 'Steam' && hit) { /* keep platform label as-is */ }
      changed = true;
    }
    return changed;
  } catch { return false; }
}

/* ---------------- Launch / playtime ---------------- */
function exeName(p) { return p ? path.basename(p) : null; }
async function isProcessRunning(name) {
  if (!isWin || !name) return false;
  const out = await run('tasklist.exe', ['/FI', 'IMAGENAME eq ' + name, '/NH'], 8000);
  return out.toLowerCase().includes(name.toLowerCase());
}
function finishPlay(gameId) {
  const r = running.get(gameId);
  if (!r) return;
  running.delete(gameId);
  // Auto-restore apps throttled/held for this game (Optimize & Play).
  const held = [...pausedApps.entries()].filter(([, v]) => v.viaGameId === gameId).map(([pid]) => pid);
  if (held.length) resumePids(held).catch(() => {});
  const mins = Math.max(1, Math.round((Date.now() - r.startedAt) / 60000));
  const store = loadStore();
  const g = store.games.find(x => x.id === gameId);
  if (g) { g.playtimeMin = (g.playtimeMin || 0) + mins; g.lastPlayed = Date.now(); saveStore(store); }
  if (win) win.webContents.send('game-closed', { id: gameId, playtimeMin: g ? g.playtimeMin : null });
}
setInterval(async () => {
  for (const [id, r] of [...running]) {
    if (Date.now() - r.startedAt < 20000) continue; // give launchers time to spawn the game
    if (r.childExited && !(await isProcessRunning(r.exeName))) finishPlay(id);
    else if (!r.childPid && !(await isProcessRunning(r.exeName))) finishPlay(id);
  }
}, 10000);

/* ---------------- Config apply ---------------- */
function expandEnv(p) {
  return p.replace(/%([^%]+)%/g, (_, k) => process.env[k] || '%' + k + '%');
}
function findConfig(gameName) {
  const db = engine.findGame(gameName);
  if (!db || !db.config || !Object.keys(db.config.keys || {}).length) return null;
  for (const p of db.config.paths) {
    const full = expandEnv(p);
    if (fs.existsSync(full)) return { path: full, config: db.config };
  }
  return { path: null, config: db.config, searched: db.config.paths.map(expandEnv) };
}

/* ---------------- Optimize PC ----------------
   Safety rules: only whitelisted temp locations; protected processes can
   never be paused/closed (re-checked here, not just in the UI); PIDs are
   validated integers before entering any command; no admin elevation. */
async function listProcesses() {
  if (!isWin) return [];
  // Two snapshots 1s apart so CPU% is a real (approx.) measurement.
  const ps = [
    "$ErrorActionPreference='SilentlyContinue';",
    "$a=@{}; Get-Process | ForEach-Object { $a[$_.Id]=[double]$_.CPU };",
    "Start-Sleep -Milliseconds 1000;",
    "$cores=[Environment]::ProcessorCount;",
    "Get-Process | ForEach-Object {",
    "  $cpu=0; if ($a.ContainsKey($_.Id) -and $_.CPU -ne $null) { $cpu=[math]::Max(0,($_.CPU-$a[$_.Id]))/$cores*100 };",
    "  [pscustomobject]@{pid=$_.Id;name=$_.ProcessName;ramMB=[math]::Round($_.WorkingSet64/1MB);cpuPct=[math]::Round($cpu,1)}",
    "} | ConvertTo-Json -Compress",
  ].join(' ');
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 30000);
  try {
    const j = JSON.parse(out);
    return Array.isArray(j) ? j : [j];
  } catch { return []; }
}

function runningGameExeNames() {
  return [...running.values()].map(r => r.exeName).filter(Boolean);
}

/** Re-verify PIDs against a fresh process list; drop protected/own/game PIDs. */
async function filterActionable(pids, knownProcs) {
  const clean = optimize.sanitizePids(pids);
  if (!isWin || !clean.length) return { ok: [], blocked: clean, names: {} };
  const procs = knownProcs || await listProcesses();
  const byPid = new Map(procs.map(p => [Number(p.pid), p]));
  const ok = [], blocked = [], names = {};
  for (const pid of clean) {
    const p = byPid.get(pid);
    if (!p) { blocked.push(pid); continue; } // already gone
    const c = optimize.categorize(p.name, { pid, ownPid: process.pid, runningGameExeNames: runningGameExeNames() });
    if (c.category === 'protected') { blocked.push(pid); continue; }
    ok.push(pid); names[pid] = p.name;
  }
  return { ok, blocked, names };
}

/* Manual Pause (hold) = full freeze via NtSuspendProcess. Auto Optimize
   and Optimize & Play use gentle throttling instead (throttlePids below):
   BelowNormal priority + Efficiency Mode (EcoQoS), apps stay responsive. */
async function pausePids(pids, viaGameId, opts) {
  opts = opts || {};
  // Never stack suspend counts: already-frozen pids are skipped entirely.
  const plan = optimize.planPause(pids, pausedApps);
  const { ok, blocked, names } = await filterActionable(plan.toPause, opts.procs);
  if (!ok.length) return { ok: false, paused: [], blocked, skippedAlreadyHeld: plan.skippedAlreadyHeld,
    error: plan.skippedAlreadyHeld.length ? 'Already held — not paused again (that would stack and block resume).'
      : 'Nothing pausable selected (protected or already closed).' };
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', optimize.suspendScript(ok, false)], 30000);
  const done = out.split(',').map(x => Number(x.trim())).filter(n => ok.includes(n));
  for (const pid of done) {
    const prev = pausedApps.get(pid); // throttled -> frozen upgrade keeps restore info
    pausedApps.set(pid, { name: names[pid] || (prev && prev.name) || '', pausedAt: Date.now(),
      viaGameId: viaGameId || (prev && prev.viaGameId) || null, auto: !!(opts.auto || (prev && prev.auto)),
      mode: 'suspended', wasThrottled: !!(prev && prev.mode === 'throttled'),
      prevPriority: prev ? prev.prevPriority : null, eco: !!(prev && prev.eco) });
  }
  if (done.length) { persistOptState(); startFgWatcher(); notifyOptState(); }
  return { ok: done.length > 0, paused: done, blocked, skippedAlreadyHeld: plan.skippedAlreadyHeld,
    failed: ok.filter(x => !done.includes(x)), names };
}

/** Gentle throttle (Auto Optimize / Optimize & Play): BelowNormal priority
    + Efficiency Mode (EcoQoS). Nothing is frozen or disabled — clicking a
    throttled app opens it instantly and the watcher restores full speed. */
async function throttlePids(pids, viaGameId, opts) {
  opts = opts || {};
  const plan = optimize.planThrottle(pids, pausedApps);
  const { ok, blocked, names } = await filterActionable(plan.toThrottle, opts.procs);
  if (!ok.length) return { ok: false, throttled: [], blocked, skippedAlreadyHeld: plan.skippedAlreadyHeld,
    error: 'Nothing to throttle (protected, already held, or already closed).' };
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', optimize.throttleScript(ok, false)], 30000);
  const done = [], details = {};
  for (const part of out.split(',')) {
    const m = part.trim().match(/^(\d+):(\d+):([01]):([01])$/);
    if (!m || !ok.includes(Number(m[1]))) continue;
    const pid = Number(m[1]);
    details[pid] = { prevPriority: Number(m[2]) || 32, eco: m[3] === '1', priority: m[4] === '1' };
    done.push(pid);
  }
  for (const pid of done) {
    pausedApps.set(pid, { name: names[pid] || '', pausedAt: Date.now(), viaGameId: viaGameId || null,
      auto: !!opts.auto, mode: 'throttled', wasThrottled: false,
      prevPriority: details[pid].prevPriority, eco: details[pid].eco, priorityApplied: details[pid].priority });
  }
  if (done.length) { persistOptState(); startFgWatcher(); notifyOptState(); }
  return { ok: done.length > 0, throttled: done, blocked, skippedAlreadyHeld: plan.skippedAlreadyHeld,
    failed: ok.filter(x => !done.includes(x)), names,
    ecoCount: done.filter(pid => details[pid].eco).length,
    priorityOnlyCount: done.filter(pid => !details[pid].eco && details[pid].priority).length,
    method: done.some(pid => details[pid].eco) ? 'efficiency-mode' : 'priority-only' };
}

/** Restore held apps fully: frozen apps get their suspend count DRAINED
    (resume loop, max 20 — fixes stacked counts from older versions);
    throttled apps get Normal/previous priority + Efficiency Mode off. */
async function resumePids(pids) {
  const clean = optimize.sanitizePids(pids).filter(x => pausedApps.has(x));
  if (!clean.length) return { ok: false, resumed: [], error: 'No held apps to resume.' };
  const suspended = clean.filter(x => pausedApps.get(x).mode !== 'throttled');
  const throttled = clean.filter(x => pausedApps.get(x).mode === 'throttled' || pausedApps.get(x).wasThrottled);
  const resumed = [], resumeCounts = {};
  if (suspended.length && isWin) {
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      optimize.suspendScript(suspended, true)], 30000);
    for (const part of out.split(',')) {
      const m = part.trim().match(/^(\d+):(\d+)$/);
      if (m && suspended.includes(Number(m[1]))) { resumed.push(Number(m[1])); resumeCounts[m[1]] = Number(m[2]); }
    }
  }
  if (throttled.length && isWin) {
    const entries = throttled.map(pid => ({ pid, prevPriority: pausedApps.get(pid).prevPriority || 32 }));
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      optimize.throttleScript(entries, true)], 30000);
    for (const part of out.split(',')) {
      const m = part.trim().match(/^(\d+):([01]):([01])$/);
      if (m && throttled.includes(Number(m[1])) && !resumed.includes(Number(m[1]))) resumed.push(Number(m[1]));
    }
  }
  // Even if a process already exited, it no longer needs holding.
  for (const pid of clean) pausedApps.delete(pid);
  if (!pausedApps.size) { autoOptimize = false; stopFgWatcher(); }
  persistOptState(); notifyOptState();
  return { ok: true, resumed, resumeCounts, gone: clean.filter(x => !resumed.includes(x)) };
}

/** Restore EVERYTHING held/throttled (Stop, Resume All, quit). */
async function restoreAllHeld() {
  if (!pausedApps.size) { autoOptimize = false; stopFgWatcher(); persistOptState(); notifyOptState(); return { ok: true, resumed: [] }; }
  return resumePids([...pausedApps.keys()]);
}

async function closePids(pids) {
  const { ok, blocked, names } = await filterActionable(pids);
  const closed = [], failed = [];
  for (const pid of ok) {
    if (pausedApps.has(pid)) await resumePids([pid]); // restore first: a frozen app can't close gracefully
    const out = await run('taskkill.exe', ['/PID', String(pid)], 10000); // graceful, no /F
    if (/success/i.test(out)) closed.push(pid); else failed.push(pid);
  }
  return { ok: closed.length > 0, closed, failed, blocked, names };
}


/* ---- Wake-on-click + Auto Optimize ----
   Held apps are NOT disabled: a lightweight foreground watcher notices
   when the user clicks / Alt-Tabs to a held app (its window becomes the
   foreground window) and resumes it instantly. The watcher is ONE
   persistent PowerShell process polling user32 every ~700ms, and it only
   runs while at least one app is held. */
function optStatePath() { return path.join(app.getPath('userData'), 'optimize-state.json'); }
function persistOptState() {
  try {
    fs.mkdirSync(path.dirname(optStatePath()), { recursive: true });
    fs.writeFileSync(optStatePath(), JSON.stringify({
      autoOptimize,
      held: [...pausedApps.entries()].map(([pid, v]) => ({ pid, name: v.name, pausedAt: v.pausedAt,
        mode: v.mode || 'suspended', prevPriority: v.prevPriority || null, eco: !!v.eco,
        wasThrottled: !!v.wasThrottled, auto: !!v.auto, viaGameId: v.viaGameId || null })),
      previousHeld,
    }, null, 2));
  } catch {}
}
function loadOptState() {
  try {
    const j = JSON.parse(fs.readFileSync(optStatePath(), 'utf8'));
    const raw = [...(Array.isArray(j.held) ? j.held : []), ...(Array.isArray(j.previousHeld) ? j.previousHeld : [])];
    if (raw.length) {
      // Apps held/throttled by a previous session may still be frozen or
      // throttled. Never blindly trust PIDs: offer restore, verified by name.
      const seen = new Set();
      previousHeld = raw.filter(h => Number.isInteger(Number(h.pid)) && h.name && !seen.has(Number(h.pid)) && seen.add(Number(h.pid)))
        .map(h => ({ pid: Number(h.pid), name: String(h.name),
          mode: h.mode === 'throttled' ? 'throttled' : 'suspended',
          prevPriority: Number(h.prevPriority) || null, eco: !!h.eco, wasThrottled: !!h.wasThrottled }));
    }
  } catch {}
}
function optState() {
  const held = [...pausedApps.entries()].map(([pid, v]) => ({ pid, name: v.name, auto: !!v.auto,
    mode: v.mode || 'suspended', eco: !!v.eco }));
  return {
    autoOptimize, held, heldCount: held.length,
    throttledCount: held.filter(h => h.mode === 'throttled').length,
    suspendedCount: held.filter(h => h.mode !== 'throttled').length,
    heldApps: [...new Set(held.map(h => h.name).filter(Boolean))],
    watcher: !!fgWatcher, previousHeld,
  };
}
function notifyOptState() {
  if (win && !win.isDestroyed()) win.webContents.send('opt-state', optState());
}

function startFgWatcher() {
  if (!isWin || fgWatcher || !pausedApps.size) return;
  // Lightweight: pid-only output every 1000ms, no process lookup in the
  // loop; name/group matching is done here from the held-apps map.
  try {
    fgWatcher = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', optimize.foregroundWatcherScript()],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { fgWatcher = null; return; }
  let buf = '';
  fgWatcher.stdout.on('data', chunk => {
    buf += chunk.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();
    for (const line of lines) {
      const pid = Number(line.trim());
      if (!Number.isInteger(pid) || pid <= 0) continue;
      if (pid === lastForegroundKey) continue;
      lastForegroundKey = pid;
      const held = pausedApps.get(pid);
      onForeground({ pid, name: held ? held.name : '' });
    }
  });
  fgWatcher.on('exit', () => { fgWatcher = null; lastForegroundKey = ''; });
  fgWatcher.on('error', () => { fgWatcher = null; });
}
function stopFgWatcher() {
  if (fgWatcher) { try { fgWatcher.kill(); } catch {} fgWatcher = null; }
  lastForegroundKey = '';
}
let waking = false;
async function onForeground(fg) {
  if (waking || !pausedApps.size) return;
  if (fg.pid === process.pid) return; // clicking TOFI itself wakes nothing
  const decision = optimize.wakeDecision(fg, pausedApps);
  if (!decision.resumePids.length) return;
  waking = true;
  try {
    const r = await resumePids(decision.resumePids);
    if (win && !win.isDestroyed()) {
      win.webContents.send('app-woken', { name: decision.name, pids: r.resumed });
    }
  } catch {} finally { waking = false; }
}
/* Drop held entries whose process exited (PID-reuse safe: name must match).
   Called only with an already-fetched process list (Optimize page scan) —
   no periodic PowerShell spawns while idle. */
function cleanupPaused(procs) {
  if (!pausedApps.size || !Array.isArray(procs) || !procs.length) return;
  const byPid = new Map(procs.map(p => [Number(p.pid), String(p.name || '').toLowerCase()]));
  let changed = false;
  for (const [pid, v] of [...pausedApps]) {
    if (!byPid.has(pid) || byPid.get(pid) !== String(v.name || '').toLowerCase()) {
      pausedApps.delete(pid); changed = true;
    }
  }
  if (changed) {
    if (!pausedApps.size) { autoOptimize = false; stopFgWatcher(); }
    persistOptState(); notifyOptState();
  }
}

/** Auto Optimize: one click THROTTLES safe apps only (Efficiency Mode +
    BelowNormal priority — nothing frozen/disabled) + wake-on-click restore. */
async function autoOptimizeStart() {
  if (!isWin) return { ok: false, error: 'Windows only', ...optState() };
  const procs = await listProcesses();
  cleanupPaused(procs);
  const groups = optimize.groupProcesses(procs,
    { ownPid: process.pid, runningGameExeNames: runningGameExeNames() });
  const safe = groups.filter(g => g.category === 'safe');
  const pids = safe.flatMap(g => g.pids).filter(pid => !pausedApps.has(pid));
  autoOptimize = true;
  let throttled = [], method = null, ecoCount = 0, priorityOnlyCount = 0;
  if (pids.length) {
    const r = await throttlePids(pids, null, { auto: true, procs });
    throttled = r.throttled || []; method = r.method || null;
    ecoCount = r.ecoCount || 0; priorityOnlyCount = r.priorityOnlyCount || 0;
    if (!throttled.length && !pausedApps.size) autoOptimize = false;
  } else if (!pausedApps.size) autoOptimize = false;
  persistOptState(); startFgWatcher(); notifyOptState();
  return {
    ok: true, throttledNow: throttled.length, method, ecoCount, priorityOnlyCount,
    heldApps: [...new Set(safe.map(g => g.name))],
    ramMB: safe.reduce((sum, g) => sum + g.ramMB, 0),
    ...optState(),
  };
}
async function autoOptimizeStop() {
  autoOptimize = false;
  const r = await restoreAllHeld();
  stopFgWatcher(); persistOptState(); notifyOptState();
  return { ok: true, resumed: r.resumed || [], ...optState() };
}
/** Resume apps held by a previous session — PID + name verified first. */
async function resumePreviousHeld() {
  if (!previousHeld.length) return { ok: false, resumed: [], error: 'Nothing held from a previous session.' };
  const procs = isWin ? await listProcesses() : [];
  const byPid = new Map(procs.map(p => [Number(p.pid), p]));
  const verified = [];
  for (const h of previousHeld) {
    const p = byPid.get(h.pid);
    if (!p) continue; // exited since
    if (String(p.name).toLowerCase() !== String(h.name).toLowerCase()) continue; // PID reused
    const c = optimize.categorize(p.name, { pid: h.pid, ownPid: process.pid, runningGameExeNames: runningGameExeNames() });
    if (c.category === 'protected') continue;
    verified.push(h.pid);
    pausedApps.set(h.pid, { name: p.name, pausedAt: Date.now(), viaGameId: null, auto: false,
      mode: h.mode === 'throttled' ? 'throttled' : 'suspended',
      prevPriority: h.prevPriority || null, eco: !!h.eco, wasThrottled: !!h.wasThrottled });
  }
  previousHeld = [];
  const r = verified.length ? await resumePids(verified) : { ok: true, resumed: [] };
  persistOptState(); notifyOptState();
  return { ok: true, resumed: r.resumed || [], verified: verified.length, ...optState() };
}

/* Temp scan/clean — whitelisted categories only (src/optimize.js). */
async function walkStats(root, filesOnly, cap) {
  let size = 0, files = 0, capped = false;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
    catch { continue; }
    for (const e of entries) {
      if (files >= cap) { capped = true; break; }
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!e.isSymbolicLink()) stack.push(full); }
      else if (e.isFile()) {
        if (filesOnly && !filesOnly.test(e.name)) continue;
        try { size += (await fs.promises.stat(full)).size; files++; } catch {}
      }
    }
    if (capped) break;
  }
  return { sizeMB: Math.round(size / 104857.6) / 10, files, capped };
}

async function scanTemp() {
  const results = [];
  for (const cat of optimize.TEMP_CATEGORIES) {
    if (cat.recycleBin) {
      let sizeMB = 0, files = 0;
      if (isWin) {
        for (const d of 'CDEFGHIJ') {
          const p = d + ':\\$Recycle.Bin';
          if (fs.existsSync(p)) { const s = await walkStats(p, null, 100000); sizeMB += s.sizeMB; files += s.files; }
        }
      }
      results.push({ id: cat.id, sizeMB: Math.round(sizeMB * 10) / 10, files, available: isWin });
      continue;
    }
    let sizeMB = 0, files = 0, anyPath = false, capped = false;
    for (const p of cat.paths) {
      const full = expandEnv(p);
      if (!fs.existsSync(full)) continue;
      anyPath = true;
      const s = await walkStats(full, cat.filesOnly || null, 200000);
      sizeMB += s.sizeMB; files += s.files; capped = capped || s.capped;
    }
    results.push({ id: cat.id, sizeMB: Math.round(sizeMB * 10) / 10, files, capped, available: anyPath });
  }
  return results;
}

async function cleanTempCategory(cat) {
  if (cat.recycleBin) {
    if (!isWin) return { id: cat.id, freedMB: 0, deleted: 0, skipped: 0, error: 'Windows only' };
    const before = (await scanTemp()).find(r => r.id === cat.id);
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Clear-RecycleBin -Force -ErrorAction SilentlyContinue; 'done'"], 60000);
    const after = (await scanTemp()).find(r => r.id === cat.id);
    return { id: cat.id, freedMB: Math.max(0, Math.round(((before?.sizeMB || 0) - (after?.sizeMB || 0)) * 10) / 10),
      deleted: Math.max(0, (before?.files || 0) - (after?.files || 0)), skipped: after?.files || 0 };
  }
  let freed = 0, deleted = 0, skipped = 0;
  for (const p of cat.paths) {
    const root = expandEnv(p);
    if (!fs.existsSync(root)) continue;
    // Delete CONTENTS only, never the folder itself; skip locked/in-use files.
    const stack = [root];
    const dirs = [];
    while (stack.length) {
      const dir = stack.pop();
      let entries;
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
      catch { skipped++; continue; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory() && !e.isSymbolicLink()) { stack.push(full); dirs.push(full); }
        else if (e.isFile() || e.isSymbolicLink()) {
          if (cat.filesOnly && !cat.filesOnly.test(e.name)) continue;
          let sz = 0;
          try { sz = (await fs.promises.stat(full)).size; } catch {}
          try { await fs.promises.unlink(full); freed += sz; deleted++; }
          catch { skipped++; } // locked / in use / needs admin
        }
      }
    }
    // Remove now-empty subfolders (deepest first), ignore failures.
    if (!cat.filesOnly) {
      for (const d of dirs.sort((a, b) => b.length - a.length)) {
        try { await fs.promises.rmdir(d); } catch {}
      }
    }
  }
  return { id: cat.id, freedMB: Math.round(freed / 104857.6) / 10, deleted, skipped };
}

/* Quick wins — safe & reversible only. */
const HIGH_PERF_GUID = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';
async function quickWinsStatus() {
  const status = { available: isWin, gameMode: null, powerPlan: null, prevPowerPlan: null };
  if (!isWin) return status;
  const gm = await regQuery('HKCU\\Software\\Microsoft\\GameBar', 'AutoGameModeEnabled');
  status.gameMode = /0x1/.test(gm);
  const scheme = await run('powercfg.exe', ['/getactivescheme'], 8000);
  const m = scheme.match(/([0-9a-f]{8}-[0-9a-f-]{27,})/i);
  status.powerPlan = m ? m[1].toLowerCase() : null;
  status.highPerformance = status.powerPlan === HIGH_PERF_GUID;
  const store = loadStore();
  status.prevPowerPlan = (store.settings.optimize || {}).prevPowerPlan || null;
  return status;
}
async function setGameMode(on) {
  if (!isWin) return { ok: false, error: 'Windows only' };
  await run('reg.exe', ['add', 'HKCU\\Software\\Microsoft\\GameBar', '/v', 'AutoGameModeEnabled',
    '/t', 'REG_DWORD', '/d', on ? '1' : '0', '/f'], 8000);
  await run('reg.exe', ['add', 'HKCU\\Software\\Microsoft\\GameBar', '/v', 'AllowAutoGameMode',
    '/t', 'REG_DWORD', '/d', on ? '1' : '0', '/f'], 8000);
  const s = await quickWinsStatus();
  return { ok: s.gameMode === !!on, gameMode: s.gameMode };
}
async function setPowerPlan(highPerf) {
  if (!isWin) return { ok: false, error: 'Windows only' };
  const store = loadStore();
  store.settings.optimize = store.settings.optimize || {};
  if (highPerf) {
    const cur = await quickWinsStatus();
    if (cur.powerPlan && cur.powerPlan !== HIGH_PERF_GUID) {
      store.settings.optimize.prevPowerPlan = cur.powerPlan;
      saveStore(store);
    }
    await run('powercfg.exe', ['/setactive', HIGH_PERF_GUID], 8000);
  } else {
    const prev = store.settings.optimize.prevPowerPlan;
    if (!prev || !/^[0-9a-f-]{36}$/i.test(prev)) return { ok: false, error: 'No previous power plan saved.' };
    await run('powercfg.exe', ['/setactive', prev], 8000);
  }
  const s = await quickWinsStatus();
  return { ok: highPerf ? s.highPerformance : !s.highPerformance, ...s };
}

/* ---------------- IPC ---------------- */
function registerIpc() {
  ipcMain.handle('get-specs', () => getSpecs());
  ipcMain.handle('load-store', async () => {
    const store = loadStore();
    const removedGames = pruneStore(store);
    const backfilled = await backfillSteamAppids(store);
    if (removedGames.length || backfilled) saveStore(store);
    return { ...store, removedGames };
  });
  ipcMain.handle('validate-library', () => {
    const store = loadStore();
    const removedGames = pruneStore(store);
    if (removedGames.length) saveStore(store);
    return { games: store.games, removedGames };
  });
  ipcMain.handle('save-store', (_, s) => { const { removedGames, ...clean } = s || {}; saveStore(clean); return true; });
  ipcMain.handle('scan-games', async () => {
    const store = loadStore();
    const removedGames = pruneStore(store);
    const foundAll = await scanGames(store.settings.scanFolders || []);
    const found = library.filterIgnored(foundAll, store.ignoredGames);
    const existing = new Map(store.games.map(g => [g.id, g]));
    let added = 0;
    for (const g of found) {
      if (!existing.has(g.id)) { store.games.push(g); added++; }
      else { const e = existing.get(g.id); e.exePath = e.exePath || g.exePath; e.sizeGB = e.sizeGB ?? g.sizeGB;
        e.appid = e.appid || g.appid;
        // Prefer fresh local art; otherwise keep custom cover, else fill from scan/CDN.
        if (g.cover && !/^https?:/i.test(g.cover)) e.cover = g.cover; else e.cover = e.cover || g.cover;
        if (g.banner && !/^https?:/i.test(g.banner)) e.banner = g.banner; else e.banner = e.banner || g.banner; }
    }
    removedGames.push(...pruneStore(store));
    saveStore(store);
    return { found: found.length, added, games: store.games, removedGames };
  });
  ipcMain.handle('pick-exe', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Select game executable', filters: [{ name: 'Executable', extensions: ['exe'] }], properties: ['openFile'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('pick-image', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Select cover image', filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }], properties: ['openFile'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('pick-folder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Select folder to scan', properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('launch-game', async (_, game) => {
    if (!game.exePath || !fs.existsSync(game.exePath)) return { ok: false, error: 'Executable not found: ' + (game.exePath || '—') };
    const child = spawn(game.exePath, [], { cwd: path.dirname(game.exePath), detached: true, stdio: 'ignore' });
    const rec = { pid: child.pid, exeName: exeName(game.exePath), startedAt: Date.now(), childExited: false };
    running.set(game.id, rec);
    child.on('exit', () => { rec.childExited = true; });
    child.on('error', () => { rec.childExited = true; });
    child.unref();
    const store = loadStore();
    const g = store.games.find(x => x.id === game.id);
    if (g) { g.lastPlayed = Date.now(); saveStore(store); }
    return { ok: true };
  });
  ipcMain.handle('running-games', () => [...running.keys()]);
  ipcMain.handle('recommend', (_, specs, name) => engine.recommend(specs, name));
  ipcMain.handle('config-status', (_, name) => {
    const f = findConfig(name);
    if (!f) return { supported: false };
    const dirs = f.path ? ['.tofi-launcher-backups', '.games-launcher-backups'].map(d => path.join(path.dirname(f.path), d)) : [];
    const hasBackup = dirs.some(d => fs.existsSync(d) && fs.readdirSync(d).length > 0);
    return { supported: true, path: f.path, searched: f.searched || null, hasBackup: !!hasBackup };
  });
  ipcMain.handle('apply-preset', async (_, game, preset) => {
    if (running.has(game.id) || await isProcessRunning(exeName(game.exePath))) {
      return { ok: false, running: true, error: 'Game is currently running. Close it before applying settings.' };
    }
    const f = findConfig(game.name);
    if (!f || !f.path) return { ok: false, error: 'No supported config file found for this game — use the checklist.' };
    const original = fs.readFileSync(f.path, 'utf8');
    const backupDir = path.join(path.dirname(f.path), '.tofi-launcher-backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(backupDir, path.basename(f.path) + '.' + stamp + '.bak');
    fs.writeFileSync(backupPath, original);
    const chosen = { texture: preset.textures, shadow: preset.shadows, effects: preset.effects, reflection: preset.effects, aa: preset.shadows };
    const { text, changed } = parsers.applyConfigValues(original, f.config.type, f.config.keys, f.config.values, chosen);
    if (!changed.length) return { ok: false, error: 'Config file found but no known keys matched — nothing changed (backup kept at ' + backupPath + ').' };
    fs.writeFileSync(f.path, text);
    return { ok: true, changed, backupPath, configPath: f.path };
  });
  ipcMain.handle('restore-config', async (_, game) => {
    if (running.has(game.id)) return { ok: false, running: true, error: 'Game is currently running. Close it first.' };
    const f = findConfig(game.name);
    if (!f || !f.path) return { ok: false, error: 'Config file not found.' };
    const found = ['.tofi-launcher-backups', '.games-launcher-backups']
      .map(d => path.join(path.dirname(f.path), d))
      .filter(d => fs.existsSync(d) && fs.readdirSync(d).length);
    if (!found.length) return { ok: false, error: 'No backup found.' };
    const backupDir = found[0];
    const backups = fs.readdirSync(backupDir).sort();
    const latest = path.join(backupDir, backups[backups.length - 1]);
    fs.copyFileSync(latest, f.path);
    return { ok: true, restoredFrom: latest };
  });
  /* Optimize PC */
  ipcMain.handle('opt-processes', async () => {
    const procs = await listProcesses();
    cleanupPaused(procs);
    const groups = optimize.groupProcesses(procs,
      { ownPid: process.pid, runningGameExeNames: runningGameExeNames() });
    for (const g of groups) {
      g.suspendedPids = g.pids.filter(pid => pausedApps.has(pid) && pausedApps.get(pid).mode !== 'throttled');
      g.throttledPids = g.pids.filter(pid => pausedApps.has(pid) && pausedApps.get(pid).mode === 'throttled');
      g.pausedPids = [...g.suspendedPids, ...g.throttledPids];
    }
    return { available: isWin, groups, paused: [...pausedApps.keys()], state: optState() };
  });
  ipcMain.handle('opt-pause', (_, pids, viaGameId) => pausePids(pids, viaGameId || null));
  ipcMain.handle('opt-throttle', (_, pids, viaGameId) => throttlePids(pids, viaGameId || null));
  ipcMain.handle('opt-resume', (_, pids) => resumePids(pids));
  ipcMain.handle('opt-resume-all', () => restoreAllHeld());
  ipcMain.handle('opt-close', (_, pids) => closePids(pids));
  ipcMain.handle('opt-scan-temp', () => scanTemp());
  ipcMain.handle('opt-clean-temp', async (_, ids) => {
    const results = [];
    for (const id of Array.isArray(ids) ? ids : []) {
      const cat = optimize.tempCategory(id); // whitelist only
      if (cat) results.push(await cleanTempCategory(cat));
    }
    return results;
  });
  ipcMain.handle('opt-state', () => optState());
  ipcMain.handle('opt-auto-start', () => autoOptimizeStart());
  ipcMain.handle('opt-auto-stop', () => autoOptimizeStop());
  ipcMain.handle('opt-resume-previous', () => resumePreviousHeld());
  ipcMain.handle('opt-dismiss-previous', () => { previousHeld = []; persistOptState(); notifyOptState(); return optState(); });
  ipcMain.handle('game-icon', async (_, exePath) => {
    if (!exePath || !fs.existsSync(exePath)) return null;
    try {
      const img = await app.getFileIcon(exePath, { size: 'large' });
      return img && !img.isEmpty() ? img.toDataURL() : null;
    } catch { return null; }
  });
  ipcMain.handle('opt-quickwins', () => quickWinsStatus());
  ipcMain.handle('opt-set-gamemode', (_, on) => setGameMode(!!on));
  ipcMain.handle('opt-set-powerplan', (_, highPerf) => setPowerPlan(!!highPerf));
  ipcMain.handle('open-path', (_, p) => shell.openPath(p));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 980, minHeight: 640,
    backgroundColor: '#e0e5ec', title: 'TOFI Launcher',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => { loadOptState(); registerIpc(); createWindow(); });
let restoringBeforeQuit = false;
app.on('before-quit', event => {
  if (restoringBeforeQuit || !pausedApps.size) { stopFgWatcher(); persistOptState(); return; }
  // Never leave apps frozen/throttled behind: restore all, then quit.
  event.preventDefault();
  restoringBeforeQuit = true;
  Promise.race([restoreAllHeld().catch(() => {}),
    new Promise(r => setTimeout(r, 8000))])
    .finally(() => { stopFgWatcher(); persistOptState(); app.quit(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
