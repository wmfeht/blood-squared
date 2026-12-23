# Implementation Plan: `blood-squared` (Phases 1–3)

*Playable Blood 1.21 (`E1M1`: Cradle to Grave) in [`anomalyco/blood`](https://github.com/anomalyco/blood) (`blood 0.0.19`) + `wasm32-unknown-unknown` + Indexed-Palette WebGL2.*

---

## 1. Executive Summary

Phase 0 (the spike) is complete on `main` (`dfbe903`): `pkg/formats` parses `BLOOD.RFF`, `BLOOD.PAL`, `TILES*.ART`, and encrypted `BLM\x1a` `.MAP` files with zero `unsafe`; `pkg/render2d` renders tiles and 2D E1M1 vectors; `pkg/wasm` exports the `b2_*` freestanding ABI; and `web/` runs a Canvas2D tile/map viewer backed by IndexedDB.

Rather than porting NBlood's classic software rasterizer (`engine.cpp` + `a-c.cpp`), **Phases 1–3 use a modern split architecture**:

- **Indexed-Palette WebGL2 Renderer** (`web/gl_renderer.js`): uploads raw 8-bit tile pixels, `PLU[15]` shade tables, `PAL[5]` RGB tables, and `TRANS.TLU` directly to integer/RGBA textures; executes classic Blood distance shading and palette lookup in GLSL into a crisp `640×480` offscreen FBO (nearest-neighbor upscaled; optional native-resolution toggle).
- **Pure-Blood Scene Builder** (`pkg/scene`, `caps: []`, zero `unsafe`): converts Build sectors/walls/sprites into indexed triangle meshes (with multi-loop hole bridging, `heinum` slopes, exact Build UVs, sky dome/cylinder, and dirty-sector incremental rebuilds) emitted into flat `@repr(C)` buffers.
- **Typed-ID SoA Simulation** (`pkg/sim`, `caps: []`, zero `unsafe`): owns all mutable gameplay state (`World`) separate from immutable `Assets`, temporary `RenderScratch`, and `Camera`. Uses typed `@derive(Copy, Eq)` integer IDs instead of aliasing pointers.
- **Two-Phase `WorldCmd` Queue**: `simulate` reads/updates kinematics and emits `Vec<WorldCmd>` without mutating unrelated actors/sectors mid-iteration; `apply_commands` executes them deterministically with a cascade depth cap for `txID`/`rxID` chains, emitting `AudioEvent` and `HudSnapshot`.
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

Read-only inspection of local retail Blood v1.21 (`assets/`, gitignored) produced the exact ground-truth numbers driving every design decision below:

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
| Sector flags | Ceil: `parallax=30`, `swapxy=4`, `smoosh=0`, `align=19`. Floor: `parallax=0`, `swapxy=15`, `smoosh=0`, `align=34` | Must handle parallax sky, `swapxy`, and `align_to_first_wall` |
| Wall flags | `masked=34`, `1way=4`, `trans=8`, `transrev=8`, `bswap=18`, `alignbot=351`, `xflip=26`, `yflip=0` | Non-zero pals: `6` (`26`), `8` (`8`), `4` (`3`), `5` (`1`) |
| Sprites | `face=364`, `wall=148`, `floor=47`, `trans=29`, `transrev=16`, `ycenter=559` (all!) | Non-zero pals: `5` (`22`), `9` (`7`), `8` (`5`), `14` (`4`), `11` (`1`), `13` (`1`) |
| ROR stack markers | **`2` linked pairs** (`kMarkerUpStack=11` / `kMarkerLowStack=12`), **with non-zero XY offsets!** | Pair `data1=0`: sec `90` ↔ sec `65`; Pair `data1=10`: sec `28` ↔ sec `30` (see §3.2 & §8) |
| Distinct static tiles | `203` (`min=0`, `max=3997`) | Plus dynamic tiles from `QAV`/`SEQ`/gib/effect spawns |
| Sector `lotag`/types | `600` (`kSectorZMotion`: `10`), `614` (`kSectorSlideMarked`: `9`), `617` (`kSectorRotate`: `3`), `602` (`kSectorZMotionSprite`: `2`), `616` (`kSectorSlide`: `2`), `604` (`kSectorTeleport`: `1`) | Phase 2 prioritizes these exact 6 sector types |
| `XSECTOR` commands | `0` (`kCmdOff`: `79`), `1` (`kCmdOn`: `8`), `64` (`kCmdNumberic+0`: `8`), `5` (`kCmdLink`: `4`), `3` (`kCmdToggle`: `1`), `65` (`kCmdNumberic+1`: `1`) | `busyWave (A,B)`: `(0,0)` cosine S-curve (`100`), `(1,1)` linear (`1`) |
| Wall `lotag`/types | `511` (`kWallGib`: `6`) | Breakable/gib walls |
| Enemies (`statnum=6`) | **`202` `kDudeCultistShotgun` (`12`)**, **`203` `kDudeZombieAxeNormal` (`7`)**, **`205` `kDudeZombieAxeBuried` (`9`)**, **`219` `kDudeBat` (`1`)**, **`220` `kDudeRat` (`17`)** | Note: **zero `201` (`kDudeCultistTommy`)** in E1M1! Ground AI FSMs in actual E1M1 cast |
| Weapons/ammo/keys/items | Weapons: `41` Sawed-off (`2`), `42` Tommygun (`2`), `43` Flare (`2`), `46` Napalm (`2`). Ammo: `60` Spray (`6`), `62` TNT (`8`), `63` TNT Box (`4`), `64` Prox (`2`), `65` Remote (`4`), `68` Shells (`5`), `70` Voodoo (`1`), `72` Drum (`5`), `76` Flares (`7`), `79` Gas (`4`). Key: `100` Skull (`1`). Health/Armor: `103`/`107`–`110`/`117`/`121`/`125`/`141`–`146`. Switches: `20` (`14`), `21` (`12`), `22` (`9`). | Plus props/traps/ambient: `30` Torch (`5`), `400` TNT Barrel (`2`), `408` WallCrack (`4`), `412` Tree (`3`), `416` GibObj (`129`), `417` ExplodeObj (`30`), `459` Exploder (`15`), `701`–`702` Drip (`5`), `708`–`711` Sound (`58`). |

*(Note: `103` is `kItemKeyDagger` — E1M1 actually has both `100` Skull Key and `103` Dagger Key!)*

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
  ├── gl_renderer.js   WebGL2 R8UI atlas, PLU/PAL/TLU, shaders, 640x480 FBO, ROR stencil
  ├── audio.js         WebAudio SFX decoder/mixer + optional blood02..09.ogg music
  ├── hud.js           Minimal Canvas/DOM HUD overlay + QAV weapon pass coordination
  └── host.js          App state, input (Pointer Lock/WASD/mouse), UI, RAF loop
```

### Invariants

1. **`caps: []` and zero `unsafe`** in `pkg/formats`, `pkg/render2d`, `pkg/scene`, and `pkg/sim`. Native unit/integration tests run via `blood test` without a browser.
2. **No mutable globals or aliasing pointers.** `Session` (inside `pkg/wasm`) owns four distinct structs:
   - `assets: Assets` (immutable after load: `Rff`, `SoundsRff`, `PaletteSet`, `PluSet`, `TransTable`, `TileSet`, `TileAtlasMeta`, `QavSet`, `SeqSet`, `BloodMap` baseline).
   - `world: World` (mutable simulation state: `MapGeo`, `ActorStore`, `PlayerState`, `EventQueue`, `SectorMotion`, `Rng`, `tick: u32`).
   - `scratch: RenderScratch` (reusable output buffers for dirty mesh chunks, sprite quads, QAV quads, audio events, HUD snapshot — avoids per-frame heap churn).
   - `camera: Camera` (free-cam in Phase 1; bound to `PlayerState` eye position + pitch/yaw in Phases 2–3).
3. **`@overflow(wrap)`** on all fixed-point, hashing, crypto, and wrapping arithmetic; explicit `.to_u8()` / `.to_i32()` / `.to_f32()` conversions (no `as` casts); `//` / `///` comments only in `.blood` files.
4. **Hard 1,000-line cap applies to code/source files only** (excluding `*.md`). Modularize `web/host.js` (currently `1,348` lines) into 6 cohesive ES modules in Phase 1, keeping every `.js` file under `600` lines.

---

## 3. Phase 1 — Indexed-Palette WebGL2 3D Renderer & E1M1 Free-Cam

### 3.1 `pkg/formats` Additions (`caps: []`, zero `unsafe`)

1. **`PaletteSet` (`pkg/formats/pal.blood`)**:
   - Load all 5 `PAL` lumps from `BLOOD.RFF` by `(id, "PAL")` with name fallback (`BLOOD`, `WATER`, `BEAST`, `SEWER`, `INVULN1` per NBlood `screen.cpp:89-95`).
   - Each must be exactly `768` bytes (256 × RGB8, `0..255`). Force index `255` to `(0, 0, 0)` per `scrLoadPalette`.
   - Expose `rgba_atlas_bytes() -> [u8]`: `256 × 5 × 4 = 5,120` bytes (`RGBA8`, alpha `255` for indices `0..254`, alpha `0` for index `255`).
2. **`PluSet` (`pkg/formats/plu.blood`)**:
   - Load all 15 `PLU` lumps (`NORMAL`..`P4` per NBlood `screen.cpp:71-87`).
   - Validate exact size `16,384` bytes (`64` shade rows × `256` color indices; row `0` = brightest, row `63` = darkest).
   - Pack into contiguous `256 × 64 × 15 = 245,760` bytes (`R8UI` `TEXTURE_2D_ARRAY` or `256 × 960` 2D texture).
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
5. **`BloodMap` Trailing CRC32 Check (optional warning)**:
   - E1M1 ends with 4-byte IEEE CRC32 over `data[0..len-4]`. Validate when `remaining == 4`, or add optional helper without rejecting modded maps lacking checksums.

### 3.2 `pkg/scene` — Pure-Blood Geometry Builder (`caps: []`, zero `unsafe`)

#### Coordinate Transform & Winding

Build uses a **left-handed Z-down** coordinate system: `+X` east, `+Y` south, `+Z` down, with **`16` Build Z units = `1` Build XY unit**.

Convert to **right-handed OpenGL Y-up** (`1` GL unit = `1` Build XY unit, or scaled by `1/64` if desired — keeping **`1.0` GL unit = `1.0` Build XY unit** avoids rounding confusion during debugging, with near/far `4.0..65536.0` in `f32` — or `1/64` scale with near/far `0.0625..1024.0` so depth precision is crisp with a 24-bit depth buffer!):

```text
const XY_SCALE: f32 = 1.0 / 64.0
const Z_SCALE:  f32 = 1.0 / (64.0 * 16.0)   // = 1.0 / 1024.0 (preserves exact 16:1 ratio!)

gl_x =  build_x * XY_SCALE
gl_y = -build_z * Z_SCALE      // Build Z is down; GL Y is up
gl_z =  build_y * XY_SCALE     // Build +Y becomes GL +Z
```

Check handedness: `det([[1,0,0],[0,0,-1],[0,1,0]]) = +1` (proper rotation — right-handedness preserved!). Lock front-face culling (`gl.CCW`) with a unit test asserting outward normals on a test square room.

#### Build Slope Formula (`heinum`)

Verified directly from NBlood `source/build/src/engine.cpp:14337-14395` (`getceilzofslopeptr` / `getflorzofslopeptr`):

```text
if (stat & 2) == 0:
    return base_z

w0 = wall[sec.wall_ptr]
w1 = wall[w0.point2]
dx = (w1.x - w0.x) as f64
dy = (w1.y - w0.y) as f64
len = sqrt(dx * dx + dy * dy)
if len == 0.0:
    return base_z

// Signed perpendicular distance from first wall (w0 -> w1) to (px, py)
perp = (dx * (py - w0.y) - dy * (px - w0.x)) / len
// dmulscale3 divides by 8, nsqrtasm<<5 multiplies len by 32 -> divisor = 256
delta_z = (heinum as f64 * perp) / 256.0
return base_z + round_i32(delta_z)
```

*Sanity check*: `heinum = 4096` gives `delta_z = 16 * perp` Build Z units = `1 * perp` Build XY unit = **exact `45°` slope**.

#### Multi-Loop Sector Triangulation (Concave + Holes/Islands)

E1M1 has **`13` multi-loop sectors** (up to `4` loops and `49` walls in sector `122`). Algorithm in `pkg/scene/triangulate.blood`:

1. Trace `wall_ptr..wall_ptr+wall_num` via `point2` into closed vertex loops (guard against broken chains with a visited bitset and step cap).
2. Compute signed 2D shoelace area `A` for each loop in Build XY. In Build, outer contours have one orientation and inner hole contours have the opposite orientation (verify sign from `A` largest-magnitude loop = outer boundary; any loop whose bounding box lies inside the outer loop and has opposite winding is a hole; if multiple disjoint outer islands exist, treat each island as its own group containing its nested holes).
3. Sort holes descending by their **rightmost vertex X** (`max_x`).
4. For each hole, perform standard **Eberly bridge insertion**: cast a `+X` horizontal ray from the hole's rightmost vertex `M` to the nearest visible outer boundary edge intersection `I`; if `I` is an outer vertex, bridge directly to `I`, otherwise take the reflex outer vertex inside triangle `(M, I, P)` minimizing angle to `(M, I)`. Splice the hole into the outer loop using two zero-width coincident bridge edges.
5. Run **ear clipping** on the merged simple polygon (with degeneracy tolerance for collinear/zero-length walls and a fallback guard if an invalid map loop stalls).
6. For ceilings, reverse triangle winding so normals point downward (`-gl_y`).

#### Wall Quad Generation & Exact Build UVs

For each wall `wi` from `p0 = wall[wi]` to `p1 = wall[p0.point2]` with length `wall_len = hypot(p1.x - p0.x, p1.y - p0.y)`:

- Compute `[cz0, fz0]` and `[cz1, fz1]` at `p0`, `p1` in `sec` using the slope formula.
- **1-sided wall (`next_sector < 0`)**: emit one solid quad `(fz0..cz0) → (fz1..cz1)`.
- **2-sided portal (`next_sector >= 0`)**: compute `[ncz0, nfz0]` and `[ncz1, nfz1]` at `p0`, `p1` in `next_sector`.
  - **Upper wall**: emitted where `cz0 < ncz0 || cz1 < ncz1` (skip if both sectors have parallax ceilings `(cstat & 1) != 0`, matching `polymost.cpp:6430`).
  - **Lower wall**: emitted where `fz0 > nfz0 || fz1 > nfz1` (skip if both sectors have parallax floors, matching `polymost.cpp:6476`).
  - **Masked / 1-way midwall**: emitted if `(cstat & (CSTAT_WALL_MASKED | CSTAT_WALL_1WAY)) != 0` (`16 | 32`), clamped to `[max(cz, ncz), min(fz, nfz)]`, using `overpicnum`. Respect `CSTAT_WALL_TRANSLUCENT` (`128`) and `CSTAT_WALL_TRANS_FLIP` (`512`) to route into the translucent pass.
- **Wall UV math** (verified against `polymost.cpp:6405-6585` & Build spec; emitted in **texel units**, normalized or wrapped by `mod` in fragment shader using `tile_w, tile_h` from atlas metadata so non-power-of-two tiles wrap seamlessly!):
  - Horizontal (`u_tex` in tile multiples):
    - `u0 = xpanning / 256.0`, `u1 = u0 + (xrepeat * 8.0) / tile_w` (`xrepeat` counts `8`-texel units across the wall).
    - If `CSTAT_WALL_XFLIP` (`8`): negate/flip `u` (`u = -u`).
  - Vertical (`v_tex` in tile multiples, relative to reference height `ref_z`):
    - `v_tex = ((z - ref_z) * yrepeat) / (128.0 * tile_h) + ypanning / 256.0` (verified against `polymost.cpp:5070`: `2048 = 128 * 16` where `yrepeat = 8` gives `1` texel per `16` Build Z units / `1` Build XY unit).
    - Reference `ref_z` per `CSTAT_WALL_ALIGN_BOTTOM` (`4`):
      - Solid 1-sided: if `align_bottom` → `floor_z`, else `ceil_z`.
      - Upper 2-sided: if `align_bottom` → `sec.ceil_z`, else `next_sec.ceil_z`.
      - Lower 2-sided: if `CSTAT_WALL_BOTTOM_SWAP` (`2`), use `next_wall`'s `picnum`/`pal`/`shade`/`xpanning`/`ypanning`/`xrepeat`; if `align_bottom` → `sec.ceil_z`, else `next_sec.floor_z`.
      - Masked midwall: if `align_bottom` → `min(sec.floor_z, next_sec.floor_z)`, else `max(sec.ceil_z, next_sec.ceil_z)`.
    - If `CSTAT_WALL_YFLIP` (`256`): negate `v` (`v = -v`).

#### Floor & Ceiling UVs

Verified against `polymost.cpp:4872-4955`:

- Start from Build world coords `(bx, by)`.
- If `stat & 64` (`align_to_first_wall`): translate by `-(w0.x, w0.y)`, rotate into first wall's local frame `(along, perp)` using unit vector `(dx, dy) / |d|`, and flip `swap_bit = (stat & 4) ? 16 : 32`.
- Scale: `s = (stat & 8) ? (1.0 / 8.0) : (1.0 / 16.0)` (double-smoosh bit `3`). Divide by `pow2_floor(tile_w)` / `pow2_floor(tile_h)` matching Build's `picsiz` (`tiles.cpp:281-293`):
  - `u_tile = (fx * s) / pow2_w`
  - `v_tile = (-fy * s) / pow2_h`
- If `stat & 4` (`swapxy`): swap `(u_tile, v_tile)`.
- If `stat & 16` (`xflip`): `u_tile = -u_tile`.
- If `stat & 32` (`yflip`): `v_tile = -v_tile`.
- Add panning: `u_tile += xpanning / 256.0`, `v_tile += ypanning / 256.0`.

#### Parallax Sky

E1M1 has `30` parallax ceiling sectors, `sky_log=4` (`16` tiles, `sky_offs=[0..15]`), `ptype=2`.
- Render a dedicated **sky cylinder** (infinite-depth / depth-write-off background pass or sky-tagged stencil/geometry pass where parallax ceiling quads write sky fragment directly using view-ray direction!).
- Computing sky UVs directly from the fragment's normalized camera ray `(ray_x, ray_y, ray_z)` in the sky shader guarantees **zero seams, works under arbitrary pitch/yaw, and handles slopes effortlessly**:
  - Azimuth `theta = atan(ray_z, ray_x)` mapped across `num_sky_tiles = 1 << sky_log` using `sky_offsets[idx]` relative to the sector's `ceiling_picnum`.
  - Elevation `v = clamp(0.5 - ray_y * sky_v_scale, 0.0, 1.0)` (clamped to tile top/bottom).
  - Sample unshaded (`shade = 0`, `plu = 0` or sector pal).

#### Sprite Emission

All `559` sprites in E1M1 have `CSTAT_SPRITE_YCENTER` (`128`) set! Skip `CSTAT_SPRITE_INVISIBLE` (`32768`), `xrepeat == 0`, `yrepeat == 0`, and non-renderable editor markers (`kMarkerSPStart..kMarkerEarthQuake`, `kGen*`, `kSound*`).

- World dimensions from Build repeat: `w_xy = (tile_w * xrepeat) / 4.0`, `h_xy = (tile_h * yrepeat) / 4.0` in Build XY units (Z height = `h_xy * 16.0`; verify against E1M1 doors/torches in Wave 1d).
- Apply `picanm` `(x_ofs, y_ofs)` plus sprite `(xoffset, yoffset)` scaled by `(xrepeat / 64.0, yrepeat / 64.0)`.
- Vertical anchor: if `CSTAT_SPRITE_YCENTER` (`128`), sprite vertical center sits at `sprite.z`; otherwise sprite bottom sits at `sprite.z`.
- Alignment (`cstat & 48`):
  - `0` (`FACING`, `364` in E1M1): camera-facing cylindrical billboard emitted in `pkg/scene` from camera yaw `(sin, cos)` (no shader matrix magic needed, keeps depth sorting consistent).
  - `16` (`WALL`, `148` in E1M1): oriented along `sprite.ang` (respect `CSTAT_SPRITE_ONE_SIDED` `64`, `XFLIP` `4`, `YFLIP` `8`).
  - `32` (`FLOOR`, `47` in E1M1): flat horizontal quad at `sprite.z` rotated by `sprite.ang`.
- Translucency: route `CSTAT_SPRITE_TRANSLUCENT` (`2`) and `CSTAT_SPRITE_TRANSLUCENT_INVERT` (`512`) into the depth-sorted back-to-front translucent buffer.

#### Room-Over-Room (ROR) Strategy — Grounded in Real E1M1

E1M1 contains **2 real ROR stacked-sector pairs** with **different XY origins**:
- **Pair `data1 = 0`**: `UpStack` spr `140` in sec `90` (`floorz=-12288`, `pos=(19968, 38912, -12544)`) ↔ `LowStack` spr `0` in sec `65` (`ceilz=-8192`, `pos=(19456, 38400, -8192)`). Delta `(up - low) = (+512, +512, -4352)`.
- **Pair `data1 = 10`**: `UpStack` spr `47` in sec `28` (`floorz=-10240`, `pos=(-7552, 30592, -10496)`) ↔ `LowStack` spr `46` in sec `30` (`ceilz=-43008`, `pos=(-13440, 33664, -43008)`). Delta `(up - low) = (+5888, -3072, +32512)`.

**Strategy (two-step incremental):**
1. **Build-time tagging (`pkg/scene`)**: Detect all `kMarkerUpStack` (`11`) / `kMarkerLowStack` (`12`) sprites, pair them by matching `xsprite.data1`, record `RorLink { up_sec, low_sec, offset_xyz }` (plus optional BFS-connected sector bitset for each stack if needed, bounded to 16 links). Mark the upper sector's floor triangles and lower sector's ceiling triangles as **ROR portal caps** (separate index range, not opaque draw).
2. **Phase 1 WebGL2 rendering (stencil portal pass)**:
   - Draw main world opaque pass (depth + color).
   - For each visible ROR portal cap (max recursion depth `1` — E1M1 has no nested ROR): write portal cap into stencil buffer (`stencilOp = REPLACE, ref = link_id`, color/depth mask off where depth passes), clear depth inside stencil region (`gl.depthFunc(ALWAYS)` full-screen quad at far plane with `stencilFunc = EQUAL`), then re-render the world with view matrix shifted by `±offset_xyz` (translating the linked layer seamlessly into alignment!) with `stencilFunc = EQUAL` and `depthFunc = LESS`.
   - *Safety fallback for Wave 1b before stencil pass lands*: render ROR portal caps as normal sector surfaces so free-cam works with zero crashes or void holes while stencil pass lands in Wave 1d.

#### Dirty-Sector Incremental Mesh Rebuilds

Each sector stores a chunk range (`opaque_start`, `opaque_count`, `trans_start`, `trans_count`) inside a pre-allocated vertex buffer (or per-sector dirty queue in Phase 2 when doors/lifts/crushes move!). When `apply_commands` modifies sector `si`'s `floor_z`, `ceil_z`, `shade`, or `panning`, it pushes `si` (and neighbors sharing a portal wall with `si`) to `dirty_sectors: Vec<u16>`. Before rendering, `pkg/scene` rebuilds only dirty sector ranges (typically `1..8` sectors/frame, `< 0.1 ms`) and returns dirty byte spans so JS calls `gl.bufferSubData` instead of re-uploading the whole map.

### 3.3 WebGL2 Atlas & Indexed-Palette Shader Specification

#### Tile Atlas (`TEXTURE_2D_ARRAY`, `R8UI`)

Because Blood 1.21 has `4,417` non-empty tiles totaling **`24.81 MiB`** (max tile `320×400`), a single `2048×2048` texture overflows by `6×`.

- **Chosen layout**: **Shelf-packed `2048 × 2048 × N` `TEXTURE_2D_ARRAY` (`gl.R8UI`)** with `1 px` gutter padding.
  - Verified pack count for full retail Blood 1.21 (`TILES000`–`TILES017`): **`N = 7` layers (`28.00 MiB` GPU RAM)**, zero overflow!
  - WebGL2 guaranteed minimums: `MAX_TEXTURE_SIZE >= 2048`, `MAX_ARRAY_TEXTURE_LAYERS >= 256`. Works on every WebGL2 GPU including integrated/mobile.
  - Transpose each column-major ART tile (`x` outer, `y` inner) into row-major bytes once during upload in JS (or via `pkg/scene` helper) into the layer's `Uint8Array(2048 * 2048)`.
  - Store `TileAtlasMeta` (`u0, v0, w_px, h_px, layer`) per tile ID (`4,608` entries, indexed directly by `picnum`).
  - **Filtering**: `gl.NEAREST` for both `MIN_FILTER` and `MAG_FILTER`, `gl.CLAMP_TO_EDGE` on S/T, **NO mipmaps** (integer `R8UI` textures are unfilterable and non-mipmap-able in WebGL2).

#### Supporting Lookup Textures

| Texture | Format | Dimensions | Size | Notes |
|---|---|---|---|---|
| `u_atlas` | `R8UI` `TEXTURE_2D_ARRAY` | `2048 × 2048 × N` (`N=7` full) | `28.0 MiB` | Raw tile indices (`0..254`, `255` = transparent) |
| `u_plu` | `R8UI` `TEXTURE_2D_ARRAY` | `256 × 64 × 15` | `240 KiB` | Row `0..63` = shade, col `0..255` = color index, layer `0..14` = PLU ID |
| `u_pal` | `RGBA8` `TEXTURE_2D` | `256 × 5` | `5 KiB` | Row `0..4` = `BLOOD`, `WATER`, `BEAST`, `SEWER`, `INVULN1`; alpha `0` at index `255` |
| `u_trans` | `R8UI` `TEXTURE_2D` | `256 × 256` | `64 KiB` | `TRANS.TLU` (optional exact-index translucent pass; see §8) |

*Total GPU RAM*: **~28.3 MiB** for the entire Blood 1.21 art/palette dataset.

#### GLSL ES 3.00 Vertex Shader

```glsl
#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 a_pos;      // offset 0:  GL world position (f32[3])
layout(location = 1) in vec2 a_uv;       // offset 12: tile-multiple UVs (f32[2])
layout(location = 2) in vec4 a_atlas;    // offset 20: (x_px, y_px, w_px, h_px) (u16[4], unnormalized)
layout(location = 3) in uint a_flags;    // offset 28: bits 0..3: layer, 4..7: pal_id, 8..11: plu_id, 12..13: trans_mode
layout(location = 4) in float a_shade;   // offset 32: base shade (-128..127)
layout(location = 5) in float a_vis;     // offset 36: sector visibility (0..255, 0 -> default 16)

uniform mat4 u_view_proj;
uniform mat4 u_view;

out vec2 v_uv;
flat out vec4 v_atlas;
flat out uint v_layer;
flat out uint v_pal;
flat out uint v_plu;
flat out uint v_trans;
out float v_shade;
out float v_vis;
out float v_view_dist;

void main() {
    vec4 view_pos = u_view * vec4(a_pos, 1.0);
    v_view_dist = -view_pos.z;
    v_uv = a_uv;
    v_atlas = a_atlas;
    v_layer = a_flags & 15u;
    v_pal = (a_flags >> 4u) & 15u;
    v_plu = (a_flags >> 8u) & 15u;
    v_trans = (a_flags >> 12u) & 3u;   // 0=opaque, 1=trans33, 2=trans67, 3=sky
    v_shade = a_shade;
    v_vis = a_vis;
    gl_Position = u_view_proj * vec4(a_pos, 1.0);
}
```

*(Note: `a_atlas` + `v_layer` baked directly per vertex avoids any uniform/SSBO size limits in WebGL2! See §6 for the exact 40-byte `@repr(C)` vertex stride.)*

#### GLSL ES 3.00 Fragment Shader

```glsl
#version 300 es
precision highp float;
precision highp int;
precision highp usampler2DArray;

uniform usampler2DArray u_atlas;
uniform usampler2DArray u_plu;
uniform sampler2D u_pal;
uniform float u_global_vis;       // map.header.visibility (E1M1 = 800)
uniform float u_vis_scale;        // tuned against NBlood classic (default ~1.0 / 3276800.0)
uniform int u_cur_pal;            // 0=BLOOD, 1=WATER, 2=BEAST, 3=SEWER, 4=INVULN1

in vec2 v_uv;
flat in vec4 v_atlas;
flat in uint v_layer;
flat in uint v_pal;
flat in uint v_plu;
flat in uint v_trans;
in float v_shade;
in float v_vis;
in float v_view_dist;

out vec4 frag_color;

void main() {
    // Wrap tile-multiple UVs manually to avoid gutter bleed across atlas tiles
    vec2 local = fract(v_uv);
    ivec2 tex_xy = ivec2(v_atlas.xy) + clamp(ivec2(floor(local * v_atlas.zw)), ivec2(0), ivec2(v_atlas.zw) - ivec2(1));
    uint raw_idx = texelFetch(u_atlas, ivec3(tex_xy, int(v_layer)), 0).r;

    if (raw_idx == 255u) {
        discard;
    }

    // Build distance shading (64 rows: 0=brightest, 63=darkest)
    // Sector vis 0 maps to 16 per NBlood polymost.cpp:1268 / engine.cpp:3771
    float comb_vis = u_global_vis * (v_vis == 0.0 ? 16.0 : mod(v_vis + 16.0, 256.0));
    float dist_build = v_view_dist * 64.0; // convert GL units back to Build XY units
    int shade_row = clamp(int(floor(v_shade + dist_build * comb_vis * u_vis_scale)), 0, 63);

    uint shaded_idx = texelFetch(u_plu, ivec3(int(raw_idx), shade_row, int(v_plu)), 0).r;
    vec3 rgb = texelFetch(u_pal, ivec2(int(shaded_idx), u_cur_pal), 0).rgb;

    // Translucency matches NBlood screen.cpp:198-203 (bloodglblend: 1/3 and 2/3)
    float alpha = (v_trans == 1u) ? (1.0 / 3.0) : ((v_trans == 2u) ? (2.0 / 3.0) : 1.0);
    frag_color = vec4(rgb, alpha);
}
```

*Note on palette indexing*: `u_plu` takes `v_plu` (per-surface `pal` field — in Blood, `wall.pal`/`sprite.pal`/`floorpal` selects the `PLU` lookup table, while `u_cur_pal` selects the screen-wide `PAL[0..4]` underwater/beast/invuln palette!).

#### Offscreen FBO & Controls

- Render 3D scene into a **`640×480` RGBA8 + DEPTH24_STENCIL8** offscreen framebuffer, then blit to the display canvas via nearest-neighbor (`gl.NEAREST` or CSS `image-rendering: pixelated`). Offer a UI toggle for native viewport resolution.
- **Phase 1 Free-Cam**: Pointer Lock (`requestPointerLock`) + mouse-look (yaw/pitch clamped to `±80°`), `WASD` horizontal move, `Space`/`Shift` (or `E`/`Q`) vertical move, `Ctrl` speed boost, `R` reset to E1M1 `start_x/y/z/ang`.

### 3.4 `web/host.js` Modularization Plan

Existing `web/host.js` is `1,348` lines (predates the 1,000-line code cap). Split in Phase 1 into ES modules (`<script type="module" src="./host.js">`):

| Module | Target LOC | Responsibility |
|---|---|---|
| `web/idb.js` | `~110` | `openAssetDB`, `idbPutFiles`, `idbGetAllFiles`, `idbClearFiles` |
| `web/wasm_client.js` | `~260` | WASM load/instantiate, `blood_alloc`/`free`, `withTempBytes`, `memory.grow`-safe typed-array view helpers, typed `b2_*` wrappers |
| `web/gl_renderer.js` | `~520` | WebGL2 context, shelf-packer (`2048×2048×N` `R8UI`), `PLU`/`PAL`/`TRANS` uploads, GLSL shaders, `640×480` FBO, opaque + sky + stencil-ROR + translucent passes, 2D QAV overlay pass |
| `web/audio.js` | `~220` | WebAudio `AudioContext`, unsigned 8-bit PCM → `Float32Array` `AudioBuffer` cache, stereo/3D `PannerNode` + gain attenuation, optional `blood02..09.ogg` music playback |
| `web/hud.js` | `~140` | Minimal HUD DOM/Canvas overlay (health, armor, ammo, keys, crosshair, FPS/pos debug) |
| `web/host.js` | `~420` | Mode switching (`Tiles` / `Map 2D` / `3D Free-Cam` / `Play`), drag-and-drop & IndexedDB orchestration, Pointer Lock + keyboard/mouse input, RAF loop |

Every module stays comfortably below `600` lines.

---

## 4. Phase 2 — Typed-ID SoA World, Collision, Triggers, `QAV` Weapons (`pkg/sim`)

### 4.1 Typed IDs & SoA `World` State (`caps: []`, zero `unsafe`)

```blood
@derive(Copy, Eq)
pub struct SectorId { pub raw: u16 }
@derive(Copy, Eq)
pub struct WallId { pub raw: u16 }
@derive(Copy, Eq)
pub struct SpriteId { pub raw: u16 }
@derive(Copy, Eq)
pub struct XIdx { pub raw: u16 }
```

- **Fixed-point vs float boundary**:
  - `pkg/sim` keeps Build **integer coordinates** (`x: i32, y: i32, z: i32`, angles `0..2047` as `i32`, `busy` `0..65536` as `u32`, `120 Hz` tick accumulator matching classic Blood `kTicsPerSec = 120` or `30 Hz` fixed logic step — let's use **`30 Hz` fixed simulation step** (`kTicRate = 30`, matching Blood's actual `kFrameTicks = 4` @ `120` clocks, `dt = 1/30 s`) so `QAV`/`SEQ` `ticksPerFrame` align cleanly with real Blood data!).
  - `pkg/scene` converts integer world positions to `f32` GL coords at mesh/sprite emission time only.
