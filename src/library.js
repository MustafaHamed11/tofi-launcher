'use strict';
/* Library hygiene — pure logic shared by Electron main and tests.
   Deleted/uninstalled games must disappear from the launcher, but a game
   on a temporarily disconnected external drive must NOT be deleted:
   it is kept and flagged driveOffline until the drive comes back.
   Manually removed games go on an ignore list so scans never re-add them. */
(function (global) {
  const norm = p => String(p || '').replace(/\//g, '\\').toLowerCase();

  /** Root that must exist for a path to be reachable at all:
      "E:\\Games\\x.exe" -> "E:\\", "\\\\NAS\\share\\x" -> "\\\\NAS\\share\\",
      "/home/x" -> "/". Returns null for relative/empty paths. */
  function driveRoot(p) {
    const s = String(p || '');
    const drive = s.match(/^([a-zA-Z]:)[\\/]/);
    if (drive) return drive[1] + '\\';
    const unc = s.match(/^(\\\\[^\\]+\\[^\\]+)[\\/]/);
    if (unc) return unc[1] + '\\';
    if (s.startsWith('/')) return '/';
    return null;
  }

  /** Steam manifest path for a game installed under ...\steamapps\common\<dir>,
      or null when the game is not in a Steam library layout / has no appid. */
  function steamManifestPath(game) {
    if (!game || !game.appid) return null;
    const base = String(game.installPath || game.exePath || '');
    const m = base.match(/^(.*[\\/]steamapps)[\\/]common[\\/]/i);
    if (!m) return null;
    const sep = base.includes('\\') ? '\\' : '/';
    return m[1] + sep + 'appmanifest_' + game.appid + '.acf';
  }

  /**
   * Decide one game's fate.
   * exists(path) -> bool (injected; fs.existsSync in main).
   * Returns { status: 'ok' | 'offline' | 'gone', reason }.
   * - offline: the drive/share itself is missing -> keep, flag, disable Play.
   * - gone: drive is there but exe/install files (or Steam manifest) are not.
   */
  function validateGame(game, exists) {
    const paths = [game && game.exePath, game && game.installPath].filter(Boolean);
    if (!paths.length) return { status: 'gone', reason: 'no-path' };
    // Offline drive check first: never delete because a drive is unplugged.
    for (const p of paths) {
      const root = driveRoot(p);
      if (root && !exists(root)) return { status: 'offline', reason: 'drive-offline' };
    }
    const manifest = steamManifestPath(game);
    if (manifest && !exists(manifest)) return { status: 'gone', reason: 'steam-manifest-missing' };
    if (game.exePath) {
      return exists(game.exePath)
        ? { status: 'ok', reason: 'exe-found' }
        : { status: 'gone', reason: 'exe-missing' };
    }
    return exists(game.installPath)
      ? { status: 'ok', reason: 'install-found' }
      : { status: 'gone', reason: 'install-missing' };
  }

  /**
   * Prune a games array in place-ish: returns { games (kept, with
   * driveOffline flags updated), removed: [{id,name,reason}], offline: [names] }.
   */
  function pruneLibrary(games, exists) {
    const kept = [], removed = [], offline = [];
    for (const g of Array.isArray(games) ? games : []) {
      const v = validateGame(g, exists);
      if (v.status === 'gone') { removed.push({ id: g.id, name: g.name, reason: v.reason }); continue; }
      g.driveOffline = v.status === 'offline';
      if (g.driveOffline) offline.push(g.name);
      kept.push(g);
    }
    return { games: kept, removed, offline };
  }

  /** Identity keys used for the ignore list (any one match = same game). */
  function ignoreKeys(game) {
    const keys = [];
    if (!game) return keys;
    if (game.id) keys.push('id:' + game.id);
    if (game.exePath) keys.push('exe:' + norm(game.exePath));
    if (game.appid && game.platform) keys.push('app:' + String(game.platform).toLowerCase() + ':' + game.appid);
    if (game.name && game.platform) keys.push('name:' + String(game.platform).toLowerCase() + ':' + String(game.name).toLowerCase());
    return keys;
  }

  function isIgnored(game, ignoredGames) {
    if (!Array.isArray(ignoredGames) || !ignoredGames.length) return false;
    const keys = new Set(ignoreKeys(game));
    return ignoredGames.some(entry => ignoreKeys(entry).some(k => keys.has(k)));
  }

  /** Scan results minus ignored games. */
  function filterIgnored(found, ignoredGames) {
    return (Array.isArray(found) ? found : []).filter(g => !isIgnored(g, ignoredGames));
  }

  /** The ignore-list entry stored when a game is manually removed. */
  function ignoreEntry(game) {
    return {
      id: game.id || null, name: game.name || '', platform: game.platform || 'PC',
      exePath: game.exePath || null, installPath: game.installPath || null,
      appid: game.appid || null, ignoredAt: Date.now(),
    };
  }

  const api = { driveRoot, steamManifestPath, validateGame, pruneLibrary, ignoreKeys, isIgnored, filterIgnored, ignoreEntry };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.GLLibrary = api;
})(typeof window !== 'undefined' ? window : globalThis);
