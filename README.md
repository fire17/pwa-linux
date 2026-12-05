# PWA Linux

A tiny Progressive Web App that runs on iPhone, iPad, Android and desktop.

- **Stage 1 (live):** detects whether it was opened from the home screen. If not, it shows how to install it
  (iOS: Share → scroll → *Add to Home Screen*). Once installed it shows a ✓ and a Linux status line.
- **Stage 2 (next):** a small Linux running fully in the browser via a WebAssembly x86 emulator.
  iOS Safari cannot run native binaries, so this is emulation, not a native container.

Static files only. Deployed to GitHub Pages by `.github/workflows/pages.yml`.

License: MIT
