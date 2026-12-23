# Phase 2 Architecture Specification: `blood-squared`

*Playable `E1M1` core loop — extended map formats, `QAV`/`SEQ` parsers, typed-ID SoA simulation (`pkg/sim`), Build collision & ROR traversal, triggers/`eventq`, all 6 E1M1 sector motion types, Pitchfork/Flare/Shotgun weapons, and WebGL2 Phase 2 host integration.*

- **Baseline:** `main` @ `28bbacf` (`Merge feat/phase1-webgl into main`)
- **Branch:** `feat/phase2-arch`
- **Toolchain:** `blood 0.0.19 (#5e13f0cd, store vintage #c0ae8ad1)`, `wasm32-unknown-unknown --emit cdylib`, `clang 23.1.5`, `wasm-ld 23.1.5`
- **Reference:** `/home/wmfeht/dev/NBlood/source/` + retail *Blood* v1.21 (`assets/`, gitignored)

> **Line-cap note:** Per [AGENTS.md](../AGENTS.md), Markdown documentation (`*.md`) is exempt from the 1,000-line cap. **Every code file** added or edited in Waves 2a/2b/2c must remain strictly **`< 1,000` lines** (see §9.5 for the proactive split plan covering `pkg/formats/map.blood` at `742`, `web/gl_renderer.js` at `822`, and `web/host.js` at `859` lines).

---

## 1. Executive Summary & Phase 1 Handoff (`main` @ `28bbacf`)

Phase 1 delivered the pure-Blood Indexed-Palette WebGL2 scene builder (`pkg/scene`), expanded `pkg/formats` (`PAL[5]`, `PLU[15]`, `TRANS.TLU`, `PicAnim`), exported `24` freestanding `b2_*` WASM entry points (`pkg/wasm`), and modularized `web/` with an `R8UI` shelf-packed tile atlas, `picanm` animation LUT, dedicated sky pass, stencil-masked Room-Over-Room (ROR) portals, and Pointer Lock 3D free-cam.

### 1.1 Verified Phase 1 Baseline Inventory (`main` @ `28bbacf`)

| Path | Lines | Status / Exports / Role |
|---|---:|---|
| `pkg/formats/package.blood` | `5` | `caps: []`, `test_caps: [.Fs]`, zero `unsafe` |
| `pkg/formats/errors.blood` | `11` | `FormatError { BadMagic, UnsupportedVersion, Truncated, Corrupt, NotFound, Overflow }` |
| `pkg/formats/bitreader.blood` | `97` | LSB-first `BitReader` (`new`, `new_at`, `bit_offset`, `read_bit`, `skip_bits`, `read_unsigned`, `read_signed`) |
| `pkg/formats/rff.blood` | `243` | `Rff` (`parse`, `lookup_name`, `lookup_id`, `read_lump`, `read_by_name`, `read_by_id`), `crypt_rff` |
| `pkg/formats/art.blood` | `223` | `TileSet`, `PicAnim`, `decode_picanm`, `copy_tile_pixels_rowmajor` |
| `pkg/formats/pal.blood` | `105` | `Palette`, `PaletteSet` (`5` palettes, `5,120` B RGBA8 atlas, index `255` forced `(0,0,0,0)`) |
| `pkg/formats/plu.blood` | `51` | `PluSet` (`15` PLUs, `245,760` B `256×64×15`) |
| `pkg/formats/tlu.blood` | `37` | `TransTable` (`65,536` B `256×256`) |
| `pkg/formats/map.blood` | **`742`** | `BloodMap`, `MapHeader`, `Sector`, `Wall`, `Sprite`, partial `XSector`/`XWall`/`XSprite`, `db_crypt` |
| `pkg/scene/package.blood` | `8` | `caps: []`, deps: `[formats]`, zero `unsafe` |
| `pkg/scene/types.blood` | `251` | `SceneVertex` (`36` B), `DrawRange` (`16` B), `RorLinkRecord` (`40` B), `SectorChunk`, `SpriteCounts`, LE writers |
| `pkg/scene/slope.blood` | `65` | `get_ceil_z_of_slope`, `get_floor_z_of_slope` (divisor `256.0`) |
| `pkg/scene/triangulate.blood` | `564` | Multi-loop hole-bridging ear clipper |
| `pkg/scene/planes.blood` | `172` | `plane_uv`, `emit_sector_floor`, `emit_sector_ceil` |
| `pkg/scene/walls.blood` | `363` | `emit_sector_walls` (1-sided, portal upper/lower, `BOTTOM_SWAP`, `MASKED`, `1WAY`, `TRANS`) |
| `pkg/scene/ror.blood` | `288` | `build_ror_partition` (snapped Z deltas, stack BFS, side-portal merge) |
| `pkg/scene/sprites.blood` | `287` | `build_sprite_quads` (`FACING` `0.8×`, `WALL`, `FLOOR`, `picanm.yofs` up, depth-sorted trans) |
| `pkg/scene/scene.blood` | `402` | `Scene`, `build_scene`, `mark_sector_dirty`, `rebuild_dirty`, `take_dirty_ranges`, `camera_stack`, `build_sprites` |
| `pkg/wasm/package.blood` | `10` | `caps: []`, deps: `[formats, render2d, scene]`, `ffi: ["b2_*"]` |
| `pkg/wasm/exports.blood` | `461` | `Session`, `B2_OK`..`B2_ERR_OVERFLOW (-10)`, `10` Phase 0 `b2_*` exports |
| `pkg/wasm/scene_exports.blood` | `502` | `14` Phase 1 `b2_*` exports (total **`24`** `b2_*` exports) |
| `web/idb.js` | `96` | IndexedDB persistence |
| `web/wasm_client.js` | `651` | WASM loader, `memory.grow`-safe temp buffers, wrappers for all `24` `b2_*` exports |
| `web/gl_shaders.js` | `264` | `MAIN_*`, `SKY_*`, `MASK_*`, `DEPTH_CLEAR_*` GLSL ES 3.00 shaders |
| `web/gl_renderer.js` | **`822`** | WebGL2 `R8UI` atlas, `u_tile_meta` anim LUT, `PLU`/`PAL`/`TRANS`, FBO, stencil ROR |
| `web/host.js` | **`859`** | App state, tabs (`3D Free-Cam` / `2D Map` / `Tile Viewer`), drag-drop, input, RAF loop |
| `web/index.html` | `320` | Shell UI & sidebar panels |
| `web/e2e_wasm_test.mjs` | `397` | Headless Node E2E suite verifying 0 imports, 3 runtime + 24 `b2_*` exports, real retail assets |

Existing `24` `b2_*` exports: `b2_open`, `b2_close`, `b2_load_rff`, `b2_load_art`, `b2_load_map`, `b2_tile_count`, `b2_tile_dims`, `b2_map_stats`, `b2_render_tile`, `b2_render_map2d`, `b2_pal_rgba_bytes`, `b2_plu_bytes`, `b2_trans_bytes`, `b2_tile_info`, `b2_tile_pixels_rowmajor`, `b2_sky_info`, `b2_scene_build`, `b2_scene_stats`, `b2_scene_draw_ranges`, `b2_camera_stack`, `b2_scene_copy_verts`, `b2_scene_dirty_ranges`, `b2_ror_links`, `b2_scene_build_sprites`.

### 1.2 Phase 2 Scope vs. Explicit Phase 3 Boundaries

| Included in Phase 2 (Waves 2a → 2b → 2c) | Deferred to Phase 3 (Waves 3a–3c) |
|---|---|
| Full bit-for-bit `XSector` (`480` b), `XWall` (`192` b), `XSprite` (`448` b) decoders + `validate_map_crc32` | `SOUNDS.RFF` parser (`SFX`/`RAW` PCM/`snd_get_rate`) |
| `QAV` (`134` lumps) & `SEQ` (`396` lumps) binary parsers | WebAudio `AudioContext` / `PannerNode` SFX playback & `.ogg` music |
| Pure-Blood `pkg/sim` (`caps: []`, zero `unsafe`): generational `SpriteId` SoA `World`, two-phase `30 Hz` `WorldCmd` tick | Enemy AI FSMs (`202`, `203`, `205`, `219`, `220`) & `kStatInactive` ambush activation |
| Build collision (`inside`, `update_sector`, `get_z_range`, `clip_move`, `pushmove` crush) + `POSTURE` physics + ROR `CheckLink` traversal | Full item pickup catalog (armor/powerups/TNT/tommy/napalm) & barrel/gib explosion chains |
| `eventq` (`rxID` buckets, `txID`, `kCmd*`, delays), all 6 E1M1 sector types (`600`, `602`, `614`, `616`, `617`, `604`), `kWallGib (511)`, switches (`20`/`21`/`22`), key locks (`100`/`103`), `kChannelLevelStart (7)`, `kChannelLevelExitNormal (4)` | Polished classic Blood HUD artwork/fonts (`web/hud.js`) |
| Weapon FSMs & `QAV` overlays: Pitchfork, Flare Gun (`kMissileFlareRegular = 301`), Sawed-Off Shotgun (single/double barrel/reload), `raycast_world` | Voxels (`KVX`), Smacker cutscenes, netcode, savegames, demos, remaining weapons/episodes |
| `AudioEvent` emission & `b2_sim_pop_audio` ABI (drained & asserted in E2E) + minimal numeric HUD readout (`msg_id`, HP, ammo, keys, sector) | Actual audio decoding/output in browser |

---

## 2. Wave 2a — `pkg/formats` Expansion (`qav.blood`, `seq.blood`, `map_xtypes.blood`)

All modules remain **`caps: []`, zero `unsafe`**, returning `FormatError` without panics. **Zero breaking changes** to Phase 0/1 APIs: existing field names (`reference`, `state`, `data`, `tx_id`, `rx_id`, `command`, `trigger_on`, `trigger_off`, `off_ceil_z`, `on_ceil_z`, `off_floor_z`, `on_floor_z`, `data1..4`) are preserved verbatim.

Because `pkg/formats/map.blood` is already `742` lines, Wave 2a extracts `XSector`, `XWall`, `XSprite`, their `empty_*` constructors, and `decode_xsector`/`decode_xwall`/`decode_xsprite` into **`pkg/formats/map_xtypes.blood`** (`~340` lines), keeping `map.blood` around `~600` lines after adding `validate_map_crc32`.

### 2.1 Complete Bit-for-Bit `XSector` Layout (`480` bits = `60` bytes)

Verified line-by-line against `/home/wmfeht/dev/NBlood/source/blood/src/db.cpp:1010-1085` and asserted `br.pos == 480` across all `101` `XSECTOR` records in `E1M1.MAP`. Fields read LSB-first via `BitReader`:

| Bit Offset | Width | Sign | NBlood Field | Blood² Field | Type | Notes |
|---:|---:|---|---|---|---|---|
| `0` | `14` | `s` | `reference` | `reference` | `i32` | Overwritten with `sector_idx` |
| `14` | `1` | `u` | `state` | `state` | `u32` | `0` = off, `1` = on |
| `15` | `17` | `u` | `busy` | `busy` | `u32` | Initialized to `state << 16` |
| `32` | `16` | `u` | `data` | `data` | `u32` | Crush dmg override (0 → 500) / path ID |
| `48` | `10` | `u` | `txID` | `tx_id` | `u32` | `0..1023` |
| `58` | `3` | `u` | `busyWaveA` | `busy_wave_a` | `u8` | `0`=cos, `1`=lin, `2`=slow-in, `3`=slow-out |
| `61` | `3` | `u` | `busyWaveB` | `busy_wave_b` | `u8` | Wave curve when decreasing `busy` |
| `64` | `10` | `u` | `rxID` | `rx_id` | `u32` | `0..1023` |
| `74` | `8` | `u` | `command` | `command` | `u32` | `COMMAND_ID` (`0..255`) |
| `82` | `1` | `u` | `triggerOn` | `trigger_on` | `u32` | Send on transition `0→1` |
| `83` | `1` | `u` | `triggerOff` | `trigger_off` | `u32` | Send on transition `1→0` |
| `84` | `12` | `u` | `busyTimeA` | `busy_time_a` | `u16` | Tenths of a second (`0→1`) |
| `96` | `12` | `u` | `waitTimeA` | `wait_time_a` | `u16` | Tenths of a second hold at state `1` |
| `108` | `1` | `u` | `restState` | `rest_state` | `u8` | Auto-return target state |
| `109` | `1` | `u` | `interruptable` | `interruptable` | `bool` | Reverse motion mid-flight / crush bounce |
| `110` | `8` | `s` | `amplitude` | `amplitude` | `i8` | Shade oscillation amplitude |
| `118` | `8` | `u` | `freq` | `freq` | `u8` | Shade oscillation freq |
| `126` | `1` | `u` | `reTriggerA` | `re_trigger_a` | `bool` | Auto-retrigger at state `1` |
| `127` | `1` | `u` | `reTriggerB` | `re_trigger_b` | `bool` | Auto-retrigger at state `0` |
| `128` | `8` | `u` | `phase` | `phase` | `u8` | Lighting wave phase |
| `136` | `4` | `u` | `wave` | `wave` | `u8` | Lighting wave type |
| `140` | `1` | `u` | `shadeAlways` | `shade_always` | `bool` | |
| `141` | `1` | `u` | `shadeFloor` | `shade_floor` | `bool` | |
| `142` | `1` | `u` | `shadeCeiling` | `shade_ceil` | `bool` | |
| `143` | `1` | `u` | `shadeWalls` | `shade_walls` | `bool` | |
| `144` | `8` | `s` | `shade` | `shade` | `i8` | |
| `152` | `1` | `u` | `panAlways` | `pan_always` | `bool` | |
| `153` | `1` | `u` | `panFloor` | `pan_floor` | `bool` | |
| `154` | `1` | `u` | `panCeiling` | `pan_ceil` | `bool` | |
| `155` | `1` | `u` | `Drag` | `drag` | `bool` | Floor drags standing actors |
| `156` | `1` | `u` | `Underwater` | `underwater` | `bool` | |
| `157` | `3` | `u` | `Depth` | `depth` | `u8` | |
| `160` | `8` | `u` | `panVel` | `pan_vel` | `u8` | |
| `168` | `11` | `u` | `panAngle` | `pan_angle` | `u16` | |
| `179` | `1` | `u` | `unused1` | `_unused1` | — | Ignored (vanilla) |
| `180` | `1` | `u` | `decoupled` | `decoupled` | `bool` | |
| `181` | `1` | `u` | `triggerOnce` | `trigger_once` | `bool` | |
| `182` | `1` | `u` | `isTriggered` | `is_triggered` | `bool` | Runtime latch |
| `183` | `3` | `u` | `Key` | `key` | `u8` | `0`=none, `1..7` → mask `1 << (k - 1)` |
| `186` | `1` | `u` | `Push` | `push` | `bool` | Sector floor/ceil use |
| `187` | `1` | `u` | `Vector` | `vector` | `bool` | Hitscan trigger |
| `188` | `1` | `u` | `Reserved` | `_reserved` | — | |
| `189` | `1` | `u` | `Enter` | `enter` | `bool` | Trigger on player enter |
| `190` | `1` | `u` | `Exit` | `exit` | `bool` | Trigger on player exit |
| `191` | `1` | `u` | `Wallpush` | `wall_push` | `bool` | Trigger on pushing inner wall |
| `192` | `1` | `u` | `color` | `color` | `bool` | |
| `193` | `1` | `u` | `unused2` | `_unused2` | — | |
| `194` | `12` | `u` | `busyTimeB` | `busy_time_b` | `u16` | Tenths of a second (`1→0`) |
| `206` | `12` | `u` | `waitTimeB` | `wait_time_b` | `u16` | Tenths of a second hold at state `0` |
| `218` | `1` | `u` | `stopOn` | `stop_on` | `bool` | |
| `219` | `1` | `u` | `stopOff` | `stop_off` | `bool` | |
| `220` | `4` | `u` | `ceilpal` | `ceil_pal` | `u8` | |
| `224` | `32` | `s` | `offCeilZ` | `off_ceil_z` | `i32` | |
| `256` | `32` | `s` | `onCeilZ` | `on_ceil_z` | `i32` | |
| `288` | `32` | `s` | `offFloorZ` | `off_floor_z` | `i32` | |
| `320` | `32` | `s` | `onFloorZ` | `on_floor_z` | `i32` | |
| `352` | `16` | `u` | `marker0` | `marker0` | `u16` | Sprite index (`65535` = unused!) |
| `368` | `16` | `u` | `marker1` | `marker1` | `u16` | Sprite index (`0`/`65535` = unused) |
| `384` | `1` | `u` | `Crush` | `crush` | `bool` | |
| `385` | `8` | `u` | `ceilXPanFrac` | `ceil_xpan_frac` | `u8` | |
| `393` | `8` | `u` | `ceilYPanFrac` | `ceil_ypan_frac` | `u8` | |
| `401` | `8` | `u` | `floorXPanFrac` | `floor_xpan_frac` | `u8` | |
| `409` | `3` | `u` | `damageType` | `damage_type` | `u8` | `0..6` (`DAMAGE_TYPE`) |
| `412` | `4` | `u` | `floorpal` | `floor_pal` | `u8` | |
| `416` | `8` | `u` | `floorYPanFrac` | `floor_ypan_frac` | `u8` | |
| `424` | `1` | `u` | `locked` | `locked` | `bool` | |
| `425` | `10` | `u` | `windVel` | `wind_vel` | `u16` | **10 bits on disk** |
| `435` | `11` | `u` | `windAng` | `wind_ang` | `u16` | |
| `446` | `1` | `u` | `windAlways` | `wind_always` | `bool` | |
| `447` | `1` | `u` | `dudeLockout` | `dude_lockout` | `bool` | |
| `448` | `11` | `u` | `bobTheta` | `bob_theta` | `u16` | |
| `459` | `5` | `u` | `bobZRange` | `bob_z_range` | `u8` | |
| `464` | `12` | `s` | `bobSpeed` | `bob_speed` | `i16` | |
| `476` | `1` | `u` | `bobAlways` | `bob_always` | `bool` | |
| `477` | `1` | `u` | `bobFloor` | `bob_floor` | `bool` | |
| `478` | `1` | `u` | `bobCeiling` | `bob_ceil` | `bool` | |
| `479` | `1` | `u` | `bobRotate` | `bob_rotate` | `bool` | |
| **Total** | **`480`** | | **`60` bytes** | | | Exact match with `db.cpp:1011-1081` |

