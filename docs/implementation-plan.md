# Implementation Plan: `blood-squared` (Phases 1–3)

*Playable Blood 1.21 (`E1M1`: Cradle to Grave) in [`anomalyco/blood`](https://github.com/anomalyco/blood) (`blood 0.0.19`) + `wasm32-unknown-unknown` + Indexed-Palette WebGL2.*

---

## 1. Executive Summary

Phase 0 (the spike) is complete on `main` (`dfbe903`): `pkg/formats` parses `BLOOD.RFF`, `BLOOD.PAL`, `TILES*.ART`, and encrypted `BLM\x1a` `.MAP` files with zero `unsafe`; `pkg/render2d` renders tiles and 2D E1M1 vectors; `pkg/wasm` exports the `b2_*` freestanding ABI; and `web/` runs a Canvas2D tile/map viewer backed by IndexedDB.

Rather than porting NBlood's classic software rasterizer (`engine.cpp` + `a-c.cpp`), **Phases 1–3 use a modern split architecture**:

- **Indexed-Palette WebGL2 Renderer** (`web/gl_renderer.js`): JS shelf-packs raw 8-bit tile pixels into a `2048×2048×N` `R8UI` `TEXTURE_2D_ARRAY`, builds the JS-only `u_tile_meta` (`1024×5` `RGBA16UI`) texture, uploads `PLU[15]`, `PAL[5]`, and `TRANS.TLU`, and executes classic Blood distance shading, tile animation LUT lookup, and palette resolution in GLSL into a crisp `640×480` offscreen FBO (nearest-neighbor upscaled; optional native-resolution toggle).
- **Pure-Blood Scene Builder** (`pkg/scene`, `caps: []`, zero `unsafe`): converts Build sectors/walls/sprites into indexed triangle meshes (with multi-loop hole bridging, `heinum` slopes, exact Build UVs, sky pass geometry, and dirty-sector incremental rebuilds) emitted into flat `@repr(C)` buffers.
- **Typed-ID SoA Simulation** (`pkg/sim`, `caps: []`, zero `unsafe`): owns all mutable gameplay state (`World`) separate from immutable `Assets`, temporary `RenderScratch`, and `Camera`. Uses generational `@derive(Copy, Eq)` integer IDs instead of aliasing pointers.
- **Two-Phase `WorldCmd` Queue**: `simulate` reads/updates kinematics and emits `Vec<WorldCmd>` without mutating unrelated actors/sectors mid-iteration; `apply_commands` validates target liveness/generation and executes commands deterministically with a cascade depth cap for `txID`/`rxID` chains, emitting `AudioEvent` and `HudSnapshot`.
- **Data-Driven Enum FSMs**: replaces Blood's `AISTATE*` function pointers with `enum AiState` + const tables + `match` dispatch (required for `blood 0.0.19` where closures are second-class).

### Why This Beats a 1:1 `engine.cpp` / `a-c.cpp` Port

| Concern | 1:1 Software `engine.cpp` / `a-c.cpp` | Indexed-Palette WebGL2 + `pkg/scene` + `pkg/sim` |
|---|---|---|
| WASM perf @ `640×480`+ | CPU-bound column/span loop; slow with slopes/ROR/high-res | GPU-accelerated; trivial 60 fps even at native DPI |
| `blood 0.0.19` fit | Heavy global arrays (`umost`/`dmost`/`sector[]`/`wall[]`), `asm` helpers, raw pointer aliasing | Pure `caps: []` value structs, integer indices, `enum` + `match` |
| Visual authenticity | Exact 8-bit classic look | Exact 8-bit texels, `64`-row `PLU[15]` shading, `PAL[5]` swaps, crisp `640×480` upscale, no bilinear blur |
| Maintainability | ~15k LOC monolithic rasterizer (`engine.cpp`) | Small decoupled packages; dirty-sector rebuilds reuse identical math for physics and rendering |
| WebAssembly size | Large lookup tables + rasterizer | Small scene builder + simulation core; GPU handles rasterization |

### Verified Real Blood 1.21 Dataset & E1M1 Inventory

Read-only inspection of local retail Blood v1.21 (`assets/`, gitignored) produced the ground-truth numbers driving every design decision below:

#### Global Archives

| Archive | Key Facts (Verified) |
|---|---|
| `TILES000.ART`–`TILES017.ART` | `18` files, `4,608` slots (`0..4607`), **`4,417` non-empty tiles**, **`26,011,860` pixel bytes (`24.81 MiB`)**. Max `w=320`, max `h=400` (`50` tiles exceed `256` px: `320×200` screens, `64×400` sky strips, etc.). Largest single tile: `#2044` (`320×200 = 64,000` bytes). Size histogram (max dim): `<=64`: `1,909`, `<=128`: `1,914`, `<=256`: `521`, `>256`: `73`. |
| `BLOOD.RFF` | `ver=0x0301`, `678` lumps: `SEQ` (`396`), `QAV` (`134`), `KVX` (`64`), `MAP` (`55`), `PLU` (`15`), `PAL` (`5`), `DAT` (`3`), `CLU` (`3`), `TXT` (`1`), `FLU` (`1`), `TLU` (`1`). |
| `PAL` lumps (`5`) | `BLOOD` (id `0`), `WATER` (id `1`), `BEAST` (id `2`), `SEWER` (id `3`), `INVULN1` (id `4`) — each `768` bytes (`256×3` RGB8, `flags=0x19`). |
| `PLU` lumps (`15`) | `NORMAL` (`0`), `SATURATE` (`1`), `BEAST` (`2`), `TOMMY` (`3`), `SPIDER3` (`4`), `GRAY` (`5`), `GRAYISH` (`6`), `SPIDER1` (`7`), `SPIDER2` (`8`), `FLAME` (`9`), `COLD` (`10`), `P1`–`P4` (`11`–`14`) — each `16,384` bytes (`64×256` indices, `flags=0x19`). |
| `TLU` lump (`1`) | `TRANS` (id `0`), **`65,536` bytes** (`256×256`, `flags=0x18`, unencrypted). |
| `SOUNDS.RFF` | `ver=0x0301`, `1,747` lumps: `SFX` (`941`, sizes `21..30` bytes), `RAW` (`790`, unsigned 8-bit mono PCM centered at `128`), `MID` (`12`), `WAV` (`2`), `TXT` (`1`), `TMB` (`1`). |

#### `E1M1.MAP` (*Cradle to Grave*)

| Metric | Verified Value | Design Implication |
|---|---|---|
| Header | `BLM\x1a`, `ver=0x0700` (encrypted), `rev=4597`, `start=(7658, 38271, 0)`, `ang=577`, `sec=22`, `vis=800`, `ptype=2`, `sky_log=4` (`16` tiles, `sky_offs=[0..15]`) | `111,431` bytes total: `111,427` body + `4`-byte trailing IEEE CRC32 (`0x76937196`, matches `zlib.crc32`) |
| Counts | `155` sectors (`101` `XSECTOR`), `1,498` walls (`49` `XWALL`), `559` sprites (`451` `XSPRITE`), max `63` walls/sector | Extended header sizes: `xSpriteSize=56`, `xWallSize=24`, `xSectorSize=60` |
| Slopes | `21` sloped sectors (`11` ceil, `18` floor, `8` both) | Mandatory in Phase 1 mesh builder & Phase 2 physics |
| Multi-loop sectors | **`13` sectors with holes/islands** (e.g. sec `122`: `49` walls, `4` loops; sec `58`/`59`/`100`/`111`: `3` loops) | Naive ear-clipper fails; hole-bridging triangulation is mandatory |
| Sector flags | Ceil: `parallax=30`, `swapxy=4`, `smoosh=0`, `align=19`. Floor: `parallax=0`, `swapxy=15`, `smoosh=0`, `align=34` | Must handle parallax sky, `swapxy`, and `align_to_first_wall` (including sloped scaling) |
| Wall flags | `masked=34`, `1way=4`, `trans=8`, `transrev=8`, `bswap=18`, `alignbot=351`, `xflip=26`, `yflip=0` | Non-zero pals: `6` (`26`), `8` (`8`), `4` (`3`), `5` (`1`) |
| Sprites | `face=364`, `wall=148`, `floor=47`, `trans=29`, `transrev=16`, `ycenter=559` (all!) | Non-zero pals: `5` (`22`), `9` (`7`), `8` (`5`), `14` (`4`), `11` (`1`), `13` (`1`) |
| ROR stack markers | **`2` linked pairs** (`kMarkerUpStack=11` / `kMarkerLowStack=12`), **non-zero XY offsets!** | Pair `data1=0`: sec `90 ↔ 65`, snapped `up-low = (+512, +512, -4096)`; Pair `data1=10`: sec `28 ↔ 30`, snapped `up-low = (+5888, -3072, +32768)` |
| Distinct static tiles | `203` (`min=0`, `max=3997`) | Plus dynamic tiles from `QAV`/`SEQ`/gib/effect spawns and `picanm` animations |
| Sector `lotag`/types | `600` (`kSectorZMotion`: `10`), `614` (`kSectorSlideMarked`: `9`), `617` (`kSectorRotate`: `3`), `602` (`kSectorZMotionSprite`: `2`), `616` (`kSectorSlide`: `2`), `604` (`kSectorTeleport`: `1`) | Phase 2 prioritizes these exact 6 sector types |
| `XSECTOR` commands | `0` (`kCmdOff`: `79`), `1` (`kCmdOn`: `8`), `64` (`kCmdNumberic+0`: `8`), `5` (`kCmdLink`: `4`), `3` (`kCmdToggle`: `1`), `65` (`kCmdNumberic+1`: `1`) | `busyWave (A,B)`: `(0,0)` cosine S-curve (`100`), `(1,1)` linear (`1`) |
| Wall `lotag`/types | `511` (`kWallGib`: `6`) | Breakable/gib walls |
| Enemies (`statnum=6`) | **`202` `kDudeCultistShotgun` (`12`)**, **`203` `kDudeZombieAxeNormal` (`7`)**, **`205` `kDudeZombieAxeBuried` (`9`)**, **`219` `kDudeBat` (`1`)**, **`220` `kDudeRat` (`17`)** | **Zero `201` (`kDudeCultistTommy`)** in E1M1! Ground AI FSMs in actual E1M1 cast |
| Weapons & ammo | Weapons: `41` Sawed-off (`2`), `42` Tommygun (`2`), `43` Flare (`2`), `46` Napalm (`2`). Ammo: `60` Spray (`6`), `62` TNT (`8`), `63` TNT Box (`4`), `64` Prox (`2`), `65` Remote (`4`), `68` Shells (`5`), `70` Voodoo (`1`), `72` Drum (`5`), `76` Flares (`7`), `79` Gas (`4`). | Verified against `common_game.h:240-275` |
| Keys, health, armor, powerups, flags | Keys: `100` `kItemKeySkull` (`1`), `103` `kItemKeyDagger` (`1`). Health: `107` DoctorBag (`1`), `109` LifeEssence (`4`), `110` LifeSeed (`1`). Armor: `141` Body (`2`), `142` Fire (`1`), `144` Super (`1`). Powerups: `117` `kItemTwoGuns` (`1`), `121` `kItemCrystalBall` (`1`), `125` `kItemBeastVision` (`1`). Team flags: `145` `kItemFlagABase` (`1`), `146` `kItemFlagBBase` (`1`). | Verified against `common_game.h:277-320` |
| Switches, props, traps, ambient | Switches: `20` Toggle (`14`), `21` OneWay (`12`), `22` Combo (`9`). Props/traps: `30` Torch (`5`), `400` TNT Barrel (`2`), `408` WallCrack (`4`), `412` Tree (`3`), `416` GibObj (`129`), `417` ExplodeObj (`30`), `459` Exploder (`15`). Generators/audio: `701`–`702` Drip (`5`), `708` `kGenSound` (`9`), `709` `kSoundSector` (`17`), `710` Ambient SFX (`23`), `711` `kSoundPlayer` (`9`). | Plus `1`–`5`/`8` markers |

---

## 2. Architecture & Package Layout

### Package Dependency Graph

```text
pkg/formats   (caps: [], test_caps: [.Fs], zero unsafe)
   ▲     ▲     ▲
   │     │     └──────────────────────┐
pkg/render2d (caps: [], zero unsafe)  │
   ▲                                  │
   │           pkg/scene (caps: [], deps: [formats], zero unsafe)
   │              ▲
   │              │  pkg/sim (caps: [], deps: [formats, scene], zero unsafe)
   │              │     ▲
   └── pkg/wasm ──┴─────┘  (caps: [], ffi: ["b2_*"])
          │
          ▼  (web/blood2.wasm, zero host imports)
web/  (ES modules, every .js file < 600 lines)
  ├── idb.js           IndexedDB persistence
  ├── wasm_client.js   WASM instantiation, memory.grow-safe views, b2_* wrappers
  ├── gl_renderer.js   WebGL2 R8UI atlas, PLU/PAL/TLU, tile-anim LUT, shaders, FBO, sky, ROR stencil
  ├── audio.js         WebAudio SFX decoder/mixer + optional blood02..09.ogg music
  ├── hud.js           Minimal Canvas/DOM HUD overlay + QAV weapon pass coordination
  └── host.js          App state, input (Pointer Lock/WASD/mouse), UI, RAF loop
```

### Invariants

1. **`caps: []` and zero `unsafe`** in `pkg/formats`, `pkg/render2d`, `pkg/scene`, and `pkg/sim`. Native unit/integration tests run via `blood test` without a browser.
2. **No mutable globals or aliasing pointers.** `Session` (inside `pkg/wasm`) owns four distinct structs:
   - `assets: Assets` (immutable after load: `Rff`, `SoundsRff`, `PaletteSet`, `PluSet`, `TransTable`, `TileSet`, `QavSet`, `SeqSet`, `BloodMap` baseline).
   - `world: World` (mutable simulation state: `MapGeo`, `ActorStore`, `PlayerState`, `EventQueue`, `SectorMotion`, `Rng`, `tick: u32`).
   - `scratch: RenderScratch` (reusable output buffers for dirty mesh chunks, sprite quads, QAV quads, audio events, HUD snapshot — avoids per-frame heap churn).
   - `camera: Camera` (free-cam in Phase 1; bound to `PlayerState` eye position + pitch/yaw in Phases 2–3).
3. **`@overflow(wrap)`** on all fixed-point, hashing, crypto, and wrapping arithmetic; explicit `.to_u8()` / `.to_i32()` / `.to_f32()` conversions (no `as` casts); `//` / `///` comments only in `.blood` files.
4. **Hard 1,000-line cap applies to code/source files only** (excluding `*.md` documentation). Modularize `web/host.js` (currently `1,348` lines) into 6 cohesive ES modules in Phase 1, keeping every `.js` file under `600` lines.

---

## 3. Phase 1 — Indexed-Palette WebGL2 3D Renderer & E1M1 Free-Cam

### 3.1 `pkg/formats` Additions (`caps: []`, zero `unsafe`)

1. **`PaletteSet` (`pkg/formats/pal.blood`)**:
   - Load all 5 `PAL` lumps from `BLOOD.RFF` by `(id, "PAL")` with name fallback (`BLOOD`, `WATER`, `BEAST`, `SEWER`, `INVULN1` per NBlood `screen.cpp:89-95`).
   - Validate exact size `768` bytes (256 × RGB8, `0..255`). Force index `255` to `(0, 0, 0)` per `scrLoadPalette`.
   - Expose `rgba_atlas_bytes() -> [u8]`: `256 × 5 × 4 = 5,120` bytes (`RGBA8`, alpha `255` for indices `0..254`, alpha `0` for index `255`).
2. **`PluSet` (`pkg/formats/plu.blood`)**:
   - Load all 15 `PLU` lumps (`NORMAL`..`P4` per NBlood `screen.cpp:71-87`).
   - Validate exact size `16,384` bytes (`64` shade rows × `256` color indices; row `0` = brightest, row `63` = darkest).
   - Pack into contiguous `256 × 64 × 15 = 245,760` bytes (`R8UI` `TEXTURE_2D_ARRAY`).
3. **`TransTable` (`pkg/formats/tlu.blood`)**:
   - Load `("TRANS", "TLU")` from `BLOOD.RFF`. Validate exact size `65,536` bytes (`256×256` `R8UI`, indexed `[src_idx * 256 + dst_idx]`).
4. **`picanm` Decoding (`pkg/formats/art.blood`)**:
   - Verified against NBlood `source/build/src/tiles.cpp:386-396` (`tileConvertAnimFormat`):
     - `num_frames = picanm & 63u32` (animation frame count minus 1)
     - `anim_type = picanm & 192u32` (`0` = none, `64` = osc, `128` = fwd, `192` = back)
     - `x_ofs = ((picanm >> 8u32) & 255u32).to_u8().to_i8()` (signed pixel X offset)
     - `y_ofs = ((picanm >> 16u32) & 255u32).to_u8().to_i8()` (signed pixel Y offset)
     - `anim_speed = (picanm >> 24u32) & 15u32` (`totalclock >> anim_speed`)
     - `extra = (picanm >> 28u32) & 15u32`
5. **`BloodMap` Trailing CRC32 Helper (Wave 2a, `pkg/formats/map.blood`)**:
   - E1M1 ends with 4-byte IEEE CRC32 over `data[0..len-4]` (`0x76937196`). Add optional `validate_map_crc32(data: [u8]) -> bool` in Wave 2a alongside `XSector`/`XWall`/`XSprite` expansion without rejecting modded maps that omit the checksum.

### 3.2 `pkg/scene` — Pure-Blood Geometry Builder (`caps: []`, zero `unsafe`)

#### Coordinate Transform, Winding & Normals

Build uses a **left-handed Z-down** coordinate system: `+X` east, `+Y` south, `+Z` down, with **`16` Build Z units = `1` Build XY unit**. Convert to **right-handed OpenGL Y-up**:

```text
const XY_SCALE: f32 = 1.0 / 64.0
const Z_SCALE:  f32 = 1.0 / (64.0 * 16.0)   // = 1.0 / 1024.0 (preserves exact 16:1 ratio)

gl_x =  build_x * XY_SCALE
gl_y = -build_z * Z_SCALE      // Build Z is down; GL Y is up
gl_z =  build_y * XY_SCALE     // Build +Y becomes GL +Z
```

Handedness check: `det([[1,0,0],[0,0,-1],[0,1,0]]) = +1` (proper rotation). All interior room faces use **`gl.CCW` front-face culling** with **inward-facing normals**:

- **Build outer loop orientation**: In Build `(x, +y south)`, moving along wall `p0 -> p1` keeps the sector interior to the **right** of `p0 -> p1` (CW on screen, shoelace `sum(x_i*y_{i+1} - x_{i+1}*y_i) > 0`).
  - Take test triangle `p0=(0,0,0), p1=(100,0,0), p2=(100,100,0)` → GL `v0=(0,0,0), v1=(100,0,0), v2=(100,0,100)`.
  - `(v1 - v0) × (v2 - v0) = (100, 0, 0) × (100, 0, 100) = (0, -10000, 0)` (**downward `-gl_y`** = ceiling normal!).
- **Floor triangles**: **reverse** Build outer-loop winding `(v0, v2, v1)` so normals point **`+gl_y` (up into the room)**.
- **Ceiling triangles**: **keep** Build outer-loop winding `(v0, v1, v2)` so normals point **`-gl_y` (down into the room)**.
- **Wall quads** (segment `p0 -> p1`, interior on the right = `+gl_z` for `p0=(0,0) -> p1=(100,0)`):
  - Vertices: `p0_bot`, `p1_bot`, `p1_top`, `p0_top` (`gl_y` top > `gl_y` bot).
  - Triangles: **`(p0_bot, p1_bot, p1_top)`** and **`(p0_bot, p1_top, p0_top)`**.
  - Cross-product check: `(p1_bot - p0_bot) × (p1_top - p0_bot) = (100, 0, 0) × (100, 100, 0) = (0, 0, +10000)` (**inward into the sector!**).
- Lock all three invariants with a unit test on a square test room asserting inward-facing normals for all 4 walls, `+gl_y` for the floor, and `-gl_y` for the ceiling.

#### Build Slope Formula (`heinum`)

Verified directly from NBlood `source/build/src/engine.cpp:14337-14395` (`getceilzofslopeptr` / `getflorzofslopeptr`):

```text
if (stat & 2) == 0:
    return base_z

w0 = wall[sec.wall_ptr]
w1 = wall[w0.point2]
dx = (w1.x - w0.x).to_f64()
dy = (w1.y - w0.y).to_f64()
len = sqrt(dx * dx + dy * dy)
if len == 0.0:
    return base_z

perp = (dx * (py - w0.y).to_f64() - dy * (px - w0.x).to_f64()) / len
// dmulscale3 divides by 8, nsqrtasm<<5 multiplies len by 32 -> divisor = 256
delta_z = (heinum.to_f64() * perp) / 256.0
return base_z + round_i32(delta_z)
```

`heinum = 4096` gives `delta_z = 16 * perp` Build Z units = `1 * perp` Build XY unit = **exact `45°` slope**.

#### Multi-Loop Sector Triangulation (Concave + Holes/Islands)

E1M1 has **`13` multi-loop sectors** (up to `4` loops and `49` walls in sector `122`). Algorithm in `pkg/scene/triangulate.blood`:

1. Trace `wall_ptr..wall_ptr+wall_num` via `point2` into closed vertex loops (guard broken chains with a visited bitset and step cap).
2. Compute signed 2D shoelace area `A` for each loop in Build XY. Group inner hole contours (opposite winding, bbox/point-in-polygon inside parent) with their enclosing outer loop (supports disjoint outer islands with nested holes).
3. Sort holes descending by rightmost vertex X (`max_x`).
4. Splice each hole into its outer loop via **Eberly bridge insertion**: cast `+X` ray from hole's rightmost vertex `M` to nearest visible outer edge intersection `I`; bridge to `I` if it is a vertex, else to the reflex outer vertex inside `(M, I, P)` minimizing angle to `(M, I)`.
5. Run **ear clipping** on the merged simple polygon (with collinear/zero-length tolerance and stall guard).
6. Emit triangles with **reversed winding for floors** (`+gl_y`) and **original Build winding for ceilings** (`-gl_y`).

#### Wall Quad Generation & Exact Build UVs

For each wall `wi` from `p0 = wall[wi]` to `p1 = wall[p0.point2]`:

- Compute `[cz0, fz0]` and `[cz1, fz1]` at `p0`, `p1` in `sec` via the slope formula.
- **1-sided solid wall (`next_sector < 0`)**: emit one solid quad `(fz0..cz0) → (fz1..cz1)`. `ref_z = (wal.cstat & 4) ? sec.floor_z : sec.ceil_z`.
- **2-sided portal (`next_sector >= 0`)**: compute `[ncz0, nfz0]` and `[ncz1, nfz1]` at `p0`, `p1` in `next_sector`.
  - **Upper wall**: emitted where `cz0 < ncz0 || cz1 < ncz1` (skip if both sectors have parallax ceilings `(cstat & 1) != 0`, `polymost.cpp:6430`). `ref_z = (wal.cstat & 4) ? sec.ceil_z : next_sec.ceil_z`.
  - **Lower wall**: emitted where `fz0 > nfz0 || fz1 > nfz1` (skip if both sectors have parallax floors, `polymost.cpp:6476`).
    - **`CSTAT_WALL_BOTTOM_SWAP (2)`** (`polymost.cpp:6485-6515`): if set, read **`picnum`, `shade`, `pal`, `xpanning`, `ypanning`, `CSTAT_WALL_ALIGN_BOTTOM (4)`, and `CSTAT_WALL_YFLIP (256)` from `next_wall`** (`nwal`). Keep **`xrepeat`, `yrepeat`, and `CSTAT_WALL_XFLIP (8)` from `wal`!** `ref_z = (nwal.cstat & 4) ? sec.ceil_z : next_sec.floor_z`.
  - **Masked wall (`(wal.cstat & 48) == CSTAT_WALL_MASKED (16)`)**: two-sided alpha-tested midwall using `overpicnum`, clamped to `[max(cz, ncz), min(fz, nfz)]`. `ref_z = (wal.cstat & 4) ? min(sec.floor_z, next_sec.floor_z) : max(sec.ceil_z, next_sec.ceil_z)`. Disable backface culling (or emit both sides) since players see masked walls from both sides. Route `CSTAT_WALL_TRANSLUCENT (128)` / `CSTAT_WALL_TRANS_FLIP (512)` to the translucent pass.
  - **1-way wall (`(wal.cstat & CSTAT_WALL_1WAY (32)) != 0`, including `16 | 32`)**: solid one-sided midwall using `overpicnum` (`polymost.cpp:6545-6585`), visible from the front sector only. `ref_z = (wal.cstat & 4) ? sec.ceil_z : next_sec.ceil_z`.
- **Wall UV math** (verified against `polymost.cpp:5065-5105, 6405-6585`; emitted in **tile multiples**, wrapped via `fract()` in GLSL):
  - **Horizontal (`u_tex`)** — `xpanning` is in **texels** (`polymost.cpp:6406-6408`), NOT `1/256` fractions!
    - `u_px_0 = src_xpan`, `u_px_1 = src_xpan + wal.xrepeat * 8.0`
    - If `wal.cstat & CSTAT_WALL_XFLIP (8)` (`polymost.cpp:6454-6460, 6512-6517`):
      - `t = wal.xrepeat * 8.0 + src_xpan * 2.0`
      - `u_px_0 = t - u_px_0` (`= wal.xrepeat * 8.0 + src_xpan`)
      - `u_px_1 = t - u_px_1` (`= src_xpan`)
    - Normalize by tile width: `u_tex = u_px / tile_w` (`tile_w` from `TileSet`).
  - **Vertical (`v_tex`)** — `ypanning` is `0..255` fraction of tile height (`polymost.cpp:5094`):
    - `v_tex = ((z - ref_z) * wal.yrepeat) / (2048.0 * tile_h) + src_ypan / 256.0` (verified against `polymost.cpp:5070`: `2048 = 128 * 16`. Sanity check on a `1024 XY × 16384 Z` square wall with `xrepeat=8, yrepeat=8, tile_w=64, tile_h=64`: `u_tex = 64/64 = 1.0`, `v_tex = (16384*8)/(2048*64) = 1.0`!).
    - If `src_cstat & CSTAT_WALL_YFLIP (256)`: negate `v_tex = -v_tex`.

#### Floor & Ceiling UVs (Including Sloped Relative Alignment)

Verified against `polymost.cpp:4872-4960, 5019-5023`:

- Start from Build world coords `(bx, by)`.
- If `stat & 64` (`align_to_first_wall`): translate by `-(w0.x, w0.y)`, rotate into first wall's local frame `(along, perp)` using unit vector `(dx, dy) / |d|`, and XOR `flip_bit = (stat & 4) ? 16 : 32`.
- Scale: `s = (stat & 8) ? (1.0 / 8.0) : (1.0 / 16.0)` (double-smoosh bit `3`). Divide by exact unpadded atlas dims `tile_w` / `tile_h` so `fract(v_uv)` wraps cleanly without stretching NPOT textures (note: Blood/Build classic pads `picsiz` to `pow2_floor` in `tiles.cpp:281-293`; standard Blood floor/ceiling tiles are power-of-2, so this matches identically for all POT tiles and prevents gutter clipping on any NPOT floor/ceiling):
  - `u_tile = (fx * s) / tile_w`
  - `v_tile = (-fy * s) / tile_h`
- If `stat & 4` (`swapxy`): swap `(u_tile, v_tile)`.
- If `stat & 16` (`xflip`): `u_tile = -u_tile`.
- If `stat & 32` (`yflip`): `v_tile = -v_tile`.
- **Panning**: `pan_u = xpanning / 256.0`, `pan_v = ypanning / 256.0`.
- **Sloped relative alignment** (`(stat & (2 | 64)) == (2 | 64)`, `polymost.cpp:4944-4952, 5019-5023`):
  - `slope_factor = sqrt((heinum / 4096.0)^2 + 1.0)`.
  - If `!(stat & 4)`: divide `pan_v` by `slope_factor`, then multiply final `v_tile` by `slope_factor`.
  - Else (`stat & 4`): divide `pan_u` by `slope_factor`, then multiply final `u_tile` by `slope_factor`.
- Add `pan_u`, `pan_v` (before the final slope-factor multiply above).

#### Parallax Sky (Single Committed Pass Strategy)

E1M1 has `30` parallax ceiling sectors (`sky_log=4`, `16` tiles, `sky_offs=[0..15]`, `ptype=2`; Blood sky strips are `64×400` tiles, e.g. `#2500`–`#2515`).

- **Committed strategy — Dedicated Sky Pass** (pass `3`, separate GLSL program `sky_prog`, **no** sky branch inside the main shader):
  1. During opaque pass, parallax ceiling/floor quads are **skipped** (not drawn in pass `0`).
  2. In the **sky pass** (drawn after opaque world, `depthFunc = LEQUAL`, `depthMask = true`), draw all parallax ceiling/floor polygons (`pass = 3`) using `sky_prog`.
  3. `sky_prog` passes world position to fragment shader, computes normalized camera ray `ray = normalize(v_world_pos - u_cam_pos)`, and samples the multi-tile sky directly:
     - `az = (length(ray.xz) < 1e-4) ? 0.0 : fract((atan(ray.z, ray.x) + PI) / (2.0 * PI))` (guard zenith/nadir `atan(0, 0)` against `NaN` in GLSL ES 3.00).
     - `sky_count = 1 << clamp(u_sky_log, 0, 4)` (max `16` slots; `b2_sky_info` returns `B2_ERR_OVERFLOW (-10)` if `sky_log_num_tiles > 4` — see §6.1).
     - `slot = int(floor(az * float(sky_count))) & (sky_count - 1)`.
     - Carry `a_tile` on sky vertices so maps with distinct parallax ceiling/floor base tiles work seamlessly: `tile_id = clamp(int(v_tile) + u_sky_offsets[slot], 0, 5119)`.
     - `u_local = fract(az * float(sky_count))`.
     - Elevation for Blood's tall sky strips (`64×400`, `horiz_frac = 65536`): `v_local = clamp(0.5 - (ray.y / max(length(ray.xz), 0.001)) * u_sky_v_scale, 0.0, 1.0)` (default `u_sky_v_scale = 0.5`, tuned to match NBlood's horizon line on E1M1).
     - Look up `tile_id` in `u_tile_meta` (`RGBA16UI`), fetch `u_atlas` with **clamped texel coords** `clamp(ivec2(floor(vec2(u_local, v_local) * vec2(float(w_px), float(h_px)))), ivec2(0), ivec2(w_px - 1, h_px - 1))` (so `v_local == 1.0` never reads the 1-px atlas gutter!), unshaded (`shade_row = 0`, `plu = 0`), resolve via `u_pal[u_cur_pal]`.
  4. Result: zero seams across arbitrary camera pitch/yaw/slopes, exact depth occlusion by surrounding walls/buildings, and a clean main shader.

