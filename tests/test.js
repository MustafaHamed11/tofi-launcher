const assert = require('assert');
const engine = require('../src/engine');
const parsers = require('../src/parsers');

const myPC = { gpu: 'NVIDIA GeForce RTX 5070', vramGB: 12, ramGB: 32, width: 2560, height: 1440, refreshHz: 180 };

// Engine
assert.strictEqual(engine.gpuTier('RTX 5070').score, 80);
assert.strictEqual(engine.gpuTier('AMD Radeon RX 7800 XT').score, 74);
assert.strictEqual(engine.upscalerFor(myPC), 'DLSS');
assert.strictEqual(engine.upscalerFor({ gpu: 'RX 7800 XT' }), 'FSR');

const cp = engine.recommend(myPC, 'Cyberpunk 2077');
assert.strictEqual(cp.known, true);
assert.strictEqual(cp.presets.length, 3);
assert.ok(cp.score >= 55 && cp.score <= 99, 'cyberpunk score sane: ' + cp.score);
assert.ok(cp.reason.includes('RTX 5070') && cp.reason.includes('2560×1440'));
assert.ok(['Performance', 'Balanced', 'Quality'].includes(cp.bestFit));
const bal = cp.presets[1];
assert.strictEqual(bal.textures, 'Ultra'); // 12GB VRAM
assert.ok(/DLSS/.test(bal.upscaler));
assert.ok(engine.checklistText(cp, 'Balanced').includes('Ray tracing'));

const val = engine.recommend(myPC, 'Valorant');
assert.ok(val.score > cp.score, 'valorant easier than cyberpunk');
assert.ok(val.score >= 90);

const unknown = engine.recommend(myPC, 'Some Indie Game XYZ');
assert.strictEqual(unknown.estimate, true);
assert.strictEqual(unknown.config, null);

const weakPC = { gpu: 'GTX 1650', vramGB: 4, ramGB: 8, width: 1920, height: 1080, refreshHz: 60 };
const weak = engine.recommend(weakPC, 'Alan Wake 2');
assert.ok(weak.score < 50, 'weak pc low score: ' + weak.score);
assert.strictEqual(weak.bestFit, 'Performance');
assert.strictEqual(weak.presets[1].rayTracing, 'Off');

// Parsers: libraryfolders.vdf (modern + legacy)
const vdf = '"libraryfolders"\n{\n "0"\n {\n  "path" "C:\\\\Program Files (x86)\\\\Steam"\n }\n "1"\n {\n  "path" "D:\\\\SteamLibrary"\n }\n}';
assert.deepStrictEqual(parsers.steamLibraries(vdf),
  ['C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary']);

const acf = '"AppState"\n{\n "appid" "1091500"\n "name" "Cyberpunk 2077"\n "installdir" "Cyberpunk 2077"\n "SizeOnDisk" "75161927680"\n}';
const man = parsers.parseAppManifest(acf);
assert.strictEqual(man.name, 'Cyberpunk 2077');
assert.strictEqual(man.appid, '1091500');
assert.ok(man.sizeBytes > 7e10);

// INI parse + apply (UE GameUserSettings style)
const ini = '[ScalabilityGroups]\nsg.TextureQuality=1\nsg.ShadowQuality=1\nsg.EffectsQuality=2\n';
assert.strictEqual(parsers.parseIni(ini)['ScalabilityGroups.sg.TextureQuality'], '1');
const hog = engine.findGame('Hogwarts Legacy');
const applied = parsers.applyConfigValues(ini, 'ini', hog.config.keys, hog.config.values,
  { texture: 'Ultra', shadow: 'High', effects: 'High', aa: 'High' });
assert.ok(applied.text.includes('sg.TextureQuality=3'));
assert.ok(applied.text.includes('sg.ShadowQuality=2'));
assert.ok(applied.changed.includes('sg.TextureQuality'));

// XML apply (GTA V style)
const xml = '<Settings><TextureQuality value="1"/><ShadowQuality value="1"/></Settings>';
const gta = engine.findGame('Grand Theft Auto V');
const xmlOut = parsers.applyConfigValues(xml, 'xml', gta.config.keys, gta.config.values,
  { texture: 'Ultra', shadow: 'High', reflection: 'High' });
