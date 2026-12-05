// Stage 2: boots Alpine Linux (i386) inside v86 (WebAssembly x86 emulator), serial console in xterm.js.
// Loaded lazily: starts when the app runs standalone (home-screen) or with ?linux=1 for testing.
// The terminal is hidden by default (toggle "טרמינל"); action buttons run predefined commands silently.
(function () {
  'use strict';
  var started = false;
  var testMode = /[?&]linux=1\b/.test(location.search);
  var status = function (s, t) { if (window.pwaLinuxStatus) window.pwaLinuxStatus(s, t); };
  var $ = function (id) { return document.getElementById(id); };
  // Tolerate an older/newer index.html (e.g. a stale service-worker cache): missing optional UI is a no-op.
  var NOOP = document.createElement('div');
  var $o = function (id) { return document.getElementById(id) || NOOP; };

  // Network relay (Wisp over WebSocket). Order: `?relay=wisps://…` (testing) > manual "network off" >
  // live baton (BATON_URL, published by the torrent-relay baton) > RELAY_DEFAULT (build time) > none.
  var RELAY_DEFAULT = '';
  var BATON_URL = 'https://raw.githubusercontent.com/fire17/torrent-relay/baton/baton.json';
  var BATON_API = 'https://api.github.com/repos/fire17/torrent-relay/contents/baton.json?ref=baton';
  var NET_KEY = 'pwalinux.net';            // localStorage: 'off' = user switched the network off
  var RELAY = '', NET = { source: 'none', until: null };
  var isWisp = function (r) { return /^wisps?:\/\/[^\s]+$/.test(r || ''); };
  var netOff = function () { try { return localStorage.getItem(NET_KEY) === 'off'; } catch (e) { return false; } };
  function withTimeout(p, ms) { return Promise.race([p, new Promise(function (_, no) { setTimeout(function () { no(new Error('timeout')); }, ms); })]); }
  // Resolve the relay before the VM boots (v86 reads net_device once). Never blocks boot for more than ~5 s.
  function resolveRelay() {
    var m = /[?&]relay=([^&]+)/.exec(location.search);
    if (m) { var r = decodeURIComponent(m[1]); if (isWisp(r)) { RELAY = r; NET.source = 'param'; } return Promise.resolve(); }
    if (netOff()) { NET.source = 'off'; return Promise.resolve(); }
    var bust = Math.floor(Date.now() / 30000);   // raw.githubusercontent caches ~5 min; a changing query keeps it fresh
    // Use a baton only if it's unexpired AND its tunnel answers /health (a stale baton.json can't hang the network check).
    function tryBaton(b) {
      if (!b || !b.url || (b.expires && Date.parse(b.expires) < Date.now())) return Promise.reject(new Error('no live baton'));
      var wss = String(b.url);
      return withTimeout(fetch('https://' + wss.split('/')[2] + '/health', { cache: 'no-store' }), 4000).then(function (h) {
        if (!h.ok) throw new Error('baton down');
        RELAY = wss.replace(/^wss:/, 'wisps:').replace(/^ws:/, 'wisp:'); NET.source = 'baton'; NET.until = b.expires || null;
      });
    }
    // raw's CDN can still lag the branch head; fall back ONCE to the GitHub contents API (CORS-enabled, 60 req/h per IP).
    function fromApi() {
      return withTimeout(fetch(BATON_API, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } })
        .then(function (r) { return r.ok ? r.json() : null; }), 4000)
        .then(function (j) { return j && j.content ? JSON.parse(atob(String(j.content).replace(/\s/g, ''))) : null; });
    }
    return withTimeout(fetch(BATON_URL + '?t=' + bust, { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }), 4000)
      .then(tryBaton)
      .catch(function () { return fromApi().then(tryBaton); })
      .catch(function () { if (isWisp(RELAY_DEFAULT)) { RELAY = RELAY_DEFAULT; NET.source = 'default'; } });
  }
  function netLabel() {
    if (NET.source === 'off') return 'רשת כבויה (ידנית)';
    if (!RELAY) return 'אין רשת עדיין (אין באטון פעיל)';
    if (NET.source === 'baton') return 'באטון' + (NET.until ? ' עד ' + new Date(NET.until).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }) : '');
    return NET.source === 'param' ? 'ריליי מה-URL' : 'ריליי ברירת מחדל';
  }

  // Predefined actions: one line each. `cmd` runs in /bin/sh on the VM; `parse(out)` turns its stdout
  // (trimmed, \r removed) into the short result line. `cmd: null` = no VM call (parse gets '').
  var ACTIONS = [
    { label: 'מידע מערכת',
      cmd: 'echo "$(uname -r) $(cat /etc/alpine-release) $(free -m | awk \'/^Mem:/{print $3"/"$2}\')"',
      parse: function (o) { var p = o.split(/\s+/); return 'Alpine ' + p[1] + ' · kernel ' + p[0] + ' · RAM ' + p[2] + ' MB'; } },
    { label: 'בדיקת רשת', timeout: 45000,
      // wget's own exit code decides (no pipe hiding it); stderr is discarded, so error text can't look like success.
      cmd: function () { return RELAY ? 'udhcpc -n -q -t 3 -i eth0 >/dev/null 2>&1 || exit 2; wget -q -T 10 -O /tmp/.pwl_net http://example.com 2>/dev/null || exit 3; head -c 300 /tmp/.pwl_net; rm -f /tmp/.pwl_net' : null; },
      parse: function (o, code) {
        if (!RELAY) return netLabel();
        if (code === 2) return 'אין חיבור (DHCP נכשל) · ' + netLabel();
        if (code !== 0) return 'אין חיבור (קוד ' + code + ') · ' + netLabel();
        var t = (/<title>([^<]*)<\/title>/i.exec(o) || [0, o.replace(/<[^>]*>/g, ' ')])[1].replace(/\s+/g, ' ').trim();
        return 'מחובר ✓ ' + t.slice(0, 30) + ' · ' + netLabel();
      } }
  ];
  // Exact shell prompt from /init (hostname pwalinux, root in ~): "pwalinux:~# ".
  var PROMPT = /(^|\n)pwalinux:[^\n#]*# $/;

  function loadScript(src) {
    return new Promise(function (ok, fail) {
      var s = document.createElement('script');
      s.src = src; s.onload = ok; s.onerror = function () { fail(new Error('load ' + src)); };
      document.head.appendChild(s);
    });
  }
  function loadCss(href) {
    var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l);
  }

  function start() {
    if (started) return; started = true;
    if (testMode && $('sheet')) $('sheet').classList.remove('show');
    $o('linuxCtl').hidden = false;
    var t0 = performance.now();
    status('booting', 'לינוקס: עולה…');
    loadCss('vendor/xterm.css');
    Promise.all([loadScript('vendor/xterm.js'), loadScript('v86/libv86.js'), resolveRelay()])
      .then(function () { window.pwaLinuxRelay = RELAY ? RELAY.replace(/\?.*$/, '') : ''; window.pwaLinuxNet = NET; })
      .then(function () { return loadScript('vendor/addon-fit.js'); })
      .then(function () { boot(t0); })
      .catch(function (e) { console.error(e); status('error', 'לינוקס: שגיאה בטעינה'); });
  }

  function boot(t0) {
    var el = $('term'), box = $('linuxBox'), toggle = $('termToggle'), out = $o('actionOut'), acts = $('actions');
    var hideTerm = !!(toggle && box);   // old index.html has no toggle: keep the terminal visible as before
    var small = Math.min(window.innerWidth, window.innerHeight) < 500;
    var term = new window.Terminal({
      fontFamily: 'ui-monospace, Menlo, monospace', fontSize: small ? 13 : 14,
      cursorBlink: true, convertEol: false, scrollback: 2000,
      theme: { background: '#05080c', foreground: '#e6edf3' }
    });
    var fit = new window.FitAddon.FitAddon();
    term.loadAddon(fit);
    // xterm needs a visible container to measure; open it while the card is shown off-screen.
    if (hideTerm) { box.style.visibility = 'hidden'; box.style.position = 'absolute'; box.style.width = (box.parentNode.clientWidth || 360) + 'px'; }
    if (box) box.hidden = false;
    term.open(el);
    try { fit.fit(); } catch (e) {}
    if (hideTerm) { box.hidden = true; box.style.cssText = ''; }
    window.pwaTerm = term;

    var opts = {
      wasm_path: 'v86/v86.wasm',
      memory_size: 128 * 1024 * 1024,
      vga_memory_size: 2 * 1024 * 1024,
      bios: { url: 'v86/seabios.bin' },
      vga_bios: { url: 'v86/vgabios.bin' },
      bzimage: { url: 'v86/bzImage' },
      cmdline: 'console=ttyS0 loglevel=3 tsc=reliable COLS=' + term.cols + ' ROWS=' + term.rows,
      autostart: true,
      disable_keyboard: true,
      disable_mouse: true,
      disable_speaker: true
    };
    if (RELAY) { opts.net_device = { type: 'ne2k', relay_url: RELAY, dns_method: 'doh' }; }
    var emu = new window.V86(opts);
    window.pwaEmu = emu;

    var tail = '', running = false, job = null, queue = [], seq = 0;
    var dec = new TextDecoder();
    function send(s) { emu.serial0_send(s); }

    emu.add_listener('download-progress', function (e) {
      if (running || !e.total) return;
      status('booting', 'לינוקס: מוריד… ' + Math.round(100 * e.loaded / e.total) + '%');
    });
    emu.add_listener('emulator-started', function () { if (!running) status('booting', 'לינוקס: עולה…'); });
    emu.add_listener('serial0-output-byte', function (b) {
      term.write(new Uint8Array([b]));
      var ch = dec.decode(new Uint8Array([b]), { stream: true });
      if (job) { job.buf += ch; checkJob(); return; }
      if (running) return;
      tail = (tail + ch).replace(/\r/g, '').slice(-80);
      if (PROMPT.test(tail)) {
        running = true;
        var ms = Math.round(performance.now() - t0);
        window.pwaLinuxBootMs = ms;
        status('running', 'לינוקס פועל ✓');
        $o('bootInfo').textContent = 'Alpine Linux · עלה תוך ' + (ms / 1000).toFixed(1) + ' ש׳';
        setButtons(true); next();
      }
    });

    // ---- silent command runner: wraps the command with unique begin/end markers ----
    // Markers are split in the echoed command line ('__P''WL_') so only the real output matches.
    function run(cmd, ms) {
      return new Promise(function (ok, fail) { queue.push({ cmd: cmd, ms: ms || 20000, ok: ok, fail: fail }); next(); });
    }
    function next() {
      if (job || !running || !queue.length) return;
      job = queue.shift(); job.id = (++seq) + '_' + Date.now().toString(36); job.buf = '';
      var b = '__P' + 'WL_B_' + job.id + '__', e = '__P' + 'WL_E_' + job.id + '__';
      job.re = new RegExp('__PWL_B_' + job.id + '__\\r?\\n([\\s\\S]*?)__PWL_E_' + job.id + '__:(\\d+)');
      job.timer = setTimeout(function () { send('\x03'); finish(null, 'timeout'); }, job.ms);
      var q = function (m) { return "'" + m.slice(0, 3) + "''" + m.slice(3) + "'"; };
      // Every action runs in a subshell ( … ): exit / cd / export / set -e can never kill or change the user's shell.
      send(' echo ' + q(b) + '; ( ' + job.cmd + '\n) 2>&1; echo ' + q(e) + ':$?\r');
    }
    function checkJob() {
      var m = job.re.exec(job.buf.replace(/\r/g, ''));
      if (m) finish(m[1].replace(/\s+$/, ''), +m[2]);
    }
    function finish(text, code) {
      var j = job; job = null; clearTimeout(j.timer);
      if (text === null) j.fail(new Error(code)); else j.ok({ out: text, code: code });
      next();
    }
    window.pwaLinuxRun = run;

    function setButtons(on) {
      Array.prototype.forEach.call(document.querySelectorAll('#actions button[data-act]'), function (x) { x.disabled = !on; });
    }
    if (acts) ACTIONS.forEach(function (a, i) {
      var btn = document.createElement('button');
      btn.type = 'button'; btn.textContent = a.label; btn.dataset.act = i; btn.disabled = true;
      btn.addEventListener('click', function () {
        out.className = ''; out.textContent = a.label + '…';
        var c = typeof a.cmd === 'function' ? a.cmd() : a.cmd;
        var p = c ? run(c, a.timeout) : Promise.resolve({ out: '', code: 0 });
        p.then(function (r) {
          var txt; try { txt = a.parse(r.out, r.code); } catch (e) { txt = r.out; }
          out.className = 'ok'; out.textContent = a.label + ': ' + txt;
        }, function (e) { out.textContent = a.label + ': שגיאה (' + e.message + ')'; });
      });
      acts.appendChild(btn);
    });

    // Manual network switch (reloads: v86 reads net_device only at boot). Not shown when ?relay= forces a relay.
    if (acts && NET.source !== 'param') {
      var nb = document.createElement('button');
      nb.type = 'button'; nb.id = 'netToggle';
      nb.textContent = netOff() ? 'הפעל רשת' : 'כבה רשת';
      nb.addEventListener('click', function () {
        try { if (netOff()) localStorage.removeItem(NET_KEY); else localStorage.setItem(NET_KEY, 'off'); } catch (e) {}
        location.reload();
      });
      acts.appendChild(nb);
    }
    out.textContent = 'רשת: ' + netLabel();

    if (hideTerm) toggle.addEventListener('click', function () {
      var open = box.hidden;
      box.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.classList.toggle('primary', open);
      if (open) { try { fit.fit(); } catch (e) {} term.scrollToBottom(); }
    });

    term.onData(send);
    // iOS: a tap must focus a real text field inside the gesture to open the keyboard.
    var inp = $o('termInput');
    el.addEventListener('click', function () { term.focus(); });
    $o('termForm').addEventListener('submit', function (e) {
      e.preventDefault(); send(inp.value + '\r'); inp.value = '';
    });
    Array.prototype.forEach.call(document.querySelectorAll('#keys button'), function (b) {
      b.addEventListener('click', function () {
        send({ tab: '\t', ctrlc: '\x03', ctrld: '\x04', esc: '\x1b', up: '\x1b[A', down: '\x1b[B' }[b.dataset.k]);
      });
    });
    window.addEventListener('resize', function () { if (!box || !box.hidden) try { fit.fit(); } catch (e) {} });
  }

  window.pwaLinuxStart = start;
  if ((window.pwaIsStandalone && window.pwaIsStandalone()) || testMode) start();
  else document.addEventListener('pwa-installed', start);
})();
