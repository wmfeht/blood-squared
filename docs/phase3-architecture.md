# Phase 3 Architecture Specification: `blood-squared`

*Full playable `E1M1`: `SOUNDS.RFF` parser (`pkg/formats/sound.blood`), WebAudio 3D SFX & `.ogg` music (`web/audio.js`), actor `SEQ` engine & enemy AI FSMs (`202`, `203`, `205`, `219`, `220`), armor/damage/explosions/pickups, screen flashes & palette tints, and classic Blood ART HUD (`web/hud.js`).*

- **Baseline:** `main` @ `c56b383` (`fix(sim): match NBlood eye height from feet and 1024/2048 walk-run speed`)
- **Branch:** `feat/phase3-arch`
- **Toolchain:** `blood 0.0.19 (#5e13f0cd, store vintage #c0ae8ad1)`, `wasm32-unknown-unknown --emit cdylib`, `clang 23.1.5`, `wasm-ld 23.1.5`
- **Reference:** `/home/wmfeht/dev/NBlood/source/blood/src/` + retail *Blood* v1.21 (`assets/`, gitignored)

> **Line-cap note:** Per [AGENTS.md](../AGENTS.md), Markdown documentation (`*.md`) is exempt from the 1,000-line cap. **Every code file** added or edited in Waves 3a/3b/3c must remain strictly **`< 1,000` lines** (see §7 for the proactive split plan targeting `<= 800` LOC headroom across `pkg/sim` and `web/`).

---

## 1. Executive Summary & Phase 2 Handoff (`main` @ `c56b383`)

Phase 2 delivered full bit-for-bit `XSector`/`XWall`/`XSprite` decoders, `validate_map_crc32`, `QAV`/`SEQ` binary parsers, the pure-Blood generational SoA simulation (`pkg/sim`), Build collision & ROR traversal, `eventq` + `trInit()` + all 6 `E1M1` sector motion types, `kWallGib (511)`, switches (`20`/`21`/`22`), Pitchfork/Flare/Shotgun weapons, `4` new WASM exports (`28` total), split WebGL2/input/play modules, `qav_prog` 2D overlays, and the `30 Hz` `Play E1M1` mode.

### 1.1 Verified Phase 2 Baseline Inventory (`main` @ `c56b383`)

| Path | Lines | Status / Role |
|---|---:|---|
| `pkg/formats/art.blood` | `223` | `TileSet`, `PicAnim`, `decode_picanm`, row-major transpose |
| `pkg/formats/art_tests.blood` | `232` | ART unit tests |
| `pkg/formats/bitreader.blood` | `97` | LSB-first `BitReader` |
| `pkg/formats/bitreader_tests.blood` | `91` | `BitReader` unit tests |
| `pkg/formats/errors.blood` | `11` | `FormatError` enum |
| `pkg/formats/integration_tests.blood` | `198` | Retail `assets/` integration tests |
| `pkg/formats/map.blood` | `591` | `BloodMap`, header, geometry, `db_crypt`, `validate_map_crc32` |
| `pkg/formats/map_tests.blood` | `496` | Map unit tests |
| `pkg/formats/map_xtypes.blood` | `701` | Full `XSector` (480 b), `XWall` (192 b), `XSprite` (448 b) |
| `pkg/formats/package.blood` | `5` | `caps: []`, `test_caps: [.Fs]`, zero `unsafe` |
| `pkg/formats/pal.blood` | `105` | `Palette`, `PaletteSet` (5 palettes, `5,120` B RGBA8) |
| `pkg/formats/pal_tests.blood` | `200` | Palette unit tests |
| `pkg/formats/plu.blood` | `51` | `PluSet` (15 PLUs, `245,760` B) |
| `pkg/formats/plu_tests.blood` | `104` | PLU unit tests |
| `pkg/formats/qav.blood` | `155` | `QAV` parser (134/134 retail lumps) |
| `pkg/formats/qav_tests.blood` | `219` | `QAV` unit tests |
| `pkg/formats/rff.blood` | `243` | `Rff` parser & `crypt_rff` |
| `pkg/formats/rff_tests.blood` | `210` | `RFF` unit tests |
| `pkg/formats/seq.blood` | `134` | `SEQ` parser (396/396 retail lumps, tolerates 8 trailing bytes) |
| `pkg/formats/seq_tests.blood` | `169` | `SEQ` unit tests |
| `pkg/formats/tlu.blood` | `37` | `TransTable` (`65,536` B `TRANS.TLU`) |
| `pkg/formats/tlu_tests.blood` | `88` | `TLU` unit tests |
| `pkg/render2d/fb.blood` | `226` | Phase 0 framebuffer helpers |
| `pkg/render2d/fb_tests.blood` | `222` | Framebuffer tests |
| `pkg/render2d/map2d.blood` | `243` | Top-down 2D vector renderer |
| `pkg/render2d/map2d_tests.blood` | `161` | 2D map tests |
| `pkg/render2d/package.blood` | `4` | `caps: []`, zero `unsafe` |
| `pkg/render2d/tile.blood` | `198` | Tile blitter |
| `pkg/render2d/tile_tests.blood` | `191` | Tile tests |
| `pkg/scene/integration_tests.blood` | `163` | Retail scene integration tests |
| `pkg/scene/package.blood` | `8` | `caps: []`, deps: `[formats]`, zero `unsafe` |
| `pkg/scene/phase2_tests.blood` | `101` | Phase 2 scene dirty/ROR tests |
| `pkg/scene/planes.blood` | `172` | Floor/ceil UV & emission |
| `pkg/scene/ror.blood` | `331` | ROR stack partition & `RorPair` marker XY |
| `pkg/scene/scene.blood` | `452` | `Scene`, `rebuild_dirty`, `full_rebuild_pending` |
| `pkg/scene/scene_tests.blood` | `775` | Scene geometry unit tests |
| `pkg/scene/slope.blood` | `65` | `get_ceil_z_of_slope` / `get_floor_z_of_slope` |
| `pkg/scene/sprites.blood` | `313` | `build_sprite_quads` + `build_sprites_slice` |
| `pkg/scene/triangulate.blood` | `564` | Multi-loop hole-bridging ear clipper |
| `pkg/scene/types.blood` | `251` | `SceneVertex`, `DrawRange`, `RorLinkRecord`, LE writers |
| `pkg/scene/walls.blood` | `363` | Wall quad emission & UVs |
| `pkg/sim/collision.blood` | **`947`** | **Near cap!** `inside`, `update_sector`, `get_z_range`, `clip_move`, `step_player`, ROR `check_link` |
| `pkg/sim/core_tests.blood` | `511` | Sim core, ABA, trigger, and `size_of` tests |
| `pkg/sim/integration_tests.blood` | `329` | Retail `E1M1` sim integration tests |
| `pkg/sim/motion.blood` | **`988`** | **Near cap!** `trInit`, `DragPoint`, `600`/`602`/`614`/`616`/`617`/`604` |
| `pkg/sim/package.blood` | `9` | `caps: []`, deps: `[formats, scene]`, zero `unsafe` |
| `pkg/sim/physics_tests.blood` | `448` | Physics, flare/gib, eye height, walk/run tests |
| `pkg/sim/raycast.blood` | `417` | Portal-walking DDA hitscan & ROR crossing |
| `pkg/sim/triggers.blood` | **`967`** | **Near cap!** `eventq`, `rx` buckets, `Set*State`, switches `20`/`21`/`22`, `kWallGib` |
| `pkg/sim/types.blood` | **`896`** | **Near cap!** IDs, constants, wire structs, `ActorStore`, `Rng`, `SimAssets`, `World` |
| `pkg/sim/weapons.blood` | `684` | Pitchfork/Flare/Shotgun FSMs, `QAV` playback, flare projectile |
| `pkg/sim/world.blood` | `348` | `World.from_map`, `apply_commands`, `sim_tick` |
| `pkg/wasm/exports.blood` | `474` | `Session`, `B2_OK`..`B2_ERR_OVERFLOW (-10)`, 10 Phase 0 exports |
| `pkg/wasm/exports_tests.blood` | `520` | WASM ABI & `Session` tests |
| `pkg/wasm/package.blood` | `12` | `caps: []`, deps: `[formats, render2d, scene, sim]`, `ffi: ["b2_*"]` |
| `pkg/wasm/scene_exports.blood` | `536` | 14 Phase 1 exports |
| `pkg/wasm/sim_exports.blood` | `274` | 4 Phase 2 exports (`b2_sim_reset`, `b2_sim_tick`, `b2_sim_pop_audio`, `b2_qav_quads`) |
| `web/gl_atlas.js` | `364` | Shelf packer, `u_tile_meta`, `picanm`, `PLU`/`PAL`/`TRANS` |
| `web/gl_qav.js` | `136` | `qav_prog` 2D weapon overlay renderer |
| `web/gl_renderer.js` | `550` | WebGL2 FBO, world/sky/ROR passes, `syncDirtyScene` |
| `web/gl_shaders.js` | `345` | `MAIN_*`, `SKY_*`, `MASK_*`, `DEPTH_CLEAR_*`, `QAV_*` GLSL ES 3.00 |
| `web/host.js` | **`908`** | **Near cap!** App state, mode tabs, asset/IDB orchestration, UI |
| `web/idb.js` | `96` | IndexedDB persistence |
| `web/input.js` | `258` | Pointer Lock, mouse remainder accumulator, keyboard buffers |
| `web/play_loop.js` | `188` | `30 Hz` accumulator loop & numeric HUD |
| `web/wasm_client.js` | **`792`** | **Near cap!** WASM loader, `memory.grow`-safe buffers, 28 `b2_*` wrappers |
| `web/e2e_wasm_test.mjs` | `583` | Node E2E suite |
| `web/index.html` | `395` | Shell UI & sidebar panels |
| `web/styles.css` | `836` | App CSS |
| **Total** | **`22,974`** | |

**Verified Baseline Metrics (`main` @ `c56b383`):**
- **Exported `b2_*` functions:** **`28`** (`10` Phase 0 + `14` Phase 1 + `4` Phase 2), plus `3` runtime exports (`memory`, `blood_alloc`, `blood_free`), **`0` imports**.
- **`web/blood2.wasm` size (`mise run wasm`):** **`297,783` bytes raw**, **`111,610` bytes gzipped** (`44.6%` of the `250 KB` Phase 3 gzipped ceiling).
- **Native test suite (`mise run test`):** **`106 / 106` passed**, `0` failed, `0` skipped, `0` refused.

**Post-Wave-2c `c56b383` Physics Fix:**
- Corrected player eye/weapon/height constants to measure from **feet Z** (`player.z`) matching NBlood's Caleb `SEQ` (`12032` stand, `12041` swim, `12042` crouch) sprite extents: `PLAYER_HEIGHT_STAND = 0x4000`, `PLAYER_HEIGHT_CROUCH = 0x1a04`, `EYE_ABOVE_STAND = 0x38b0`, `EYE_ABOVE_SWIM = 0x2fc0`, `EYE_ABOVE_CROUCH = 0x154c`, `WPN_ABOVE_STAND = 0x34b0`, `WPN_ABOVE_SWIM = 0x2bc0`, `WPN_ABOVE_CROUCH = 0x134c`.
- Aligned movement acceleration and damping with NBlood: `keyMove = (1 + run) << 10` (`1024` walk / `2048` run, `controls.cpp:467`), `actAirDrag` (`5376` water / `128` air, `actor.cpp:5896-5899`), and `gDudeDrag = 0x2a00` ground friction with `< 0x1000` dead-stop (`actor.cpp:2359, 4923-4929`).

**Three Non-Blocking Hardening Items Carried Forward from Wave 2c R2 (address in Wave 3c):**
1. `web/play_loop.js:81` ignores the return value of `glr.refreshSceneBuffers(wasm)` inside `startSession()` — check `< 0`, deactivate play mode, and surface `onError`.
2. `web/play_loop.js:90-94` leaves `lastHud` populated (or un-rendered) if the initial `wasm.simTick` fails — explicitly clear `lastHud = null` and call `renderHud()` on failure.
3. `web/e2e_wasm_test.mjs` does not yet assert `startVert + countVert <= passVertCount` on partial `dirty_ranges` triples — add bounds checks when extending E2E in Wave 3c.

