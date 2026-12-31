/* Parsers: Steam VDF/ACF, INI, generic config key replace. UMD. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GLParsers = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Parse Valve KeyValues (libraryfolders.vdf / appmanifest_*.acf) into nested object.
  function parseKeyValues(text) {
    const tokens = [];
    const re = /"((?:\\.|[^"\\])*)"|([{}])/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[2]) tokens.push(m[2]);
      else tokens.push(m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
    }
    let i = 0;
    function parseBlock() {
      const obj = {};
      while (i < tokens.length) {
        const key = tokens[i++];
        if (key === '}') break;
        if (key === '{') continue;
        const next = tokens[i];
        if (next === '{') { i++; obj[key] = parseBlock(); }
        else if (next !== undefined && next !== '}') { obj[key] = tokens[i++]; }
        else obj[key] = '';
      }
      return obj;
    }
    return parseBlock();
  }

  function steamLibraries(vdfText) {
    const root = parseKeyValues(vdfText);
    const libs = [];
    const lf = root.libraryfolders || root.LibraryFolders || {};
    for (const k of Object.keys(lf)) {
      const v = lf[k];
      if (typeof v === 'string') libs.push(v);
      else if (v && typeof v.path === 'string') libs.push(v.path);
    }
    return libs;
  }

  function parseAppManifest(acfText) {
    const root = parseKeyValues(acfText);
    const s = root.AppState || {};
    return {
      appid: s.appid || null,
      name: s.name || null,
      installdir: s.installdir || null,
      sizeBytes: s.SizeOnDisk ? Number(s.SizeOnDisk) : null,
    };
  }

  function parseIni(text) {
    const out = {};
    let section = '';
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith(';') || line.startsWith('#')) continue;
      const sec = line.match(/^\[(.+)\]$/);
      if (sec) { section = sec[1]; continue; }
      const kv = line.match(/^([^=]+)=(.*)$/);
      if (kv) out[(section ? section + '.' : '') + kv[1].trim()] = kv[2].trim();
    }
    return out;
  }

  /**
   * Replace key values in ini/xml/json-ish text. keys: {logical: actualKey},
   * values: preset quality -> file value, chosen: {logical: qualityLabel}
   * Returns {text, changed:[actualKeys]} — only replaces existing keys, never invents structure.
   */
  function applyConfigValues(text, type, keys, values, chosen) {
    let out = text;
    const changed = [];
    for (const logical of Object.keys(keys || {})) {
      const quality = chosen[logical];
      if (!quality || !(quality in (values || {}))) continue;
      const actual = keys[logical];
      const val = String(values[quality]);
      const esc = actual.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      let replaced = false;
      if (type === 'xml') {
        // <Key value="x"/> or <Key>x</Key>
        out = out.replace(new RegExp('(<\\s*' + esc + '\\b[^>]*\\bvalue\\s*=\\s*")[^"]*(")', 'i'),
          (m, a, b) => { replaced = true; return a + val + b; });
        if (!replaced) out = out.replace(new RegExp('(<\\s*' + esc + '\\s*>)[^<]*(</\\s*' + esc + '\\s*>)', 'i'),
          (m, a, b) => { replaced = true; return a + val + b; });
      } else if (type === 'json') {
        out = out.replace(new RegExp('("' + esc + '"\\s*:\\s*)("[^"]*"|\\d+)', 'i'),
          (m, a) => { replaced = true; return a + (isNaN(Number(val)) ? '"' + val + '"' : val); });
      } else { // ini / user.settings style key=value or key value
        out = out.replace(new RegExp('^(\\s*' + esc + '\\s*=\\s*).*$', 'im'),
          (m, a) => { replaced = true; return a + val; });
        if (!replaced) out = out.replace(new RegExp('^(\\s*' + esc + '\\s+).*$', 'im'),
          (m, a) => { replaced = true; return a + val; });
      }
      if (replaced) changed.push(actual);
    }
    return { text: out, changed };
  }

  return { parseKeyValues, steamLibraries, parseAppManifest, parseIni, applyConfigValues };
});