*Double-check:* Prior `pkg/formats/map.blood:234` skipped `140` bits from bit `84` to bit `224` (`84+140=224`), confirming alignment!

### 2.2 Complete Bit-for-Bit `XWall` Layout (`192` bits = `24` bytes)

Verified against `db.cpp:1126-1161` and asserted `br.pos == 192` across all `49` `XWALL` records in `E1M1.MAP`:

| Bit Offset | Width | Sign | NBlood Field | Blood² Field | Type |
|---:|---:|---|---|---|---|
| `0` | `14` | `s` | `reference` | `reference` | `i32` |
| `14` | `1` | `u` | `state` | `state` | `u32` |
| `15` | `17` | `u` | `busy` | `busy` | `u32` |
| `32` | `16` | `s` | `data` | `data` | `i32` |
| `48` | `10` | `u` | `txID` | `tx_id` | `u32` |
| `58` | `6` | `u` | `unused1` | `_unused1` | — |
| `64` | `10` | `u` | `rxID` | `rx_id` | `u32` |
| `74` | `8` | `u` | `command` | `command` | `u32` |
| `82` | `1` | `u` | `triggerOn` | `trigger_on` | `u32` |
| `83` | `1` | `u` | `triggerOff` | `trigger_off` | `u32` |
| `84` | `12` | `u` | `busyTime` | `busy_time` | `u16` |
| `96` | `12` | `u` | `waitTime` | `wait_time` | `u16` |
| `108` | `1` | `u` | `restState` | `rest_state` | `u8` |
| `109` | `1` | `u` | `interruptable` | `interruptable` | `bool` |
| `110` | `1` | `u` | `panAlways` | `pan_always` | `bool` |
| `111` | `8` | `s` | `panXVel` | `pan_x_vel` | `i8` |
| `119` | `8` | `s` | `panYVel` | `pan_y_vel` | `i8` |
| `127` | `1` | `u` | `decoupled` | `decoupled` | `bool` |
| `128` | `1` | `u` | `triggerOnce` | `trigger_once` | `bool` |
| `129` | `1` | `u` | `isTriggered` | `is_triggered` | `bool` |
| `130` | `3` | `u` | `key` | `key` | `u8` |
| `133` | `1` | `u` | `triggerPush` | `trigger_push` | `bool` |
| `134` | `1` | `u` | `triggerVector` | `trigger_vector` | `bool` |
| `135` | `1` | `u` | `triggerTouch` | `trigger_touch` | `bool` |
| `136` | `2` | `u` | `unused2` | `_unused2` | — |
| `138` | `8` | `u` | `xpanFrac` | `xpan_frac` | `u8` |
| `146` | `8` | `u` | `ypanFrac` | `ypan_frac` | `u8` |
| `154` | `1` | `u` | `locked` | `locked` | `bool` |
| `155` | `1` | `u` | `dudeLockout` | `dude_lockout` | `bool` |
| `156` | `4` | `u` | `unused3` | `_unused3` | — |
| `160` | `32` | `u` | `unused4` | `_unused4` | — |
| **Total** | **`192`** | | **`24` bytes** | | |

### 2.3 Complete Bit-for-Bit `XSprite` Layout (`448` bits = `56` bytes)

Verified against `db.cpp:1211-1275` and asserted `br.pos == 448` across all `451` `XSPRITE` records in `E1M1.MAP`:

| Bit Offset | Width | Sign | NBlood Field | Blood² Field | Type | Notes |
|---:|---:|---|---|---|---|---|
| `0` | `14` | `s` | `reference` | `reference` | `i32` | |
| `14` | `1` | `u` | `state` | `state` | `u32` | |
| `15` | `17` | `u` | `busy` | `busy` | `u32` | Initialized to `state << 16` |
| `32` | `10` | `u` | `txID` | `tx_id` | `u32` | |
| `42` | `10` | `u` | `rxID` | `rx_id` | `u32` | |
| `52` | `8` | `u` | `command` | `command` | `u32` | |
| `60` | `1` | `u` | `triggerOn` | `trigger_on` | `u32` | |
| `61` | `1` | `u` | `triggerOff` | `trigger_off` | `u32` | |
| `62` | `2` | `u` | `wave` | `wave` | `u8` | |
| `64` | `12` | `u` | `busyTime` | `busy_time` | `u16` | |
| `76` | `12` | `u` | `waitTime` | `wait_time` | `u16` | |
| `88` | `1` | `u` | `restState` | `rest_state` | `u8` | |
| `89` | `1` | `u` | `Interrutable` | `interruptable` | `bool` | |
| `90` | `2` | `u` | `unused1` | `_unused1` | — | |
| `92` | `2` | `u` | `respawnPending` | `respawn_pending` | `u8` | |
| `94` | `1` | `u` | `unused2` | `_unused2` | — | |
| `95` | `1` | `u` | `lT` | `l_t` | `bool` | Team game filter |
| `96` | `8` | `u` | `dropMsg` | `drop_msg` | `u8` | |
| `104` | `1` | `u` | `Decoupled` | `decoupled` | `bool` | |
| `105` | `1` | `u` | `triggerOnce` | `trigger_once` | `bool` | |
| `106` | `1` | `u` | `isTriggered` | `is_triggered` | `bool` | |
| `107` | `3` | `u` | `key` | `key` | `u8` | |
| `110` | `1` | `u` | `Push` | `push` | `bool` | |
| `111` | `1` | `u` | `Vector` | `vector` | `bool` | |
| `112` | `1` | `u` | `Impact` | `impact` | `bool` | |
| `113` | `1` | `u` | `Pickup` | `pickup` | `bool` | |
| `114` | `1` | `u` | `Touch` | `touch` | `bool` | |
| `115` | `1` | `u` | `Sight` | `sight` | `bool` | |
| `116` | `1` | `u` | `Proximity` | `proximity` | `bool` | |
| `117` | `2` | `u` | `unused3` | `_unused3` | — | |
| `119` | `5` | `u` | `lSkill` | `l_skill` | `u8` | Skill exclusion mask |
| `124` | `1` | `u` | `lS` | `l_s` | `bool` | Single-player exclusion |
| `125` | `1` | `u` | `lB` | `l_b` | `bool` | Bloodbath exclusion |
| `126` | `1` | `u` | `lC` | `l_c` | `bool` | Coop exclusion |
| `127` | `1` | `u` | `DudeLockout` | `dude_lockout` | `bool` | |
| `128` | `16` | `s` | `data1` | `data1` | `i32` | |
| `144` | `16` | `s` | `data2` | `data2` | `i32` | |
| `160` | `16` | `s` | `data3` | `data3` | `i32` | |
| `176` | `11` | `u` | `goalAng` | `goal_ang` | `u16` | |
| `187` | `2` | `s` | `dodgeDir` | `dodge_dir` | `i8` | |
| `189` | `1` | `u` | `locked` | `locked` | `bool` | |
| `190` | `2` | `u` | `medium` | `medium` | `u8` | |
| `192` | `2` | `u` | `respawn` | `respawn` | `u8` | |
| `194` | `16` | `u` | `data4` | `data4` | `u32` | |
| `210` | `6` | `u` | `unused4` | `_unused4` | — | |
| `216` | `8` | `u` | `lockMsg` | `lock_msg` | `u8` | |
| `224` | **`12`** | `u` | `health` | `health` | `u16` | **12 bits on disk (`db.cpp:1264`), NOT 20!** |
| `236` | `1` | `u` | `dudeDeaf` | `dude_deaf` | `bool` | |
| `237` | `1` | `u` | `dudeAmbush` | `dude_ambush` | `bool` | |
| `238` | `1` | `u` | `dudeGuard` | `dude_guard` | `bool` | |
| `239` | `1` | `u` | `dudeFlag4` | `dude_flag4` | `bool` | |
| `240` | `16` | `s` | `target` | `target` | `i16` | |
| `256` | `32` | `s` | `targetX` | `target_x` | `i32` | |
| `288` | `32` | `s` | `targetY` | `target_y` | `i32` | |
| `320` | `32` | `s` | `targetZ` | `target_z` | `i32` | |
| `352` | `16` | `u` | `burnTime` | `burn_time` | `u16` | |
| `368` | `16` | `s` | `burnSource` | `burn_source` | `i16` | |
| `384` | `16` | `u` | `height` | `height` | `u16` | |
| `400` | `16` | `u` | `stateTimer` | `state_timer` | `u16` | |
| `416` | `32` | — | `aiState` (ptr) | skipped | — | Pointer slot on disk (`bitReader.skipBits(32)`) |
| **Total** | **`448`** | | **`56` bytes** | | | Exact match with `db.cpp:1212-1274` |

### 2.4 `validate_map_crc32` (`pkg/formats/map.blood`)

- Add `pub fn validate_map_crc32(data: [u8]) -> bool` using standard IEEE 802.3 CRC32 (`0xEDB88320` reflected polynomial, init `0xFFFFFFFF`, xorout `0xFFFFFFFF`) under `@overflow(wrap)`.
- Returns `false` if `data.len() < 47u64` (43-byte header + 4-byte trailer).
- Compares computed CRC32 of `data[0..(len - 4)]` against LE `u32` at `data[(len - 4)..len]`.
- Verified on `E1M1.MAP` (`111,431` bytes): body `111,427` bytes → **`0x76937196`** matches stored trailer exactly.
- `BloodMap.parse` does **not** reject maps whose CRC32 fails or is omitted (preserves compatibility with custom maps and synthetic unit tests).

### 2.5 `QAV` Parser (`pkg/formats/qav.blood`)

Verified against `NBlood/source/blood/src/qav.h` & `qav.cpp`, and validated across **all `134` `QAV` lumps** in retail `BLOOD.RFF` (**`0` anomalies**).

- **Header (`36` bytes, little-endian):**
  - `0..4`: magic `"QAV\x1a"` (`0x51, 0x41, 0x56, 0x1a`) → else `FormatError.BadMagic`
  - `4..6`: `version: i16` (must be `0x0200`) → else `FormatError.UnsupportedVersion`
  - `6..8`: `pad: [u8; 2]`
  - `8..12`: `n_frames: i32` (`>= 0`, cap e.g. `1024`) → else `FormatError.Corrupt` / `Overflow`
  - `12..16`: `ticks_per_frame: i32` (`> 0` for valid playback)
  - `16..20`: `duration: i32` (`at10` in NBlood; equals `n_frames * ticks_per_frame` on retail assets)
  - `20..24`: `origin_x: i32`
  - `24..28`: `origin_y: i32`
  - `28..32`: `n_sprite: i32` (unused on disk)
  - `32..36`: `pad3: [u8; 4]`
- **Frame array (`n_frames × 204` bytes; validate `data.len() >= 36 + n_frames * 204`):**
  - `+0..4`: `callback_id: i32` (**NOTE:** only `callback_id > 0` fires! `FLARFIR2` stores **`-1`** on idle/recovery frames!)
  - `+4..12`: `SOUNDINFO` (`8` B): `sound: i32`, `priority: u8`, `snd_flags: u8`, `snd_range: u8`, `reserved: u8`
  - `+12..204`: `TILE_FRAME[8]` (`8 × 24 = 192` B):
    - `picnum: i32`, `x: i32`, `y: i32`, `z: i32` (Q16 scale, `65536 = 1.0`), `stat: i32`, `shade: i8`, `palnum: u8`, `angle: u16` (Build angle `0..2047`)
- **Constants (`qav.h:27-28`, `build.h:235-248`):**
  - `QAV_ORIENT_LEFT: i32 = 16384`
  - `QAV_ORIENT_Q16: i32 = 32768`
  - `QAV_STAT_TRANS1: i32 = 0x1` (`RS_TRANS1`, enables blending), `QAV_STAT_YFLIP: i32 = 0x4` (**`RS_YFLIP` — NOT `xflip`!**), `QAV_STAT_TRANS2: i32 = 0x20` (`RS_TRANS2`, selects `def[1]` = `2/3` when combined with `0x1`), `QAV_STAT_TRANS_MASK: i32 = 0x21` (`RS_TRANS1 | RS_TRANS2`), `QAV_STAT_ROT180_XFLIP: i32 = 0x100` (adds `1024` to angle and toggles `RS_YFLIP (0x4)` — rotating `180°` + flipping Y produces an X-flip!).
- **Verified `TILE_FRAME.stat` histogram across ALL `134` retail `QAV` lumps:**
  `0x0` (`9,967`), `0x1` (`97`), `0x4` (`71`), `0x5` (`2`), `0x21` (`2,119`), `0x25` (`19`), `0x100` (`1,175`), `0x101` (`23`), `0x104` (`11`), `0x121` (`218`), `0x125` (`11`). (`0x20` alone occurs **`0`** times.)

#### Verified Retail `BLOOD.RFF` QAV Table for Phase 2 Weapons

