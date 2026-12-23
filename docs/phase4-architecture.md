# Phase 4 Architecture Specification: `blood-squared`

*100% `E1M1` Completeness: flare/projectile collision & sticking fixes, full `E1M1` arsenal (`Tommygun`, `Napalm`, `TNT`/`Prox`/`Remote`, `Spray Can`, `Guns Akimbo`), active pack-item UI & 12-slot ammo HUD, 5-way directional sprites, `710` ambient audio & `701/702/708/709/711` generators, breakable `416`/`417` FX, `XSector` light waves/panning/drag, `TRANS.TLU` translucency evaluation, skill selector (`0..4`), death tilt sequence, end-of-level intermission tally, and clean retirement of the 64-byte `HudSnapshot` compat seam.*

- **Baseline:** `main` @ `1912b4a` (`Merge branch 'feat/phase3-play'`)
- **Branch:** `feat/phase4-arch`
- **Toolchain:** `blood 0.0.19 (#5e13f0cd, store vintage #c0ae8ad1)`, `wasm32-unknown-unknown --emit cdylib`
- **Current Metrics:** **`28,445` LOC** across 88 code files | **`31` exported `b2_*` functions** | **`web/blood2.wasm`: `388,419` B raw, `143,624` B gzipped (`140.3 KiB`)**
- **Reference:** `/home/wmfeht/dev/NBlood/source/blood/src/` + retail *Blood* v1.21 (`assets/`, gitignored)

> **Line-cap note:** Per [AGENTS.md](../AGENTS.md), Markdown documentation (`*.md`) is exempt from the 1,000-line cap. **Every code file** (`*.blood`, `*.js`, `*.mjs`, `*.css`, `*.html`) must remain strictly **`< 1,000` lines** (see §7 for the proactive split plan keeping hot files `<= 800` LOC).

---

## 1. Complete `E1M1.MAP` Parity Audit

Every record below was parsed directly from retail `BLOOD.RFF` → `E1M1.MAP` (`ver=0x0700`, `rev=4597`, `start=(7658, 38271, 0)`, `ang=577`, `sect=22`, **`155` sectors, `1,498` walls, `559` sprites**) and cross-referenced against `NBlood/source/blood/src/common_game.h`, `eventq.h`, `asound.cpp`, `sectorfx.cpp`, and `endgame.cpp`.

### 1.1 Key Empirical Surprises Uncovered by Audit

1. **Brief ID correction — `41` vs `43`:** `41` is **`kItemWeaponSawedoff`** (Shotgun), **not** Flare Gun. **`43`** is **`kItemWeaponFlarePistol`** (`common_game.h:240-242`).
2. **NO `201` (`kDudeCultistTommy`) in `E1M1`:** All `12` cultists in `E1M1` are **`202` (`kDudeCultistShotgun`)**.
3. **Bloodbath-only vs Single-Player weapons/items (`lSBCT` flags):** In `E1M1` **Single Player (`l_s == 0`)**, the floor Sawed-off (`41` ×2), Tommygun (`42` ×2), Spray Can (`60` ×6), Prox (`64` ×2), Remote (`65` ×4), Voodoo (`70` ×1), Shell Boxes (`68` ×5), Tommy Drums (`72` ×5), Gas Cans (`79` ×4), Life Essence map pickups (`109` ×4), Crystal Ball (`121` ×1), and Super Armor (`144` ×1) **all have `l_s=1, l_c=1`** (Bloodbath only!). In SP:
   - You start with **Pitchfork (`47`)**, pick up **Flare Pistol (`43`, `spr=389`, `sec=65`)**, **TNT Bundles (`62` ×4: `230, 231, 485, 536`)**, **TNT Boxes (`63` ×2: `233, 387`)**, **Flares (`76` ×5)**, and **Napalm Launcher (`46`, `spr=531`)** inside Super Secret `sec=154`!
   - The **Sawed-off (`41`)** and **Shells** come from Shotgun Cultist (`202`) drops, and **Skull (`100`) / Dagger (`103`) Keys** come from `spr=544` (`key=1`) and `spr=546` (`key=4`)!
   - Phase 4 implements the full arsenal present in `E1M1` so **both** Single Player **and** Bloodbath/test-grant modes are authentic (and prepares `E1M2+`).
4. **Exact `E1M1` Secrets & `kChannelSetTotalSecrets` (`tx_id=1`):**
   - `spr=380` (`stat=0`, `lotag=708`, `sec=153`) has `rx_id=7` (`kChannelLevelStart`), `tx_id=1` (`kChannelSetTotalSecrets`), `command=75` (`kCmdNumberic (64) + 11` → **`nAllSecrets = 11`**; `eventq.cpp:393-400`).
   - There are **`11` normal secrets (`cmd=64`)**: `8` sectors (`12, 69, 88, 114, 128, 134, 148, 149`) + `3` pickup sprites (`91` lotag=`76`, `331` lotag=`125`, `388` lotag=`76`).
   - There is **`1` super secret (`cmd=65`)**: `sec=154` (holds the SP Napalm Launcher `spr=531`). Per `endgame.cpp:240-269`, super secrets increment `nSuperSecretsFound` and display `"YOU FOUND A SUPER SECRET!"` without inflating `nNormalSecretsFound / nAllSecrets`.
5. **Killable enemy count excludes Bats (`219`) and Rats (`220`):** Per `endgame.cpp:139` (`CKillMgr::AllowedType`), `E1M1` SP totals are:

| Skill | Name | `202` Cultist | `203` Zombie | `205` Buried Z | `219` Bat | `220` Rat | Total Dudes | **Killable (`CKillMgr`)** |
|---:|---|---:|---:|---:|---:|---:|---:|---:|
| `0` | Still Kicking | `4` | `3` | `3` | `0` | `8` | `18` | **`10`** |
| `1` | Pink on the Inside | `5` | `5` | `3` | `0` | `11` | `24` | **`13`** |
| `2` | Lightly Broiled | `7` | `6` | `5` | `0` | `13` | `31` | **`18`** |
| `3` | Well Done | `10` | `6` | `9` | `0` | `15` | `40` | **`25`** |
| `4` | Extra Crispy | `10` | `7` | `9` | `1` | `17` | `44` | **`26`** |

6. **ALL `9` `E1M1` ambient SFX (`710`) have `loopStart = -1` in `SOUNDS.RFF`:** `asound.cpp:90` explicitly plays them looped via `FX_PlayLoopedRaw` — the engine must **force-loop** ambient channels regardless of `SfxHeader.loop_start`.
7. **Flare collision bug confirmed in `pkg/sim/collision.blood:454`:** `clip_move_single` skips every sprite without `CSTAT_SPR_BLOCK (0x0001)`. Idle enemies in `E1M1` have `cstat = 0x0180` (`CSTAT_SPR_BLOCK_HITSCAN | CSTAT_SPR_YCENTER`) — **zero `CSTAT_SPR_BLOCK`!** So flares fly right through idle enemies and non-solid breakables (`0x01d0`/`0x0180`).
8. **`SimAssets.qavs` capacity too small:** `pkg/sim/types.blood:525` allocates only **`64`** slots, whereas Tommygun (`64..73`), Napalm (`89..92, 120..124`), TNT (`16..24`), Prox (`25..29`), Remote (`30..40`), and Spray Can (`4..15`) require up to index **`124`** (expand to **`128`**).
9. **5-way directional sprites exist on ALL `E1M1` enemies** (`picanm.extra & 7 == 1`): Zombie Axe (`1170..`, `14` base tiles), Rat (`1745..`, `4`), Bat (`1950..`, `9`), Cultist (`2825..`, `15`), Buried Zombie (`3060..`, `8`). Currently **zero** directional rotation is implemented in `pkg/scene/sprites.blood`.

### 1.2 Sectors (`155` Total) & Non-Zero `XSector` Features Used in `E1M1`

| `lotag` | Count | NBlood Enum (`common_game.h`) | Status | Phase 4 Deliverable |
|---:|---:|---|---|---|
| `0` | `128` | Normal sector | `Partial` | Light waves, panning, drag, secret `enter` triggers |
| `600` | `10` | `kSectorZMotion` (`sec=0,6,24,25,64,93,95,97,129,151`) | `Done` | Trigger `kSoundSector (709)` start/end SFX |
| `602` | `2` | `kSectorZMotionSprite` (`sec=59,85`) | `Done` | Trigger `709` SFX; keep `MOVE_FLOOR`/`MOVE_CEIL` sync |
| `604` | `1` | `kSectorTeleport` (`sec=146` → `marker0=543`) | `Done` | Verify teleport SFX/flash |
| `614` | `9` | `kSectorSlideMarked` (`sec=4,28,30,63,65,87,90,94,125`) | `Done` | Trigger `709` SFX |
| `616` | `2` | `kSectorSlide` (`sec=70,99`) | `Done` | `sec=70` has `drag=1` (carry player/actors!) |
| `617` | `3` | `kSectorRotate` (`sec=26,50,51`) | `Done` | Trigger `709` SFX |

**Non-Zero `XSector` Atmosphere/Trigger Audit (`E1M1`):**

| `XSector` Field | Sectors Used | Values / Notes | Status | Phase 4 Action |
|---|---:|---|---|---|
| `amplitude` | **`50`** | `-42..+8` (e.g. `sec=30: -16`, `sec=66: -42`, `sec=70: -42`, `sec=120/121: -42`) | `Missing` | Implement `DoSectorLighting()` (`sectorfx.cpp:113-199`) |
| `wave` | **`30`** | **`wave=7` (`flicker2`) ×28**, **`wave=9` (`flicker4`) ×2** (`sec=120,121`) | `Missing` | Implement full `GetWaveValue()` waves `0..11` |
| `freq` | **`39`** | `freq=5` (×28), `freq=6` (×9: `sec=66,71..78`), `freq=3` (×2: `sec=120,121`) | `Missing` | Phase arg: `(phase * 8) + (freq * clock_120)` |
| `phase` | **`2`** | `sec=108: 128`, `sec=113: 218` | `Missing` | Include `phase * 8` offset |
| `shade_always` | **`20`** | Always active regardless of `busy` | `Missing` | Continuous shade delta path |
| `shade_floor` / `ceil` / `walls` | **`49` each** | `sec=28` is `shade_ceil` only; `sec=124` is `floor+walls` | `Missing` | Per-surface flag masking + wall updates |
| `pan_always`, `pan_floor`, `pan_vel` | **`2`** | **`sec=79, 81`** (`fpic=376`, `pan_vel=4`, `pan_angle=0`) | `Missing` | Implement `DoSectorPanning()` (`sectorfx.cpp:265-349`) |
| `drag` | **`3`** | **`sec=70`** (`616`), **`sec=79, 81`** (conveyor/flowing floor) | `Missing` | Apply floor pan/slide velocity delta to grounded actors & player |
| `enter` | **`17`** | Includes `8` normal secrets + `1` super secret (`sec=154`) | `Partial` | Wire `kChannelSetTotalSecrets (1)` & `kChannelSecretFound (2)` |
| `wall_push` | **`3`** | `sec=0, 6, 26` | `Done` | Verify push doors trigger `709` SFX |
| `dude_lockout` | **`10`** | `sec=0,6,26,46,62,111,128,134,148,154` | `Partial` | Gate AI/enemy trigger activation |
| `interruptable` / `re_trigger_a` / `decoupled` | `7` / `14` / `1` | `sec=61` decoupled | `Done` | Keep verified |
| `underwater`, `depth`, `crush`, `damage_type`, `color`, `locked`, `key`, `wind_*`, `bob_*` | **`0`** | **None used in `E1M1.MAP`!** | `N/A` | Defer `underwater`/`damage_type` runtime wiring until `E1M2+` (keep `chokeEffect` stub in `HudSnapshot` + tint formula!) |

### 1.3 Walls (`1,498` Total) & `XWall` Audit

| `lotag` | Count | NBlood Enum | Features Used in `E1M1` | Status | Phase 4 Action |
|---:|---:|---|---|---|---|
| `0` | `1,492` | Normal wall | `43` walls have `XWall`: switches/locked pushes (`tx=100,105 key=1,115 key=4,116,125,168 dude_lockout=1,170 dude_lockout=1`), `3` empty `XWall`s (`205, 1238, 1254`) | `Done` | Verify `"LOCKED"` / key-needed HUD msg (`key=1` Skull, `key=4` Dagger) |
| `511` | `6` | `kWallGib` | `wall=180, 184, 490, 784, 792, 1163`; **all** have `data=12`, `trigger_vector=1`, `overpic=263` | `Partial` | Add `data=12` gib/glass shatter FX + SFX (`300`/`312`) on break |