#### Sprite Emission & `picanm.yofs` Convention

All `559` sprites in E1M1 have `CSTAT_SPRITE_YCENTER (128)` set. Skip `CSTAT_SPRITE_INVISIBLE (32768)`, `xrepeat == 0`, `yrepeat == 0`, and non-renderable editor markers (`kMarkerSPStart..kMarkerEarthQuake`, `kGen*`, `kSound*`).

- World dimensions from Build repeat: `w_xy = (tile_w * xrepeat) / 4.0`, `h_xy = (tile_h * yrepeat) / 4.0` in Build XY units (Z height = `h_xy * 16.0`).
- **Offsets (`polymost.cpp:7775-7803`)**:
  - Combine `x_ofs = picanm.x_ofs + sprite.xoffset`, `y_ofs = picanm.y_ofs + sprite.yoffset`.
  - **Positive `picanm.yofs` shifts sprites UP** (toward smaller Build Z / larger `gl_y`)!
  - Odd-dimension half-texel centering (`polymost.cpp:7801-7802`): add `(tile_w & 1) * 0.5 * (xflip ? 1.0 : -1.0)` to `x_ofs`, and `((ycenter && (tile_h & 1)) ? 0.5 : 0.0)` to `y_ofs`.
  - Apply scaled offsets: `dx_xy = 0.2 * xrepeat * x_ofs` (`polymost.cpp:7801`), `dz_build = 4.0 * yrepeat * y_ofs` (so `y_center_z = sprite.z - dz_build` when `ycenter` is set, else bottom sits at `sprite.z - dz_build`).
