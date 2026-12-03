# OPLL Workbench

[简体中文](README.zh-CN.md)

OPLL Workbench is a browser-based register editor and polyphonic instrument for the Yamaha YM2413 and Konami VRC7. Inspect each voice on its own oscilloscope, edit the shared FM patch, or follow the register writes and key states of a VGM file.

## Run locally

With Git and Node.js 24 or 26 installed, run these commands in the checkout and open the local URL printed by Vite. For a fresh clone, `git clone --recurse-submodules` also fetches emu2413.

```powershell
git submodule update --init
npm.cmd ci
npm.cmd run dev
```

## Deploy the static site

Run `npm run build` and serve the entire `dist/` directory over HTTPS. The server only serves files. The browser runs the WebAssembly emulator, reads local VGM files, and plays through its audio output device. Node.js is needed for building and local preview.

For a local build check, run `npm run preview` and open `http://127.0.0.1:4173/`. Browsers allow AudioWorklet on loopback HTTP and require HTTPS when accessed on a remote hostname or LAN IP. Opening `dist/index.html` as a `file://` URL can block the application modules.

## Play and inspect

- Select **Enable Audio** or play a note on the keyboard. V plays C4 by default, with Left Shift on F3 and Right Shift on C5. Use **−1** and **+1** for scale steps or **−8** and **+8** for octaves. The browser saves the V pitch setting, which ranges from C0 to C8. In YM2413 rhythm mode, Space triggers the bass drum and the arrow keys trigger the other four drums.
- The Register Map shows the last byte written to each address. Toggle a bit directly or select an address and write a hex byte. Import or export register snapshots as JSON. During playback, an export captures the current VGM state.
- Each oscilloscope has a channel enable switch. Disabling a voice clears its individual gate and blocks new individual triggers from manual controls and VGM. A cleared gate lets the chip play its release tail. In rhythm mode, a shared KEY at `0x27` or `0x28` can sound both drums when either is enabled. The browser saves the switches separately for YM2413 and VRC7. YM2413 voices 1–6 share their switches across melody and rhythm modes.
- Select a voice to inspect its patch. ROM patches are read-only. Choose **Always show custom patch** in Settings to edit the shared patch while any voice is selected. The key hints next to editable controls show their shortcuts.
- Use **All** next to Instrument, VOL, or SUS to apply that setting across the active chip. In YM2413 rhythm mode, applying VOL also changes the five drum levels.

## Settings and playback

Master Volume ranges from 0% to 200% and defaults to 100%. At 200%, the mixed signal is doubled and peaks above full scale are clipped. Settings include A4 tuning (440 Hz by default), a shared oscilloscope window (2–100 ms, with an 11.6 ms default), an operator view, and English or Simplified Chinese. The browser remembers these preferences, the manually selected chip, and each chip’s register bank. Key-on and drum trigger bits are cleared on reload.

The operator graphs fit the preview hold and any audible release tail on a shared axis. The dashed line marks preview key-off. The preview hold is saved. An axis maximum entered by hand applies until the preview changes or the page reloads.

The player uses the first YM2413 or VRC7 in a VGM or VGZ file and follows its recorded writes and chip clock at 44,100 samples per second. A4 tuning sets the pitch of new manual notes and the note labels shown during playback. Stopping playback keeps the last chip and mode, then restores that chip’s manual settings with note and drum gates off.

## Build and test

```powershell
npm.cmd test
npm.cmd run build
```

The web build uses the bundled `public/emu2413.wasm`. If you modify the native bridge, rebuild it with the Clang toolchain from the [WASI SDK](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-29).

```powershell
node scripts/build-wasm.mjs D:\path\to\wasi-sdk-29
```

The `emu2413/` submodule pins the upstream emulator used for the WASM build and the operator inspector’s preset table. The static build bundles the MIT notice as `emu2413-LICENSE.txt`. [Upstream C source](https://github.com/digital-sound-antiques/emu2413/blob/01e190e16480cc957ac9895100884aaba39ca2bc/emu2413.c) · [Header](https://github.com/digital-sound-antiques/emu2413/blob/01e190e16480cc957ac9895100884aaba39ca2bc/emu2413.h) · [Bundled MIT notice](public/emu2413-LICENSE.txt)