No wall in `E1M1` uses `pan_always`, `pan_x_vel`, `pan_y_vel`, or `tx_id=2`.

### 1.4 Sprites (`559` Total) Across ALL `statnum`s (`0, 3, 4, 6, 10, 11, 12`)

| `stat` | `lotag` | Count | NBlood Enum (`common_game.h`) | Current Status | Phase 4 Deliverable |
|---:|---:|---:|---|---|---|
| `0` | `0` | `110` | `kSpriteDecoration` | `Done` | Apply `picanm` anims (`580,584,754,2101,3566`) |
| `0` | `1` | `8` | `kMarkerSPStart` | `Done` | Invisible marker |
| `0` | `2` | `8` | `kMarkerMPStart` | `Done` | Invisible marker |
| `0` | `11` | `2` | `kMarkerUpStack` | `Done` | ROR portal pair |
| `0` | `12` | `2` | `kMarkerLowStack` | `Done` | ROR portal pair |
| `0` | `20` | `14` | `kSwitchToggle` | `Done` | Verify `709` SFX pairing |
| `0` | `21` | `12` | `kSwitchOneWay` | `Done` | Verify exit switch `spr=537` → Intermission |
| `0` | `22` | `9` | `kSwitchCombo` | `Done` | Verify combo states |
| `0` | `30` | `5` | `kDecorationTorch` | `Done` | Ambient torch visuals |
| `0` | `701` | `3` | `kGenDripWater` (`sec=33,150×2`) | `Missing` | Spawn `kThingDripWater` (`423`) on `kCmdRepeat` (`triggers.cpp:2378`) |
| `0` | `702` | `2` | `kGenDripBlood` (`sec=66,120`) | `Missing` | Spawn `kThingDripBlood` (`424`) on `kCmdRepeat` |
| `0` | `708` | `9` | `kGenSound` (incl. `spr=380` secret count!) | `Missing` | **Critical:** `spr=380` sets `nAllSecrets=11`; others play `data2` SFX on `kCmdRepeat` |
| `0` | `709` | `17` | `kSoundSector` | `Missing` | `SectorStartSound` (`data3`/`data1`) & `SectorEndSound` (`data2`/`data4`) |
| `0` | `711` | `9` | `kSoundPlayer` (Caleb one-liners) | `Missing` | Play non-3D `data1` SFX (`3009..3300`) when triggered (`triggers.cpp:617`) |
| `3` | `41` | `2` | `kItemWeaponSawedoff` (`BB` only) | `Done` | Add Akimbo (`59..63`), shell eject FX |
| `3` | `42` | `2` | `kItemWeaponTommygun` (`BB` only) | `Missing` | Full Tommygun FSM + QAV `64..73` + brass eject |
| `3` | `43` | `2` | `kItemWeaponFlarePistol` (`1` SP, `1` BB) | `Partial` | Fix collision (`CSTAT_SPR_BLOCK_HITSCAN`), sticking, Alt starburst |
| `3` | `46` | `2` | `kItemWeaponNapalmLauncher` (`1` SP, `1` BB) | `Missing` | Full Napalm FSM + QAV `89..92,120..124` + fireball & alt bounce |
| `3` | `60` | `6` | `kItemAmmoSprayCan` (`BB` only) | `Missing` | Spray Can weapon/ammo (`slot 7`, QAV `4..15`) |
| `3` | `62` | `8` | `kItemAmmoTNTBundle` (`4` SP, `4` BB) | `Missing` | TNT Bundle throw/drop/fuse/impact (`slot 6`, QAV `16..24`) |
| `3` | `63` | `4` | `kItemAmmoTNTBox` (`2` SP, `2` BB) | `Missing` | Grants `+5` TNT (`ammo[5]`, cap `50`) |
| `3` | `64` | `2` | `kItemAmmoProxBombBundle` (`BB` only) | `Missing` | Prox bomb throw/arm/proximity trigger (QAV `25..29`, `401`) |
| `3` | `65` | `4` | `kItemAmmoRemoteBombBundle` (`BB` only) | `Missing` | Remote bomb throw/detonate (QAV `30..40`, `402`, ch `90`) |
| `3` | `68` | `5` | `kItemAmmoSawedoffBox` (`BB` only) | `Done` | Sync with full 12-slot ammo HUD |
| `3` | `70` | `1` | `kItemAmmoVoodooDoll` (`BB` only) | `Missing` | Pickup grants `ammo[9]` (defer full Voodoo QAV? See §2.6) |
| `3` | `72` | `5` | `kItemAmmoTommygunDrum` (`BB` only) | `Missing` | Grants `+50` `ammo[3]` (cap `500`) |
| `3` | `76` | `7` | `kItemAmmoFlares` (`5` SP, `2` BB; `2` secret) | `Done` | Verify secret `tx_id=2` fires on pickup |
| `3` | `79` | `4` | `kItemAmmoGasolineCan` (`BB` only) | `Missing` | Grants `+12` `ammo[4]` (cap `100`) |
| `3` | `100` | `1` | `kItemKeySkull` (`Coop`; SP drop `spr=544`) | `Done` | Pickup message + key HUD icon |
| `3` | `103` | `1` | `kItemKeyDagger` (`Coop`; SP drop `spr=546`) | `Done` | Pickup message + key HUD icon |
| `3` | `107` | `1` | `kItemHealthDoctorBag` (ALL modes) | `Partial` | Store in **pack slot `0`** (`100` charge) instead of instant heal! |
| `3` | `109` | `4` | `kItemHealthLifeEssense` (`BB`; SP drops) | `Done` | Keep `+20` HP (cap `100`) |
| `3` | `110` | `1` | `kItemHealthLifeSeed` (`sec=88` secret) | `Done` | Keep `+100` HP (cap `200`) |
| `3` | `117` | `1` | `kItemTwoGuns` (`sec=148` secret) | `Partial` | Wire Akimbo QAVs & dual fire for all supported weapons |
| `3` | `121` | `1` | `kItemCrystalBall` (`BB` only) | `Missing` | Store in **pack slot `2`**, toggleable (`3600` tics) |
| `3` | `125` | `1` | `kItemBeastVision` (`sec=130` secret) | `Partial` | Store in **pack slot `3`**, `PAL_BEAST (2)` tint when active |
| `3` | `141` | `2` | `kItemArmorBody` (`sec=12,128` secrets) | `Done` | Keep `armorData[1]` (`0x640`) |
| `3` | `142` | `1` | `kItemArmorFire` (`sec=134` secret) | `Done` | Keep `armorData[2]` (`0x640`) |
| `3` | `144` | `1` | `kItemArmorSuper` (`BB` only) | `Done` | Keep `armorData[4]` (`0xc80` ×3) |
| `3` | `145` | `1` | `kItemFlagABase` (`Teams` only) | `N/A` | Filtered out in SP/BB |
| `3` | `146` | `1` | `kItemFlagBBase` (`Teams` only) | `N/A` | Filtered out in SP/BB |
| `4` | `400` | `2` | `kThingTNTBarrel` (`spr=81,88`) | `Done` | Add `GIBTYPE_14` splinters + barrel burn fuse |
| `4` | `408` | `4` | `kThingWallCrack` (`spr=79,80,87,410`) | `Done` | Verify explosion trigger chain |
| `4` | `412` | `3` | `kThingFlammableTree` (`spr=95,100,102`) | `Partial` | Match `data1`: `0`→`SEQ 25`, `1`→`SEQ 26`, `-1`→`GIBTYPE_14`+SFX `312` |
| `4` | `416` | `129` | `kThingObjectGib` (`71` invisible `pic=0`) | `Partial` | `actActivateGibObject`: `data1..3` gibs, `data4` SFX, `drop_msg=109` (`spr=328`) |
| `4` | `417` | `30` | `kThingObjectExplode` | `Partial` | Same `data1..4` shatter/SFX + hitscan/blast destruction |
| `6` | `202` | `12` | `kDudeCultistShotgun` | `Partial` | 5-way rotation, death/kill count, gibs/blood FX |
| `6` | `203` | `7` | `kDudeZombieAxeNormal` | `Partial` | 5-way rotation, kill count, gibs/blood FX |
| `6` | `205` | `9` | `kDudeZombieAxeBuried` | `Partial` | 5-way rotation, kill count, gibs/blood FX |
| `6` | `219` | `1` | `kDudeBat` (`lSk=15`, skill `4` only) | `Partial` | 5-way rotation, excluded from kill count |
| `6` | `220` | `17` | `kDudeRat` | `Partial` | 5-way rotation, excluded from kill count |
| `10` | `3` | `11` | `kMarkerOff` | `Done` | Slide/rotate off marker |
| `10` | `4` | `11` | `kMarkerOn` | `Done` | Slide/rotate on marker |
| `10` | `5` | `3` | `kMarkerAxis` | `Done` | Rotate pivot |
| `10` | `8` | `1` | `kMarkerWarpDest` (`spr=543`) | `Done` | Teleport dest for `sec=146` |
| `11` | `459` | `15` | `kTrapExploder` | `Done` | Verify explosion chain FX |
| `12` | `710` | `23` | `kStatAmbience` (ambient sound emitter) | `Missing` | Deduplicated looping channels (`asound.cpp:51-169`) |

**Sum check:** `110+8+8+2+2+14+12+9+5+3+2+9+17+9` (`210` `stat=0`) + `2+2+2+2+6+8+4+2+4+5+1+5+7+4+1+1+1+4+1+1+1+1+2+1+1+1+1` (`71` `stat=3`) + `2+4+3+129+30` (`168` `stat=4`) + `12+7+9+1+17` (`46` `stat=6`) + `11+11+3+1` (`26` `stat=10`) + `15` (`stat=11`) + `23` (`stat=12`) = **`559`** sprites (100% exact).

### 1.5 Complete `E1M1` Ambient Sound (`stat=12`, `710` ×23) & Breakable (`416`/`417`) Dump

| `spr` | `sec` | `(x, y, z)` | `data1` (inner) | `data2` (outer) | `data3` (`SFX`) | `data4` (vol) | `rx` | `state` | `RAW` (`SOUNDS.RFF`) |
|---:|---:|---|---:|---:|---:|---:|---:|---:|---|
| `4` | `65` | `(15104,43008,22528)` | `250` | `600` | `35` | `30` | `0` | `1` | `2night` (`fmt=5`, `96,702` B) |
| `5` | `65` | `(11008,44544,20224)` | `500` | `1000` | `18` | `40` | `0` | `1` | `amb18` (`fmt=1`, `49,327` B) |
| `6` | `65` | `(7168,43008,22528)` | `250` | `600` | `35` | `30` | `0` | `1` | `2night` |
| `40` | `150` | `(-5120,30208,-8448)` | `200` | `500` | `17` | `50` | `0` | `1` | `amb17` (`fmt=1`, `20,385` B) |
| `41` | `100` | `(-2304,43008,-18688)` | `150` | `480` | `35` | `30` | `0` | `1` | `2night` |
| `56` | `30` | `(-14592,33280,-26880)` | `200` | `500` | `8` | `50` | `0` | `1` | `amb8` (`fmt=1`, `14,065` B) |
| `177` | `66` | `(22784,29696,-18688)` | `150` | `500` | `4` | `50` | `0` | `1` | `amb4` (`fmt=1`, `85,627` B) |
| `178` | `121` | `(3328,27136,-18688)` | `150` | `500` | `4` | `50` | `0` | `1` | `amb4` |
| `179` | `88` | `(17920,32512,-24320)` | `100` | `350` | `8` | `120` | `0` | `1` | `amb8` |
| `180` | `120` | `(3584,30976,-18688)` | `75` | `250` | `4` | `50` | `0` | `1` | `amb4` |
| `181` | `59` | `(4864,35584,-18688)` | `150` | `500` | `4` | `50` | `0` | `1` | `amb4` |
| `182` | `66` | `(22016,33280,-18688)` | `75` | `250` | `4` | `50` | `0` | `1` | `amb4` |
| `183` | `79` | `(16384,32768,-26880)` | `50` | `100` | `20` | `50` | `0` | `1` | `amb20` (`fmt=1`, `25,820` B) |
| `184` | `79` | `(14848,32768,-26880)` | `50` | `100` | `20` | `50` | `0` | `1` | `amb20` |
| `242` | `66` | `(19712,35328,-18688)` | `150` | `500` | `4` | `50` | `0` | `1` | `amb4` |
| `244` | `122` | `(13920,19552,-2048)` | `50` | `225` | `32` | `50` | `0` | `1` | `fire` (`fmt=5`, `89,644` B) |
| `245` | `54` | `(14176,30496,20224)` | `50` | `225` | `32` | `50` | `0` | `1` | `fire` |
| `246` | `54` | `(7296,30624,20224)` | `50` | `225` | `32` | `50` | `0` | `1` | `fire` |
| `247` | `38` | `(-9248,28352,-8448)` | `50` | `225` | `32` | `50` | `0` | `1` | `fire` |
| `264` | `59` | `(8576,37504,-18688)` | `80` | `250` | `32` | `80` | **`110`** | **`0`** | `fire` (starts OFF!) |
| `265` | `64` | `(1408,34560,-14904)` | `80` | `250` | `27` | `50` | **`111`** | **`0`** | `rain2` (`fmt=1`, `29,901` B, starts OFF!) |
| `290` | `152` | `(9472,9728,4352)` | `300` | `700` | `6` | `50` | `0` | `1` | `amb6` (`fmt=1`, `63,338` B) |
| `335` | `138` | `(29440,32000,14080)` | `300` | `500` | `35` | `50` | `0` | `1` | `2night` |