- Alignment (`cstat & 48`):
  - `0` (`FACING`, `364` in E1M1): camera-facing cylindrical billboard emitted in `pkg/scene` from camera yaw `(sin, cos)`; multiply horizontal width by **`256.0 / 320.0` (`0.8×`)** matching `polymost.cpp:7779`.
  - `16` (`WALL`, `148` in E1M1): oriented along `sprite.ang` (respect `CSTAT_SPRITE_ONE_SIDED` `64`, `XFLIP` `4`, `YFLIP` `8`).
  - `32` (`FLOOR`, `47` in E1M1): flat horizontal quad at `sprite.z` rotated by `sprite.ang` (**ignores `CSTAT_SPRITE_YFLIP`**, `polymost.cpp:7793`).
- Translucency: route `CSTAT_SPRITE_TRANSLUCENT (2)` and `CSTAT_SPRITE_TRANSLUCENT_INVERT (512)` into the back-to-front depth-sorted translucent buffer.

#### Room-Over-Room (ROR) — Verified Snapped E1M1 Offsets & Full Stencil Spec

Verified directly from NBlood `source/blood/src/warp.cpp:117-137` (`warpInit`): `kMarkerUpStack (11)` snaps its Z to **`getflorzofslope(sectnum, x, y)`**, and `kMarkerLowStack (12)` snaps its Z to **`getceilzofslope(sectnum, x, y)`**. Both E1M1 pairs are unsloped:

- **Pair `data1 = 0`** (`link_id = 1`): `UpStack` spr `140` sec `90` `xy=(19968, 38912)`, `raw_z=-12544 → snap_z=-12288` ↔ `LowStack` spr `0` sec `65` `xy=(19456, 38400)`, `snap_z=-8192`.
  - Build offset `up - low = (+512, +512, -4096)`.
  - GL offset `up - low = (+8.0, +4.0, +8.0)` (`XY_SCALE=1/64`, `Z_SCALE=1/1024`).
