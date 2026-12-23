# Blood²

*Blood* (v1.21) ported to [`anomalyco/blood`](https://github.com/anomalyco/blood), compiling to freestanding `wasm32-unknown-unknown` with **zero `unsafe`** in core and WASM layers and a crisp `640×480` pixelated Canvas2D viewer.

---

## Status — Phase 0 Spike

Currently implementing the Day 1 / Phase 0 spike:

- Pure-Blood (`caps: []`, zero-`unsafe`) parsers for `BLOOD.RFF`, `BLOOD.PAL`, `TILES*.ART`, and encrypted Blood `.MAP` (`BLM\x1a` + bit-packed `XSECTOR`/`XWALL`/`XSPRITE` via `BitReader`)
- Software RGBA32 framebuffer (`pkg/render2d`) with column-major indexed tile blitting and a pan/zoom top-down 2D E1M1 map renderer
- Browser host (`web/`) with drag-and-drop asset loading, IndexedDB caching, tile browser, and direct linear-memory `ImageData` presentation
- Freestanding `wasm32-unknown-unknown` build (`pkg/wasm`) exposing `b2_*` entry points with zero host imports

See [docs/spike.md](docs/spike.md) for the full spike specification and binary format notes, and [docs/blood-bugs.md](docs/blood-bugs.md) for compiler/toolchain bugs logged against `anomalyco/blood`.

### 4-Day Vertical Slice Roadmap

| Day | Phase | Deliverable |
|---|---|---|
| **Day 1 (Wed)** | **Phase 0 Spike** *(current)* | Toolchain validated, pure-Blood `RFF`/`PAL`/`ART`/`MAP` parsers tested against Blood 1.21 data, browser tile viewer + 2D top-down E1M1 vector map in Canvas2D, freestanding WASM build |
| **Day 2 (Thu)** | Phase 1 | Minimal classic software Build renderer (`engine.cpp` + `a-c.cpp` port: `drawrooms`/`drawmasks`) → free-cam walkthrough of E1M1 (*Cradle to Grave*) |
| **Day 3 (Fri)** | Phase 2 | Collision (`clip.cpp`), player physics, `triggers.cpp` (doors/switches), `QAV` weapon rendering (pitchfork, flare gun, shotgun) |
| **Day 4 (Sat)** | Phase 3 | Core `actor.cpp`, Cultist + Zombie AI, raw PCM `SOUNDS.RFF` → WebAudio `AudioWorklet`, minimal HUD |

---

## Prerequisites

- [`mise`](https://mise.jdx.dev/) (manages `node`, `python`, task running, and `~/.blood/bin` on `PATH`)
- `clang` 16+ (required by `anomalyco/blood`)
- `wasm-ld` (LLD linker for `wasm32-unknown-unknown`)
- A local copy of *Blood* v1.21 (*One Unit Whole Blood*, or Steam *Blood: Fresh Supply* `DOS/C/BLOOD/`)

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
4. Symlink your local Blood 1.21 directory to `assets` (gitignored) for native integration tests and headless `e2e` tests:
   ```sh
   ln -s ~/.local/share/Steam/steamapps/common/Blood/DOS/C/BLOOD assets
   ```
   > The browser UI does not require the symlink—it also accepts drag-and-drop `BLOOD.RFF` + `TILES*.ART` files and caches them locally in IndexedDB.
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
| `mise run install-blood` | Install `anomalyco/blood` via the official script, or run `blood update` if already installed |
| `mise run check` | Run `blood check` (typecheck & ownership verification) |
| `mise run lint` | Run `blood lint` (soundness, style & dead-code lints) |
| `mise run test` | Run `blood test` (native unit & integration tests; integration tests read `assets/`) |
| `mise run wasm` | Build `pkg/wasm` to `web/blood2.wasm` (`wasm32-unknown-unknown --emit cdylib`) and print raw/gzipped byte sizes |
| `mise run e2e` | Depends on `wasm`; run `node web/e2e_wasm_test.mjs` |
| `mise run ci` | Depends on `check`, `lint`, `test`, and `e2e` |
| `mise run serve` | Depends on `wasm`; serve `web/` at `http://127.0.0.1:8080` |
| `mise run dev` | Shortcut for `serve` |
| `mise run clean` | Remove built `web/blood2.wasm` |

---

## Repository Layout

```text
blood-squared/
├── workspace.blood      # Blood workspace config (members: ["pkg/*"])
├── mise.toml            # Tool versions, ~/.blood/bin PATH, and task shortcuts
├── docs/
│   ├── spike.md         # Phase 0 spike plan, WASM ABI, and binary format specs
│   └── blood-bugs.md    # Upstream anomalyco/blood bug & friction log
├── assets/              # Gitignored symlink/dir for local Blood 1.21 files
├── pkg/
│   ├── formats/         # caps: [] — pure parsers (BitReader, RFF, PAL, ART, MAP) + tests
│   ├── render2d/        # caps: [] — RGBA32 framebuffer, tile blitter, 2D map rasterizer
│   └── wasm/            # Freestanding wasm32-unknown-unknown cdylib (b2_* exports)
└── web/
    ├── index.html       # Minimal dark shell, mode tabs, asset drop overlay
    ├── styles.css       # Pixelated 640×480 stage & sidebar layout
    ├── host.js          # WASM loader, blood_alloc/free bridge, IndexedDB cache, Canvas2D loop
    └── blood2.wasm      # Build output (gitignored)
```

---

## Controls

### 2D Map
- **Pan:** Click-drag, `WASD`, or Arrow keys
- **Zoom:** Mouse wheel, `+` / `-`, or sidebar buttons
- **Reset camera:** `R` or **Reset (R)** button
- **Load map:** Enter a lump name (e.g., `E1M1`) or click a preset button

### Tile Viewer
- **Navigate:** **Prev** / **Next** buttons, `Left` / `Right` Arrow keys, or direct index input
- **Filter:** **Skip empty tiles** checkbox
- **Scale:** `1x`, `2x`, or `4x`

---

## Legal & Asset Notice

This repository contains **no copyrighted *Blood* game assets**. *Blood* is a trademark of its respective rights holders; you must supply your own legally obtained copy of *Blood* v1.21 to run integration tests, `e2e`, or the browser viewer. `assets`, `*.RFF`, `*.ART`, `*.MAP`, and build artifacts (`*.wasm`) are excluded via [`.gitignore`](.gitignore).