assert.ok(xmlOut.text.includes('<TextureQuality value="2"/>'));

// No invented keys: applying to text without keys changes nothing
const none = parsers.applyConfigValues('[Other]\nFoo=1\n', 'ini', hog.config.keys, hog.config.values, { texture: 'Ultra' });
assert.strictEqual(none.changed.length, 0);
assert.strictEqual(none.text, '[Other]\nFoo=1\n');

// Universal: any PC — iGPU laptop, AMD/FSR, Intel/XeSS, 4K enthusiast, 720p budget
const laptop = { gpu: 'Intel Iris Xe Graphics', vramGB: null, ramGB: 16, width: 1920, height: 1080, refreshHz: 60 };
const lapRec = engine.recommend(laptop, 'Cyberpunk 2077');
assert.ok(lapRec.score < 45, 'iGPU low score: ' + lapRec.score);
assert.strictEqual(lapRec.bestFit, 'Performance');
assert.strictEqual(lapRec.presets[1].rayTracing, 'Off');
assert.ok(/XeSS/.test(lapRec.presets[1].upscaler), 'Intel uses XeSS');
assert.ok(lapRec.reason.includes('Iris Xe'));

const amdPC = { gpu: 'AMD Radeon RX 6600', vramGB: 8, ramGB: 16, width: 1920, height: 1080, refreshHz: 165 };
const amdRec = engine.recommend(amdPC, 'Hogwarts Legacy');
assert.ok(/FSR/.test(amdRec.presets[1].upscaler) && !/DLSS/.test(amdRec.presets[1].upscaler), 'AMD uses FSR, not DLSS');

const gtxPC = { gpu: 'NVIDIA GeForce GTX 1660 Super', vramGB: 6, ramGB: 16, width: 1920, height: 1080, refreshHz: 144 };
assert.ok(/FSR/.test(engine.recommend(gtxPC, 'Fortnite').presets[1].upscaler), 'GTX (no DLSS) falls back to FSR');

const arcPC = { gpu: 'Intel Arc B580', vramGB: 12, ramGB: 32, width: 2560, height: 1440, refreshHz: 180 };
assert.ok(/XeSS/.test(engine.recommend(arcPC, 'Starfield').presets[1].upscaler));

const ultra4k = { gpu: 'NVIDIA GeForce RTX 5090', vramGB: 32, ramGB: 64, width: 3840, height: 2160, refreshHz: 240 };
const uRec = engine.recommend(ultra4k, 'Cyberpunk 2077');
assert.ok(uRec.score >= 80, '5090 4K strong: ' + uRec.score);
assert.ok(uRec.reason.includes('3840×2160'));

const budget720 = { gpu: 'AMD Radeon RX 580', vramGB: 8, ramGB: 16, width: 1280, height: 720, refreshHz: 60 };
assert.ok(engine.recommend(budget720, 'Valorant').score > engine.recommend(budget720, 'Alan Wake 2').score);
assert.strictEqual(engine.gpuTier('Radeon RX 580').score, 32);
assert.strictEqual(engine.gpuTier('Intel UHD Graphics 770').score, 12);
assert.strictEqual(engine.gpuTier('AMD Radeon 780M').score, 26);

// Optimize PC: categorization is conservative
const optimize = require('../src/optimize');
for (const sys of ['explorer', 'dwm', 'csrss', 'lsass', 'svchost', 'services', 'winlogon',
  'fontdrvhost', 'audiodg', 'MsMpEng', 'SearchIndexer', 'System', 'Registry']) {
  assert.strictEqual(optimize.categorize(sys).category, 'protected', sys + ' protected');
}
assert.strictEqual(optimize.categorize('OneDrive').category, 'safe');
assert.strictEqual(optimize.categorize('Spotify').category, 'safe');
assert.strictEqual(optimize.categorize('Discord').category, 'safe');
assert.strictEqual(optimize.categorize('ms-teams').category, 'safe');
assert.strictEqual(optimize.categorize('CCXProcess').category, 'safe');
assert.strictEqual(optimize.categorize('OfficeClickToRun').category, 'safe');
assert.strictEqual(optimize.categorize('chrome').category, 'caution', 'browsers are caution');
assert.strictEqual(optimize.categorize('msedge').category, 'caution');
assert.strictEqual(optimize.categorize('SomeRandomApp').category, 'caution', 'unknown = caution');
assert.strictEqual(optimize.categorize('TOFI Launcher', { pid: 42, ownPid: 42 }).category, 'protected');
assert.strictEqual(optimize.categorize('Cyberpunk2077', { runningGameExeNames: ['Cyberpunk2077.exe'] }).category, 'protected');