- **Pair `data1 = 10`** (`link_id = 2`): `UpStack` spr `47` sec `28` `xy=(-7552, 30592)`, `raw_z=-10496 → snap_z=-10240` ↔ `LowStack` spr `46` sec `30` `xy=(-13440, 33664)`, `snap_z=-43008`.
  - Build offset `up - low = (+5888, -3072, +32768)`.
  - GL offset `up - low = (+92.0, -32.0, -48.0)`.

**Stack Isolation & Stencil-Portal Rendering Pass (`web/gl_renderer.js`, max recursion = `1`)**:
1. **Stack partitioning & cap routing (`pkg/scene`)**: Skip `kMarkerUpStack` sector floors and `kMarkerLowStack` sector ceilings in `pass = 0` (`opaque`) — emit them **only** in `pass = 2` (`ror_cap`). Initialize `stack_id[sec] = 0xFFFF` for all sectors. Assign sequential IDs (`0, 1, ...`) by BFS over portal walls (`next_sector >= 0`) starting from each ROR link endpoint (`up_sec`, `low_sec`), skipping walls with `next_sector < 0`, already-assigned sectors (`stack_id[s] != 0xFFFF`), or sectors owning an opposite-kind ROR marker. Remaining unvisited sectors form the base stack. If a non-E1M1 map connects an upper and lower stack via ordinary side portals, merge them and rely on portal-plane clipping only (`u_clip_enabled = 1`). Emit **2 directional `RorLinkRecord` entries per pair** (`4` records for E1M1), each with a unique `link_id` in `1..255`. Emit contiguous `DrawRange { stack_id, pass, start_vert, count_vert }` records (via `b2_scene_draw_ranges`) so JS draws strictly one stack per pass.
2. **Main opaque pass**: Clear color, depth, stencil (`0`). Query `cur_stack = b2_camera_stack(h, cam_sect)`. Draw **only** `cur_stack` opaque geometry (`pass=0`), opaque sprites, and sky (`pass=3`) with `u_clip_enabled = 0`. (Defer `cur_stack` translucent surfaces to Step 7 to avoid double-drawing!)
3. **Portal mask write** (for each ROR link with `src_stack == cur_stack`, using its cap range and direction from `b2_ror_links`):
   - `gl.enable(gl.STENCIL_TEST)`, `gl.stencilMask(0xff)`, `gl.stencilFunc(gl.ALWAYS, link_id, 0xff)`, `gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE)`.
   - `gl.colorMask(false, false, false, false)`, `gl.depthMask(false)`, `gl.depthFunc(gl.LESS)`.
   - Draw the link's portal cap range (`pass = 2`). Only visible, unoccluded pixels of the portal aperture get stamped with `link_id`.
4. **Depth clear inside stencil aperture**:
   - `gl.stencilFunc(gl.EQUAL, link_id, 0xff)`, `gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP)`.
   - `gl.depthMask(true)`, `gl.depthFunc(gl.ALWAYS)`.
   - Draw a full-screen quad at NDC `z = +1.0` (far plane) with `colorMask(false, false, false, false)` to reset depth to `1.0` strictly inside the portal silhouette.
5. **Shifted linked-stack draw + explicit clip plane**:
   - Re-enable `gl.colorMask(true, true, true, true)`, `gl.depthFunc(gl.LESS)`, `gl.stencilMask(0x00)` (no recursion inside portal pass).
   - **Exact view shift sign**:
     - Viewing **`UpStack → LowStack`** (`direction = 0`): `cam_shifted = cam - (up - low)` (equivalently shift `LowStack` world by `+(up - low)`).
     - Viewing **`LowStack → UpStack`** (`direction = 1`): `cam_shifted = cam + (up - low)` (equivalently shift `UpStack` world by `-(up - low)`).
   - Enable **`u_clip_enabled = 1`** and **`uniform vec4 u_clip_plane`** in both `main_prog` and `sky_prog` (`if (u_clip_enabled != 0 && dot(vec4(v_world_pos, 1.0), u_clip_plane) < 0.0) discard;`) with seam epsilon `1e-4`:
     - **`Up→Low`** (`direction = 0`, keep `y <= clip_y`): `u_clip_plane = vec4(0.0, -1.0, 0.0, clip_y + 1e-4)`.
     - **`Low→Up`** (`direction = 1`, keep `y >= clip_y`): `u_clip_plane = vec4(0.0, 1.0, 0.0, -clip_y + 1e-4)`.
   - Pass **`u_cam_pos = cam_shifted`** to `sky_prog` as well so sky azimuth/elevation matches the shifted camera.
   - Draw the linked stack's opaque + sky + linked-stack sprites + linked-stack translucent pass.
6. **State restore**: Reset `u_clip_enabled = 0`, disable `gl.STENCIL_TEST`, restore `gl.stencilMask(0xff)`, `gl.colorMask(true, true, true, true)`, `gl.depthFunc(gl.LESS)`, `gl.depthMask(true)`.
7. **Main translucent pass**: Render `cur_stack` translucent walls/sprites **once**, back-to-front (if no ROR link has `src_stack == cur_stack`, this may run immediately after Step 2).

#### Dirty-Sector Incremental Mesh Rebuilds

Each sector stores chunk ranges inside the pass VBOs. When `apply_commands` modifies a sector's `floor_z`, `ceil_z`, `shade`, `panning`, or wall geometry, it marks that sector (and neighbors sharing a portal wall) dirty. Before rendering, `pkg/scene` rebuilds only dirty sector ranges (`1..8` sectors/frame, `< 0.2 ms`) and `b2_scene_dirty_ranges` emits `(pass, start_vert, count_vert)` triples (clearing the dirty list on read) so JS updates only those spans with `gl.bufferSubData`.

### 3.3 WebGL2 Atlas, Tile Animation LUT & Indexed-Palette Shaders

#### Atlas Ownership & Lifecycle Order (Single Source of Truth = JS, Zero Round-Trip)

`pkg/scene` only emits `a_tile: u32` and reads `tile_dims` + `picanm` directly from `TileSet` in WASM — **JS never needs to send atlas rects back into WASM**:

1. JS calls `b2_load_rff(h, bloodRffBytes)` and `b2_load_art(h, artBytes)` for `TILES000`–`TILES017.ART`.
2. JS queries `b2_tile_count(h)` and `b2_tile_info(h, i, metaBuf)` for each tile `0..count-1`.
3. JS shelf-packs all non-empty tiles sorted by height descending into `2048 × 2048 × N` `Uint8Array` pages (`1 px` gutter). Verified full retail Blood 1.21 (`4,417` tiles, `24.81 MiB`): **`N = 7` layers (`28.00 MiB` GPU RAM)**, zero overflow.
4. JS transposes each column-major ART tile into row-major bytes via `b2_tile_pixels_rowmajor(h, i, tmpBuf)` directly into its assigned shelf rect and uploads each layer to `u_atlas` (`gl.R8UI`, `gl.NEAREST`, `CLAMP_TO_EDGE`, no mipmaps).
5. JS builds the **JS-only `u_tile_meta` `Uint16Array(1024 * 5 * 4)` (`40,960` bytes)** packing `[x_px, y_px, w_px | (layer << 12), h_px]` per tile ID and uploads it as a `1024 × 5` `RGBA16UI` texture.
6. JS calls **`b2_scene_build(h)`** (completely decoupled from JS atlas packing!).

#### Supporting Lookup Textures

| Texture | Format | Dimensions | Size | Notes |
|---|---|---|---|---|
| `u_atlas` | `R8UI` `TEXTURE_2D_ARRAY` | `2048 × 2048 × N` (`N=7` full) | `28.0 MiB` | Raw tile indices (`0..254`, `255` = transparent) |
| `u_tile_meta` | `RGBA16UI` `TEXTURE_2D` | `1024 × 5` (`5,120` slots) | `40 KiB` | `.r=x_px`, `.g=y_px`, `.b=w_px \| (layer << 12)`, `.a=h_px` |
| `u_plu` | `R8UI` `TEXTURE_2D_ARRAY` | `256 × 64 × 15` | `240 KiB` | Row `0..63` = shade, col `0..255` = index, layer `0..14` = PLU ID |
| `u_pal` | `RGBA8` `TEXTURE_2D` | `256 × 5` | `5 KiB` | Row `0..4` = `BLOOD`, `WATER`, `BEAST`, `SEWER`, `INVULN1`; alpha `0` at index `255` |
| `u_trans` | `R8UI` `TEXTURE_2D` | `256 × 256` | `64 KiB` | `TRANS.TLU` (reserved for optional exact-index translucent pass; see §8) |

#### `picanm` Tile Animation Path (Zero VBO Rebuilds)

Because `SceneVertex` stores `a_tile: u32` and the fragment shader looks up `(x_px, y_px, w_px, h_px, layer)` dynamically in `u_tile_meta`:
- JS maintains a small list of animated tile IDs (where `picanm.num_frames > 0 && picanm.anim_type != 0`, typically `< 150` tiles across the entire game).
- On each `120 Hz` clock step (matching `engine.cpp:2501-2516`: `i = totalclock >> anim_speed`, `OSC`/`FWD`/`BACK`), compute `target_id = tile_id + frame_offset`. For **`PICANM_ANIMTYPE_BACK (192)`** (`offs = -(i % (animnum + 1))`), clamp `target_id` to `[0, tile_count - 1]`; if the target frame is empty (`w_px == 0 || h_px == 0`), fall back to the base `tile_id`. Update **only changed slots** inside `u_tile_meta` with `gl.texSubImage2D`.
- Every animated wall, floor, water/lava surface, torch, and switch animates smoothly with **zero WASM calls and zero VBO rebuilds**.

#### GLSL ES 3.00 Main Vertex Shader (Matches `SceneVertex` 36-byte Layout)

```glsl
#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 a_pos;      // offset 0:  GL world position (f32[3])
layout(location = 1) in vec2 a_uv;       // offset 12: tile-multiple UVs (f32[2])
layout(location = 2) in uint a_tile;     // offset 20: ART picnum (vertexAttribIPointer!)
layout(location = 3) in uint a_flags;    // offset 24: bits 0..3: plu_id, 4..5: trans_mode (vertexAttribIPointer!)
layout(location = 4) in float a_shade;   // offset 28: base shade (-128..127)
layout(location = 5) in float a_vis;     // offset 32: sector visibility (0..255, 0 -> default 16)

uniform mat4 u_view_proj;
uniform mat4 u_view;

out vec3 v_world_pos;
out vec2 v_uv;
flat out uint v_tile;
flat out uint v_plu;
flat out uint v_trans;
out float v_shade;
out float v_vis;
out float v_view_dist;

void main() {
    vec4 view_pos = u_view * vec4(a_pos, 1.0);
    v_world_pos = a_pos;
    v_view_dist = -view_pos.z;
    v_uv = a_uv;
    v_tile = a_tile;
    v_plu = a_flags & 15u;
    v_trans = (a_flags >> 4u) & 3u;   // 0=opaque, 1=trans33, 2=trans67
    v_shade = a_shade;
    v_vis = a_vis;
    gl_Position = u_view_proj * vec4(a_pos, 1.0);
}
```

*CRITICAL WebGL2 binding rule*: **`a_tile` (loc 2) and `a_flags` (loc 3) MUST be bound with `gl.vertexAttribIPointer(loc, 1, gl.UNSIGNED_INT, 36, offset)`** (integer attribute — using `vertexAttribPointer` silently converts to float or errors in WebGL2!).

