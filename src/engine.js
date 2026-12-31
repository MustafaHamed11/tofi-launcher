/* Recommendation engine + games requirements DB. UMD: Node + browser. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GLEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // GPU tier score 0-100 (rough raster performance, 1440p reference)
  const GPU_TIERS = [
    [/rtx\s*5090/i, 100], [/rtx\s*5080/i, 92], [/rtx\s*5070\s*ti/i, 86], [/rtx\s*5070/i, 80],
    [/rtx\s*5060\s*ti/i, 68], [/rtx\s*5060/i, 60],
    [/rtx\s*4090/i, 98], [/rtx\s*4080/i, 88], [/rtx\s*4070\s*ti/i, 80], [/rtx\s*4070/i, 74],
    [/rtx\s*4060\s*ti/i, 62], [/rtx\s*4060/i, 55], [/rtx\s*4050/i, 42],
    [/rtx\s*3090/i, 82], [/rtx\s*3080/i, 76], [/rtx\s*3070/i, 64], [/rtx\s*3060\s*ti/i, 56],
    [/rtx\s*3060/i, 48], [/rtx\s*3050/i, 36],
    [/rtx\s*2080/i, 58], [/rtx\s*2070/i, 50], [/rtx\s*2060/i, 42],
    [/gtx\s*1660/i, 34], [/gtx\s*1650/i, 26], [/gtx\s*1630/i, 18],
    [/gtx\s*1080\s*ti/i, 50], [/gtx\s*1080/i, 44], [/gtx\s*1070\s*ti/i, 40], [/gtx\s*1070/i, 36],
    [/gtx\s*1060/i, 28], [/gtx\s*1050\s*ti/i, 22], [/gtx\s*1050/i, 18], [/gtx\s*1030/i, 10],
    [/mx\s*550|mx\s*570/i, 20], [/mx\s*450|mx\s*350/i, 14],
    [/rx\s*9070\s*xt/i, 86], [/rx\s*9070/i, 80], [/rx\s*9060/i, 62],
    [/rx\s*7900\s*xtx/i, 92], [/rx\s*7900\s*xt/i, 86], [/rx\s*7800\s*xt/i, 74], [/rx\s*7700\s*xt/i, 66],
    [/rx\s*7600/i, 52], [/rx\s*6950/i, 78], [/rx\s*6900/i, 74], [/rx\s*6800/i, 68],
    [/rx\s*6750|rx\s*6700/i, 56], [/rx\s*6650|rx\s*6600/i, 46], [/rx\s*6500/i, 30],
    [/rx\s*5700/i, 44], [/rx\s*5600/i, 36], [/rx\s*5500/i, 28], [/rx\s*5300/i, 20],
    [/rx\s*590/i, 34], [/rx\s*580/i, 32], [/rx\s*570/i, 26], [/rx\s*560/i, 18], [/rx\s*550/i, 12],
    [/vega\s*64/i, 40], [/vega\s*56/i, 36],
    [/arc\s*b580/i, 52], [/arc\s*b570/i, 46], [/arc\s*a770/i, 50], [/arc\s*a750/i, 44],
    [/arc\s*a580/i, 36], [/arc\s*a380/i, 24], [/arc\s*a310/i, 16],
    // Integrated graphics (laptops / shared memory) — sensible low tiers
    [/radeon\s*780m/i, 26], [/radeon\s*760m/i, 20], [/radeon\s*680m/i, 22], [/radeon\s*660m/i, 14],
    [/iris\s*xe/i, 16], [/iris\s*plus/i, 12], [/uhd(?:\s*graphics)?\s*7[67]0/i, 12], [/uhd(?:\s*graphics)?\s*6[23]0/i, 8],
    [/vega\s*[3678]\b/i, 14], [/radeon\(tm\)\s*graphics|uhd|iris/i, 10],
  ];

  function gpuTier(name) {
    if (!name) return { score: 40, known: false };
    for (const [re, s] of GPU_TIERS) if (re.test(name)) return { score: s, known: true };
    return { score: 40, known: false };
  }
  function gpuVendor(name) {
    if (!name) return 'unknown';
    if (/nvidia|geforce|rtx|gtx/i.test(name)) return 'nvidia';
    if (/amd|radeon|\brx\s*\d/i.test(name)) return 'amd';
    if (/intel|arc/i.test(name)) return 'intel';
    return 'unknown';
  }
  function upscalerFor(specs) {
    const v = gpuVendor(specs.gpu);
    if (v === 'nvidia' && /rtx/i.test(specs.gpu || '')) return 'DLSS';
    if (v === 'intel') return 'XeSS';
    return 'FSR';
  }

  // min/rec: gpuTier score, vram GB, ram GB. demand: 0-100 how heavy at 1440p native.
  // config: only mappings we are reasonably confident about; else null (checklist).
  const GAMES_DB = [
    { match: /grand theft auto v|gta\s*v\b/i, name: 'Grand Theft Auto V', genre: 'Action',
      min: { gpu: 28, vram: 2, ram: 8 }, rec: { gpu: 36, vram: 4, ram: 16 }, demand: 42, rt: false, fpsCap: 180,
      config: { type: 'xml', paths: ['%USERPROFILE%\\Documents\\Rockstar Games\\GTA V\\settings.xml'],
        keys: { texture: 'TextureQuality', shadow: 'ShadowQuality', reflection: 'ReflectionQuality' },
        values: { Low: '0', Medium: '1', High: '2', Ultra: '2' } } },
    { match: /cyberpunk/i, name: 'Cyberpunk 2077', genre: 'RPG',
      min: { gpu: 42, vram: 6, ram: 12 }, rec: { gpu: 64, vram: 8, ram: 16 }, demand: 88, rt: true, fpsCap: 180,
      config: { type: 'json', paths: ['%USERPROFILE%\\AppData\\Local\\CD Projekt Red\\Cyberpunk 2077\\UserSettings.json'],
        keys: {}, values: {}, note: 'Complex nested JSON — checklist recommended; file is backed up if edited manually.' } },
    { match: /red dead redemption 2|rdr2/i, name: 'Red Dead Redemption 2', genre: 'Action',
      min: { gpu: 42, vram: 4, ram: 8 }, rec: { gpu: 48, vram: 6, ram: 12 }, demand: 72, rt: false, fpsCap: 144,
      config: { type: 'xml', paths: ['%USERPROFILE%\\Documents\\Rockstar Games\\Red Dead Redemption 2\\Settings\\system.xml'],
        keys: { texture: 'textureQuality', shadow: 'shadowQuality' },
        values: { Low: 'kSettingLevel_Low', Medium: 'kSettingLevel_Medium', High: 'kSettingLevel_High', Ultra: 'kSettingLevel_Ultra' } } },
    { match: /elden ring/i, name: 'Elden Ring', genre: 'RPG',
      min: { gpu: 36, vram: 3, ram: 12 }, rec: { gpu: 56, vram: 8, ram: 16 }, demand: 58, rt: true, fpsCap: 60, config: null },
    { match: /baldur'?s gate 3/i, name: "Baldur's Gate 3", genre: 'RPG',
      min: { gpu: 36, vram: 4, ram: 8 }, rec: { gpu: 56, vram: 8, ram: 16 }, demand: 55, rt: false, fpsCap: 144,
      config: { type: 'json', paths: ['%LOCALAPPDATA%\\Larian Studios\\Baldur\'s Gate 3\\PlayerProfiles\\Public\\graphicSettings.lsx'],
        keys: {}, values: {}, note: 'LSX format — checklist only.' } },
    { match: /hogwarts legacy/i, name: 'Hogwarts Legacy', genre: 'RPG',
      min: { gpu: 42, vram: 6, ram: 16 }, rec: { gpu: 56, vram: 8, ram: 16 }, demand: 76, rt: true, fpsCap: 144,
      config: { type: 'ini', paths: ['%LOCALAPPDATA%\\Hogwarts Legacy\\Saved\\Config\\WindowsNoEditor\\GameUserSettings.ini'],
        keys: { texture: 'sg.TextureQuality', shadow: 'sg.ShadowQuality', effects: 'sg.EffectsQuality', aa: 'sg.AntiAliasingQuality' },
        values: { Low: '0', Medium: '1', High: '2', Ultra: '3' } } },
    { match: /starfield/i, name: 'Starfield', genre: 'RPG',
      min: { gpu: 48, vram: 8, ram: 16 }, rec: { gpu: 68, vram: 8, ram: 16 }, demand: 82, rt: false, fpsCap: 144, config: null },
    { match: /alan wake 2/i, name: 'Alan Wake 2', genre: 'Horror',
      min: { gpu: 56, vram: 6, ram: 16 }, rec: { gpu: 64, vram: 8, ram: 16 }, demand: 90, rt: true, fpsCap: 144, config: null },
    { match: /fortnite/i, name: 'Fortnite', genre: 'Battle Royale',
      min: { gpu: 26, vram: 2, ram: 8 }, rec: { gpu: 48, vram: 8, ram: 16 }, demand: 52, rt: true, fpsCap: 240,
      config: { type: 'ini', paths: ['%LOCALAPPDATA%\\FortniteGame\\Saved\\Config\\WindowsClient\\GameUserSettings.ini'],
        keys: { texture: 'sg.TextureQuality', shadow: 'sg.ShadowQuality', effects: 'sg.EffectsQuality', aa: 'sg.AntiAliasingQuality' },
        values: { Low: '0', Medium: '1', High: '2', Ultra: '3' } } },
    { match: /warzone|call of duty/i, name: 'Call of Duty: Warzone', genre: 'Shooter',
      min: { gpu: 34, vram: 4, ram: 8 }, rec: { gpu: 56, vram: 8, ram: 16 }, demand: 68, rt: false, fpsCap: 240, config: null },
    { match: /valorant/i, name: 'Valorant', genre: 'Shooter',
      min: { gpu: 15, vram: 1, ram: 4 }, rec: { gpu: 28, vram: 2, ram: 8 }, demand: 22, rt: false, fpsCap: 360, config: null },
    { match: /apex legends/i, name: 'Apex Legends', genre: 'Battle Royale',
      min: { gpu: 28, vram: 3, ram: 8 }, rec: { gpu: 44, vram: 8, ram: 16 }, demand: 48, rt: false, fpsCap: 240, config: null },
    { match: /witcher 3/i, name: 'The Witcher 3: Wild Hunt', genre: 'RPG',
      min: { gpu: 42, vram: 4, ram: 8 }, rec: { gpu: 56, vram: 8, ram: 16 }, demand: 62, rt: true, fpsCap: 144,
      config: { type: 'ini', paths: ['%USERPROFILE%\\Documents\\The Witcher 3\\user.settings'],
        keys: { texture: 'TextureQuality', shadow: 'ShadowQuality' },
        values: { Low: 'Low', Medium: 'Medium', High: 'High', Ultra: 'Ultra' } } },
    { match: /spider-man remastered|spider man remastered/i, name: "Marvel's Spider-Man Remastered", genre: 'Action',
      min: { gpu: 36, vram: 4, ram: 8 }, rec: { gpu: 56, vram: 8, ram: 16 }, demand: 66, rt: true, fpsCap: 144, config: null },
    { match: /forza horizon 5/i, name: 'Forza Horizon 5', genre: 'Racing',
      min: { gpu: 36, vram: 4, ram: 8 }, rec: { gpu: 56, vram: 8, ram: 16 }, demand: 60, rt: true, fpsCap: 240, config: null },
  ];

  function findGame(name) {
    if (!name) return null;
    return GAMES_DB.find(g => g.match.test(name)) || null;
  }

  function verdict(score) {
    if (score >= 90) return 'Excellent';
    if (score >= 75) return 'Great';
    if (score >= 60) return 'Good';
    if (score >= 45) return 'Playable';
    if (score >= 30) return 'Low settings';
    return 'Below minimum';
  }

  /**
   * specs: {gpu, vramGB, ramGB, width, height, refreshHz}
   * gameName: string
   */
  function recommend(specs, gameName) {
    const tier = gpuTier(specs.gpu);
    const db = findGame(gameName);
    const known = !!db;
    const demand = db ? db.demand : 55;
    const rec = db ? db.rec : { gpu: 55, vram: 8, ram: 16 };
    const min = db ? db.min : { gpu: 36, vram: 4, ram: 8 };
    const w = specs.width || 1920, h = specs.height || 1080;
    const resLabel = w + '×' + h;
    const pixels = (w * h) / (2560 * 1440); // relative to 1440p
    const refresh = specs.refreshHz || 60;
    const ram = specs.ramGB || 16;
    // Integrated GPUs share system RAM: estimate usable VRAM conservatively
    const vram = specs.vramGB || Math.min(4, Math.max(1, Math.round(ram / 4)));
    const up = upscalerFor(specs);

    // Performance score: GPU headroom vs demand at native res, VRAM/RAM penalties
    let score = 88 * Math.pow(tier.score / (demand * Math.pow(pixels, 0.3)), 0.55);
    if (vram < rec.vram) score -= (rec.vram - vram) * 4;
    if (ram < rec.ram) score -= 8;
    if (tier.score < min.gpu) score = Math.min(score, 38);
    score = Math.max(5, Math.min(99, Math.round(score)));

    // Base native FPS estimate at Balanced-ish settings
    const baseFps = Math.max(18, Math.round((tier.score / Math.max(20, demand)) * 78 / Math.pow(pixels, 0.35)));
    const range = (center, spread) => {
      const lo = Math.max(15, Math.round(center * (1 - spread)));
      const hi = Math.min(refresh, Math.max(lo + 5, Math.round(center * (1 + spread))));
      return lo + '–' + hi + ' FPS';
    };

    const texByVram = vram >= 12 ? 'Ultra' : vram >= 8 ? 'High' : vram >= 6 ? 'Medium' : 'Low';
    const stepDown = q => ({ Ultra: 'High', High: 'Medium', Medium: 'Low', Low: 'Low' }[q]);
    const stepUp = q => ({ Low: 'Medium', Medium: 'High', High: 'Ultra', Ultra: 'Ultra' }[q]);
    const rtCapable = /rtx|rx\s*[67]9|rx\s*9/i.test(specs.gpu || '') && tier.score >= 55;
    const hasRT = db ? db.rt : false;

    function preset(kind) {
      const mult = kind === 'Performance' ? 1.55 : kind === 'Quality' ? 0.68 : 1.0;
      const fpsCenter = baseFps * mult;
      const tex = kind === 'Performance' ? stepDown(texByVram) : kind === 'Quality' ? texByVram : texByVram;
      const shadows = kind === 'Performance' ? 'Low' : kind === 'Quality' ? (tier.score >= 70 ? 'Ultra' : 'High') : (tier.score >= 60 ? 'High' : 'Medium');
      const effects = kind === 'Performance' ? 'Medium' : kind === 'Quality' ? 'Ultra' : 'High';
      const upMode = kind === 'Performance'
        ? (baseFps < 60 ? up + ' Performance' : up + ' Balanced')
        : kind === 'Quality'
          ? (baseFps >= 95 ? 'Off (native) / ' + up + ' Quality' : up + ' Quality')
          : (baseFps >= 110 ? up + ' Quality' : up + ' Quality');
      const rt = !hasRT ? 'Not supported / Off'
        : !rtCapable ? 'Off'
        : kind === 'Performance' ? 'Off'
        : kind === 'Quality' ? (tier.score >= 85 ? 'High' : 'Medium')
        : (tier.score >= 75 ? 'Medium' : 'Low');
      const cap = Math.min(db && db.fpsCap ? db.fpsCap : refresh, refresh);
      return {
        name: kind,
        resolution: resLabel + (kind === 'Performance' && baseFps < 45 ? ' (consider 1920×1080)' : ''),
        textures: tex, shadows, effects,
        antiAliasing: upMode.startsWith('Off') ? 'TAA / SMAA High' : 'Built into ' + up,
        rayTracing: rt,
        upscaler: upMode,
        fpsCap: cap + ' FPS',
        vsync: refresh >= 120 ? 'Off (use G-Sync/FreeSync if available)' : 'On',
        expectedFps: range(fpsCenter, 0.16),
        fpsCenter: Math.round(fpsCenter),
      };
    }

    const presets = [preset('Performance'), preset('Balanced'), preset('Quality')];
    // Best fit: aim near refresh rate without wasting quality
    let best = 'Balanced';
    if (presets[1].fpsCenter < 55) best = 'Performance';
    else if (presets[2].fpsCenter >= Math.min(refresh, 90) && score >= 85) best = 'Quality';
    else if (presets[1].fpsCenter >= refresh * 0.95 && score >= 80) best = 'Quality';

    const bestPreset = presets.find(p => p.name === best);
    const reason = (specs.gpu || 'Your GPU') + ' + ' + resLabel + (refresh ? ' ' + refresh + 'Hz' : '') +
      ': ' + bestPreset.textures + ' textures, ' + bestPreset.upscaler +
      (hasRT ? ', ray tracing ' + bestPreset.rayTracing : '') +
      ' for ~' + bestPreset.expectedFps + '.';

    return {
      known, estimate: !known,
      gameName: db ? db.name : gameName,
      genre: db ? db.genre : null,
      score, verdict: verdict(score),
      gpuTierScore: tier.score, gpuKnown: tier.known,
      requirements: { min, rec },
      meetsMin: tier.score >= min.gpu && ram >= min.ram,
      meetsRec: tier.score >= rec.gpu && vram >= rec.vram && ram >= rec.ram,
      presets, bestFit: best, reason,
      config: db ? db.config : null,
      upscaler: up,
    };
  }

  function checklistText(rec, presetName) {
    const p = rec.presets.find(x => x.name === presetName) || rec.presets[1];
    return [
      rec.gameName + ' — ' + p.name + ' preset' + (rec.estimate ? ' (estimate)' : ''),
      'Resolution: ' + p.resolution,
      'Texture quality: ' + p.textures,
      'Shadows: ' + p.shadows,
      'Effects: ' + p.effects,
      'Anti-aliasing: ' + p.antiAliasing,
      'Ray tracing: ' + p.rayTracing,
      'Upscaler: ' + p.upscaler,
      'Frame rate cap: ' + p.fpsCap,
      'V-Sync: ' + p.vsync,
      'Expected: ' + p.expectedFps,
    ].join('\n');
  }

  return { GPU_TIERS, GAMES_DB, gpuTier, gpuVendor, upscalerFor, findGame, recommend, checklistText, verdict };
});