- **`ActorStore` (SoA)** replaces Build's `spritetype sprite[kMaxSprites]` + linked lists:
  - Parallel `Vec`s: `alive: Vec<bool>`, `pos_x/y/z: Vec<i32>`, `vel_x/y/z: Vec<i32>`, `ang: Vec<i16>`, `sect: Vec<SectorId>`, `stat: Vec<u8>` (`kStatDecoration=0`, `kStatItem=3`, `kStatThing=4`, `kStatProjectile=5`, `kStatDude=6`, `kStatInactive=7`, `kStatMarker=10`, `kStatTraps=11`, `kStatAmbience=12`), `kind: Vec<i16>` (`sprite.lotag` / Blood `type`), `picnum: Vec<i16>`, `cstat: Vec<u16>`, `shade: Vec<i8>`, `pal: Vec<u8>`, `xrepeat/yrepeat: Vec<u8>`, `clipdist: Vec<u8>`, `hp: Vec<i32>`, `ai_state: Vec<AiState>`, `ai_timer: Vec<u16>`, `seq_id: Vec<i16>`, `seq_frame: Vec<u8>`, `seq_timer: Vec<u16>`, `xspr_idx: Vec<XIdx>`.
  - `free_list: Vec<SpriteId>` for O(1) spawn/despawn without shifting indices.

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

  // Phase 2: Deterministic command application (sorted/FIFO, cascade depth cap = 8)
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
- `PlaySfx { sfx_id: i32, pos: (i32, i32, i32), is_3d: bool, loop_flag: bool, vol: u8 }`
- `KillWallGib { wall: WallId }`
- `MarkSectorDirty { sec: SectorId }`

