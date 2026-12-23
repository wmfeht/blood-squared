# Reproducing the Blood² audit observations

**Historical probes only.** Use `BLOOD_NO_VERDICT_CACHE=1 mise run ci` for the [current regression suite](nblood-audit.md#fixes-and-regression-coverage). The assertions below intentionally reproduce the old behavior, including the bugs.

To reproduce the baseline, use a separate checkout of `53c9f29cb455` and copy this file to `docs/nblood-audit-probes.md` there. Run from the repo root with the project toolchain and the retail v1.21 `assets` link in place. Neither command needs an NBlood executable.

## Native checks

This copies the simulation and its test helpers into a temporary workspace and extracts the Blood block below as a test file. The suite combines synthetic rooms, direct handler calls, simulation steps and retail resources. M1 copies only the sector settings into the fixture. M7 counts affected generators at startup. A1 and A4 reuse the cultist fixture with the actor kind changed to an axe zombie. V1 sets an eight-tic frame duration in memory to test the exact boundary. Its preliminary sound check only verifies that the loaded QAVs contain sound records.

```sh
mise exec -- python - <<'PY'
from pathlib import Path
import os
import shutil
import subprocess
import tempfile

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    shutil.copytree('pkg', root / 'pkg')
    shutil.copy('workspace.blood', root)
    (root / 'assets').symlink_to(Path('assets').resolve(strict=True))
    src = Path('docs/nblood-audit-probes.md').read_text().split('\n```blood\n')[1].split('\n```')[0]
    (root / 'pkg/sim/audit_tests.blood').write_text(src + '\n')
    subprocess.run(['blood', 'test', 'pkg/sim', '-k', 'probe'], cwd=root, check=True,
                   env={**os.environ, 'BLOOD_NO_VERDICT_CACHE': '1'})
PY
```

## WASM checks

Run `mise run wasm` first. The output shows the step number followed by both sectors' pan bytes for P5, the camera's two horizontal coordinates for P6, and the weapon tile and its X coordinate for V3. Compare the values against the corresponding rows in the report.

```sh
mise exec -- node --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const { instance } = await WebAssembly.instantiate(readFileSync('web/blood2.wasm'), {})
const e = instance.exports
e.__wasm_call_ctors?.()
const h = e.b2_open(640, 480)
function load(bytes, fn) {
  const p = e.blood_alloc(bytes.length, 16)
  new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes)
  assert.ok(fn(h, p, bytes.length) >= 0)
  e.blood_free(p, bytes.length)
}
load(readFileSync('assets/BLOOD.RFF'), e.b2_load_rff)
for (let i = 0; i <= 17; i++) {
  load(readFileSync('assets/TILES' + String(i).padStart(3, '0') + '.ART'), e.b2_load_art)
}
load(Buffer.from('E1M1'), e.b2_load_map)
const hud = e.blood_alloc(176, 16)
const fx = e.blood_alloc(620, 16)
const q = e.blood_alloc(256, 16)
function step(forward) {
  assert.ok(e.b2_sim_tick(h, 0, forward, 0, 0, 0, hud, 176) >= 0)
}

assert.equal(e.b2_sim_reset(h), 0)
for (let i = 1; i <= 5; i++) {
  step(0)
  assert.equal(e.b2_sector_fx_state(h, fx, 620), 155)
  const buf = new Uint8Array(e.memory.buffer, fx, 620)
  console.log('P5', i, buf[79 * 4 + 2], buf[81 * 4 + 2])
}

assert.equal(e.b2_sim_reset_skill(h, 0), 0)
for (let i = 1; i <= 41; i++) {
  step(i <= 37 ? 127 : -127)
  const v = new DataView(e.memory.buffer, hud, 176)
  if (i >= 36) console.log('P6', i, v.getFloat32(44, true), v.getFloat32(52, true))
}

assert.equal(e.b2_sim_reset(h), 0)
for (let i = 1; i <= 74; i++) {
  step(127)
  if (![36, 37, 73, 74].includes(i)) continue
  assert.ok(e.b2_qav_quads(h, q, 256) > 0)
  const v = new DataView(e.memory.buffer, q, 256)
  console.log('V3', i, v.getInt32(0, true), v.getFloat32(4, true))
}
e.b2_close(h)
JS
```

## Native probe source

```blood
namespace sim

fn probe_rooms() -> World {
    let secs: Vec<formats.Sector> = Vec.new()
    secs.push(make_empty_sector(0i16, 4i16, -32768i32, 0i32))
    secs.push(make_empty_sector(4i16, 4i16, -32768i32, 0i32))

    let walls: Vec<formats.Wall> = Vec.new()
    walls.push(make_empty_wall(0i32, 0i32, 1i16, -1i16, -1i16, 0u16))
    walls.push(make_empty_wall(1024i32, 0i32, 2i16, 7i16, 1i16, 0u16))
    walls.push(make_empty_wall(1024i32, 1024i32, 3i16, -1i16, -1i16, 0u16))
    walls.push(make_empty_wall(0i32, 1024i32, 0i16, -1i16, -1i16, 0u16))

    walls.push(make_empty_wall(1024i32, 0i32, 5i16, -1i16, -1i16, 0u16))
    walls.push(make_empty_wall(2048i32, 0i32, 6i16, -1i16, -1i16, 0u16))
    walls.push(make_empty_wall(2048i32, 1024i32, 7i16, -1i16, -1i16, 0u16))
    walls.push(make_empty_wall(1024i32, 1024i32, 4i16, 1i16, 0i16, 0u16))

    let xs: Vec<formats.XSector> = Vec.new()
    xs.push(formats.empty_xsector())
    let xw: Vec<formats.XWall> = Vec.new()
    xw.push(formats.empty_xwall())
    let xsp: Vec<formats.XSprite> = Vec.new()
    xsp.push(formats.empty_xsprite())

    World.from_map(make_test_map(move secs, move walls, Vec.new(), move xs, move xw, move xsp))
}

test "probe M1 repeated secret" {
    provide { std.sys.SystemFs } {
        let loaded = load_real_e1m1()?
        let m = loaded.0
        let x = m.x_sectors[m.sectors[12].extra.to_u64()]
        assert x.enter && x.tx_id == 2u32 && x.command == 64u32
        assert x.trigger_once
        let w = probe_rooms()
        w.geo.x_sectors.push(x)
        w.geo.sectors[1].extra = 1i16
        let a = SimAssets.empty()
        for _k in 0u32..2u32 {
            w.player.x = 900i32
            w.player.vx = 200i32 << 12i32
            sim_tick(mut w, a, SimInput.empty())
            assert w.player.sect.raw == 1u16
            w.player.vx = -200i32 << 12i32
            sim_tick(mut w, a, SimInput.empty())
            assert w.player.sect.raw == 0u16
        }
        assert w.secrets_found == 2u16
    }
}

test "probe I1 W1 through wall pickup and damage" {
    let w = probe_rooms()
    w.geo.walls[1].next_sector = -1i16
    w.geo.walls[7].next_sector = -1i16
    w.geo.walls[1].next_wall = -1i16
    w.geo.walls[7].next_wall = -1i16
    w.player.x = 800i32
    let a = SimAssets.empty()
    let _item = spawn_dropped_item(mut w, ITEM_AMMO_FLARES, 1248i32, 512i32, 0i32, SectorId { raw: 1u16 })
    sim_tick(mut w, a, SimInput.empty())
    assert w.player.ammo[AMMO_FLARES] == 8i32
    let t = spawn_tnt_actor(mut w, 1248i32, 512i32, 0i32, 0i32, 0i32, 0i32, 0i16, SectorId { raw: 1u16 }, w.player.sprite_id, 0u16, false)
    let cmds: Vec<WorldCmd> = Vec.new()
    act_explode_sprite(mut w, a, t, w.player.sprite_id, mut cmds)
    sim_tick(mut w, a, SimInput.empty())
    assert w.player.hp < PLAYER_START_HP
}

test "probe M2 reversal" {
    let w = make_box_world(-32768i32, 0i32)
    let x = formats.empty_xsector()
    x.interruptable = true
    x.busy_time_a = 10u16
    x.busy_time_b = 10u16
    x.off_ceil_z = -32768i32
    x.on_ceil_z = -65536i32
    w.geo.x_sectors.push(x)
    w.geo.sectors[0].extra = 1i16
    w.geo.sectors[0].lotag = SECTOR_Z_MOTION
    let cmds: Vec<WorldCmd> = Vec.new()
    operate_sector(mut w, 0u64, CMD_TOGGLE, OBJ_SYSTEM, 0u16, SPRITE_NONE, mut cmds)
    step_sector_motions(mut w, mut cmds)
    let a = w.geo.x_sectors[1].busy
    assert a > 0u32 && a < 65536u32
    operate_sector(mut w, 0u64, CMD_TOGGLE, OBJ_SYSTEM, 0u16, SPRITE_NONE, mut cmds)
    step_sector_motions(mut w, mut cmds)
    assert w.geo.x_sectors[1].busy == a * 2u32
}

test "probe M7 generator" {
    provide { std.sys.SystemFs } {
        let loaded = load_real_e1m1()?
        let w = World.from_map(move loaded.0)
        let num = 0i32
        for i in 0u64..w.geo.sprites.len() {
            if w.actors.alive[i] && (w.actors.kind[i] == GEN_DRIP_WATER || w.actors.kind[i] == GEN_DRIP_BLOOD) {
                let x = w.geo.x_sprites[w.geo.sprites[i].extra.to_u64()]
                if x.state != x.rest_state.to_u32() && x.busy_time > 0u16 && x.rx_id == 0u32 {
                    num = num + 1i32
                }
            }
        }
        assert num == 5i32
    }
}

test "probe A2 A4 enemy damage" {
    let w = make_box_world(-32768i32, 0i32)
    let a = SimAssets.empty()
    let cmds: Vec<WorldCmd> = Vec.new()
    for skill in 0u8..5u8 {
        w.skill = skill
        let id = spawn_test_cultist(mut w, 1300i32, 512i32, -4096i32, 640i32)
        apply_damage_actor(mut w, a, id, 160i32, DMG_BULLET, w.player.sprite_id, mut cmds)
        assert w.actors.hp[id.index.to_u64()] == 560i32
    }
    w.skill = 2u8
    let z = spawn_test_cultist(mut w, 1400i32, 512i32, -4096i32, 16i32)
    let i = z.index.to_u64()
    w.actors.kind[i] = DUDE_ZOMBIE_AXE
    apply_damage_actor(mut w, a, z, 16i32, DMG_BURN, w.player.sprite_id, mut cmds)
    assert w.actors.hp[i] == 0i32
    assert w.actors.kind[i] != DUDE_BURNING_ZOMBIE
    assert w.kills_found == 1u16
}

test "probe A1 wall and melee" {
    let w = probe_rooms()
    w.geo.walls[1].next_sector = -1i16
    w.geo.walls[7].next_sector = -1i16
    w.geo.walls[1].next_wall = -1i16
    w.geo.walls[7].next_wall = -1i16
    let z = spawn_test_cultist(mut w, 1280i32, 512i32, -4096i32, 960i32)
    let i = z.index.to_u64()
    w.actors.kind[i] = DUDE_ZOMBIE_AXE
    w.actors.sect[i] = SectorId { raw: 1u16 }
    w.actors.ang[i] = 1024i16
    ai_set_target_sprite(mut w, i, w.player.sprite_id)
    let cmds: Vec<WorldCmd> = Vec.new()
    seq_cb_zombie_hack(mut w, z, mut cmds)
    apply_commands(mut w, cmds)
    assert w.player.hp == PLAYER_START_HP - 288i32
}

test "probe P1 P4 velocity" {
    let w = make_box_world(-65536i32, 0i32)
    w.player.z = -4096i32
    w.player.on_ground = false
    w.player.vz = 0x200000i32
    let a = SimAssets.empty()
    sim_tick(mut w, a, SimInput.empty())
    assert w.player.on_ground && w.player.vz == 0i32 && w.player.hp == PLAYER_START_HP
    let cmds: Vec<WorldCmd> = Vec.new()
    concuss_sprite(mut w, w.player.sprite_id, 0i32, 512i32, 0i32, 900i32, SPRITE_NONE, mut cmds)
    apply_commands(mut w, cmds)
    assert w.player.vx == 0i32 && w.player.hp < PLAYER_START_HP
}

test "probe W11 W12 weapon selection" {
    provide { std.sys.SystemFs } {
        let loaded = load_real_e1m1()?
        let a = SimAssets.from_rff(loaded.1)?
        let w = make_box_world(-32768i32, 0i32)
        w.player.has_weapon[WPN_FLARE.to_u64()] = true
        w.player.ammo[AMMO_FLARES] = 1i32
        sim_tick(mut w, a, make_input(INPUT_FIRE))
        assert w.player.weapon_timer > 4i32
        sim_tick(mut w, a, make_input(2u32 << INPUT_WPN_SLOT_SHIFT))
        run_ticks(mut w, a, 60u32)
        assert w.player.cur_weapon == WPN_PITCHFORK
        sim_tick(mut w, a, make_input(2u32 << INPUT_WPN_SLOT_SHIFT))
        run_ticks(mut w, a, 60u32)
        assert w.player.cur_weapon == WPN_FLARE
        sim_tick(mut w, a, make_input(INPUT_FIRE))
        run_ticks(mut w, a, 60u32)
        assert w.player.ammo[AMMO_FLARES] == 0i32 && w.player.cur_weapon == WPN_FLARE
    }
}

test "probe W9 V4 V5 death spray and sequences" {
    provide { std.sys.SystemFs } {
        let loaded = load_real_e1m1()?
        let a = SimAssets.from_rff(loaded.1)?
        let w = make_box_world(-32768i32, 0i32)
        w.player.has_weapon[WPN_SPRAY.to_u64()] = true
        w.player.ammo[AMMO_SPRAY] = 480i32
        sim_tick(mut w, a, make_input(7u32 << INPUT_WPN_SLOT_SHIFT))
        run_ticks(mut w, a, 60u32)
        assert w.player.cur_weapon == WPN_SPRAY
        sim_tick(mut w, a, make_input(INPUT_ALT_FIRE))
        run_ticks(mut w, a, 180u32)
        assert w.player.weapon_timer == 0i32 && w.player.weapon_state == 6i8
        assert w.player.ammo[AMMO_SPRAY] == 480i32 && w.player.hp == PLAYER_START_HP
        let c = spawn_test_cultist(mut w, 1300i32, 512i32, -4096i32, 640i32)
        let i = c.index.to_u64()
        let cmds: Vec<WorldCmd> = Vec.new()
        ai_new_state(mut w, a, i, AiState.CultistDodge, mut cmds)
        let tpf = w.actors.seq_timer[i]
        assert tpf > 0u16
        for _j in 0u16..((tpf + 3u16) / 4u16) {
            step_seq_actors(mut w, a, mut cmds)
        }
        assert w.actors.seq_frame[i] == 1u8
        ai_new_state(mut w, a, i, AiState.CultistChase, mut cmds)
        assert w.actors.seq_frame[i] == 0u8 && w.actors.seq_timer[i] == tpf
        let w2 = make_box_world(-32768i32, 0i32)
        sim_tick(mut w2, a, make_input(INPUT_FIRE))
        let tm = w2.player.weapon_timer
        assert tm > 0i32
        apply_damage_player(mut w2, 2000i32)
        run_ticks(mut w2, a, 90u32)
        assert w2.player.weapon_timer == tm
        let out: Vec<QavQuad> = Vec.new()
        build_qav_quads(w2, a, mut out)
        assert out.len() > 0u64
    }
}

test "probe A3 A12 I2 player and inventory" {
    for skill in 0u8..5u8 {
        let w = make_box_world(-32768i32, 0i32)
        w.skill = skill
        apply_damage_player_typed(mut w, 64i32, DMG_BULLET)
        assert w.player.hp == 1536i32
        w.player.hp = 16i32
        apply_damage_player_typed(mut w, 8i32, DMG_BULLET)
        assert !w.player.dead && w.player.hp == 8i32
    }
    let w = make_box_world(-32768i32, 0i32)
    let x = spawn_dropped_item(mut w, ITEM_WEAPON_NAPALM, 512i32, 512i32, 0i32, w.player.sect)
    apply_pickup_item(mut w, x, ITEM_WEAPON_NAPALM)
    assert w.player.ammo[AMMO_GASOLINE] == 12i32
}

test "probe V1 retail sound and SEQ boundary" {
    provide { std.sys.SystemFs } {
        let loaded = load_real_e1m1()?
        let a = SimAssets.from_rff(loaded.1)?
        let found = false
        for q in a.qavs {
            match q {
                .Some(anim) => {
                    for f in anim.frames {
                        if f.sound.sound > 0i32 {
                            found = true
                        }
                    }
                },
                .None => {}
            }
        }
        assert found
        let w = make_box_world(-32768i32, 0i32)
        let c = spawn_test_cultist(mut w, 1300i32, 512i32, -4096i32, 640i32)
        let i = c.index.to_u64()
        let cmds: Vec<WorldCmd> = Vec.new()
        let n = seq_lut_index(a.seq_assets, SEQ_CULTIST_SHOT_BASE + 9i16).to_u64()
        a.seq_assets.seqs[n].ticks_per_frame = 8i16
        ai_new_state(mut w, a, i, AiState.CultistChase, mut cmds)
        step_seq_actors(mut w, a, mut cmds)
        assert w.actors.seq_frame[i] == 0u8
        step_seq_actors(mut w, a, mut cmds)
        assert w.actors.seq_frame[i] == 1u8
    }
}
```
