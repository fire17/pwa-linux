// Stage 2: boots Alpine Linux (i386) inside v86 (WebAssembly x86 emulator), serial console in xterm.js.
// Loaded lazily: starts when the app runs standalone (home-screen) or with ?linux=1 for testing.
(function () {
  'use strict';
  var started = false;
  var testMode = /[?&]linux=1\b/.test(location.search);
  var status = function (s, t) { if (window.pwaLinuxStatus) window.pwaLinuxStatus(s, t); };
  var $ = function (id) { return document.getElementById(id); };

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
    var box = $('linuxBox'); box.hidden = false;
    var t0 = performance.now();
    status('booting', 'לינוקס: עולה…');
    loadCss('vendor/xterm.css');
    Promise.all([loadScript('vendor/xterm.js'), loadScript('v86/libv86.js')])
      .then(function () { return loadScript('vendor/addon-fit.js'); })
      .then(function () { boot(t0); })
      .catch(function (e) { console.error(e); status('error', 'לינוקס: שגיאה בטעינה'); });
  }

  function boot(t0) {
    var el = $('term');
    var small = Math.min(window.innerWidth, window.innerHeight) < 500;
    var term = new window.Terminal({
      fontFamily: 'ui-monospace, Menlo, monospace', fontSize: small ? 13 : 14,
      cursorBlink: true, convertEol: false, scrollback: 2000,
      theme: { background: '#05080c', foreground: '#e6edf3' }
    });
    var fit = new window.FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(el);
    try { fit.fit(); } catch (e) {}
    window.pwaTerm = term;

    var emu = new window.V86({
      wasm_path: 'v86/v86.wasm',
      memory_size: 128 * 1024 * 1024,
      vga_memory_size: 2 * 1024 * 1024,
      bios: { url: 'v86/seabios.bin' },
      vga_bios: { url: 'v86/vgabios.bin' },
      bzimage: { url: 'v86/bzImage' },
      cmdline: 'console=ttyS0 loglevel=3 tsc=reliable mitigations=off COLS=' + term.cols + ' ROWS=' + term.rows,
      autostart: true,
      disable_keyboard: true,
      disable_mouse: true,
      disable_speaker: true
    });
    window.pwaEmu = emu;

    var tail = '', running = false;
    var dec = new TextDecoder();
    emu.add_listener('download-progress', function (e) {
      if (running || !e.total) return;
      status('booting', 'לינוקס: מוריד… ' + Math.round(100 * e.loaded / e.total) + '%');
    });
    emu.add_listener('emulator-started', function () { if (!running) status('booting', 'לינוקס: עולה…'); });
    emu.add_listener('serial0-output-byte', function (b) {
      term.write(new Uint8Array([b]));
      if (running) return;
      tail = (tail + dec.decode(new Uint8Array([b]), { stream: true })).slice(-64);
      if (/[#$] $/.test(tail) && /:/.test(tail)) {
        running = true;
        var ms = Math.round(performance.now() - t0);
        window.pwaLinuxBootMs = ms;
        status('running', 'לינוקס פועל ✓');
        $('bootInfo').textContent = 'Alpine Linux · עלה תוך ' + (ms / 1000).toFixed(1) + ' ש׳';
      }
    });

    function send(s) { emu.serial0_send(s); }
    term.onData(send);

    // iOS: a tap must focus a real text field inside the gesture to open the keyboard.
    var inp = $('termInput');
    el.addEventListener('click', function () { term.focus(); });
    $('termForm').addEventListener('submit', function (e) {
      e.preventDefault(); send(inp.value + '\r'); inp.value = '';
    });
    Array.prototype.forEach.call(document.querySelectorAll('#keys button'), function (b) {
      b.addEventListener('click', function () {
        send({ tab: '\t', ctrlc: '\x03', ctrld: '\x04', esc: '\x1b', up: '\x1b[A', down: '\x1b[B' }[b.dataset.k]);
      });
    });
    window.addEventListener('resize', function () { try { fit.fit(); } catch (e) {} });
  }

  window.pwaLinuxStart = start;
  if ((window.pwaIsStandalone && window.pwaIsStandalone()) || testMode) start();
  else document.addEventListener('pwa-installed', start);
})();
