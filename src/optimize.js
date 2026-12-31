'use strict';
/* Optimize PC — pure logic shared by Electron main, renderer and tests.
   Categorization is conservative: system processes are Protected and can never
   be paused/closed; browsers and unknown apps are Caution; only known
   non-essential background helpers are "Safe to pause". */
(function (global) {
  // Windows shell / search / security / driver-critical processes.
  // ABSOLUTELY protected: never selectable, never pausable — enforced in
  // the renderer AND re-checked in the main process before any action.
  // (Pausing Search/Start/shell pieces breaks Windows Search & the taskbar.)
  const PROTECTED = new Set([
    'system', 'registry', 'idle', 'smss', 'csrss', 'wininit', 'winlogon', 'services',
    'lsass', 'svchost', 'dwm', 'explorer', 'fontdrvhost', 'audiodg', 'msmpeng',
    'nissrv', 'securityhealthservice', 'securityhealthsystray', 'sgrmbroker',
    'spoolsv', 'spooler', 'searchindexer', 'searchhost', 'searchprotocolhost',
    'searchfilterhost', 'startmenuexperiencehost', 'shellexperiencehost',
    'textinputhost', 'ctfmon', 'conhost', 'dllhost', 'wmiprvse', 'trustedinstaller',
    'tiworker', 'memory compression', 'secure system', 'systemsettings', 'taskmgr',
    'runtimebroker', 'applicationframehost', 'lockapp', 'logonui', 'consent',
    'openwith', 'gamebar', 'gamebarftserver', 'gameinputsvc', 'gamingservices',
    'gamingservicesnet', 'wudfhost', 'dashost', 'backgroundtaskhost', 'smartscreen',
    'mpcmdrun', 'vssvc', 'lsaiso', 'fontdrvhost', 'dwm', 'winresume',
    'tofi launcher', 'games launcher', 'electron',
  ]);

  // Known non-essential background apps/helpers — safe to hold while gaming.
  const SAFE_PATTERNS = [
    [/^onedrive/i, 'OneDrive sync'],
    [/^(spotify|spotifywebhelper)/i, 'Spotify'],
    [/^discord/i, 'Discord'],
    [/^(ms-teams|teams|msteams)/i, 'Microsoft Teams'],
    [/^(slack|telegram|whatsapp|signal|skype|zoom)/i, 'Chat app'],
    [/^(adobe|acrotray|armsvc|ccxprocess|cclibrary|creative cloud|core sync)/i, 'Adobe helper'],
    [/^(officeclicktorun|msoffice|onenote|outlook)/i, 'Office helper'],
    [/^(googleupdate|googlecrashhandler|gupdate)/i, 'Google updater'],
    [/^(microsoftedgeupdate|edgeupdate|msedgewebview2)/i, 'Edge updater/helper'],
    [/^(braveupdate|opera.*update|firefox.*update)/i, 'Browser updater'],
    [/^(jusched|javaupdate|applemobiledevice|ituneshelper|bonjour)/i, 'Updater/helper'],
    [/^(dropbox|googledrivesync|googledrivefs|boxsync|megasync)/i, 'Cloud sync'],
    [/^(icue|razer|lghub|logioptions|steelseries|armourycrate|asus)/i, 'Peripheral helper'],
    [/^(spotify|tidal|deezer)/i, 'Music app'],
    [/^(qbittorrent|utorrent|bittorrent)/i, 'Torrent client'],
  ];

  // Browsers / productive apps: pausing freezes tabs/work — caution.
  const CAUTION_PATTERNS = [
    [/^(chrome|msedge|firefox|brave|opera|vivaldi|arc|librewolf|waterfox)$/i, 'Web browser — pausing freezes all tabs'],
    [/^(code|devenv|idea64|pycharm|webstorm|sublime_text|notepad\+\+)$/i, 'Editor/IDE — unsaved work may be affected'],
    [/^(winword|excel|powerpnt|photoshop|illustrator|premiere|afterfx|blender)$/i, 'Creative/office app — unsaved work may be affected'],
    [/^(obs64|obs32|streamlabs)/i, 'Streaming/recording app'],
    [/^(nvcontainer|nvidia|nvdisplay|nvtelemetry|atieclxx|atiesrxx|amdow|amdrssrcext|radeonsoftware|amdrsserv|igfx|igcctray|intelgraphics)/i, 'GPU driver helper — pausing can break display/overlay features'],
    [/^(nahimic|realtek|dolby|waves|creative|soundblaster|audiosrv)/i, 'Audio helper — pausing can break sound'],
    [/^(steam|steamwebhelper|epicgameslauncher|epicwebhelper|goggalaxy|galaxyclient|eadesktop|eabackgroundservice|battle\.net|riotclientservices)/i, 'Game store/launcher — pausing can break overlays & downloads'],
    [/^(widgets|widgetservice|yourphone|phoneexperiencehost|crossdeviceresume|xboxgamebarwidgets|gamebarpresencewriter)/i, 'Windows shell-adjacent — pausing can break taskbar/widgets'],
  ];

  function normalizeName(name) {
    return String(name || '').replace(/\.exe$/i, '').trim().toLowerCase();
  }

  /**
   * categorize(processName, opts {ownPid, pid, runningGameExeNames[]})
   * -> {category: 'safe'|'caution'|'protected', label, reason}
   */
  function categorize(name, opts) {
    opts = opts || {};
    const n = normalizeName(name);
    if (opts.pid != null && opts.ownPid != null && Number(opts.pid) === Number(opts.ownPid)) {
      return { category: 'protected', label: 'TOFI Launcher', reason: 'This launcher itself' };
    }
    const gameExes = (opts.runningGameExeNames || []).map(normalizeName);
    if (gameExes.includes(n)) {
      return { category: 'protected', label: 'Running game', reason: 'A game is currently running' };
    }
    if (PROTECTED.has(n)) {
      return { category: 'protected', label: 'System', reason: 'Windows system process — never touched' };
    }
    for (const [re, label] of SAFE_PATTERNS) {
      if (re.test(n)) return { category: 'safe', label, reason: 'Non-essential background app — safe to throttle while gaming' };
    }
    for (const [re, label] of CAUTION_PATTERNS) {
      if (re.test(n)) return { category: 'caution', label, reason: 'Pausing freezes it until resumed — use with care' };
    }
    return { category: 'caution', label: 'App', reason: 'Unknown app — pause only if you recognize it' };
  }

  /** Group raw processes [{pid,name,ramMB,cpuPct}] by app name, categorized. */
  function groupProcesses(processes, opts) {
    const groups = new Map();
    for (const p of processes || []) {
      const pid = Number(p.pid);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      const name = String(p.name || 'Unknown').replace(/\.exe$/i, '');
      const key = name.toLowerCase();
      if (!groups.has(key)) {
        const c = categorize(name, Object.assign({}, opts, { pid }));
        groups.set(key, {
          name, pids: [], count: 0, ramMB: 0, cpuPct: 0,
          category: c.category, label: c.label, reason: c.reason,
        });
      }
      const g = groups.get(key);
      // A group is protected if ANY of its processes is protected (e.g. own pid).
      const c = categorize(name, Object.assign({}, opts, { pid }));
      if (c.category === 'protected') { g.category = 'protected'; g.label = c.label; g.reason = c.reason; }
      g.pids.push(pid); g.count++;
      g.ramMB += Math.max(0, Number(p.ramMB) || 0);
      g.cpuPct += Math.max(0, Number(p.cpuPct) || 0);
    }
    const order = { safe: 0, caution: 1, protected: 2 };
    return [...groups.values()]
      .map(g => ({ ...g, ramMB: Math.round(g.ramMB), cpuPct: Math.round(g.cpuPct * 10) / 10 }))
      .sort((a, b) => order[a.category] - order[b.category] || b.ramMB - a.ramMB);
  }

  /** Validate a PID list from the renderer: integers only, deduped, capped. */
  function sanitizePids(pids) {
    if (!Array.isArray(pids)) return [];
    const out = [];
    for (const p of pids) {
      const n = Number(p);
      if (Number.isInteger(n) && n > 4 && n < 10000000 && !out.includes(n)) out.push(n);
      if (out.length >= 500) break;
    }
    return out;
  }


  /**
   * Wake-on-click decision (pure, unit-tested): given the foreground
   * window's process {pid, name} and the held set (Map pid->{name} or
   * array of {pid,name}), decide which held PIDs to resume. A held app
   * wakes when the user clicks/Alt-Tabs to it — its window becomes
   * foreground. Matching by PID, or by process name (clicking a tray/
   * taskbar icon may foreground a different PID of the same app, e.g.
   * Discord/Spotify multi-process) resumes the whole app group.
   * Returns {resumePids:[], name} — empty when nothing held is foreground.
   */
  function wakeDecision(foreground, paused) {
    const fg = foreground || {};
    const fgPid = Number(fg.pid);
    const fgName = normalizeName(fg.name);
    const entries = paused instanceof Map
      ? [...paused.entries()].map(([pid, v]) => ({ pid: Number(pid), name: (v && v.name) || '' }))
      : (Array.isArray(paused) ? paused.map(e => ({ pid: Number(e.pid), name: e.name || '' })) : []);
    if (!entries.length) return { resumePids: [], name: null };
    const hit = entries.find(e => e.pid === fgPid) ||
      (fgName ? entries.find(e => normalizeName(e.name) === fgName) : null);
    if (!hit) return { resumePids: [], name: null };
    const groupName = normalizeName(hit.name);
    const resumePids = entries
      .filter(e => e.pid === hit.pid || (groupName && normalizeName(e.name) === groupName))
      .map(e => e.pid);
    return { resumePids, name: hit.name || fg.name || 'App' };
  }


  /* ---- v1.5: suspend-count safety + gentle throttling ----
     NtSuspendProcess stacks: suspending an already-suspended process
     increments its suspend count, so ONE resume does not wake it.
     Rules: never suspend a pid that is already held-suspended, and
     resume in a loop until the API reports nothing left to resume
     (max 20), so stacked counts from older versions also drain. */
  function heldEntries(held) {
    if (held instanceof Map) return [...held.entries()].map(([pid, v]) => ({ pid: Number(pid), ...(v || {}) }));
    if (Array.isArray(held)) return held.map(e => ({ ...e, pid: Number(e.pid) }));
    return [];
  }
  /** Which pids may be suspended now vs skipped as already held. */
  function planPause(pids, held) {
    const byPid = new Map(heldEntries(held).map(e => [e.pid, e]));
    const toPause = [], skippedAlreadyHeld = [];
    for (const pid of sanitizePids(pids)) {
      const cur = byPid.get(pid);
      if (cur && cur.mode !== 'throttled') skippedAlreadyHeld.push(pid); // already frozen: never stack
      else toPause.push(pid); // not held, or throttled -> explicit manual freeze upgrade
    }
    return { toPause, skippedAlreadyHeld };
  }
  /** Which pids may be throttled now (skip anything already held). */
  function planThrottle(pids, held) {
    const heldPids = new Set(heldEntries(held).map(e => e.pid));
    const toThrottle = [], skippedAlreadyHeld = [];
    for (const pid of sanitizePids(pids)) {
      if (heldPids.has(pid)) skippedAlreadyHeld.push(pid); else toThrottle.push(pid);
    }
    return { toThrottle, skippedAlreadyHeld };
  }
  const MAX_RESUME_CALLS = 20;
  /** Resume loop decision: keep resuming while the last call succeeded
      (status 0 = one suspend level drained) and under the cap. */
  function shouldContinueResume(lastStatus, callsMade, max) {
    return lastStatus === 0 && callsMade < (max || MAX_RESUME_CALLS);
  }
  /** Pure model of draining a stacked suspend count (unit-tested). */
  function simulateResumeDrain(initialCount, max) {
    let remaining = Math.max(0, Math.floor(initialCount) || 0), calls = 0;
    while (remaining > 0 && shouldContinueResume(0, calls, max)) { remaining--; calls++; }
    return { calls, remaining, drained: remaining === 0 };
  }

  /* PowerShell script builders (pure strings, unit-tested; pids are
     validated integers before they ever reach these). */
  function suspendScript(pids, resume) {
    const clean = sanitizePids(pids);
    const head = [
      "$ErrorActionPreference='SilentlyContinue';",
      "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;",
      "public class GLProc{[DllImport(\"ntdll.dll\")]public static extern int NtSuspendProcess(IntPtr h);",
      "[DllImport(\"ntdll.dll\")]public static extern int NtResumeProcess(IntPtr h);",
      "[DllImport(\"kernel32.dll\")]public static extern IntPtr OpenProcess(int a,bool i,int p);",
      "[DllImport(\"kernel32.dll\")]public static extern bool CloseHandle(IntPtr h);}';",
      "$done=@();",
    ];
    if (!clean.length) return head.concat(["$done -join ','"]).join(' ');
    if (resume) {
      // Drain stacked suspend counts: loop until NtResumeProcess reports
      // an error (nothing left suspended) or the 20-call cap is hit.
      return head.concat([
        "foreach($pid2 in @(" + clean.join(',') + ")) {",
        "  $h=[GLProc]::OpenProcess(0x0800,$false,$pid2);",
        "  if($h -ne [IntPtr]::Zero){ $count=0;",
        "    for($i=0;$i -lt " + MAX_RESUME_CALLS + ";$i++){ $st=[GLProc]::NtResumeProcess($h); if($st -ne 0){break}; $count++ };",
        "    if($count -gt 0){$done+=\"$($pid2):$count\"}; [GLProc]::CloseHandle($h)|Out-Null }",
        "}",
        "$done -join ','",
      ]).join(' ');
    }
    return head.concat([
      "foreach($pid2 in @(" + clean.join(',') + ")) {",
      "  $h=[GLProc]::OpenProcess(0x0800,$false,$pid2);",
      "  if($h -ne [IntPtr]::Zero){ if([GLProc]::NtSuspendProcess($h) -eq 0){$done+=$pid2}; [GLProc]::CloseHandle($h)|Out-Null }",
      "}",
      "$done -join ','",
    ]).join(' ');
  }

  /** Gentle throttle: BelowNormal priority + Efficiency Mode (EcoQoS via
      SetProcessInformation/ProcessPowerThrottling). Apps stay responsive.
      Throttle output per pid: pid:prevPriority:ecoOk:priorityOk
      Restore output per pid:  pid:priorityOk:ecoOffOk */
  function throttleScript(entries, restore) {
    const clean = (Array.isArray(entries) ? entries : [])
      .map(e => (typeof e === 'number' ? { pid: e } : e))
      .filter(e => e && Number.isInteger(Number(e.pid)) && Number(e.pid) > 4 && Number(e.pid) < 10000000)
      .map(e => ({ pid: Number(e.pid), prevPriority: Number(e.prevPriority) || 0 }));
    const head = [
      "$ErrorActionPreference='SilentlyContinue';",
      "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;",
      "public struct TOFIThrottleState{public uint Version;public uint ControlMask;public uint StateMask;}",
      "public class TOFIProc{",
      "[DllImport(\"kernel32.dll\")]public static extern IntPtr OpenProcess(int a,bool i,int p);",
      "[DllImport(\"kernel32.dll\")]public static extern bool CloseHandle(IntPtr h);",
      "[DllImport(\"kernel32.dll\")]public static extern uint GetPriorityClass(IntPtr h);",
      "[DllImport(\"kernel32.dll\")]public static extern bool SetPriorityClass(IntPtr h,uint c);",
      "[DllImport(\"kernel32.dll\")]public static extern bool SetProcessInformation(IntPtr h,int cls,ref TOFIThrottleState info,uint size);",
      "public static bool Eco(IntPtr h,bool on){var s=new TOFIThrottleState();s.Version=1;s.ControlMask=1;s.StateMask=on?1u:0u;",
      "return SetProcessInformation(h,4,ref s,(uint)Marshal.SizeOf(typeof(TOFIThrottleState)));}}';",
      "$done=@();",
    ];
    if (!clean.length) return head.concat(["$done -join ','"]).join(' ');
    if (restore) {
      const pairs = clean.map(e => '@(' + e.pid + ',' + (e.prevPriority || 32) + ')').join(',');
      return head.concat([
        "foreach($pair in @(" + pairs + ")) { $pid2=$pair[0]; $prev=$pair[1];",
        "  $h=[TOFIProc]::OpenProcess(0x1200,$false,$pid2);",
        "  if($h -ne [IntPtr]::Zero){ $pri=[TOFIProc]::SetPriorityClass($h,[uint32]$prev);",
        "    $eco=[TOFIProc]::Eco($h,$false);",
        "    $done+=\"$($pid2):$(if($pri){1}else{0}):$(if($eco){1}else{0})\"; [TOFIProc]::CloseHandle($h)|Out-Null }",
        "}",
        "$done -join ','",
      ]).join(' ');
    }
    return head.concat([
      "foreach($pid2 in @(" + clean.map(e => e.pid).join(',') + ")) {",
      "  $h=[TOFIProc]::OpenProcess(0x1200,$false,$pid2);",
      "  if($h -ne [IntPtr]::Zero){ $prev=[TOFIProc]::GetPriorityClass($h);",
      "    $pri=[TOFIProc]::SetPriorityClass($h,16384);", // BELOW_NORMAL_PRIORITY_CLASS
      "    $eco=[TOFIProc]::Eco($h,$true);",
      "    if($pri -or $eco){$done+=\"$($pid2):$prev`:$(if($eco){1}else{0}):$(if($pri){1}else{0})\"};",
      "    [TOFIProc]::CloseHandle($h)|Out-Null }",
      "}",
      "$done -join ','",
    ]).join(' ');
  }

  /** Foreground watcher script: outputs ONLY the foreground pid, once a
      second. Deliberately no process-name lookup in the loop (that cost
      CPU every tick) — name/group matching happens in Node from the
      held-apps map. Only runs while something is held/throttled. */
  function foregroundWatcherScript() {
    return [
      "$ErrorActionPreference='SilentlyContinue';",
      "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;",
      "public class TOFIFg{[DllImport(\"user32.dll\")]public static extern IntPtr GetForegroundWindow();",
      "[DllImport(\"user32.dll\")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);}';",
      "while($true){",
      "  $h=[TOFIFg]::GetForegroundWindow(); $p=[uint32]0;",
      "  if($h -ne [IntPtr]::Zero){ [TOFIFg]::GetWindowThreadProcessId($h,[ref]$p)|Out-Null };",
      "  [Console]::Out.WriteLine($p); [Console]::Out.Flush();",
      "  Start-Sleep -Milliseconds 1000",
      "}",
    ].join(' ');
  }

  /**
   * Temp/cache categories. Paths use %ENV% placeholders expanded in main.
   * Only these whitelisted locations are ever scanned/cleaned — never
   * Documents/Downloads/personal files. `filesOnly` patterns limit deletion
   * to matching file names inside the folder.
   */
  const TEMP_CATEGORIES = [
    { id: 'user-temp', label: 'User temp files', icon: '🗑️', defaultOn: true,
      paths: ['%TEMP%'], note: 'Temporary files from apps (%TEMP%). Locked/in-use files are skipped.' },
    { id: 'windows-temp', label: 'Windows temp files', icon: '🪟', defaultOn: true,
      paths: ['C:\\Windows\\Temp'], note: 'C:\\Windows\\Temp — may need admin; inaccessible files are skipped and reported.' },
    { id: 'shader-cache', label: 'DirectX / GPU shader cache', icon: '🎨', defaultOn: true,
      paths: ['%LOCALAPPDATA%\\D3DSCache', '%LOCALAPPDATA%\\NVIDIA\\DXCache', '%LOCALAPPDATA%\\NVIDIA\\GLCache',
        '%LOCALAPPDATA%\\AMD\\DxCache', '%LOCALAPPDATA%\\AMD\\GLCache', '%LOCALAPPDATA%\\Intel\\ShaderCache'],
      note: 'Games rebuild shaders after cleaning (first launch may stutter briefly).' },
    { id: 'thumbnail-cache', label: 'Thumbnail cache', icon: '🖼️', defaultOn: true,
      paths: ['%LOCALAPPDATA%\\Microsoft\\Windows\\Explorer'], filesOnly: /^(thumbcache|iconcache).*\.db$/i,
      note: 'Explorer thumbnail/icon databases — rebuilt automatically.' },
    { id: 'windows-update', label: 'Windows Update download cache', icon: '⬇️', defaultOn: false,
      paths: ['C:\\Windows\\SoftwareDistribution\\Download'],
      note: 'Downloaded update files. Off by default; may need admin and Windows may re-download.' },
    { id: 'recycle-bin', label: 'Recycle Bin', icon: '♻️', defaultOn: false, recycleBin: true,
      paths: [], note: 'Permanently empties the Recycle Bin on all drives. Off by default.' },
  ];

  function tempCategory(id) { return TEMP_CATEGORIES.find(c => c.id === id) || null; }

  function fmtMB(mb) {
    if (mb == null || isNaN(mb)) return '—';
    if (mb < 1) return Math.round(mb * 1024) + ' KB';
    if (mb < 1024) return (Math.round(mb * 10) / 10) + ' MB';
    return (Math.round(mb / 102.4) / 10) + ' GB';
  }

  const api = {
    PROTECTED, categorize, groupProcesses, sanitizePids, normalizeName, wakeDecision,
    heldEntries, planPause, planThrottle, shouldContinueResume, simulateResumeDrain,
    MAX_RESUME_CALLS, suspendScript, throttleScript, foregroundWatcherScript,
    TEMP_CATEGORIES, tempCategory, fmtMB,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.GLOptimize = api;
})(typeof window !== 'undefined' ? window : globalThis);