// Grouping: sums RAM/CPU, safe first, protected if any pid is own
const fixtureProcs = [
  { pid: 1204, name: 'explorer', ramMB: 212, cpuPct: 0.8 },
  { pid: 980, name: 'dwm', ramMB: 96, cpuPct: 1.4 },
  { pid: 640, name: 'svchost', ramMB: 58, cpuPct: 0.3 },
  { pid: 1100, name: 'MsMpEng', ramMB: 310, cpuPct: 0.6 },
  { pid: 5210, name: 'OneDrive', ramMB: 148, cpuPct: 0.4 },
  { pid: 6102, name: 'Spotify', ramMB: 386, cpuPct: 1.1 },
  { pid: 6118, name: 'Spotify', ramMB: 92, cpuPct: 0.2 },
  { pid: 9100, name: 'chrome', ramMB: 1240, cpuPct: 3.2 },
  { pid: 9120, name: 'chrome', ramMB: 480, cpuPct: 1.0 },
  { pid: 9150, name: 'chrome', ramMB: 210, cpuPct: 0.4 },
];
const groups = optimize.groupProcesses(fixtureProcs, {});
const chrome = groups.find(g => g.name === 'chrome');
assert.strictEqual(chrome.count, 3);
assert.strictEqual(chrome.ramMB, 1930);
assert.strictEqual(groups[0].category, 'safe');
assert.strictEqual(groups[groups.length - 1].category, 'protected');
assert.ok(groups.filter(g => g.category === 'protected').every(g => g.name !== 'Spotify'));
const ownGroup = optimize.groupProcesses(
  [{ pid: 7, name: 'electron', ramMB: 100, cpuPct: 1 }, { pid: 8, name: 'electron', ramMB: 50, cpuPct: 0 }],
  { ownPid: 7 });
assert.strictEqual(ownGroup[0].category, 'protected');

// PID sanitization: integers only, dedupe, drop system/low pids
assert.deepStrictEqual(optimize.sanitizePids([100, '200', 100, 0, 4, -5, 3.5, 'x; rm -rf', null, 99999999]),
  [100, 200]);

// Temp categories: whitelist, risky ones off by default, no personal folders
const cats = Object.fromEntries(optimize.TEMP_CATEGORIES.map(c => [c.id, c]));
assert.strictEqual(cats['windows-update'].defaultOn, false);
assert.strictEqual(cats['recycle-bin'].defaultOn, false);
assert.strictEqual(cats['user-temp'].defaultOn, true);
for (const c of optimize.TEMP_CATEGORIES) {
  for (const p of c.paths) {
    assert.ok(!/documents|downloads|desktop|pictures/i.test(p), c.id + ' must not touch personal folders: ' + p);
  }
}
assert.ok(cats['thumbnail-cache'].filesOnly.test('thumbcache_256.db'));
assert.ok(!cats['thumbnail-cache'].filesOnly.test('important.docx'));
assert.strictEqual(optimize.fmtMB(1536), '1.5 GB');
assert.strictEqual(optimize.fmtMB(250), '250 MB');