All `9` unique `data3` SFX IDs (`4, 6, 8, 17, 18, 20, 27, 32, 35`) exist in `SOUNDS.RFF` with valid `RAW` lumps. Notice `spr=264` (`rx=110`, starts `state=0`) and `spr=265` (`rx=111`, starts `state=0`) must activate dynamically when `tx=110` / `tx=111` fire.

**Breakables (`416` ×129, `417` ×30):**
- **`416` (`kThingObjectGib`):** `34` unique `picnum`s — `71` are `pic=0` (invisible `cstat=0x80d0/0x81d0/0x81e9` shatter triggers); visible props include `505, 537×4, 563×4, 575×2, 604×2, 605, 606, 617, 648, 658, 682, 685, 703, 759×2, 802×8, 804, 805, 808×2, 895, 962×2, 963, 1009×2, 1063×2, 1169, 1223, 1712, 1713, 1715×2, 1716×2, 2076, 2330×2, 2333, 2334×3`.
  - Unique `data4` SFX IDs (ALL verified in `SOUNDS.RFF`): `300` (`GLASHIT2`), `301` (`POTTERY`), `312` (`SPLNTWOD`), `313` (`SHATSTON`), `314` (`RENMETAL`), `315` (`SHRED1`), `501` (`PMETAL`), `502` (`PWOOD`), `511` (`BMETAL`), `1014` (`CULTPAN2`), `2203` (`PODDIE1`), `2205` (`PODDIE3`).
  - Only `1` breakable drops an item: **`spr=328` (`sec=80`, `pic=0`, `tx=142, rx=114, drop_msg=109` Life Essence)**.
  - Trigger-linked breakables: `spr=293..297, 299..301, 328, 406..409, 411, 500, 504, 506, 512`.
- **`417` (`kThingObjectExplode`):** `17` unique `picnum`s — `128×5, 316×2, 485, 540, 543, 607, 608, 633, 678, 703×2, 964×2, 974, 1066, 1067×7, 1068, 1719, 1726`.
  - Unique `data4` SFX IDs (ALL verified): `312, 313, 315, 502`. Zero `drop_msg`.

---

## 2. Full `E1M1` Arsenal & Flare Fixes

### 2.1 Critical Flare Gun (`43`, slot `2`) Fixes

1. **Projectile Collision Bug (`pkg/sim/collision.blood:454`):**
   - Currently `clip_move_single` checks `(cstat & CSTAT_SPR_BLOCK) == 0u16`, skipping idle enemies (`0x0180` = `CSTAT_SPR_BLOCK_HITSCAN | CSTAT_SPR_YCENTER`) and breakables (`0x01d0`).
   - **Fix:** Add a `hit_mask: u16` parameter to `clip_move` / `clip_move_single`:
     - Player/actor body movement passes `CSTAT_SPR_BLOCK (0x0001)`.
     - Projectiles (`step_projectiles`) pass **`CSTAT_SPR_BLOCK | CSTAT_SPR_BLOCK_HITSCAN (0x0101)`**.
2. **Stuck Flare (`STAT_FLARE = 14`) & Delayed Burst (`actor.cpp:3743-3776, 5905-5940`):**
   - On hitting a flesh dude/thing (`STAT_DUDE` or flesh-surf `STAT_THING`), transition the flare from `STAT_PROJECTILE (5)` → **`STAT_FLARE (14)`**, set `picnum = 2123`, store `target`, `target_z = flare.z - target.z`, `goal_ang = atan2(dx, dy) - target.ang`, clear `cstat &= ~0x0101`, and follow the target each tick at `(target.x + cos(goal_ang+ang)*clipdist*2, target.y + sin(...)*clipdist*2, target.z + target_z)`.
   - Apply burn (`actBurnSprite(480)` + radius tick damage) while stuck; when `timer == 0` OR target dies/despawns, spawn `GIBTYPE_17` spark burst and despawn (`actor.cpp:5921, 5937`).
3. **Flare Velocity & Alt-Fire Starburst (`kMissileFlareAlt = 303`, `weapon.cpp:1418-1435, 2646-2660`):**
   - Match `missileInfo[]` (`actor.cpp:1517-1546`). Since `blood-squared` shifts 120 Hz Q16 velocities by `>> 12` for its 30 Hz step (`3145728 >> 12 == 768 == FLARE_VEL_PER_TICK` already matches!):
     - `kMissileFlareRegular (301)`: `pic=2424`, `vel=3145728` (**`768`** units/tick at `30 Hz`), `xrepeat=yrepeat=32`, `shade=-128`, `clipdist=32`. Costs **`1`** flare (`ammo[1]`).
     - `kMissileFlareAlt (303)`: `pic=2424`, `vel=2446677` (**`597`** units/tick at `30 Hz`), `xrepeat=yrepeat=32`, `shade=-128`, `clipdist=4`. Costs **`8`** flares (`ammo[1]`). If `ammo[1] < 8`, falls back to regular flare (`weapon.cpp:2646-2659`).
     - On impact: `actExplodeSprite` with `kExplosionFireball (3)` (`seqSpawn(9)`, `explodeInfo[3]` `{ repeat: 80, dmg: 5, dmg_rng: 10, radius: 120, at10: 20, burn: 10, ticks: 60, quake: 0, flash: 40 }` at `actor.cpp:2303-2312`, SFX **`306`** `EXPLODFS`).
4. **Flammable Tree (`412`, `actor.cpp:3539-3555`):**
   - Match `data1`: `0` → `SEQ 25` (`TREEFIR1`), `1` → `SEQ 26` (`TREEFIR2`), `-1` → `GIBTYPE_14` + SFX `312` (`SPLNTWOD`). Both `SEQ 25` and `26` play SFX `351` (`BURN`).

### 2.2 Complete Verified `E1M1` Arsenal Table (`BLOOD.RFF` QAVs & `SOUNDS.RFF` SFX)

All QAV IDs verified in `BLOOD.RFF`; all SFX IDs verified in `SOUNDS.RFF` with valid `RAW` PCM.

| Slot | Item ID | Weapon | Ammo Slot (`gAmmoInfo.max`) | Normal QAV (`up/idle/fire/alt/down`) | Akimbo QAV (`up/idle/fire/alt/down`) | Primary / Alt Cost | Key SFX |
|---:|---:|---|---|---|---|---|---|
| `1` | `47` | Pitchfork | `-1` (∞) | `0 / 1 / 2 / - / 3` | — | `0` | `500..503` |
| `2` | `43` | Flare Pistol | `1` (`100`) | `41 / 42 / 43 / 43 / 44` | `45 / 46 / 48 / 48 / 49` | `1` (`2` Akimbo) / `8` (`16` Akimbo) | `420, 422, 306` |
| `3` | `41` | Sawed-off | `2` (`100`) | `50 / 51..53 / 54,55 / 56 / 58` (`load:57`) | `59 / 60 / 61 / 62 / 63` | `1` / `2` (`2`/`4` Akimbo) | `410, 411, 412` |
| `4` | `42` | Tommygun | `3` (`500`) | `64 / 65 / 66 / 67 / 68` | `69 / 70 / 71 / 73 / 72` | `1` (`2` Akimbo) / `14`-shot spread (`1`–`2` ea) | `431, 510..513` |
| `5` | `46` | Napalm Launcher | `4` (`100`) | `89 / 90 / 91 / 91 / 92` | `120 / 121 / 122 / 123* / 124` | `1` (`2` Akimbo) / up to `12` (`kThingNapalmBall 428`) | `480, 304, 305` |
| `6` | `62` | TNT Bundle | `5` (`50`) | `16(18) / 20 / 21,23 / 22 / 17(19)` (`boom:24`) | — | `1` | `450, 455, 304` |
| `6` | `64` | Prox Bomb | `10` (`50`) | `25 / 27 / 29 / 28 / 26` | — | `1` | `451, 455, 304` |
| `6` | `65` | Remote Bomb | `11` (`50`) | `30..32 / 36,37 / 39,40 / 38 / 33..35` | — | `1` | `454, 455, 304` |
| `7` | `60` | Spray Can | `6` (`2880` = `288.0`) | `8(4) / 9 / 10 / 12,14 / 11` (`drop:13, boom:15`) | — | `4`/tick (`2880` max; HUD shows `/10`) / throw `288` | `441, 455, 307` |

*\*Note:* In NBlood v1.21 (`weapon.cpp:2639-2642`), Akimbo Napalm alt-fire uses `QAV 122` (`AltFireNapalm`); `QAV 123` (`FireNapalm2`) is v1.0x mode only.

### 2.3 Weapon Physics & Damage Details

- **Tommygun (`42`, `weapon.cpp:1295-1396`):** Hitscan `kVectorTommyAP` (`actor.cpp:163-172`: `dmg=20`, `DMG_BULLET`, max dist `20480` or `16384` range). Alt-fire `AltFireSpread2`: sweeps `14` horizontal shots across `±56` Build angles (`(112*(n-1))/14 - 56`), `random3(600)` XY / `random3(300)` Z spread. Ejects brass casings (`SEQ 62..64`).
- **Napalm Launcher (`46`, `weapon.cpp:1649-1699`):** Fires `kMissileFireballNapalm (312)` (`vel=2446677` → **`597`** units/tick at `30 Hz`, `xrepeat=yrepeat=30`, `clipdist=24`, `shade=-128`), direct hit `(50 + random(50)) << 4` `DMG_BULLET` + `actExplodeSprite` (`kExplosionStandard` / `304`, `305`). Alt-fire launches `kThingNapalmBall (428)` carrying `min(ammo[4], 12)` charges, `SEQ 22`, bounces with fire trail (`kCallbackFXFlameLick`).
- **Explosives — TNT (`62`/`419`), Prox (`64`/`401`), Remote (`65`/`402`), Spray Can (`60`/`420`):**
  - Shared `throw_power` (`0..65536` charge bar, HUD tile `2260` at `(124, 175)`) → launch speed `mulscale16(throwPower, 0x177777) + 0x66666` (`weapon.cpp:1089, 1126, 1160, 1175`).
  - **TNT Bundle (`kWeaponTNT = 6`):** Holding Fire charges `throw_power` and burns `fuse_time` (`QAV 21`). Release throws `kThingArmedTNTBundle (419)` with `impact=1` if `fuse_time < 0` or delayed `CMD_ON` event. Alt-fire lights fuse; holding past zero triggers `QAV 24` (`ExplodeBundle`). `kExplosionStandard (1)`, SFX `304`.
  - **Prox Bomb (`kWeaponProxyTNT = 11`):** Throws `kThingArmedProxBomb (401)`, arms after `240` tics (`60` ticks at `30 Hz`), SFX `451` (`PROXARM`), detonates on dude/player proximity.
  - **Remote Bomb (`kWeaponRemoteTNT = 12`):** Throws `kThingArmedRemoteBomb (402)` with `rx_id = 90` (`kChannelRemoteBomb0`). Fire/Alt sends `CMD_ON` on `rx_id = 90`, SFX `454` (`REMDET`).
  - **Spray Can (`kWeaponSprayCan = 7`):** Primary fires `kMissileFlameSpray (304)` (`vel=1118481` → **`273`** units/tick at `30 Hz`, `xrepeat=yrepeat=24`, `clipdist=16`, SFX `441` looped), consumes `4` ammo/callback. Alt throws lit `kThingArmedSpray (420)` → `kExplosionSpray (4)`, SFX `307`.
  - **Sub-weapon cycling on slot `6` (`weapon.cpp:2284-2315`):** Pressing `6` cycles TNT (`kWeaponTNT = 6`, `ammo[5]`) → Prox (`kWeaponProxyTNT = 11`, `ammo[10]`) → Remote (`kWeaponRemoteTNT = 12`, `ammo[11]`).

