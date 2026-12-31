'use strict';
/* Game banner art derivation — pure logic shared by Electron main, renderer
   and tests. Priority (handled by callers): local Steam librarycache art,
   then Steam CDN art by appid, then the exe's own icon, then a purple
   gradient with initials. Known titles map to their Steam appid so Epic /
   GOG / manual copies get real banners too. Titles with no Steam release
   (Fortnite, Valorant, Alan Wake 2, Minecraft, Roblox…) intentionally
   have no appid and fall back to the exe icon / gradient. */
(function (global) {
  const CDN = 'https://cdn.akamai.steamstatic.com/steam/apps/';

  // [title pattern, Steam appid]
  const STEAM_APPIDS = [
    [/grand theft auto v|gta\s*v\b/i, 271590],
    [/grand theft auto iv|gta\s*iv\b/i, 12210],
    [/cyberpunk/i, 1091500],
    [/mafia ii:?\s*definitive edition/i, 1030830], // verified via SteamDB
    [/mafia ii(?!\w)/i, 50130], // Mafia II (Classic), verified via SteamDB
    [/red dead redemption 2|rdr2/i, 1174180],
    [/elden ring/i, 1245620],
    [/baldur'?s gate 3/i, 1086940],
    [/hogwarts legacy/i, 990080],
    [/starfield/i, 1716740],
    [/call of duty|warzone|modern warfare|black ops/i, 1938090],
    [/apex legends/i, 1172470],
    [/witcher 3/i, 292030],
    [/spider-man remastered|spider man remastered/i, 1817070],
    [/spider-man:? miles morales/i, 1817190],
    [/forza horizon 5/i, 1551360],
    [/forza horizon 4/i, 1293830],
    [/ea sports fc 25|fc 25/i, 2669320],
    [/fifa 23/i, 1811260],
    [/counter-strike 2|cs2/i, 730],
    [/dota 2/i, 570],
    [/pubg|playerunknown/i, 578080],
    [/rocket league/i, 252950],
    [/destiny 2/i, 1085660],
    [/^rust$/i, 252490],
    [/terraria/i, 105600],
    [/stardew valley/i, 413150],
    [/hollow knight/i, 367520],
    [/^hades( ii)?$/i, 1145360],
    [/dead by daylight/i, 381210],
    [/rainbow six siege/i, 359550],
    [/overwatch 2/i, 2357570],
    [/palworld/i, 1623730],
    [/helldivers 2/i, 553850],
    [/black myth:?\s*wukong/i, 2358720],
    [/space marine 2/i, 2183900],
    [/s\.?t\.?a\.?l\.?k\.?e\.?r\.? 2/i, 1643320],
    [/marvel rivals/i, 2767030],
    [/path of exile 2/i, 2694490],
    [/path of exile/i, 238960],
    [/warframe/i, 230410],
    [/team fortress 2/i, 440],
    [/left 4 dead 2/i, 550],
    [/portal 2/i, 620],
    [/skyrim/i, 489830],
    [/fallout 4/i, 377160],
    [/doom eternal/i, 782330],
    [/resident evil 4/i, 2050650],
    [/resident evil village/i, 1196590],
    [/tekken 8/i, 1778820],
    [/street fighter 6/i, 1364780],
    [/mortal kombat 1/i, 1971870],
    [/assetto corsa/i, 244210],
    [/euro truck simulator 2/i, 227300],
    [/cities:?\s*skylines( ii)?/i, 255710],
    [/civilization vi|civilization 6/i, 289070],
    [/age of empires iv|age of empires 4/i, 1466860],
    [/microsoft flight simulator/i, 1250410],
    [/need for speed heat/i, 1222680],
    [/need for speed unbound/i, 1846380],
    [/efootball/i, 1665460],
    [/fall guys/i, 1097150],
    [/among us/i, 945360],
    [/phasmophobia/i, 739630],
    [/lethal company/i, 1966720],
    [/the last of us/i, 1888930],
    [/god of war ragnar/i, 2322010],
    [/god of war/i, 1593500],
    [/horizon zero dawn/i, 1151640],
    [/horizon forbidden west/i, 2420110],
    [/days gone/i, 1259420],
    [/uncharted/i, 1659420],
    [/ghost of tsushima/i, 2215430],
    [/lies of p/i, 1627720],
    [/sekiro/i, 814380],
    [/dark souls iii|dark souls 3/i, 374320],
    [/armored core vi|armored core 6/i, 1888160],
    [/persona 5 royal/i, 1687950],
    [/like a dragon:?\s*infinite wealth/i, 2072450],
    [/yakuza:?\s*like a dragon/i, 1235140],
    [/final fantasy xvi|final fantasy 16/i, 2515020],
    [/final fantasy vii remake/i, 1462040],
    [/diablo iv|diablo 4/i, 2344520],
    [/diablo ii|diablo 2/i, 2536520],
    [/far cry 6/i, 2369390],
    [/watch dogs/i, 243470],
    [/the division 2/i, 2221490],
    [/anno 1800/i, 916440],
    [/crusader kings iii|crusader kings 3/i, 1158310],
    [/hearts of iron iv|hearts of iron 4/i, 394360],
    [/total war:?\s*warhammer iii/i, 1142710],
    [/football manager 2024/i, 2252570],
    [/f1 24/i, 2488620],
    [/f1 23/i, 2108330],
    [/wwe 2k24/i, 2315690],
    [/nba 2k25/i, 2878980],
    [/nba 2k24/i, 2338770],
  ];

  function appidForName(name) {
    if (!name) return null;
    for (const [re, id] of STEAM_APPIDS) if (re.test(name)) return id;
    return null;
  }

  function isValidAppid(id) {
    const n = Number(id);
    return Number.isInteger(n) && n > 0 && n < 100000000 ? n : null;
  }

  /** CDN art URLs for an appid (portrait card cover + wide banner). */
  function bannerUrls(appid) {
    const id = isValidAppid(appid);
    if (!id) return { cover: null, banner: null, capsule: null };
    return {
      cover: CDN + id + '/library_600x900.jpg',   // portrait, card art
      banner: CDN + id + '/header.jpg',           // wide, detail drawer
      capsule: CDN + id + '/capsule_616x353.jpg', // wide fallback
    };
  }

  /**
   * Derive art for a game record {name, appid?, cover?, banner?}.
   * Existing local/custom cover paths are kept; missing art is filled
   * from the appid (stored or title-mapped) via CDN URLs.
   */
  function deriveArt(game) {
    const g = game || {};
    const appid = isValidAppid(g.appid) || appidForName(g.name);
    const urls = bannerUrls(appid);
    return {
      appid: appid || null,
      cover: g.cover || urls.cover,
      banner: g.banner || urls.banner,
      capsule: urls.capsule,
    };
  }


  function isPortraitArt(src) { return /library_600x900/i.test(String(src || '')); }
  function isWideArt(src) { return /(header|capsule_616x353|library_hero)/i.test(String(src || '')); }

  /**
   * Ordered art fallback chain with fit mode per step.
   * Card (portrait area): ALL art fills the portrait banner area
   * edge-to-edge (object-fit:cover, center) — local portrait -> CDN
   * portrait -> wide header/capsule center-cropped to fill -> exe icon
   * (centered on the purple gradient, which fills the area) -> initials.
   * Drawer (landscape area): wide header/capsule cover-fit first, then
   * portrait cover-fit, then icon.
   * Steps: [{src, fit:'cover', kind:'portrait'|'wide'|'icon'}] — every step fills its area
   * src may be a local path or https URL; icon step has src:null.
   */
  function artSteps(game, mode) {
    const g = game || {};
    const art = deriveArt(g);
    const urls = bannerUrls(art.appid);
    const steps = [];
    const seen = new Set();
    const push = (src, fit, kind) => {
      if (!src || seen.has(src)) return;
      seen.add(src); steps.push({ src, fit, kind });
    };
    const localPortrait = isPortraitArt(g.cover) ? g.cover : null;
    const customCover = g.cover && !isPortraitArt(g.cover) && !isWideArt(g.cover) &&
      !/^https?:/i.test(g.cover) ? g.cover : null; // user-picked image: respect as-is
    const wideLocal = isWideArt(g.banner) ? g.banner : (isWideArt(g.cover) ? g.cover : null);
    if (mode === 'drawer') {
      push(wideLocal, 'cover', 'wide');
      push(urls.banner, 'cover', 'wide');
      push(urls.capsule, 'cover', 'wide');
      push(localPortrait, 'cover', 'portrait');
      push(urls.cover, 'cover', 'portrait');
      push(customCover, 'cover', 'portrait');
    } else {
      push(localPortrait, 'cover', 'portrait');
      push(customCover, 'cover', 'portrait');
      push(urls.cover, 'cover', 'portrait');
      push(urls.banner, 'cover', 'wide');
      push(wideLocal, 'cover', 'wide');
      push(urls.capsule, 'cover', 'wide');
    }
    if (g.exePath) steps.push({ src: null, fit: 'cover', kind: 'icon' });
    return steps;
  }

  const api = { CDN, STEAM_APPIDS, appidForName, isValidAppid, bannerUrls, deriveArt, artSteps, isPortraitArt, isWideArt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.GLBanners = api;
})(typeof window !== 'undefined' ? window : globalThis);