| ID | Lump Name | Bytes | `n_frames` | `tpf` | `dur` | `origin` | Callbacks `(frame, id)` | `SOUNDINFO` | `tstat` | Notable Details |
|---:|---|---:|---:|---:|---:|---|---|---|---|---|
| `0` | `FORKUP` | `1,056` | `5` | `5` | `25` | `(160, 199)` | `[]` | `[]` | `0x0` | `pics=[3222]` |
| `1` | `FORKIDLE` | `240` | `1` | `5` | `5` | `(160, 199)` | `[]` | `[]` | `0x0` | `pics=[3222]` |
| `2` | `PFORK` | `2,076` | `10` | `5` | `50` | `(160, 199)` | `(2, 1)` | `[]` | `0x0` | `pics=[3222..3224]` |
| `3` | `FORKDOWN` | `1,056` | `5` | `5` | `25` | `(160, 199)` | `[]` | `[]` | `0x0` | `pics=[3222]` |
| `41` | `FLARUP` | `1,260` | `6` | `5` | `30` | `(160, 199)` | `[]` | `[]` | `0x0` | `pics=[3171]` |
| `42` | `FLARIDLE` | `240` | `1` | `5` | `5` | `(160, 199)` | `[]` | `[]` | `0x0` | `pics=[3171]` |
| `43` | `FLARFIR2` | `1,668` | `8` | `8` | `64` | `(160, 199)` | `(1, 1)` + `-1` on `0,2..7` | `[]` | `0x0` | **Must ignore `cb <= 0`!** `pics=[3168..3175]` |
| `44` | `FLARDOWN` | `1,056` | `5` | `5` | `25` | `(160, 199)` | `[]` | `[]` | `0x0` | `pics=[3171]` |
| `50` | `SHOTUP` | `1,056` | `5` | `5` | `25` | `(159, 199)` | `[]` | `[]` | `0x0` | `pics=[2629..2631]` |
| `51` | `SHOTI3` | `240` | `1` | `5` | `5` | `(159, 199)` | `[]` | `[]` | `0x0` | Empty barrels (`state=1`), `pics=[2629]` |
| `52` | `SHOTI2` | `240` | `1` | `5` | `5` | `(159, 199)` | `[]` | `[]` | `0x0` | 1 shell loaded (`state=2`), `pics=[2629,2631]` |
| `53` | `SHOTI1` | `240` | `1` | `5` | `5` | `(159, 199)` | `[]` | `[]` | `0x0` | 2 shells loaded (`state=3`), `pics=[2629..2631]` |
| `54` | `SHOTF1` | `1,668` | `8` | `5` | `40` | `(159, 199)` | `(0, 1)` | `[]` | `0x0` | Single barrel (from 2 loaded), `pics=[2629,2631,2632,3157..3159]` |
| `55` | `SHOTF2` | `1,668` | `8` | `5` | `40` | `(159, 199)` | `(0, 1)` | `[]` | `0x0` | Single barrel (from 1 loaded), `pics=[2629,2632,3157..3159]` |
| `56` | `SHOTF3` | `1,668` | `8` | `5` | `40` | `(159, 199)` | `(0, 2)` | `[]` | `0x0` | **Double barrel!** Uses `z=[65536, 77824]` (`1.1875×`), `shade=[-128,-32,-24,0]` |
| `57` | `SHOTL1` | `2,892` | `14` | `5` | `70` | `(159, 199)` | `(5, 1)` | `[]` | `0x0` | **Reload!** Uses `angle=[0, 1920]` (`-22.5°` tilt!), `cb=1` = shell eject |
| `58` | `SHOTDOWN` | `1,056` | `5` | `5` | `25` | `(159, 199)` | `[]` | `[]` | `0x0` | `pics=[2629..2631]` |

*(Notice: none of the 17 Pitchfork/Flare/Shotgun QAVs carry embedded `SOUNDINFO` IDs — their SFX `410`, `411`, `412`, `420` are triggered directly by `weapon.cpp` callbacks!)*

### 2.6 `SEQ` Parser (`pkg/formats/seq.blood`)

Verified against `NBlood/source/blood/src/seq.h` and validated across **all `396` `SEQ` lumps** in retail `BLOOD.RFF` (`0` bad signature/version):

- **Header (`16` bytes, little-endian):**
  - `0..4`: magic `"SEQ\x1a"` → else `FormatError.BadMagic`
  - `4..6`: `version: i16` (must be `0x0300`) → else `FormatError.UnsupportedVersion`
  - `6..8`: `n_frames: i16` (`>= 0`) → else `FormatError.Corrupt`
  - `8..10`: `ticks_per_frame: i16`
  - `10..12`: `sound_id: i16`
  - `12..16`: `flags: i32`
- **Frames (`n_frames × 8` bytes, 64-bit LSB-first bitfield via `BitReader`):**
  `tile(12)`, `transparent(1)`, `transparent2(1)`, `blockable(1)`, `hittable(1)`, `xrepeat(8)`, `yrepeat(8)`, `shade(s8)`, `pal(5)`, `trigger(1)`, `smoke(1)`, `autoaim(1)`, `pushable(1)`, `play_sound(1)`, `invisible(1)`, `xflip(1)`, `yflip(1)`, `tile2(4)`, `reserved(7)`. Total = `64` bits. `full_tile = tile | (tile2 << 12)`.
- **Trailing bytes quirk (verified across all `396` lumps):**
  - `339` lumps have exact size `16 + n_frames * 8`.
  - **`57` lumps have exactly `8` trailing bytes** (e.g., `SKULL.SEQ` id `2`: `n_frames=8`, `tpf=12`, `expected=80`, `actual=88`; `SPLASH1` `64/56`; `BARREL` `80/72`; `FLOLITE` `352/344`).
  - Parser requires `data.len() >= 16 + n_frames * 8` and **tolerates trailing bytes** without error.

---

## 3. Verified Real `E1M1.MAP` Trigger & Motion Catalog

Scanned directly from retail `BLOOD.RFF` → `E1M1.MAP` (`111,431` bytes, `ver=0x700`, `rev=4597`, `start=(7658, 38271, 0)`, `ang=577`, `sec=22`, `155` sectors / `101` `XSECTOR`, `1,498` walls / `49` `XWALL`, `559` sprites / `451` `XSPRITE`, CRC32 `0x76937196`).

### 3.1 `600` (`kSectorZMotion`, `10`) & `602` (`kSectorZMotionSprite`, `2`)

All `12` sectors start with `state=0`, `restState=0`, `key=0`, `locked=0`, `crush=0`, `busyWaveA/B=0/0` (cosine S-curve). `bTA/wTA/bTB/wTB` are in tenths of a second (`10 = 1.0 s = 30 ticks @ 30 Hz`).

| `sec` | Type | `tx` | `rx` | `cmd` | `int` | `bTA/wTA` | `bTB/wTB` | `offC → onC` | `offF → onF` | `cz / fz` | Trigger / Notes |
|---:|---:|---:|---:|---:|---:|---|---|---|---|---|---|
| `0` | `600` | `0` | `0` | `0` | `0` | `10 / 30` | `10 / 0` | `-40960` | `-9216 → 0` | `-40960 / -9216` | `wallPush=1` lift |
| `6` | `600` | `0` | `0` | `0` | `0` | `10 / 0` | `10 / 0` | `-45056` | `-45056 → -12288` | `-45056 / -45056` | `wallPush=1` closed door |
| `24` | `600` | `0` | `109` | `0` | `0` | `1 / 0` | `0 / 0` | `-13312 → -44032` | `-13312` | `-13312 / -13312` | `spr=80` (`408` WallCrack) |
| `25` | `600` | `0` | `108` | `0` | `0` | `1 / 0` | `0 / 0` | `-20480 → -43008` | `-20480` | `-20480 / -20480` | `spr=79` (`408` WallCrack) |
| `59` | `602` | `0` | `110` | `0` | `0` | `1 / 0` | `0 / 0` | `-60416` | `-12288 → -34816` | `-59392 / -12288` | Moves `8192`-flagged sprites (`26` walls) |
| `64` | `600` | `0` | `111` | `0` | `0` | `1 / 0` | `0 / 0` | `-3072 → -43008` | `-3072` | `-43008 / -3072` | `spr=87` (`408` WallCrack) |
| `85` | `602` | `112` | `113` | `3` | `0` | `5 / 10` | `5 / 0` | `-45056` | `-12288 → -10240` | `-45056 / -12288` | `spr=136` → toggles `70`/`87` |
| `93` | `600` | `0` | `110` | `0` | `0` | `1 / 0` | `0 / 0` | `-20480 → -44032` | `-20480` | `-20480 / -20480` | `spr=410` (`408` WallCrack) |
| `95` | `600` | `118` | `119` | `5` | `0` | `5 / 0` | `5 / 0` | `6144 → -26624` | `6144` | `-26624 / 6144` | `kCmdLink` master → `sec=97` |
| `97` | `600` | `0` | `118` | `0` | `0` | `0 / 0` | `0 / 0` | `6144 → -26624` | `6144` | `-26624 / 6144` | **`bTA=0` follower driven by `kCmdLink`** |
| `129` | `600` | `135` | `136` | `5` | `1` | `5 / 20` | `5 / 0` | `-16384 → -24576` | `-16384` | `-24576 / -16384` | `interruptable=1`, `spr=317..319` |
| `151` | `600` | `0` | `134` | `0` | `0` | `1 / 0` | `0 / 0` | `-20480 → -45056` | `-20480 → -14336` | `-20480 / -20480` | `spr=500` (`416` GibObj) |

*Quirk:* `sec=64, 95, 97, 129` have initial `cz` at **`on_ceil_z`** rather than `off_ceil_z` (`state=0`). Always initialize motion from `off_z`/`on_z` using the sector's actual `state` on trigger rather than assuming `cz == off_ceil_z` at spawn.

### 3.2 `614` (`kSectorSlideMarked`, `9`) & `616` (`kSectorSlide`, `2`)

| `sec` | Type | `st` | `tx` | `rx` | `cmd` | `bTA/wTA/bTB` | `m0 → m1` (pos, delta) | Walls (`fwd/rev`) | `shared_nw` | Neighbor Secs Sharing XY |
|---:|---:|---:|---:|---:|---:|---|---|---|---|---|
| `4` | `614` | `0` | `0` | `100` | `0` | `10/40/10` | `336→337` (`-896, 0`) | `16` (`3/3`) | `0` | `[]` |
| `28` | `614` | `0` | `0` | `102` | `0` | `40/0/40` | `44→45` (`-1912, 0`) | `4` (`1/0`) | `2` | **`[1, 2, 27]`** |
| `30` | `614` | `0` | `103` | `102` | `1` | `40/0/40` | `42→43` (`-1916, 0`) | `4` (`1/0`) | `2` | **`[29, 67, 68]`** |
| `63` | `614` | `0` | `0` | `116` | `0` | `10/0/10` | `166→167` (`-960, 0`) | `10` (`3/0`) | `0` | `[]` |
| `65` | `614` | `0` | `0` | `101` | `0` | `20/0/20` | `138→139` (`-1024, -1024`) | `49` (`0/0`) | `0` | `[]` *(sprites `37`/`38` only!)* |
| `70` | `616` | **`1`** | `0` | `112` | `0` | `20/0/20` | `126→127` (`-1792, 0`) | `4` (`0/0`) | `1` | **`[87]`** |
| `87` | `614` | **`1`** | `0` | `112` | `0` | `20/0/20` | `124→125` (`-1792, 0`) | `19` (`6/0`) | `1` | **`[70]`** |
| `90` | `614` | `0` | `0` | `101` | `0` | `20/0/20` | `93→94` (`-1024, -1024`) | `44` (`0/0`) | `0` | `[]` *(0 marked walls!)* |
| `94` | `614` | `0` | `0` | `115` | `0` | `20/30/20` | `164→165` (`-896, 0`) | `16` (`3/3`) | `0` | `[]` *(Dagger Key `4` door)* |
| `99` | `616` | `0` | `0` | `107` | `0` | `20/0/20` | `77→78` (`-1, +1015`) | `4` (`0/0`) | `4` | **`[122]`** *(hole island!)* |
| `125` | `614` | `0` | `126` | `125` | `5` | `40/0/25` | `291→292` (`0, +2112`) | `12` (`1/1`) | `1` | **`[124]`** *(**`wA/B=1/1` linear!**)* |

### 3.3 `617` (`kSectorRotate`, `3`) & `604` (`kSectorTeleport`, `1`)

| `sec` | Type | `st` | `tx` | `rx` | `cmd` | `bTA/wTA/bTB` | `m0` (pos, `ang`, `sec`) | `m1` | Walls / Portals | Neighbor Secs Sharing XY |
|---:|---:|---:|---:|---:|---:|---|---|---|---|---|
| `26` | `617` | **`1`** | `0` | `0` | `0` | `40/0/40` | `39` (`768,28160`, `ang=-512`, `sec=149`) | **`65535`** | `20 / 20` | **`[150]`** |
| `50` | `617` | `0` | `106` | `105` | `5` | `8/0/5` | `73` (`9728,36608`, `ang=-512`, `sec=50`) | `0` | `4 / 4` | **`[55]`** *(Skull Key `1` double door)* |
| `51` | `617` | `0` | `0` | `106` | `0` | **`0/0/0`** | `74` (`11776,36608`, `ang=+512`, `sec=51`) | `0` | `4 / 4` | **`[55]`** *(linked follower of `50`)* |
| `146` | `604` | `0` | `0` | `0` | `0` | `0/0/0` | `543` (`13312,48384`, `ang=1024`, `sec=148`) | `0` | `8 / 7` | `[65, 145]` (`enter=1` warp) |

**Critical `E1M1` geometry quirks flagged by this scan:**
1. **Shared vertices across sectors (`DragPoint` requirement!):** **`sec=28, 30, 70, 87, 99, 125, 26, 50, 51`** ALL share wall vertices (`nextwall` or coincident `(x, y)`) with adjacent sectors! Specifically:
   - **`sec=99`** is a 4-wall sliding block **inside multi-loop hole sector `122`** (`shared_nw=4`).
   - **`sec=70` and `sec=87`** share a vertex with each other and both move on `rx=112`.
   - **`sec=28` and `sec=30`** are the **ROR pair `data1=10`** (`UpStack`/`LowStack`), both triggered at level start by **`kChannelLevelStart (7)` → `spr=51` (`wT=6`) → `tx=102`**!
   - When moving any wall vertex in `TranslateSector`, we MUST move every coincident `(nextwall/point2)` vertex across all adjacent sectors (`DragPoint` semantics) and mark **every affected sector** dirty so triangulation never tears or leaves holes!
2. **Non-zero initial states (`state=1`):** **`sec=26` (`617`), `sec=70` (`616`), `sec=87` (`614`)** start with `state=1` (`busy = 65536`).
3. **Unused `marker1 = 65535`:** `sec=26` stores `-1` as unsigned `65535`. Always bounds-check `marker0`/`marker1` against `sprites.len()`.
4. **Zero marked walls on `614` (`sec=65`, `sec=90`):** Both have `fwd=0, rev=0` (`moving_verts=0`). In `sec=65`, sprites `37` (`cstat=0x419d`) and `38` (`cstat=0x219d`) carry the `8192`/`16384` attachment flags and drive `tx=101` — `TranslateSector` still moves attached sprites even when 0 walls move.
5. **Single linear-wave sector:** Only **`sec=125`** uses `busyWaveA/B = 1/1` (all other `100` `XSECTOR`s use `0/0` cosine S-curve).
6. **`kCmdLink` masters with `bTA=0` followers:** `sec=50 → 51` (`617`) and `sec=95 → 97` (`600`) propagate `busy` directly via `kCmdLink (5)`.
7. **`kCmdNumberic` (`64`/`65`):** All `9` occurrences (`sec=12, 69, 88, 114, 128, 134, 148, 149` with `64`; `sec=154` with `65`) transmit to **`tx=2` (`kChannelSecretFound`)**.
8. **Zero `marker0`/`marker1` sharing** across distinct motion sectors, and zero `marker0 == 0`.
9. **Note on `XSprite.health`:** All `E1M1` enemies store `health = 0` in `.MAP` (runtime HP is seeded from `dudeInfo` on spawn, Phase 3); `XSprite.health` is still decoded as **12 bits** per `db.cpp:1264` for props/custom maps.

### 3.4 `kWallGib (511)` Breakable Walls (`6` = `3` Two-Sided Portal Pairs)

| Pair | Wall A (`sec`, `pic`) | Wall B (`sec`, `pic`) | `overpic` | `data` (gib) | `vec` | `cstat` A / B |
|---:|---|---|---|---|---:|---|
| 1 | `180` (`sec=22`, `421`) | `784` (`sec=90`, `1011`) | `263` | `12` | `1` | `0x2dd` / `0x2d5` |
| 2 | `184` (`sec=23`, `421`) | `792` (`sec=90`, `1011`) | `263` | `12` | `1` | `0x2dd` / `0x2d5` |
| 3 | `490` (`sec=60`, `20`) | `1163` (`sec=123`, `109`) | `263` | `12` | `1` | `0x2dd` / `0x2d5` |