### 4.3 Build Collision & Blood Player Physics

Verified from NBlood `source/blood/src/player.cpp:129-145` (`gPostureDefaults`), `dude.cpp:1573-1600` (`gPlayerTemplate`), and `actor.cpp:4309` (`gravity = 58254` per tick scaled to Blood's velocity units):

| Constant | Verified NBlood Value | Meaning |
|---|---|---|
| Player `clipdist` | `0x30` (`48`) | Radius `r = clipdist << 2 = 192` Build XY units (`player.cpp:1984`: `dw = pSprite->clipdist << 2`) |
| Stand `eyeAboveZ` | `0x1600` (`5,632`) | Eye above feet (`352` Build XY units at `16:1`, ~`1.83×` radius) |
| Crouch `eyeAboveZ` | `0x800` (`2,048`) | Crouched eye offset above feet |
| Swim `eyeAboveZ` | `0x1400` (`5,120`) | Swimming eye offset |
| Stand `normalJumpZ` | `-0xbaaaa` (`-764,586`) | Fixed-point `Q16` or velocity Z step (convert cleanly to `30 Hz` units matching `gravity = 58254`) |
| Gravity | `58254` (`actor.cpp:4309`) | Downward `zvel` acceleration per tick (positive = down in Build Z) |
| Stand `frontAccel`/`sideAccel`/`backAccel` | `0x4000` / `0x4000` / `0x4000` | Normal human movement accel |

Core collision primitives in `pkg/sim/collision.blood`:
1. **`inside(geo, x, y, sect) -> bool`**: classic Build ray-casting parity test across all walls of `sect` (handles multi-loop holes naturally!).
2. **`update_sector(geo, x, y, z, sect) -> SectorId`**: test current sector first, then 1-hop portal neighbors, then BFS fallback (checking `z` between `ceil_z(x,y)` and `floor_z(x,y)` for ROR disambiguation — matching `gameutil.cpp:74-90`!).
3. **`get_z_range(geo, x, y, z, sect, radius) -> (ceil_z, floor_z)`**: sample sector and any neighbor sectors overlapped by the player's bounding circle `(x ± r, y ± r)` using exact `heinum` slope functions.
4. **`clip_move(geo, pos, delta, sect, radius, step_up_z, min_headroom_z) -> (new_pos, new_sect, hit_wall)`**:
   - Segment-vs-circle pushback across nearby walls (`next_sector < 0`, `CSTAT_WALL_BLOCK`, or portal where `next_floor_z - cur_z < -step_up_z` or `next_floor_z - next_ceil_z < min_headroom_z`).
   - Slide along the blocking wall normal (`dot(rem, tangent)`), up to `3` iterations (`clipmoveboxtracenum = 3` per `actor.cpp:5001`).
   - Handle `kMarkerUpStack`/`kMarkerLowStack` vertical traversal: if crossing `floor_z` of an `UpStack` sector or `ceil_z` of a `LowStack` sector, teleport `pos += ±offset_xyz` and switch `sect` seamlessly.
5. **Step-up / drop-off / headroom**: smooth step-up `<= 4096` Z units (`16 << 8`, tuned against E1M1 stairs during Wave 2c).

### 4.4 Triggers, `eventq` & Sector Motion

Extend `pkg/formats/map.blood` `XSector`/`XWall`/`XSprite` decoders to read the remaining fields already verified in `db.h`/`db.cpp`:
- `XSector`: `busy_wave_a/b`, `busy_time_a/b`, `wait_time_a/b`, `rest_state`, `interruptable`, `re_trigger_a/b`, `decoupled`, `trigger_once`, `key`, `push`, `enter`, `exit`, `wall_push`, `locked`, `crush`, `bob_*`, `pan_*`, `shade_*`.
- `XWall`: `busy_time`, `wait_time`, `key`, `locked`, `trigger_push`, `trigger_vector`, `trigger_touch`, `trigger_once`.
- `XSprite`: `busy_time`, `wait_time`, `key`, `locked`, `push`, `vector`, `impact`, `pickup`, `touch`, `sight`, `proximity`, `trigger_once`, `rest_state`.

Verified wave curve function from NBlood `source/blood/src/triggers.cpp:70-83` (`GetWaveValue`, `phase` in `0..65536`):
- `0` (**cosine S-curve** — used by `100/101` E1M1 `XSECTOR`s): `0x8000 - cos_q15(phase * 1024 >> 16)` → smooth `[0..65536]`.
- `1` (**linear** — used by `1/101` E1M1 `XSECTOR`): `phase`.
- `2` (slow-in): `0x10000 - cos_q14(phase * 512 >> 16)`.
- `3` (slow-out): `sin_q14(phase * 512 >> 16)`.

Priority sector types (exact 6 types present in E1M1):
- `600` `kSectorZMotion` (`10`): interpolate `ceil_z` and `floor_z` between `off_*_z` and `on_*_z` using `GetWaveValue(busy, wave)`.
- `602` `kSectorZMotionSprite` (`2`): same + move sector sprites vertically with floor/ceiling delta.
- `614` `kSectorSlideMarked` (`9`) & `616` `kSectorSlide` (`2`): interpolate sector wall `(x, y)` from `marker0` → `marker1`.
- `617` `kSectorRotate` (`3`): rotate sector walls around `kMarkerAxis` (`5`) sprite by `data` angle.
- `604` `kSectorTeleport` (`1`): warp player to `kMarkerWarpDest` (`8`) matching `txID`.

Every moving sector emits `WorldCmd.MarkSectorDirty { sec }` each tick it moves so `pkg/scene` incrementally rebuilds its vertex range.

### 4.5 `QAV` & `SEQ` Parsers (`pkg/formats`) + 2D Weapon Overlays

#### Verified `QAV` Binary Layout (`NBlood qav.h` + `BLOOD.RFF`)

- **Header (`36` bytes = `0x24`)**:
  - `0..4`: `"QAV\x1a"` magic
  - `4..6`: `version: i16` (`0x0200`)
  - `6..8`: `pad: [u8; 2]`
  - `8..12`: `n_frames: i32`
  - `12..16`: `ticks_per_frame: i32`
  - `16..20`: `duration: i32` (`at10`)
  - `20..24`: `origin_x: i32`
  - `24..28`: `origin_y: i32`
  - `28..32`: `n_sprite: i32`
  - `32..36`: `pad3: [u8; 4]`
- **Frames (`n_frames × 204` bytes)**:
  - `FRAMEINFO` (`204` bytes) = `callback_id: i32` (`4`) + `SOUNDINFO` (`8`: `sound: i32, priority: u8, snd_flags: u8, snd_range: u8, reserved: u8`) + `TILE_FRAME[8]` (`8 × 24 = 192`).
  - `TILE_FRAME` (`24` bytes) = `picnum: i32, x: i32, y: i32, z: i32 (Q16 scale), stat: i32, shade: i8, palnum: u8, angle: u16`.
  - *Cross-checked against real `BLOOD.RFF`*: `FORKUP` = `1056 = 36 + 5×204`, `FORKIDLE` = `240 = 36 + 1×204`, `PFORK` = `2076 = 36 + 10×204`. Exact match!

#### Verified `SEQ` Binary Layout (`NBlood seq.h` + `BLOOD.RFF`)

- **Header (`16` bytes)**:
  - `0..4`: `"SEQ\x1a"` magic
  - `4..6`: `version: i16` (`(ver & 0xff00) == 0x0300`)
  - `6..8`: `n_frames: i16`
  - `8..10`: `ticks_per_frame: i16`
  - `10..12`: `sound_id: i16`
  - `12..16`: `flags: i32`
- **Frames (`n_frames × 8` bytes, 64-bit LSB-first bitfield)**:
  - `tile(12), transparent(1), transparent2(1), blockable(1), hittable(1), xrepeat(8), yrepeat(8), shade(i8:8), pal(5), trigger(1), smoke(1), autoaim(1), pushable(1), play_sound(1), invisible(1), xflip(1), yflip(1), tile2(4), reserved(7)`.
  - `full_tile = tile | (tile2 << 12)`. (Allow trailing extra bytes beyond `16 + n_frames*8`, e.g., `SKULL.SEQ` has `8` extra bytes = `88` total.)

#### Phase 2 Weapons (via real `BLOOD.RFF` QAVs)

1. **Pitchfork** (`FORKUP` id `0`, `FORKIDLE` id `1`, `PFORK` id `2`, `FORKDOWN` id `3`) — melee raycast (`kVectorTine`).
2. **Flare Gun** (`FLARUP` id `41`, `FLARIDLE` id `42`, `FLARFIR2` id `43`, `FLARDOWN` id `44`) — projectile (`kMissileFlareRegular = 301`), sticks/burns enemies.
3. **Sawed-Off Shotgun** (`SHOTUP` id `50`, `SHOTI1`–`3` `51..53`, `SHOTF1`–`3` `54..56`, `SHOTL1` id `57`, `SHOTDOWN` id `58`) — multi-pellet hitscan (`kVectorShell`).

Emit up to `8` `QavQuad` structs per frame into a dedicated overlay buffer drawn in WebGL2 with `DEPTH_TEST` disabled, using the exact same `u_atlas` + `u_plu` + `u_pal` shader!

#### Hitscan & Projectile Raycasting

- `raycast_world(geo, actors, origin, dir, max_dist)`: 2D DDA / portal-walking ray across sector walls (checking `next_sector < 0`, `CSTAT_WALL_BLOCK_HITSCAN`, upper/lower wall hit heights via exact slopes, `kWallGib = 511`) and cylinder-vs-ray tests against `kStatDude` and `kStatThing` (`400` TNT Barrel, `416` GibObj, `417` ExplodeObj).

---

## 5. Phase 3 — Playable E1M1: Enemies, WebAudio SFX, HUD

### 5.1 Data-Driven Enum FSMs (Actual E1M1 Cast Only)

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

Const metadata table `DUDE_SPECS` (one entry per E1M1 enemy type, zero function pointers; values cross-checked with `NBlood dude.cpp`):

| `type` | NBlood Name | Count in E1M1 | Behavior Summary |
|---:|---|---:|---|
| `202` | `kDudeCultistShotgun` | **`12`** | Sight/hearing aggro → Chase/strafe → Telegraph → Hitscan shotgun blast → Recoil/Death/Gib |
| `203` | `kDudeZombieAxeNormal` | **`7`** | Slow shamble Chase → Melee axe hack → Recoil/Death/Gib |
| `205` | `kDudeZombieAxeBuried` | **`9`** | Starts `Buried` → Emerges when player within proximity/sight → transitions to `kDudeZombieAxeNormal` Chase/Attack |
| `219` | `kDudeBat` | **`1`** | Flying chase at player eye Z → quick melee bite |
| `220` | `kDudeRat` | **`17`** | Floor-hugging fast scurry/bite |

*(No `201` Tommy Cultist exists in E1M1; adding `201` later is just one table entry.)*

Also wire E1M1 interactables:
- **Pickups**: Weapons (`41`, `42`, `43`, `46`), Ammo (`60`, `62`, `63`, `64`, `65`, `68`, `70`, `72`, `76`, `79`), Keys (`100` Skull, `103` Dagger), Health/Armor (`107`–`110`, `141`–`144`).
- **Props/Traps/Visuals**: `30` Torch (animated fire + optional flicker light), `400` TNT Barrel (explode on damage, chain reaction), `408` WallCrack, `416` GibObj, `417` ExplodeObj, `511` `kWallGib`, `459` `kTrapExploder`.

### 5.2 `SOUNDS.RFF` Parser & WebAudio Playback

Verified from NBlood `source/blood/src/sound.h`, `sound.cpp:54-76`, and retail `SOUNDS.RFF`:

- **`SFX` struct** (`21..30` bytes in RFF, read up to `min(len, 29)` with zero-fill if short):
  - `rel_vol: i32` (0..255)
  - `pitch: i32` (Q16 multiplier, `0x10000 = 1.0`)
  - `pitch_range: i32`
  - `format: i32` → `snd_get_rate(format)`: `0..4 → 11025 Hz`, `5..8 → 22050 Hz`, `9..12 → 44100 Hz`, else `11025 Hz`
  - `loop_start: i32` (`-1` = one-shot)
  - `raw_name: [u8; 9]` (NUL-terminated ASCII name of `"RAW"` lump in `SOUNDS.RFF`)
- **`RAW` lump**: **unsigned 8-bit mono PCM** centered at `128` (`sample_f32 = (u8 - 128) / 128.0`).
- **WebAudio (`web/audio.js`)**:
  - Lazily resume `AudioContext` on first user gesture.
  - Decode & cache each `RAW` lump into an `AudioBuffer` on first play (avoid decoding all 790 upfront).
  - For 3D events (`is_3d != 0`), attach `PannerNode` (`distanceModel: "inverse"`, ref distance matching `sfx.cpp:Calc3DValues`) synced with listener position/forward/up each frame.
  - Optional background music: user may drop `blood02.ogg`–`blood09.ogg` (loaded as HTMLAudio/MediaElementSource, looped, independent volume slider).

### 5.3 Minimal HUD (`web/hud.js`)

Lightweight Canvas/DOM overlay positioned over the `640×480` viewport:
- Health (`0..200`), Armor (`basic` / `body` / `fire` / `spirit`), Current Weapon Ammo + Reserve, Keys bitmask (Skull / Dagger / etc. icons), Center Crosshair, brief Pickup/Locked message line, optional FPS/Sector debug toggle.

---

## 6. WASM ABI & `@repr(C)` Plane Contracts

### 6.1 Exported `b2_*` Functions (`pkg/wasm`)

All Phase 0 exports remain intact (`b2_open`, `b2_close`, `b2_load_rff`, `b2_load_art`, `b2_load_map`, `b2_tile_count`, `b2_tile_dims`, `b2_map_stats`, `b2_render_tile`, `b2_render_map2d`).

New Phase 1–3 exports (zero slice return types; caller allocates buffers via `blood_alloc(bytes, 16)`):

| Export | Signature | Purpose |
|---|---|---|
| `b2_load_sounds_rff` | `(h: u64, data: [u8]) -> i32` | Parse `SOUNDS.RFF` (`>= 0` lump count or `B2_ERR_*`) |
| `b2_pal_rgba_bytes` | `(h: u64, mut out: [u8]) -> i32` | Copy `256 × 5 × 4 = 5,120` bytes (`PAL[0..4]` RGBA8) |
| `b2_plu_bytes` | `(h: u64, mut out: [u8]) -> i32` | Copy `256 × 64 × 15 = 245,760` bytes (`PLU[0..14]` R8UI) |
| `b2_trans_bytes` | `(h: u64, mut out: [u8]) -> i32` | Copy `65,536` bytes (`TRANS.TLU` R8UI) |
| `b2_tile_info` | `(h: u64, idx: u32, mut out: [i32]) -> i32` | Write `[w, h, x_ofs, y_ofs, num_frames, anim_type, anim_speed, extra]` |
| `b2_tile_pixels_rowmajor` | `(h: u64, idx: u32, mut out: [u8]) -> i32` | Transpose column-major ART tile to row-major for WebGL2 upload |
| `b2_scene_build` | `(h: u64) -> i32` | Build full E1M1 static/dynamic scene mesh + ROR link table |
| `b2_scene_stats` | `(h: u64, mut out: [i32]) -> i32` | Write `[opaque_verts, trans_verts, ror_cap_verts, sky_verts, ror_link_count, sprite_count]` |
| `b2_scene_copy_verts` | `(h: u64, pass: u32, start: u32, mut out: [u8]) -> i32` | Copy `SceneVertex` slice for pass (`0=opaque`, `1=trans`, `2=ror_cap`, `3=sky`) |
| `b2_scene_dirty_ranges` | `(h: u64, mut out: [i32]) -> i32` | Return `(pass, start_vert, count_vert)` triples for incremental `bufferSubData` |
| `b2_ror_links` | `(h: u64, mut out: [f32]) -> i32` | Write `[dx, dy, dz, link_id]` tuples (`4 × f32` per ROR link) |
| `b2_scene_build_sprites` | `(h: u64, cam_x: f32, cam_y: f32, cam_z: f32, cam_yaw: f32, mut out: [u8]) -> i32` | Emit camera-facing + wall/floor `SpriteQuad` vertices |
| `b2_sim_reset` | `(h: u64) -> i32` | Reset `World` to map start state |
| `b2_sim_tick` | `(h: u64, input_bits: u32, move_fwd: i32, move_side: i32, yaw_delta: i32, pitch_delta: i32, mut hud_out: [u8]) -> i32` | Run one `30 Hz` fixed tick, write `HudSnapshot`, return pending audio event count |
| `b2_sim_pop_audio` | `(h: u64, mut out: [u8]) -> i32` | Drain `AudioEvent` queue into buffer |
| `b2_sfx_pcm` | `(h: u64, sfx_id: i32, mut out_meta: [i32], mut out_pcm: [u8]) -> i32` | Copy `[sample_rate, rel_vol, pitch_q16, loop_start]` + raw unsigned 8-bit PCM |
| `b2_qav_quads` | `(h: u64, mut out: [u8]) -> i32` | Write up to `8` `QavQuad` structs for active weapon overlay |

### 6.2 Exact `@repr(C)` Plane Layouts

All structs use `@repr(C) @derive(abi.C, Copy)` (little-endian, explicit padding, verified against `blood guide ffi`).

#### `SceneVertex` — **40 bytes** (align 4)
```text
offset  size  type     field
0       12    f32[3]   pos         // (gl_x, gl_y, gl_z)
12      8     f32[2]   uv          // tile-multiple UVs (fract in shader)
20      8     u16[4]   atlas_rect  // (x_px, y_px, w_px, h_px) — passed normalized/int as vec4
28      4     u32      flags       // bits 0..3: layer, 4..7: pal_id, 8..11: plu_id, 12..13: trans_mode
32      4     f32      shade       // base shade (-128..127)
36      4     f32      vis         // sector visibility (0..255)
TOTAL:  40 bytes
```
*(In JS, vertex attribute `a_atlas` binds `UNSIGNED_SHORT` × 4 with `normalized=false` using `vertexAttribPointer` — no extra conversion!)*

#### `TileAtlasMeta` — **16 bytes** (align 4, JS-owned / optional WASM mirror)
```text
offset  size  type     field
0       2     u16      x_px
2       2     u16      y_px
4       2     u16      w_px
6       2     u16      h_px
8       2     u16      layer
10      2     i8[2]    ofs         // (x_ofs, y_ofs) from picanm
12      4     u32      anim_packed // num_frames(8) | anim_type(8) | anim_speed(8) | extra(8)
TOTAL:  16 bytes
```

#### `SpriteQuad` — **6 × `SceneVertex` = 240 bytes** (two triangles, reuses exact shader & VAO layout!)

#### `QavQuad` — **32 bytes** (align 4)
```text
offset  size  type     field
0       4     i32      tile_id
4       8     f32[2]   center_xy   // virtual 320x200 screen coords
12      8     f32[2]   scale_xy    // Q16 z scale converted to float
20      4     f32      angle_rad
24      1     i8       shade
25      1     u8       pal_id
26      2     u16      stat_flags  // flipx, translucent, etc.
28      4     u32      _pad
TOTAL:  32 bytes
```

#### `AudioEvent` — **24 bytes** (align 4)
```text
offset  size  type     field
0       4     i32      sfx_id
4       12    f32[3]   pos         // GL world coordinates (for 3D PannerNode)
16      1     u8       flags       // bit0: is_3d, bit1: loop, bit2: stop_existing
17      1     u8       vol         // 0..255
18      2     u16      _pad
20      4     i32      pitch_q16   // 0 = use SFX default
TOTAL:  24 bytes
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
32      4     u32      keys_mask   // bit 0=Skull, 1=Eye, 2=Fire, 3=Dagger, 4=Spider, 5=Moon
36      4     u32      cur_sector
40      4     u32      msg_id      // 0=none, 1=locked, 2=pickup, etc.
44      12    f32[3]   eye_pos     // GL eye position (camera + WebAudio listener)
56      4     f32      yaw_rad
60      4     f32      pitch_rad
TOTAL:  64 bytes
```

### 6.3 Linear Memory, `memory.grow` & `std.hot` Safety Rules

- **Never cache `Uint8Array` / `Float32Array` / `Int32Array` views across any WASM call that may allocate.** Construct typed-array views immediately before reading/writing after `b2_*` returns (same pattern as Phase 0's `presentFramebuffer`).
- **`std.hot.try_box_lease` / `box_restore` safety**: inside any lease scope, **no `?`, no early `return`, no reachable traps/panics**! Compute a `rc: i32` value unconditionally, call `std.hot.box_restore<Session>(move lease, move session)`, and only then return `rc`. A leaked lease permanently leaves the handle `Busy`.

### 6.4 Budget Targets

| Metric | Target |
|---|---|
| `web/blood2.wasm` gzipped | **`< 150 KB`** (Phase 1), **`< 250 KB`** (Phase 3) |
| Atlas GPU RAM (full Blood 1.21) | **`28.0 MiB`** (`2048×2048×7` `R8UI`) + `~0.3 MiB` (`PLU`/`PAL`/`TRANS`) |
| Frame time (`640×480` FBO, desktop GPU) | **`< 4 ms`** total (JS + WASM + WebGL2) |
| Dirty-sector rebuild (1 moving door) | **`< 0.2 ms`** |
| `E1M1` static opaque + trans vertices | **`~15k–25k` vertices** (`~0.6–1.0 MiB` VBO) |

---

## 7. Worktree Wave Plan & Verification Gates

Run `mise run ci` sequentially (single-writer lock on `.blood/` — see §8). Parallel worktrees own **strictly non-overlapping files**.

| Wave | Branch / Worktree | File Ownership | Deliverable & Gate |
|---|---|---|---|
| **Wave 1a** | `feat/formats-pal-plu` | `pkg/formats/{pal,plu,tlu,art}.blood` + `*_tests.blood` | `PAL[5]`, `PLU[15]`, `TRANS.TLU`, `picanm` decoding verified on real `BLOOD.RFF` & `TILES000.ART`. Gate: `blood test pkg/formats`. |
| **Wave 1b** | `feat/scene-core` | `pkg/scene/*` | Slope math, multi-loop hole-bridging triangulation (tested on all `13` E1M1 hole sectors!), wall/floor/ceil UVs, sky, sprites, ROR marker pairing. Gate: `blood test pkg/scene` + zero `unsafe` + `caps: []`. |
| **Wave 1c** | `feat/web-split` | `web/{idb,wasm_client,host,index.html}` | Modularize `web/host.js` (`1,348` → `< 600` LOC per file). Keep Phase 0 Tile + Map2D modes working identically. Gate: Node E2E + browser smoke test. |
| **Wave 1d** | `feat/phase1-webgl` | `pkg/wasm/exports.blood`, `web/{gl_renderer,host}.js`, `web/e2e_wasm_test.mjs` | Wire `b2_scene_*` exports + WebGL2 `R8UI` atlas + `PLU`/`PAL` shader + `640×480` FBO + sky + stencil ROR + Pointer Lock free-cam. Gate: `mise run ci` + visual inspection of E1M1 graveyard/mausoleum/sloped crypts/ROR rooms. |
| **Wave 2a** | `feat/formats-qav-seq` | `pkg/formats/{qav,seq,map}.blood` + `*_tests.blood` | `QAV`/`SEQ` parsers (tested against `FORKUP`, `FLARFIR2`, `SHOTF1`, `SKULL`) + full `XSector`/`XWall`/`XSprite` bitfields. Gate: `blood test pkg/formats`. |
| **Wave 2b** | `feat/sim-core` | `pkg/sim/{world,collision,triggers,weapons}.blood` + `*_tests.blood` | Typed-ID SoA `World`, two-phase `WorldCmd`, Build collision (slopes, ROR traversal, jump/crouch), `eventq` + `busy` curves for E1M1's 6 sector types, QAV weapon state & raycast. Gate: `blood test pkg/sim` + dirty-sector rebuild test. |
| **Wave 2c** | `feat/phase2-wire` | `pkg/wasm/exports.blood`, `web/{gl_renderer,wasm_client,host}.js` | Wire `b2_sim_*` + `b2_qav_quads` + incremental `bufferSubData`. Gate: `mise run ci` + walk E1M1, open doors, shoot Pitchfork/Flare/Shotgun. |
| **Wave 3a** | `feat/formats-sounds` | `pkg/formats/sound.blood` + `*_tests.blood` | `SOUNDS.RFF` `SFX` + `RAW` PCM parser + `snd_get_rate`. Gate: `blood test pkg/formats`. |
| **Wave 3b** | `feat/sim-ai` | `pkg/sim/{ai,items}.blood` + `*_tests.blood` | Enum FSMs for E1M1's exact cast (`202`, `203`, `205`, `219`, `220`), pickups/keys/barrels/gibs, `AudioEvent` & `HudSnapshot` emission. Gate: `blood test pkg/sim`. |
| **Wave 3c** | `feat/phase3-play` | `pkg/wasm/exports.blood`, `web/{audio,hud,host,index.html}` | WebAudio 3D SFX + optional `.ogg` music + minimal HUD + complete E1M1 playthrough. Gate: `mise run ci` + full playable browser check. |

---

## 8. Risks, Known Quirks & Explicit Deferrals

### Key Technical Risks & Mitigations

1. **E1M1 ROR (`kMarkerUpStack`/`kMarkerLowStack`)**: E1M1 has 2 real stacked-sector pairs with **non-zero XY offsets** (sec `90 ↔ 65` offset `(+512, +512, -4352)`; sec `28 ↔ 30` offset `(+5888, -3072, +32512)`). *Mitigation*: Tag portal cap triangles separately and render via stencil-masked offset pass (max depth `1`); verify both visual transitions and physical `clip_move` drop-through between linked sectors.
2. **`TRANS.TLU` vs WebGL2 Alpha Blending**: E1M1 has `16` translucent walls and `45` translucent sprites. Using NBlood's own OpenGL approximation (`bloodglblend`: `1/3` and `2/3` `SRC_ALPHA, ONE_MINUS_SRC_ALPHA`) is fast and matches NBlood's Polymost look. *Upgrade path*: for 100% palette-exact translucency, render opaque pass to an `R8UI` index buffer, copy to a texture, sample `TRANS.TLU[src_idx, dst_idx]` in the translucent pass, and resolve `PAL` in a final fullscreen pass.
3. **13 Multi-Loop Sectors & Degenerate Walls**: E1M1 sectors like sec `122` (`49` walls, `4` loops) can contain collinear edges or nested holes. *Mitigation*: Unit-test `pkg/scene` triangulation against all `155` real E1M1 sectors (asserting finite coords, non-zero area sum matching shoelace area within `1%`, and zero panics).
4. **Known `blood 0.0.19` Compiler Bugs (`docs/blood-bugs.md`)**:
   - **BUG-001** (`service_wiring` hint): in tests needing filesystem access, write `provide { std.sys.SystemFs } { ... }` (layer name, not `std.sys.Fs`).
   - **BUG-002** (shift type adoption): `lhs << rhs` adopts RHS type — always cast shift count to match LHS (e.g., `1u8 << idx.to_u8()`, `x >> 4u32`), or use `@overflow(wrap)` mask arithmetic for sign extension.
   - **BUG-003** (`mut` slice range indexing): `v.view_of_mut()[a..b]` fails — always use `v.slice_mut(a, b)`.
5. **Single-Writer `.blood/` Lock**: Concurrent `blood check`/`lint`/`test`/`build` invocations in the same worktree contend on `.blood/`. Always run sequentially (as configured in `mise run ci`).
6. **`AGENTS.md` Line-Cap Scope**: The 1,000-line file cap applies to **code/source files only** (excluding `*.md` documentation).

### Explicit Deferrals (Post-Phase 3)

- Voxels (`VOXEL.DAT` / `KVX` lumps — 64 lumps in `BLOOD.RFF`)
- Smacker cutscenes (`LOGO.SMK`, `GTI.SMK`, `CRYPTIC.SMK`)
- Multiplayer / Bloodbath / netcode
- Savegames & demo playback (`BLOOD000.DEM`–`003.DEM`)
- *Cryptic Passage* (`CP*.MAP`, `CPART*.AR_`) and `NoOne` modern extensions
- Remaining weapons beyond Pitchfork/Flare/Shotgun (Tommygun, Napalm, TNT, Spray Can, Tesla, Life Leech, Voodoo Doll)
- Full Blood 1.21 Episodes 1–4 beyond `E1M1` (note: architecture supports all 55 maps in `BLOOD.RFF` once remaining enemy/sector types are added to the data tables)
