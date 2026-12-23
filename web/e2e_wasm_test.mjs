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
const ART_PATH = path.join(repoRoot, "assets", "TILES000.ART");

const FB_WIDTH = 640;
const FB_HEIGHT = 480;
const FB_BYTES = FB_WIDTH * FB_HEIGHT * 4;
const STATS_LEN = 7;
const STATS_BYTES = STATS_LEN * 4;
const WASM_ALIGN = 16;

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
];

function allocBytes(exports, byteLen) {
  const ptr = exports.blood_alloc(byteLen, WASM_ALIGN) >>> 0;
  assert.notEqual(ptr, 0, `blood_alloc(${byteLen}, ${WASM_ALIGN}) returned null`);
  return ptr;
}

function withTempBytes(exports, bytes, fn) {
  if (bytes.byteLength === 0) {
    return fn(0, 0);
  }
  const ptr = allocBytes(exports, bytes.byteLength);
  try {
    // Rebuild view from current memory.buffer after blood_alloc (in case memory.grow ran).
    new Uint8Array(exports.memory.buffer, ptr, bytes.byteLength).set(bytes);
    return fn(ptr, bytes.byteLength);
  } finally {
    exports.blood_free(ptr, bytes.byteLength);
  }
}

function analyzeRgba(buf, width, height) {
  const distinct = new Set();
  let alphaNon255 = 0;
  const totalPx = width * height;
  for (let i = 0; i < totalPx * 4; i += 4) {
    const r = buf[i];
    const g = buf[i + 1];
    const b = buf[i + 2];
    const a = buf[i + 3];
    if (a !== 255) alphaNon255 += 1;
    distinct.add((r << 16) | (g << 8) | b);
  }
  return { distinctColors: distinct.size, distinctSet: distinct, alphaNon255 };
}