### 1.2 Phase 3 Scope vs. Post-Phase 3 Deferrals

| Included in Phase 3 (Waves 3a + 3b → 3c) | Deferred Past Phase 3 |
|---|---|
| `pkg/formats/sound.blood`: `SOUNDS.RFF` `SFX` + `RAW` PCM parser (`caps: []`, zero `unsafe`) | `KVX` voxel models (`64` lumps in `BLOOD.RFF`) |
| `3` new WASM exports: `b2_load_sounds_rff`, `b2_sfx_pcm_len`, `b2_sfx_pcm` (`31` total) | `.SMK` Smacker cutscenes (`movie/`) |
| `web/audio.js`: `AudioContext`, `PannerNode` 3D SFX, voice/channel mgmt, loop points, `.ogg` music | Multiplayer / netcode / Bloodbath / CTF |
| Actor `SEQ` playback engine (`131` retail `SEQ` lumps) + `SimAssets` expansion | Savegames, `.DEM` demo playback |
| Enemy AI FSMs for all 5 `E1M1` dudes (`202`, `203`, `205`, `219`, `220`) + burning (`240`, `241`) + `lS`/`lB`/`lC`/`lSkill` spawn filtering + key drops (`544`/`546`) | Remaining weapons (Tommygun `42`, Napalm `46`, TNT/Prox/Remote, Voodoo, Tesla, Leech) & `E1M2..E4M9` / *Cryptic Passage* |
| Exact NBlood 3-pool `armorData[5]` absorption, full `E1M1` pickups, `explodeInfo` / `actExplodeSprite` chains (`400`, `408`, `416`, `417`, `459`) | MIDI/OPL music playback (`CBLOOD*.MID`, `GMTIMBRE.TMB`) |
| Screen flashes (`pain`/`pickup`/`blind`/`choke`) + palette tinting (`PAL[0..4]`) via extended `80`-byte `HudSnapshot` | Full pack-item activation UI (Doctor's Bag active heal, Crystal Ball, Beast Vision shader) |
| Classic Blood ART status bar HUD (`web/hud.js`) using verified `TILES*.ART` tiles | Authentic `TRANS.TLU` index-blended translucency pass |

---

## 2. Wave 3a — `pkg/formats/sound.blood` (`SOUNDS.RFF` `SFX` / `RAW` Parser)

### 2.1 Complete Retail `assets/SOUNDS.RFF` Scan

Scanned directly from `/home/wmfeht/dev/blood-squared-worktrees/phase3-arch/assets/SOUNDS.RFF`:

- **File size:** **`28,552,775` bytes** (`27.23 MiB`)
- **Header:** `RFF\x1a`, `version = 0x0301` (encrypted directory), `dict_offset = 28,468,919`, `file_num = 1,747`

| Extension | Count | Flags Histogram | Notes |
|---|---:|---|---|
| `SFX` | **`941`** | `0x01`: `941` | **Unencrypted!** IDs `1..11001`, zero duplicate IDs |
| `RAW` | **`790`** | `0x10`: `790` | **Encrypted (first `256` B via `crypt_rff`)!** Sizes `682..319,408` B (total **`27,741,401` B**), zero duplicate names |
| `MID` | `12` | `0x01`: `12` | `CBLOOD1..10.MID`, `PESTIS.MID`, `UNHOLY.MID` (ignored in Phase 3) |
| `WAV` | `2` | `0x11`: `2` | `LOGO.WAV` (`id=300`, `265,507` B), `GT.WAV` (`id=301`, `296,364` B) |
| `TXT` | `1` | `0x01`: `1` | `COPYRITE.TXT` (`71` B) |
| `TMB` | `1` | `0x10`: `1` | `GMTIMBRE.TMB` (`3,328` B) |
| **Total** | **`1,747`** | | |

### 2.2 Exact `SFX` Struct Layout & Retail Histograms

Verified against `/home/wmfeht/dev/NBlood/source/blood/src/sound.h:33-41`:

| Offset | Size | Type | NBlood Field | Verified Retail Distribution (`941` `SFX` lumps) |
|---:|---:|---|---|---|
| `0` | `4` | `i32` | `relVol` | Range **`10..350`** (**NOT clamped to `0..255`!** Treat as percentage/multiplier relative to base volume — see §6.2) |
| `4` | `4` | `i32` | `pitch` | `11` unique Q16 values, range `16384..131072` (`65536` = `1.0×` occurs `883` times; `57344`: `26`, `98304`: `12`, `32768`: `6`, `86016`: `3`) |
| `8` | `4` | `i32` | `pitchRange` | `{ 0: 825, 4096: 109, 8192: 7 }` (random Q16 pitch jitter half-range) |
| `12` | `4` | `i32` | `format` | **`{ 1: 629, 5: 312 }`** (only two formats exist in retail `SOUNDS.RFF`) |
| `16` | `4` | `i32` | `loopStart` | **`-1`: `910`** (one-shot), **`0`: `23`**, positive offsets **`8`** (`4457, 6503, 7400, 7502, 7546, 7883, 8069, 17067` — 1 each; `31` looping total) |
| `20` | `1..10` | `[u8]` | `rawName[9]` | Lump size histogram: `{ 21: 2, 22: 15, 23: 55, 24: 3, 25: 247, 26: 96, 27: 77, 28: 129, 29: 316, 30: 1 }` |

**`rawName` empirical findings:**
- **`0` lumps** lack a NUL terminator.
- **`0` lumps** contain trailing garbage after the first NUL byte.
- **`1` lump exceeds 8 characters before NUL:** **`SFX 2202` (`PODSQUIS`)** is **`30` bytes** with `rawName = b"podsquish\x00"` (9 chars!). Lookup MUST cap at **`min(first_nul, 8)` bytes** matching NBlood's RFF 8-byte directory entry limit (note: `PODSQUIS` still misses because the actual RAW name doesn't exist — see below).

### 2.3 Dangling / Missing `RAW` References & Unreferenced `RAW` Lumps

Cross-referencing all `941` `SFX` lumps against all `790` `RAW` lumps reveals **`14` dangling `SFX → RAW` references** (retail Blood bugs — parser and WASM lookup **must return `FormatError.NotFound` / `B2_ERR_NOT_FOUND (-5)` cleanly, never panic!**):

| `SFX` ID | `SFX` Name | Truncated `rawName` | Size | Raw Bytes | Note |
|---:|---|---|---:|---|---|
| `23` | `AMB23` | `AMB23` | `26` | `b"amb23\x00"` | Missing RAW |
| `108` | `QBASESEC` | `QBASESEC` | `29` | `b"qbasesec\x00"` | Unused/missing |
| `109` | `QDDOR1` | `QDDOOR1` | `28` | `b"qddoor1\x00"` | Unused/missing |
| `154` | `QAIRDOR2` | `QAIRDOR2` | `29` | `b"qairdor2\x00"` | Unused/missing |
| `204` | `QMEDTRY` | `QMEDTRY` | `28` | `b"qmedtry\x00"` | Unused/missing |
| `205` | `QMEDUSE` | `QMEDUSE` | `28` | `b"qmeduse\x00"` | Unused/missing |
| `264` | `QFL_HUM1` | `QFL_HUM1` | `29` | `b"qfl_hum1\x00"` | Unused/missing |
| `800` | `FFNIL1` | `""` | `21` | `b"\x00"` | Empty name (silent) |
| `801` | `FFNIL2` | `""` | `21` | `b"\x00"` | Empty name (silent) |
| `1301` | `CERBROAM` | `CERSPOT` | `28` | `b"cerspot\x00"` | Typo (unreferenced `CERBSPOT` exists) |
| `2202` | `PODSQUIS` | `PODSQUIS` | `30` | `b"podsquish\x00"` | 9-char `rawName` + missing RAW |
| `4023` | `TCLTGLO3` | `2008` | `25` | `b"2008\x00"` | Missing RAW |
| `4024` | `TCLTGLO4` | `2002` | `25` | `b"2002\x00"` | Missing RAW |
| `7009` | `ISCREAM3` | `ISCREAM3` | `29` | `b"iscream3\x00"` | Missing RAW |

**`3` unreferenced `RAW` lumps:** `ALIVE`, `CERBSPOT`, `SHTSHL2`.

### 2.4 Sample Rate Mapping, PCM Formula & Retail `.ogg` Music

- **`snd_get_rate(format: i32) -> u32`** (verified `NBlood/source/blood/src/sound.cpp:54-77`):
  - `format in 0..=4` → **`11025`** Hz
  - `format in 5..=8` → **`22050`** Hz
  - `format in 9..=12` → **`44100`** Hz
  - Negative or `>= 13` → **`11025`** Hz
- **Unsigned 8-bit mono PCM → WebAudio `Float32Array` `[-1, 1]`:**
  ```js
  float32[i] = (rawBytes[i] - 128) / 128.0;
  ```
- **Retail `.ogg` music files verified on disk:** Both `assets/` (`DOS/C/BLOOD/`) and Steam root (`/home/wmfeht/.local/share/Steam/steamapps/common/Blood/`) contain **`8` OGG tracks:** `blood02.ogg` through `blood09.ogg` (`2.0M..6.5M` each). (`blood01.ogg` does not exist; `E1M1` uses `blood02.ogg` or user-selected track via optional file picker/drop.)

### 2.5 Exact `pkg/formats/sound.blood` API (`caps: []`, zero `unsafe`)

```blood
namespace formats

@derive(Copy, Eq)
pub struct SfxHeader {
    pub rel_vol: i32,
    pub pitch: i32,
    pub pitch_range: i32,
    pub format: i32,
    pub loop_start: i32,
    pub raw_name: [u8; 8],
    pub raw_name_len: u8,
}

pub fn snd_get_rate(format: i32) -> u32

pub struct SoundBank {
    rff: Rff,
}

pub fn SoundBank.parse(data: [u8]) -> SoundBank fails { FormatError }
pub fn SoundBank.lump_count(b: SoundBank) -> u64
pub fn SoundBank.read_sfx_header(b: SoundBank, sfx_id: i32) -> SfxHeader fails { FormatError }
pub fn SoundBank.read_sfx_pcm(b: SoundBank, sfx_id: i32) -> (SfxHeader, Vec<u8>) fails { FormatError }
```