### 2.4 Guns Akimbo (`117`)

- Powerup `kPwUpTwoGuns = 17` (`bonusTime = 3600` = `30 s` at `120 Hz` / `900` ticks at `30 Hz`).
- Automatically switches to dual QAVs when active **and** sufficient ammo (`Flare`: `>=2` / `>=16` alt; `Shotgun`: `>=4` (`weapon.cpp:788, 949`); `Tommy`: `>=2`; `Napalm`: `>=2`).
- Dual callbacks pass `offset = -120` (left) / `+120` (right) (`±50` for Napalm) perpendicular to aim direction and consume `2×` ammo.
- **Note:** Expand `SimAssets.qavs` from `64` → **`128`** slots and load all `E1M1` QAV IDs (`0..3, 4..15, 16..40, 41..49, 50..63, 64..73, 89..92, 120..124`).

### 2.5 Ammo Grant Table (`gAmmoInfo` & `E1M1` Pickups)

| Pickup `lotag` | Item | `ammo` Slot | Cap | Grant | Note |
|---:|---|---:|---:|---:|---|
| `60` | Spray Can | `6` | `2880` | `+288` | HUD divides by `10` → `28` |
| `62` / `63` | TNT Bundle / Box | `5` | `50` | `+1` / `+5` | Shared slot `6` cycle |
| `64` | Prox Bomb Bundle | `10` | `50` | `+1` | Shown at HUD `(291, 194)` |
| `65` | Remote Bomb Bundle | `11` | `50` | `+1` | Shown at HUD `(309, 194)` |
| `68` | Sawed-off Box | `2` | `100` | `+15` | `67` Few = `+4` (cultist drop) |
| `70` | Voodoo Doll | `9` | `100` | `+100` | **Post-Phase 4 weapon:** track ammo slot `9` cleanly |
| `72` | Tommygun Drum | `3` | `500` | `+50` | |
| `76` | Flares | `1` | `100` | `+8` | |
| `79` | Gasoline Can | `4` | `100` | `+12` | |

### 2.6 Explicit Weapon Deferral Note

`Voodoo Doll (44/70)` is present as a single **Bloodbath-only** sprite (`spr=548`, `lSBCT=1010`). Phase 4 collects its ammo into `ammo[9]` (so the 12-slot HUD displays it accurately) and defers the `QAV 100..110` auto-target stabbing FSM to Post-Phase 4 (`E1M2+`).

---

## 3. Items, Pack UI & Powerups

### 3.1 All `stat=3` Non-Weapon/Ammo Items in `E1M1`

| `lotag` | Count | Mode | Enum | Exact NBlood Behavior (`player.cpp:71-125, 596-745`) |
|---:|---:|---|---|---|
| `100` | `1` | Coop (+SP drop `544`) | `kItemKeySkull` | Sets key bit `0` (`key=1` doors/walls) |
| `103` | `1` | Coop (+SP drop `546`) | `kItemKeyDagger` | Sets key bit `3` (`key=4` doors/walls) |
| `107` | `1` | ALL | `kItemHealthDoctorBag` | **Pack slot `0` (`kPackMedKit`)**: capacity `100` HP charges; using heals `min(curAmount, 100 - hp)` |
| `109` | `4` | BB (+SP drops) | `kItemHealthLifeEssense` | Instant `+20` HP (`320` raw), cap `100` (`1600`) |
| `110` | `1` | ALL (secret) | `kItemHealthLifeSeed` | Instant `+100` HP (`1600` raw), cap `200` (`3200`) |
| `117` | `1` | ALL (secret) | `kItemTwoGuns` | Auto-active powerup `kPwUpTwoGuns (17)`, `3600` tics (`30 s`) |
| `121` | `1` | BB | `kItemCrystalBall` | **Pack slot `2` (`kPackCrystalBall`)**: `3600` tics toggleable; HUD icon `2566` |
| `125` | `1` | ALL (secret) | `kItemBeastVision` | **Pack slot `3` (`kPackBeastVision`)**: `3600` tics toggleable; applies `PAL_BEAST (2)` tint (`view.cpp`), HUD icon `2568` |
| `141` | `2` | ALL (secret) | `kItemArmorBody` | `armorData[1]`: `+100` (`0x640`) Body, cap `100` |
| `142` | `1` | ALL (secret) | `kItemArmorFire` | `armorData[2]`: `+100` (`0x640`) Fire, cap `100` |
| `144` | `1` | BB | `kItemArmorSuper` | `armorData[4]`: `+200` (`0xc80`) Body + Fire + Spirit, cap `200` |
| `145/146` | `2` | Teams | `kItemFlagA/BBase` | Filtered out in SP/BB |

### 3.2 Pack-Item Inventory, Keys & Classic HUD (`view.cpp:1255-1275, 1552-1606, 1890-1980`)

- **5 NBlood pack slots** (`gPackIcons` verified in `TILES009/010.ART`):
  - `0`: Doctor's Bag (`tile=2569`, `100` max)
  - `1`: Diving Suit (`tile=2564`, `100` max) — *not in `E1M1`, struct slot retained*
  - `2`: Crystal Ball (`tile=2566`, `100` max = `3600` tics)
  - `3`: Beast Vision (`tile=2568`, `100` max = `3600` tics)
  - `4`: Jump Boots (`tile=2560`, `100` max) — *not in `E1M1`, struct slot retained*