#### GLSL ES 3.00 Main Fragment Shader

```glsl
#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp usampler2DArray;

uniform usampler2DArray u_atlas;
uniform usampler2D u_tile_meta;   // 1024 x 5 RGBA16UI
uniform usampler2DArray u_plu;    // 256 x 64 x 15 R8UI
uniform sampler2D u_pal;          // 256 x 5 RGBA8
uniform int u_atlas_layers;       // e.g. 7
uniform float u_global_vis;       // map.header.visibility (E1M1 = 800)
uniform float u_vis_scale;        // tuned against NBlood classic (~1.0 / 3276800.0)
uniform int u_cur_pal;            // 0=BLOOD, 1=WATER, 2=BEAST, 3=SEWER, 4=INVULN1
uniform int u_clip_enabled;       // 1 inside ROR portal pass, 0 otherwise
uniform vec4 u_clip_plane;        // dot(vec4(v_world_pos, 1.0), u_clip_plane) < 0.0 -> discard

in vec3 v_world_pos;
in vec2 v_uv;
flat in uint v_tile;
flat in uint v_plu;
flat in uint v_trans;
in float v_shade;
in float v_vis;
in float v_view_dist;

out vec4 frag_color;

void main() {
    if (u_clip_enabled != 0 && dot(vec4(v_world_pos, 1.0), u_clip_plane) < 0.0) {
        discard;
    }
    int tid = clamp(int(v_tile), 0, 5119);
    uvec4 meta = texelFetch(u_tile_meta, ivec2(tid & 1023, tid >> 10), 0);
    int w_px = int(meta.b & 4095u);
    int h_px = int(meta.a);
    if (w_px <= 0 || h_px <= 0) {
        discard;
    }
    int layer = clamp(int(meta.b >> 12u), 0, max(u_atlas_layers - 1, 0));
    ivec2 origin = ivec2(int(meta.r), int(meta.g));
    vec2 local = fract(v_uv);
    ivec2 tex_xy = clamp(
        origin + clamp(ivec2(floor(local * vec2(float(w_px), float(h_px)))), ivec2(0), ivec2(w_px - 1, h_px - 1)),
        ivec2(0),
        ivec2(2047)
    );
    uint raw_idx = texelFetch(u_atlas, ivec3(tex_xy, layer), 0).r;
    if (raw_idx == 255u) {
        discard;
    }

    float comb_vis = u_global_vis * (v_vis == 0.0 ? 16.0 : mod(v_vis + 16.0, 256.0));
    float dist_build = v_view_dist * 64.0;
    int shade_row = clamp(int(floor(v_shade + dist_build * comb_vis * u_vis_scale)), 0, 63);

    int plu_id = clamp(int(v_plu), 0, 14);
    int pal_row = clamp(u_cur_pal, 0, 4);
    uint shaded_idx = texelFetch(u_plu, ivec3(int(raw_idx), shade_row, plu_id), 0).r;
    vec3 rgb = texelFetch(u_pal, ivec2(int(shaded_idx), pal_row), 0).rgb;

    // Matches NBlood screen.cpp:198-203 (bloodglblend: 1/3 and 2/3)
    float alpha = (v_trans == 1u) ? (1.0 / 3.0) : ((v_trans == 2u) ? (2.0 / 3.0) : 1.0);
    frag_color = vec4(rgb, alpha);
}
```

#### Offscreen FBO & Free-Cam Controls

- Render 3D scene into a **`640×480` RGBA8 + DEPTH24_STENCIL8** offscreen framebuffer, then blit/present nearest-neighbor (`gl.NEAREST` or CSS `image-rendering: pixelated`). Offer a toggle for native viewport resolution.
- **Phase 1 Free-Cam**: Pointer Lock (`requestPointerLock`) + mouse-look (yaw/pitch clamped `±80°`), `WASD` horizontal move, `Space`/`Shift` (or `E`/`Q`) vertical move, `Ctrl` speed boost, `R` reset to E1M1 start.

### 3.4 `web/host.js` Modularization Plan

Existing `web/host.js` is `1,348` lines (predates the 1,000-line code cap). Split into ES modules (`<script type="module" src="./host.js">`):

| Module | Target LOC | Responsibility |
|---|---|---|
| `web/idb.js` | `~110` | `openAssetDB`, `idbPutFiles`, `idbGetAllFiles`, `idbClearFiles` |
| `web/wasm_client.js` | `~280` | WASM load/instantiate, `blood_alloc`/`free`, `withTempBytes`, `memory.grow`-safe views, typed `b2_*` wrappers |
| `web/gl_renderer.js` | `~560` | WebGL2 context, JS shelf-packer (`2048×2048×N` `R8UI`), JS-only `u_tile_meta` anim updates, `PLU`/`PAL`/`TRANS`, main + sky shaders, `640×480` FBO, stencil ROR + clip plane, 2D QAV pass |
| `web/audio.js` | `~220` | WebAudio `AudioContext`, unsigned 8-bit PCM → `AudioBuffer` cache, stereo/3D `PannerNode`, optional `blood02..09.ogg` music |
| `web/hud.js` | `~140` | Minimal HUD DOM/Canvas overlay (health, armor, ammo, keys, crosshair, FPS/pos debug) |
| `web/host.js` | `~420` | Mode switching (`Tiles` / `Map 2D` / `3D Free-Cam` / `Play`), drag-and-drop & IndexedDB orchestration, Pointer Lock + input, RAF loop |

Every `.js` file stays well under `600` lines.

---

## 4. Phase 2 — Typed-ID SoA World, Collision, Triggers, `QAV` Weapons (`pkg/sim`)

### 4.1 Generational Typed IDs & SoA `World` State (`caps: []`, zero `unsafe`)

```blood
@derive(Copy, Eq)
pub struct SectorId { pub raw: u16 }
@derive(Copy, Eq)
pub struct WallId { pub raw: u16 }
@derive(Copy, Eq)
pub struct XIdx { pub raw: u16 }
@derive(Copy, Eq)
pub struct SpriteId {
    pub index: u16,
    pub gen: u16,   // incremented on every slot reuse to prevent ABA bugs
}
```