*(All `6` walls are shootable (`vector=1`), two-sided, masked breakable portals; breaking either wall clears `cstat & ~(1 | 16 | 64)` on **both** `wall` and `next_wall` per `triggers.cpp:662-690`.)*

### 3.5 Keys, Locked Doors, Switches (`20`/`21`/`22`) & Exit Chain

- **Keys live on `XWALL`s in E1M1 (NOT `XSector` or switch sprites!):**
  - **Skull Key (`item 100`, `spr=545`, `sec=145`, `pic=2552`)** unlocks `key=1` (`mask = 1 << 0`): `XWALL`s **`410, 411, 412, 413, 417, 418, 419, 420`** (`sec=55`, `tx=105`, `cmd=3` → rotating double doors `sec=50` & `sec=51`).
  - **Dagger Key (`item 103`, `spr=547`, `sec=80`, `pic=2555`)** unlocks `key=4` (`mask = 1 << 3`): `XWALL`s **`821, 822, 823, 829, 830, 831`** (`sec=94`, `tx=115`, `cmd=3` → sliding door `sec=94`).
  - *Note:* `spr=544` (`lt=202`, `sec=145`, `key=1`) and `spr=546` (`lt=202`, `sec=82`, `key=4`) are key-carrying enemies (drop keys on death in Phase 3); standalone keys `545` and `547` exist directly on the map!
  - `spr=406..409, 411, 512` (`lt=416` `GibObj`, `sec=59`/`90`) have `locked=1` (`rx=160..162`).
- **Level Exit (`kChannelLevelExitNormal = 4`):**
  - **Live exit switch:** `spr=537` (`sec=111`, `lt=20` Toggle, `pic=318`, `push=1`, `tx=4`, `cmd=1`, `d1=200, d2=200`).
  - **Orphaned exit switch:** `spr=175` (`sec=31`, `lt=20`, `rx=117`, `tx=4`, `cmd=1`) — `tx=117` has **0 senders** in `E1M1.MAP`.
- **Switch sprite summary (`35` total):**
  - Pushable in-world switches (`push=1`): `spr=163` (`tx=112`), `spr=275/276` (`tx=123`), `spr=277/278` (`tx=124`), `spr=537` (`tx=4` exit).
  - Shootable in-world switches (`vec=1, imp=1`, `t1=1`): `spr=132` (`tx=114`), `spr=279` (`tx=144`), `spr=280` (`tx=129`), `spr=281` (`tx=127`), `spr=282` (`tx=130`), `spr=283` (`tx=131`), `spr=503` (`tx=128`), `spr=505` (`tx=147`).
  - Invisible logic relays (`pic=0`, `sec=31`/`153`): `spr=51` (`rx=7 → tx=102`), `spr=54` (`rx=7 → tx=104`), `spr=214` (`rx=120 → tx=119`), `spr=320..322` (combo `22`), `spr=363..371`, `spr=539` (`rx=8 → tx=122`), `spr=541/542` (`rx=105 → tx=166 → tx=169`).
  - **All** `20` (Toggle), `21` (OneWay), and `22` (Combo modulo counter dial, `triggers.cpp:475-499`) work via `trTriggerSprite` / `OperateSprite`.

---

## 4. State Architecture & `World` ↔ `Scene` Synchronization

### 4.1 Core `pkg/sim` Data Structures (`caps: []`, zero `unsafe`)

```blood
namespace sim

@derive(Copy, Eq)
pub struct SectorId { pub raw: u16 }
@derive(Copy, Eq)
pub struct WallId { pub raw: u16 }
@derive(Copy, Eq)
pub struct XIdx { pub raw: u16 }
@derive(Copy, Eq)
pub struct SpriteId {
    pub index: u16,
    pub gen: u16, // initialized to 1u16; {0, 0} reserved as SpriteId.NONE
}

pub const SPRITE_NONE: SpriteId = SpriteId { index: 0u16, gen: 0u16 }
pub const TICKS_PER_SEC: u32 = 30u32
pub const K_TICS_PER_FRAME: u32 = 4u32 // 120 Hz Blood clock / 30 Hz sim tick

pub struct ActorStore {
    pub alive: Vec<bool>,
    pub gen: Vec<u16>,
    pub pos_x: Vec<i32>,
    pub pos_y: Vec<i32>,
    pub pos_z: Vec<i32>,
    pub vel_x: Vec<i32>,
    pub vel_y: Vec<i32>,
    pub vel_z: Vec<i32>,
    pub ang: Vec<i16>,
    pub sect: Vec<SectorId>,
    pub stat: Vec<u8>,       // kStatDecoration=0, kStatItem=3, kStatThing=4, kStatProjectile=5, kStatDude=6, kStatInactive=7, kStatMarker=10, kStatFlare=14, kStatPathMarker=16
    pub kind: Vec<i16>,      // sprite.lotag (type)
    pub picnum: Vec<i16>,
    pub cstat: Vec<u16>,
    pub shade: Vec<i8>,
    pub pal: Vec<u8>,
    pub clipdist: Vec<u8>,
    pub xrepeat: Vec<u8>,
    pub yrepeat: Vec<u8>,
    pub xoffset: Vec<i8>,
    pub yoffset: Vec<i8>,
    pub owner: Vec<SpriteId>,
    pub hp: Vec<i32>,        // fixed-point HP (16 = 1 display HP)
    pub timer: Vec<u16>,     // flare stick lifetime, etc.
    pub target: Vec<SpriteId>,
    pub target_z: Vec<i32>,
    pub goal_ang: Vec<i16>,
    pub xspr_idx: Vec<XIdx>,
    pub seq_id: Vec<i16>,
    pub seq_frame: Vec<u8>,
    pub seq_timer: Vec<u16>,
    free_list: Vec<u16>,
}

pub struct SectorMotion {
    pub base_wall_x: Vec<i32>,     // seeded raw, then single-sector re-snapshot AFTER trInit() -65536 pre-shift
    pub base_wall_y: Vec<i32>,
    pub base_ceil_z: Vec<i32>,
    pub base_floor_z: Vec<i32>,
    pub base_sprite_x: Vec<i32>,   // seeded raw, then single-sector re-snapshot AFTER trInit() -65536 pre-shift
    pub base_sprite_y: Vec<i32>,
    pub base_sprite_z: Vec<i32>,
    pub vertex_groups: Vec<Vec<u16>>, // built via DragPoint nextwall/point2/lastwall ring walk (NOT raw XY!)
    pub wall_to_sec: Vec<u16>,        // reverse lookup wall_idx -> owning sector
    pub active: Vec<BusyEntry>,       // { sec: u16, delta_busy_per_120hz: i32, busy: i32, kind: u8 }
}

pub struct EventQueue {
    pub rx_buckets: Vec<RxEntry>,     // sorted by rx_id (0..4095)
    pub bucket_head: Vec<u16>,        // len 4097
    pub delayed: Vec<DelayedEvent>,   // { due_tick: u32, target_type: u8, target_idx: u16, cmd: u8, causer: SpriteId }
}

pub struct PlayerState {
    pub sprite_id: SpriteId,
    pub x: i32, pub y: i32, pub z: i32,
    pub vx: i32, pub vy: i32, pub vz: i32,
    pub ang: i32,         // 0..2047
    pub pitch_q16: i32,   // clamped +/- 80 deg in Build slope units
    pub sect: SectorId,
    pub posture: u8,      // 0=stand, 1=swim, 2=crouch
    pub on_ground: bool,
    pub hp: i32,          // 1600 = 100 HP (16 raw = 1 displayed)
    pub armor_basic: i32, pub armor_body: i32, pub armor_fire: i32, pub armor_spirit: i32,
    pub keys_mask: u32,   // bit (k - 1) for key 1..7
    pub has_weapon: [bool; 4], // 1=Fork, 2=Flare, 3=Shotgun
    pub cur_weapon: u8,
    pub next_weapon: u8,
    pub weapon_state: i8,
    pub weapon_qav: i16,
    pub weapon_timer: i32, // 120 Hz ticks remaining
    pub qav_callback: u8,
    pub ammo: [i32; 12],   // index 1=flares, 2=shells
    pub bob_phase: u32,
    pub bob_amp: i32,
    pub msg_id: u32,
    pub msg_timer: u16,
    pub dead: bool,
    pub level_exited: bool,
}

pub struct Rng { pub state: u32 } // deterministic xorshift32 under @overflow(wrap)

pub struct World {
    pub tick: u32,
    pub clock_120: u32,
    pub geo: formats.BloodMap,     // live mutable sectors/walls/x_* (NO full-map clone!)
    pub ror_links: Vec<RorPairSim>,
    pub actors: ActorStore,
    pub motion: SectorMotion,
    pub events: EventQueue,
    pub player: PlayerState,
    pub rng: Rng,
    pub pending_audio: Vec<AudioEvent>,
    pub dirty_sectors: Vec<u32>,
    pub cascade_overflows: u32,
    pub level_exit: bool,
    pub secret_count: u16,
}
```

- `ActorStore.is_live(id: SpriteId) -> bool`: returns `id.gen != 0u16 && id.index.to_u64() < alive.len() && alive[i] && gen[i] == id.gen`.
- On despawn: `alive[i] = false`, `gen[i] = next_gen(gen[i])` (`@overflow(wrap)`: `g + 1u16`, skipping `0u16` → `1u16`), push `i` to `free_list`.
- **`trInit()` exact sequence (CRITICAL, `triggers.cpp:817-854, 2144-2258`):** Avoid circularity and double-shifting shared vertices (`sec=70 ↔ sec=87`) by following this exact two-phase init on `b2_sim_reset`:
  - **(a) Seed baselines & `DragPoint` ring table BEFORE the sector loop:**
    1. Seed `base_wall_x/y`, `base_sprite_x/y/z`, `base_ceil_z`, and `base_floor_z` from the raw authored `.MAP` (`triggers.cpp:2177-2204`).
    2. Build `vertex_groups` using **`DragPoint`'s exact `nextwall`/`point2`/`lastwall` ring walk** (`triggers.cpp:817-854`) — do **NOT** merge by raw coincident `(x, y)` coordinates, which can falsely weld unrelated touching corners!
  - **(b) Sector loop (`triggers.cpp:2200-2259`):** Set `xsec.busy = xsec.state << 16`. For every `614`/`616`/`617` sector (both `state == 0` and `state == 1`):
    1. Call `TranslateSector(i, 0, -65536, ...)` using its marker(s) (`m0` & `m1` for `614`/`616`; `m0` only for `617`; `bAllWalls = (type == 616 || type == 617)`; guard `marker1 == 65535` on `617`).
    2. Re-snapshot **ONLY `sector[i]`'s own wall range (`wall_ptr .. wall_ptr + wall_num`) and own sprites** (`setBaseWallSect(i)` / `setBaseSpriteSect(i)`, lines `2144-2162, 2243`) — do **NOT** re-snapshot neighbor walls reached via `vertex_groups` (that would double-shift shared vertices like `sec=70 ↔ sec=87`!).
    3. Reapply `TranslateSector(i, 0, xsec.busy, ...)` to restore `state == 1` sectors (`sec=26, 70, 87`) to their authored positions.
    4. Fall through to **`ZTranslateSector(i, xsec, xsec.busy, 1)`** (lines `2247-2251`).
  - **(c) `600` & `602` init quirk:** `trInit()` also runs `ZTranslateSector(i, xsec, xsec.busy, 1)` for **`602` (`kSectorZMotionSprite`)**, even though `VSpriteBusy` (`triggers.cpp:1209-1255`) does **not** call `ZTranslateSector` during runtime motion.
- **`b2_sim_reset` player spawn Z:** Seed `player.z` (feet Z) from **`get_floor_z_of_slope(geo, start_sector, start_x, start_y)`**, NOT raw `map.header.start_z` (`0` placeholder in `E1M1.MAP`!).

### 4.2 Three Critical Integration Seams (`World` ↔ `Scene` ↔ `Session`)

#### Seam #1 — Live `BloodMap` Ownership (Zero Full-Map Cloning)
`pkg/scene/scene.blood` expects `map: formats.BloodMap` in `Scene.rebuild_dirty(mut sc, map, ts)`.
- **Design:** `World` **owns `geo: formats.BloodMap`** (moved out of `Session.map` when `b2_sim_reset` enters play mode, or `Session` keeps `baseline_map: Option<formats.BloodMap>` strictly for instant `b2_sim_reset` while `World.geo` holds the live mutated clone created **once** on reset — `~111 KB` for `E1M1`, zero per-tick cloning!).
  - Even better for free-cam / no-sim compatibility: when `Session.world` is `.Some(w)`, `Scene.rebuild_dirty(mut sc, w.geo, s.tiles)` borrows `w.geo` directly with zero copy! When `Session.world` is `.None` (free-cam mode), `Session.map` is used identically to Phase 1.
  - Note on `blood 0.0.19` disjoint field borrows: inside `Session`, splitting `let (world, sc) = ...` or taking `s.scene` out via `match move s.scene` (exact pattern already used in `pkg/wasm/scene_exports.blood:204-213`!) guarantees the borrow checker accepts simultaneous `mut sc` and immutable `w.geo` with zero `unsafe`.