// v1.4: shell/search absolutely protected; driver/store/widgets = caution, never safe
for (const sys of ['SearchHost', 'SearchIndexer', 'SearchProtocolHost', 'SearchFilterHost',
  'StartMenuExperienceHost', 'ShellExperienceHost', 'TextInputHost', 'ctfmon', 'explorer',
  'RuntimeBroker', 'ApplicationFrameHost', 'SystemSettings', 'LockApp', 'LogonUI', 'consent',
  'dllhost', 'WmiPrvSE', 'TrustedInstaller', 'audiodg', 'fontdrvhost', 'dwm', 'csrss',
  'lsass', 'svchost', 'services', 'winlogon', 'MsMpEng', 'SecurityHealthService',
  'spoolsv', 'conhost', 'OpenWith', 'GameBar', 'GameBarFTServer']) {
  assert.strictEqual(optimize.categorize(sys).category, 'protected', sys + ' must be protected');
}
for (const c of ['nvcontainer', 'atieclxx', 'RadeonSoftware', 'Widgets', 'WidgetService',
  'PhoneExperienceHost', 'XboxGameBarWidgets', 'SteamWebHelper', 'EpicWebHelper', 'NahimicService']) {
  assert.strictEqual(optimize.categorize(c).category, 'caution', c + ' must be caution, never safe');
}
// Safe list contains only clearly-optional apps
for (const safe of ['OneDrive', 'Spotify', 'Discord', 'ms-teams', 'Slack', 'Telegram', 'CCXProcess']) {
  assert.strictEqual(optimize.categorize(safe).category, 'safe', safe + ' safe');
}

// Wake-on-click decision logic
const heldMap = new Map([[6102, { name: 'Spotify' }], [6118, { name: 'Spotify' }], [5210, { name: 'OneDrive' }]]);
assert.deepStrictEqual(optimize.wakeDecision({ pid: 6118, name: 'Spotify' }, heldMap).resumePids, [6102, 6118],
  'clicking held app wakes whole group');
assert.deepStrictEqual(optimize.wakeDecision({ pid: 9999, name: 'Discord' },
  [{ pid: 700, name: 'Discord' }, { pid: 701, name: 'Discord' }]).resumePids, [700, 701],
  'foreground same-name different pid (tray click) wakes group');
assert.deepStrictEqual(optimize.wakeDecision({ pid: 1204, name: 'explorer' }, heldMap).resumePids, [],
  'foreground system app wakes nothing');
assert.deepStrictEqual(optimize.wakeDecision({ pid: 5210, name: 'OneDrive' }, heldMap).resumePids, [5210]);
assert.deepStrictEqual(optimize.wakeDecision({ pid: 1, name: 'x' }, []).resumePids, []);

// Banners: appid map (Mafia verified via SteamDB), CDN URLs, art chain fits
const banners = require('../src/banners');
assert.strictEqual(banners.appidForName('Mafia II'), 50130);
assert.strictEqual(banners.appidForName('Mafia II: Definitive Edition'), 1030830);
assert.strictEqual(banners.appidForName('Cyberpunk 2077'), 1091500);
assert.strictEqual(banners.appidForName('Fortnite'), null, 'no Steam release -> no appid');
assert.strictEqual(banners.appidForName('Valorant'), null);
const urls = banners.bannerUrls(50130);
assert.ok(urls.cover.endsWith('/50130/library_600x900.jpg'));
assert.ok(urls.banner.endsWith('/50130/header.jpg'));
assert.ok(urls.capsule.endsWith('/50130/capsule_616x353.jpg'));
// Card chain v1.5: ALL art fills the portrait area (cover), icon last
const mafiaSteps = banners.artSteps({ name: 'Mafia II', exePath: 'C:\\\\Games\\\\Mafia2.exe' }, 'card');
assert.strictEqual(mafiaSteps[0].fit, 'cover'); assert.strictEqual(mafiaSteps[0].kind, 'portrait');
assert.ok(mafiaSteps[0].src.includes('library_600x900'));
const wideStep = mafiaSteps.find(st => st.kind === 'wide');
assert.strictEqual(wideStep.fit, 'cover', 'wide header fills portrait card via center-crop cover');
assert.ok(mafiaSteps.every(st => st.fit === 'cover'), 'every card step is cover-fill');
assert.strictEqual(mafiaSteps[mafiaSteps.length - 1].kind, 'icon');
// Stored appid (ROB RUN case) drives CDN even for unknown titles
const robSteps = banners.artSteps({ name: 'ROB RUN', appid: 1234560, exePath: 'C:\\\\r.exe' }, 'card');
assert.ok(robSteps[0].src.includes('/1234560/library_600x900.jpg'), 'stored appid -> CDN portrait attempted');
// Old wide cover in store fills the portrait card too (cover)
const oldWide = banners.artSteps({ name: 'Some Game', cover: 'C:\\\\Steam\\\\appcache\\\\librarycache\\\\1\\\\header.jpg', exePath: 'C:\\\\x.exe' }, 'card');
assert.strictEqual(oldWide[0].fit, 'cover', 'legacy wide cover fills portrait area');
assert.ok(oldWide.every(st => st.fit === 'cover'));
// Local portrait wins first; drawer prefers wide cover-fit
const localFirst = banners.artSteps({ name: 'Cyberpunk 2077', appid: 1091500,
  cover: 'C:\\\\Steam\\\\appcache\\\\librarycache\\\\1091500\\\\library_600x900.jpg', exePath: 'C:\\\\c.exe' }, 'card');