- `SoundBank.parse` validates the `RFF` container via `Rff.parse(data)`.
- `read_sfx_header`: looks up `(sfx_id, "SFX")`, requires `len >= 20`, reads 5 LE `i32`s (`rel_vol`, `pitch`, `pitch_range`, `format`, `loop_start`), copies up to `min(first_nul, 8)` ASCII bytes from `buf[20..]` into `raw_name`.
- `read_sfx_pcm`: calls `read_sfx_header`, returns `FormatError.NotFound` if `raw_name_len == 0`, looks up `(raw_name, "RAW")` case-insensitively (decrypting first 256 B via `Rff.read_by_name`), returns `(hdr, pcm)`. Zero allocations beyond the returned lump buffer.
  - **`raw_name` → `str` lookup note:** `Rff.read_by_name(name: str, ext: str)` accepts `str`, not `[u8]`. Convert `raw_name[0..raw_name_len]` using `std.bytes.Bytes.new()` + `push_bytes` + `to_str_ascii()` (returning `FormatError.Corrupt` on non-ASCII bytes, matching `pkg/wasm/exports.blood:354-361`), avoiding any change to `pkg/formats/rff.blood`. (Alternatively, adding a byte-slice `Rff.read_by_name_bytes(name: [u8], ext: str)` avoids the temp `Bytes` allocation; if chosen, add `pkg/formats/rff.blood` to Wave 3a's file ownership list.)

---

## 3. Verified Retail `E1M1.MAP` Cast, Pickups, Traps & Breakables Catalog

Parsed directly from retail `BLOOD.RFF` → `E1M1.MAP` (`111,431` B, `ver=0x0700`, `rev=4597`, `559` sprites, `451` `XSPRITE`, CRC32 `0x76937196`).

### 3.1 Enemies (`46` Total — ALL `statnum == 6`, ZERO `statnum == 7`)

**CRITICAL EMPIRICAL FINDINGS:**
- **ALL `46` enemies** have `health = 0`, `deaf = 0`, `guard = 0`, `ambush = 0`, `flag4 = 0`, `tx = 0`, `rx = 0`, `cmd = 0`, `respawn = 0` on disk. Runtime HP is always seeded from `dudeInfo[type - 200].startHealth << 4`.
- **`lS`/`lB`/`lC`/`lSkill` spawn filtering is MANDATORY (`blood.cpp:695-705`):** It runs on **ALL sprites with `statnum < kMaxStatus && extra > 0`** (not just enemies!). Without it, **both** Coop and Single-Player cultists and weapons spawn stacked on top of each other (`spr=390` + `spr=544`, `spr=402` + `spr=546`, `spr=10` + `spr=389`), duplicating enemies and breaking key logic!
  - Exclusion rule (skip/remove if true): `(l_skill & (1 << skill)) != 0 || (is_sp && l_s) || (is_bb && l_b) || (is_coop && l_c) || (is_teams && l_t)`.
  - **CRITICAL 1:1 sprite-index invariant:** Always **preserve 1:1 `ActorStore` index == `.MAP` sprite index** by populating every map sprite first and then calling `actors.despawn(id)` on filtered sprites (mirroring `DeleteSprite(i)` at `blood.cpp:702`), **never** compacting/skipping during push! This keeps `rx_buckets`, `motion.base_sprite_*`, teleport marker `543`, exit switch `537`, and all existing `integration_tests.blood` indices valid.
  - Default Phase 3 game mode: Single Player, **skill `2` (`Lightly Broiled`)** (`0`=Still Kicking, `1`=Pink on the Inside, `2`=Lightly Broiled, `3`=Well Done, `4`=Extra Crispy; `1 << 2 = 4`). Note `spr=202` (`219` Bat) has `lSk=15` (`0b01111`), so it **only spawns on Extra Crispy (skill `4`)**!

| `lotag` | Count | NBlood Name | `spr` IDs & Key Details (`(x, y, z)`, `sec`, `ang`, `pic`, `rep`, `lSBC`, `lSk`, `key`/`drop`) |
|---:|---:|---|---|
| `202` | **`12`** | `kDudeCultistShotgun` | `pic=2825`, `cs=0x0180`, `rep=(40,40)`<br>`spr=390` `sec=145` `(14208,48320,18144)` `ang=1864` **`lSBC=110`** (Coop only!)<br>`spr=544` `sec=145` `(14208,48320,18144)` `ang=1864` **`lSBC=011 key=1`** (SP Skull Key drop!)<br>`spr=402` `sec=82` `(12672,30464,-20768)` `ang=1024` **`lSBC=110`** (Coop only!)<br>`spr=546` `sec=82` `(12672,30464,-20768)` `ang=1024` **`lSBC=011 key=4`** (SP Dagger Key drop!)<br>`spr=401` `sec=122` `(9984,23040,14048)` `ang=-512` `lSBC=010 drop=109` (Life Essence drop!)<br>`spr=397` `sec=123` `(16128,28416,-10528)` `ang=1214` `lSk=3`<br>`spr=398` `sec=58` `(4864,27648,-18720)` `ang=69` `lSk=7`<br>`spr=399` `sec=58` `(6144,21760,-18720)` `ang=184` `lSk=1`<br>`spr=400` `sec=122` `(11520,23040,14048)` `ang=-512` `lSk=7`<br>`spr=403` `sec=111` `(6656,12544,-3360)` `ang=313` `lSk=0`<br>`spr=404` `sec=111` `(9984,13952,-3360)` `ang=947` `lSk=3`<br>`spr=540` `sec=65` `(9728,37632,20192)` `ang=631` `lSk=7` |
| `203` | **`7`** | `kDudeZombieAxeNormal` | `pic=1170`, `cs=0x0180`, `rep=(40,40)`<br>`spr=212` `sec=96` `(22272,25088,-4736)` `ang=1020` `lSk=1`<br>`spr=213` `sec=98` `(18688,25088,-4736)` `ang=36` `lSk=1`<br>`spr=217` `sec=59` `(16512,37760,-23168)` `ang=1541` `lSk=0`<br>`spr=223` `sec=120` `(2944,32000,-23168)` `ang=428` `lSk=15`<br>`spr=224` `sec=120` `(4096,30720,-23168)` `ang=428` `lSk=3`<br>`spr=395` `sec=54` `(7680,30208,15744)` `ang=2027` `lSk=0`<br>`spr=396` `sec=54` `(13824,30208,15744)` `ang=1013` `lSk=0` |
| `205` | **`9`** | `kDudeZombieAxeBuried` | `pic=3054`, `cs=0x0180`, `rep=(40,40)`<br>`spr=200` `sec=21` `(-2048,44800,-22048)` `ang=1536` **`drop=109`**<br>`spr=201` `sec=20` `(-256,44928,-22048)` `ang=1536` `lSk=7`<br>`spr=226` `sec=65` `(17152,41344,18912)` `ang=1036` **`drop=109`**<br>`spr=227` `sec=65` `(19200,41344,18912)` `ang=1036` `lSk=3`<br>`spr=228` `sec=65` `(19328,43520,18912)` `ang=1036` `lSk=7`<br>`spr=229` `sec=65` `(17024,45440,18912)` `ang=1036` `lSk=7`<br>`spr=232` `sec=65` `(15616,40192,18912)` `ang=496` `lSk=3`<br>`spr=243` `sec=16` `(2048,46976,12768)` `ang=2560` `lSk=7`<br>`spr=381` `sec=113` `(8704,18688,-23072)` `ang=1508` `lSk=0` |
| `219` | **`1`** | `kDudeBat` | `pic=1948`, `cs=0x0180`, `rep=(32,32)`<br>`spr=202` `sec=133` `(-2048,36480,-33024)` `ang=1536` **`lSk=15`** (skill 4 only!) |
| `220` | **`17`** | `kDudeRat` | `pic=1745`, `cs=0x0180`, `rep=(24,24)`<br>`sec=57`: `spr=203..211` (`9` rats, `lSk`: `0,15,3,0,0,1,7,0,1`)<br>`sec=82`: `spr=218..222` (`5` rats, `lSk`: `7,0,15,1,3`)<br>`sec=134`: `spr=373..375` (`3` rats, `lSk`: `0,0,0`) |

### 3.2 Pickups / Items (`71` Total — ALL `statnum == 3`)

| Category | `lotag` | Qty | `pic` | NBlood Name | Notable `spr` / Flags |
|---|---:|---:|---:|---|---|
| Weapons | `41` | `2` | `559` | `kItemWeaponSawedoff` | `spr=10` (`lS lC`), `spr=107` (`lS lC`) — BB-only! |
| Weapons | `42` | `2` | `558` | `kItemWeaponTommygun` | `spr=89, 533` (`lS lC`) — BB-only! |
| Weapons | `43` | `2` | `524` | `kItemWeaponFlarePistol` | `spr=9` (`lS lC`), `spr=389` (`lB`, **SP!** overlaps `spr=10`!) |
| Weapons | `46` | `2` | `526` | `kItemWeaponNapalmLauncher` | `spr=8` (`lS lC`), `spr=531` (SP secret `sec=154`) |
| Ammo | `60` | `6` | `618` | `kItemAmmoSprayCan` | `spr=551..556` (`lS lC`) |
| Ammo | `62` | `8` | `589` | `kItemAmmoTNTBundle` | `spr=12,15,16,19` (`lS lC`), `230,231` (SP), `485,536` (`lB`) |
| Ammo | `63` | `4` | `809` | `kItemAmmoTNTBox` | `spr=233,387` (SP), `353,535` (`lS lC`) |
| Ammo | `64` | `2` | `811` | `kItemAmmoProxBombBundle` | `spr=549,550` (`lS lC`) |
| Ammo | `65` | `4` | `810` | `kItemAmmoRemoteBombBundle` | `spr=13,14,17,18` (`lS lC`) |
| Ammo | `68` | `5` | `812` | `kItemAmmoSawedoffBox` | `spr=11,236,284,285,288` (`lS lC` — in SP, shells come from cultist drops!) |
| Ammo | `70` | `1` | `525` | `kItemAmmoVoodooDoll` | `spr=548` (`lS lC`) |
| Ammo | `72` | `5` | `817` | `kItemAmmoTommygunDrum` | `spr=106,286,287,352,534` (`lS lC`) |
| Ammo | `76` | `7` | `816` | `kItemAmmoFlares` | `spr=20,21,267` (SP), `90,92` (`lS lC`), **`spr=91` & `spr=388` (`tx=2/cmd=64 pickup=1` secret!)** |
| Ammo | `79` | `4` | `801` | `kItemAmmoGasolineCan` | `spr=269..272` (`lS lC`) |
| Keys | `100` | `1` | `2552` | `kItemKeySkull` | **`spr=545` `sec=145` `lS lB rsp=3`** (Coop-only; SP gets Skull Key from cultist `spr=544`!) |
| Keys | `103` | `1` | `2555` | `kItemKeyDagger` | **`spr=547` `sec=80` `lS lB rsp=3`** (Coop-only; SP gets Dagger Key from cultist `spr=546`!) |
| Health | `107` | `1` | `519` | `kItemHealthDoctorBag` | `spr=23` `sec=131` (SP) |
| Health | `109` | `4` | `2169` | `kItemHealthLifeEssense` | `spr=108,109,234,235` (`lS lC`; SP gets from enemy `drop=109` on `401, 200, 226`!) |
| Health | `110` | `1` | `2433` | `kItemHealthLifeSeed` | `spr=239` `sec=88` (SP secret!) |
| Powerups | `117` | `1` | `829` | `kItemTwoGuns` | `spr=31` `sec=148` (SP) |
| Powerups | `121` | `1` | `760` | `kItemCrystalBall` | `spr=162` `sec=118` (`lS lC`, MP-only in vanilla `player.cpp:1268`) |
| Powerups | `125` | `1` | `839` | `kItemBeastVision` | **`spr=331` `sec=130` `cs=0x0282` (`tx=2/cmd=64 pickup=1` secret!)** |
| Armor | `141` | `2` | `2586` | `kItemArmorBody` | `spr=225` `sec=12`, `spr=316` `sec=128` (SP) |
| Armor | `142` | `1` | `2578` | `kItemArmorFire` | `spr=376` `sec=134` (SP) |
| Armor | `144` | `1` | `2594` | `kItemArmorSuper` | `spr=22` `sec=58` (`lS lC`) |
| Team | `145` | `1` | `753` | `kItemFlagABase` | `spr=558` `rx=80` `lS lB lC` (Teams only) |
| Team | `146` | `1` | `753` | `kItemFlagBBase` | `spr=557` `rx=81` `lS lB lC` (Teams only) |

> **SP realization:** In true Single-Player `E1M1`, the Skull Key (`100`) and Dagger Key (`103`) are **ONLY obtainable by killing cultists `spr=544` and `spr=546`!** Implementing enemy `lS`/`lB`/`lC`/`lSkill` filtering **and** `key > 0` / `dropMsg > 0` drops is strictly required to finish `E1M1` authentically! (Phase 2's standalone key test behavior relied on skipping `lS`.)

### 3.3 Explosive, Breakable, Gib & Trap Props (`183` Total)

| `lotag` | `stat` | Count | NBlood Name | Exact `E1M1` Details |
|---:|---:|---:|---|---|
| `400` | `4` | **`2`** | `kThingTNTBarrel` | `spr=81` `sec=59` `(12416,36800,-18176)` `pic=907` `cs=0x0181`; `spr=88` `sec=120` `(2944,34816,-18176)` `pic=907` `cs=0x0181` (`hp=0` on disk → seed from `thingInfo[0].startHealth << 4 = 25 << 4 = 400`) |
| `408` | `4` | **`4`** | `kThingWallCrack` | `spr=79` (`tx=108`), `spr=80` (`tx=109`), `spr=87` (`tx=111`), `spr=410` (`tx=110`) — all `pic=1127`, `cs=0x80d0`, `cmd=1` (triggered by explosions → open secret wall sectors `25, 24, 64, 93` and fire `459` Exploders!) |
| `412` | `4` | **`3`** | `kThingFlammableTree` | `spr=95, 100, 102` `sec=65` `pic=542` `cs=0x0181` `d=(0,0,0,315)` |
| `416` | `4` | **`129`** | `kThingObjectGib` | `71` invisible (`pic=0`: `rx=114,127..131,144,147` switch relays + `d=(6,0,0,511)` / `d=(15,0,0,0)` glass/wood breakables); `6` locked (`spr=406..409,411,512`, `pic=802`, `rx=160..162`, `lk=1`); **`spr=500`** (`sec=87`, `pic=658`, `v/i/p=1/1/0`, `tx=134`, `cmd=1` → opens `sec=151` & fires `spr=501`!) |
| `417` | `4` | **`30`** | `kThingObjectExplode` | `pic=128` (`5`), `316` (`2`), `1067` (`7`), `1068` (`1`), `1066` (`1`), `964` (`2`), `703` (`2`), `540/543/607/608/633/678/974/1719/1726/485` (`1` each) — destructible crates/urns/lights/jars |
| `459` | **`11`** | **`15`** | `kTrapExploder` | **`statnum = 11` (`kStatTraps`), NOT `4`!** `pic=908`: `spr=82..86, 142..147` (`rx=108`), `spr=172..174` (`rx=111`), `spr=501` (`rx=134`, `cs=0x8080`) |

---

## 4. Wave 3b — Actor `SEQ` Engine & Enemy AI FSMs (`pkg/sim`)

### 4.1 Exact `dudeInfo[]` Table (`NBlood/source/blood/src/dude.cpp`)

Field order matches `struct DUDEINFO` in `dude.h:26-53`. `startDamage[0..6]` order matches `DAMAGE_TYPE` (`actor.h:31-40`): `[0:Fall, 1:Burn, 2:Bullet, 3:Explode, 4:Drown, 5:Spirit, 6:Tesla]` (`256 = 1.0×`).

| Type | Name | `seqStartID` | `startHP` | `mass` | `clip` | `eyeH` | `aimH` | `hearD` | `seeD` | `periph` | `fleeHP` | `hinder` | `fwdSpd` | `sideSpd` | `backSpd` | `angSpd` | `nGibType` | `startDamage[0..6]` |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| `202` | Cultist Shotgun | `11520` | `40` | `70` | `48` | `41` | `20` | `10240` | `51200` | `512` | `10` | `5` | `34952` | `34952` | `13981` | `256` | `[15,-1,-1]` | `[256,256,128,256,256,256,192]` |
| `203` | Zombie Axe | `4352` | `60` | `70` | `48` | `46` | `20` | `10240` | `51200` | `512` | `10` | `15` | `58254` | `46603` | `34952` | `384` | `[15,-1,-1]` | `[256,256,112,256,256,256,160]` |
| `205` | Zombie Buried | `4352` | `60` | `70` | `48` | `46` | `20` | `5120` | `0` | `341` | `10` | `15` | `58254` | `46603` | `34952` | `384` | `[15,-1,-1]` | `[256,256,112,256,256,256,256]` |
| `219` | Bat | `7680` | `10` | `5` | `32` | `2` | `0` | `10240` | `25600` | `512` | `10` | `10` | `23301` | `23301` | `13981` | `384` | `[7,-1,-1]` | `[256,256,256,256,256,64,256]` |
| `220` | Rat | `7936` | `10` | `5` | `32` | `3` | `0` | `12800` | `51200` | `512` | `10` | `10` | `58254` | `46603` | `34952` | `384` | `[7,-1,-1]` | `[256,256,256,256,256,128,256]` |
| `240` | Burning Cultist | `4096` | `30` | `70` | `48` | `41` | `20` | `10240` | `51200` | `341` | `100` | `100` | `46603` | `34952` | `13981` | `160` | `[7,5,-1]` | `[256,256,256,256,256,256,256]` |
| `241` | Burning Zombie | `4352` | `12` | `70` | `48` | `46` | `20` | `10240` | `51200` | `341` | `10` | `15` | `58254` | `46603` | `34952` | `160` | `[7,5,-1]` | `[256,256,256,256,256,256,256]` |

*(Note: `meleeDist = 0` and `alertChance = 32768` for all 7 entries; `lockOut = 1` for `202/203/205`, `0` for `219/220/240/241`; `changeTarget = 256` (`0` for `240`), `changeTargetKin = 16` (`0` for `240/241`).)*

### 4.2 Verified `BLOOD.RFF` `SEQ` Table & `SimAssets` Expansion

All **`131` `SEQ` lumps** (`13,144` raw bytes, `~1,381` frames total) across these 7 ranges exist in retail `BLOOD.RFF`:

| Range | Lump Count | Key `SEQ` Offsets (`id`: `NAME` `nf` `tpf` `fl` `trig=[]`) |
|---|---:|---|
| `0..49` (FX/Explosions/Props) | `22` present | `3`: `EXPLC1` (`13`f, `tpf=8`, `fl=2`), `4`: `EXPLC2` (`14`f, `tpf=8`), `5`: `EXPLF1` (`11`f, `tpf=12`), `9`: `EXPLF2` (`11`f, `tpf=12`), `10`: `BARREL` (`7`f), `12`: `FLOLITE` (`41`f), `13`: `GLASS` (`4`f), `21`: `METGRAT1` (`1`f), `25/26`: `TREEFIR1/2` (`10/9`f, `trig=[9]/[8]`), `48`: `FSMOKE` (`10`f), `49`: `SQUIB1` (`5`f) |
| `4096..4113` (`240` Burning Cultist) | `18` | `+0` `CULT1I1`(1f), `+1` `CULT1D1`(83f, `t=[6]`), `+2` `CULT1D2`(7f, `t=[6]`), `+3` `CULT1D3`(6f, loop), `+4` `CULT1E1`(20f), `+5` `CULT1R1`(2f), `+6` `CULT1A1`(2f, `t=[0,1]`), `+9` `CULT1M1`(6f, loop), `+15` `CULT1D3B`(56f), `+16` `CULT1D4`(7f, `t=[6]`) |
| `4352..4366` (`203`/`205`/`241` Zombie) | `15` | `+0` `ZOMB1I1`(1f), `+1` `ZOMB1D1`(5f, `t=[4]`), `+2` `ZOMB1D2`(8f, `t=[7]`), `+3` `ZOMB1D3`(6f, loop), `+4` `ZOMB1E1`(17f), `+5` `ZOMB1R1`(2f), `+6` `ZOMB1A1`(6f, **`t=[3]`**), `+7` `ZOMB1D4`(35f, `t=[34]`), `+8` `ZOMB1M1`(6f, loop), `+9` `ZOMB1M2`(10f), `+11` `ZOMB1UP`(7f, **`t=[3]`**), `+12` `ZOMB1I2`(1f buried), `+13` `ZOMB1D3B`(56f), `+14` `ZOMB1D5`(10f, `t=[9]`) |
| `7680..7687` (`219` Bat) | `6` | `+0` `BAT1I1`(2f), `+1` `BAT1D1`(5f), `+2` `BAT1D1`(5f), `+3` `BAT1D3`(18f, `t=[17]`), `+6` `BAT1M1`(5f, loop), `+7` `BAT1A1`(5f, **`t=[4]`**) |
| `7936..7943` (`220` Rat) | `6` | `+0` `RAT1I1`(1f), `+1` `RAT1D1`(6f, `t=[5]`), `+2` `RAT1D1`(6f, `t=[5]`), `+3` `RAT1D3`(117f, `t=[0]`), `+6` `RAT1A1`(1f, **`t=[0]`**), `+7` `RAT1M1`(4f, loop) |
| `11520..11537` (`202` Shotgun Cultist) | `17` | `+0` `CULT2I1`(1f), `+1` `CULT2D1`(83f, `t=[6]`), `+2` `CULT2D2`(7f, `t=[6]`), `+3` `CULT2D3`(6f, loop), `+4` `CULT2E1`(20f), `+5` `CULT2R1`(2f), `+6` `CULT2A1`(2f, `snd=4`, **`t=[0]`**), `+7` `CULT2A2`(6f, `t=[4]`), `+9` `CULT2M1`(6f, loop), `+16` `CULT2D4`(7f, `t=[6]`) |
| `12032..12050` (Caleb Player ref) | `19` | Reference only (loaded if needed for player third-person/debug) |

**`SimAssets` Expansion:** Store `seqs: Vec<formats.Seq>` + compact `seq_lookup` (sorted `Vec<SeqEntry { id: i16, idx: u16 }>` or direct sparse table for `0..49`, plus base-offset arrays for `4096`, `4352`, `7680`, `7936`, `11520` — O(1) lookup, `~15 KB` total memory, zero heap churn per tick). Ignore missing IDs within sparse ranges (`4352..4366`, `7680..7687`, `7936..7943`, `11520..11537`).

**`enum` + `match` `SEQ` Callback Dispatch (no function pointers!):**
```blood
@derive(Copy, Eq)
pub enum SeqCallback {
    None,
    CultistShot,
    ZombieHack,
    ZombieStand,
    BatBite,
    RatBite,
    DudeToGib,
    TreeToGib,
}
```
When `seq_frame.trigger` is true on a frame transition inside `step_seq_actors`, push `WorldCmd.SeqTrigger { target: SpriteId, cb: SeqCallback }` handled by a single `match cb` in `seq_runtime.blood`.

### 4.3 Exact `AiState` FSMs (`aicult.cpp`, `aizomba.cpp`, `aibat.cpp`, `airat.cpp`, `ai.cpp`)

Replace NBlood's `AISTATE*` function pointers with flat `enum AiState` stored per actor in `ActorStore`, adding these new SoA fields alongside existing `target`/`target_z`/`goal_ang`:
- `ai_state: Vec<AiState>`, `ai_timer: Vec<u16>`, `seq_cb: Vec<SeqCallback>`
- `target_x: Vec<i32>`, `target_y: Vec<i32>` (for hearing/goto target positions; `target_z` already exists)
- `medium: Vec<u8>`, `dodge_dir: Vec<i8>`, `dude_slope: Vec<i32>`, `init_type: Vec<i16>` (for burn/water checks, dodge steering, aim slope, and reset/respawn tracking)
- `burn_time: Vec<u16>`, `burn_source: Vec<SpriteId>`

- **Sight & Hearing (`aiThinkTarget`, `ai.cpp:1273-1310`):**
  - Check `Chance(alertChance)` (`32768 = 50%`), player alive & not invisible.
  - Horizontal distance `nDist = approxDist(dx, dy)`. Reject if `nDist > seeDist && nDist > hearDist`.
  - **`cansee` runs BEFORE both sight-cone and `hearDist` checks** (reuses `raycast_world` wall/slope check without hitting sprites — requires adding a `skip_sprites: bool` parameter or geometry-only helper in `pkg/sim/raycast.blood`, since current `raycast_world` always tests sprites!).
  - *NBlood quirk:* `aiThinkTarget` itself does **NOT** check `dudeDeaf`/`dudeGuard`/`dudeAmbush` (those flags are handled by callers/activation paths; `E1M1` has `0` dudes with any of those flags set anyway).
  - If `nDist < seeDist && abs(deltaAngle) <= periphery` → lock `target = player` & activate.
  - Else if `nDist < hearDist` (or alerted by player weapon fire via `aiAlertRadius`) → set `target_x/y/z` & activate.
- **`202` Cultist Shotgun (`aicult.cpp:132-154, 395-440`):**
  - States: `CultistIdle` (`+0`) → `CultistChase` (`+9`) / `CultistDodge` (`+9`, `90` tics) / `CultistGoto` (`+9`, `600` tics) / `CultistSearch` (`+9`, `1800` tics) → `CultistSFire` (`+6`, `60` tics, `cb=CultistShot`) → `CultistRecoil` (`+5`).
  - Fire condition: `nDist < 0x3200` (`12,800`), `abs(deltaAngle) < 28`, clear `HitScan` (doesn't shoot allied `202`/`201`).
  - `CultistShot` callback: `8× kVectorShell` (`dmg=4<<4`), aim error `dx/dy += Random2((5 - skill) * 1000 - 500)`, `dz += Random2((5 - skill) * 500)`, plus per-pellet `Random3(1000), Random3(1000), Random3(500)`. SFX: `1001` or `1002` (50/50). Alert SFX: `1003..1007`. Death SFX: `1018` or `1019` (`1018 + Random(2)`).
- **`203` Axe Zombie & `205` Buried Axe Zombie (`aizomba.cpp:57-101, 269-286`):**
  - `205` starts in `ZombieEIdle` (`+12` `ZOMB1I2`), hears player within `hearDist = 5120`, plays SFX `1100` (`AZOMRISE`), transitions to `ZombieEUp` (`+9`, `180` tics) → `ZombieEUp2` (`+0`, `entryEZombie` sets `kind = 203` and **`flags |= 1` (`kPhysMove`)** — NOT `CSTAT_SPR_BLOCK`! Set `CSTAT_SPR_BLOCK` at spawn/emerge if missing for blocking semantics) → `ZombieASearch` (`+8`).
  - `203` states: `ZombieAIdle` (`+0`) → `ZombieAChase` (`+8`) / `ZombieAPonder` (`+0`) / `ZombieAGoto` (`+8`, `1800` tics) / `ZombieASearch` (`+8`, `1800` tics) → `ZombieAHack` (`+6`, `80` tics, `cb=ZombieHack`) → `ZombieARecoil` (`+5`) / `ZombieARecoil2` (`+1`, `360` tics → `ZombieAStand` `+11` SFX `1102`).
  - Attack condition: `nDist < 0x400` (`1,024`) and `abs(deltaAngle) < 85`.
  - `ZombieHack` callback: `kVectorAxe` (`vec[10]`, **`dmg=18<<4 = 288`**, `maxDist=1024`), SFX `1101` (`AZOMSWIP`). **Guard `!actors.is_live(target)`** (returning early): vanilla `HackSeqCallback` (`aizomba.cpp:77-78`) indexes `sprite[target]` with no `target == -1` guard. Alert/roam/pain/death SFX: `1103..1109`.
- **`219` Bat (`aibat.cpp:54-100, 195-215, 318`):**
  - Flying enemy at player eye Z (`MoveFly`/`MoveSwoop` vertical steering). Attack at `nDist < 0x200` (`512`) and `abs(height2 - height) < 0x2000`.
  - `BatBite` callback: `kVectorBatBite` (`vec[6]`, **`dmg=4<<4 = 64`**, `maxDist=921`). **Guard `target == SPRITE_NONE` (`-1`):** transition back to `BatSearch` per NBlood's workaround at `aibat.cpp:84-88`. SFX: `2000..2005`.
- **`220` Rat (`airat.cpp:49-69, 126`):**
  - Floor-hugging fast scurry. Attack at `nDist < 0x399` (`921`) and `abs(deltaAngle) < 85`.
  - `RatBite` callback: `kVectorRatBite` (`vec[16]`, **`dmg=4<<4 = 64`**, `maxDist=921`). Only fire when **`IsPlayerSprite(pTarget)`** (`airat.cpp:67-68`). SFX: `2100..2105`.
- **Burning Transition (`actor.h:211-215`, `actor.cpp:2978-2988, 5758-5786`, `ai.cpp:960-969, 1051-1062`):**
  - Flare hit attaches stuck flare (`stat = STAT_FLARE (14)`, `picnum = 2123`, `burn_time = min(burn_time + nTime, 2400)` for dudes / `1200` for things).
  - **Exact `burnTick` rule (`actor.cpp:5758-5786`):**
    - For **non-burning** dudes with `burn_time > 0`: decrement `burn_time = max(burn_time - 4, 0)` and apply `kDamageBurn, 8` per tick.
    - For **already-burning** dude types (`240`, `241`, etc.): do **NOT** decrement `burn_time`; apply `kDamageBurn, 8` per tick until death!
  - **Non-lethal burning mutation (`aiDamageSprite`, `ai.cpp:960-969, 1051-1062`):**
    - When `nDmgType == kDamageBurn && raw_health <= dudeInfo.fleeHealth` (NOTE: NBlood compares **raw `pXSprite->health`** directly against **`fleeHealth` (`10`) — NOT `fleeHealth << 4`!** Meanwhile **`actHealDude` DOES shift `<< 4`**!):
      - `202` → `240` (`kDudeBurningCultist`, `actHealDude(30, 30)` → `480` raw HP, `SFX 361` + `1031..1032`)
      - `203`/`205` → `241` (`kDudeBurningZombieAxe`, `actHealDude(12, 12)` → `192` raw HP, `SFX 361` + `1106`)
  - **Lethal burn death (`actKillDude`, `actor.cpp:2978-2988`):** Only mutates `202` (plus `201`/`247`/`248`) → `240` when `damageType == kDamageBurn && medium == 0` (`kMediumNormal`). It does **NOT** mutate `203`/`205` → `241` (that happens exclusively in `aiDamageSprite` above!).
- **Death & Key Drops (`actor.cpp:3052-3071`):**
  - If `xsp.key > 0`: spawn item `100 + xsp.key - 1` at enemy position (**`spr=544` drops Skull Key `100`; `spr=546` drops Dagger Key `103`!**).
  - If `xsp.drop_msg > 0`: spawn item `xsp.drop_msg` (`spr=401, 200, 226` drop Life Essence `109`).
  - Cultist `202` random drop: `Random(100) <= 10` → Sawed-Off `41`; `<= 50` → Few Shells `67` (`4` shells).
  - Clear `CSTAT_SPR_BLOCK | CSTAT_SPR_BLOCK_HITSCAN` on death; leave corpse non-blocking in `STAT_THING` / `STAT_DECORATION` on death `SEQ` end.
  - Explode/gib death (`damageType == kDamageExplode` and `damage >= 160` raw) plays `seqStartID + 2` + `SFX 717` (`DIE2`) and spawns gib FX.

---

## 5. Wave 3b — Damage, Armor, Explosions, Pickups & Screen Flashes (`pkg/sim`)

### 5.1 Exact 3-Pool `armorData[5]` Absorption Math (`NBlood/source/blood/src/player.cpp:183-189, 249-257, 2213-2232`)

**Key correction from Phase 2 placeholder:** Blood has **3** armor pools (`armor[0]` = **Body**, `armor[1]` = **Fire**, `armor[2]` = **Spirit**), NOT 4! (`armor_basic` in `HudSnapshot` remains `0` for wire compatibility.)

| Armor Item | `lotag` | `armor[0]` Body `(add, cap)` | `armor[1]` Fire `(add, cap)` | `armor[2]` Spirit `(add, cap)` | Display |
|---|---:|---|---|---|---|
| Basic Armor | `140` | `(+0x320, 0x640)` (`+50 / 100`) | `(+0x320, 0x640)` | `(+0x320, 0x640)` | All 3 bars |
| Body Armor | `141` | `(+0x640, 0x640)` (`+100 / 100`) | `(0, 0x640)` | `(0, 0x640)` | Blue/Body bar |
| Fire Armor | `142` | `(0, 0x640)` | `(+0x640, 0x640)` (`+100 / 100`) | `(0, 0x640)` | Red/Fire bar |
| Spirit Armor | `143` | `(0, 0x640)` | `(0, 0x640)` | `(+0x640, 0x640)` (`+100 / 100`) | Green/Spirit bar |
| Super Armor | `144` | `(+0xc80, 0xc80)` (`+200 / 200`) | `(+0xc80, 0xc80)` | `(+0xc80, 0xc80)` | All 3 bars |

**`damageInfo[0..6]` → Armor Pool Mapping (`player.cpp:249-257`):**
- `0` `kDamageFall` → `-1` (no armor) — pain SFX `731..733` / `710`
- `1` `kDamageBurn` → **`1` (Fire)** — pain SFX `742..744` / `711`
- `2` `kDamageBullet` → **`0` (Body)** — pain SFX `731..733` / `712`
- `3` `kDamageExplode` → **`1` (Fire)** — pain SFX `731..733` / `713`
- `4` `kDamageDrown` → `-1` (no armor) — pain SFX `724` / `714`
- `5` `kDamageSpirit` → **`2` (Spirit)** — pain SFX `731..733` / `715`
- `6` `kDamageTesla` → **`0` (Body)**

**Absorption Formula (`playerDamageArmor`, `player.cpp:2225-2231`):**
```blood
// raw HP units (16 = 1 displayed); armor max = 3200 (0xc80 = 200 displayed)
let pool = p.armor[armor_idx]
if pool > 0i32 {
    let absorbed = (dmg / 4i32) + ((dmg * 7i32) / 8i32 - dmg / 4i32) * pool / 3200i32
    p.armor[armor_idx] = max(pool - absorbed, 0i32)
    dmg = dmg - absorbed
}
```
At `pool = 0`: `0%` absorbed. At `pool = 1600` (`100` armor): `~56%` absorbed. At `pool = 3200` (`200` armor): **`87.5%` absorbed**.

**Existing Phase 2 Bugs in `pkg/sim` That Wave 3b MUST Fix:**
- **`STAT_*` constants (`pkg/sim/types.blood:26`):** Rename nonexistent **`STAT_FLESH: u8 = 2u8`** → **`STAT_EXPLOSION: u8 = 2u8`** (matching `common_game.h:155`: `kStatExplosion = 2`) and add **`STAT_TRAPS: u8 = 11u8`** (`common_game.h:164`: `kStatTraps = 11`).
- **`DMG_*` constants (`pkg/sim/types.blood:127-130`) are misaligned with NBlood `DAMAGE_TYPE`:** Currently `DMG_PIERCE = 4` (collides with `kDamageDrown = 4`!) and `DMG_FLAME = 5` (collides with `kDamageSpirit = 5`, which would wrongly drain **Spirit** armor `armor[2]` instead of **Fire** armor `armor[1]`!). Replace with exact NBlood enum: `DMG_FALL = 0`, `DMG_BURN = 1`, `DMG_BULLET = 2`, `DMG_EXPLODE = 3`, `DMG_DROWN = 4`, `DMG_SPIRIT = 5`, `DMG_TESLA = 6`. Audit all callers (`pkg/sim/weapons.blood:95, 132, 208, 597`, `pkg/sim/motion.blood:739, 745, 757, 762, 975`).
- **`ITEM_*` constants (`pkg/sim/types.blood:116-118`) are swapped:** Currently `ITEM_LIFE_ESSENCE = 107` and `ITEM_FIRST_AID = 109`! Fix to `ITEM_DOCTOR_BAG = 107`, `ITEM_MED_POUCH = 108`, `ITEM_LIFE_ESSENCE = 109`, `ITEM_LIFE_SEED = 110`.
- **Outdated pickup amounts/caps (`pkg/sim/triggers.blood:900-967`):** Current code grants `+4` shells for Shotgun `41` (should be `+8`) and Box `68` (should be `+15`; add `67` Few = `+4`), `+8` flares for Flare Gun `43` (should be `+9`), `+320` / cap `3200` for `107`, `+320` / cap `1600` for `108`, `+800` / cap `1600` for `109`, and sets `world.player.hp = 3200i32` directly for `ITEM_LIFE_SEED (110)` instead of `clip_range_i32(world.player.hp + 1600i32, 0i32, 3200i32)` (`player.cpp:82`: `{ -1, 0, 100, 200 }`). Move and correct all pickup logic into `pkg/sim/items.blood`.

### 5.2 Complete `E1M1` Pickup Table (`actor.cpp:1147-1430`, `player.cpp:71-111, 160-173, 1242-1435`)

| `lotag` | Item | Effect / Amount / Cap | SFX | Notes |
|---:|---|---|---:|---|
| `41` | Sawed-Off Shotgun | `has_weapon[3]=true`, `+8` shells (`ammo[2]`, max `100`) | `777` | Auto-equip if upgrade |
| `43` | Flare Gun | `has_weapon[2]=true`, `+9` flares (`ammo[1]`, max `100`) | `777` | Auto-equip if upgrade |
| `67` | Few Shells (cultist drop) | `+4` shells (`ammo[2]`, max `100`) | `782` | Dropped by `202` |
| `68` | Box of Shells | `+15` shells (`ammo[2]`, max `100`) | `782` | |
| `76` | Flares | `+8` flares (`ammo[1]`, max `100`) | `782` | `spr=91,388` fire `tx=2` secret! |
| `100..106` | Keys (`100` Skull, `103` Dagger) | `keys_mask \|= 1 << (lotag - 100)` | `781` | Reject if already held |
| `107` | Doctor's Bag | Heal `+100` HP (cap `100`) — Phase 3 immediate heal (`packAddItem` in vanilla) | `780`\* | Pack slot in vanilla |
| `108` | Medicine Pouch | Heal `+50` HP (cap `100`) | `780`\* | |
| `109` | Life Essence | Heal `+20` HP (cap `100`) | `780`\* | Drops from `spr=200,226,401` |
| `110` | Life Seed | Heal `+100` HP (cap **`200`**) | `780`\* | Secret `sec=88` |
| `141` | Body Armor | `armor[0] += 1600` (cap `1600`) | `779` | `spr=225, 316` |
| `142` | Fire Armor | `armor[1] += 1600` (cap `1600`) | `779` | `spr=376` |
| `144` | Super Armor | All 3 pools `+3200` (cap `3200`) | `779` | `spr=22` (BB/Coop) |
| `117/125` | Guns Akimbo / Beast Vision | Powerup timer `3600` tics (stub toast + `tx=2` secret trigger!) | `776` | `spr=331` fires `tx=2` secret! |
| `42/46/60..65/70/72/79` | Deferred-weapon pickups | Grant ammo/message gracefully (`pickup` toast, fire `XSprite.Pickup` if set) | `782`/`777` | Full weapon firing deferred |

*(\*NBlood note: `PickupItem` at `player.cpp:1285-1300` returns `1` early for `108`/`109`/`110` **without** playing `SFX 780`, and `107` delegates to `packAddItem`. Wave 3b intentionally plays `SFX 780` (`PICKHEAL`, verified present in `SOUNDS.RFF`) for immediate audio feedback on heal pickups — omit it if strict vanilla silence is desired.)*

**On every successful pickup:**
1. If `xsp.pickup` is set, fire `trTriggerSprite(..., kCmdSpritePickup)` (triggers secrets `spr=91, 388, 331`!).
2. Set `player.pickup_effect = 30` (gold flash).
3. Emit `WorldCmd.PlaySfx` with exact pickup SFX ID (`776..782`).
4. Despawn actor (`actCheckRespawn` is MP-only — in SP always despawn).

### 5.3 Explosions (`explodeInfo[0..7]`, `actExplodeSprite`, `ConcussSprite`, `actRadiusDamage`)

Verified from `NBlood/source/blood/src/actor.cpp:2268-2355, 2635-2677, 2716-2785, 5100-5256, 5529-5645`:

| Idx | Name / Usage | `repeat` | `dmg` | `dmgRng` | `radius` | `at10` (`force`/dmg) | `burn` | `ticks` | `quake` | `flash` |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `0` | `kExplosionSmall` (TNT stick) | `40` | `10` | `10` | `75` | `450` | `0` | `60` | `80` | `40` |
| `1` | `kExplosionStandard` (TNT bundle / **`459` Exploder**) | `80` | `20` | `10` | `150` | `900` | `0` | `60` | `160` | `60` |
| `2` | `kExplosionLarge` (**`400` TNT Barrel**) | `120` | `40` | `15` | `225` | `1350` | `0` | `60` | `240` | `80` |
| `3` | `kExplosionFireball` | `80` | `5` | `10` | `120` | `20` | `10` | `60` | `0` | `40` |
| `4` | `kExplosionSpray` | `120` | `10` | `10` | `180` | `40` | `10` | `60` | `0` | `80` |
| `5` | `kExplosion5` | `160` | `15` | `10` | `240` | `60` | `10` | `60` | `0` | `120` |
| `6` | `kExplosion6` | `40` | `20` | `10` | `120` | `0` | `10` | `30` | `60` | `40` |
| `7` | `kExplosionNapalm` | `80` | `20` | `10` | `150` | `800` | `5` | `60` | `160` | `60` |

**Two Distinct Damage Mechanisms (do NOT conflate!):**
1. **`actExplodeSprite` → `kStatExplosion` → `ConcussSprite` (`actor.cpp:5100-5256, 5529-5645, 2635-2677`):**
   - `actExplodeSprite` moves the sprite into `stat = kStatExplosion (2)`, setting `data1 = ticks`, `data2 = quakeEffect`, `data3 = flashEffect`, `target = 0`.
   - Each tick while `data1 > 0`, `kStatExplosion` checks sectors/walls within `radius` (NOTE: `CheckProximity` uses `radius << 4`, e.g., barrel `225 << 4 = 3,600` Build XY units!), triggers affected `XWall`s with `kCmdWallImpact`, and loops over `kStatDude` and `kStatThing` sprites in range:
     - **`explodeInfo[].dmg` (one-shot `kDamageFall`):** Dealt **only ONCE per explosion** (`if (pExplodeInfo->dmg && pXSprite->target == 0)` → set `target = 1`) as `kDamageFall`, `(dmg + Random(dmgRng)) << 4`, **ONLY to the first `kStatDude` in range** (never `kStatThing`).
     - **`ConcussSprite` (inverse-square `kDamageExplode` + knockback):** Uses `at10` (`450`, `900`, `1350`, etc.) as both damage and knockback scalar:
       ```text
       dx = target.x - exp.x;  dy = target.y - exp.y;  dz = (target.z - exp.z) >> 4
       dist2 = 0x40000 + dx*dx + dy*dy + dz*dz
       concuss_dmg = scale(0x40000, at10, dist2)
       ```
       Applies velocity impulse scaled by `size / mass` (if `kPhysMove`), then calls `actDamageSprite(..., kDamageExplode, concuss_dmg)`.
     - **Shake/flash:** Adds `divscale16(data2, (dx>>4)^2 + (dy>>4)^2 + (dz>>8)^2 + 0x40000)` to player `flickerEffect` (`actor.cpp:5630-5641`).
   - **Tick decay & despawn (`actor.cpp:5702-5711`):** Decrement `data1`, `data2`, and `data3` by **`kTicsPerFrame` (`4`)** per `30 Hz` tick (clamped `>= 0`). Despawn/free the explosion sprite **only when `data1 == 0 && data2 == 0 && data3 == 0 && seq_done`** (`seqGetStatus < 0`).
2. **`actRadiusDamage` (`actor.cpp:2716-2785`):** Separate **linear** falloff helper (`baseDmg + ((nDist - dist) * distDmg) / nDist`, shifted `<< 4`) used by special weapons/effects (NOT by `actExplodeSprite`!).

- **Chain reactions & `E1M1` props:**
  - `400` TNT Barrel (`thingInfo[0]`, `startHealth = 25` → `400` raw HP): explodes with `explodeInfo[2]`, spawns `SEQ 4` (`EXPLC2`), plays `SFX 305` (`EXPLODCL`). Destroys nearby barrels, `408` WallCracks, `416` GibObjs, `417` ExplodeObjs, and damages dudes/player.
  - `459` Exploder (`statnum = 11`): on `kCmdOn` trigger (from `408` WallCracks `rx=108/111` or `spr=500` `rx=134`), spawns `explodeInfo[1]`, `SEQ 4`, `SFX 304` (`EXPLODCM`).
  - `408` WallCrack: on break (`hp <= 0`), `actor.cpp:3512` calls `trTriggerSprite(..., kCmdOff, nSource)` (overridden by `xsp.command` when non-zero; all 4 `E1M1` WallCracks set **`cmd = 1` (`kCmdOn`)**!), firing `tx_id` (`108, 109, 110, 111`) and moving to `kStatFree` (`triggers.cpp:385-388`).
  - `416` GibObj / `417` ExplodeObj: when `hp <= 0`, fire `tx_id` (`kCmdOff`, overridden by `xsp.command`), play break SFX (`300`/`301`/`312`/`313`/`315`), despawn.

### 5.4 Screen Flashes ABI Decision: Extend `HudSnapshot` `64` B → `80` B

**Options considered:**
1. Separate `b2_sim_effects(handle, out)` export (adds a 4th new export, extra JS call + temp buffer every frame, splits player state across 2 calls).
2. **Extend `HudSnapshot` from `64` B to `80` B (+`16` B, 4 × `i32`).** *(CHOSEN)*

**Rationale:** Zero extra WASM calls, zero extra export surface, keeps all per-tick render/camera/HUD/tint state atomically synchronized in one snapshot!

| Offset | Size | Type | Field | Notes (`NBlood/source/blood/src/player.cpp:2054-2056, 2271`, `view.cpp:3365-3385`) |
|---:|---:|---|---|---|
| `0..63` | `64` | — | *(unchanged Phase 2 fields)* | `health`..`pitch_rad` |
| **`64`** | `4` | `i32` | `pain_effect` | Added `+(dmg >> 3)` (max `600`), decays `-4` per `30 Hz` tick; tint `R += min(p,85)*2, G -= min(p,85)*3, B -= min(p,85)*3` |
| **`68`** | `4` | `i32` | `pickup_effect` | Set to `30` on pickup, decays `-4` per tick; tint `R += e, G += e, B -= e` |
| **`72`** | `4` | `i32` | `blind_effect` | Max `128`, decays `-4` per tick; tint `R -= e, G -= e, B -= e` |
| **`76`** | `4` | `i32` | `pal_id` | **`0`=BLOOD, `1`=WATER (underwater!), `2`=BEAST, `3`=SEWER, `4`=INVULN1** |
| **Total** | **`80`** | | | Update `HUD_SNAPSHOT_BYTES = 80` in `pkg/sim`, `pkg/wasm`, `web/wasm_client.js`, `web/e2e_wasm_test.mjs` |

---

## 6. Wave 3c — WASM ABI, WebAudio 3D Engine (`web/audio.js`) & Classic Blood HUD (`web/hud.js`)

### 6.1 New `b2_*` WASM Exports (`pkg/wasm/sound_exports.blood`)

All `28` Phase 0–2 exports remain intact (`b2_sim_tick` now writes `80` B `HudSnapshot`). Phase 3 adds **`3` exports** → **`31` total `b2_*` exports**:

| Export | Signature | Contract & Return Value |
|---|---|---|
| `b2_load_sounds_rff` | `(h: u64, data: [u8]) -> i32` | Parses `SOUNDS.RFF` into `Session.sounds: Option<formats.SoundBank>`. **Does NOT clear `s.world` or `s.scene`** (sound bank is fully independent of map/geometry/sim!). Returns lump count `>= 0` (`1,747` on retail), `B2_ERR_PARSE (-2)`, or `B2_ERR_BAD_HANDLE (-1)`. |
| `b2_sfx_pcm_len` | `(h: u64, sfx_id: i32) -> i32` | Resolves `sfx_id → rawName → RAW` lump byte length. Returns `>= 0`, `B2_ERR_NO_RFF (-4)` if `s.sounds` is `.None`, `B2_ERR_NOT_FOUND (-5)` for missing/dangling `sfx_id`, or `B2_ERR_BAD_HANDLE (-1)`. |
| `b2_sfx_pcm` | `(h: u64, sfx_id: i32, mut out_meta: [i32], mut out_pcm: [u8]) -> i32` | Writes **`[sample_rate, rel_vol, pitch_q16, loop_start, pitch_range]`** (`5 × i32`, requires **`out_meta.len() >= 5`**!) and raw unsigned 8-bit PCM into `out_pcm` (`len >= pcm_len`). Returns PCM bytes copied `>= 0`, `B2_ERR_BUFFER_TOO_SMALL (-8)`, `B2_ERR_NO_RFF (-4)`, `B2_ERR_NOT_FOUND (-5)`, or `B2_ERR_BAD_HANDLE (-1)`. |

**`std.hot` lease safety:** All exports taking slices use `try_box_lease<Session>` + unconditional `rc` + `box_restore<Session>` with no `?`, no early return, and no traps.
**Memory & WASM size budget:**
- During `b2_load_sounds_rff`, `withTempBytes` (`27.23 MiB`) and `Rff.parse`'s `owned` copy (`27.23 MiB`) coexist simultaneously alongside `BLOOD.RFF` (`~9.2 MiB`), `TileSet` (`~25 MiB`), and `World`/`Scene` (`~1 MiB`). Peak WASM linear memory is therefore **`~90–100 MiB`** (and note WASM linear memory **never shrinks** once grown — still comfortably inside browser limits; freeing the temp JS slice via `blood_free` immediately lets Blood reuse that space for later allocations).
- On `b2_load_rff`, `b2_load_art`, or `b2_load_map`, keep `s.sounds` intact so the user never has to re-drop `SOUNDS.RFF` when switching maps!
- **`web/blood2.wasm` gzipped ceiling:** **`< 250 KB`** (baseline `111.6 KB`; Phase 3 `sound.blood` + `SEQ` runtime + AI + explosions add an estimated `~35–60 KB` gzipped → **`~150–175 KB`** projected).

### 6.2 WebAudio 3D Engine (`web/audio.js`)

- **Unlock:** Lazily construct/resume `AudioContext` on first pointer/keyboard gesture (pointer lock click or keypress).
- **Asset ingestion & persistence:** Accept `SOUNDS.RFF` and optional `blood02.ogg..blood09.ogg` via existing file input & drag-and-drop; persist in IndexedDB (`web/idb.js`) and auto-load on refresh. Graceful **silent fallback** if `SOUNDS.RFF` is not loaded.
- **Lazy PCM cache:** `Map<sfxId, { buffer: AudioBuffer, relVol: number, pitchQ16: number, pitchRange: number, loopStart: number, sampleRate: number } | null>`. On first play of `sfxId`, call `wasm.sfxPcm(sfxId)`, convert `(u8 - 128) / 128.0` into a mono `AudioBuffer(1, len, sampleRate)`, cache `null` for dangling/missing IDs (`14` retail bugs) so they are never queried twice.
- **Volume normalization:** Because retail `SFX.relVol` spans **`10..350`** (NOT `0..255`), compute `gain = Math.min(1.5, (evt.vol / 255) * (meta.relVol / 100)) * masterSfxGain`.
- **3D spatialization (`AudioEvent.flags & 1`):** Create `PannerNode` with `panningModel = "HRTF"`, `distanceModel = "inverse"`, `refDistance = 4.0`, `maxDistance = 128.0`, `rolloffFactor = 1.0`. Sync `AudioContext.listener` every frame from `hud.eyePos`, `vy = hud.yawRad + Math.PI * 0.5`, and `p = hud.pitchRad`, using the exact right-handed basis matching `build_to_gl` and `mat4LookDir` (`web/gl_renderer.js:41-55`):
  - `forward = [Math.sin(vy) * Math.cos(p), Math.sin(p), -Math.cos(vy) * Math.cos(p)]`
  - `up      = [-Math.sin(vy) * Math.sin(p), Math.cos(p), Math.cos(vy) * Math.sin(p)]`
- **`AudioEvent.flags` wire bits (distinct from NBlood `sfxPlay3DSound` `nFlags` bits `2`/`4`!):** Define in `pkg/sim/constants.blood`: `AUDIO_FLAG_3D = 1u8`, `AUDIO_FLAG_LOOP = 2u8`, `AUDIO_FLAG_STOP_EXISTING = 4u8`. Do **not** pass raw NBlood `nFlags` directly onto the wire (in NBlood `sfx.cpp:179-185`, bits `2` and `4` suppress overlapping sounds rather than controlling loop/replace!).
- **Voice/channel management:** Track `Map<chanId, { src, gain, panner }>` when `chanId >= 0`. If `AUDIO_FLAG_STOP_EXISTING` (`flags & 4`) or an active voice occupies `chanId`, stop & disconnect it before starting the new source. Cap concurrent voices (`32`, matching NBlood `kChannelMax = 32`).
- **Looping & pitch:** Match `sfx.cpp:179`: when **`chanId < 0`**, force one-shot (`loopStart = -1`, ignore `AUDIO_FLAG_LOOP`) so unkeyed sounds can never loop forever! When `chanId >= 0` and (`(flags & 2) !== 0 || meta.loopStart >= 0`), set `src.loop = true`, `src.loopStart = Math.max(0, meta.loopStart) / meta.sampleRate`, `src.loopEnd = buffer.duration`. Set `src.playbackRate.value = pitchQ16 > 0 ? pitchQ16 / 65536 : meta.pitchQ16 / 65536` (with optional `±meta.pitchRange / 65536` jitter if `meta.pitchRange > 0`).
- **Optional `.ogg` music:** `HTMLAudioElement` looping `blood02.ogg` (or selected track) with separate Music volume slider & mute toggle.

### 6.3 Classic Blood HUD (`web/hud.js`) & Verified Retail Tile IDs

Empirically verified from `NBlood/source/blood/src/view.cpp:1892-1975` and retail `TILES*.ART`:

| HUD Element | Tile ID(s) | Exact `(w, h, xofs, yofs)` | Virtual `320×200` Pos (`view.cpp`) |
|---|---|---|---:|
| Status bar background | `2200` | **`320×56`**, `(0, 0)` | centered `(160, 172)` (bottom `56` px!) |
| Running indicator LEDs | `2202` | **`9×3`**, `(0, 0)` | `(118, 185)` & `(201, 185)` |
| Big red digits (HP) | `2190..2199` | **`8×11`**, `(0, 0)` | `(86, 183)` (`%3d`, blinks when `hp < 16`) |
| Big blue digits (Ammo) | `2240..2249` | **`8×11`**, `(0, 0)` | `(216, 183)` (`%3d`, hidden for Fork) |
| Small amber digits (Reserve/Armor) | `2230..2239` | **`3×5`**, `(0, 0)` | Armor at `(50, 177/185/193)`; ammo matrix `(135+col*23, 182+row*6)` |
| Pack item digits | `2250..2259` | **`4×6`**, `(0, 0)` | `(265, 186)` |
| Fire armor gauge (`armor[1]`) | `2207` | **`20×7`**, `(0, 0)` | `(44, 174)` (`max = 3200`) |
| Spirit armor gauge (`armor[2]`) | `2208` | **`20×7`**, `(0, 0)` | `(44, 190)` (`max = 3200`) |
| Body armor gauge (`armor[0]`) | `2209` | **`20×7`**, `(0, 0)` | `(44, 182)` (`max = 3200`) |
| Key icons (Skull..Moon) | `2220..2225` | **`9×9`**, `(0, 0)` | `x = 73 + (i&1)*173`, `y = 171 + (i>>1)*11` |
| Throw gauge | `2260` | **`72×3`**, `(0, 0)` | `(124, 175)` (optional) |
| Mini-bar background | `2201` | **`68×26`**, `(0, 0)` | `(34, 187)` (optional compact mode) |

**Rendering Architecture Decision — WebGL2 2D Quads reusing `u_atlas`/`u_tile_meta`/`u_plu`/`u_pal`:**
- **Capacity & UV-crop requirement:** Existing `web/gl_qav.js` hard-caps `MAX_QAV_QUADS = 8` and emits full `[0, 1]` UVs only — insufficient for the classic Blood status bar (`~60+` quads: background, 3 HP digits, 3 ammo digits, 9×3 ammo matrix, 3×3 armor digits, 3 gauges, 6 keys, 2 run LEDs, pack digits) and cropped `TileHGauge` (`2207..2209`, `2260`).
- **Fix in Wave 3c:** Either add a separate `createGlUi(gl, atlas)` helper or generalize `gl_qav.js` with **`MAX_UI_QUADS = 96`** (separate dynamic VBO/draw call or expanded buffer) and optional **`u0, v0, u1, v1` / `cropRatioX`** per quad so `TileHGauge` renders cleanly as a cropped horizontal slice inside the `640×480` offscreen FBO right after `qav_prog`.
- **Why this beats an offscreen 2D canvas:** Zero duplicate tile extraction/PNG decoding, crisp exact indexed-palette shading & nearest-neighbor scaling inside the `640×480` FBO, handles screen palette/tint uniformly, supports arbitrary FPS with zero CPU pixel copies.
- Keep lightweight DOM text strictly for transient messages (`Locked`, `Picked up ...`, `Level complete`, `Dead`) and the optional debug/FPS bar.

### 6.4 Palette Swaps & Screen Tint Flashes (`PAL[0..4]`)

**Empirical finding on retail `BLOOD.RFF` `PAL` lumps:**

| ID | Name | Average RGB | Note |
|---:|---|---|---|
| `0` | `BLOOD` | `(129.5, 98.9, 80.2)` | Normal palette |
| `1` | `WATER` | `(79.4, 69.8, 73.7)` | Underwater blue-tint (`view.cpp:3341`: OpenGL tint `(132, 164, 255)`) |
| `2` | `BEAST` | `(130.5, 65.0, 49.5)` | Beast Vision red-tint (`(255, 126, 105)`) |
| `3` | `SEWER` | `(64.9, 56.3, 8.6)` | Sewer yellow-green (`(162, 186, 15)`) |
| `4` | **`INVULN1`** | `(129.5, 98.9, 80.2)` | **Byte-for-byte IDENTICAL (`0` diffs across all 256 entries) to `PAL[0]` `BLOOD`!** |

**Implementation (`web/gl_shaders.js` + `web/gl_renderer.js`):**
- Bind `u_cur_pal = hud.palId` (`0..4`).
- **Dual-sign tint math (`NBlood/source/blood/src/view.cpp:3365-3385`):**
  ```js
  // chokeEffect (drowning tint: R -= choke>>6, G -= choke>>5, B -= choke>>6) is 0 until drowning is implemented
  let r = pickup + Math.min(pain, 85) * 2 - blind - (choke >> 6);
  let g = pickup - Math.min(pain, 85) * 3 - blind - (choke >> 5);
  let b = -pickup - Math.min(pain, 85) * 3 - blind - (choke >> 6);
  const addRgb = [Math.max(0, r) / 255, Math.max(0, g) / 255, Math.max(0, b) / 255];
  const subRgb = [Math.max(0, -r) / 255, Math.max(0, -g) / 255, Math.max(0, -b) / 255];
  ```
- **Renderbuffer constraint (`web/gl_renderer.js:194-204, 489`):** Because `fboColor` is currently a `WebGLRenderbuffer` presented via `gl.blitFramebuffer`, it **cannot be sampled by a post-process shader**, and WebGL2 cannot apply positive + negative RGB deltas in a single blend draw. Use **two fullscreen tint blend passes** over the FBO right before `blitFramebuffer` (keeping `Renderbuffer` intact with zero extra texture bandwidth):
  1. If any `addRgb > 0`: `gl.blendEquation(gl.FUNC_ADD)`, `gl.blendFunc(gl.ONE, gl.ONE)`, draw fullscreen quad outputting `vec4(addRgb, 1.0)`.
  2. If any `subRgb > 0`: `gl.blendEquation(gl.FUNC_REVERSE_SUBTRACT)`, `gl.blendFunc(gl.ONE, gl.ONE)`, draw fullscreen quad outputting `vec4(subRgb, 1.0)`.
  3. Restore `gl.blendEquation(gl.FUNC_ADD)` and disable `gl.BLEND`.
  *(Alternative: convert `fboColor` to an `RGBA8` `TEXTURE_2D` and apply `clamp(src + tint, 0.0, 1.0)` in a single fullscreen present shader replacing `blitFramebuffer` — equally valid; pick one cleanly in Wave 3c.)*

---

## 7. Proactive Code-File `< 1,000` Line Split Plan

Six existing code files are at or near the 1,000-line hard cap and **must** be split proactively before Phase 3 additions (target **`<= 800` LOC** headroom per file):

| Current File (LOC) | Phase 3 Split Modules | Target LOC Each |
|---|---|---:|
| `pkg/sim/types.blood` (`896`) | `constants.blood` (stat/cmd/item/sfx/qav/dude IDs — **rename `STAT_FLESH`→`STAT_EXPLOSION`, add `STAT_TRAPS`, fix swapped `ITEM_*` & misaligned `DMG_*`!**) + `wire.blood` (`QavQuad`, `AudioEvent`, `HudSnapshot` `80` B, LE writers) + `types.blood` (`ActorStore` + AI/burn fields, `World`, `PlayerState`, `Rng`, `SimAssets`) | `~260` + `~180` + `~540` |
| `pkg/sim/collision.blood` (`947`) | `math.blood` (trig/fixed-point/`approx_dist`/`mulscale`) + `collision.blood` (`inside`, `update_sector`, `get_z_range`, `clip_move`) + `player.blood` (`step_player`, `POSTURE`, `armor`, flashes, `check_link`) | `~180` + `~480` + `~420` |
| `pkg/sim/motion.blood` (`988`) | `motion.blood` (`trInit`, `DragPoint`, `600/602/614/616/617/604`) + `motion_ops.blood` (`TranslateSector`, `RotatePoint`, `ZTranslateSector`, crush/bounce) | `~540` + `~480` |
| `pkg/sim/triggers.blood` (`967`) | `triggers.blood` (`eventq`, `rx` buckets, `Set*State`, `ev_post`/`ev_kill`) + `trigger_ops.blood` (switches `20/21/22`, `kWallGib`, locked/key checks, `handle_fire_event`) | `~500` + `~520` |
| *(new `pkg/sim` files)* | `seq_runtime.blood` (`SeqAssets`, `step_seq_actors`, `SeqCallback` match), `ai.blood` (`aiThinkTarget`, `cansee`, movement, burn, death/drops), `ai_dudes.blood` (`202/203/205/219/220` FSMs), `explosions.blood` (`explodeInfo`, `actExplodeSprite`, `actRadiusDamage`), `items.blood` (`armorData`, full pickup table, spawn filter) | `~240..500` each |
| `web/host.js` (`908`) | `web/asset_loader.js` (file picker, drag-drop, IDB orchestration incl. `SOUNDS.RFF` & `.ogg`) + `web/host.js` (mode tabs, UI bindings, RAF loop) | `~320` + `~620` |
| `web/wasm_client.js` (`792`) | `web/wasm_buffers.js` (`withTempBytes`, `withTempOut`, LE struct decoders, constants) + `web/wasm_client.js` (31 `b2_*` wrappers) | `~240` + `~640` |
| *(new `web/` files)* | `web/audio.js` (WebAudio 3D SFX + `.ogg` music) + `web/hud.js` (classic ART status bar quad builder) | `~320` + `~240` |

Every `.blood` and `.js` file in the repo will remain comfortably **`<= 650` lines**.

---

## 8. Worktree Wave Plan (Waves 3a, 3b, 3c) & Verification Gates

**Waves 3a and 3b have ZERO file overlap and can execute in parallel!** Wave 3c merges both and wires WASM + WebAudio + HUD sequentially.

### 8.1 File Ownership & Deliverables

| Wave | Branch | Parallel? | Exact File Ownership | Deliverables |
|---|---|---|---|---|
| **Wave 3a** | `feat/formats-sounds` | **Yes** (with 3b) | `pkg/formats/sound.blood`, `pkg/formats/sound_tests.blood` | `SoundBank`, `SfxHeader`, `snd_get_rate`, 8-byte/NUL `rawName` cap, graceful `NotFound` for `14` dangling refs, unit + real `SOUNDS.RFF` tests. |
| **Wave 3b** | `feat/sim-ai` | **Yes** (with 3a) | `pkg/sim/{constants,wire,types,math,collision,player,motion,motion_ops,triggers,trigger_ops,raycast,seq_runtime,ai,ai_dudes,explosions,items,weapons,world}.blood`, `pkg/sim/*_tests.blood` | Proactive splits (§7), `raycast.blood` `skip_sprites` helper for `cansee`, `SimAssets` `131` `SEQ` loader, `AiState` FSMs (`202/203/205/219/220/240/241`), `lS`/`lB`/`lC`/`lSkill` spawn filter, key drops (`544`/`546`), 3-pool `armorData[5]`, full `E1M1` pickups, `explodeInfo` chains, `HudSnapshot` `80` B flashes/pal. |
| **Wave 3c** | `feat/phase3-play` | **No** (after 3a+3b) | `pkg/wasm/{exports,sound_exports,sim_exports}.blood`, `pkg/wasm/exports_tests.blood`, `web/{asset_loader,audio,hud,gl_qav,gl_renderer,gl_shaders,wasm_buffers,wasm_client,play_loop,host,index.html}`, `web/e2e_wasm_test.mjs` | `3` new `b2_*` exports (`31` total), `80` B `HudSnapshot`, 3 Wave 2c R2 hardening fixes (§1.1), `web/audio.js`, `web/hud.js` (with `MAX_UI_QUADS = 96` + UV crop), dual-sign screen tint pass, JS splits (§7). *(`web/idb.js` already stores arbitrary `{ name, ... }` records with `keyPath: "name"` and needs NO changes!)* |

### 8.2 Verification Gates

- **Wave 3a (`blood check`, `blood lint`, `blood test pkg/formats`):**
  - Synthetic tests: bad magic/version/truncation, `snd_get_rate(0..15)`, 8-byte/NUL cap on 9-char `rawName`, encrypted `RAW` header decryption.
  - Real `assets/SOUNDS.RFF` tests: `1,747` lumps parsed, `SFX 410/411/412/420/422/304/305/777..782/1001/1002/1100/1101` all decode non-empty PCM with expected sample rates (`11025`/`22050`), all `14` dangling IDs (incl. `800/801/1301/2202`) return `FormatError.NotFound` without panic.
- **Wave 3b (`blood check`, `blood lint`, `blood test pkg/sim`):**
  - `std.mem.size_of` asserts: `QavQuad == 32`, `AudioEvent == 28`, **`HudSnapshot == 80`**.
  - `SimAssets.from_rff` loads all `131` retail `SEQ` lumps cleanly.
  - Spawn filter test on real `E1M1`: SP skill `2` (`Lightly Broiled`) **preserves 1:1 `ActorStore` indices** (despawns in-place), spawns `544` (NOT `390`), `546` (NOT `402`), `389` (NOT `10`), excludes `202` bat (`lSk=15`), and keeps `spr=537` / `spr=543` at their authored indices.
  - AI tests: `202` sight/hear aggro + shotgun fire + `key=1` drop (`544` → Skull Key `100`!), `205` buried emerge → `203` chase/axe hack, `219` bat fly/bite, `220` rat scurry/bite, burning flare transition (`202 → 240`, `203 → 241`).
  - Armor absorption tests: `Body`/`Fire`/`Spirit`/`Basic`/`Super` caps & exact `scale(pool, 0, 3200, dmg/4, 7*dmg/8)` formula.
  - Explosion chain test: shoot `400` TNT Barrel (`spr=81`) → `explodeInfo[2]` damages nearby actors & triggers `408` WallCrack (`spr=79`) → opens secret `sec=25` + fires `459` Exploders (`spr=82..86`).
  - Line-count check: every file in `pkg/sim/*.blood` `< 1,000` lines.
- **Wave 3c (`mise run ci`):**
  - `web/blood2.wasm` gzipped size **`< 250 KB`**.
  - `web/e2e_wasm_test.mjs`: verifies `0` imports, `3` runtime + **`31` `b2_*` exports**, `b2_load_sounds_rff` returns `1,747` **without clearing `s.world`/`s.scene`**, `b2_sfx_pcm(411)` returns `11025` Hz valid PCM, `b2_sfx_pcm(2202)` returns `-5` (`B2_ERR_NOT_FOUND`), `b2_sim_tick` writes `80`-byte `HudSnapshot` including `painEffect`/`pickupEffect`/`palId`, partial `dirty_ranges` satisfy `startVert + countVert <= passVertCount`.
  - Line-count check: `wc -l pkg/*/*.blood web/*.js` — **every** code file strictly `< 1,000` lines.
  - **Manual browser `E1M1` playthrough checklist:**
    - [ ] Drop `BLOOD.RFF`, `TILES000..017.ART`, `SOUNDS.RFF` (and optional `blood02.ogg`); verify IndexedDB reload persistence.
    - [ ] Verify classic Blood status bar (`2200`), big red HP (`2190`), blue ammo (`2240`), amber armor/ammo (`2230`), gauges (`2207..2209`), keys (`2220..2225`).
    - [ ] Fight `205` buried zombies rising, `203` axe zombies, `202` shotgun cultists, `220` rats; confirm 3D spatialized SFX (`PannerNode`), pain flash (red), pickup flash (gold), underwater `WATER` palette tint.
    - [ ] Kill cultists `544` & `546` to collect Skull & Dagger keys in authentic SP mode; unlock `sec=50/51` and `sec=94`.
    - [ ] Blow up TNT barrels (`400`) & wall cracks (`408`) to reveal secrets; verify chain explosions & SFX.
    - [ ] Complete `E1M1` via exit switch `spr=537` with zero console errors or audio clipping.

---

## 9. Risks, NBlood Quirks & Post-Phase 3 Deferrals

| Risk / Quirk | Verified Root Cause | Mitigation |
|---|---|---|
| `lS`/`lB`/`lC`/`lSkill` overlap | Without SP filtering, `390`+`544`, `402`+`546`, and `10`+`389` spawn on exact same coordinates | Implement `blood.cpp:698-700` filter during `World.from_map`; SP mode authenticates key drops from `544`/`546` |
| `14` dangling `SFX → RAW` refs | Retail `SOUNDS.RFF` ships `14` broken SFX (incl. 9-char `PODSQUIS`) | Cap `rawName` at `min(first_nul, 8)`, return `FormatError.NotFound` / `B2_ERR_NOT_FOUND`, cache `null` in `web/audio.js` |
| `SFX.relVol` exceeds `255` | Retail values span **`10..350`** | Normalize via `relVol / 100` clamped gain in `web/audio.js` |
| `PAL[4]` `INVULN1` identical to `PAL[0]` | `0` byte diffs across all `256` entries in retail `BLOOD.RFF` | Implement exact `PAL` selection + dual-sign tint blend passes (or RGBA8 texture present shader) matching `view.cpp:3331-3385` |
| `459` Exploder uses `statnum == 11` | `kStatTraps = 11`, NOT `kStatThing = 4` | Never gate trigger/explosion lookup solely on `statnum == 4` |
| `SOUNDS.RFF` memory (~27.2 MiB) | `withTempBytes` + `Rff.parse` `owned` copy coexist during load (**~90–100 MiB** peak; WASM linear memory never shrinks) | Load independently (no `s.world`/`s.scene` reset), `blood_free` temp immediately, decode `RAW → AudioBuffer` lazily on first play |
| Near-1,000-line code files | `motion` (988), `triggers` (967), `collision` (947), `host.js` (908), `types` (896), `wasm_client.js` (792) | Execute §7 split plan before adding Phase 3 logic |
| `blood 0.0.19` constraints | `BUG-001` (`SystemFs`), `BUG-002` (shift adopts RHS type), `BUG-003` (`slice_mut`), single-writer `.blood/` lock | Follow documented workarounds; run `blood` commands sequentially per worktree |

**Post-Phase 3 Deferrals:** `KVX` voxels, `.SMK` cutscenes, MIDI/OPL music synthesis, netcode/Bloodbath/CTF, savegames, `.DEM` playback, remaining weapons (`42`/`46`/TNT/Voodoo/Tesla/Leech), pack-item active UI, `TRANS.TLU` index-blended translucency pass, *Cryptic Passage*, and Episodes 2–4.
