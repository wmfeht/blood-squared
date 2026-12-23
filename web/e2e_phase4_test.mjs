// Phase 4 E2E Node verification for the 35 WASM exports, skill reset, ambient state, and sector FX.
// Usage: node web/e2e_phase4_test.mjs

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

const WASM_ALIGN = 16;
const HUD_SNAPSHOT_BYTES = 176;
const B2_ERR_BAD_HANDLE = -1;
const B2_ERR_BUFFER_TOO_SMALL = -8;
const B2_ERR_INVALID_ARG = -9;

const REQUIRED_RUNTIME_EXPORTS = ["memory", "blood_alloc", "blood_free"];
const REQUIRED_B2_EXPORTS = [
  "b2_open", "b2_close", "b2_load_rff", "b2_load_art", "b2_load_surface", "b2_load_map",
  "b2_tile_count", "b2_tile_dims", "b2_map_stats", "b2_render_tile", "b2_render_map2d",
  "b2_pal_rgba_bytes", "b2_plu_bytes", "b2_trans_bytes", "b2_tile_info", "b2_tile_pixels_rowmajor",
  "b2_sky_info", "b2_scene_build", "b2_scene_stats", "b2_scene_draw_ranges", "b2_camera_stack",
  "b2_scene_copy_verts", "b2_scene_dirty_ranges", "b2_ror_links", "b2_scene_build_sprites",
  "b2_sim_reset", "b2_sim_reset_skill", "b2_sim_tick", "b2_sim_pop_audio",
  "b2_sim_ambient_state", "b2_sector_fx_state", "b2_qav_quads",
  "b2_load_sounds_rff", "b2_sfx_pcm_len", "b2_sfx_pcm",
];

function alloc(exports, byteLen) {
  const ptr = exports.blood_alloc(byteLen, WASM_ALIGN) >>> 0;
  assert.notEqual(ptr, 0, `blood_alloc(${byteLen}) returned null`);
  return ptr;
}

function withBytes(exports, bytes, fn) {
  const ptr = alloc(exports, bytes.byteLength);
  try {
    new Uint8Array(exports.memory.buffer, ptr, bytes.byteLength).set(bytes);
    return fn(ptr, bytes.byteLength);
  } finally {
    exports.blood_free(ptr, bytes.byteLength);
  }
}