assert.ok(localFirst[0].src.includes('appcache'), 'local portrait first');
const drawerSteps = banners.artSteps({ name: 'Cyberpunk 2077', exePath: 'C:\\\\c.exe' }, 'drawer');
assert.strictEqual(drawerSteps[0].kind, 'wide'); assert.strictEqual(drawerSteps[0].fit, 'cover');
assert.ok(drawerSteps[0].src.includes('header.jpg'));
assert.ok(drawerSteps.every(st => st.fit === 'cover'), 'drawer steps all cover-fill');
// deriveArt backfills missing art, keeps custom cover
assert.strictEqual(banners.deriveArt({ name: 'Mafia II' }).appid, 50130);
assert.strictEqual(banners.deriveArt({ name: 'Mafia II', cover: 'D:\\\\my.jpg' }).cover, 'D:\\\\my.jpg');


// ---- v1.5: suspend-count safety, gentle throttle, light watcher ----
// Already-held pids are never suspended again (no stacked counts)
const heldMixed = new Map([[111, { name: 'Spotify', mode: 'suspended' }],
  [112, { name: 'Spotify', mode: 'throttled' }], [113, { name: 'OneDrive', mode: 'throttled' }]]);
assert.deepStrictEqual(optimize.planPause([111, 112, 114], heldMixed),
  { toPause: [112, 114], skippedAlreadyHeld: [111] },
  'already-frozen skipped; throttled may upgrade to manual freeze; new pid pausable');
assert.deepStrictEqual(optimize.planThrottle([111, 112, 114], heldMixed),
  { toThrottle: [114], skippedAlreadyHeld: [111, 112] },
  'throttle skips anything already held/throttled');
// Resume drains stacked counts, capped at 20
assert.deepStrictEqual(optimize.simulateResumeDrain(1), { calls: 1, remaining: 0, drained: true });
assert.deepStrictEqual(optimize.simulateResumeDrain(3), { calls: 3, remaining: 0, drained: true },
  'stacked count of 3 needs 3 resumes (the v1.4 bug)');
assert.deepStrictEqual(optimize.simulateResumeDrain(25), { calls: 20, remaining: 5, drained: false });
assert.strictEqual(optimize.shouldContinueResume(0, 0), true);
assert.strictEqual(optimize.shouldContinueResume(-1073741811, 1), false, 'error status stops the loop');
assert.strictEqual(optimize.shouldContinueResume(0, 20), false, 'cap stops the loop');
// Resume script loops NtResumeProcess; pause script suspends once
const resumePs = optimize.suspendScript([111, 112], true);
assert.ok(/for\(\$i=0;\$i -lt 20;\$i\+\+\)/.test(resumePs) && resumePs.includes('NtResumeProcess'),
  'resume script drains in a loop');
assert.ok(!optimize.suspendScript([111], false).includes('NtResumeProcess($h); if'),
  'pause script does not resume');