- **Simulation cadence**: **`30 Hz` fixed logic step** (`kTicsPerFrame = 4` @ Blood's `120 Hz` clock, `dt = 1/30 s`). All coordinates in `pkg/sim` stay integer Build units (`x/y/z: i32`, angles `0..2047` as `i32`, `busy` `0..65536` as `u32`); `pkg/scene` converts to `f32` GL coords at emission time only.
- **`ActorStore` (SoA)**: `alive: Vec<bool>`, `gen: Vec<u16>`, `pos_x/y/z: Vec<i32>`, `vel_x/y/z: Vec<i32>`, `ang: Vec<i16>`, `sect: Vec<SectorId>`, `stat: Vec<u8>`, `kind: Vec<i16>`, `picnum: Vec<i16>`, `cstat: Vec<u16>`, `shade: Vec<i8>`, `pal: Vec<u8>`, `xrepeat/yrepeat: Vec<u8>`, `clipdist: Vec<u8>`, `hp: Vec<i32>`, `ai_state: Vec<AiState>`, `ai_timer: Vec<u16>`, `ai_target: Vec<SpriteId>`, `seq_id: Vec<i16>`, `seq_frame: Vec<u8>`, `seq_timer: Vec<u16>`, `xspr_idx: Vec<XIdx>`, `free_list: Vec<u16>`.
- Validation helper `ActorStore.is_live(id: SpriteId) -> bool`: checks `id.index < alive.len() && alive[idx] && gen[idx] == id.gen`. Initialize every newly allocated slot's `gen` to **`1u16`** (so slot `0` never receives `{ index: 0, gen: 0 }`, which is reserved as `SpriteId.NONE`). On despawn, set `alive[idx] = false`, increment `gen[idx]` with `@overflow(wrap)` (skipping `0`), and push `idx` onto `free_list`.

### 4.2 Two-Phase Simulation Tick

```text
tick(mut world, assets, input):
  // Phase 1: Pure read/kinematic step — appends WorldCmds, never mutates cross-entity links
  1. step_player(mut world, assets, input, mut cmds)
  2. step_sector_motions(mut world, mut cmds)
  3. step_events_due(mut world, mut cmds)
  4. step_weapons(mut world, assets, input, mut cmds)
  5. step_projectiles(mut world, mut cmds)
  6. step_ai(mut world, assets, mut cmds)
  7. step_pickups_and_proximity(mut world, mut cmds)

  // Phase 2: Deterministic FIFO application (cascade depth cap = 8)
  //   - Always check actors.is_live(target) before applying Damage/Pickup/Kill
  //   - Delayed events (delay_ticks > 0) go into EventQueue; only delay_ticks == 0
  //     chains execute inside the current tick's bounded cascade loop
  apply_commands(mut world, assets, cmds, mut dirty_sectors, mut audio_events)
  build_hud_snapshot(world, mut hud_out)
```

`enum WorldCmd`:
- `FireEvent { tx_id: u16, cmd: u8, causer: SpriteId, delay_ticks: u16 }`
- `SetSectorState { sec: SectorId, state: u8 }`
- `DamageActor { target: SpriteId, dmg: i32, dmg_type: u8, causer: SpriteId, impulse: (i32, i32, i32) }`
- `DamagePlayer { dmg: i32, dmg_type: u8, causer: SpriteId }`
- `PickupItem { sprite: SpriteId, kind: i16 }`
- `SpawnProjectile { kind: i16, pos: (i32, i32, i32), vel: (i32, i32, i32), sect: SectorId, owner: SpriteId }`
- `SpawnEffect { seq_id: i16, pos: (i32, i32, i32), sect: SectorId }`
- `PlaySfx { sfx_id: i32, chan_id: i32, pos: (i32, i32, i32), is_3d: bool, loop_flag: bool, vol: u8 }`
- `KillWallGib { wall: WallId }`
- `LevelExit { secret: bool }`
- `MarkSectorDirty { sec: SectorId }`

### 4.3 Build Collision & Blood Player Physics

Verified from NBlood `source/blood/src/player.cpp:129-145, 1984-1992`, `dude.cpp:1573-1600`, and `actor.cpp:4300-4310`:

| Constant | Verified NBlood Value | Meaning (`30 Hz` = `kTicsPerFrame=4` units!) |
|---|---|---|
| Player `clipdist` | `0x30` (`48`) | Radius `dw = clipdist << 2 = 192` Build XY units (`player.cpp:1984`) |
| Stand `eyeAboveZ` | `0x1600` (`5,632`) | Eye above feet (`352` XY units at `16:1`) |
| Crouch `eyeAboveZ` | `0x800` (`2,048`) | Crouched eye offset above feet |
| Swim `eyeAboveZ` | `0x1400` (`5,120`) | Swimming eye offset |
| Stand `normalJumpZ` | `-0xbaaaa` (`-764,586`) | **Already `30 Hz` velocity unit** (`pSprite->z += zvel >> 8`!) |
| Gravity | `z += 455; zvel += 58254` | **`actor.cpp:4308-4309`** (`30 Hz` per-tick downward accel when `bottom < floorZ`) |
| Crush damage | `500 << 4` (`8,000` raw HP) | **`player.cpp:1985-1992`** when `pushmove_old == -1` or invalid sector |
| Stand accel (`fwd`/`side`/`back`) | `0x4000` / `0x4000` / `0x4000` | Normal human posture defaults |

Core collision primitives in `pkg/sim/collision.blood`:
1. **`inside(geo, x, y, sect) -> bool`**: Build ray-casting parity test across all walls of `sect` (handles multi-loop holes naturally).
2. **`update_sector(geo, x, y, z, sect) -> SectorId`**: test current sector first, then 1-hop portal neighbors, then BFS fallback verifying `ceil_z(x,y) <= z <= floor_z(x,y)` (`gameutil.cpp:74-90`).
3. **`get_z_range(geo, x, y, z, sect, radius) -> (ceil_z, floor_z)`**: sample sector and overlapped neighbors using exact `heinum` slopes.
4. **`clip_move(geo, pos, delta, sect, radius, step_up_z, min_headroom_z) -> (new_pos, new_sect, hit_wall)`**: segment-vs-circle pushback with up to `3` slide iterations (`clipmoveboxtracenum = 3`, `actor.cpp:5001`), plus ROR vertical teleportation across `UpStack`/`LowStack` boundaries using exact snapped `offset_xyz`.
5. **Step-up / drop-off / headroom**: smooth step-up `<= 4096` Z units (`16 << 8`, tuned against E1M1 stairs during Wave 2c).

### 4.4 Triggers, `eventq`, Sector Motion & E1M1 Exit

Extend `pkg/formats/map.blood` decoders to match NBlood `db.cpp` bit-for-bit (and **NOT** the in-memory `db.h` struct padding where bit widths differ!):

- **`XSector`** (`db.cpp:1040-1085`): `busy_wave_a/b`, `busy_time_a/b`, `wait_time_a/b`, `rest_state`, `interruptable`, `re_trigger_a/b`, `decoupled`, `trigger_once`, `is_triggered`, `key`, `push`, `enter`, `exit`, `wall_push`, `locked`, `ceilpal`, `off_ceil_z`, `on_ceil_z`, `off_floor_z`, `on_floor_z`, **`marker0: u16`**, **`marker1: u16`** (`db.cpp:1069-1070`), `crush: bool`, `ceil_xpan_frac`/`ceil_ypan_frac`/`floor_xpan_frac`/`floor_ypan_frac`, `damage_type: u8` (`3` bits), `floorpal: u8` (`4` bits), `wind_vel: u16` (`10` bits on disk), `wind_ang: u16` (`11` bits), `bob_*`, `pan_*`, `shade_*`.
- **`XWall`**: `busy_time`, `wait_time`, `key`, `locked`, `trigger_push`, `trigger_vector`, `trigger_touch`, `trigger_once`, `is_triggered`, `pan_x_vel`/`pan_y_vel`, `xpan_frac`/`ypan_frac`.
- **`XSprite`** (`db.cpp:1220-1275`): `busy_time`, `wait_time`, `rest_state`, `drop_msg: u8`, `decoupled`, `trigger_once`, `is_triggered`, `key`, `wave`, `push`, `vector`, `impact`, `pickup`, `touch`, `sight`, `proximity`, `dude_lockout`, `data1..4`, `locked`, `medium`, `respawn`, `lock_msg: u8`, **`health: u16` (12 bits on disk per `db.cpp:1264` — NOT 20 bits!)**, `dude_deaf`, `dude_ambush`, `dude_guard`, `target`, `burn_time`, `height`, `state_timer`.

Wave curve function verified from NBlood `triggers.cpp:70-83` (`GetWaveValue`, `phase` in `0..65536`):
- `0` (**cosine S-curve**, `100/101` E1M1 `XSECTOR`s): `0x8000 - cos_q15(phase * 1024 >> 16)`.
- `1` (**linear**, `1/101` E1M1 `XSECTOR`): `phase`.
- `2` (slow-in): `0x10000 - cos_q14(phase * 512 >> 16)`.
- `3` (slow-out): `sin_q14(phase * 512 >> 16)`.

Priority sector types (exact 6 present in E1M1): `600` `kSectorZMotion` (`10`), `602` `kSectorZMotionSprite` (`2`), `614` `kSectorSlideMarked` (`9`), `616` `kSectorSlide` (`2`), `617` `kSectorRotate` (`3`), `604` `kSectorTeleport` (`1`).

**Level exit & player death**:
- Triggering **`kChannelLevelExitNormal = 4`** (`eventq.h:31`) emits `WorldCmd.LevelExit { secret: false }`, sets `HudSnapshot.msg_id = 3` (E1M1 complete), and allows `R`/Enter to reset E1M1 via `b2_sim_reset`.
- When player HP reaches `0`, switch to dead state (`msg_id = 4`), drop eye Z toward floor, and allow instant restart with `Space`/`Use`/`R`.
- When closing/moving doors overlap the player with `XSector.Crush` (or `pushmove` fails), apply crush damage (`500 << 4` per `player.cpp:1985`, clamped cleanly to `player.hp`).

### 4.5 `QAV` & `SEQ` Parsers (`pkg/formats`) + 2D Weapon Overlays

#### Verified `QAV` Binary Layout (`NBlood qav.h` + `BLOOD.RFF`)

- **Header (`36` bytes)**: `"QAV\x1a"`, `version: i16 (0x0200)`, `pad: [u8; 2]`, `n_frames: i32`, `ticks_per_frame: i32`, `duration: i32 (at10)`, `origin_x: i32`, `origin_y: i32`, `n_sprite: i32`, `pad3: [u8; 4]`.
- **Frames (`n_frames × 204` bytes)**: `callback_id: i32` (`4`) + `SOUNDINFO` (`8`: `sound: i32, priority: u8, snd_flags: u8, snd_range: u8, reserved: u8`) + `TILE_FRAME[8]` (`8 × 24 = 192`).
- **`TILE_FRAME` (`24` bytes)**: `picnum: i32, x: i32, y: i32, z: i32 (Q16 scale), stat: i32, shade: i8, palnum: u8, angle: u16`.
- Verified exact on `BLOOD.RFF`: `FORKUP` = `1056 = 36 + 5×204`, `FORKIDLE` = `240 = 36 + 1×204`, `PFORK` = `2076 = 36 + 10×204`.

#### `QAV` Draw Rules (`qav.cpp:44-76`, `weapon.cpp:277`)

- Skip any `TILE_FRAME` with `picnum <= 0`.
- Apply `WeaponDraw` virtual screen origin `(160, 200)` (plus weapon sway/bob offsets from `POSTURE`).
- Handle orientation/flip flags:
  - `if (stat & 0x100) != 0`: `angle = (angle + 1024) & 2047; stat &= !0x100; stat ^= 0x4;` (X-flip + 180° rotation).
  - `kQavOrientationLeft (16384)`: left-aligned screen reference (`stat |= 256`).
  - `kQavOrientationQ16 (32768)`: `origin_x`/`origin_y` are already Q16 fixed-point (otherwise shift left `16`).
- Clamp `shade + tile.shade` to `[-128, 127]`. Draw up to `8` `QavQuad`s in WebGL2 with `DEPTH_TEST` disabled, sharing `u_atlas`, `u_tile_meta`, `u_plu`, and `u_pal`.
- **Virtual `320×200 → 640×480` FBO mapping**: `sx = 640.0 / 320.0 = 2.0`, `sy = 480.0 / 200.0 = 2.4`. Convert each quad's center `(cx, cy)` and tile size `(tile_w * z_q16, tile_h * z_q16)` (pivot at tile center, shifted by `picanm.x_ofs/y_ofs`!) into FBO pixels `(px = cx * sx, py = cy * sy)` and NDC `x = (px / 320.0) - 1.0`, `y = 1.0 - (py / 240.0)`.

#### Verified `SEQ` Binary Layout (`NBlood seq.h` + `BLOOD.RFF`)

- **Header (`16` bytes)**: `"SEQ\x1a"`, `version: i16 (0x0300)`, `n_frames: i16`, `ticks_per_frame: i16`, `sound_id: i16`, `flags: i32`.
- **Frames (`n_frames × 8` bytes, 64-bit LSB-first bitfield)**: `tile(12), transparent(1), transparent2(1), blockable(1), hittable(1), xrepeat(8), yrepeat(8), shade(i8:8), pal(5), trigger(1), smoke(1), autoaim(1), pushable(1), play_sound(1), invisible(1), xflip(1), yflip(1), tile2(4), reserved(7)`. `full_tile = tile | (tile2 << 12)`. Allow trailing bytes beyond `16 + n_frames * 8` (e.g., `SKULL.SEQ` has `8` extra bytes = `88` total).

#### Phase 2 Weapons & Hitscan/Projectile Raycasting

1. **Pitchfork** (`FORKUP` `0`, `FORKIDLE` `1`, `PFORK` `2`, `FORKDOWN` `3`) — melee raycast (`kVectorTine`).
2. **Flare Gun** (`FLARUP` `41`, `FLARIDLE` `42`, `FLARFIR2` `43`, `FLARDOWN` `44`) — projectile (`kMissileFlareRegular = 301`).
3. **Sawed-Off Shotgun** (`SHOTUP` `50`, `SHOTI1`–`3` `51..53`, `SHOTF1`–`3` `54..56`, `SHOTL1` `57`, `SHOTDOWN` `58`) — multi-pellet hitscan (`kVectorShell`).

`raycast_world`: 2D portal-walking DDA checking `next_sector < 0`, `CSTAT_WALL_BLOCK_HITSCAN`, slope upper/lower hits, `kWallGib (511)`, and cylinder-vs-ray tests against `kStatDude (6)` / `kStatThing (4)`.

---

## 5. Phase 3 — Playable E1M1: Enemies, WebAudio SFX, HUD

### 5.1 Data-Driven Enum FSMs (Actual E1M1 Cast)

```blood
@derive(Copy, Eq)
pub enum AiState {
    Idle,
    Buried,      // kDudeZombieAxeBuried rising ambush
    Search,
    Chase,
    Attack,
    Recoil,
    Dying,
    Dead,
}
```

Include both `kStatDude (6)` and `kStatInactive (7)` (ambush dudes / `dudeAmbush` flag) when initializing actors; respect `dudeDeaf` (sight-only aggro) and `dudeGuard` (stationary until attacked).

| `type` | NBlood Name | Count in E1M1 | Behavior Summary |
|---:|---|---:|---|
| `202` | `kDudeCultistShotgun` | **`12`** | Sight/hearing aggro → Chase/strafe → Telegraph → Hitscan shotgun → Recoil/Death/Gib |
| `203` | `kDudeZombieAxeNormal` | **`7`** | Slow shamble Chase → Melee axe hack → Recoil/Death/Gib |
| `205` | `kDudeZombieAxeBuried` | **`9`** | Starts `Buried` → Emerges on proximity/sight → transitions to `kDudeZombieAxeNormal` |
| `219` | `kDudeBat` | **`1`** | Flying chase at player eye Z → quick melee bite |
| `220` | `kDudeRat` | **`17`** | Floor-hugging fast scurry/bite |

*(Zero `201` Tommy Cultists exist in E1M1.)*

Interactables: Weapons (`41`, `42`, `43`, `46`), Ammo (`60`, `62`–`65`, `68`, `70`, `72`, `76`, `79`), Keys (`100` Skull, `103` Dagger), Health (`107`, `109`, `110`), Armor (`141`, `142`, `144`), Powerups (`117`, `121`, `125`), Props/Traps (`30` Torch, `400` TNT Barrel, `408` WallCrack, `416` GibObj, `417` ExplodeObj, `459` Exploder, `511` `kWallGib`).

### 5.2 `SOUNDS.RFF` Parser & WebAudio Playback

Verified from NBlood `source/blood/src/sound.h`, `sound.cpp:54-76`, and retail `SOUNDS.RFF`:

- **`SFX` struct** (`21..30` bytes in RFF, read up to `min(len, 29)` with zero-fill if short):
  - `rel_vol: i32` (`0..255`), `pitch: i32` (`Q16`, `0x10000 = 1.0`), `pitch_range: i32`, `format: i32`, `loop_start: i32` (`-1` = one-shot), `raw_name: [u8; 9]`.
  - **`raw_name` termination rule**: cap lookup at **`min(first_nul, 8)` bytes** (NBlood RFF directory names are max 8 ASCII chars; some SFX lumps omit the trailing NUL or contain pad bytes after byte 8).
  - `snd_get_rate(format)`: `0..4 → 11025 Hz`, `5..8 → 22050 Hz`, `9..12 → 44100 Hz`, else `11025 Hz`.
- **`RAW` lump**: **unsigned 8-bit mono PCM** centered at `128` (`sample_f32 = (u8 - 128) / 128.0`).
- **WebAudio (`web/audio.js`)**: lazy `AudioContext.resume()` on user gesture; on-demand `AudioBuffer` cache keyed by `sfx_id`; track active looping/channel voices by `AudioEvent.chan_id` (stop/replace when `stop_existing` bit set); `PannerNode` for `is_3d` synced with listener pose each frame; optional `blood02.ogg`–`blood09.ogg` music via `HTMLAudioElement`.

### 5.3 Minimal HUD (`web/hud.js`)

Health (`0..200`), Armor (`basic`/`body`/`fire`/`spirit`), Active Weapon Ammo + Reserve, Keys bitmask (bits `0..6`), Crosshair, brief Message line (`locked` / `pickup` / `E1M1 complete` / `dead — press R`), optional FPS/Sector debug toggle.

---

## 6. WASM ABI & `@repr(C)` Plane Contracts

### 6.1 Exported `b2_*` Functions (`pkg/wasm`)

All Phase 0 exports remain intact (`b2_open`, `b2_close`, `b2_load_rff`, `b2_load_art`, `b2_load_map`, `b2_tile_count`, `b2_tile_dims`, `b2_map_stats`, `b2_render_tile`, `b2_render_map2d`).

New Phase 1–3 exports (caller allocates all output buffers via `blood_alloc(bytes, 16)`):

| Export | Signature | Contract & Return Value |
|---|---|---|
| `b2_load_sounds_rff` | `(h: u64, data: [u8]) -> i32` | Parse `SOUNDS.RFF`; returns lump count `>= 0` or `B2_ERR_*` |
| `b2_pal_rgba_bytes` | `(h: u64, mut out: [u8]) -> i32` | Writes `256 × 5 × 4 = 5,120` bytes (`PAL[0..4]` RGBA8); returns `5120` or `B2_ERR_BUFFER_TOO_SMALL` |
| `b2_plu_bytes` | `(h: u64, mut out: [u8]) -> i32` | Writes `256 × 64 × 15 = 245,760` bytes (`PLU[0..14]` R8UI); returns `245760` or `B2_ERR_BUFFER_TOO_SMALL` |
| `b2_trans_bytes` | `(h: u64, mut out: [u8]) -> i32` | Writes `65,536` bytes (`TRANS.TLU` R8UI); returns `65536` or `B2_ERR_BUFFER_TOO_SMALL` |
| `b2_tile_info` | `(h: u64, idx: u32, mut out: [i32]) -> i32` | Writes `8 × i32`: `[w, h, x_ofs, y_ofs, num_frames, anim_type, anim_speed, extra]`; returns `8`, `B2_ERR_BUFFER_TOO_SMALL (-8)` if `out.len() < 8`, or zeroes `[0..8]` and returns `8` if `idx >= tile_count` |
| `b2_tile_pixels_rowmajor` | `(h: u64, idx: u32, mut out: [u8]) -> i32` | Transposes column-major ART tile to row-major; returns byte count `w * h` |
| `b2_sky_info` | `(h: u64, mut out: [i32]) -> i32` | Writes `[parallax_type, sky_log_num_tiles, horiz_frac (65536), base_sky_tile, sky_offsets[0..count-1]]` (`count = 1 << sky_log_num_tiles`, max `16` offsets → max `20` `i32`s); returns `B2_ERR_OVERFLOW (-10)` if `sky_log_num_tiles > 4`, `B2_ERR_BUFFER_TOO_SMALL (-8)` if `out.len() < 4 + count`, else `4 + count` |
| `b2_scene_build` | `(h: u64) -> i32` | Builds full mesh + per-stack `DrawRange`s + ROR link/cap tables directly from `TileSet` + `BloodMap` (no atlas-meta upload needed) |
| `b2_scene_stats` | `(h: u64, mut out: [i32]) -> i32` | Writes `[opaque_verts, trans_verts, ror_cap_verts, sky_verts, ror_link_count, stack_count, draw_range_count]`; returns `7` |
| `b2_scene_draw_ranges` | `(h: u64, mut out: [u8]) -> i32` | Copies `DrawRange` records (`16` B each: `stack_id, pass, start_vert, count_vert`) for stack-isolated opaque/trans/sky draws; returns count copied or `B2_ERR_BUFFER_TOO_SMALL` |
| `b2_camera_stack` | `(h: u64, sect_id: i32) -> i32` | Returns `stack_id` containing `sect_id`, or `-1` if invalid |
| `b2_scene_copy_verts` | `(h: u64, pass: u32, start: u32, mut out: [u8]) -> i32` | Copies `SceneVertex` bytes (`36` B each) for pass (`0=opaque`, `1=trans`, `2=ror_cap`, `3=sky`); returns vertex count copied |
| `b2_scene_dirty_ranges` | `(h: u64, mut out: [i32]) -> i32` | Writes `(pass, start_vert, count_vert)` triples and **clears** dirty queue on read. If overflow (`> cap` triples), returns **`B2_ERR_OVERFLOW` (`-10`)** and JS falls back to full VBO re-upload. Else returns triple count `>= 0` |
| `b2_ror_links` | `(h: u64, mut out: [u8]) -> i32` | Copies `RorLinkRecord` structs (`40` B each, **GL units** `up - low`, plus cap vertex range & direction); returns link count or `B2_ERR_BUFFER_TOO_SMALL (-8)` if `out.len() < link_count * 40` |
| `b2_scene_build_sprites` | `(h: u64, cam_x: f32, cam_y: f32, cam_z: f32, cam_yaw: f32, stack_id: i32, mut counts_out: [u32], mut out: [u8]) -> i32` | Emits opaque then sorted translucent `SpriteQuad` vertices (`36` B each) strictly for `stack_id` (`-1` = all). Writes `[opaque_verts, trans_verts]` into `counts_out` (`len >= 2`). Returns total vertex count written (`>= 0`) or `B2_ERR_BUFFER_TOO_SMALL` |
| `b2_sim_reset` | `(h: u64) -> i32` | Resets `World` to map start state; clears pending audio & dirty lists |
| `b2_sim_tick` | `(h: u64, input_bits: u32, move_fwd: i32, move_side: i32, yaw_delta: i32, pitch_delta: i32, mut hud_out: [u8]) -> i32` | Runs one `30 Hz` tick. `input_bits`: `bit0=fire`, `bit1=alt_fire`, `bit2=use`, `bit3=jump`, `bit4=crouch`, `bit5=run`, `bit6=prev_wpn`, `bit7=next_wpn`, `bits8..11=weapon_slot(1..3)`. `move_fwd`/`move_side`: `-127..127`. `yaw_delta`/`pitch_delta`: Build angle units (`2048 = 360°`). Requires `hud_out.len() >= 64` (else `B2_ERR_BUFFER_TOO_SMALL`). Returns pending `AudioEvent` count `>= 0` |
| `b2_sim_pop_audio` | `(h: u64, mut out: [u8]) -> i32` | Drains `AudioEvent` structs (`28` B each) up to buffer capacity; returns event count drained |
| `b2_sfx_pcm_len` | `(h: u64, sfx_id: i32) -> i32` | Returns exact byte length of the `RAW` PCM lump referenced by `sfx_id`, or negative `B2_ERR_NOT_FOUND` |
| `b2_sfx_pcm` | `(h: u64, sfx_id: i32, mut out_meta: [i32], mut out_pcm: [u8]) -> i32` | Writes `[sample_rate, rel_vol, pitch_q16, loop_start]` (`4 × i32`) + raw unsigned 8-bit PCM; returns `B2_ERR_BUFFER_TOO_SMALL (-8)` if `out_meta.len() < 4` or `out_pcm.len() < pcm_len`, else PCM bytes copied |
| `b2_qav_quads` | `(h: u64, mut out: [u8]) -> i32` | Writes up to `8` `QavQuad` structs (`32` B each) for active weapon overlay; returns quad count `0..8` |

### 6.2 Exact `@repr(C)` Plane Layouts

All structs use `@repr(C) @derive(abi.C, Copy)` (little-endian, explicit padding, verified against `blood guide ffi`).

#### `SceneVertex` — **36 bytes** (align 4)
```text
offset  size  type     field
0       12    f32[3]   pos      // (gl_x, gl_y, gl_z)
12      8     f32[2]   uv       // tile-multiple UVs (fract in shader)
20      4     u32      tile_id  // ART picnum — gl.vertexAttribIPointer(2, ...)
24      4     u32      flags    // bits 0..3: plu_id, 4..5: trans_mode — gl.vertexAttribIPointer(3, ...)
28      4     f32      shade    // base shade (-128..127)
32      4     f32      vis      // sector visibility (0..255)
TOTAL:  36 bytes
```

#### `DrawRange` — **16 bytes** (align 4)
```text
offset  size  type     field
0       4     u32      stack_id
4       4     u32      pass        // 0=opaque, 1=trans, 2=ror_cap, 3=sky
8       4     u32      start_vert
12      4     u32      count_vert
TOTAL:  16 bytes
```

#### `RorLinkRecord` — **40 bytes** (align 4, 2 directional records per pair, GL units `up - low`)
```text
offset  size  type     field
0       12    f32[3]   offset_gl   // (up - low) in GL units
12      4     u32      link_id     // unique 1..255 per directional record (0 reserved for cleared stencil)
16      4     u32      src_stack   // stack owning this cap quad
20      4     u32      dst_stack   // linked target stack
24      4     u32      direction   // 0=Up->Low (shift cam -offset_gl), 1=Low->Up (+offset_gl)
28      4     u32      cap_start   // start_vert inside pass 2 (ror_cap)
32      4     u32      cap_count   // vertex count of cap aperture
36      4     f32      clip_y      // world GL Y of target cap plane for u_clip_plane
TOTAL:  40 bytes
```

*(Note: `u_tile_meta` is **JS-only** — a `Uint16Array(1024 * 5 * 4)` = `40,960` bytes packing `[x_px, y_px, w_px | (layer << 12), h_px]` per tile ID, uploaded as `RGBA16UI` without crossing the WASM ABI.)*

#### `SpriteQuad` — **6 × `SceneVertex` = 216 bytes** (two triangles, reuses main VAO layout!)

#### `QavQuad` — **32 bytes** (align 4)
```text
offset  size  type     field
0       4     i32      tile_id
4       8     f32[2]   center_xy   // virtual 320x200 screen coords (WeaponDraw origin 160, 200)
12      8     f32[2]   scale_xy    // Q16 z scale converted to float
20      4     f32      angle_rad
24      1     i8       shade
25      1     u8       pal_id      // PLU index
26      2     u16      stat_flags  // bit0=xflip, bit1=yflip, bit2=trans33, bit3=trans67, bit4=origin_left
28      4     u32      _pad
TOTAL:  32 bytes
```

#### `AudioEvent` — **28 bytes** (align 4)
```text
offset  size  type     field
0       4     i32      sfx_id
4       4     i32      chan_id     // emitter/channel ID (-1 = one-shot unkeyed)
8       12    f32[3]   pos         // GL world coordinates (for 3D PannerNode)
20      1     u8       flags       // bit0: is_3d, bit1: loop, bit2: stop_existing
21      1     u8       vol         // 0..255
22      2     u16      _pad
24      4     i32      pitch_q16   // 0 = use SFX default
TOTAL:  28 bytes
```

#### `HudSnapshot` — **64 bytes** (align 4)
```text
offset  size  type     field
0       4     i32      health
4       4     i32      armor_basic
8       4     i32      armor_body
12      4     i32      armor_fire
16      4     i32      armor_spirit
20      4     i32      weapon_id
24      4     i32      ammo_cur
28      4     i32      ammo_reserve
32      4     u32      keys_mask   // bit 0=Skull(100), 1=Eye(101), 2=Fire(102), 3=Dagger(103), 4=Spider(104), 5=Moon(105), 6=Key7(106); map 1-indexed XSector.Key/XSprite.key via (1u << (k - 1))
36      4     u32      cur_sector
40      4     u32      msg_id      // 0=none, 1=locked, 2=pickup, 3=level_exit, 4=dead
44      12    f32[3]   eye_pos     // GL eye position (camera + WebAudio listener)
56      4     f32      yaw_rad
60      4     f32      pitch_rad
TOTAL:  64 bytes
```

### 6.3 Linear Memory, `memory.grow` & `std.hot` Safety Rules

- **Never cache `Uint8Array` / `Float32Array` / `Int32Array` views across any WASM call that may allocate.** Construct typed-array views immediately before reading/writing after `b2_*` returns.
- **`std.hot.try_box_lease` / `box_restore` safety**: inside any lease scope, **no `?`, no early `return`, no reachable traps/panics**. Compute `rc: i32` unconditionally, call `std.hot.box_restore<Session>(move lease, move session)`, then return `rc`.

### 6.4 Budget Targets

| Metric | Target |
|---|---|
| `web/blood2.wasm` gzipped | **`< 150 KB`** (Phase 1), **`< 250 KB`** (Phase 3) |
| Atlas GPU RAM (full Blood 1.21) | **`28.0 MiB`** (`2048×2048×7` `R8UI`) + `~0.35 MiB` (`u_tile_meta`/`PLU`/`PAL`/`TRANS`) |
| **Peak sequential loading RAM** | **`~80 MiB`** (`~25 MiB` WASM `TileSet.pixels` + `~25 MiB` temp/RFF buffers + `28 MiB` JS staging atlas; free JS staging pages immediately after `texSubImage3D`) |
| Frame time (`640×480` FBO, desktop GPU) | **`< 4 ms`** total (JS + WASM + WebGL2) |
| Dirty-sector rebuild (1 moving door) | **`< 0.2 ms`** |
| `E1M1` static opaque + trans vertices | **`~15k–25k` vertices** (`~0.55–0.90 MiB` VBO at 36 B/vert) |

---

## 7. Worktree Wave Plan & Verification Gates

Run `mise run ci` sequentially (single-writer lock on `.blood/` — see §8). Parallel worktrees own **strictly non-overlapping files**; waves sharing a file (`web/host.js`, `pkg/wasm/exports.blood`) run **strictly sequentially**.

| Wave | Execution | Branch / Worktree | File Ownership | Deliverable & Gate |
|---|---|---|---|---|
| **Wave 1a** | Parallel with 1b, 1c | `feat/formats-pal-plu` | `pkg/formats/{pal,plu,tlu,art}.blood` + `*_tests.blood` | `PAL[5]`, `PLU[15]`, `TRANS.TLU`, `picanm` decoding verified on real `BLOOD.RFF` & `TILES000.ART`. Gate: `blood test pkg/formats`. |
| **Wave 1b** | Parallel with 1a, 1c | `feat/scene-core` | `pkg/scene/package.blood`, `pkg/scene/*` | Slope math, hole-bridging triangulation (all `13` E1M1 hole sectors + inward normals!), wall/floor/ceil UVs (incl. `xpanning`, `xflip`, `BOTTOM_SWAP`, `MASKED`/`1WAY`, sloped align), sky pass geom, sprites (using existing `TileSet.tile_picanm(idx)` decoded locally so zero merge dep on 1a!), ROR stack BFS & snapped offsets. (`workspace.blood` already globs `pkg/*`.) Gate: `blood test pkg/scene` + zero `unsafe` + `caps: []`. |
| **Wave 1c** | Parallel with 1a, 1b **(before 1d!)** | `feat/web-split` | `web/{idb,wasm_client,host,index.html}` | Modularize `web/host.js` (`1,348` → `< 600` LOC/file). Keep Phase 0 Tile + Map2D modes working identically. Gate: Node E2E + browser smoke test. |
| **Wave 1d** | **After 1a + 1b + 1c** | `feat/phase1-webgl` | `pkg/wasm/{package,exports}.blood`, `web/{wasm_client,gl_renderer,host}.js`, `web/e2e_wasm_test.mjs` | Wire `b2_sky_info`, `b2_scene_*`, `b2_camera_stack`, `b2_ror_links`, WebGL2 `R8UI` atlas + JS-only `u_tile_meta` anim LUT + `PLU`/`PAL` + `vertexAttribIPointer` + `640×480` FBO + sky pass + stencil ROR + `u_clip_plane` + Pointer Lock free-cam. Gate: `mise run ci` + visual E1M1 check. |
| **Wave 2a** | **Before 2b** | `feat/formats-qav-seq` | `pkg/formats/{qav,seq,map}.blood` + `*_tests.blood` | `QAV`/`SEQ` parsers (tested on `FORKUP`, `FLARFIR2`, `SHOTF1`, `SKULL`), full `XSector`/`XWall`/`XSprite` bitfields (incl. `marker0`/`marker1`, 12-bit `health`), `validate_map_crc32`. Gate: `blood test pkg/formats`. |
| **Wave 2b** | After 2a | `feat/sim-core` | `pkg/sim/package.blood`, `pkg/sim/{world,collision,triggers,weapons}.blood` + `*_tests.blood` | Generational `SpriteId` SoA `World`, two-phase `WorldCmd`, Build collision (slopes, ROR traversal, `30 Hz` gravity/jump/crush), `eventq` + `busy` curves for E1M1's 6 sector types + `kChannelLevelExitNormal`, QAV weapon state & raycast. (`workspace.blood` already globs `pkg/*`.) Gate: `blood test pkg/sim`. |
| **Wave 2c** | After 2b | `feat/phase2-wire` | `pkg/wasm/{package,exports}.blood`, `web/{gl_renderer,wasm_client,host}.js`, `web/e2e_wasm_test.mjs` | Wire `b2_sim_*` + `b2_qav_quads` + incremental `bufferSubData`. Gate: `mise run ci` + walk E1M1, open doors, shoot Pitchfork/Flare/Shotgun. |
| **Wave 3a** | Parallel with 3b | `feat/formats-sounds` | `pkg/formats/sound.blood` + `*_tests.blood` | `SOUNDS.RFF` `SFX` (8-byte/NUL `raw_name` cap) + `RAW` PCM + `snd_get_rate`. Gate: `blood test pkg/formats`. |
| **Wave 3b** | After 2b | `feat/sim-ai` | `pkg/sim/{ai,items}.blood` + `*_tests.blood` | Enum FSMs for E1M1's cast (`202`, `203`, `205`, `219`, `220`, incl. `kStatInactive`/`dudeAmbush`), pickups/keys/barrels/gibs, `AudioEvent` (`chan_id`) & `HudSnapshot` (`keys_mask` 0..6) emission. Gate: `blood test pkg/sim`. |
| **Wave 3c** | After 3a + 3b | `feat/phase3-play` | `pkg/wasm/exports.blood`, `web/{wasm_client,audio,hud,host,index.html}`, `web/e2e_wasm_test.mjs` | WebAudio 3D SFX + optional `.ogg` music + minimal HUD + full E1M1 playthrough. Gate: `mise run ci` + playable browser check. |

---

## 8. Risks, Known Quirks & Explicit Deferrals

### Key Technical Risks & Mitigations

1. **E1M1 ROR (`kMarkerUpStack`/`kMarkerLowStack`)**: E1M1 has 2 real stacked-sector pairs with **non-zero XY offsets** (snapped Z deltas verified from `warp.cpp:117-137`: `data1=0` sec `90 ↔ 65`, `(+512, +512, -4096)`; `data1=10` sec `28 ↔ 30`, `(+5888, -3072, +32768)`). *Mitigation*: Stack-isolated draw ranges + stencil-masked offset pass (max depth `1`, far-plane depth clear inside stencil mask) + `clip_move` vertical teleportation tested on both pairs.
2. **`TRANS.TLU` vs WebGL2 Alpha Blending**: E1M1 has `16` translucent walls and `45` translucent sprites. Using NBlood's own OpenGL approximation (`bloodglblend`: `1/3` and `2/3` `SRC_ALPHA, ONE_MINUS_SRC_ALPHA`) is fast and matches Polymost. *Upgrade path*: render opaque pass to an `R8UI` index buffer, copy to a texture, sample `TRANS.TLU[src_idx, dst_idx]` in the translucent pass, and resolve `PAL` in a final fullscreen pass.
3. **13 Multi-Loop Sectors & Degenerate Walls**: E1M1 sectors like sec `122` (`49` walls, `4` loops) can contain collinear edges or nested holes. *Mitigation*: Unit-test `pkg/scene` triangulation against all `155` real E1M1 sectors (asserting finite coords, area matching shoelace area within `1%`, inward normals, and zero panics).
4. **Known `blood 0.0.19` Compiler Bugs (`docs/blood-bugs.md`)**:
   - **BUG-001** (`service_wiring` hint): in filesystem tests, write `provide { std.sys.SystemFs } { ... }` (layer name, not `std.sys.Fs`).
   - **BUG-002** (shift type adoption): `lhs << rhs` adopts RHS type — always cast shift count to match LHS (e.g., `1u8 << idx.to_u8()`, `x >> 4u32`), or use `@overflow(wrap)` mask arithmetic for sign extension.
   - **BUG-003** (`mut` slice range indexing): `v.view_of_mut()[a..b]` fails — always use `v.slice_mut(a, b)`.
5. **Single-Writer `.blood/` Lock**: Concurrent `blood` CLI commands in the same worktree contend on `.blood/`. Always run sequentially (`mise run ci`).
6. **`AGENTS.md` Line-Cap Scope**: The 1,000-line file cap applies to **code/source files only** (excluding `*.md` documentation).

### Explicit Deferrals (Post-Phase 3)

- Voxels (`VOXEL.DAT` / `KVX` lumps — 64 lumps in `BLOOD.RFF`)
- Smacker cutscenes (`LOGO.SMK`, `GTI.SMK`, `CRYPTIC.SMK`)
- Multiplayer / Bloodbath / netcode
- Savegames & demo playback (`BLOOD000.DEM`–`003.DEM`)
- *Cryptic Passage* (`CP*.MAP`, `CPART*.AR_`) and `NoOne` modern extensions
- Remaining weapons beyond Pitchfork/Flare/Shotgun (Tommygun, Napalm, TNT, Spray Can, Tesla, Life Leech, Voodoo Doll)
- Full Blood 1.21 Episodes 1–4 beyond `E1M1` (architecture supports all 55 maps in `BLOOD.RFF` once remaining enemy/sector types are added to the data tables)