function main() {
  const wasmBytes = fs.readFileSync(WASM_PATH);
  const rawSize = wasmBytes.byteLength;
  const gzipSize = gzipSync(wasmBytes).byteLength;

  const mod = new WebAssembly.Module(wasmBytes);
  const imports = WebAssembly.Module.imports(mod);
  assert.equal(imports.length, 0, `Expected 0 imports, got ${imports.length}`);

  const instance = new WebAssembly.Instance(mod, {});
  const exports = instance.exports;
  exports.__wasm_call_ctors?.();

  assert.equal(REQUIRED_B2_EXPORTS.length, 35);
  for (const name of [...REQUIRED_RUNTIME_EXPORTS, ...REQUIRED_B2_EXPORTS]) {
    assert.ok(name in exports, `Missing export: ${name}`);
  }
  const b2ExportNames = Object.keys(exports).filter((k) => k.startsWith("b2_"));
  assert.equal(b2ExportNames.length, 35, `Expected 35 b2_* exports, got ${b2ExportNames.length}`);

  const ambPtr = alloc(exports, 64 * 8);
  const fxPtr = alloc(exports, 155 * 4);
  const hudPtr = alloc(exports, HUD_SNAPSHOT_BYTES);
  let handle = 0n;
  try {
    assert.equal(exports.b2_sim_reset_skill(0n, 2), B2_ERR_BAD_HANDLE);
    assert.equal(exports.b2_sim_ambient_state(0n, ambPtr, 512), B2_ERR_BAD_HANDLE);
    assert.equal(exports.b2_sector_fx_state(0n, fxPtr, 620), B2_ERR_BAD_HANDLE);

    handle = exports.b2_open(640, 480);
    assert.notEqual(handle, 0n);

    const rff = new Uint8Array(fs.readFileSync(RFF_PATH));
    assert.ok(withBytes(exports, rff, (p, n) => exports.b2_load_rff(handle, p, n)) >= 600);
    const surface = fs.readFileSync(path.join(ART_DIR, "SURFACE.DAT"));
    assert.equal(withBytes(exports, surface, (p, n) => exports.b2_load_surface(handle, p, n)), 0);
    const art0 = new Uint8Array(fs.readFileSync(path.join(ART_DIR, "TILES000.ART")));
    assert.ok(withBytes(exports, art0, (p, n) => exports.b2_load_art(handle, p, n)) > 0);
    const art1 = fs.readFileSync(path.join(ART_DIR, "TILES001.ART"));
    assert.ok(withBytes(exports, art1, (p, n) => exports.b2_load_art(handle, p, n)) > 0);
    const e1m1 = new TextEncoder().encode("E1M1");
    assert.equal(withBytes(exports, e1m1, (p, n) => exports.b2_load_map(handle, p, n)), 155);

    assert.equal(exports.b2_sim_reset_skill(handle, 5), B2_ERR_INVALID_ARG);
    const expectedKills = [10, 13, 18, 25, 26];
    for (let skill = 0; skill <= 4; skill++) {
      assert.equal(exports.b2_sim_reset_skill(handle, skill), 0);
      assert.ok(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
      const hv = new DataView(exports.memory.buffer, hudPtr, HUD_SNAPSHOT_BYTES);
      assert.equal(hv.getUint16(158, true), expectedKills[skill], `skill ${skill} killsTotal mismatch`);
      assert.equal(hv.getUint8(155), 0, "HudSnapshot pad byte must be 0");
    }

    assert.equal(exports.b2_sim_reset(handle), 0);
    assert.ok(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
    const nAmb = exports.b2_sim_ambient_state(handle, ambPtr, 512);
    assert.equal(nAmb, 9, `Expected 9 deduplicated E1M1 ambient channels, got ${nAmb}`);
    const av = new DataView(exports.memory.buffer, ambPtr, nAmb * 8);
    const sfxIds = [];
    for (let i = 0; i < nAmb; i++) {
      const sfxId = av.getInt32(i * 8, true);
      const vol = av.getInt32(i * 8 + 4, true);
      assert.ok(sfxId > 0 && vol >= 0 && vol <= 127);
      sfxIds.push(sfxId);
    }

    assert.equal(exports.b2_sector_fx_state(handle, fxPtr, 155 * 4 - 1), B2_ERR_BUFFER_TOO_SMALL);
    const nSec = exports.b2_sector_fx_state(handle, fxPtr, 155 * 4);
    assert.equal(nSec, 155);
    const fxBytes = new Uint8Array(exports.memory.buffer, fxPtr, 155 * 4);
    assert.ok((fxBytes[79 * 4 + 1] & 1) !== 0, "sec 79 should have pan_floor flag");
    assert.ok((fxBytes[81 * 4 + 1] & 1) !== 0, "sec 81 should have pan_floor flag");
    assert.ok((fxBytes[66 * 4 + 1] & 4) !== 0, "sec 66 should have shade_floor flag");
    assert.ok((fxBytes[120 * 4 + 1] & 4) !== 0, "sec 120 should have shade_floor flag");

    // Tick forward to confirm sector_fx updates live (pan delta and shade delta changes).
    const beforePan79 = fxBytes[79 * 4 + 2];
    assert.equal(beforePan79, 254);
    assert.equal(fxBytes[81 * 4 + 2], 254);
    const initialShades = Array.from({ length: 155 }, (_, i) => fxBytes[i * 4]);
    let shadeChangedSectors = new Set();
    for (let t = 0; t < 48; t++) {
      assert.ok(exports.b2_sim_tick(handle, 0, 0, 0, 0, 0, hudPtr, HUD_SNAPSHOT_BYTES) >= 0);
      assert.equal(exports.b2_sector_fx_state(handle, fxPtr, 155 * 4), 155);
      const cur = new Uint8Array(exports.memory.buffer, fxPtr, 155 * 4);
      for (const sector of [79, 81]) {
        assert.equal(cur[sector * 4 + 2], (254 - 2 * (t + 1)) & 255);
      }
      for (let i = 0; i < 155; i++) {
        if (cur[i * 4] !== initialShades[i]) shadeChangedSectors.add(i);
      }
    }
    const afterPan79 = new Uint8Array(exports.memory.buffer, fxPtr, 155 * 4)[79 * 4 + 2];
    assert.notEqual(afterPan79, beforePan79, "Expected sec 79 floor pan_x delta to advance");
    assert.ok(shadeChangedSectors.size > 0, "Expected at least one flickering sector shade_delta to vary over ticks");

    const hvFinal = new DataView(exports.memory.buffer, hudPtr, HUD_SNAPSHOT_BYTES);
    assert.equal(hvFinal.getUint16(162, true), 11, "Expected E1M1 secretsTotal == 11");

    console.log("PASS: web/e2e_phase4_test.mjs");
    console.log(`  wasm size:   ${rawSize} B raw (${(rawSize / 1024).toFixed(1)} KB), ${gzipSize} B gzip (${(gzipSize / 1024).toFixed(1)} KB)`);
    console.log(`  exports:     0 imports, 3 runtime + ${b2ExportNames.length} b2_*`);
    console.log(`  skills 0..4: killsTotal = [${expectedKills.join(", ")}]`);
    console.log(`  ambients:    ${nAmb} channels [${sfxIds.join(", ")}]`);
    console.log(`  sector_fx:   ${nSec} * 4 = ${nSec * 4} B (pan79: ${beforePan79}->${afterPan79}, flickering_sectors=${shadeChangedSectors.size})`);
    console.log(`  secrets:     secretsTotal=${hvFinal.getUint16(162, true)}, HUD=${HUD_SNAPSHOT_BYTES} B`);
    if (gzipSize >= 256000) {
      console.log(`  NOTE: gzipSize ${gzipSize} B >= 250 KiB soft target (under 300 KB ceiling)`);
    }
  } finally {
    if (handle !== 0n) exports.b2_close(handle);
    exports.blood_free(hudPtr, HUD_SNAPSHOT_BYTES);
    exports.blood_free(fxPtr, 155 * 4);
    exports.blood_free(ambPtr, 64 * 8);
  }
}

main();
