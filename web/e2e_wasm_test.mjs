// End-to-end Node test for freestanding web/blood2.wasm against Blood 1.21 assets.
// Usage: node web/e2e_wasm_test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const WASM_PATH = path.join(repoRoot, "web", "blood2.wasm");
const RFF_PATH = path.join(repoRoot, "assets", "BLOOD.RFF");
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
const B2_ERR_BUFFER_TOO_SMALL = -8;
const B2_ERR_INVALID_ARG = -9;

const REQUIRED_RUNTIME_EXPORTS = ["memory", "blood_alloc", "blood_free"];
const REQUIRED_B2_EXPORTS = [
  "b2_open",
  "b2_close",
  "b2_load_rff",
  "b2_load_art",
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
  assert.ok(gzipSize < 153600, `WASM gzip size ${gzipSize} exceeds 150 KB budget`);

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

    const encoder = new TextEncoder();
    const e1m1Bytes = encoder.encode("E1M1");
    assert.ok(withTempBytes(exports, e1m1Bytes, (ptr, len) => exports.b2_load_map(handle, ptr, len)) < 0);

    // Load BLOOD.RFF.
    const rffBytes = new Uint8Array(fs.readFileSync(RFF_PATH));
    const lumpCount = withTempBytes(exports, rffBytes, (ptr, len) => exports.b2_load_rff(handle, ptr, len));
    assert.ok(lumpCount >= 600, `Expected BLOOD.RFF lump count >= 600, got ${lumpCount}`);

    // Verify PAL, PLU, TRANS exports.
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

    // Load ALL TILES000.ART..TILES017.ART.
    let totalArtLoaded = 0;
    for (let i = 0; i <= 17; i++) {
      const name = `TILES${String(i).padStart(3, "0")}.ART`;
      const artBytes = new Uint8Array(fs.readFileSync(path.join(ART_DIR, name)));
      const loaded = withTempBytes(exports, artBytes, (ptr, len) => exports.b2_load_art(handle, ptr, len));
      assert.ok(loaded > 0, `Expected ${name} tiles > 0, got ${loaded}`);
      totalArtLoaded += loaded;
    }

    // Bad/nonexistent map name checks.
    assert.ok(withTempBytes(exports, new Uint8Array([0xff, 0xfe]), (ptr, len) => exports.b2_load_map(handle, ptr, len)) < 0);
    assert.ok(withTempBytes(exports, encoder.encode("NOPE"), (ptr, len) => exports.b2_load_map(handle, ptr, len)) < 0);

    // Load E1M1.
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

    // Tile info & row-major transpose checks.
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

    // Phase 0 render checks.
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

    // Phase 1 scene build & verification.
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

    // Sky info.
    withTempOut(exports, 20 * 4, (ptr) => {
      assert.equal(exports.b2_sky_info(handle, ptr, 4), B2_ERR_BUFFER_TOO_SMALL);
      const rc = exports.b2_sky_info(handle, ptr, 20);
      assert.equal(rc, 20, `Expected 20 sky ints (4 + 16 offsets), got ${rc}`);
      const dv = new DataView(exports.memory.buffer, ptr, 80);
      assert.equal(dv.getInt32(4, true), 4, "Expected sky_log_num_tiles == 4 for E1M1");
      assert.equal(dv.getInt32(8, true), 65536, "Expected horiz_frac == 65536");
    });

    // Camera stack for E1M1 start sector 22.
    const startStack = exports.b2_camera_stack(handle, 22);
    assert.ok(startStack >= 0, `Expected valid stack for E1M1 start sector 22, got ${startStack}`);
    assert.equal(exports.b2_camera_stack(handle, 9999), -1);

    // Draw ranges.
    const drBytes = sceneStats.drawRangeCount * DRAW_RANGE_BYTES;
    withTempOut(exports, drBytes, (ptr) => {
      assert.equal(exports.b2_scene_draw_ranges(handle, ptr, Math.max(1, drBytes - 1)), B2_ERR_BUFFER_TOO_SMALL);
      assert.equal(exports.b2_scene_draw_ranges(handle, ptr, drBytes), sceneStats.drawRangeCount);
    });

    // ROR links exact GL deltas (+8,+4,+8) and (+92,-32,-48).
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

    // Verify all 4 vertex passes have finite floats & valid tile IDs.
    verifyPassVerts(exports, handle, 0, sceneStats.opaqueVerts, tileCount);
    verifyPassVerts(exports, handle, 1, sceneStats.transVerts, tileCount);
    verifyPassVerts(exports, handle, 2, sceneStats.rorCapVerts, tileCount);
    verifyPassVerts(exports, handle, 3, sceneStats.skyVerts, tileCount);
    assert.equal(exports.b2_scene_copy_verts(handle, 99, 0, fbPtr, 36), B2_ERR_INVALID_ARG);

    // Dirty ranges clear-on-read.
    withTempOut(exports, 32 * 3 * 4, (ptr) => {
      assert.equal(exports.b2_scene_dirty_ranges(handle, ptr, 32 * 3), 0);
      assert.equal(exports.b2_scene_dirty_ranges(handle, ptr, 32 * 3), 0);
    });

    // Sprites across all stacks.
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

    exports.b2_close(handle);
    assert.equal(exports.b2_tile_count(handle) >>> 0, 0);
    assert.ok(exports.b2_map_stats(handle, statsPtr, STATS_LEN) < 0);
    assert.ok(exports.b2_scene_build(handle) < 0);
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
  } finally {
    exports.blood_free(statsPtr, STATS_BYTES);
    exports.blood_free(fbPtr, FB_BYTES);
  }
}

main();