- **Input keys & `SimInput.input_bits` positions (bits `13..18`, unused above `INPUT_GRANT_TEST_WEAPONS = 1 << 12`):**
  - Resolving conflicts against current `web/input.js:27-39, 103-106, 141, 145`:
    - `[` (`BracketLeft`) / `]` (`BracketRight`): currently `pendingPrevWpn` / `pendingNextWpn` → **reassign `[`/`]` to `INPUT_PREV_ITEM = 1u32 << 13` / `INPUT_NEXT_ITEM = 1u32 << 14`** (opens selector strip for `600` tics / `150` ticks) and keep **mouse wheel** for weapon cycling (`pendingPrevWpn`/`pendingNextWpn`).
    - `Enter` (`Enter`): **`INPUT_USE_ITEM = 1u32 << 15`** (activates selected pack item). Keep **`E` (`KeyE`) and `F` (`KeyF`)** mapped to `INPUT_USE` (no conflict with `pendingUse`).
    - `M` (`KeyM`): **`INPUT_USE_MEDKIT = 1u32 << 16`** (direct Doctor's Bag, `pack[0]`).
    - `B` (`KeyB`): **`INPUT_USE_BEAST_VISION = 1u32 << 17`** (direct Beast Vision, `pack[3]`).
    - `I` (`KeyI`, or `V`): **`INPUT_USE_CRYSTAL_BALL = 1u32 << 18`** (direct Crystal Ball, `pack[2]`). **Keep `C` (`KeyC`) / `ControlRight` mapped to `INPUT_CROUCH`!**
    - Update `PLAY_KEYS`, `CTRL_SAFE_PLAY_KEYS`, and `pendingWeaponSlot` clamp (`1..3` → `1..7`) in `web/input.js`.
- **Classic status bar additions (`web/hud.js`) & `MAX_UI_QUADS`:**
  - **Raise `MAX_UI_QUADS` from `96` → `128` in `web/gl_qav.js:6`:** worst-case full HUD (status bar `1` + HP `3` + active ammo `3` + 11 reserve slots `31` + 3 armor gauges/nums `12` + 6 keys `6` + 2 run LEDs `2` + throw gauge `1` + active pack icon/qty `4` + 5-slot pack selector popup strip `~35`) reaches **`~98` quads**, which would clip at `96`.
  1. **Active Pack Item** at `(265, 186)` (`gPackIcons[packItemId]`) + quantity at `(260, 172)` using digit font `2250`. Active strip popup (`packItemTime > 0`) above `y = 200 - 56` with highlight frame `2559` (`view.cpp:1552-1584`).
  2. **Full 12-slot ammo reserve matrix** (retiring Phase 3's active-weapon-only code in `web/hud.js:84-89`):
     - Slots `1..9`: `x = 135 + floor((i - 1) / 3) * 23`, `y = 182 + ((i - 1) % 3) * 6`, digit font `2230`, `shade = -128` (when `i === hud.weaponAmmo`) / `32` (inactive), `pal = 10` (slot `6` displays `Math.floor(val / 10)`).
     - Slot `10` (Prox): `(291, 194)`, `2` digits.
     - Slot `11` (Remote): `(309, 194)`, `2` digits.
  3. **Armor gauge clarity:** Always display `Fire (2207, y=174)`, `Body (2209, y=182)`, `Spirit (2208, y=190)` ratios + 3-digit numbers (`raw >> 4`), plus `throw_power` gauge (`2260` at `(124, 175)`) while charging explosives.
  4. **Low-HP blink** (`1..15`), **Run LEDs** (`2202` at `x=118, 201`), **Keys** (`2220..2225`).

---

## 4. World Authenticity (Visuals, Animation & Audio)

### 4.1 5-Way / 8-Way Directional Sprite Rotation (`view.cpp:3124-3161`)

Empirical `TILES*.ART` scan confirmed **every `E1M1` enemy uses `picanm.extra & 7 == 1`** (5-way mirrored):
- `kDudeZombieAxeNormal` (`1170..`): `14` directional base tiles
- `kDudeRat` (`1745..`): `4` directional base tiles
- `kDudeBat` (`1950..`): `9` directional base tiles
- `kDudeCultistShotgun` (`2825..`): `15` directional base tiles
- `kDudeZombieAxeBuried` (`3060..`): `8` directional base tiles
- *(Note: `view_type` `6` and `7` on items/weapons/props in `TILES002/003/009/010.ART` are **voxel** indicators, NOT 2D sprite rotations — ignore for 2D billboards.)*

**Exact NBlood formula (`view.cpp:3128-3160`, `pkg/scene/types.blood:88-90`):**
```blood
let view_mode = picanm.extra & 7u32 // PicAnm.extra is u32 in pkg/scene/types.blood
if view_mode == 1u32 || view_mode == 2u32 {
    // Convert GL camera (cam_x, cam_z) back to Build XY (cam_y is GL height = -bz * Z_SCALE).
    let cam_bx = cam_x / XY_SCALE
    let cam_by = cam_z / XY_SCALE
    // RotateVector(cam_bx - sp.x, cam_by - sp.y, 128 - sp.ang)
    let dx = (cam_bx - sp.x.to_f32()).to_f64()
    let dy = (cam_by - sp.y.to_f32()).to_f64()
    let rot_rad = ((128i32 - sp.ang.to_i32()).to_f64() * std.f64.TAU) / 2048.0f64
    let rx = dx * std.f64.cos(rot_rad) - dy * std.f64.sin(rot_rad)
    let ry = dx * std.f64.sin(rot_rad) + dy * std.f64.cos(rot_rad)
    let oct = get_octant_build(rx, ry) // 0..7 matching Build GetOctant
    if view_mode == 1u32 {
        if oct <= 4u32 { xflip = false } else { oct = 8u32 - oct; xflip = true }
    }
    for _k in 0u32..oct {
        if tile_idx >= ts.tile_count() { break }
        let cur = decode_picanm(ts.tile_picanm(tile_idx))
        let next = tile_idx + (cur.num_frames + 1u32)
        if next >= ts.tile_count() { break }
        tile_idx = next
    }
    // Re-fetch dims, picanm, x_ofs, y_ofs from the rotated tile_idx (not sp.picnum)!
    dims = ts.tile_dims(tile_idx)
    if dims.0 == 0u32 || dims.1 == 0u32 { return }
    picanm = decode_picanm(ts.tile_picanm(tile_idx))
}
```
Notice `xflip` clears/sets strictly matching `view.cpp:3138-3145` (`cstat &= ~4` / `cstat |= 4`) **before** computing `x_ofs`, `y_ofs`, `dims`, and UV mirroring from the **rotated `tile_idx`** in `pkg/scene/sprites.blood`. **Also update all `8` `new_vertex(..., sp.picnum, ...)` call sites in `emit_sprite_quad` (`pkg/scene/sprites.blood:188-191, 234-237`) to pass `tile_idx.to_i16()`.**

### 4.2 Build `picanm` Tile Animations

Already implemented in `web/gl_atlas.js:273-315` (`updateTileAnims(Math.floor(timeSec * 120))`)! Verified `E1M1` animated tiles:
- **Wall/Floor/Ceil (`2`):** `530` (lava/blood/slime, `128×128`, `3` frames, `fwd`, `spd=4`), `1029` (`64×64`, `7` frames, `fwd`, `spd=4`).
- **Sprites (`7`):** `580` (`3f`, `fwd`, `spd=3`), `584` (`3f`, `fwd`, `spd=3`), `754` (`3f`, `fwd`, `spd=4`), `2101` (`13f`, `fwd`, `spd=3`), `2169` Life Essence (`3f`, `fwd`, `spd=4`), `2433` Life Seed (`4f`, `osc`, `spd=6`), `3566` (`13f`, `fwd`, `spd=3`).
- **Action:** Verify `PICANM_OSC` (`0x40`), `PICANM_FWD` (`0x80`), `PICANM_BACK` (`0xC0`) match `replace.cpp:38-60` bit-for-bit, and keep `updateTileAnims` running in `gl_renderer.js`. No extra WASM work needed.

### 4.3 Ambient Sound Emitters (`710` ×23) & Generators (`701/702/708/709/711`)

1. **Ambient Sound System (`asound.cpp:51-169`):**
   - Deduplicate all live `stat=12` emitters by `data3` (SFX ID) into up to `64` looping channels (in `E1M1`: **exactly `9` channels**: `4, 6, 8, 17, 18, 20, 27, 32, 35`).
   - Each tick, for every active (`state != 0`) emitter with `data1 < data2`:
     ```text
     dx = (sp.x - player.x) >> 4
     dy = (sp.y - player.y) >> 4
     dz = (sp.z - player.z) >> 8
     dist = sqrt(dx*dx + dy*dy + dz*dz)
     vs = min((data4 * busy) >> 16, 127)
     vol_i += clamp(scale(dist, data1, data2, vs, 0), 0, vs)
     ```
   - Clamp summed `vol_i` per channel to `0..127`, push/update via dedicated WASM buffer `b2_sim_ambient_state` (see §6.2) rather than spamming `AudioEvent` queue every tick!
   - **WebAudio (`web/audio.js`):** Maintain a `Map<sfxId, {src, gain}>` of looping `AudioBufferSourceNode`s (`src.loop = true` — **mandatory** because all 9 `E1M1` ambient SFX have `loopStart == -1`!). Smoothly ramp `gain.gain.setTargetAtTime(vol / 127, ctx.currentTime, 0.05)` to eliminate zipper noise.
2. **Generators (`triggers.cpp:588-626, 2375-2411`):**
   - `701` (`kGenDripWater` ×3) / `702` (`kGenDripBlood` ×2): On `kCmdRepeat`, spawn `423`/`424` drip falling to floor (splash SFX on hit), reschedule `max(1, 3 * (busy_time + random2(data1)))` ticks at `30 Hz` (clamped `>= 1` so random jitter never stalls or overflows when `busy_time <= abs(data1)`).
   - `708` (`kGenSound` ×9): On `kCmdRepeat`, play 3D SFX `data2` (`256, 258, 271, 272, 279, 280, 281` — all verified). **Special case `spr=380`:** `rx_id=7` (`kChannelLevelStart`), `tx_id=1` (`kChannelSetTotalSecrets`), `command=75` (`11` secrets) — ensure `level_start` fires `rx_id=7` and `tx_id=1` handler parses `nAllSecrets = cmd - 64`!
   - `709` (`kSoundSector` ×17): Call `SectorStartSound(sec, state)` (`state ? data3 : data1`) when sector motion starts, and `SectorEndSound(sec, state)` (`state ? data2 : data4`) when motion finishes (`triggers.cpp:760-805`). All `14` unique SFX (`32,100,101,104,106,111,114,157,159,160,162,202,262,312`) verified!
   - `711` (`kSoundPlayer` ×9): Play non-3D Caleb voice line `data1` (`3009,3023,3025,3027,3059,3060,3064,3300` — all verified) when triggered, gated on `!player.dead`.

### 4.4 Breakables (`416` ×129, `417` ×30) & Visual FX

- **`actActivateGibObject` (`actor.cpp:5249-5267`):** When a `416` or `417` breaks (by hitscan, explosion, or `CMD_ON`/`CMD_OFF`), trigger `data1`/`data2` (1-indexed gib bursts — map common IDs `1..22` to crisp particle/debris sprites: glass shards, wood splinters, stone chips, blood bits), emit 3D SFX `data4`, spawn `drop_msg` (`spr=328` → `109`), fire `tx_id` (`CMD_OFF`), and despawn if visible (`(cstat & 0x8000) == 0`).
- **Invisible breakable triggers (`71` sprites with `pic=0`):** `pkg/sim/raycast.blood:173-179` already allows hitscan rays to hit any `STAT_DUDE || STAT_THING` regardless of `picnum == 0`. **Fix `pkg/sim/trigger_ops.blood:435-456`:** guard the `DespawnActor` call on `THING_OBJECT_GIB` / `THING_OBJECT_EXPLODE` with `if (cstat & CSTAT_SPR_INVISIBLE) == 0u16` (matching `actor.cpp:5266`), so invisible `0x8000` trigger sprites remain reusable/anchored when shot.
- **Lightweight `FX` system (`pkg/sim/fx.blood`):** Fixed ring buffer (max `128` active `STAT_FX` sprites) for hitscan sparks/ricochets (`SEQ 44..46`), blood splats (`SEQ 57..59`), smoke (`SEQ 48, 60`), shell/brass eject (`SEQ 62..67`), and gib debris flying with gravity + floor bounce (`timer <= 90` ticks). Zero heap churn per frame!

### 4.5 `XSector` Atmosphere: Light Waves, Panning & Drag (`sectorfx.cpp`)

1. **Light waves (`DoSectorLighting`, `sectorfx.cpp:74-199`):**
   - Precompute `shade_list` at `World.from_map_skill` for every sector with `xsec.amplitude != 0` (`50` sectors in `E1M1`).
   - Implement exact `flicker1[64]`, `flicker2[64]`, `flicker3[64]`, `flicker4[128]`, `strobe[64]` tables and `GetWaveValue(wave, (phase * 8) + (freq * clock_120), amp)`.
   - **Performance — zero VBO rebuilds for lighting!** Instead of calling `mark_sector_dirty` and re-triangulating `50` sectors every tick:
     - Store `sector_shade_delta: [i8]` (`num_sectors` bytes, **`155` B** for `E1M1`!) updated each tick.
     - Export `b2_sector_fx_state(handle, mut out: [u8])` (§6.2) → upload to a tiny **`1024×1` `RGBA8UI`** WebGL2 texture `u_sector_fx` once per frame (Build v7 `kMaxSectors = 1024` fits cleanly under WebGL2's guaranteed `MAX_TEXTURE_SIZE >= 2048`; do **not** size as `kMaxXSectors = 4096`).
     - **Byte encoding (unambiguous):** `RGBA8UI` texel `(r, g, b, a)` stores `(shade_delta_i8 as u8, fx_flags, pan_dx, pan_dy)`. In GLSL (`usampler2D u_sector_fx`), decode `int shade_delta = int(fx.r) - ((fx.r >= 128u) ? 256 : 0)` (`-128..127`), and apply `float(fx.b) / 256.0`, `float(fx.a) / 256.0` as UV deltas.
     - **`fx_flags` bits (per-sector, see §6.2):** `0 = pan_floor`, `1 = pan_ceil`, `2 = shade_floor`, `3 = shade_ceil`, `4 = shade_walls`.
     - **Zero-`scene_exports.blood` change for sprites:** Repurpose unused high bits of `SceneVertex.flags` (`bits 6..17`, 12 bits → `0..4095` sector ID; `bits 18..20` surface enum: **`0 = none, 1 = floor, 2 = ceil, 3 = wall`** — sprites emit `1` or `2` matching `effective_sprite_shade` in `pkg/scene/sprites.blood:50-54`). Apply in `walls.blood`, `planes.blood`, and `new_vertex` inside `emit_sprite_quad` (`pkg/scene/sprites.blood:188-191, 234-237`), called by `build_sprite_quads_slice` (`line 246`), keeping `SceneVertex` at `36` B unchanged and sampling `u_sector_fx` directly on the GPU — **zero `pkg/wasm/scene_exports.blood` signature change needed!**
2. **Panning floors (`pan_always`, `pan_floor`, `pan_vel` — `sec=79, 81` in `E1M1`):**
   - Update `sector.floor_xpanning` / `floor_ypanning` using exact `sectorfx.cpp:284-303` formula each tick and export **deltas** `pan_dx = (cur_x - base_x) & 255`, `pan_dy = (cur_y - base_y) & 255` in `u_sector_fx` (zero VBO rebuilds! Deltas are mandatory because `pkg/scene/planes.blood:60-61` already bakes initial `xpanning`/`ypanning` into vertex UVs).
   - **Known limitation (`E1M2+`):** Packing a single `(pan_x, pan_y)` pair per sector covers `E1M1` completely (only `sec=79, 81` pan, and only their floors — `pan_ceil == 0` everywhere in `E1M1`). If `E1M2+` uses simultaneous distinct floor+ceil panning in the same sector, widen `u_sector_fx` to `8` B/sector (`RGBA8` ×2 or `2` rows). Also note `CSTAT_SEC_REL_ALIGN` / sloped UV panning is skipped for `u_sector_fx` (`E1M1` `sec=79, 81` are flat non-rel-aligned floors, so unaffected).
   - **`drag` (`sec=70, 79, 81`):** Grounded player and actors standing in a `drag=1` sector inherit the floor's pan/slide `(vx, vy)` offset each tick (`actor.cpp`).

### 4.6 `TRANS.TLU` Translucency Architecture Decision

Current WebGL2 renderer (`web/gl_renderer.js:186-215, 381-395`) uses an **`RGBA8` `Renderbuffer`** (`fboColor`) with standard alpha blending (`1/3` and `2/3`).

| Criterion | Option 1: Keep `RGBA8` Alpha Approx | Option 2: Ping-Pong `RGBA8` + Software `TRANS` | Option 3: True `R8UI` Indexed-Palette FBO + `TRANS.TLU` |
|---|---|---|---|
| **Visual Fidelity** | Approx (`1/3`, `2/3` RGB lerp; misses Blood's warm/amber palette snaps) | N/A (can't recover palette index from `RGBA8`) | **100% authentic** (`TRANS.TLU[dstIdx * 256 + srcIdx]`) |
| **ROR Step 6.5 Depth Restore** | Preserved as-is | Fragile | Preserved (`fboDepthStencil` shared with `R8UI` color attachment) |
| **WebGL2 Complexity** | Zero changes | High | Moderate: requires `R8UI` color target → resolve blit pass to `RGBA8` canvas + ping-pong copy texture (WebGL2 cannot read+write same attachment) + `QAV` / `HUD` / `screenTint` run either in index space or post-resolve |
| **Performance** | Baseline (`1` FBO) | Bad | Extra full-screen resolve + translucent copy (`~0.2 ms` at `640×480`, `~1 ms` at native res) |
| **Additive `screenTint` + `PAL` blending** | Exact RGB delta (`FUNC_ADD`/`REVERSE_SUBTRACT`) | Exact | Still runs post-resolve in `RGBA8` (cleaner) |

**Decision for Phase 4:** **Implement Option 3 (`R8UI` world FBO + `TRANS.TLU` resolve) in Wave 4b behind a clean fallback flag in `web/gl_renderer.js` (`web/gl_trans.js`):**
1. **Texture unit layout (`TEXTURE0..6`) across `gl_atlas.js`, `gl_renderer.js`, and `gl_trans.js`:**

| Unit | Uniform | Type | Format / Size | Owner |
|---:|---|---|---|---|
| `TEXTURE0` | `u_atlas` | `usampler2DArray` | `R8UI` `2048×2048×N` | `gl_atlas.js` |
| `TEXTURE1` | `u_tile_meta` | `usampler2D` | `RGBA16UI` `1024×5` | `gl_atlas.js` |
| `TEXTURE2` | `u_plu` | `usampler2DArray` | `R8UI` `256×64×15` | `gl_atlas.js` |
| `TEXTURE3` | `u_pal` | `sampler2D` | `RGBA8` `256×5` | `gl_atlas.js` |
| `TEXTURE4` | `u_trans` | `usampler2D` | `R8UI` `256×256` (`TRANS.TLU`) | `gl_atlas.js` (`bindTextures()`) |
| `TEXTURE5` | `u_sector_fx` | `usampler2D` | `RGBA8UI` `1024×1` | `gl_renderer.js` |
| `TEXTURE6` | `u_backdrop` | `usampler2D` | `R8UI` `fboWidth×fboHeight` | `gl_trans.js` (`fboIdxCopy`) |

2. **Integer shader outputs, clear & filtering (no `gl.BLEND` on `R8UI`!):**
   - Create integer-output variants (or `#ifdef` / separate shader strings) for `MAIN_FRAG_SRC`, `SKY_FRAG_SRC`, `MASK_FRAG_SRC`, and `DEPTH_CLEAR_FRAG_SRC` outputting **`out uint frag_idx`** instead of `out vec4 frag_color` when targeting `fboIdx` (`gl.R8UI` `TEXTURE_2D` + shared `fboDepthStencil` `DEPTH24_STENCIL8` `Renderbuffer`). `gl.BLEND` is invalid on integer color attachments in WebGL2 and must stay disabled for all `fboIdx` draws.
   - **Clear `fboIdx` via `gl.clearBufferuiv`:** `gl.clearColor` + `gl.clear(COLOR_BUFFER_BIT)` is a no-op / error on integer attachments! Clear color with `gl.clearBufferuiv(gl.COLOR, 0, new Uint32Array([bgIdx, 0, 0, 0]))`, plus separate `gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT)`.
   - Both `fboIdx` and `fboIdxCopy` **must** set `TEXTURE_MIN_FILTER = gl.NEAREST` and `TEXTURE_MAG_FILTER = gl.NEAREST` (`R8UI` textures are incomplete with default `LINEAR` filtering!).
3. **Integer copy FBO & resolve rules (`gl.blitFramebuffer`):**
   - Wrap `fboIdxCopy` in a dedicated **`fboIdxCopyFbo`** (`COLOR_ATTACHMENT0` only, no depth/stencil) as the `DRAW_FRAMEBUFFER` target for `gl.blitFramebuffer(..., gl.COLOR_BUFFER_BIT, gl.NEAREST)`.
   - `gl.blitFramebuffer` is **only valid for `R8UI → R8UI` (`gl.NEAREST`)**, **never** `R8UI → RGBA8`. Use a **mandatory fullscreen resolve shader pass** to convert `fboIdx` → `RGBA8` (`u_pal[idx, u_cur_pal]`) into `fboColor` (or default framebuffer), where `QAV`, `HUD`, and additive/subtractive `screenTint` execute unchanged.
4. **ROR Step 5 translucency (`web/gl_renderer.js:516`):** `drawWorldStack(dstStack, ..., includeTransNow = true)` draws portal translucency *before* Step 6.5 cap depth restoration. The `fboIdxCopy` snapshot + `u_trans` (`TEXTURE6` / `TEXTURE4`) lookup path must run inside **both** `drawWorldStack(..., includeTransNow = true)` (ROR Step 5) **and** the main Step 7 `drawTransStack`.
5. **Overlapping translucent surfaces limitation:** Copying `fboIdx → fboIdxCopy` once per `PASS_TRANS` call gives single-layer backdrop `TRANS.TLU` blending (`v_trans == 1` → `TRANS[dst][src]`, `v_trans == 2` → `TRANS[src][dst]`), which covers almost all `E1M1` water/glass/sprites cleanly. If two translucent surfaces overlap on the exact same pixel in the same pass, the second sees the opaque backdrop instead of the first translucent surface (true multi-layer order-correct integer blending requires either per-quad/per-layer `blitFramebuffer` ping-pong or accepting this documented single-layer backdrop tradeoff; default to single-copy-per-pass for performance and note `ping-pong` only if an `E1M1` window+sprite overlap visibly differs).
- **Step 6.5 preservation:** `maskProg` writes depth & stencil into the shared `fboDepthStencil` without touching `fboIdx` (`colorMask(false, false, false, false)`), so ROR cap depth restoration is preserved identically. Retain the `RGBA8` alpha-blend path as a feature-flag fallback if any browser reports incomplete `R8UI` FBO.

---

## 5. Complete `E1M1` Game Loop & Polish

### 5.1 Difficulty Selector (`0..4`)
- Wire a classic Blood skill selector into the `Play E1M1` UI (`web/index.html` / `web/host.js`):
  - `0`: *Still Kicking* (`10` killable / `18` dudes)
  - `1`: *Pink on the Inside* (`13` / `24`)
  - `2`: *Lightly Broiled* (`18` / `31`, **default**)
  - `3`: *Well Done* (`25` / `40`)
  - `4`: *Extra Crispy* (`26` / `44`, includes the sole `kDudeBat` `spr=202`!)
- Pass `skill` via new WASM export **`b2_sim_reset_skill(handle: u64, skill: u32) -> i32`** (keeping `b2_sim_reset(handle)` as a thin wrapper calling skill `2` for backwards compatibility). `World.from_map_skill(map, skill)` already handles `l_skill` filtering — just verify `Handicap[skill]` (`player.cpp:127`) or enemy aggro scaling if desired.

### 5.2 Caleb Death Sequence (`player.cpp:1603-1648, 2352-2381`)
- On HP `<= 0`:
  - Play damage-type-specific Caleb death scream matching `player.cpp:2352-2381` (fixing current `pkg/sim/player.blood:45-58`, which plays placeholder `710..715` and leaves `SFX_DIE_GIB = 717` unused):
    - `DMG_EXPLODE` with `dmg >= 9 << 4`: **`SFX 717`** (`DIE2`) + gib burst
    - `DMG_BURN`: **`SFX 718`** (`DIE3`)
    - `DMG_DROWN`: **no scream**
    - Default (`DMG_BULLET`, `DMG_FALL`, `DMG_SPIRIT`, small explode): **`SFX 716`** (`DIE1`)
  - Lock movement/weapon input, increment `death_time` (`+4` per 30Hz tick, matching `kTicsPerFrame`).
  - Smoothly pitch/drop eye height toward the floor:
    - Eye offset interpolates from standing eye height down to `z_feet - 0x1000` over `~32` ticks (`1.07 s`).
    - **Camera roll (`death_tilt`):** Sinusoidal / eased roll tilt (`player.cpp:1615-1617` `mulscale16(0x8000 - (cos_build(min(death_time * 8, 1024)) >> 15), 120)` pitch bias using Build Q30 cosine + subtle `±0.18 rad` roll via `mat4LookDirRoll`).
  - Red pain tint floor (`pain_effect >= 32`) + `"YOU ARE DEAD — PRESS R OR USE TO RESTART"` classic HUD message (`MSG_DEAD`).
  - Pressing `R` at any time — or pressing `INPUT_USE` (`E`/`F`) once `deadTicks > 60` (`2.0 s` at `30 Hz`) — cleanly calls `resetWithSkill(curSkill)`. Track `deadTicks` in **`web/play_loop.js`** (incrementing each sim tick while `HudSnapshot.flags & 1` is set, resetting to `0` on restart; do not trigger restart on `INPUT_JUMP`).

### 5.3 End-of-Level Intermission Tally (`endgame.cpp:45-125, 189-277`)
- When exit switch `spr=537` (`tx=4` `kChannelLevelExitNormal`, or `tx=5` `kChannelLevelExitSecret`) fires:
  - Set `player.level_exited = true`, stop gameplay tick updates (freeze world & mute looping ambient channels).
  - Play **`SFX 268` (`MOANS`)** (`endgame.cpp:106`, verified `120,768` B in `SOUNDS.RFF`).
  - Render classic intermission overlay using verified ART tiles:
    - Title bar tile **`2038`** (`142×22`, `TILES007.ART`) centered at `(160, 20)`.
    - **Kills:** `kills_found` / `kills_total` (excluding Bats & Rats per `endgame.cpp:139`).
    - **Secrets:** `secrets_found` / `max(secrets_found, secrets_total)` (plus `"YOU FOUND A SUPER SECRET!"` when `super_secrets_found > 0`).
    - **Time:** `MM:SS` computed from `level_ticks / 30` (note: NBlood tracks `gLevelTime` in 120Hz tics).
    - **Restart / Replay:** Pressing `Enter`, `Space`, or `R` restarts `E1M1` cleanly at the selected skill.

### 5.4 Classic Blood HUD Messages
Extend `MSG_*` IDs (displayed at top-left via Blood bitmap/styled overlay, `45`–`90` tick duration):
- `0`: `MSG_NONE`
- `1`: `MSG_LOCKED` (`"That door is locked"` / `"You need the Skull Key"` / `"You need the Dagger Key"` — derive from `locked_key_id`!)
- `2`: `MSG_PICKUP` (per-item classic text mapped in `web/hud_messages.js`, e.g., `"Picked up a Flare Pistol"`, `"Picked up a Doctor's Bag"`, `"Guns Akimbo!"`, etc., passed via `pickup_item_kind` or sub-ID)
- `3`: `MSG_LEVEL_EXIT` (`"Level Complete"`)
- `4`: `MSG_DEAD` (`"Press R or Use to restart"`)
- `5`: `MSG_SECRET` (`"A secret is revealed."` / `"You found a secret."`, `endgame.cpp:250-255`)
- `6`: `MSG_SUPER_SECRET` (`"YOU FOUND A SUPER SECRET!"`)

### 5.5 Clean Retirement of 64-Byte `HudSnapshot` Compat Seam
Remove all legacy 64-byte compat code in Wave 4a-prep (zero live callers outside old test):
- Delete `HUD_SNAPSHOT_BYTES = 64u64` in `pkg/sim/constants.blood:10` (rename extended size constant to canonical `HUD_SNAPSHOT_BYTES` = **`176`** bytes — see §6.1).
- Delete `write_hud_snapshot` / `write_hud_snapshot_ext` in `pkg/sim/wire.blood:98-127`, keeping only `HudSnapshot.write_to_bytes`.
- Update `pkg/wasm/sim_exports.blood:108` (`HUD_SNAPSHOT_EXT_BYTES` → `HUD_SNAPSHOT_BYTES`), `pkg/sim/core_tests.blood:169` and `pkg/sim/phase3_tests.blood:14, 42, 50`.
- Update `web/wasm_buffers.js:16, 268`, `web/wasm_client.js`, and `web/e2e_wasm_test.mjs:34`.

---

## 6. WASM ABI, Wire Formats & Memory Budget

### 6.1 Extended `HudSnapshot` (`176` Bytes, `@repr(C)`, Exact Offsets)

| Offset | Size | Type | Field | Notes |
|---:|---:|---|---|---|
| `0` | `4` | `i32` | `health` | Displayed HP (`hp >> 4`, `0..200`) |
| `4` | `4` | `i32` | `armor_basic` | Legacy/summary (`min` or `0`) |
| `8` | `4` | `i32` | `armor_body` | Raw (`0..3200`) |
| `12` | `4` | `i32` | `armor_fire` | Raw (`0..3200`) |
| `16` | `4` | `i32` | `armor_spirit` | Raw (`0..3200`) |
| `20` | `4` | `i32` | `weapon_id` | Canonical NBlood `kWeapon*` (`0..13`: `1`=Fork, `2`=Flare, `3`=Shotgun, `4`=Tommy, `5`=Napalm, `6`=TNT, `7`=Spray, `11`=Prox, `12`=Remote; `player.h:112-126`) |
| `24` | `4` | `i32` | `ammo_cur` | Active weapon ammo (`-1` for Pitchfork; **pre-divided `/ 10` for Spray Can `0..288`**, matching `view.cpp:1901-1903`; raw `ammo[6]` at offset `112` stays `0..2880`) |
| `28` | `4` | `i32` | `ammo_reserve` | Same as `ammo[weapon_ammo]` (convenience) |
| `32` | `4` | `u32` | `keys_mask` | Bit `0`=Skull..`5`=Moon |
| `36` | `4` | `u32` | `cur_sector` | Current player sector |
| `40` | `4` | `u32` | `msg_id` | `MSG_*` ID (`0..6`) |
| `44` | `12` | `[f32; 3]` | `eye_pos` | GL coordinates `(x, y, z)` |
| `56` | `4` | `f32` | `yaw_rad` | Camera yaw |
| `60` | `4` | `f32` | `pitch_rad` | Camera pitch |
| `64` | `4` | `i32` | `pain_effect` | Red screen tint |
| `68` | `4` | `i32` | `pickup_effect` | Yellow screen tint |
| `72` | `4` | `i32` | `blind_effect` | Blackout tint |
| `76` | `4` | `i32` | `pal_id` | Active palette (`0..4`, `2`=Beast Vision) |
| `80` | `4` | `i32` | `choke_effect` | Green/dark choke tint (`view.cpp:3377-3379`) |
| `84` | `4` | `f32` | `death_roll_rad` | Death camera roll tilt |
| `88` | `48` | `[i32; 12]` | `ammo` | Full 12-slot ammo reserve array (`0..11`) |
| `136` | `4` | `i32` | `throw_power` | `0..65536` TNT/Spray charge gauge |
| `140` | `4` | `i32` | `pack_item_id` | `-1` or `0..4` active pack slot |
| `144` | `4` | `i32` | `pack_item_time` | `>0` displays pack selector strip |
| `148` | `5` | `[u8; 5]` | `pack_amounts` | Charge `0..100` per pack slot (`0`=MedKit, `1`=Suit, `2`=Crystal, `3`=Beast, `4`=Boots) |
| `153` | `1` | `u8` | `pack_active_mask` | Bit `i` set when pack slot `i` is actively ticking |
| `154` | `1` | `i8` | `weapon_ammo` | Active ammo slot index (`-1` for Pitchfork, `1..11` for reserve column highlight in `hud.js`) |
| `155` | `1` | `u8` | `_pad` | Explicit alignment padding (`0`) |
| `156` | `2` | `u16` | `kills_found` | `CKillMgr` (excludes Bats/Rats) |
| `158` | `2` | `u16` | `kills_total` | Filtered by skill |
| `160` | `2` | `u16` | `secrets_found` | Normal secrets (`cmd == 64`) |
| `162` | `2` | `u16` | `secrets_total` | From `tx_id == 1` (`11` in `E1M1`) |
| `164` | `2` | `u16` | `super_secrets` | Super secrets (`cmd == 65`) |
| `166` | `2` | `u16` | `flags` | bit `0`=dead, bit `1`=level_exited, bit `2`=secret_exit, bit `3`=akimbo_active (bits `4..15` reserved `0`; `msg_item_kind` is canonical for pickup/key msg) |
| `168` | `4` | `u32` | `level_ticks` | Elapsed `30 Hz` ticks for intermission `MM:SS` |
| `172` | `4` | `i32` | `msg_item_kind` | Last picked-up item ID or 1-indexed key ID (`1..6`, matching `XWall.key`/`XSector.key`; `keys_mask` uses `1u32 << (id - 1)`) for `MSG_PICKUP`/`MSG_LOCKED` text |

Total: **`176` bytes** (`176 % 4 == 0`, strict natural alignment, zero implicit padding). `assert std.mem.size_of<HudSnapshot>() == HUD_SNAPSHOT_BYTES` enforced in unit tests!

**Required `PlayerState` / weapon selector expansion:**
- Expand `PlayerState.has_weapon` (`pkg/sim/types.blood:458`) from `[bool; 4]` → **`[bool; 14]`** (matching `kWeaponMax = 14`).
- Expand `select_requested_weapon` (`pkg/sim/weapons.blood:293-315`) past slots `1..3` to handle slots `1..7` + slot-`6` TNT/Prox/Remote (`6/11/12`) cycling (`weapon.cpp:2284-2315`).

### 6.2 New WASM Exports (`31` → **`34`** Total)

All packages remain `caps: []` with **zero `unsafe`**. Byte buffers use Blood slice parameters `mut out: [u8]` matching `pkg/wasm/sim_exports.blood:234,251,267`.

| Export | Signature | Purpose |
|---|---|---|
| `b2_sim_reset_skill` | `(handle: u64, skill: u32) -> i32` | Reset `E1M1` at difficulty `0..4` (`b2_sim_reset` delegates to skill `2`) |
| `b2_sim_ambient_state` | `(handle: u64, mut out: [u8]) -> i32` | Returns count of active ambient channels; writes `(sfx_id: i32, vol: i32)` pairs (`8` B each, max `64` = `512` B) |
| `b2_sector_fx_state` | `(handle: u64, mut out: [u8]) -> i32` | Returns `num_sectors`; writes `4` B/sector (`shade_delta: i8`, `fx_flags: u8` where bit `0`=`pan_floor`, `1`=`pan_ceil`, `2`=`shade_floor`, `3`=`shade_ceil`, `4`=`shade_walls` — distinct from `SceneVertex.flags` bits `18..20` surface enum, `pan_x: u8`, `pan_y: u8`) — **`620` B** for `E1M1`! |

### 6.3 WASM Size & Memory Budget

- Current `web/blood2.wasm`: **`388,419` B raw / `143,624` B gzipped (`140.3 KiB`)**.
- Projected Phase 4 additions (`weapons_extra.blood`, `fx.blood`, `ambience.blood`, `sector_fx.blood`, `intermission`/pack/HUD extensions): **`+30–45 KB` gzipped**.
- Projected total: **`~175–190 KB` gzipped** — well under the **`300 KB` gzipped ceiling** (`~60%` utilization).
- Dynamic per-frame buffers: `HudSnapshot` `176` B, ambient `<= 512` B, sector FX `620` B — total **`< 1.4 KB` / frame**, zero heap churn.

---

## 7. File Split Plan (Every Code File Strictly `< 1,000` LOC)

Current hot files approaching 1,000 LOC and projected Phase 4 layout:

| File | Current LOC | Phase 4 Action | Projected LOC |
|---|---:|---|---:|
| `pkg/sim/types.blood` | **`834`** | Extract `SimAssets` loader (`qavs`/`seqs`) into `pkg/sim/assets.blood` | `~620` + `~260` |
| `pkg/sim/collision.blood` | **`707`** | Parameterize `hit_mask` (minimal diff) | `~730` |
| `pkg/sim/weapons.blood` | **`684`** | Split Tommy/Napalm/TNT/Prox/Remote/Spray into `pkg/sim/weapons_extra.blood` + Flare sticking into `pkg/sim/projectiles.blood` | `~420` + `~480` + `~300` |
| `pkg/sim/phase3_tests.blood` | **`689`** | Add new tests in `pkg/sim/phase4_tests.blood` (keep `phase3_tests` retiring 64B test only) | `~670` + `~450` |
| `pkg/sim/trigger_ops.blood` | **`611`** | Wire `701/702/708/709/711` & `tx_id=1,2` into `pkg/sim/generators.blood` | `~620` + `~260` |
| `pkg/sim/ai.blood` | **`576`** | Minor kill-count hooks | `~595` |
| `pkg/sim/fx.blood` | `0` (new) | Ring-buffered `STAT_FX`, gibs, blood, shell eject, breakables `416`/`417` | `~360` |
| `pkg/sim/ambience.blood` | `0` (new) | `710` deduplicated ambient channels (`asound.cpp`) | `~180` |
| `pkg/sim/sector_fx.blood` | `0` (new) | `GetWaveValue`, `DoSectorLighting`, `DoSectorPanning`, `drag` | `~290` |
| `pkg/scene/sprites.blood` | `331` | Add 5-way/8-way directional angle selection & `xflip` | `~400` |
| `web/styles.css` | **`882`** | Split HUD/intermission/skill-picker styles into `web/hud.css` | `~820` + `~180` |
| `web/host.js` | **`848`** | Move skill selector / intermission / death UI wiring into `web/game_ui.js` | `~740` + `~220` |
| `web/e2e_wasm_test.mjs` | **`655`** | Extend in `web/e2e_phase4_test.mjs` (or split helper; keep each `< 800`) | `~700` + `~350` |
| `web/gl_atlas.js` | `364` | Bind `transTex` on `TEXTURE4` (`u_trans`) in `bindTextures()` | `~370` |
| `web/gl_shaders.js` | `366` | Add `R8UI` integer-output world/sky/mask/depth-clear + `TRANS.TLU` + resolve shaders | `~550–620` |
| `web/gl_qav.js` | `188` | Raise `MAX_UI_QUADS` from `96` → `128` (worst-case full HUD ~`98` quads) | `~190` |
| `web/gl_renderer.js` | `620` | Add `u_sector_fx` upload + `R8UI` `TRANS.TLU` pass (`web/gl_trans.js`, including ROR Step 5) | `~680` + `~210` |
| `web/wasm_client.js` | **`576`** | Add 3 new `b2_*` wrappers + `176` B `HudSnapshot` | `~650` |
| `web/hud.js` | `128` | Add 12-slot ammo, pack item + popup strip, throw gauge, intermission overlay | `~310` |
| `web/hud_messages.js` | `0` (new) | Classic Blood pickup/key/secret/death strings | `~110` |
| `web/audio.js` | `359` | Add `updateAmbientChannels()` looping gain ramp manager | `~440` |

Every single code file remains well under `1,000` LOC (max `~820` LOC).

---

## 8. Parallel Worktree Wave Plan

### Wave 4a-prep — Sequential Shared Seam *(Merge First, Tiny Diff)*
- **Branch `feat/phase4-prep`:**
  - *Owns:* `pkg/sim/constants.blood`, `pkg/sim/types.blood`, `pkg/sim/assets.blood`, `pkg/sim/world.blood` (struct init only), `pkg/sim/collision.blood`, `pkg/sim/wire.blood`, `pkg/wasm/sim_exports.blood`, `pkg/sim/core_tests.blood`, `pkg/sim/integration_tests.blood` (line `285` literal only), `pkg/sim/phase3_tests.blood` (`lines 11-55` entire `HudSnapshot` wire test: rename test, remove `buf64` block, allocate `buf` with `HUD_SNAPSHOT_BYTES = 176`), `web/wasm_buffers.js` (`HUD_SNAPSHOT_BYTES = 176` reader stub), `web/e2e_wasm_test.mjs` (`const HUD_SNAPSHOT_BYTES = 176;`).
  - *Deliverables:*
    - Add all shared Phase 4 constants (`INPUT_*` bits `13..18`, `kWeapon*` `0..13`, `HUD_SNAPSHOT_BYTES = 176`, `SFX_*`, `QAV_*`).
    - Expand `PlayerState.has_weapon: [bool; 14]` (updating literals in `world.blood:208`, `core_tests.blood:311`, `integration_tests.blood:285`), add all new `PlayerState`/`World` fields (pack, throw, kill/secret counters, `death_time`, `ambient_channels`, `sector_fx`), and extract `SimAssets` loader (`qavs` capacity **`128`**) into `pkg/sim/assets.blood`.
    - Add `clip_move_masked(..., hit_mask: u16)` in `pkg/sim/collision.blood` and keep `clip_move(...)` as a thin wrapper passing `CSTAT_SPR_BLOCK` so existing callers never break across parallel worktrees.
    - Land the canonical `176`-byte `HudSnapshot` and retire the `64`-byte `write_hud_snapshot` compat seam across `wire.blood`, `sim_exports.blood:108`, `core_tests.blood:169`, `phase3_tests.blood:11-55`, `web/wasm_buffers.js`, and `web/e2e_wasm_test.mjs:34`.
    - *Gate:* `mise run check && mise run lint && mise run test && mise run e2e` (green baseline before forking Wave 4a).

### Wave 4a — Sim Core, Flare Fixes, Arsenal & World Simulation *(Parallel)*
Two strictly disjoint worktrees branched from post-`4a-prep` `main`:
- **Worktree `feat/phase4-weapons`:**
  - *Owns:* `pkg/sim/weapons.blood`, `pkg/sim/weapons_extra.blood`, `pkg/sim/projectiles.blood`, `pkg/sim/items.blood`, `pkg/sim/player.blood`, `pkg/sim/phase3_tests.blood` (lines `173-175` Doctor's Bag test update + Beast Vision pack test update).
  - *Deliverables:*
    - Call `clip_move_masked(..., CSTAT_SPR_BLOCK | CSTAT_SPR_BLOCK_HITSCAN)` in `step_projectiles`; stuck flares (`STAT_FLARE`, `pic=2123`, delayed burst), Alt flare starburst (`kMissileFlareAlt`, `vel=597`, `explodeInfo[3]`, SFX `306`).
    - Implement Tommygun (`42`), Napalm (`46`, `vel=597`, `clipdist=24`), TNT (`62`/`6`), Prox (`64`/`11`), Remote (`65`/`12`), Spray Can (`60`/`7`, `vel=273`, `clipdist=16`), Guns Akimbo (`117`), `throw_power`, and expand `select_requested_weapon` (`pkg/sim/weapons.blood:293-315`).
    - Pack-item inventory (`0..4`), `INPUT_*` bits `13..18` (and update `phase3_tests.blood:173-175` for `ITEM_FIRST_AID` → pack slot `0` and `ITEM_BEAST_VISION` → pack slot `3`).
    - Death sequence (`death_time`, `death_roll_rad`, damage-type SFX `716/717/718` or silent drown per `player.cpp:2352-2381`, replacing placeholder `710..715`).
- **Worktree `feat/phase4-world-sim`:**
  - *Owns:* `pkg/sim/fx.blood`, `pkg/sim/ambience.blood`, `pkg/sim/sector_fx.blood`, `pkg/sim/generators.blood`, `pkg/sim/trigger_ops.blood`, `pkg/sim/triggers.blood`, `pkg/sim/motion.blood`, `pkg/sim/explosions.blood`, `pkg/sim/ai.blood`, `pkg/scene/sprites.blood`, `pkg/scene/walls.blood`, `pkg/scene/planes.blood`, `pkg/scene/types.blood`.
  - *Deliverables:*
    - `5`-way / `8`-way directional sprite rotation in `pkg/scene/sprites.blood` (Build XY conversion, `u32` `picanm.extra`, bounds-checked `tile_idx` loop, re-fetched dims/offsets, all `8` `new_vertex` calls at lines `188-191, 234-237` using `tile_idx.to_i16()`).
    - Pack `sector_id` (`bits 6..17`) + surface enum (`bits 18..20`: `0=none, 1=floor, 2=ceil, 3=wall`) into `SceneVertex.flags` (`36` B unchanged) across `walls.blood`, `planes.blood`, and `new_vertex` inside `emit_sprite_quad` (`pkg/scene/sprites.blood:188-191, 234-237`), called by `build_sprite_quads_slice` (`line 246`) — zero `pkg/wasm/scene_exports.blood` change required.
    - Wire `kExplosionFireball (3)` (switching `SEQ_EXPL_C2 (4)` at `pkg/sim/explosions.blood:110` to `SEQ 9` + `SFX 306`), `kExplosionSpray (4)`, `kExplosionNapalm (7)`, and armed things `401/402/419/420` in `pkg/sim/explosions.blood`.
    - `710` ambient sound engine (`ambience.blood`, `asound.cpp` formula, `rx=110/111` toggle).
    - `701/702/708/709/711` generators (clamping repeat delay `>= 1`) + `tx_id=1` (`nAllSecrets=11`) + `tx_id=2` (`cmd=64/65` secrets).
    - `416`/`417` breakable `data1..4` shatter FX + `!(cstat & 0x8000)` despawn guard (`trigger_ops.blood:435-456`) + `drop_msg=109` (`spr=328`) + `412` tree burn (`SEQ 25/26`).
    - `XSector` light waves (`0..11`, `50` sectors), floor panning deltas (`sec=79,81`), and `drag` (`sec=70,79,81`).

*(Integration step before Wave 4b: merge both into `main`, hook per-tick calls + dispatch `WorldCmd.SpawnMissile` by `kind` in `pkg/sim/world.blood:364`, and pass `mise run check && mise run lint && mise run test`.)*

### Wave 4b — WASM Exports, Classic HUD, Audio, `TRANS.TLU` & Game Loop
- **Worktree `feat/phase4-client`:**
  - *Owns:* `pkg/wasm/sim_exports.blood`, `web/*` (incl. `web/gl_atlas.js`, `web/gl_qav.js`, `web/gl_shaders.js`, `web/gl_renderer.js`, `web/gl_trans.js`, `web/audio.js`, `web/hud.js`, `web/hud_messages.js`, `web/hud.css`, `web/host.js`, `web/game_ui.js`, `web/index.html`, `web/input.js`, `web/play_loop.js`, `web/wasm_client.js`, `web/wasm_buffers.js`), `pkg/sim/phase4_tests.blood`.
  - *Deliverables:*
    - `3` new exports (`34` total) using `mut out: [u8]`: `b2_sim_reset_skill`, `b2_sim_ambient_state`, `b2_sector_fx_state`.
    - `web/audio.js`: looping ambient channel manager (`src.loop = true`, smooth gain ramp).
    - `web/gl_qav.js`: raise `MAX_UI_QUADS` `96` → `128`.
    - `web/hud.js` + `web/hud_messages.js` + `web/hud.css`: 12-slot ammo matrix (highlighting via `hud.weaponAmmo`), pack item + popup strip, throw gauge, classic messages, intermission overlay (tile `2038`, kills/secrets/time/super secret).
    - `web/gl_atlas.js` (`TEXTURE4` `u_trans`), `web/gl_shaders.js` (integer `out uint` shader variants), `web/gl_renderer.js` + `web/gl_trans.js`: `u_sector_fx` texture sampling (zero-rebuild waves & floor pan) + `R8UI` world FBO `TRANS.TLU` indexed translucency pass (both ROR Step 5 and Step 7, `R8UI→R8UI` copy, fullscreen resolve pass, preserving Step 6.5 depth restore!).
    - `web/host.js` + `web/game_ui.js` + `web/index.html` + `web/input.js` + `web/play_loop.js`: skill selector `0..4`, death tilt + `deadTicks > 60` `INPUT_USE` restart gate, intermission replay, pack keys (`[`/`]`/`Enter`/`M`/`B`/`I`, keeping `E`/`F`=Use, `C`/`Ctrl`=Crouch, wheel=weapon cycle, `pendingWeaponSlot` `1..7`).

### Wave 4c — E2E, Real-`E1M1` Verification & Polish Gate
1. **Native unit & real-`E1M1` integration tests (`mise run test`):**
   - Assert `size_of<HudSnapshot>() == 176`.
   - Flare hits idle `202` Cultist (`cstat=0x0180`), sticks as `STAT_FLARE` (`pic=2123`), burns & bursts.
   - `tx_id=1` sets `secrets_total == 11`; triggering `sec=154` sets `super_secrets == 1`.
   - Skill `0..4` spawn exact killable counts (`10, 13, 18, 25, 26`) and `spr=202` Bat spawns only on skill `4`.
   - `710` ambient returns `9` deduplicated channels at start (`spr=264/265` stay inactive until `rx=110/111`).
   - `sec=79/81` pan floor UVs and `sec=0/120` vary `sector_fx` shade deltas over `clock_120`.
   - Breakable `spr=328` shatters on hitscan and drops `109`.
   - Tommygun, Napalm, TNT, Prox, Remote, Spray Can, Akimbo ammo consumption & projectile/blast tests.
   - 5-way directional sprite tests verifying `oct` `0..4` unflipped and `5..7` flipped (`xflip`).
2. **Build & E2E (`mise run ci`):**
   - `check`, `lint`, `test`, `wasm` (`< 300 KB` gzipped), `node web/e2e_wasm_test.mjs` + `node web/e2e_phase4_test.mjs` (34 exports, skill reset `0..4`, `176`-byte HUD, ambient state, sector FX buffer bounds).
3. **Manual Browser Playthrough Checklist:**
   - Start `E1M1` at each difficulty (`0` and `4` — verify Bat in `sec=133` on Extra Crispy).
   - Shoot idle cultist with Flare Pistol (stick + burn + scream); test RMB starburst (`8` flares).
   - Walk behind an enemy to verify 5-way rotation; inspect flickering lights (`sec=66, 120, 121`) and moving water/blood floor (`sec=79, 81`).
   - Listen for ambient night/fire/wind audio smoothly fading as you move.
   - Pick up Doctor's Bag (`sec=131`), Beast Vision (`sec=130`), verify pack strip + `M`/`B`/`[`/`]`/`Enter`.
   - Break vases/windows (`416`/`417`/`511`), trigger Caleb one-liners (`711`), kill cultists for Skull/Dagger keys.
   - Toggle Bloodbath/test weapons to verify Tommygun, Napalm (`+sec=154` Super Secret!), TNT/Prox/Remote, Spray Can, and Akimbo dual QAVs.
   - Verify Caleb death tilt + scream + `R` restart.
   - Hit exit switch `spr=537` → verify Intermission tally (`Kills`, `Secrets /11`, `Super Secret`, `Time`, `MOANS` SFX) and replay.

---

## 9. Risks, NBlood Quirks & Post-Phase 4 Deferrals

### 9.1 Verified Risks & Quirks
- **WebGL2 `R8UI` + `blitFramebuffer`:** Copying an `R8UI` attachment requires `gl.NEAREST` and matching integer internalformat. Provide a one-flag fallback to `RGBA8` alpha blend if any browser reports incomplete FBO.
- **Audio autoplay & ambient loops:** All `9` `E1M1` ambient SFX have `loopStart == -1`. Force `src.loop = true` and start/resume `AudioContext` on first user gesture; cap simultaneous FX voices to avoid clipping.
- **Invisible breakables (`pic=0`):** `71` of `129` `416` sprites in `E1M1` have `picnum == 0` with `CSTAT_SPR_BLOCK_HITSCAN`. Do not early-out hitscan on `picnum == 0`!
- **`asound.cpp:90, 94` quirk:** NBlood calls `FX_PlayLoopedRaw` at line **90** and resets `pChannel->at4 = 0;` at line **94** right after `FX_SetPan` while keeping `bActive` latched. Our state-buffer exporter avoids this latent latch issue cleanly by recomputing active volumes each tick.
- **`Akimbo Napalm` v1.21 vs v1.0x:** v1.21 uses `QAV 122` for alt-fire (`weapon.cpp:2641`), not `QAV 123`.
- **Blood `0.0.19` constraints:** Keep all shift counts `u32`, explicit `.to_*()` conversions, `@overflow(wrap)` on wrapping math, and `caps: []` / zero `unsafe`. Watch `web/styles.css` (`882` LOC) and `pkg/sim/types.blood` (`834` LOC) so no edit ever crosses `1,000` LOC.

### 9.2 Post-Phase 4 Deferrals
- Remaining maps: `E1M2`–`E1M8`, Episodes 2–4, *Cryptic Passage* (`underwater` drowning/choke, `damage_type` lava/acid floors, `crush` ceilings, `bob_*` platforms, `612` path sectors, `613/615` rotate-marked).
- Full `Voodoo Doll (44/70)` FSM (`QAV 100..110`) and `Tesla Cannon` / `Life Leech` weapons.
- `KVX` voxel models (`64` lumps in `BLOOD.RFF`; `view_type` `6`/`7`).
- `.SMK` Smacker cutscenes (`movie/`).
- MIDI/OPL music playback (`CBLOOD*.MID`, `GMTIMBRE.TMB`).
- Multiplayer / netcode / Bloodbath / CTF (and `145/146` flag bases).
- Savegames and `.DEM` demo playback.