function main() {
  const wasmBytes = fs.readFileSync(WASM_PATH);
  const gzippedBytes = gzipSync(wasmBytes);
  const rawSize = wasmBytes.byteLength;
  const gzipSize = gzippedBytes.byteLength;

  const mod = new WebAssembly.Module(wasmBytes);
  const imports = WebAssembly.Module.imports(mod);
  assert.equal(
    imports.length,
    0,
    `Expected zero WASM imports, got ${imports.length}: ${imports.map((i) => `${i.module}.${i.name}`).join(", ")}`
  );

  const instance = new WebAssembly.Instance(mod, {});
  const exports = instance.exports;

  if (typeof exports.__wasm_call_ctors === "function") {
    exports.__wasm_call_ctors();
  }

  for (const name of [...REQUIRED_RUNTIME_EXPORTS, ...REQUIRED_B2_EXPORTS]) {
    assert.ok(name in exports, `Missing required WASM export: ${name}`);
  }

  // Invalid handle checks before opening any session.
  assert.equal(exports.b2_tile_count(0n) >>> 0, 0, "b2_tile_count(0n) should be 0");
  assert.equal(exports.b2_tile_dims(0n, 0) >>> 0, 0, "b2_tile_dims(0n, 0) should be 0");
  exports.b2_close(0n); // must not trap

  // Open session with invalid dimensions.
  assert.equal(exports.b2_open(0, 480), 0n, "b2_open(0, 480) should fail with 0n");
  assert.equal(exports.b2_open(640, 0), 0n, "b2_open(640, 0) should fail with 0n");
  assert.equal(exports.b2_open(10000, 10000), 0n, "b2_open(10000, 10000) should fail with 0n");

  const handle = exports.b2_open(FB_WIDTH, FB_HEIGHT);
  assert.equal(typeof handle, "bigint", "b2_open handle must be a BigInt");
  assert.notEqual(handle, 0n, "b2_open(640, 480) returned 0n");

  const fbPtr = allocBytes(exports, FB_BYTES);
  const statsPtr = allocBytes(exports, STATS_BYTES);

  try {
    // Error checks on invalid handle using allocated buffers.
    assert.ok(exports.b2_load_rff(0n, 0, 0) < 0, "b2_load_rff(0n) should return negative error");
    assert.ok(exports.b2_load_art(0n, 0, 0) < 0, "b2_load_art(0n) should return negative error");
    assert.ok(exports.b2_load_map(0n, 0, 0) < 0, "b2_load_map(0n) should return negative error");
    assert.ok(exports.b2_map_stats(0n, statsPtr, STATS_LEN) < 0, "b2_map_stats(0n) should return negative error");
    assert.ok(exports.b2_render_tile(0n, 0, 1, fbPtr, FB_BYTES) < 0, "b2_render_tile(0n) should return negative error");
    assert.ok(exports.b2_render_map2d(0n, 0, 0, 256, fbPtr, FB_BYTES) < 0, "b2_render_map2d(0n) should return negative error");

    // Error check: loading map before RFF.
    const encoder = new TextEncoder();
    const e1m1Bytes = encoder.encode("E1M1");
    assert.ok(
      withTempBytes(exports, e1m1Bytes, (ptr, len) => exports.b2_load_map(handle, ptr, len)) < 0,
      "b2_load_map before RFF should fail"
    );

    // Load BLOOD.RFF.
    const rffBytes = new Uint8Array(fs.readFileSync(RFF_PATH));
    const lumpCount = withTempBytes(exports, rffBytes, (ptr, len) =>
      exports.b2_load_rff(handle, ptr, len)
    );
    assert.ok(lumpCount >= 600, `Expected BLOOD.RFF lump count >= 600, got ${lumpCount}`);

    // Load TILES000.ART.
    const artBytes = new Uint8Array(fs.readFileSync(ART_PATH));
    const tilesLoaded = withTempBytes(exports, artBytes, (ptr, len) =>
      exports.b2_load_art(handle, ptr, len)
    );
    assert.ok(tilesLoaded > 0, `Expected TILES000.ART tiles loaded > 0, got ${tilesLoaded}`);

    // Bad/nonexistent map name checks without trapping.
    const invalidName = new Uint8Array([0xff, 0xfe]);
    assert.ok(
      withTempBytes(exports, invalidName, (ptr, len) => exports.b2_load_map(handle, ptr, len)) < 0,
      "b2_load_map with invalid UTF-8/ASCII should fail cleanly"
    );
    const missingName = encoder.encode("NOPE");
    assert.ok(
      withTempBytes(exports, missingName, (ptr, len) => exports.b2_load_map(handle, ptr, len)) < 0,
      "b2_load_map with missing map should fail cleanly"
    );

    // Load E1M1 (also verify .MAP stripping works cleanly on a second call).
    const e1m1ExtBytes = encoder.encode("E1M1.MAP");
    const extSectorCount = withTempBytes(exports, e1m1ExtBytes, (ptr, len) =>
      exports.b2_load_map(handle, ptr, len)
    );
    assert.equal(extSectorCount, 155, `Expected E1M1.MAP sector count 155, got ${extSectorCount}`);

    const sectorCount = withTempBytes(exports, e1m1Bytes, (ptr, len) =>
      exports.b2_load_map(handle, ptr, len)
    );
    assert.equal(sectorCount, 155, `Expected E1M1 sector count 155, got ${sectorCount}`);

    // Small stats buffer rejected cleanly.
    assert.ok(
      exports.b2_map_stats(handle, statsPtr, 6) < 0,
      "b2_map_stats with len < 7 should fail cleanly"
    );

    // Verify E1M1 stats.
    const statsRc = exports.b2_map_stats(handle, statsPtr, STATS_LEN);
    assert.equal(statsRc, 7, `Expected b2_map_stats to return 7, got ${statsRc}`);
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
    assert.equal(stats.numSectors, 155, `Expected num_sectors=155, got ${stats.numSectors}`);
    assert.equal(stats.numWalls, 1498, `Expected num_walls=1498, got ${stats.numWalls}`);
    assert.equal(stats.numSprites, 559, `Expected num_sprites=559, got ${stats.numSprites}`);

    // Find first non-empty tile.
    const tileCount = exports.b2_tile_count(handle) >>> 0;
    assert.ok(tileCount > 0, `Expected b2_tile_count > 0, got ${tileCount}`);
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
    assert.ok(firstTile >= 0, "Expected at least one non-empty tile in TILES000.ART");
    assert.ok(firstTileW > 0 && firstTileH > 0, "Tile dimensions must be positive");

    // Small framebuffer rejected cleanly.
    assert.ok(
      exports.b2_render_tile(handle, firstTile, 2, fbPtr, 16) < 0,
      "b2_render_tile with tiny fb should fail cleanly"
    );

    // Render first non-empty tile centered at scale 2.
    const tileRc = exports.b2_render_tile(handle, firstTile, 2, fbPtr, FB_BYTES);
    assert.equal(tileRc, 0, `Expected b2_render_tile to return 0, got ${tileRc}`);
    const tileFb = new Uint8Array(exports.memory.buffer, fbPtr, FB_BYTES);
    const tileStats = analyzeRgba(tileFb, FB_WIDTH, FB_HEIGHT);
    assert.equal(tileStats.alphaNon255, 0, "Tile framebuffer should have alpha=255 everywhere");
    assert.ok(
      tileStats.distinctColors > 3,
      `Expected non-uniform tile render (>3 colors), got ${tileStats.distinctColors}`
    );

    // Render E1M1 2D map centered on player start.
    const mapRc = exports.b2_render_map2d(
      handle,
      stats.startX,
      stats.startY,
      256,
      fbPtr,
      FB_BYTES
    );
    assert.equal(mapRc, 0, `Expected b2_render_map2d to return 0, got ${mapRc}`);
    const mapFb = new Uint8Array(exports.memory.buffer, fbPtr, FB_BYTES);
    const mapStats = analyzeRgba(mapFb, FB_WIDTH, FB_HEIGHT);
    assert.equal(mapStats.alphaNon255, 0, "Map framebuffer should have alpha=255 everywhere");
    assert.ok(
      mapStats.distinctColors > 3,
      `Expected non-uniform map render (>3 colors: bg + portal + solid + player marker), got ${mapStats.distinctColors}`
    );

    // Verify expected palette colors appear in 2D map render (bg, portal, solid, player marker).
    const packRgb = (r, g, b) => (r << 16) | (g << 8) | b;
    assert.ok(mapStats.distinctSet.has(packRgb(16, 12, 16)), "Missing 2D map background color");
    assert.ok(mapStats.distinctSet.has(packRgb(235, 220, 210)), "Missing 2D map solid wall color");
    assert.ok(mapStats.distinctSet.has(packRgb(130, 52, 48)), "Missing 2D map portal wall color");
    assert.ok(mapStats.distinctSet.has(packRgb(80, 230, 120)), "Missing 2D map player start marker color");

    // Extreme zoom/pan stress tests must not trap.
    const extremeCases = [
      [-2147483648, -2147483648, 1],
      [2147483647, 2147483647, 1048576],
      [-2147483648, 2147483647, 0],
      [2147483647, -2147483648, -100],
      [stats.startX, stats.startY, 2147483647],
      [stats.startX, stats.startY, -2147483648],
    ];
    for (const [cx, cy, z] of extremeCases) {
      const rc = exports.b2_render_map2d(handle, cx, cy, z, fbPtr, FB_BYTES);
      assert.equal(rc, 0, `Extreme b2_render_map2d(${cx}, ${cy}, ${z}) failed with ${rc}`);
    }

    // Close session and verify stale handle is rejected cleanly.
    exports.b2_close(handle);
    assert.equal(exports.b2_tile_count(handle) >>> 0, 0, "Stale handle should return 0 tile count");
    assert.ok(exports.b2_map_stats(handle, statsPtr, STATS_LEN) < 0, "Stale handle should fail b2_map_stats");
    exports.b2_close(handle); // double close must not trap

    console.log("PASS: web/e2e_wasm_test.mjs");
    console.log(`  wasm size:   ${rawSize} bytes raw (${(rawSize / 1024).toFixed(1)} KB), ${gzipSize} bytes gzip (${(gzipSize / 1024).toFixed(1)} KB)`);
    console.log(`  imports:     0`);
    console.log(`  exports:     ${REQUIRED_RUNTIME_EXPORTS.length} runtime + ${REQUIRED_B2_EXPORTS.length} b2_* verified`);
    console.log(`  BLOOD.RFF:   ${lumpCount} lumps`);
    console.log(`  TILES000:    ${tilesLoaded} loaded (span=${tileCount}), first non-empty=#${firstTile} (${firstTileW}x${firstTileH}), ${tileStats.distinctColors} colors`);
    console.log(
      `  E1M1 stats:  sectors=${stats.numSectors}, walls=${stats.numWalls}, sprites=${stats.numSprites}, start=(${stats.startX}, ${stats.startY}, ${stats.startZ}) ang=${stats.startAng}`
    );
    console.log(`  E1M1 2D:     ${mapStats.distinctColors} colors (bg + portal + solid + player marker verified)`);
    console.log(`  stress:      ${extremeCases.length} extreme zoom/pan renders + stale/null handle checks passed`);
  } finally {
    exports.blood_free(statsPtr, STATS_BYTES);
    exports.blood_free(fbPtr, FB_BYTES);
  }
}

main();