// Throttle script: BelowNormal + EcoQoS on; restore: previous priority + EcoQoS off
const thrPs = optimize.throttleScript([111], false);
assert.ok(thrPs.includes('SetPriorityClass($h,16384)'), 'BelowNormal priority');
assert.ok(thrPs.includes('Eco($h,$true)') && thrPs.includes('SetProcessInformation'),
  'Efficiency Mode (EcoQoS) via SetProcessInformation');
assert.ok(!thrPs.includes('NtSuspendProcess'), 'throttle never freezes');
const restorePs = optimize.throttleScript([{ pid: 111, prevPriority: 32 }], true);
assert.ok(restorePs.includes('Eco($h,$false)'), 'restore turns Efficiency Mode off');
// Foreground watcher: pid-only, 1s, NO Get-Process in the loop (heavy-PC fix)
const watcherPs = optimize.foregroundWatcherScript();
assert.ok(!watcherPs.includes('Get-Process'), 'watcher must not look up process names every tick');
assert.ok(watcherPs.includes('Start-Sleep -Milliseconds 1000'), 'watcher polls once a second');
assert.ok(watcherPs.includes('GetForegroundWindow'), 'watcher reads foreground window');
// Wake decision works for throttled entries too (name from held map)
assert.deepStrictEqual(
  optimize.wakeDecision({ pid: 112, name: 'Spotify' }, heldMixed).resumePids, [111, 112],
  'clicking a throttled/held app restores its whole group');

// ---- v1.6: deleted games disappear, offline drives kept, ignore list, no score ----
const library = require('../src/library');
const fs = require('fs');
// driveRoot parsing
assert.strictEqual(library.driveRoot('E:\\Games\\x.exe'), 'E:\\');
assert.strictEqual(library.driveRoot('\\\\NAS\\share\\x.exe'), '\\\\NAS\\share\\');
assert.strictEqual(library.driveRoot('/home/u/x'), '/');
assert.strictEqual(library.driveRoot('relative\\x.exe'), null);
// Steam manifest derivation only inside steamapps/common layout
assert.strictEqual(
  library.steamManifestPath({ appid: 50130, installPath: 'D:\\SteamLibrary\\steamapps\\common\\Mafia II' }),
  'D:\\SteamLibrary\\steamapps\\appmanifest_50130.acf');
assert.strictEqual(library.steamManifestPath({ appid: 50130, installPath: 'D:\\Games\\Mafia II' }), null);
assert.strictEqual(library.steamManifestPath({ installPath: 'D:\\SteamLibrary\\steamapps\\common\\X' }), null);
// validateGame decisions with injected exists()
const present = new Set(['C:\\', 'D:\\', 'C:\\Games\\Alive\\alive.exe',
  'D:\\SteamLibrary\\steamapps\\appmanifest_50130.acf',
  'D:\\SteamLibrary\\steamapps\\common\\Mafia II\\mafia2.exe']);
const exists = p => present.has(p);
assert.strictEqual(library.validateGame({ exePath: 'C:\\Games\\Alive\\alive.exe' }, exists).status, 'ok');
assert.strictEqual(library.validateGame({ exePath: 'C:\\Games\\Deleted\\gone.exe' }, exists).status, 'gone',
  'drive online + exe missing = deleted game removed');
assert.strictEqual(library.validateGame({ exePath: 'E:\\Games\\External\\game.exe' }, exists).status, 'offline',
  'missing drive letter = keep + offline flag, never delete');
assert.strictEqual(library.validateGame({ exePath: '\\\\NAS\\share\\game.exe' }, exists).status, 'offline',
  'missing UNC share = offline');
assert.strictEqual(library.validateGame(
  { appid: 50130, installPath: 'D:\\SteamLibrary\\steamapps\\common\\Mafia II',
    exePath: 'D:\\SteamLibrary\\steamapps\\common\\Mafia II\\mafia2.exe' }, exists).status, 'ok');