#### Seam #2 — Live `ActorStore` ↔ `Scene.build_sprites`
In Phase 1, `Scene.build_sprites` iterates `map.sprites`. In Phase 2, **flares, dead/picked-up items, broken props, and moving `8192`/`16384` sprites** live in `World.actors`, NOT `World.geo.sprites`!
- **Design:** Add a clean overload in `pkg/scene/sprites.blood` (keeping Phase 1's `build_sprite_quads` intact):
  ```blood
  pub fn Scene.build_sprites_slice(
      sc: Scene,
      map: formats.BloodMap,
      ts: formats.TileSet,
      sprites: [formats.Sprite],
      cam_x: f32, cam_y: f32, cam_z: f32, cam_yaw: f32,
      stack_id: i32,
      mut out_verts: Vec<SceneVertex>,
  ) -> SpriteCounts
  ```
  - `World.export_render_sprites(mut out: Vec<formats.Sprite>)` copies only live, visible, non-player actors (skipping `player.sprite_id` so the player never clips their own camera!) into a reusable `render_sprites_scratch: Vec<formats.Sprite>` buffer on `Session` (`~559` × `44` B ≈ `24 KB`, zero heap alloc per frame!).
  - **CRITICAL:** In Play mode (`Session.world` is `.Some(w)`), `b2_scene_build_sprites` **must pass `w.geo` (NOT stale `Session.map`!)** as the `map` argument so sector `visibility` and moved geometry match the live simulation!
  - **Bonus:** Zero circular dependency (`pkg/sim` depends on `pkg/formats` and `pkg/scene`; `pkg/scene` never imports `pkg/sim`).

#### Seam #3 — `Scene.rebuild_dirty` Resize, `ror_pairs` Refresh & `B2_ERR_OVERFLOW (-10)` Handshake
Inspecting `pkg/scene/scene.blood:260-367` revealed two exact Phase 2 traps:
1. **Flush door vertex-count changes:** When a closed door opens from flush (`cz == ncz` → `0` upper-wall verts to `6` verts) or finishes opening flush (`6` → `0`), `overwrite_span` returns `false`, triggering **`needs_full = true`**. `rebuild_dirty` calls `rebuild_all_geometry(...)` — **which also mutates `sc.draw_ranges`, `sc.ror_links`, and total vertex counts** — and clears/repopulates `sc.dirty_ranges` with `(pass, 0, pass.len())`.
2. **Dynamic `ror_pairs` (`offset_gl`, `clip_y`) updates:** In `E1M1`, Pair `data1 = 10` (`sec=28` / `sec=30`) is **both an ROR pair and a moving `614` sector**! Extend `RorPair` in `pkg/scene/ror.blood` with **`up_x: i32, up_y: i32, low_x: i32, low_y: i32`** (captured from the marker sprites at partition time). Whenever a dirty sector is an `UpStack` or `LowStack` sector (`sc.is_up_stack_sec[si] || sc.is_low_stack_sec[si]`), `Scene.rebuild_dirty` re-evaluates `snap_z` at those fixed marker `(x, y)` coordinates from live `floor_z`/`ceil_z`, updates `sc.ror_pairs` (`offset_gl`, `up_clip_y`, `low_clip_y`), and if any `snap_z` changed forces **`needs_full = true`** + **`sc.full_rebuild_pending = true`** so `sc.ror_links` are regenerated and JS re-fetches `rorLinks`!
- **Two-part fix (Wave 2b/2c):**
  1. In `pkg/scene/scene.blood`, track `pub full_rebuild_pending: bool` on `Scene` (set when `needs_full == true` OR any `ror_pair` endpoint moved, cleared when `take_dirty_ranges` drains). Also check `sc.dirty_ranges.len() > cap_triples` in `b2_scene_dirty_ranges` — **if `full_rebuild_pending` is true OR `dirty_ranges` overflows `out.len() / 3`, return `B2_ERR_OVERFLOW (-10)`** (and clear `full_rebuild_pending` + `dirty_ranges`).
  2. In `web/gl_renderer.js` (`syncDirtyScene(wasm)`):
     - Call `wasm.sceneDirtyRanges()` once per frame after `simTick`.
     - If `{ overflow: true }` → call `reuploadSceneGeometry(wasm)` (fetches fresh `sceneStats()`, `sceneDrawRanges()`, `rorLinks()`, and calls `gl.bufferData` on all 4 pass VBOs — **no** `b2_scene_build()` call needed because `Scene` is already rebuilt!).
     - Else for each `{ pass, startVert, countVert }` → call `wasm.sceneCopyVertsRange(pass, startVert, countVert)` and patch strictly that span with `gl.bufferSubData(gl.ARRAY_BUFFER, startVert * 36, bytes)`.
  - *Optimization note (optional follow-up):* Moving sectors like `614`/`616`/`617` that translate vertices without changing wall counts stay on the fast `bufferSubData` path (`< 0.2 ms`); only doors crossing exact flush Z trigger the rare 1-frame full VBO re-upload (`~0.55–0.90 MiB` on `E1M1`, `< 0.5 ms` on desktop GPU).

### 4.3 `blood 0.0.19` Constraints & Bug Workarounds

- **`caps: []`, zero `unsafe`** in `pkg/formats`, `pkg/scene`, `pkg/sim`.
- **`@repr(C) @derive(Copy)`** on ABI structs (do **NOT** use `@derive(abi.C)` — `abi.C` is an external package not in our workspace!). Verify struct sizes with `std.mem.size_of` unit tests and serialize explicitly via LE byte helpers (`write_u32_le`, `write_i32_le`, `write_f32_le`, `write_i16_le`, `write_u16_le`).
- **`@overflow(wrap)`** on all fixed-point, RNG, hashing, CRC32, and generation-counter math.
- **BUG-001** (`docs/blood-bugs.md`): Use `provide { std.sys.SystemFs } { ... }` (layer name) in tests reading `assets/`.
- **BUG-002**: Shift counts must match LHS operand type (`1u8 << idx.to_u8()`, `x >> 4u32`).
- **BUG-003**: Use `v.slice_mut(start, end)` instead of `v.view_of_mut()[start..end]`.
- **Single-writer `.blood/` lock:** Run `blood check` / `blood lint` / `blood test` / `mise run ci` sequentially inside a worktree.

---

## 5. Two-Phase `30 Hz` Simulation Tick & `WorldCmd` Queue (`pkg/sim`)

### 5.1 Deterministic Execution Order

```text
sim_tick(mut world, assets, input):
  world.tick += 1
  world.clock_120 += 4
  let cmds: Vec<WorldCmd> = Vec.new()

  // Phase A: Pure read + kinematic integration (appends WorldCmds; never mutates cross-entity links)
  1. step_player(mut world, assets, input, mut cmds)       // posture, accel/friction, clip_move, ROR CheckLink, use/enter/exit sector triggers
  2. step_sector_motions(mut world, mut cmds)              // advance active busy entries, pushmove crush, emit kCmdLink / completion events
  3. step_events_due(mut world, mut cmds)                  // drain EventQueue entries with due_tick <= world.tick
  4. step_weapons(mut world, assets, input, mut cmds)      // advance QAV timer by 4 @ 120Hz, fire callbacks > 0, emit raycast / flare spawn / audio
  5. step_projectiles(mut world, mut cmds)                 // move active flares, collision/stick/timer/burn
  6. step_pickups_and_proximity(mut world, mut cmds)       // auto-pickup keys (100,103) / ammo / health inside radius
  7. step_seq_effects(mut world, mut cmds)                 // advance non-actor SEQ visual effects (Phase 2: flare sparks/smoke)

  // Phase B: Deterministic FIFO command application (cascade depth cap = 8)
  apply_commands(mut world, assets, cmds)
  // After Phase B:
  //   - Flush world.dirty_sectors into Scene.mark_sector_dirty(sec)
  //   - Call Scene.rebuild_dirty(mut sc, world.geo, ts)
  //   - Build HudSnapshot (64 B) from world.player + world.level_exit
```

### 5.2 `enum WorldCmd`

```blood
@derive(Copy)
pub enum WorldCmd {
    FireEvent {
        src_type: u8,       // 0=wall, 3=sprite, 6=sector, 255=system
        src_idx: u16,
        tx_id: u16,
        cmd: u8,
        causer: SpriteId,
        delay_ticks: u16,
    },
    SetSectorState { sec: SectorId, state: u8, causer: SpriteId },
    SetWallState { wall: WallId, state: u8, causer: SpriteId },
    SetSpriteState { sprite: SpriteId, state: u8, causer: SpriteId },
    DamageActor { target: SpriteId, dmg: i32, dmg_type: u8, causer: SpriteId },
    DamagePlayer { dmg: i32, dmg_type: u8, causer: SpriteId },
    PickupItem { sprite: SpriteId, kind: i16 },
    SpawnMissile { kind: i16, x: i32, y: i32, z: i32, vx: i32, vy: i32, vz: i32, ang: i16, sect: SectorId, owner: SpriteId },
    DespawnActor { target: SpriteId },
    KillWallGib { wall: WallId },
    PlaySfx { sfx_id: i32, chan_id: i32, x: i32, y: i32, z: i32, flags: u8, vol: u8, pitch_q16: i32 },
    LevelExit { secret: bool },
    MarkSectorDirty { sec: SectorId },
}
```

- **Cascade depth cap = `8`:** Phase B processes `cmds` as a FIFO queue tracking `(cmd, depth)`. Commands generated while executing a command at `depth` get `depth + 1`. Immediate (`delay_ticks == 0`) `FireEvent` chains exceeding `depth == 8` are dropped and increment `world.cascade_overflows` (preventing infinite `txID ↔ rxID` loops). Delayed events (`delay_ticks > 0`) are enqueued in `world.events.delayed` with `due_tick = world.tick + delay_ticks` and start fresh at `depth = 0` on their due tick.
- **Liveness checks:** Every command targeting a `SpriteId` checks `world.actors.is_live(target)` immediately before mutating.

---

## 6. Build Collision, Player Physics & ROR Traversal

### 6.1 Collision Primitives (`pkg/sim/collision.blood`)

1. **`inside(geo, x, y, sect) -> bool`:** Build even-odd ray-cast across all walls in `sect.wall_ptr .. sect.wall_ptr + sect.wall_num` (correctly handles all `13` multi-loop hole sectors in `E1M1`).
2. **`update_sector(geo, x, y, z, hint_sect) -> SectorId`:**
   - Test `hint_sect` first (`inside` + `ceil_z(x,y) <= z <= floor_z(x,y)` with small tolerance).
   - Test 1-hop portal neighbors (`next_sector >= 0`).
   - BFS across portals (visited bitset, cap `255` sectors).
   - Last-resort full linear scan if `hint_sect` is invalid; return `hint_sect` if outside map.
3. **`get_z_range(geo, x, y, z, sect, radius) -> (ceil_z, floor_z, ceil_hit, floor_hit)`:**
   - Sample exact `heinum` slopes (`scene.get_ceil_z_of_slope` / `scene.get_floor_z_of_slope`) at `(x, y)` in `sect` and any passable portal neighbor overlapped by circle `(x, y, radius)` (tightest `max(ceil_z)` and `min(floor_z)`).
4. **`clip_move(geo, x, y, z, dx, dy, sect, radius, step_up_z, headroom_z) -> ClipMoveResult`:**
   - `radius = clipdist << 2` (player `clipdist = 0x30 = 48` → **`192` Build XY units**).
   - Up to **`3` slide iterations** (`clipmoveboxtracenum = 3`, `actor.cpp:5001`).
   - Blocking walls: 1-sided (`next_sector < 0`), `CSTAT_WALL_BLOCK (1)` on 2-sided walls, or portal where **`neighbor_floor_z < z_feet - step_up_z`** (equivalently `z_feet - neighbor_floor_z > step_up_z`, Build `+Z` down!) or `neighbor floor_z - neighbor ceil_z < headroom_z` or `ceil_z` blocks step.
   - Blocking sprites: live actors with `CSTAT_SPRITE_BLOCK (1)` (cylinder radius = `clipdist << 2`, Z extents overlap `[z_top, z_bot]`).
   - Segment-vs-circle pushback with **normal projection sliding** and **corner-snag prevention** (when two blocking walls meet at an acute corner and pushback alternates, clamp displacement to zero rather than oscillating or tunneling).
5. **Two Separate Crush Paths — `pushmove` vs `VDoorBusy`:**
   - **Path A — `pushmove` squeeze (`player.cpp:1988-1995`, `actor.cpp:4470-4484`):** Called after `step_sector_motions` whenever the player's sector (or a neighbor) moved. Attempts to push the actor out of intersecting walls/sprites. If `pushmove` returns `-1` or leaves `sect == -1`, apply unconditional `kDamageFall (0)` crush damage: **`500 << 4` (`8,000` raw HP)** for player (`player.cpp:1989, 1995`), **`1000 << 4` (`16,000` raw HP)** for dudes/things (`actor.cpp:4474, 4481`) — clamped cleanly to `hp`.
   - **Path B — `VDoorBusy` moving-plane crush (`triggers.cpp:1270-1338`):** Checked inside `VDoorBusy` when `busy` moves to close (`onCeilZ > offCeilZ` / `onFloorZ < offFloorZ`, or reverse) onto the highest sprite in `sec`:
     - If `xsec.crush` is set and `sprite.hp > 0`: deal `kDamageFall` **`(xsec.data == 0 ? 500 : xsec.data) << 4`**.
     - If `xsec.interruptable` is set (or `xsec.crush && hp > 0`): **reverse/bounce `busy`** by `step = abs(delta_busy_per_120hz / 2) * 4` clamped to `[0, 65536]` — **subtract `step` when `a2 > busy`, add `step` when `a2 < busy`** (fixing NBlood's sign quirk in `triggers.cpp:1265-1268, 1291, 1325`, where `vbp` is signed from `state`, so `1291` subtracts negative `vbp` when `state == 0`). If `xsec.interruptable && xsec.crush && hp <= 0`, return status `2` to flip busy velocity.
     - Note: in `actor.cpp:5000-5001`, missile movement temporarily sets `clipmoveboxtracenum = 1` (single hit, no wall sliding!) and restores `clipmoveboxtracenum = 3` immediately afterward — mirror this in `pkg/sim` by passing `max_iters = 1` for projectiles vs `3` for actors/player.

### 6.2 Exact `30 Hz` Player `POSTURE` Physics (`player.cpp:129-145`, `actor.cpp:4306-4310`)

Verified from `NBlood/source/blood/src/player.h:90-106` and `player.cpp:129-137` (`gPostureDefaults[kModeHuman]`):

| Constant | Stand (`0`) | Swim (`1`) | Crouch (`2`) | Notes |
|---|---:|---:|---:|---|
| `frontAccel` / `sideAccel` / `backAccel` | `0x4000` | `0x1200` | `0x2000` | Per-tick accel impulse |
| `pace[0]` / `pace[1]` | `14` / `17` | `14` / `17` | `22` / `28` | Walk / run bob cadence |
| `bobV` / `bobH` | `24` / `16` | `24` / `16` | `24` / `16` | Camera bob amplitude |
| `swayV` / `swayH` | `32` / `80` | `32` / `80` | `16` / `40` | Weapon sway amplitude |
| `eyeAboveZ` | `0x1600` (`5,632`) | `0x1400` (`5,120`) | `0x800` (`2,048`) | Eye above feet (`352` XY @ `16:1`) |
| `weaponAboveZ` | `0x1200` (`4,608`) | `0x1000` (`4,096`) | `0x600` (`1,536`) | Ray/flare spawn Z above feet |
| `normalJumpZ` | **`-0xbaaaa` (`-764,586`)** | `0x5b05` | `0` | Exact `30 Hz` `vz` impulse |
| `pwupJumpZ` | `-0x175555` | `0` | `0` | Jump boots |

Per-tick (`30 Hz`) integration:
- **Horizontal velocity:** Apply forward/strafe input rotated by `ang` (`run` doubles input accel). Apply Blood-style exponential ground damping (`vx -= vx >> 3` ≈ `0.875/tick` when grounded, softer in air/water). Move via `clip_move` with `step_up_z = 4096` (`16 << 8`) and `headroom_z = (posture == 2 ? 0x2000 : 0x3800)` (player bounding height tuned cleanly against E1M1 doorways).
- **Vertical velocity & gravity (exact `actor.cpp:4592-4632` order!):**
  1. If `vz != 0`: apply **`feet_z += vz >> 8` BEFORE calling `get_z_range`** (and add **`+16`** to query radius `wd` for the player per `actor.cpp:4592-4593`!).
  2. Call `get_z_range(geo, x, y, feet_z, sect, wd)` and compute sprite extents `[top, bottom]`.
  3. If airborne (`bottom < floor_z`, non-underwater): apply **`feet_z += 455; vz += 58254`** (`((58254 * 4) / 2) >> 8 == 455`, exact match to `actor.cpp:4629-4630`!).
  4. Clamp `feet_z` to `[ceil_z + player_height, floor_z]`; landing zeroes `vz` and sets `on_ground = true`.
  5. Jump input when `on_ground`: `vz = posture.normalJumpZ`, `on_ground = false`.
- **View bob / pitch / death / restart:**
  - `bob_phase` advances by `pace[run]` scaled by speed; small sine vertical bob applied to eye Z and weapon `(x, y)` sway.
  - Pitch clamped to `±80°` (Build slope units converted to radians for `HudSnapshot.pitch_rad`).
  - Death (`hp <= 0`): `dead = true`, `msg_id = 4`, drop `eye_z` smoothly down to `feet_z - 0x400`, freeze movement/weapons; pressing `Use` / `Jump` / `R` calls `b2_sim_reset`.

### 6.3 ROR `CheckLink` Vertical Teleportation (`warp.cpp:183-250`)

Both verified `E1M1` ROR pairs (`kMarkerUpStack = 11` / `kMarkerLowStack = 12`):
- **Pair `data1 = 0`:** `UpStack` spr `140` (`sec=90`, `xy=(19968, 38912)`, `snap_z=-12288`) ↔ `LowStack` spr `0` (`sec=65`, `xy=(19456, 38400)`, `snap_z=-8192`) → **`up - low = (+512, +512, -4096)`** (GL: `(+8.0, +4.0, +8.0)`).
- **Pair `data1 = 10`:** `UpStack` spr `47` (`sec=28`, `xy=(-7552, 30592)`, `snap_z=-10240`) ↔ `LowStack` spr `46` (`sec=30`, `xy=(-13440, 33664)`, `snap_z=-43008`) → **`up - low = (+5888, -3072, +32768)`** (GL: `(+92.0, -32.0, -48.0)`).

Exact `check_link(world, mut x, mut y, mut z, mut sect) -> bool` rule (run after vertical integration for **both player and projectiles**):
1. If `sect` owns an `UpStack` marker: `z_link = get_floor_z_of_slope(geo, sect, x, y)`. If **`z_link <= z`**:
   - Switch `sect = low_sec`.
   - `x += low.x - up.x; y += low.y - up.y`.
   - `z_link2 = get_ceil_z_of_slope(geo, low_sec, x, y)`.
   - `z += z_link2 - z_link`.
2. Else if `sect` owns a `LowStack` marker: `z_link = get_ceil_z_of_slope(geo, sect, x, y)`. If **`z_link >= z`**:
   - Switch `sect = up_sec`.
   - `x += up.x - low.x; y += up.y - low.y`.
   - `z_link2 = get_floor_z_of_slope(geo, up_sec, x, y)`.
   - `z += z_link2 - z_link`.
3. **Important:** Also ensure `get_z_range` **ignores** the portal floor of an `UpStack` sector / ceiling of a `LowStack` sector when checking vertical travel (otherwise the player stands on top of the water/crypt aperture and never falls through!).

---

## 7. Triggers, `eventq` & All 6 E1M1 Sector Types

### 7.1 `rxID` Bucket Dispatch & Channels (`eventq.h`, `eventq.cpp:263-525`)

- Build `rx_buckets` sorted by `rx_id` (`0..4095`) on `World` init across all `XSECTOR`, `XWALL`, and `XSPRITE` objects with `rx_id > 0`.
- `bucket_head[ch]` indexes `[bucket_head[ch] .. bucket_head[ch + 1])`.
- Special system channels:
  - `kChannelLevelStart (7)`: fired automatically on tick `1` (`kCmdOn`) — activates `E1M1` `spr=51` → `tx=102` (train/crypt ROR `sec=28` & `sec=30`) and `spr=54` → `tx=104`!
  - `kChannelLevelExitNormal (4)`: emits `WorldCmd.LevelExit { secret: false }`, sets `player.level_exited = true`, `msg_id = 3`.
  - `kChannelLevelExitSecret (5)`: emits `WorldCmd.LevelExit { secret: true }`.
  - `kChannelSecretFound (2)`: increments `world.secret_count` (triggered by `kCmdNumberic` `64`/`65`).
- Command IDs (`COMMAND_ID`):
  - `kCmdOff (0)`, `kCmdOn (1)`, `kCmdState (2)` (resolves to source state `0/1`), `kCmdToggle (3)`, `kCmdNotState (4)` (inverse source state), `kCmdLink (5)` (**`LinkSector` (`triggers.cpp:1776-1801`)** calls `VSpriteBusy` / `VDoorBusy` / `HDoorBusy` / `RDoorBusy` directly with source `busy` for `602`/`600`/`614|616`/`617` — required for `50→51` and `95→97`; **`LinkSprite` (`1803-1825`)** copies `data1` from source sprite for `kSwitchCombo (22)` and evaluates `state = (data1 == data2 ? 1 : 0)`!), `kCmdLock (6)`, `kCmdUnlock (7)`, `kCmdToggleLock (8)`, `kCmdStopOff (9)`, `kCmdStopOn (10)`, `kCmdStopNext (11)`, `kCmdNumberic (64..255)`.
- **`Set*State` idempotency & event cancellation (`triggers.cpp:85-163`):** All three (`SetSpriteState`, `SetWallState`, `SetSectorState`) **early-return `0`** when `(busy & 0xffff) == 0 && state == nState`, and call **`evKill(idx, objType, causerID)`** before posting any new auto-return event!
- Trigger modifiers respected on every `XObject`:
  - `key`: if `key > 0`, require `(player.keys_mask & (1u32 << (key - 1u32))) != 0u32` on player-initiated `Use`/`Push`; else emit `msg_id = 1` (`locked`).
  - `locked`: ignore all commands except `kCmdUnlock` and `kCmdToggleLock`.
  - `trigger_once` & `is_triggered`: ignore subsequent triggers after firing once.
  - `interruptable`: reverse `busy` velocity mid-flight when re-triggered.
  - `wait_time_a` / `wait_time_b` & **distinct auto-return rules (`triggers.cpp:98-99, 119-120, 142-161`):**
    - **`XSector` (`SetSectorState`, lines `142-161`):** Does **NOT** use `rest_state`! On transition to `state = 1`: if `stop_on` is set, clear `stop_on` & `stop_off`; else if `re_trigger_a` is set, post `kCmdOff` delayed by `(wait_time_a * 3)` ticks (`(wait_time_a * 120) / 10` @ `120 Hz`). On transition to `state = 0`: if `stop_off` is set, clear `stop_on` & `stop_off`; else if `re_trigger_b` is set, post `kCmdOn` delayed by `(wait_time_b * 3)` ticks.
    - **`XWall` / `XSprite` (`SetWallState` / `SetSpriteState`, lines `98-99, 119-120`):** Uses **`rest_state`**: if `rest_state != nState && wait_time > 0`, post `(rest_state != 0 ? kCmdOn : kCmdOff)` delayed by `(wait_time * 3)` ticks.
  - `busy_time_a` / `busy_time_b`: `delta_busy = 65536 / max(busy_time * 12, 1)` per `120 Hz` tic; advance by **`delta_busy * 4`** per `30 Hz` sim tick (matches `trProcessBusy`, `triggers.cpp:2099`).

### 7.2 `GetWaveValue` (`triggers.cpp:69-83`)

Using fixed-point/float trig matching NBlood (`phase` in `0..65536`):
- `0` (**cosine S-curve**, `100/101` E1M1 `XSECTOR`s): `0.5 - 0.5 * cos(phase / 65536 * π)` scaled to `0..65536` (`0x8000 - cos_q15(phase * 1024 >> 16)`).
- `1` (**linear**, `sec=125` in E1M1): `phase`.
- `2` (**slow-in**): `1.0 - cos(phase / 65536 * π/2)` scaled to `0..65536`.
- `3` (**slow-out**): `sin(phase / 65536 * π/2)` scaled to `0..65536`.

### 7.3 Exact Formulas for All 6 E1M1 Sector Types

| Type | NBlood Name | Motion Formula (`t = GetWaveValue(busy, wave) / 65536.0`) | Dirty Marking & Special Rules |
|---:|---|---|---|
| `600` | `kSectorZMotion` | **`VDoorBusy` (`triggers.cpp:1258-1355`):** `ceil_z = off_ceil_z + mulscale16(on_ceil_z - off_ceil_z, w)` (if delta != 0); same for `floor_z`. | Mark `sec` + all `next_sector` portal neighbors dirty. Run `VDoorBusy` moving-plane crush/bounce (§6.1 Path B) and post-motion `pushmove` squeeze (§6.1 Path A). |
| `602` | `kSectorZMotionSprite` | **`VSpriteBusy` (`triggers.cpp:1209-1256`):** For sprites inside `sec`: if `cstat & 8192`, `z = base_z + mulscale16(on_floor_z - off_floor_z, w)`; if `cstat & 16384`, `z = base_z + mulscale16(on_ceil_z - off_ceil_z, w)`. | Does **NOT** call `ZTranslateSector` during motion (only `trInit()` falls through to `ZTranslateSector` at line `2250`). |
| `614` | `kSectorSlideMarked` | **`HDoorBusy` (`triggers.cpp:1357-1383`) & `TranslateSector` (`856-980`):** **Linear unwrapped** `interpolate(m0.ang, m1.ang, w)` (`ang`, **NO `& 2047`!**) and position `(vc, v8) = lerp(m0.xy, m1.xy, w)`. Exact transform order from `(base_wall_x, base_wall_y)`: **(1) `RotatePoint(±vbp, m0.x, m0.y)` via `dmulscale30r` (`trig.cpp:47-53`), (2) translate by `±(vc - m0.x, v8 - m0.y)`** (`+` for `cstat & 16384`, `-` for `32768`, plus `point2` if `(p2.cstat & 49152) == 0`). **Also call `ZTranslateSector(sec, xsec, busy, nWave)`** (line `1372`). | Propagate via `DragPoint` ring `motion.vertex_groups[wi]`; mark `sec` + owning sectors + portal neighbors dirty! **Skip `kStatMarker (10)` and `kStatPathMarker (16)`** in `TranslateSector` / `ZTranslateSector` (`triggers.cpp:933-942`). Attached sprites (`8192`/`16384`): transform from `base_sprite_x/y` + incremental `ang = (ang ± v14) & 2047` (`16384` uses vanilla `sprDy = a4` quirk, `triggers.cpp:876, 958`). If `xsec.Drag` (`964-978`): incrementally move/rotate grounded non-wall/floor sprites (`!(cstat & 48) && floorZ <= bottom`). |
| `616` | `kSectorSlide` | Identical to `614` (`HDoorBusy`) with **`bAllWalls = true`** (moves ALL walls from `base_wall_x/y`, linear unwrapped `m0.ang → m1.ang`, `ZTranslateSector`, sprite `8192`/`16384`/`Drag`). | Same `DragPoint` `vertex_groups` + neighbor dirty marking (handles `sec=99` inside hole sector `122`!). |
| `617` | `kSectorRotate` | **`RDoorBusy` (`triggers.cpp:1385-1410`):** Pivot `(m0.x, m0.y)`. **Linear unwrapped** `vbp = interpolate(0, m0.ang, w)` (do **NOT** mask `m0.ang` with `& 2047` — masking `-512` to `1536` spins `sec=26`/`sec=50` `270°` the wrong way!). Rotate ALL walls (`bAllWalls = true`) from `(base_wall_x, base_wall_y)` via `RotatePoint(vbp, m0.x, m0.y)` (`dmulscale30r`). Guard `m1 == 65535` (unused). **Also call `ZTranslateSector(sec, xsec, busy, nWave)`** (line `1399`). | Same `DragPoint` `vertex_groups` + neighbor dirty marking (handles `sec=26` and linked double doors `50`↔`51`!). |
| `604` | `kSectorTeleport` | On `OperateTeleport` (`enter=1`): move entering player/dude to `m0 = (dest.x, dest.y)`, `z += dest_sec.floor_z - src_sec.floor_z`, `ang = dest.ang`, `sect = dest.sectnum`. | Check `m0 < sprites.len()` and valid `dest.sectnum`. No geometry dirty mark needed. |

**`kWallGib (511)` (`triggers.cpp:662-690`):** On `kCmdOn` / `kCmdWallImpact`, set `xwall.state = 1`, clear `cstat &= ~(1 | 16 | 64)` on **both** `wall` and `next_wall`, mark both owning sectors dirty (`needs_full` rebuild removes the masked quad!).

**Switches (`20` Toggle, `21` OneWay, `22` Combo):**
- `20` (`kSwitchToggle`): toggles `state` `0↔1`, fires `tx_id` with `command`.
- `21` (`kSwitchOneWay`, `triggers.cpp:458-474`): `kCmdOff → 0` (SFX `data2`), `kCmdOn → 1` (SFX `data1`), **default → `rest_state ^ 1`** (plays `data1` if new `state == 1`, else `data2`).
- `22` (`kSwitchCombo`, `triggers.cpp:475-499`): **modulo counter dial**! On `kCmdOff`, `data1 -= 1` (if `< 0`, wrap `+= data3`); on default, `data1 += 1` (if `>= data3`, wrap `-= data3`). **Guard `data3 <= 0`** to avoid invalid modulo/infinite wrap. Emit SFX `data4` (`-1` channel), forward `kCmdLink` if `command == kCmdLink && tx_id > 0`, and set **`state = (data1 == data2 ? 1 : 0)`** (`SetSpriteState`).
*(Note: NBlood's `OperateSprite` `triggers.cpp:450-499` does **NOT** shift switch `picnum ± 1` when `busy_time == 0`.)*

---

## 8. Weapons, `QAV` Playback, Hitscan & Flare Projectiles

### 8.1 Weapon FSMs (Exact `NBlood/source/blood/src/weapon.cpp` Rules)

Player starts `E1M1` with **Pitchfork (`1`)** equipped (`has_weapon = [false, true, false, false]`, or in Phase 2 playtest mode optionally allow `1`/`2`/`3` debug grant toggle + real map pickups for Flare Gun `43` / Sawed-Off `41` / Flares `76` / Shells `68` so both authentic pickup play and immediate testing work seamlessly!).

| Slot | Weapon | Ammo Idx | Raise QAV | Idle QAV | Fire QAV(s) | Lower QAV | Callback Action (`cb > 0` only!) | SFX IDs (emitted) |
|---:|---|---:|---|---|---|---|---|---|
| `1` | Pitchfork | `-1` (inf) | `0` `FORKUP` | `1` `FORKIDLE` | `2` `PFORK` (fire & alt) | `3` `FORKDOWN` | `cb=1` (`f=2`): 4× `kVectorTine` rays, offsets `(-120,-40,+40,+120)`, **shared** `Random2(2000)` on `dx, dy, dz` (`weapon.cpp:1066-1072`), `dmg=17<<3` (136) dudes / `17<<4` (272) props, `maxDist=1152` | — |
| `2` | Flare Gun | `1` (flares) | `41` `FLARUP` | `42` `FLARIDLE` | `43` `FLARFIR2` | `44` `FLARDOWN` | `cb=1` (`f=1`): spawn `kMissileFlareRegular (301)`, consume `1` flare (**ignore `cb=-1`!**) | `420` (fire only in `FireFlare`, `weapon.cpp:1413`; `422` is emitted on missile spawn in `actor.cpp:6301`) |
| `3` | Sawed-Off Shotgun | `2` (shells) | `50` `SHOTUP` | `51` `SHOTI3` (`st=1`), `52` `SHOTI2` (`st=2`), `53` `SHOTI1` (`st=3`) | `54` `SHOTF1` (`st=3→2`), `55` `SHOTF2` (`st=2→1`), `56` `SHOTF3` (`st=3→1` alt), `57` `SHOTL1` (reload) | `58` `SHOTDOWN` | `SHOTF1/2` `cb=1`: `16× kVectorShell` (`dmg=4<<4`), spread `Random3(1500), Random3(1500), Random3(500)` (`weapon.cpp:1229-1231`), `-1` shell. `SHOTF3` `cb=2`: `32× kVectorShellAP` (`dmg=6<<4`), spread `Random3(2500), Random3(2500), Random3(1500)` (`weapon.cpp:1236-1238`), `-2` shells. `SHOTL1` `cb=1`: shell eject FX | `410` (reload), `411` (single), `412` (alt double) |

Shotgun `weapon_state` transitions (verified `weapon.cpp:560-586, 945-979, 2446-2462, 2587-2603`):
- Raise: `ammo > 1 → st=3 (SHOTI1)`, `ammo == 1 → st=2 (SHOTI2)`, `ammo == 0 → st=1 (SHOTI3)`.
- Primary fire: `st=3 → st=2, SHOTF1`; `st=2 → st=1, SHOTF2`.
- Alt fire: `st=3 → st=1, SHOTF3` (both barrels!); `st=2 → st=1, SHOTF2`.
- Idle update when `st=1` and `ammo >= 1`: play `57 SHOTL1`, SFX `410`, then transition to `st=3` (`ammo > 1`) or `st=2` (`ammo == 1`).

### 8.2 `QAV` Playback & `DrawFrame` Rules (`weapon.cpp:260-311`, `qav.cpp:44-140`)

- **`StartQAV` order (CRITICAL for frame-0 callbacks like `SHOTF1`, `SHOTF2`, `SHOTF3`!):**
  1. Set `weapon_qav = qav_id`, `weapon_timer = qav.duration`, `qav_callback = cb_kind`.
  2. Call `QAV::Play(start = -4, end = 0)` **BEFORE** decrementing `weapon_timer`! (In `qav.cpp:96-102`, `start < 0` yields `frame = (start + 1) / tpf = 0`, firing `frame[0]` callbacks immediately!)
  3. Decrement `weapon_timer -= 4` (`kTicsPerFrame`).
- **Subsequent `30 Hz` ticks (`WeaponProcess` → `WeaponPlay`):**
  1. Compute `nTicks = qav.duration - weapon_timer`.
  2. Call `QAV::Play(start = nTicks - 4, end = nTicks)` (when `start >= 0`, `frame = start / tpf + 1`; **guard `frame >= 0 && frame < n_frames`** so `tpf < 4` never out-of-bounds!). Fire `callback_id` **strictly when `callback_id > 0`**.
  3. Decrement `weapon_timer -= 4`.
- **Render cursor (`weapon.cpp:267-275`):** If `weapon_timer == 0`, loop idle QAVs using **`clock_120 % qav.duration`** (**guard `qav.duration > 0`**; else `qav.duration - weapon_timer`). Compute `frame_idx = clamp(cursor / qav.ticks_per_frame, 0, qav.n_frames - 1)` (guard `ticks_per_frame > 0`).
- Emit up to `8` `QavQuad` structs for `TILE_FRAME` entries with `picnum > 0`:
  - Base screen origin from `WeaponDraw` (`qav.cpp:73`): **`(160 + sway_x + tile.x, 200 + sway_y + tile.y)`** (virtual `320×200`; **MUST add `tile.x` / `tile.y` so multi-tile frames don't collapse onto `(160, 200)`!**).
  - If `(stat & 0x100) != 0`: `angle = (angle + 1024) & 2047; stat &= ~0x100; stat ^= 0x4` (180° + **`RS_YFLIP`** = X-flip!).
  - **`kQavOrientationLeft (16384)` → `RS_ALIGN_L (256)`** (`qav.cpp:56-57`): widescreen left-edge screen anchor (no-op at classic 4:3 `320×200`/`640×480` — **NOT** tile-pivot `RS_TOPLEFT (16)`!).
  - `scale = tile.z / 65536.0` (handles `SHOTF3`'s `77824 = 1.1875×` zoom!).
  - `angle_rad = (angle * 2π) / 2048.0` (handles `SHOTL1`'s `1920 = -22.5°` tilt!).
  - `shade = clamp(sector_shade + tile.shade, -128, 127)` (preserves `SHOTF3`'s `-128` fullbright!).
  - **`palnum` fallback (`qav.cpp:71-72`):** If caller `palnum <= 0`, use `tile.palnum`!
  - **Exact `RS_TRANS_MASK (0x21)` precedence (`screen.cpp:196-203`, `palette.cpp:556-580`):**
    - `(stat & 0x21) == 0x00` or `0x20` (`RS_TRANS1` clear) → opaque (`alpha = 1.0`).
    - `(stat & 0x21) == 0x01` (`RS_TRANS1` only) → set `bit2` (`def[0]`, `alpha = 1.0 / 3.0`).
    - `(stat & 0x21) == 0x21` (`RS_TRANS1 | RS_TRANS2`) → set `bit3` (`def[1]`, `alpha = 2.0 / 3.0`).
  - Pack `stat_flags`: `bit0=xflip` (unused by raw `TILE_FRAME.stat`, kept for symmetry), **`bit1=yflip (RS_YFLIP = 0x4)`**, `bit2=trans33 (0x01)`, `bit3=trans67 (0x21)`, `bit4=align_l (RS_ALIGN_L = 256, widescreen no-op at 4:3)`.

### 8.3 `raycast_world` (Hitscan & Use-Ray)

Used by Pitchfork (`max_dist = 1152`), Shotgun (`16`/`32` pellets), and player `Use` (`max_dist = 1024`).
- 2D portal-walking DDA starting at `(eye_x, eye_y, eye_z, start_sect)` along `(dx, dy, dz)`:
  - Intersect ray against all walls of current sector; pick nearest forward wall intersection **`t_wall`**.
  - **Mid-sector sloped plane intersection:** Solve ray-vs-floor-slope and ray-vs-ceiling-slope plane equations directly in `(x, y, z)` to obtain `t_floor` / `t_ceil`, and compare **`t_plane < t_wall`** (do **not** only test Z at `t_wall`, which misses mid-sector steep slopes!).
  - **ROR crossing (explicit sign, `offset = up - low`):**
    - **`UpStack → LowStack`** (ray hits `UpStack` floor slope): **subtract** `offset` (`x += low.x - up.x; y += low.y - up.y; z += z_link2 - z_link`) and continue in `low_sec`.
    - **`LowStack → UpStack`** (ray hits `LowStack` ceiling slope): **add** `offset` (`x += up.x - low.x; y += up.y - low.y; z += z_link2 - z_link`) and continue in `up_sec`.
  - If hitting a 2-sided portal at `t_wall`: check upper/lower solid face (`rz < ncz` or `rz > nfz`), **`CSTAT_WALL_BLOCK_HITSCAN (64)`**, `kWallGib (511)` (`vec=1`), or `trigger_vector` walls (**do NOT block solely on visual mask bit `CSTAT_WALL_1WAY (32)`**); otherwise step into `next_sector` (hop cap `64`).
  - Test live actors in visited sectors (`kStatDude=6`, `kStatThing=4`, plus shootable switches `20`/`21`/`22` with `vector=1`) using cylinder-vs-ray (`radius = clipdist << 2`, Z extents `[top, bot]`). Return closest hit across wall/plane/sprite.
  - Note on `kWallGib (511)`: hit emits `KillWallGib { wall }`.

### 8.4 Flare Projectile (`kMissileFlareRegular = 301`)

Verified from `NBlood/source/blood/src/actor.cpp:1517-1525, 3743-3777, 4987-5048`:
- `picnum = 2424`, `velocity = 3145728` → **`3145728 >> 12 = 768` Build XY units/tick @ `30 Hz`** (`actor.cpp:4987-4988`, NOT `~1024`!), `xrepeat = 32`, `yrepeat = 32`, `shade = -128` (fullbright!), `clipdist = 32`.
- Each tick: ray-sweep / `clip_move(..., max_iters = 1)` from `old_pos → new_pos` (handles ROR crossing via `check_link` so flares fly through portals!).
- **2-sided `triggerVector` wall check (`actor.cpp:5032-5048`):** If a flare hits a 2-sided wall (`vdi == 4`, `z` between neighbor `cz..fz`) whose `XWall.trigger_vector` is set, trigger **`kCmdWallImpact`** (so flares break **`kWallGib (511)`** portals!). If `CSTAT_WALL_BLOCK_HITSCAN (64)` is cleared by breaking the wall, allow the flare to continue moving across (`i-- > 0` retry).
- On wall/plane hit: stop, emit impact sparks/audio, despawn (Phase 2) — or on prop/actor hit: deal `(20 + rng % 10) << 4` damage + trigger `Vector`/`Impact` `XSPRITE`s (including `WallCrack` `408` switches `spr=79, 80, 87, 410`!).
- On flesh actor hit (Phase 3 AI): change `picnum = 2123`, `stat = kStatFlare (14)` (`common_game.h:167`), attach via `target`, `target_z`, `goal_ang`, burn timer `480` ticks (`120 Hz` → `120` ticks @ `30 Hz`).
- Lifetime safety cap: despawn after `300` ticks (`10 s`).

---

## 9. WASM ABI & WebGL2 Phase 2 Extensions (`pkg/wasm`, `web/`)

### 9.1 New Phase 2 `b2_*` Exports (`pkg/wasm/sim_exports.blood`)

All Phase 0 and Phase 1 `24` exports remain unchanged. Phase 2 adds **`4` exports** (total **`28`** `b2_*` exports):

| Export | Signature | Contract & Return Value |
|---|---|---|
| `b2_sim_reset` | `(h: u64) -> i32` | Initializes `World` from `Session.map` (keeps baseline copy for reset), runs `trInit()` `-65536` pre-shift, rebuilds `Scene`, fires `kChannelLevelStart (7)` queued for tick 1, clears `pending_audio` & dirty queue. Returns `0` (`B2_OK`), `B2_ERR_NO_RFF (-4)` if `BLOOD.RFF` is not loaded (needed for `QAV`/`SEQ` lumps), `B2_ERR_NO_MAP (-7)` if no map is loaded, or `B2_ERR_BAD_HANDLE (-1)`. |
| `b2_sim_tick` | `(h: u64, input_bits: u32, move_fwd: i32, move_side: i32, yaw_delta: i32, pitch_delta: i32, mut hud_out: [u8]) -> i32` | Runs one `30 Hz` tick, syncs `World.dirty_sectors` → `Scene.rebuild_dirty`, writes `64`-byte `HudSnapshot` into `hud_out`. `input_bits`: `bit0=fire`, `bit1=alt_fire`, `bit2=use`, `bit3=jump`, `bit4=crouch`, `bit5=run`, `bit6=prev_wpn`, `bit7=next_wpn`, `bits8..11=weapon_slot (1..3)`, `bit12=grant_test_weapons (debug)`. `move_fwd`/`move_side`: `-127..127`. `yaw_delta`/`pitch_delta`: Build angle units (`2048 = 360°`). Returns pending `AudioEvent` count `>= 0`, `B2_ERR_BAD_HANDLE (-1)`, `B2_ERR_NO_MAP (-7)` if `Session.world` is `.None`, or `B2_ERR_BUFFER_TOO_SMALL (-8)` if `hud_out.len() < 64`. |
| `b2_sim_pop_audio` | `(h: u64, mut out: [u8]) -> i32` | Drains up to `out.len() / 28` `AudioEvent` structs (`28` B each). Returns count drained `>= 0` (`0` if `Session.world` is `.None`), or `B2_ERR_BAD_HANDLE (-1)`. |
| `b2_qav_quads` | `(h: u64, mut out: [u8]) -> i32` | Writes up to `8` `QavQuad` structs (`32` B each; requires `out.len() >= 256` or returns `B2_ERR_BUFFER_TOO_SMALL (-8)`). Returns quad count `0..8` (`0` if `Session.world` is `.None`), or `B2_ERR_BAD_HANDLE (-1)`. |

**Updated Phase 1 export & reload behavior in Play mode:**
- **`load_rff_into`, `load_art_into`, & `load_map_into` (`pkg/wasm/exports.blood`):** Clear **`s.world = .None`** and **`s.render_sprites_scratch.clear()`** alongside `s.scene = .None` so stale simulation state never survives an RFF, ART, or map reload!
- `b2_scene_build_sprites`: when `Session.world` is `.Some(w)`, reads live visible non-player actors from `w.actors` **and passes `w.geo` (NOT stale `Session.map`!)** via `Scene.build_sprites_slice` (Seam #2).
- `b2_scene_dirty_ranges`: returns `B2_ERR_OVERFLOW (-10)` if `sc.full_rebuild_pending` is set **or** `sc.dirty_ranges.len() > out.len() / 3` (clearing `full_rebuild_pending` and `dirty_ranges`), signaling JS to refresh `sceneStats`, `drawRanges`, `rorLinks`, and re-upload all 4 pass VBOs (Seam #3).
- `b2_scene_copy_verts`: already accepts `(pass, start, out)` — used directly for both full re-upload (`start=0`) and `gl.bufferSubData` partial patches (`start=start_vert`).

**`std.hot` lease safety:** Every new `@export` taking a slice (`hud_out`, `out`) uses `try_box_lease<Session>` + unconditional `rc: i32` + `box_restore<Session>(move lease, move session)` with **no `?`, no early `return`, and no reachable traps** inside the lease scope (identical to `pkg/wasm/scene_exports.blood`).

### 9.2 Exact `@repr(C) @derive(Copy)` Wire Layouts

Serialized with explicit little-endian writers (verified by `std.mem.size_of` unit tests in `pkg/sim` & `pkg/wasm`).

#### `QavQuad` — **`32` bytes** (align `4`)
| Offset | Size | Type | Field | Notes |
|---:|---:|---|---|---|
| `0` | `4` | `i32` | `tile_id` | ART picnum (`> 0`) |
| `4` | `4` | `f32` | `center_x` | Virtual `320×200` X (`WeaponDraw` origin `160`) |
| `8` | `4` | `f32` | `center_y` | Virtual `320×200` Y (`WeaponDraw` origin `200`) |
| `12` | `4` | `f32` | `scale_x` | Q16 `z / 65536.0` |
| `16` | `4` | `f32` | `scale_y` | Q16 `z / 65536.0` |
| `20` | `4` | `f32` | `angle_rad` | `(angle * 2π) / 2048.0` |
| `24` | `1` | `i8` | `shade` | Clamped `-128..127` |
| `25` | `1` | `u8` | `pal_id` | PLU layer `0..14` |
| `26` | `2` | `u16` | `stat_flags` | `bit0=xflip`, **`bit1=yflip (0x4 RS_YFLIP)`**, `bit2=trans33 (0x01)`, `bit3=trans67 (0x21)`, `bit4=align_l (RS_ALIGN_L = 256, 4:3 no-op)` |
| `28` | `4` | `u32` | `_pad` | Zero |

#### `AudioEvent` — **`28` bytes** (align `4`)
| Offset | Size | Type | Field | Notes |
|---:|---:|---|---|---|
| `0` | `4` | `i32` | `sfx_id` | `SOUNDS.RFF` SFX ID (e.g. `410`, `411`, `412`, `420`) |
| `4` | `4` | `i32` | `chan_id` | `-1` = unkeyed one-shot |
| `8` | `12` | `f32[3]` | `pos` | GL world position `(x, y, z)` |
| `20` | `1` | `u8` | `flags` | `bit0=is_3d`, `bit1=loop`, `bit2=stop_existing` |
| `21` | `1` | `u8` | `vol` | `0..255` |
| `22` | `2` | `u16` | `_pad` | Zero |
| `24` | `4` | `i32` | `pitch_q16` | `0` = use SFX default |

#### `HudSnapshot` — **`64` bytes** (align `4`)
| Offset | Size | Type | Field | Notes |
|---:|---:|---|---|---|
| `0` | `4` | `i32` | `health` | Displayed HP (`raw_hp >> 4`, `0..200`) |
| `4` | `4` | `i32` | `armor_basic` | |
| `8` | `4` | `i32` | `armor_body` | |
| `12` | `4` | `i32` | `armor_fire` | |
| `16` | `4` | `i32` | `armor_spirit` | |
| `20` | `4` | `i32` | `weapon_id` | `1`=Fork, `2`=Flare, `3`=Shotgun |
| `24` | `4` | `i32` | `ammo_cur` | `-1` = infinite |
| `28` | `4` | `i32` | `ammo_reserve` | |
| `32` | `4` | `u32` | `keys_mask` | `bit (k - 1)` for keys `1..7` (`Skull=bit0`, `Dagger=bit3`) |
| `36` | `4` | `u32` | `cur_sector` | Live player sector index |
| `40` | `4` | `u32` | `msg_id` | `0=none`, `1=locked`, `2=pickup`, `3=level_exit`, `4=dead` |
| `44` | `12` | `f32[3]` | `eye_pos` | GL eye `(x, y, z)` |
| `56` | `4` | `f32` | `yaw_rad` | Camera yaw (matching `mat4LookDir`) |
| `60` | `4` | `f32` | `pitch_rad` | Camera pitch (`±80°`) |

### 9.3 Fixed `30 Hz` Accumulator Loop (`web/play_loop.js`)

- Add **`Play E1M1`** tab alongside `3D Free-Cam`, `2D Map`, `Tile Viewer`.
- Fixed timestep `SIM_DT = 1 / 30`, clamped frame delta `<= 0.1 s`, **`maxCatchUpTicks = 4`** (prevents spiral-of-death on backgrounded tabs).
- Accumulate `mouseYawDelta` / `mousePitchDelta` across RAF frames and convert to integer Build angle units (`Math.round((rad * 2048) / (2 * Math.PI))`) on each `simTick`, carrying fractional remainder so slow mouse moves never vanish!
- Buffer edge-triggered inputs (`use`, `jump`, `prev_wpn`, `next_wpn`, `weapon_slot`) until consumed by the next `simTick`.
- Drain `simPopAudio()` each tick (stored/logged in Phase 2 debug counter; routed to `web/audio.js` in Phase 3).
- Call `glRenderer.syncDirtyScene(wasm)` once per rendered frame after ticks finish, then render using `hud.eyePos`, `hud.yawRad`, `hud.pitchRad`, `curStack = wasm.cameraStack(hud.curSector)`, and draw `qavQuads` on top.

### 9.4 `qav_prog` 2D Overlay Shader (`web/gl_qav.js`)

- Drawn inside the `640×480` (or native) offscreen FBO **after** main world + ROR + translucent passes, with **`gl.DEPTH_TEST` disabled**, `gl.CULL_FACE` disabled, `gl.BLEND` enabled (`SRC_ALPHA, ONE_MINUS_SRC_ALPHA`).
- Reuses `u_atlas`, `u_tile_meta`, `u_plu`, and `u_pal` (zero duplicate textures!).
- For each `QavQuad` (up to `8`):
  - Read tile dims `(w_px, h_px)` and `picanm` `(x_ofs, y_ofs)` (cached in JS from `b2_tile_info` during `buildAtlas`!).
  - Virtual `320×200` quad corners centered at tile pivot shifted by `(-x_ofs, -y_ofs)`. **When `bit1` (`RS_YFLIP = 0x4`) is set, negate local quad Y (reflecting `picanm.y_ofs` about the pivot as well — do NOT only flip UV `v`!)**. Scale by `(scale_x, scale_y)`, **rotate by `angle_rad`** (for `SHOTL1`'s `1920 = -22.5°` reload tilt!). (`bit4` = `RS_ALIGN_L` widescreen left-edge anchor is a no-op at classic 4:3 `320×200`/`640×480`.)
  - Map virtual `320×200` → NDC: `ndc_x = (vx / 160.0) - 1.0`, `ndc_y = 1.0 - (vy / 100.0)` (scales cleanly to both `640×480` via `sx=2.0, sy=2.4` and native resolution!). **CRT aspect & rotation sign note:** Rotate in virtual `320×200` space (Y-down clockwise = positive Build angle!) **before** multiplying by `(sx = 2.0, sy = 2.4)` — matching classic Build's intentional `1.2` non-square pixel-aspect shear on `SHOTL1`.
  - Fragment shader samples `u_atlas` with `xflip` (`bit0`) only (**no** UV `v` flip when `bit1` already negated local quad Y on CPU — avoids double-flipping!), discards index `255`, shades via `u_plu[clamp(shade, 0, 63), pal_id]` (negative `shade` like `SHOTF3`'s `-128` clamps to row `0` = fullbright!), resolves `u_pal[u_cur_pal]`, applies alpha `1/3` (`bit2`: `stat & 0x21 == 0x01`) or `2/3` (`bit3`: `stat & 0x21 == 0x21`).

### 9.5 Code-File `< 1,000` Line Split Plan

Three existing files are already close to the 1,000-line hard cap and **must** be split before Phase 2 additions:

| Current File (Lines) | Phase 2 Split Modules | Target LOC Each |
|---|---|---:|
| `pkg/formats/map.blood` (`742`) | `pkg/formats/map_xtypes.blood` (full `XSector`/`XWall`/`XSprite` structs & decoders) + `pkg/formats/map.blood` (header, geometry, `validate_map_crc32`) | `~340` + `~600` |
| `web/gl_renderer.js` (`822`) | `web/gl_atlas.js` (shelf packer, `u_tile_meta`, `picanm` anims, `x_ofs/y_ofs` cache, `PLU`/`PAL`/`TRANS`) + `web/gl_qav.js` (`qav_prog` shader & overlay draw) + `web/gl_renderer.js` (FBO, world/sky/ROR passes, `syncDirtyScene`) | `~300` + `~180` + `~560` |
| `web/host.js` (`859`) | `web/input.js` (Pointer Lock, mouse remainder accumulator, keyboard/edge buffers) + `web/play_loop.js` (`30 Hz` accumulator, `Play E1M1` tick, minimal numeric HUD DOM) + `web/host.js` (mode tabs, asset/IDB orchestration, UI bindings) | `~180` + `~200` + `~620` |
| `pkg/wasm/scene_exports.blood` (`502`) | Add **`pkg/wasm/sim_exports.blood`** (`b2_sim_reset`, `b2_sim_tick`, `b2_sim_pop_audio`, `b2_qav_quads`) | `~300` |
| `web/wasm_client.js` (`651`) | Add `simReset`, `simTick`, `simPopAudio`, `qavQuads`, `sceneCopyVertsRange` (stays **`~780` lines**, safely `< 1,000`) | `~780` |

Every file in `pkg/` and `web/` remains comfortably under `800` lines.

---

## 10. Worktree Wave Plan (Waves 2a, 2b, 2c) & Verification Gates

Waves execute **strictly sequentially** where files overlap (`pkg/formats/map.blood`, `pkg/wasm/*`, `web/*`). Run `mise run ci` sequentially because `blood` holds a single-writer lock on `.blood/`.

### 10.1 File Ownership & Deliverables

| Wave | Branch | Exact File Ownership | Deliverables |
|---|---|---|---|
| **Wave 2a** | `feat/formats-qav-seq` | `pkg/formats/map.blood`, `pkg/formats/map_xtypes.blood`, `pkg/formats/qav.blood`, `pkg/formats/seq.blood`, `pkg/formats/*_tests.blood` | Full 480 b `XSector` / 192 b `XWall` / 448 b `XSprite` (12-bit `health`), `validate_map_crc32`, `QAV` & `SEQ` parsers (tolerating 8 trailing bytes), zero breaking changes. |
| **Wave 2b** | `feat/sim-core` | `pkg/sim/package.blood`, `pkg/sim/{types,world,collision,triggers,motion,weapons,raycast}.blood`, `pkg/sim/*_tests.blood`, `pkg/scene/ror.blood` (`up_x/y, low_x/y` on `RorPair`), `pkg/scene/sprites.blood` (`build_sprites_slice`), `pkg/scene/scene.blood` (`full_rebuild_pending` + `ror_pairs` refresh), `pkg/scene/*_tests.blood` | Generational `SpriteId` SoA `World`, two-phase `30 Hz` `WorldCmd` tick, Build collision + `POSTURE` + `pushmove`/`VDoorBusy` crush + ROR `CheckLink`, `eventq` + `trInit()` + all 6 E1M1 sector types (`DragPoint` ring walk!) + `kWallGib` + switches `20`/`21`/`22` + exit `4`, Pitchfork/Flare/Shotgun FSMs & `raycast_world`. |
| **Wave 2c** | `feat/phase2-wire` | `pkg/wasm/{package,exports,scene_exports,sim_exports}.blood` (adding `Dep { name: "sim", caps: [] }` to `pkg/wasm/package.blood`), `pkg/wasm/exports_tests.blood`, `web/{gl_atlas,gl_qav,gl_renderer,gl_shaders,input,play_loop,wasm_client,host,index.html}`, `web/e2e_wasm_test.mjs` | Split oversized JS files first, wire `sim` dep & `4` new `b2_*` exports (`28` total), `bufferSubData` vs `B2_ERR_OVERFLOW` full re-upload, `qav_prog` 2D overlay, fixed `30 Hz` `Play E1M1` mode. |

### 10.2 Verification Gates

- **Wave 2a (`blood test pkg/formats` + `blood check` + `blood lint`):**
  - Synthetic tests: `BitReader` alignment, `QAV` bad magic/version/truncation, `SEQ` trailing bytes.
  - Real Blood 1.21 tests: `E1M1.MAP` CRC32 `0x76937196`, all `101` `XSECTOR`/`49` `XWALL`/`451` `XSPRITE` match §3 tables (`sec=28/30` markers, `sec=50/51` `kCmdLink`, `sec=26` `m1=65535`, `sec=125` `busyWave=1/1`, `wal=410..420` `key=1`, `wal=821..831` `key=4`, `spr=537` `tx=4`). All `134` `QAV` lumps parse cleanly (incl. `FORKUP`/`PFORK`/`FLARFIR2` `-1` cb/`SHOTF3` `z=77824`/`SHOTL1` `ang=1920`). All `396` `SEQ` lumps parse cleanly (`57` with `8` trailing bytes, incl. `SKULL.SEQ`).
- **Wave 2b (`blood test pkg/sim pkg/scene` + `blood check` + `blood lint`):**
  - `std.mem.size_of` asserts: `QavQuad == 32`, `AudioEvent == 28`, `HudSnapshot == 64`.
  - Generational `SpriteId` ABA protection (`gen` starts `1`, skips `0` on wrap).
  - Cascade depth cap `8` drops infinite `txID ↔ rxID` cycles cleanly.
  - Collision: wall slide (`3` iters), acute corner snag guard, multi-loop hole `sec=122`, step-up `<= 4096`, `pushmove` squeeze (`500 << 4` player / `1000 << 4` dude/thing), `VDoorBusy` crush + `interruptable` bounce, missile `clip_move(..., max_iters = 1)`.
  - `trInit()` pre-shift: `sec=26, 70, 87` (`state=1`) captured at true `busy=0` via `-65536` pre-shift, restored to `busy=65536`, zero double-shift on first toggle.
  - ROR `CheckLink` round-trip teleportation across **both** real E1M1 pairs (`90↔65` and `28↔30`), plus live `sc.ror_pairs` refresh when `sec=28`/`30` move.
  - Motion on real `E1M1`: `600` (`sec=6`), `602` (`sec=85`), `614` (`sec=4`, `sec=94`), `616` (`sec=99` inside hole `sec=122`!), `617` (`sec=50→51` linked double doors!), `604` (`sec=146 → m0=543`), `HDoorBusy`/`RDoorBusy` marker angle lerp + `ZTranslateSector`, zero vertex drift after 100 open/close cycles, `kWallGib` (`180↔784` via hitscan AND flare!), `key=1`/`key=4` locked checks, `kSwitchCombo (22)` modulo dial (`data3 <= 0` guarded), `spr=537` triggers `kChannelLevelExitNormal (4)`.
  - Weapons: Pitchfork `PFORK` `cb=1`, Flare Gun `FLARFIR2` ignores `cb=-1`, emits SFX `420` only on fire & spawns `301` (`vel = 768`), Shotgun `SHOTF1`/`SHOTF2`/`SHOTF3` **frame-0 callback fires inside `StartQAV Play(-4, 0)`** (`cb=2` double barrel) & `SHOTL1` reload; `QAV` `RS_YFLIP (0x4)` and `RS_TRANS_MASK (0x21)` unit tests.
- **Wave 2c (`mise run ci`):**
  - `web/blood2.wasm` gzipped size **`< 200 KB`** (budget headroom before Phase 3's `250 KB` ceiling).
  - `web/e2e_wasm_test.mjs`: verifies `0` imports, `3` runtime + **`28` `b2_*` exports**, `b2_sim_reset` returns `0`, `b2_sim_tick` moves player forward from E1M1 start without NaN/trap, weapon fire emits `QavQuad`s (`> 0`) and `AudioEvent`s (`b2_sim_pop_audio` drains SFX `420`/`411`/`412`), door/gib trigger flips `b2_scene_dirty_ranges` (both partial range and `B2_ERR_OVERFLOW` path).
  - **Code line-count check:** `wc -l pkg/*/*.blood web/*.js` — confirm **every** code file is `< 1,000` lines.
  - **Manual browser playtest checklist:**
    - [ ] Spawn in `E1M1` (`Play E1M1`), look/move/jump/crouch smoothly with Pointer Lock.
    - [ ] Walk down stairs/slopes and drop through both ROR pairs (`90↔65`, `28↔30`) seamlessly.
    - [ ] Push wall-door `sec=6` and shoot/use switches; confirm sliding door `sec=4`, rotating double doors `sec=50/51` (after Skull Key `100`), sliding door `sec=94` (after Dagger Key `103`), and `sec=99` inside `sec=122` move cleanly with zero wall tears or neighbor holes.
    - [ ] Shoot `kWallGib` (`180`/`184`/`490`) and verify the portal opens cleanly.
    - [ ] Fire Pitchfork, Flare Gun (sticks/sparks/triggers wall cracks), and Sawed-Off Shotgun (single, double barrel zoom + fullbright flash, `-22.5°` reload tilt).
    - [ ] Trigger exit switch `spr=537` → `msg_id=3` (`E1M1 complete`), press `R` to reset cleanly.

---

## 11. Risks, Quirks & Explicit Phase 3 Deferrals

### 11.1 Key Risks & Mitigations

| Risk | Verified Root Cause | Mitigation |
|---|---|---|
| Wall tearing during Slide/Rotate doors | `E1M1` `sec=28,30,70,87,99,125,26,50,51` share vertices (`nextwall`/coincident XY) with neighbors (`sec=99` sits inside hole `sec=122`) | Precompute `motion.vertex_groups` at reset; compute transforms strictly from `base_wall_x/y`; mark every touching sector + portal neighbor dirty |
| Door flush Z triggers vertex count change | `0 ↔ 6` upper/lower wall quads cause `overwrite_span` failure in `Scene.rebuild_dirty` | Track `full_rebuild_pending` and return `B2_ERR_OVERFLOW (-10)` from `b2_scene_dirty_ranges` so JS cleanly re-fetches `drawRanges`/`rorLinks` and re-uploads VBOs |
| ROR `CheckLink` & `get_z_range` interaction | Solid portal cap floor/ceiling would block falling through `UpStack`/`LowStack` | Ignore portal floor/ceiling in `get_z_range` when the sector owns an `UpStack`/`LowStack` marker |
| `trInit()` double-shift on `state=1` sectors | `E1M1` `sec=26, 70, 87` start at `state=1`; snapshotting raw map coords as `base_wall` shifts them 2× on first toggle | Unconditionally run `TranslateSector(i, 0, -65536, ...)` before snapshotting `base_wall`/`base_sprite`, reapply `busy = state << 16`, and fall through to `ZTranslateSector` (`triggers.cpp:2222-2251`) |
| `QAV` `RS_YFLIP`, `0x21` trans & frame-0 callbacks | `stat & 0x4` is `RS_YFLIP` (NOT `xflip`); `0x21` (`2,119` frames) is `2/3` alpha; `SHOTF1..3` fire `cb` on frame `0` | Rename `0x4` → `QAV_STAT_YFLIP` (`bit1`), decode `stat & 0x21` per `screen.cpp:196-203`, run `QAV::Play(-4, 0)` inside `StartQAV` before `weapon_timer -= 4`, ignore `cb <= 0`, rotate in `320×200` space before `1.2` pixel-aspect scale |
| `SEQ` trailing bytes | `57 / 396` retail `SEQ` lumps carry `8` extra bytes (`SKULL.SEQ` = `88` vs `80`) | Require `len >= 16 + n_frames * 8` and ignore trailing bytes |
| `blood 0.0.19` constraints | `BUG-001` (`SystemFs`), `BUG-002` (shift adopts RHS type), `BUG-003` (`slice_mut`), single-writer `.blood/` lock, `abi.C` external | Follow documented workarounds; use `@repr(C) @derive(Copy)` + LE writers; run `blood` commands sequentially |
| JS/Blood file approaching 1,000-line cap | `map.blood` (`742`), `gl_renderer.js` (`822`), `host.js` (`859`) | Split per §9.5 before adding Phase 2 logic |

### 11.2 Explicit Phase 3 Deferrals

- **`SOUNDS.RFF` parsing & WebAudio playback** (`web/audio.js`, `SFX` 8-byte/NUL name cap, `RAW` unsigned 8-bit PCM, `PannerNode`, `blood02..09.ogg` music). Phase 2 only emits and drains `AudioEvent` records.
- **Enemy AI FSMs** (`202` Cultist Shotgun `12`, `203` Zombie Axe `7`, `205` Zombie Buried `9`, `219` Bat `1`, `220` Rat `17`, plus `kStatInactive`, `dudeDeaf`, `dudeGuard`, `dudeAmbush`, and enemy key drops `544`/`546`).
- **Full item/trap catalog & explosion chains** (armor/powerup timers, TNT barrels `400`, `GibObj` `416`, `ExplodeObj` `417`, `Exploder` `459`, Tommygun/Napalm/TNT/Voodoo/Tesla/Leech).
- **Polished classic HUD** (`web/hud.js` ART tiles, fonts, mugshot/status bar; Phase 2 shows a minimal numeric readout driven by `HudSnapshot`).
- **Post-Phase 3:** `KVX` voxels, `.SMK` cutscenes, multiplayer, savegames, `.DEM` playback, *Cryptic Passage*, and Episodes 2–4.
