# Phase 0 Spike Plan: `blood-squared`

*Blood 1.21 ported to [`anomalyco/blood`](https://github.com/anomalyco/blood), compiled to `wasm32-unknown-unknown`.*

---

## 1. Overview & Weekend Goal

`blood-squared` explores porting classic *Blood* (v1.21, referencing `/home/wmfeht/dev/NBlood`) into the [`anomalyco/blood`](https://github.com/anomalyco/blood) systems language with a freestanding WebAssembly browser target—zero `unsafe` code in the core engine/format layers, explicit capabilities, and direct linear-memory framebuffer blitting.

### 4-Day Vertical Slice Roadmap
| Day | Phase | Deliverable |
|---|---|---|
| **Day 1 (Wed)** | **Phase 0 Spike** | Toolchain validated, pure-Blood `RFF`/`PAL`/`ART`/`MAP` parsers tested against real Blood 1.21 data, browser tile viewer + 2D top-down E1M1 vector map running in Canvas2D |
| **Day 2 (Thu)** | Phase 1 | Minimal classic software Build renderer (`engine.cpp` + `a-c.cpp` port: `drawrooms`/`drawmasks`) → free-cam walkthrough of E1M1 (*Cradle to Grave*) |
| **Day 3 (Fri)** | Phase 2 | Collision (`clip.cpp`), player physics, `triggers.cpp` (doors/switches), `QAV` weapon rendering (pitchfork, flare gun, shotgun) |
| **Day 4 (Sat)** | Phase 3 | Core `actor.cpp`, Cultist + Zombie AI, raw PCM `SOUNDS.RFF` → WebAudio `AudioWorklet`, minimal HUD |

This document covers **Day 1 / Phase 0 (the Spike)** only. It establishes a hard Go/No-Go gate before committing to porting the 3D software rasterizer (`engine.cpp` / `a-c.cpp`).

---

## 2. Spike Scope & Go/No-Go Gate

### In Scope
1. Install `anomalyco/blood` toolchain and verify `blood build --target wasm32-unknown-unknown --emit cdylib` with `wasm-ld`.
2. Implement pure-Blood (`caps: []`, zero-`unsafe`) binary parsers for:
   - `BLOOD.RFF` (header, encrypted dictionary, lump lookup & partial lump decryption)
   - `BLOOD.PAL` (palette ID `0` / name `"BLOOD"` with type `"PAL"` inside `BLOOD.RFF`)
   - `TILES000.ART`..`TILES017.ART` (Build ART v1 headers + column-major 8-bit indexed pixels)
   - Encrypted Blood `.MAP` (`E1M1.MAP`: `BLM\x1a` header, extended header, sectors, walls, sprites, and bit-packed `XSECTOR`/`XWALL`/`XSPRITE` via `BitReader`)
3. Verify all parsers natively with `blood test` against local retail Blood 1.21 assets.
4. Implement a minimal RGBA32 framebuffer renderer (`pkg/render2d`) that blits decoded tiles and draws a pan/zoom top-down 2D map of E1M1 (solid walls, two-sided portals, player start marker).
5. Build a minimal browser host (`web/index.html`, `web/host.js`) supporting drag-and-drop asset loading, IndexedDB caching, and 60fps Canvas2D `ImageData` presentation directly from WASM linear memory.

### Explicitly Out of Scope
- 3D software rasterizer (`engine.cpp`, `a-c.cpp`, slopes, sprites, parallax skies, visibility/shade tables)
- Physics, collision, triggers, `QAV`/`SEQ`, player/weapon logic, AI
- Audio (`SOUNDS.RFF` / WebAudio / MIDI) and cutscenes (`libsmackerdec`)
- OpenGL Polymost/Polymer, voxels, Mapster/M32 editor, NoOne extensions, multiplayer/netcode

### Go/No-Go Exit Criteria
Before starting Phase 1 (`engine.cpp`), all of the following must pass:
- [ ] `blood build pkg/wasm --target wasm32-unknown-unknown --emit cdylib` links cleanly via `wasm-ld` with zero host imports.
- [ ] Spike `.wasm` output is **< 100 KB gzipped**.
- [ ] `blood test` passes on real retail Blood 1.21 files (`BLOOD.RFF`, `TILES*.ART`, `E1M1.MAP` — verifying expected lump counts, tile dimensions, and sector/wall/sprite counts against NBlood).
- [ ] Browser viewer renders decoded Blood tiles with accurate palette colors and renders E1M1's 2D layout smoothly with pan/zoom.
- [ ] No blocking pre-alpha compiler bugs, ownership-checker dead ends, or unacceptable build/check latency.

---

## 3. Host Environment Check

Already present on this machine:
- `clang 23.1.5` (`x86_64-pc-linux-gnu`) — meets Blood's Clang 16+ requirement
- `/usr/bin/wasm-ld` — ready for `wasm32-unknown-unknown` linking
- `node` and `python3` — available for local static serving and headless checks

### Verified Local Blood 1.21 Assets
- Path: `/home/wmfeht/.local/share/Steam/steamapps/common/Blood/DOS/C/BLOOD` (symlinked at `assets`, gitignored)
- Contains uppercase v1.21 *One Unit Whole Blood* dataset: `BLOOD.RFF`, `SOUNDS.RFF`, `GUI.RFF`, `TILES000.ART`–`TILES017.ART`, `BLOOD.INI`, `SURFACE.DAT`, `TABLES.DAT`, `VOXEL.DAT`, `BLOOD000.DEM`–`BLOOD003.DEM`, and `blood02.ogg`–`blood09.ogg`

Installed toolchain:
- `anomalyco/blood` installed in `~/.blood/bin` (add `export PATH="$HOME/.blood/bin:$PATH"` in shells)
- Note: if targeting CPUs older than Haswell/Zen (or disabling SIMD128 for debugging), Blood supports `BLOOD_CPU=generic` / `BLOOD_CPU=-mno-simd128`.

---

## 4. Proposed Workspace Layout

```text
blood-squared/
├── workspace.blood        # Workspace { members: ["pkg/*"] }
├── .gitignore             # Excludes copyrighted game data & build outputs
├── docs/
│   └── spike.md           # This plan
├── assets/                # Gitignored dir or symlink to local Blood 1.21 files (tests only)
├── pkg/
│   ├── formats/           # caps: [] — pure parsers (BitReader, RFF, PAL, ART, MAP) + *_tests.blood
│   ├── render2d/          # caps: [] — RGBA32 framebuffer, tile blit, 2D wall/sector line rasterizer
│   └── wasm/              # caps: [] — freestanding wasm32-unknown-unknown cdylib (b2_* exports)
└── web/
    ├── index.html         # Minimal dark canvas shell + drag-and-drop file picker
    └── host.js            # WASM loader, blood_alloc/free bridge, IndexedDB cache, Canvas2D loop
```

- `pkg/formats` and `pkg/render2d` have `caps: []` and zero FFI so they compile and run natively under `blood test` without a browser.
- `pkg/wasm` declares `ffi: Ffi { symbols: ["b2_*"] }` and exports the C/WASM ABI functions.

---

## 5. WASM ABI & Memory Architecture

Mirror `anomalyco/blood`'s freestanding `bench/wasm` and `pkg/ui/web` patterns:
- Compile command:
  ```sh
  blood build pkg/wasm --target wasm32-unknown-unknown --emit cdylib -o web/blood2.wasm
  ```
- Zero host imports; `--export-memory` is enabled automatically by `--emit cdylib`.
- JS transfers dropped/cached asset bytes into WASM linear memory using the runtime-exported `blood_alloc(n, 16) >>> 0` (returning `0` on failure) and `blood_free(ptr, n)`.
- JS allocates a `640 * 480 * 4` (`1,228,800` byte) framebuffer buffer once via `blood_alloc(bytes, 16) >>> 0`, passes `(fbPtr, fbBytes)` as `mut fb_out: [u8]`, and constructs `new Uint8ClampedArray(e.memory.buffer, fbPtr, fbBytes)` immediately before `ctx.putImageData` (so `memory.grow` never leaves a stale detached view).
- Exported `b2_*` entry points (handle + caller-allocated slice pattern; no slice return types):
  - `b2_open(width: u32, height: u32) -> u64` — initializes session state and returns a non-zero opaque handle (`0` on failure)
  - `b2_close(handle: u64)` — frees session state associated with `handle`
  - `b2_load_rff(handle: u64, data: [u8]) -> i32` — parses `BLOOD.RFF` and extracts `BLOOD.PAL` palette; returns lump count `>= 0` or negative error code
  - `b2_load_art(handle: u64, data: [u8]) -> i32` — registers tiles from a `TILES*.ART` buffer; returns tiles loaded `>= 0` or negative error code
  - `b2_load_map(handle: u64, name: [u8]) -> i32` — extracts & parses a `.MAP` lump by name (e.g. `"E1M1"`) from the loaded RFF; returns sector count `>= 0` or negative error code
  - `b2_tile_count(handle: u64) -> u32` — returns highest tile index + 1 (total tile table span)
  - `b2_tile_dims(handle: u64, tile_idx: u32) -> u32` — packs `(width << 16) | height`, or `0` if empty/missing
  - `b2_map_stats(handle: u64, mut out: [i32]) -> i32` — writes 7 `i32` values `[num_sectors, num_walls, num_sprites, start_x, start_y, start_z, start_ang]`; returns `7` on success or negative error code
  - `b2_render_tile(handle: u64, tile_idx: u32, scale: u32, mut fb_out: [u8]) -> i32` — renders a single tile centered on the `width * height * 4` RGBA buffer `fb_out`
  - `b2_render_map2d(handle: u64, cam_x: i32, cam_y: i32, zoom_q8: i32, mut fb_out: [u8]) -> i32` — renders top-down walls/sectors/player start directly into `fb_out`
- Call `__wasm_call_ctors()` once on instantiation if exported.
- Note: Blood sees `u32` values as signed JS numbers (`x >>> 0`) and `u64` as `BigInt`.

### `anomalyco/blood` Conventions (Enforced from Day 1)
- **`@overflow(wrap)`** on all crypto, hashing, fixed-point, and bitwise wrapping functions (Blood traps on integer overflow and shift-out-of-bounds by default).
- **Explicit numeric conversions** (`.to_u8()`, `.to_u16()`, `.to_u32()`, `.to_i32()`, `.to_u64()`) — Blood has no `as` casts.
- **No mutable globals / no raw aliasing pointers:** hold state in structs passed as `mut ctx`, and reference sectors/walls/sprites/tiles by integer index (`i16`/`u16`/`u32`).
- **Enum + `match` dispatch** instead of C function pointers (closures are second-class).
- **Use `//` / `///` comments only** (no `/* */`), avoid `region`/`recur` identifier names, and prefer borrowing views (`view str`, `[T]`) over cloning buffers.

---

## 6. Verified Binary Format Specs (from `/home/wmfeht/dev/NBlood`)

All offsets/integers are **little-endian**.

### 6.1 `BLOOD.RFF` (`source/blood/src/resource.h`, `resource.cpp`)
- **`RFFHeader` (32 bytes, packed):**
  - `sign: [u8; 4]` — `"RFF\x1a"`
  - `version: i16` — `version & 0xff00 == 0x0200` (unencrypted) or `0x0300` (encrypted)
  - `pad1: i16`
  - `offset: u32` — byte offset to directory table
  - `filenum: u32` — number of directory entries
  - `pad2: [i32; 4]`
- **Directory entry `DICTNODE_FILE` (48 bytes, packed):**
  - `unused1: [u8; 16]`
  - `offset: u32` — lump offset in file
  - `size: u32` — lump size in bytes
  - `unused2: [u8; 8]`
  - `flags: u8` — `DICT_CRYPT = 16` (`0x10`) indicates encrypted lump
  - `type: [u8; 3]` — extension (e.g. `"PAL"`, `"MAP"`, `"SFX"`)
  - `name: [u8; 8]` — lump name, NUL-padded (e.g. `"BLOOD"`, `"E1M1"`)
  - `id: i32` — numeric resource ID
- **Decryption (`Resource::Crypt(buf, len, key: u16)`):**
  ```text
  for i in 0..len:
      buf[i] ^= ((key >> 1) & 0xff)
      key = key.wrapping_add(1)   // u16 wrap
  ```
  - **Dictionary key (when `version & 0xff00 == 0x0300`):** `((offset + (version & 0xff) * offset) & 0xffff)` as `u16`.
  - **Lump key (when `flags & DICT_CRYPT != 0`):** decrypts the first `min(size, 256)` bytes only with `key = 0`.

### 6.2 `BLOOD.PAL` (`source/blood/src/screen.cpp`)
- Lookup by numeric ID `0` with type `"PAL"` (fallback: name `"BLOOD"`, type `"PAL"`).
- 256 × 3-byte RGB entries (768 bytes). Verify during the spike whether raw values are 8-bit `0..255` or 6-bit VGA `0..63` by checking `source/blood/src/screen.cpp` and visually inspecting decoded tiles.

### 6.3 `TILES000.ART`..`TILES017.ART` (`source/build/src/tiles.cpp`)
- Standard Build ART v1 header:
  - `artversion: i32` (must equal `1`)
  - `numtiles: i32`
  - `localtilestart: i32`
  - `localtileend: i32` (count = `localtileend - localtilestart + 1`)
  - `tilesizx: [i16; count]`
  - `tilesizy: [i16; count]`
  - `picanm: [u32; count]`
- Followed sequentially by raw 8-bit indexed pixels, `tilesizx[i] * tilesizy[i]` bytes per tile in **column-major** order (`x` outer loop, `y` inner loop). Color index `255` is transparent.

### 6.4 Blood `.MAP` (`source/blood/src/db.cpp`)
- **Decryption (`dbCrypt(buf, len, key: u32)`):**
  ```text
  for i in 0..len:
      buf[i] ^= (key & 0xff)
      key = key.wrapping_add(1)
  ```
- **Signature (6 bytes):** `"BLM\x1a"` + `version: u16`.
  - `(version & 0xff00) == 0x0700` → encrypted (`enc = true`)
  - `(version & 0xff00) == 0x0600` → unencrypted (`enc = false`)
- **`MAPHEADER` (37 bytes):**
  - If `songId` (offset `0x16`) is not `0`, `0x7474614D` (`"ttaM"`), or `0x4D617474` (`"Matt"`), decrypt the 37 bytes with key `0x7474614D`.
  - Fields: `startX (i32)`, `startY (i32)`, `startZ (i32)`, `startAngle (i16)`, `startSector (i16)`, `skyLogNumTiles (i16)`, `visibility (i32)`, `songId (u32)`, `parallaxType (u8)`, `mapRev (u32)`, `numSectors (u16)`, `numWalls (u16)`, `numSprites (u16)`.
- **Extended header (if `enc`):** 128 bytes decrypted with key `numWalls`. Contains packed X-struct byte sizes (`xSpriteSize` at `0x40`, `xWallSize` at `0x44`, `xSectorSize` at `0x48` as `u32`).
- **Sky offsets:** `(1 << skyLogNumTiles) * 2` bytes; if `enc`, decrypt with key `skyCount * 2`.
- **Sectors (`numSectors`):**
  - Each `sectortype` (40 bytes); if `enc`, decrypt with key `mapRev * 40`.
  - If `sector.extra > 0`, followed by `xSectorSize` bytes (bit-packed `XSECTOR`, parsed with `BitReader`).
- **Walls (`numWalls`):**
  - Each `walltype` (32 bytes); if `enc`, decrypt with key **`(mapRev * 40) | 0x7474614D`** *(verified quirk in `db.cpp:1099` — uses `sizeof(sectortype)` = 40, not `sizeof(walltype)` = 32!)*.
  - If `wall.extra > 0`, followed by `xWallSize` bytes (bit-packed `XWALL`).
- **Sprites (`numSprites`):**
  - Each `spritetype` (44 bytes); if `enc`, decrypt with key `(mapRev * 44) | 0x7474614D`.
  - If `sprite.extra > 0`, followed by `xSpriteSize` bytes (bit-packed `XSPRITE`).
- Exact field layouts and bit widths for `BitReader` are in `/home/wmfeht/dev/NBlood/source/blood/src/db.cpp` (lines 1000–1310). Note: double-check `sizeof(sectortype)`, `sizeof(walltype)`, and `sizeof(spritetype)` against `source/build/include/buildtypes.h` during implementation.

---

## 7. Step-by-Step Execution Checklist

1. **Step 0 — Toolchain smoke test:** Install `anomalyco/blood`, scaffold `workspace.blood` + empty `pkg/wasm`, and verify `blood build pkg/wasm --target wasm32-unknown-unknown --emit cdylib -o web/blood2.wasm` links cleanly with `wasm-ld`.
2. **Step 1 — `pkg/formats`:** Implement `BitReader`, `RFF`, `PAL`, `ART`, and `MAP` parsers; add unit tests with synthetic fixtures plus integration tests reading `assets/BLOOD.RFF` and `assets/TILES000.ART`.
   - Verify: `blood check && blood test pkg/formats`
3. **Step 2 — `pkg/render2d`:** Implement RGBA32 framebuffer, column-major indexed tile blitter (with palette + transparency index `255`), and Bresenham/clipped 2D line rasterizer for sectors/walls/player start marker.
   - Verify: `blood test pkg/render2d`
4. **Step 3 — `pkg/wasm`:** Wire `b2_*` exports over `formats` + `render2d`, build `.wasm`, inspect exported symbols and gzipped byte size.
   - Verify: `blood build pkg/wasm --target wasm32-unknown-unknown --emit cdylib -o web/blood2.wasm && gzip -c web/blood2.wasm | wc -c`
5. **Step 4 — `web/` host & visual verification:** Write `web/index.html` and `web/host.js` (drag-and-drop loader, IndexedDB cache, tile selector, 2D E1M1 pan/zoom controls), serve with `python3 -m http.server -d web 8080`, and confirm tiles and E1M1 render accurately.

---

## 8. Open Decisions for Review

1. ~~**Path to Blood 1.21 assets:**~~ **Resolved** — symlinked `assets` to `/home/wmfeht/.local/share/Steam/steamapps/common/Blood/DOS/C/BLOOD` (gitignored).
2. ~~**Target version:**~~ **Resolved** — Blood v1.21 *One Unit Whole Blood* uppercase dataset (`BLOOD.RFF`, `TILES000.ART`–`TILES017.ART`, `E1M1.MAP`).
3. ~~**Toolchain install:**~~ **Resolved** — `anomalyco/blood` installed in `~/.blood/bin`.
4. ~~**Framebuffer resolution:**~~ **Resolved** — crisp `640×480` (CSS-scaled with `image-rendering: pixelated`).
