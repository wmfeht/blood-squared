# Blood²

A port of **Blood** (1997), written in **Blood** ([`anomalyco/blood`](https://github.com/anomalyco/blood)), derived from **NBlood** (a reverse-engineered port of **Blood**), compiled to freestanding WebAssembly so you can play **Blood** in a browser tab.

Yes, that is three unrelated things named *Blood* in one sentence, and yes, the pun was load-bearing. Somebody released a memory-safe, capability-tracked systems language called *Blood*, and leaving it un-ported to Monolith's 1997 cult-classic shooter felt like a missed opportunity that could not be allowed to stand.

---

## What This Actually Is

Underneath the naming catastrophe, `blood-squared` is a freestanding `wasm32-unknown-unknown` engine and browser runtime for *Blood* v1.21 (*One Unit Whole Blood*), currently targeting complete **E1M1 (*Cradle to Grave*)** parity:

- **Pure-Blood format parsers (`pkg/formats`, `caps: []`, zero `unsafe`):** Decodes `BLOOD.RFF`, `SOUNDS.RFF`, `PAL` (5 palettes), `PLU` (15 shade/color LUTs), `TRANS.TLU`, `TILES*.ART`, `QAV` weapon animations, `SEQ` sprite sequences, and encrypted `BLM\x1a` maps including bit-packed `XSECTOR`/`XWALL`/`XSPRITE` records.
- **Clean-room WebGL2 indexed-palette renderer (`pkg/scene` + `web/gl_*.js`):** Rebuilds sector geometry directly into GPU meshes with slopes, parallax sky, `picanm` animations, `TRANS.TLU` translucency, stencil-masked Room-Over-Room (ROR) portals, palette/PLU shading, and the classic *Blood* ART status bar—all without porting a single line of Ken Silverman's software rasterizer.
- **Gameplay simulation (`pkg/sim`):** Generational SoA world state mirroring NBlood's game logic: 30 Hz physics and clean-room circle/portal collision, `eventq` triggers, switches, moving sectors, breakables, ROR links, ambient sounds and generators, cultist/zombie/etc. AI and `SEQ` state machines, 3-pool armor, inventory items, and the E1M1 arsenal (Pitchfork, Flare Gun, Sawed-off, Tommygun, Napalm Launcher, TNT/Prox/Remote, Spray Can, Guns Akimbo).
- **Zero-import WASM + Browser host (`pkg/wasm` + `web/`):** Compiles to `web/blood2.wasm` with zero host imports, drag-and-drop asset caching in IndexedDB, WebAudio 3D SFX + optional `.ogg` music, and four viewer modes (**Play**, **3D Free-Cam**, **2D Map**, and **Tile Viewer**).

---

## Prerequisites

- [`mise`](https://mise.jdx.dev/) (manages pinned `node`, `python`, task shortcuts, and `~/.blood/bin` on `PATH`)
- `clang` 16+ (required by `anomalyco/blood`)
- `wasm-ld` (LLD linker for `wasm32-unknown-unknown`)
- Your own legally obtained copy of *Blood* v1.21 (*One Unit Whole Blood*, or Steam *Blood: Fresh Supply*'s `DOS/C/BLOOD/` folder)

---

## Quick Start

1. Trust this repository's `mise.toml`:
   ```sh
   mise trust
   ```
2. Install pinned tool versions (`node 26`, `python 3.14`):
   ```sh
   mise install
   ```
3. Install (or update) `anomalyco/blood`:
   ```sh
   mise run install-blood
   ```
4. Symlink your local *Blood* v1.21 directory to `assets` (gitignored) for native integration tests and headless `e2e` tests:
   ```sh
   ln -s ~/.local/share/Steam/steamapps/common/Blood/DOS/C/BLOOD assets
   ```
   > In the browser, drag and drop `BLOOD.RFF` and `TILES*.ART` (cached locally in IndexedDB). Drop `SOUNDS.RFF` for sound effects, `SURFACE.DAT` for surface-aware flares and lava damage, and `blood02.ogg`–`blood09.ogg` for music.
5. Build WASM and start the local server, then open <http://127.0.0.1:8080>:
   ```sh
   mise run dev
   ```
6. Run the full verification pipeline:
   ```sh
   mise run ci
   ```

---

## `mise` Tasks

| Task | Description |
|---|---|
| `mise run install-blood` | Install `anomalyco/blood` via the official script, or run `blood update` if already present |
| `mise run check` | Run `blood check` (typecheck & ownership verification) |
| `mise run lint` | Run `blood lint` (soundness, style & dead-code lints) |
| `mise run test` | Run native unit & integration tests (`blood test`; integration tests read `assets/`) |
| `mise run wasm` | Build `pkg/wasm` to `web/blood2.wasm` (`wasm32-unknown-unknown --emit cdylib`) and print raw/gzipped sizes |
| `mise run e2e` | Build WASM and run both Node gameplay suites plus the WebAudio test |
| `mise run ci` | Run `check`, `lint`, `test`, and `e2e` |
| `mise run serve` | Build WASM and serve `web/` at `http://127.0.0.1:8080` |
| `mise run dev` | Shortcut for `serve` |
| `mise run dist` | Build WASM and stage the static GitHub Pages bundle into `dist/` |
| `mise run clean` | Remove built `web/blood2.wasm` and `dist/` |

---

## Repository Layout

```text
blood-squared/
├── .github/workflows/
│   └── pages.yml        # Builds blood2.wasm and deploys dist/ to GitHub Pages
├── LICENSE              # GNU General Public License v2.0 (GPL-2.0-only)
├── workspace.blood      # Blood workspace config (members: ["pkg/*"])
├── mise.toml            # Tool versions, ~/.blood/bin PATH, and task shortcuts
├── docs/                # Architecture specs, NBlood parity audits, compiler bug log
├── assets/              # Gitignored symlink/dir for local Blood v1.21 files
├── pkg/
│   ├── formats/         # caps: [] — pure parsers (BitReader, RFF, PAL, PLU, TLU, ART, MAP, QAV, SEQ, SFX)
│   ├── render2d/        # caps: [] — RGBA32 software framebuffer, tile blitter, 2D map rasterizer
│   ├── scene/           # Pure-Blood 3D geometry/sprite/slope mesh builders for WebGL2
│   ├── sim/             # Pure-Blood gameplay simulation (physics, collision, triggers, AI, weapons, FX)
│   └── wasm/            # Freestanding wasm32-unknown-unknown cdylib (b2_* exports)
└── web/
    ├── index.html       # Dark browser shell, mode tabs, HUD, and asset drop overlay
    ├── host.js          # App coordinator, WASM client wiring, IndexedDB cache
    ├── gl_*.js          # WebGL2 indexed-palette renderer, atlas, shaders, QAV & translucency
    ├── hud*.js          # Classic Blood ART status bar and pickup/secret messages
    ├── audio.js         # WebAudio 3D SFX and optional OGG music playback
    ├── input.js         # Pointer Lock, Play/Free-Cam controls
    └── blood2.wasm      # Build output (gitignored)
```

---

## Controls

### Play Mode (E1M1)
- **Move / Look:** `WASD` or Arrow keys, Mouse (click canvas for Pointer Lock)
- **Fire / Alt-Fire:** Left Click (or Left `Ctrl`) / Right Click
- **Use / Open / Switch:** `E` or `F`
- **Jump / Crouch / Run:** `Space` / `C` (or Right `Ctrl`) / `Shift`
- **Weapons:** `1`–`7` (or mouse wheel); `G` grants test arsenal
- **Inventory Items:** `[` / `]` to cycle, `Enter` to use (`M` Medkit, `B` Beast Vision, `I`/`V` Crystal Ball)
- **Reset level:** `R`

### 3D Free-Cam
- **Fly / Look:** `WASD` + Mouse drag or Pointer Lock, `Space` / `Shift` or `Q` / `E` for vertical movement

### 2D Map & Tile Viewer
- **2D Map:** Click-drag or `WASD`/Arrows to pan, mouse wheel or `+`/`-` to zoom, `R` to reset camera
- **Tile Viewer:** `Left`/`Right` Arrows or sidebar buttons to browse tiles, `1x`/`2x`/`4x` scale

---

## Publishing to GitHub Pages

`blood-squared` uses relative asset URLs and freestanding WASM with no `SharedArrayBuffer` or custom server headers required, so it runs directly on static GitHub Pages. A ready-to-use workflow is included at [`.github/workflows/pages.yml`](.github/workflows/pages.yml).

1. **Verify clean asset hygiene & tests locally:**
   ```sh
   git status --ignored -s
   mise run ci
   ```
   Confirm no retail *Blood* files (`assets/`, `*.RFF`, `*.ART`, `*.MAP`, `*.DAT`, `*.ogg`) are staged or tracked.
2. **(Optional) Preview the exact staged Pages bundle locally:**
   ```sh
   mise run dist
   python3 -m http.server --bind 127.0.0.1 -d dist 8080
   ```
   Open <http://127.0.0.1:8080> and confirm everything loads cleanly from `dist/`.
3. **Push to GitHub on `main`:**
   ```sh
   git push -u origin main
   ```
4. **Enable GitHub Pages via GitHub Actions:**
   - Open your repository on GitHub → **Settings → Pages**.
   - Under **Build and deployment → Source**, select **GitHub Actions**.
5. **Deploy:**
   - Every push to `main` automatically runs **Deploy GitHub Pages** (installs `clang`, `lld`, and `anomalyco/blood`, runs `blood check`, compiles `web/blood2.wasm`, stages `dist/`, and publishes).
   - You can also trigger a deploy manually from **Actions → Deploy GitHub Pages → Run workflow**.
6. **Play in the browser:**
   - Open `https://<your-username>.github.io/<repo-name>/` and drop your local *Blood* v1.21 files (`BLOOD.RFF`, `TILES*.ART`, and optionally `SOUNDS.RFF`, `SURFACE.DAT`, `blood02-09.ogg`). Everything stays local in IndexedDB and is never uploaded.

---

## License, Attribution & Legal Notice

### License (`GPL-2.0-only`)
This project is licensed under the **GNU General Public License, version 2 only** (`GPL-2.0-only`). See [LICENSE](LICENSE) for the full license text.

### Upstream Attribution
`blood-squared` is a derivative work of [**NBlood**](https://github.com/NBlood/NBlood) (specifically its `GPL-2.0-only` game code in `source/blood/src/`), which itself builds on **EDuke32**:

- **NBlood:** Copyright (C) 2019 Nuke.YKT and NBlood contributors
- **EDuke32:** Copyright (C) 2010–2019 EDuke32 developers and contributors

### Why `BUILDLIC.TXT` Does Not Apply Here
NBlood carries a split license because it links against Ken Silverman's Build Engine source (`source/build/src/`, under `BUILDLIC.TXT`). `blood-squared` does **not** port or incorporate Build Engine source code: its WebGL2 renderer, portal-sector BFS raycaster/LOS, iterative circle-segment collision, even-odd point-in-sector checks, and floating-point trig/slope math are original implementations written from scratch to match *Blood*'s public map/tile formats and coordinate conventions. Accordingly, `blood-squared` is distributed purely under `GPL-2.0-only`.

### Game Assets & Trademarks
This repository contains **no copyrighted *Blood* game assets**. *Blood* is a trademark of its respective rights holders; you must supply your own legally obtained copy of *Blood* v1.21 to run integration tests, `e2e`, or the browser runtime. `assets`, `*.RFF`, `*.ART`, `*.MAP`, `*.DAT`, `*.INI`, `*.DEM`, `*.SMK`, and build outputs (`*.wasm`) are excluded via [`.gitignore`](.gitignore).
