// End-to-end Node test for freestanding web/blood2.wasm against Blood 1.21 assets.
// Usage: node web/e2e_wasm_test.mjs

import assert from "node:assert/strict";
import "./audio_test.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const WASM_PATH = path.join(repoRoot, "web", "blood2.wasm");
const RFF_PATH = path.join(repoRoot, "assets", "BLOOD.RFF");
const SOUNDS_PATH = path.join(repoRoot, "assets", "SOUNDS.RFF");
const ART_DIR = path.join(repoRoot, "assets");

const FB_WIDTH = 640;
const FB_HEIGHT = 480;
const FB_BYTES = FB_WIDTH * FB_HEIGHT * 4;
const STATS_LEN = 7;
const STATS_BYTES = STATS_LEN * 4;
const WASM_ALIGN = 16;
const SCENE_VERTEX_BYTES = 36;
const DRAW_RANGE_BYTES = 16;
const ROR_LINK_BYTES = 40;
const B2_ERR_NO_RFF = -4;
const B2_ERR_NOT_FOUND = -5;
const B2_ERR_NO_MAP = -7;
const B2_ERR_BUFFER_TOO_SMALL = -8;
const B2_ERR_INVALID_ARG = -9;
const B2_ERR_OVERFLOW = -10;
const HUD_SNAPSHOT_BYTES = 176;
const AUDIO_EVENT_BYTES = 28;
const QAV_QUAD_BYTES = 32;
const QAV_OUT_BYTES = QAV_QUAD_BYTES * 8;
const SFX_META_LEN = 5;
const SFX_META_BYTES = SFX_META_LEN * 4;
const INPUT_FIRE = 1;
const INPUT_ALT_FIRE = 2;
const INPUT_JUMP = 8;
const INPUT_WPN_SLOT_SHIFT = 8;
const INPUT_GRANT_TEST_WEAPONS = 4096;

const REQUIRED_RUNTIME_EXPORTS = ["memory", "blood_alloc", "blood_free"];
const REQUIRED_B2_EXPORTS = [
  "b2_open",
  "b2_close",
  "b2_load_rff",
  "b2_load_art",
  "b2_load_surface",
  "b2_load_map",
  "b2_tile_count",
  "b2_tile_dims",
  "b2_map_stats",
  "b2_render_tile",
  "b2_render_map2d",
  "b2_pal_rgba_bytes",
  "b2_plu_bytes",
  "b2_trans_bytes",
  "b2_tile_info",
  "b2_tile_pixels_rowmajor",
  "b2_sky_info",
  "b2_scene_build",
  "b2_scene_stats",
  "b2_scene_draw_ranges",
  "b2_camera_stack",
  "b2_scene_copy_verts",
  "b2_scene_dirty_ranges",
  "b2_ror_links",
  "b2_scene_build_sprites",
  "b2_sim_reset",
  "b2_sim_reset_skill",
  "b2_sim_tick",
  "b2_sim_pop_audio",
  "b2_sim_ambient_state",
  "b2_sector_fx_state",
  "b2_qav_quads",
  "b2_load_sounds_rff",
  "b2_sfx_pcm_len",
  "b2_sfx_pcm",
];

function allocBytes(exports, byteLen) {
  const ptr = exports.blood_alloc(byteLen, WASM_ALIGN) >>> 0;
  assert.notEqual(ptr, 0, `blood_alloc(${byteLen}, ${WASM_ALIGN}) returned null`);
  return ptr;
}

function withTempBytes(exports, bytes, fn) {
  if (bytes.byteLength === 0) return fn(0, 0);
  const ptr = allocBytes(exports, bytes.byteLength);
  try {
    new Uint8Array(exports.memory.buffer, ptr, bytes.byteLength).set(bytes);
    return fn(ptr, bytes.byteLength);
  } finally {
    exports.blood_free(ptr, bytes.byteLength);
  }
}

function withTempOut(exports, byteLen, fn) {
  const ptr = allocBytes(exports, byteLen);
  try {
    return fn(ptr);
  } finally {
    exports.blood_free(ptr, byteLen);
  }
}

function analyzeRgba(buf, width, height) {
  const distinct = new Set();
  let alphaNon255 = 0;
  const totalPx = width * height;
  for (let i = 0; i < totalPx * 4; i += 4) {
    if (buf[i + 3] !== 255) alphaNon255 += 1;
    distinct.add((buf[i] << 16) | (buf[i + 1] << 8) | buf[i + 2]);
  }
  return { distinctColors: distinct.size, distinctSet: distinct, alphaNon255 };
}

function approxEq(a, b, eps = 1e-4) {
  return Math.abs(a - b) <= eps;
}

function verifyPassVerts(exports, handle, pass, vertCount, tileCount) {
  assert.ok(vertCount > 0, `Expected pass ${pass} vertex count > 0`);
  const chunkVerts = 2048;
  withTempOut(exports, chunkVerts * SCENE_VERTEX_BYTES, (ptr) => {
    let copied = 0;
    while (copied < vertCount) {
      const want = Math.min(chunkVerts, vertCount - copied);
      const rc = exports.b2_scene_copy_verts(handle, pass, copied, ptr, want * SCENE_VERTEX_BYTES);
      assert.equal(rc, want, `b2_scene_copy_verts(pass=${pass}, start=${copied}) expected ${want}, got ${rc}`);
      const view = new DataView(exports.memory.buffer, ptr, rc * SCENE_VERTEX_BYTES);
      for (let i = 0; i < rc; i++) {
        const o = i * SCENE_VERTEX_BYTES;
        for (const off of [0, 4, 8, 12, 16, 28, 32]) {
          assert.ok(Number.isFinite(view.getFloat32(o + off, true)), `Non-finite float at pass=${pass} vert=${copied + i} off=${off}`);
        }
        const tileId = view.getUint32(o + 20, true);
        assert.ok(tileId < tileCount, `Invalid tile_id=${tileId} >= ${tileCount} at pass=${pass} vert=${copied + i}`);
      }
      copied += rc;
    }
  });
}