assert.strictEqual(library.validateGame(
  { appid: 999, installPath: 'D:\\SteamLibrary\\steamapps\\common\\Uninstalled',
    exePath: 'D:\\SteamLibrary\\steamapps\\common\\Uninstalled\\leftover.exe' },
  p => p === 'D:\\' || p.endsWith('leftover.exe')).status, 'gone',
  'Steam manifest gone = uninstalled, removed even if leftover exe remains');
assert.strictEqual(library.validateGame({ installPath: 'C:\\Games\\NoExe' }, exists).status, 'gone');
assert.strictEqual(library.validateGame({}, exists).status, 'gone');
// pruneLibrary: removed reported, offline kept+flagged, ok flag cleared
const libFixture = [
  { id: '1', name: 'Alive', exePath: 'C:\\Games\\Alive\\alive.exe', driveOffline: true },
  { id: '2', name: 'Deleted Game', exePath: 'C:\\Games\\Deleted\\gone.exe' },
  { id: '3', name: 'External Game', exePath: 'E:\\Games\\External\\game.exe' },
];
const pruned = library.pruneLibrary(libFixture, exists);
assert.deepStrictEqual(pruned.games.map(g => g.name), ['Alive', 'External Game']);
assert.deepStrictEqual(pruned.removed.map(g => g.name), ['Deleted Game']);
assert.deepStrictEqual(pruned.offline, ['External Game']);
assert.strictEqual(pruned.games[0].driveOffline, false, 'back-online game flag cleared');
assert.strictEqual(pruned.games[1].driveOffline, true);
// Ignore list: manual removal is never re-added by scan
const removedGame = { id: 'abc', name: 'Mafia II', platform: 'Steam', appid: 50130,
  exePath: 'D:\\SteamLibrary\\steamapps\\common\\Mafia II\\mafia2.exe',
  installPath: 'D:\\SteamLibrary\\steamapps\\common\\Mafia II' };
const ignored = [library.ignoreEntry(removedGame)];
assert.strictEqual(library.isIgnored(removedGame, ignored), true);
assert.strictEqual(library.isIgnored({ ...removedGame, id: 'different-id' }, ignored), true,
  'same exe path matches even if id differs');
assert.strictEqual(library.isIgnored({ name: 'Mafia II', platform: 'Steam', appid: 50130, exePath: 'F:\\elsewhere.exe' }, ignored), true,
  'same platform+appid matches');
assert.strictEqual(library.isIgnored({ name: 'Cyberpunk 2077', platform: 'Steam', appid: 1091500, exePath: 'C:\\cp.exe' }, ignored), false);
assert.deepStrictEqual(
  library.filterIgnored([removedGame, { name: 'Alive', platform: 'PC', exePath: 'C:\\Games\\Alive\\alive.exe' }], ignored)
    .map(g => g.name), ['Alive'], 'scan filter drops ignored, keeps others');
assert.deepStrictEqual(library.filterIgnored([removedGame], []), [removedGame]);
assert.deepStrictEqual(library.filterIgnored([removedGame], undefined), [removedGame]);
// No score anywhere in the UI: cards show playtime chip only
const rendererSrc = fs.readFileSync(__dirname + '/../renderer/app.js', 'utf8');
const indexSrc = fs.readFileSync(__dirname + '/../renderer/index.html', 'utf8');
const cssSrc = fs.readFileSync(__dirname + '/../renderer/styles.css', 'utf8');
for (const [label, src] of [['app.js', rendererSrc], ['index.html', indexSrc], ['styles.css', cssSrc]]) {
  assert.ok(!src.includes('/100'), label + ' must not display a /100 score');
  assert.ok(!src.includes('score-pill') && !src.includes('score-ring') && !src.includes('score-hero'),
    label + ' must not contain score UI');
}
assert.ok(!indexSrc.includes('value="score"'), 'sort-by-score option removed');
assert.ok(rendererSrc.includes('playtime-chip') && rendererSrc.includes('⏱ '),
  'cards show a playtime chip');
assert.ok(rendererSrc.includes('Drive offline'), 'offline badge present');

console.log('All tests passed ✓');
console.log('Check — Cyberpunk 2077 on RTX 5070 1440p180: best preset:', cp.bestFit, '|', cp.reason);