function main() {
  const wasmBytes = fs.readFileSync(WASM_PATH);
  const rawSize = wasmBytes.byteLength;
  const gzipSize = gzipSync(wasmBytes).byteLength;
  assert.ok(gzipSize < 256000, `WASM gzip size ${gzipSize} exceeds 250 KB budget`);

  const mod = new WebAssembly.Module(wasmBytes);
  const imports = WebAssembly.Module.imports(mod);
  assert.equal(
    imports.length,
    0,
    `Expected zero WASM imports, got ${imports.length}: ${imports.map((i) => `${i.module}.${i.name}`).join(", ")}`
  );

  const instance = new WebAssembly.Instance(mod, {});
  const exports = instance.exports;
  if (typeof exports.__wasm_call_ctors === "function") exports.__wasm_call_ctors();

  for (const name of [...REQUIRED_RUNTIME_EXPORTS, ...REQUIRED_B2_EXPORTS]) {
    assert.ok(name in exports, `Missing required WASM export: ${name}`);
  }

  assert.equal(exports.b2_tile_count(0n) >>> 0, 0);
  assert.equal(exports.b2_tile_dims(0n, 0) >>> 0, 0);
  assert.equal(exports.b2_camera_stack(0n, 0), -1);
  exports.b2_close(0n);

  assert.equal(exports.b2_open(0, 480), 0n);
  assert.equal(exports.b2_open(640, 0), 0n);
  assert.equal(exports.b2_open(10000, 10000), 0n);

  const handle = exports.b2_open(FB_WIDTH, FB_HEIGHT);
  assert.equal(typeof handle, "bigint");
  assert.notEqual(handle, 0n);

  const fbPtr = allocBytes(exports, FB_BYTES);
  const statsPtr = allocBytes(exports, STATS_BYTES);

  try {
    assert.ok(exports.b2_load_rff(0n, 0, 0) < 0);
    assert.ok(exports.b2_load_art(0n, 0, 0) < 0);
    assert.ok(exports.b2_load_map(0n, 0, 0) < 0);
    assert.ok(exports.b2_map_stats(0n, statsPtr, STATS_LEN) < 0);
    assert.ok(exports.b2_render_tile(0n, 0, 1, fbPtr, FB_BYTES) < 0);
    assert.ok(exports.b2_render_map2d(0n, 0, 0, 256, fbPtr, FB_BYTES) < 0);
    assert.ok(exports.b2_pal_rgba_bytes(0n, statsPtr, 4) < 0);
    assert.ok(exports.b2_plu_bytes(0n, statsPtr, 4) < 0);
    assert.ok(exports.b2_trans_bytes(0n, statsPtr, 4) < 0);
    assert.ok(exports.b2_tile_info(0n, 0, statsPtr, 8) < 0);
    assert.ok(exports.b2_tile_pixels_rowmajor(0n, 0, statsPtr, 4) < 0);
    assert.ok(exports.b2_sky_info(0n, statsPtr, 20) < 0);
    assert.ok(exports.b2_scene_build(0n) < 0);
    assert.ok(exports.b2_scene_stats(0n, statsPtr, 7) < 0);
    assert.ok(exports.b2_scene_draw_ranges(0n, statsPtr, 16) < 0);
    assert.ok(exports.b2_scene_copy_verts(0n, 0, 0, statsPtr, 36) < 0);
    assert.ok(exports.b2_scene_dirty_ranges(0n, statsPtr, 3) < 0);
    assert.ok(exports.b2_ror_links(0n, statsPtr, 40) < 0);
    assert.ok(exports.b2_scene_build_sprites(0n, 0, 0, 0, 0, -1, statsPtr, 2, fbPtr, 36) < 0);
    assert.ok(exports.b2_sim_reset(0n) < 0);
    assert.ok(exports.b2_sim_tick(0n, 0, 0, 0, 0, 0, fbPtr, HUD_SNAPSHOT_BYTES) < 0);
    assert.ok(exports.b2_sim_pop_audio(0n, fbPtr, AUDIO_EVENT_BYTES) < 0);
    assert.ok(exports.b2_qav_quads(0n, fbPtr, QAV_OUT_BYTES) < 0);
    assert.ok(exports.b2_load_sounds_rff(0n, 0, 0) < 0);
    assert.ok(exports.b2_sfx_pcm_len(0n, 411) < 0);
    assert.ok(exports.b2_sfx_pcm(0n, 411, statsPtr, SFX_META_LEN, fbPtr, 16) < 0);
    assert.equal(exports.b2_sfx_pcm_len(handle, 411), B2_ERR_NO_RFF);

    const encoder = new TextEncoder();
    const e1m1Bytes = encoder.encode("E1M1");
    assert.ok(withTempBytes(exports, e1m1Bytes, (ptr, len) => exports.b2_load_map(handle, ptr, len)) < 0);

    const rffBytes = new Uint8Array(fs.readFileSync(RFF_PATH));
    const lumpCount = withTempBytes(exports, rffBytes, (ptr, len) => exports.b2_load_rff(handle, ptr, len));
    assert.ok(lumpCount >= 600, `Expected BLOOD.RFF lump count >= 600, got ${lumpCount}`);

    assert.equal(exports.b2_pal_rgba_bytes(handle, statsPtr, 16), B2_ERR_BUFFER_TOO_SMALL);
    assert.equal(exports.b2_plu_bytes(handle, statsPtr, 16), B2_ERR_BUFFER_TOO_SMALL);
    assert.equal(exports.b2_trans_bytes(handle, statsPtr, 16), B2_ERR_BUFFER_TOO_SMALL);
    withTempOut(exports, 5120, (ptr) => {
      assert.equal(exports.b2_pal_rgba_bytes(handle, ptr, 5120), 5120);
      const pal = new Uint8Array(exports.memory.buffer, ptr, 5120);
      assert.equal(pal[255 * 4 + 3], 0, "Palette index 255 alpha must be 0");
      assert.equal(pal[10 * 4 + 3], 255, "Non-transparent palette entry alpha must be 255");
    });
    withTempOut(exports, 245760, (ptr) => {
      assert.equal(exports.b2_plu_bytes(handle, ptr, 245760), 245760);
    });
    withTempOut(exports, 65536, (ptr) => {
      assert.equal(exports.b2_trans_bytes(handle, ptr, 65536), 65536);
    });

    let totalArtLoaded = 0;
    for (let i = 0; i <= 17; i++) {
      const name = `TILES${String(i).padStart(3, "0")}.ART`;
      const artBytes = new Uint8Array(fs.readFileSync(path.join(ART_DIR, name)));
      const loaded = withTempBytes(exports, artBytes, (ptr, len) => exports.b2_load_art(handle, ptr, len));
      assert.ok(loaded > 0, `Expected ${name} tiles > 0, got ${loaded}`);
      totalArtLoaded += loaded;
    }

    assert.ok(withTempBytes(exports, new Uint8Array([0xff, 0xfe]), (ptr, len) => exports.b2_load_map(handle, ptr, len)) < 0);
    assert.ok(withTempBytes(exports, encoder.encode("NOPE"), (ptr, len) => exports.b2_load_map(handle, ptr, len)) < 0);

    assert.equal(withTempBytes(exports, encoder.encode("E1M1.MAP"), (ptr, len) => exports.b2_load_map(handle, ptr, len)), 155);
    assert.equal(withTempBytes(exports, e1m1Bytes, (ptr, len) => exports.b2_load_map(handle, ptr, len)), 155);
    assert.ok(exports.b2_map_stats(handle, statsPtr, 6) < 0);
    assert.equal(exports.b2_map_stats(handle, statsPtr, STATS_LEN), 7);
    const statsView = new DataView(exports.memory.buffer, statsPtr, STATS_BYTES);
    const stats = {
      numSectors: statsView.getInt32(0, true),
      numWalls: statsView.getInt32(4, true),
      numSprites: statsView.getInt32(8, true),
      startX: statsView.getInt32(12, true),
      startY: statsView.getInt32(16, true),
      startZ: statsView.getInt32(20, true),
      startAng: statsView.getInt32(24, true),
    };
    assert.equal(stats.numSectors, 155);
    assert.equal(stats.numWalls, 1498);
    assert.equal(stats.numSprites, 559);

    const tileCount = exports.b2_tile_count(handle) >>> 0;
    assert.ok(tileCount > 4000, `Expected full retail tileCount > 4000, got ${tileCount}`);
    let firstTile = -1;
    let firstTileW = 0;
    let firstTileH = 0;
    for (let i = 0; i < tileCount; i++) {
      const packed = exports.b2_tile_dims(handle, i) >>> 0;
      if (packed !== 0) {
        firstTile = i;
        firstTileW = (packed >>> 16) & 0xffff;
        firstTileH = packed & 0xffff;
        break;
      }
    }
    assert.ok(firstTile >= 0);
    withTempOut(exports, 32, (ptr) => {
      assert.equal(exports.b2_tile_info(handle, firstTile, ptr, 7), B2_ERR_BUFFER_TOO_SMALL);
      assert.equal(exports.b2_tile_info(handle, firstTile, ptr, 8), 8);
      const dv = new DataView(exports.memory.buffer, ptr, 32);
      assert.equal(dv.getInt32(0, true), firstTileW);
      assert.equal(dv.getInt32(4, true), firstTileH);
      assert.equal(exports.b2_tile_info(handle, tileCount + 50, ptr, 8), 8);
      assert.equal(dv.getInt32(0, true), 0);
      assert.equal(dv.getInt32(4, true), 0);
    });
    const pxBytes = firstTileW * firstTileH;
    withTempOut(exports, pxBytes, (ptr) => {
      assert.equal(exports.b2_tile_pixels_rowmajor(handle, firstTile, ptr, Math.max(1, pxBytes - 1)), B2_ERR_BUFFER_TOO_SMALL);
      assert.equal(exports.b2_tile_pixels_rowmajor(handle, firstTile, ptr, pxBytes), pxBytes);
    });

    assert.ok(exports.b2_render_tile(handle, firstTile, 2, fbPtr, 16) < 0);
    assert.equal(exports.b2_render_tile(handle, firstTile, 2, fbPtr, FB_BYTES), 0);
    const tileStats = analyzeRgba(new Uint8Array(exports.memory.buffer, fbPtr, FB_BYTES), FB_WIDTH, FB_HEIGHT);
    assert.equal(tileStats.alphaNon255, 0);
    assert.ok(tileStats.distinctColors > 3);

    assert.equal(exports.b2_render_map2d(handle, stats.startX, stats.startY, 256, fbPtr, FB_BYTES), 0);
    const mapStats = analyzeRgba(new Uint8Array(exports.memory.buffer, fbPtr, FB_BYTES), FB_WIDTH, FB_HEIGHT);
    assert.equal(mapStats.alphaNon255, 0);
    const packRgb = (r, g, b) => (r << 16) | (g << 8) | b;
    assert.ok(mapStats.distinctSet.has(packRgb(16, 12, 16)));
    assert.ok(mapStats.distinctSet.has(packRgb(235, 220, 210)));
    assert.ok(mapStats.distinctSet.has(packRgb(130, 52, 48)));
    assert.ok(mapStats.distinctSet.has(packRgb(80, 230, 120)));

    assert.equal(exports.b2_scene_build(handle), 0);
    assert.equal(exports.b2_scene_stats(handle, statsPtr, STATS_LEN), 7);
    const sv = new DataView(exports.memory.buffer, statsPtr, STATS_BYTES);
    const sceneStats = {
      opaqueVerts: sv.getInt32(0, true),
      transVerts: sv.getInt32(4, true),
      rorCapVerts: sv.getInt32(8, true),
      skyVerts: sv.getInt32(12, true),
      rorLinkCount: sv.getInt32(16, true),
      stackCount: sv.getInt32(20, true),
      drawRangeCount: sv.getInt32(24, true),
    };
    assert.ok(sceneStats.opaqueVerts > 5000, `opaqueVerts=${sceneStats.opaqueVerts}`);
    assert.ok(sceneStats.transVerts > 0, `transVerts=${sceneStats.transVerts}`);
    assert.ok(sceneStats.rorCapVerts > 0, `rorCapVerts=${sceneStats.rorCapVerts}`);
    assert.ok(sceneStats.skyVerts > 0, `skyVerts=${sceneStats.skyVerts}`);
    assert.equal(sceneStats.rorLinkCount, 4, `rorLinkCount=${sceneStats.rorLinkCount}`);
    assert.ok(sceneStats.stackCount >= 1, `stackCount=${sceneStats.stackCount}`);
    assert.ok(sceneStats.drawRangeCount > 0, `drawRangeCount=${sceneStats.drawRangeCount}`);

    withTempOut(exports, 20 * 4, (ptr) => {
      assert.equal(exports.b2_sky_info(handle, ptr, 4), B2_ERR_BUFFER_TOO_SMALL);
      const rc = exports.b2_sky_info(handle, ptr, 20);
      assert.equal(rc, 20, `Expected 20 sky ints (4 + 16 offsets), got ${rc}`);
      const dv = new DataView(exports.memory.buffer, ptr, 80);
      assert.equal(dv.getInt32(4, true), 4, "Expected sky_log_num_tiles == 4 for E1M1");
      assert.equal(dv.getInt32(8, true), 65536, "Expected horiz_frac == 65536");
    });

    const startStack = exports.b2_camera_stack(handle, 22);
    assert.ok(startStack >= 0, `Expected valid stack for E1M1 header sector 22, got ${startStack}`);
    assert.equal(exports.b2_camera_stack(handle, -1), startStack);
    assert.equal(exports.b2_camera_stack(handle, -2), -1);
    assert.equal(exports.b2_camera_stack(handle, 9999), -1);

    const drBytes = sceneStats.drawRangeCount * DRAW_RANGE_BYTES;
    withTempOut(exports, drBytes, (ptr) => {
      assert.equal(exports.b2_scene_draw_ranges(handle, ptr, Math.max(1, drBytes - 1)), B2_ERR_BUFFER_TOO_SMALL);
      assert.equal(exports.b2_scene_draw_ranges(handle, ptr, drBytes), sceneStats.drawRangeCount);
    });

    const rorBytes = sceneStats.rorLinkCount * ROR_LINK_BYTES;
    withTempOut(exports, rorBytes, (ptr) => {
      assert.equal(exports.b2_ror_links(handle, ptr, rorBytes - 1), B2_ERR_BUFFER_TOO_SMALL);
      assert.equal(exports.b2_ror_links(handle, ptr, rorBytes), 4);
      const dv = new DataView(exports.memory.buffer, ptr, rorBytes);
      let foundA = false;
      let foundB = false;
      for (let i = 0; i < 4; i++) {
        const o = i * ROR_LINK_BYTES;
        const dx = dv.getFloat32(o, true);
        const dy = dv.getFloat32(o + 4, true);
        const dz = dv.getFloat32(o + 8, true);
        const linkId = dv.getUint32(o + 12, true);
        assert.ok(linkId >= 1 && linkId <= 255);
        if (approxEq(dx, 8) && approxEq(dy, 4) && approxEq(dz, 8)) foundA = true;
        if (approxEq(dx, 92) && approxEq(dy, -32) && approxEq(dz, -48)) foundB = true;
      }
      assert.ok(foundA, "Missing ROR pair GL delta (+8, +4, +8)");
      assert.ok(foundB, "Missing ROR pair GL delta (+92, -32, -48)");
    });

    verifyPassVerts(exports, handle, 0, sceneStats.opaqueVerts, tileCount);
    verifyPassVerts(exports, handle, 1, sceneStats.transVerts, tileCount);
    verifyPassVerts(exports, handle, 2, sceneStats.rorCapVerts, tileCount);
    verifyPassVerts(exports, handle, 3, sceneStats.skyVerts, tileCount);
    assert.equal(exports.b2_scene_copy_verts(handle, 99, 0, fbPtr, 36), B2_ERR_INVALID_ARG);

    withTempOut(exports, 32 * 3 * 4, (ptr) => {
      assert.equal(exports.b2_scene_dirty_ranges(handle, ptr, 32 * 3), 0);
      assert.equal(exports.b2_scene_dirty_ranges(handle, ptr, 32 * 3), 0);
    });

    const countsPtr = allocBytes(exports, 8);
    try {
      const camX = stats.startX / 64.0;
      const camY = -stats.startZ / 1024.0;
      const camZ = stats.startY / 64.0;
      const rcSmall = exports.b2_scene_build_sprites(handle, camX, camY, camZ, 0.0, -1, countsPtr, 2, fbPtr, 36);
      assert.equal(rcSmall, B2_ERR_BUFFER_TOO_SMALL);
      const cv = new DataView(exports.memory.buffer, countsPtr, 8);
      const spOpaque = cv.getUint32(0, true);
      const spTrans = cv.getUint32(4, true);
      assert.ok(spOpaque > 0, `Expected opaque sprite verts > 0, got ${spOpaque}`);
      assert.ok(spTrans > 0, `Expected trans sprite verts > 0, got ${spTrans}`);
      const spBytes = (spOpaque + spTrans) * SCENE_VERTEX_BYTES;
      withTempOut(exports, spBytes, (spPtr) => {
        const total = exports.b2_scene_build_sprites(handle, camX, camY, camZ, 0.0, -1, countsPtr, 2, spPtr, spBytes);
        assert.equal(total, spOpaque + spTrans);
      });
    } finally {
      exports.blood_free(countsPtr, 8);
    }

    // Phase 2 simulation E2E against real E1M1.MAP + BLOOD.RFF + TILES*.ART.
    let simObservedDirtyOverflow = false;
    let simObservedDirtyRange = false;
    let simAudioSfx = [];
    let simQavCount = 0;
    let soundsLumpCount = 0;
    let sfx411Len = 0;
    let sfx411Rate = 0;
    let hudFinal = null;
    const hudPtr = allocBytes(exports, HUD_SNAPSHOT_BYTES);
    const audioPtr = allocBytes(exports, AUDIO_EVENT_BYTES * 32);
    const qavPtr = allocBytes(exports, QAV_OUT_BYTES);
    const sfxMetaPtr = allocBytes(exports, SFX_META_BYTES);
    try {
      assert.equal(exports.b2_sim_reset(handle), 0);
      assert.equal(exports.b2_qav_quads(handle, qavPtr, QAV_OUT_BYTES - 1), B2_ERR_BUFFER_TOO_SMALL);
      simQavCount = exports.b2_qav_quads(handle, qavPtr, QAV_OUT_BYTES);
      assert.ok(simQavCount > 0 && simQavCount <= 8, `Expected initial QavQuads in 1..8, got ${simQavCount}`);

      const readHud = () => {
        const hv = new DataView(exports.memory.buffer, hudPtr, HUD_SNAPSHOT_BYTES);
        const ammo = [];
        for (let i = 0; i < 12; i++) {
          ammo.push(hv.getInt32(88 + i * 4, true));
        }
        const packAmounts = [];
        for (let i = 0; i < 5; i++) {
          packAmounts.push(hv.getUint8(148 + i));
        }
        const h = {
          health: hv.getInt32(0, true),
          armorBody: hv.getInt32(8, true),
          armorFire: hv.getInt32(12, true),
          armorSpirit: hv.getInt32(16, true),
          weaponId: hv.getInt32(20, true),
          ammoCur: hv.getInt32(24, true),
          ammoReserve: hv.getInt32(28, true),
          keysMask: hv.getUint32(32, true),
          curSector: hv.getUint32(36, true),
          msgId: hv.getUint32(40, true),
          eyeX: hv.getFloat32(44, true),
          eyeY: hv.getFloat32(48, true),
          eyeZ: hv.getFloat32(52, true),
          yawRad: hv.getFloat32(56, true),
          pitchRad: hv.getFloat32(60, true),
          painEffect: hv.getInt32(64, true),
          pickupEffect: hv.getInt32(68, true),
          blindEffect: hv.getInt32(72, true),
          palId: hv.getInt32(76, true),
          chokeEffect: hv.getInt32(80, true),
          deathRollRad: hv.getFloat32(84, true),
          ammo,
          throwPower: hv.getInt32(136, true),
          packItemId: hv.getInt32(140, true),
          packItemTime: hv.getInt32(144, true),
          packAmounts,
          packActiveMask: hv.getUint8(153),
          weaponAmmo: hv.getInt8(154),
          _pad: hv.getUint8(155),
          killsFound: hv.getUint16(156, true),
          killsTotal: hv.getUint16(158, true),
          secretsFound: hv.getUint16(160, true),
          secretsTotal: hv.getUint16(162, true),
          superSecrets: hv.getUint16(164, true),
          flags: hv.getUint16(166, true),
          levelTicks: hv.getUint32(168, true),
          msgItemKind: hv.getInt32(172, true),
        };
        for (const f of [h.eyeX, h.eyeY, h.eyeZ, h.yawRad, h.pitchRad, h.deathRollRad]) {
          assert.ok(Number.isFinite(f), `Non-finite HudSnapshot float: ${JSON.stringify(h)}`);
        }
        for (const n of [h.painEffect, h.pickupEffect, h.blindEffect, h.palId, h.chokeEffect, h.throwPower, h.packItemId, h.packItemTime, h.msgItemKind]) {
          assert.ok(Number.isFinite(n), `Non-finite HudSnapshot ext int: ${JSON.stringify(h)}`);
        }
        assert.ok(h.palId >= 0 && h.palId <= 4, `Invalid palId=${h.palId}`);
        assert.equal(h._pad, 0, `Expected explicit _pad byte 155 == 0, got ${h._pad}`);
        assert.ok(h.packItemId >= -1 && h.packItemId <= 4, `Invalid packItemId=${h.packItemId}`);
        assert.ok(h.weaponAmmo >= -1 && h.weaponAmmo < 12, `Invalid weaponAmmo=${h.weaponAmmo}`);
        return h;
      };
      const drainAudio = () => {
        const rc = exports.b2_sim_pop_audio(handle, audioPtr, AUDIO_EVENT_BYTES * 32);
        assert.ok(rc >= 0, `b2_sim_pop_audio returned ${rc}`);
        const av = new DataView(exports.memory.buffer, audioPtr, rc * AUDIO_EVENT_BYTES);
        for (let i = 0; i < rc; i++) {
          simAudioSfx.push(av.getInt32(i * AUDIO_EVENT_BYTES, true));
        }
      };
      const pollDirty = () => {
        withTempOut(exports, 32 * 3 * 4, (ptr) => {
          const rc = exports.b2_scene_dirty_ranges(handle, ptr, 32 * 3);
          if (rc === B2_ERR_OVERFLOW) {
            simObservedDirtyOverflow = true;
          } else if (rc > 0) {
            assert.equal(exports.b2_scene_stats(handle, statsPtr, STATS_LEN), 7);
            const ssv = new DataView(exports.memory.buffer, statsPtr, STATS_BYTES);
            const passVertCounts = [
              ssv.getInt32(0, true),
              ssv.getInt32(4, true),
              ssv.getInt32(8, true),
              ssv.getInt32(12, true),
            ];
            const dv = new DataView(exports.memory.buffer, ptr, rc * 12);
            for (let i = 0; i < rc; i++) {
              const pass = dv.getInt32(i * 12, true);
              const start = dv.getInt32(i * 12 + 4, true);
              const count = dv.getInt32(i * 12 + 8, true);
              assert.ok(pass >= 0 && pass < 4, `Invalid dirty pass=${pass}`);
              assert.ok(start >= 0 && count >= 0, `Invalid dirty span start=${start} count=${count}`);
              assert.ok(
                start + count <= passVertCounts[pass],
                `Dirty span out of bounds: pass=${pass} start=${start} count=${count} > vertCount=${passVertCounts[pass]}`
              );
            }
            simObservedDirtyRange = true;
          } else {
            assert.equal(rc, 0, `Unexpected b2_scene_dirty_ranges rc=${rc}`);
          }
        });
      };

      assert.equal(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES - 1), B2_ERR_BUFFER_TOO_SMALL);
      assert.ok(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
      const hud0 = readHud();
      assert.equal(hud0.health, 100);
      assert.equal(hud0.weaponId, 1);
      assert.equal(hud0.curSector, 29);
      assert.equal(hud0.palId, 0);

      // Phase 3: loading SOUNDS.RFF mid-session must return 1747 and keep Session.world/scene intact.
      const soundsBytes = new Uint8Array(fs.readFileSync(SOUNDS_PATH));
      soundsLumpCount = withTempBytes(exports, soundsBytes, (ptr, len) => exports.b2_load_sounds_rff(handle, ptr, len));
      assert.equal(soundsLumpCount, 1747, `Expected SOUNDS.RFF lump count 1747, got ${soundsLumpCount}`);
      assert.ok(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
      hudFinal = readHud();
      assert.equal(hudFinal.curSector, 29);

      sfx411Len = exports.b2_sfx_pcm_len(handle, 411);
      assert.ok(sfx411Len > 0, `Expected non-empty SFX 411 PCM len, got ${sfx411Len}`);
      assert.equal(exports.b2_sfx_pcm(handle, 411, sfxMetaPtr, 4, fbPtr, sfx411Len), B2_ERR_BUFFER_TOO_SMALL);
      withTempOut(exports, sfx411Len, (pcmPtr) => {
        assert.equal(exports.b2_sfx_pcm(handle, 411, sfxMetaPtr, SFX_META_LEN, pcmPtr, 4), B2_ERR_BUFFER_TOO_SMALL);
        const copied = exports.b2_sfx_pcm(handle, 411, sfxMetaPtr, SFX_META_LEN, pcmPtr, sfx411Len);
        assert.equal(copied, sfx411Len);
        const mv = new DataView(exports.memory.buffer, sfxMetaPtr, SFX_META_BYTES);
        sfx411Rate = mv.getInt32(0, true);
        assert.equal(sfx411Rate, 11025, `Expected SFX 411 sampleRate=11025, got ${sfx411Rate}`);
        assert.ok(mv.getInt32(4, true) > 0, "Expected SFX 411 relVol > 0");
        assert.ok(mv.getInt32(8, true) > 0, "Expected SFX 411 pitchQ16 > 0");
        assert.equal(exports.b2_sfx_pcm_len(handle, 2202), B2_ERR_NOT_FOUND);
        assert.equal(exports.b2_sfx_pcm(handle, 2202, sfxMetaPtr, SFX_META_LEN, pcmPtr, sfx411Len), B2_ERR_NOT_FOUND);
      });

      // Walk forward and wait for kChannelLevelStart (sec=28/30 motion triggers dirty ranges/overflow).
      for (let t = 0; t < 28; t++) {
        assert.ok(exports.b2_sim_tick(handle, 0, 127, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
        pollDirty();
      }
      const hudMoved = readHud();
      const moveDist = Math.hypot(hudMoved.eyeX - hud0.eyeX, hudMoved.eyeZ - hud0.eyeZ);
      assert.ok(moveDist > 0.5, `Expected forward movement > 0.5 GL units, got ${moveDist}`);
      assert.ok(simObservedDirtyOverflow, "Expected B2_ERR_OVERFLOW from E1M1 level-start motion");
      assert.ok(simObservedDirtyRange, "Expected partial dirty range triple from E1M1 level-start motion");

      // Verify b2_scene_build_sprites reads live World.geo + ActorStore while Session.world is active.
      withTempOut(exports, 8, (cPtr) => {
        const rcSmall = exports.b2_scene_build_sprites(handle, hudMoved.eyeX, hudMoved.eyeY, hudMoved.eyeZ, hudMoved.yawRad, -1, cPtr, 2, fbPtr, 36);
        assert.equal(rcSmall, B2_ERR_BUFFER_TOO_SMALL);
        const cv = new DataView(exports.memory.buffer, cPtr, 8);
        const totalSp = cv.getUint32(0, true) + cv.getUint32(4, true);
        assert.ok(totalSp > 0, "Expected live sim sprite verts > 0");
        withTempOut(exports, totalSp * SCENE_VERTEX_BYTES, (spPtr) => {
          const got = exports.b2_scene_build_sprites(handle, hudMoved.eyeX, hudMoved.eyeY, hudMoved.eyeZ, hudMoved.yawRad, -1, cPtr, 2, spPtr, totalSp * SCENE_VERTEX_BYTES);
          assert.equal(got, totalSp);
        });
      });

      // Grant test weapons (bit12), switch to Flare Gun (slot 2), fire -> SFX 420 & 422.
      const switchFlare = INPUT_GRANT_TEST_WEAPONS | (2 << INPUT_WPN_SLOT_SHIFT);
      assert.ok(exports.b2_sim_tick(handle, switchFlare, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
      for (let t = 0; t < 20; t++) {
        assert.ok(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
      }
      assert.equal(readHud().weaponId, 2);
      assert.ok(exports.b2_sim_tick(handle, INPUT_FIRE, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
      for (let t = 0; t < 6; t++) {
        assert.ok(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
        drainAudio();
      }
      assert.ok(simAudioSfx.includes(420), `Expected flare fire SFX 420, got [${simAudioSfx.join(",")}]`);
      assert.ok(simAudioSfx.includes(422), `Expected flare fly SFX 422, got [${simAudioSfx.join(",")}]`);
      assert.ok(exports.b2_qav_quads(handle, qavPtr, QAV_OUT_BYTES) > 0);

      // Wait for FLARFIR2 (64 / 4 = 16 ticks total) to finish before requesting shotgun switch.
      for (let t = 0; t < 16; t++) {
        assert.ok(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
        drainAudio();
      }
      // Switch to Sawed-Off Shotgun (slot 3), alt-fire double (412), reload (410), then single fire (411).
      const switchShot = 3 << INPUT_WPN_SLOT_SHIFT;
      assert.ok(exports.b2_sim_tick(handle, switchShot, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
      for (let t = 0; t < 24; t++) {
        assert.ok(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
      }
      assert.equal(readHud().weaponId, 3);
      assert.ok(exports.b2_sim_tick(handle, INPUT_ALT_FIRE, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
      drainAudio();
      assert.ok(simAudioSfx.includes(412), `Expected shotgun double SFX 412, got [${simAudioSfx.join(",")}]`);
      for (let t = 0; t < 40; t++) {
        assert.ok(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
        drainAudio();
      }
      assert.ok(simAudioSfx.includes(410), `Expected shotgun reload SFX 410, got [${simAudioSfx.join(",")}]`);
      assert.ok(exports.b2_sim_tick(handle, INPUT_FIRE, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
      drainAudio();
      assert.ok(simAudioSfx.includes(411), `Expected shotgun single SFX 411, got [${simAudioSfx.join(",")}]`);
      assert.equal(exports.b2_sim_pop_audio(handle, audioPtr, AUDIO_EVENT_BYTES * 32), 0);

      // Second b2_sim_reset must restore original E1M1 spawn sector and position from untouched baseline s.map.
      assert.equal(exports.b2_sim_reset(handle), 0);
      assert.ok(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
      const hudReset = readHud();
      assert.equal(hudReset.curSector, hud0.curSector);
      assert.equal(hudReset.weaponId, 1);
      assert.ok(approxEq(hudReset.eyeX, hud0.eyeX, 1e-3), `Reset eyeX mismatch: ${hudReset.eyeX} vs ${hud0.eyeX}`);
      assert.ok(approxEq(hudReset.eyeZ, hud0.eyeZ, 1e-3), `Reset eyeZ mismatch: ${hudReset.eyeZ} vs ${hud0.eyeZ}`);

      const playOpening = (skill) => {
        assert.equal(exports.b2_sim_reset_skill(handle, skill), 0);
        const trace = [];
        const escapeRoute = new Set();
        for (let t = 0; t < 300; t++) {
          let bits = t >= 65 && t % 40 === 0 ? INPUT_JUMP : 0;
          if (t === 165) bits |= INPUT_GRANT_TEST_WEAPONS | switchShot;
          if (t >= 200 && t % 30 === 0) bits |= INPUT_FIRE;
          const forward = t >= 65 ? 127 : 0;
          assert.ok(exports.b2_sim_tick(handle, bits, forward, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
          const hud = readHud();
          if (t < 165) escapeRoute.add(hud.curSector);
          if (t === 164) assert.equal(hud.health, 100);
          const count = exports.b2_sim_pop_audio(handle, audioPtr, AUDIO_EVENT_BYTES * 32);
          assert.ok(count >= 0 && count <= 32);
          const audio = new Uint8Array(exports.memory.buffer, audioPtr, count * AUDIO_EVENT_BYTES).slice();
          trace.push({ hud, audio });
        }
        for (const sector of [29, 30, 28, 150]) {
          assert.ok(escapeRoute.has(sector), `Missed sector ${sector} leaving the grave via ${[...escapeRoute]}`);
        }
        assert.ok(trace.some(({ hud }) => hud.weaponId === 3));
        return trace;
      };
      for (let skill = 0; skill <= 4; skill++) {
        const first = playOpening(skill);
        const replay = playOpening(skill);
        first.forEach((frame, t) => assert.deepEqual(replay[t], frame, `Replay diverged at skill ${skill}, step ${t}`));
      }

      // Reloading map/ART/RFF and calling b2_scene_build must clear Session.world while preserving s.sounds.
      assert.equal(withTempBytes(exports, e1m1Bytes, (ptr, len) => exports.b2_load_map(handle, ptr, len)), 155);
      assert.equal(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES), B2_ERR_NO_MAP);
      assert.equal(exports.b2_sfx_pcm_len(handle, 411), sfx411Len);
      assert.equal(exports.b2_sim_reset(handle), 0);
      assert.equal(exports.b2_scene_build(handle), 0);
      assert.equal(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES), B2_ERR_NO_MAP);
      assert.equal(exports.b2_sim_reset(handle), 0);
      const art0Bytes = new Uint8Array(fs.readFileSync(path.join(ART_DIR, "TILES000.ART")));
      assert.ok(withTempBytes(exports, art0Bytes, (ptr, len) => exports.b2_load_art(handle, ptr, len)) > 0);
      assert.equal(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES), B2_ERR_NO_MAP);
      assert.equal(exports.b2_sfx_pcm_len(handle, 411), sfx411Len);
      assert.equal(exports.b2_sim_reset(handle), 0);
      assert.ok(withTempBytes(exports, rffBytes, (ptr, len) => exports.b2_load_rff(handle, ptr, len)) >= 600);
      assert.equal(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES), B2_ERR_NO_MAP);
      assert.equal(exports.b2_sfx_pcm_len(handle, 411), sfx411Len);
    } finally {
      exports.blood_free(sfxMetaPtr, SFX_META_BYTES);
      exports.blood_free(qavPtr, QAV_OUT_BYTES);
      exports.blood_free(audioPtr, AUDIO_EVENT_BYTES * 32);
      exports.blood_free(hudPtr, HUD_SNAPSHOT_BYTES);
    }

    exports.b2_close(handle);
    assert.equal(exports.b2_tile_count(handle) >>> 0, 0);
    assert.ok(exports.b2_map_stats(handle, statsPtr, STATS_LEN) < 0);
    assert.ok(exports.b2_scene_build(handle) < 0);
    assert.ok(exports.b2_sim_reset(handle) < 0);
    exports.b2_close(handle);

    console.log("PASS: web/e2e_wasm_test.mjs");
    console.log(`  wasm size:   ${rawSize} bytes raw (${(rawSize / 1024).toFixed(1)} KB), ${gzipSize} bytes gzip (${(gzipSize / 1024).toFixed(1)} KB)`);
    console.log(`  imports:     0`);
    console.log(`  exports:     ${REQUIRED_RUNTIME_EXPORTS.length} runtime + ${REQUIRED_B2_EXPORTS.length} b2_* verified`);
    console.log(`  BLOOD.RFF:   ${lumpCount} lumps (PAL 5120B, PLU 245760B, TRANS 65536B)`);
    console.log(`  TILES000-17: ${totalArtLoaded} loaded (span=${tileCount}), first=#${firstTile} (${firstTileW}x${firstTileH})`);
    console.log(`  E1M1 stats:  sectors=${stats.numSectors}, walls=${stats.numWalls}, sprites=${stats.numSprites}, start_stack=${startStack}`);
    console.log(
      `  E1M1 scene:  opaque=${sceneStats.opaqueVerts}, trans=${sceneStats.transVerts}, ror_cap=${sceneStats.rorCapVerts}, sky=${sceneStats.skyVerts}, ror_links=${sceneStats.rorLinkCount}, stacks=${sceneStats.stackCount}, ranges=${sceneStats.drawRangeCount}`
    );
    console.log(
      `  E1M1 sim:    qav_quads=${simQavCount}, audio_sfx=[${simAudioSfx.join(",")}], dirty_overflow=${simObservedDirtyOverflow}, dirty_range=${simObservedDirtyRange}, hud_pal=${hudFinal?.palId}`
    );
    console.log(
      `  SOUNDS.RFF:  ${soundsLumpCount} lumps, sfx411=${sfx411Len}B@${sfx411Rate}Hz, sfx2202=-5`
    );
  } finally {
    exports.blood_free(statsPtr, STATS_BYTES);
    exports.blood_free(fbPtr, FB_BYTES);
  }
}

main();
