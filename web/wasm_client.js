// WASM client encapsulating Blood's C/WASM ABI (docs/spike.md §5) with an opaque handle.
// Slice params [T] / mut [T] lower to (ptr: u32, element_count: u32); JS receives u32 signed (>>> 0) and u64 as BigInt.

const WASM_ALIGN = 16;
const STATS_LEN = 7;
const STATS_BYTES = STATS_LEN * 4;
const TILE_INFO_LEN = 8;
const TILE_INFO_BYTES = TILE_INFO_LEN * 4;
const SKY_INFO_MAX_LEN = 20;
const SKY_INFO_MAX_BYTES = SKY_INFO_MAX_LEN * 4;
const PAL_RGBA_BYTES = 5120;
const PLU_BYTES = 245760;
const TRANS_BYTES = 65536;
const SCENE_VERTEX_BYTES = 36;
const DRAW_RANGE_BYTES = 16;
const ROR_LINK_BYTES = 40;
const B2_ERR_BUFFER_TOO_SMALL = -8;
const B2_ERR_OVERFLOW = -10;
const VERT_COPY_CHUNK_VERTS = 4096;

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

const textEncoder = new TextEncoder();

async function compileWasmModule(url) {
  let res;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new Error(`Network error fetching ${url}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) {
    throw new Error(`Could not load ${url} (HTTP ${res.status}). Build pkg/wasm to web/blood2.wasm first.`);
  }

  const ct = res.headers.get("content-type") || "";
  if (typeof WebAssembly.compileStreaming === "function" && ct.includes("application/wasm")) {
    try {
      return await WebAssembly.compileStreaming(res);
    } catch {
      const retry = await fetch(url);
      if (!retry.ok) {
        throw new Error(`Could not load ${url} (HTTP ${retry.status}).`);
      }
      return WebAssembly.compile(await retry.arrayBuffer());
    }
  }
  return WebAssembly.compile(await res.arrayBuffer());
}

export function createWasmClient(wasmUrl, width, height, { onTrap, onError } = {}) {
  const fbBytes = width * height * 4;

  let exports = null;
  let handle = 0n;
  let fbPtr = 0;
  let statsPtr = 0;
  let spriteCountsPtr = 0;
  let spriteOutPtr = 0;
  let spriteOutCap = 0;
  let spriteJsBuf = new Uint8Array(0);
  let ready = false;
  let dead = false;

  function markDead(err) {
    if (dead) return;
    dead = true;
    ready = false;
    handle = 0n;
    fbPtr = 0;
    statsPtr = 0;
    spriteCountsPtr = 0;
    spriteOutPtr = 0;
    spriteOutCap = 0;
    if (onTrap) onTrap(err);
  }

  function callWasm(label, fn) {
    if (!exports || dead || handle === 0n) return undefined;
    try {
      return fn(exports, handle);
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        markDead(err);
        return undefined;
      }
      if (onError) {
        onError(`WASM error (${label})`, err instanceof Error ? err.message : String(err));
      }
      return undefined;
    }
  }

  function allocBytes(byteLen) {
    const ptr = exports.blood_alloc(byteLen, WASM_ALIGN) >>> 0;
    if (ptr === 0) {
      throw new Error(`blood_alloc(${byteLen}, ${WASM_ALIGN}) returned null`);
    }
    return ptr;
  }

  function freeBytes(ptr, byteLen) {
    if (ptr === 0 || dead || !exports) return;
    try {
      exports.blood_free(ptr, byteLen);
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        markDead(err);
      }
    }
  }

  function withTempBytes(u8, fn) {
    if (!exports || dead || handle === 0n) return undefined;
    if (u8.byteLength === 0) {
      return callWasm("withTempBytes(empty)", () => fn(0, 0));
    }

    let ptr = 0;
    try {
      ptr = allocBytes(u8.byteLength);
      // Rebuild view after blood_alloc in case memory.grow detached the prior buffer.
      new Uint8Array(exports.memory.buffer, ptr, u8.byteLength).set(u8);
      return fn(ptr, u8.byteLength);
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        markDead(err);
        return undefined;
      }
      throw err;
    } finally {
      if (ptr !== 0) {
        freeBytes(ptr, u8.byteLength);
      }
    }
  }

  function withTempOut(byteLen, fn) {
    if (!exports || dead || handle === 0n || byteLen <= 0) return undefined;
    let ptr = 0;
    try {
      ptr = allocBytes(byteLen);
      return fn(ptr);
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        markDead(err);
        return undefined;
      }
      throw err;
    } finally {
      if (ptr !== 0) {
        freeBytes(ptr, byteLen);
      }
    }
  }

  function readFixedBytes(label, expectedBytes, fn) {
    if (!ready || dead) return null;
    return withTempOut(expectedBytes, (ptr) => {
      const rc = fn(exports, handle, ptr, expectedBytes);
      if (rc !== expectedBytes) return null;
      return new Uint8Array(exports.memory.buffer, ptr, expectedBytes).slice();
    }) ?? null;
  }

  function ensureSpriteBuf(byteLen) {
    if (spriteOutPtr !== 0 && spriteOutCap >= byteLen) return true;
    const nextCap = Math.max(byteLen, 65536);
    if (spriteOutPtr !== 0) {
      freeBytes(spriteOutPtr, spriteOutCap);
      spriteOutPtr = 0;
      spriteOutCap = 0;
    }
    spriteOutPtr = allocBytes(nextCap);
    spriteOutCap = nextCap;
    if (spriteJsBuf.byteLength < nextCap) {
      spriteJsBuf = new Uint8Array(nextCap);
    }
    return true;
  }

  function openSession() {
    if (!exports || dead || handle !== 0n) return false;
    let nextHandle = 0n;
    let nextFbPtr = 0;
    let nextStatsPtr = 0;
    let nextSpriteCountsPtr = 0;
    try {
      nextHandle = exports.b2_open(width, height);
      if (typeof nextHandle !== "bigint" || nextHandle === 0n) {
        throw new Error(`b2_open(${width}, ${height}) failed and returned 0n.`);
      }
      nextFbPtr = allocBytes(fbBytes);
      nextStatsPtr = allocBytes(STATS_BYTES);
      nextSpriteCountsPtr = allocBytes(8);
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        markDead(err);
      } else if (!dead && nextHandle !== 0n) {
        try {
          if (nextSpriteCountsPtr !== 0) freeBytes(nextSpriteCountsPtr, 8);
          if (nextStatsPtr !== 0) freeBytes(nextStatsPtr, STATS_BYTES);
          if (nextFbPtr !== 0) freeBytes(nextFbPtr, fbBytes);
          if (!dead) exports.b2_close(nextHandle);
        } catch (cleanupErr) {
          console.warn("Error cleaning up failed WASM session:", cleanupErr);
        }
      }
      throw err;
    }
    handle = nextHandle;
    fbPtr = nextFbPtr;
    statsPtr = nextStatsPtr;
    spriteCountsPtr = nextSpriteCountsPtr;
    ready = true;
    return true;
  }

  function closeSession() {
    if (!exports || dead || handle === 0n) return;
    try {
      if (spriteOutPtr !== 0) exports.blood_free(spriteOutPtr, spriteOutCap);
      if (spriteCountsPtr !== 0) exports.blood_free(spriteCountsPtr, 8);
      if (statsPtr !== 0) exports.blood_free(statsPtr, STATS_BYTES);
      if (fbPtr !== 0) exports.blood_free(fbPtr, fbBytes);
      exports.b2_close(handle);
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        markDead(err);
        return;
      }
      console.warn("Error closing WASM session:", err);
    }
    handle = 0n;
    fbPtr = 0;
    statsPtr = 0;
    spriteCountsPtr = 0;
    spriteOutPtr = 0;
    spriteOutCap = 0;
    ready = false;
  }

  function copyFramebuffer(outRgba) {
    if (!outRgba || !exports || dead || fbPtr === 0) return;
    outRgba.set(new Uint8ClampedArray(exports.memory.buffer, fbPtr, fbBytes));
  }

  async function init() {
    const module = await compileWasmModule(wasmUrl);

    const imports = WebAssembly.Module.imports(module);
    if (imports.length !== 0) {
      const names = imports.map((i) => `${i.module}.${i.name}`).join(", ");
      throw new Error(`Expected zero WASM imports, found ${imports.length}: ${names}`);
    }

    const instance = await WebAssembly.instantiate(module, {});
    const modExports = instance.exports;

    const missing = [...REQUIRED_RUNTIME_EXPORTS, ...REQUIRED_B2_EXPORTS].filter(
      (name) => !(name in modExports)
    );
    if (missing.length > 0) {
      throw new Error(`WASM module is missing required export(s): ${missing.join(", ")}`);
    }

    exports = modExports;

    try {
      exports.__wasm_call_ctors?.();
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        markDead(err);
      }
      throw err;
    }

    openSession();
  }

  function reset() {
    if (!exports || dead) return;
    closeSession();
    if (!dead) openSession();
  }

  function loadRff(u8) {
    if (!ready || dead) return undefined;
    return withTempBytes(u8, (ptr, len) => exports.b2_load_rff(handle, ptr, len));
  }

  function loadArt(u8) {
    if (!ready || dead) return undefined;
    return withTempBytes(u8, (ptr, len) => exports.b2_load_art(handle, ptr, len));
  }

  function loadMap(nameOrBytes) {
    if (!ready || dead) return undefined;
    const bytes = typeof nameOrBytes === "string" ? textEncoder.encode(nameOrBytes) : nameOrBytes;
    return withTempBytes(bytes, (ptr, len) => exports.b2_load_map(handle, ptr, len));
  }

  function tileCount() {
    return callWasm("b2_tile_count", (e, h) => e.b2_tile_count(h) >>> 0);
  }

  function tileDims(tileIdx) {
    const packed = callWasm("b2_tile_dims", (e, h) => e.b2_tile_dims(h, tileIdx >>> 0) >>> 0);
    if (!packed) return null;
    const w = (packed >>> 16) & 0xffff;
    const h = packed & 0xffff;
    if (w === 0 || h === 0) return null;
    return { width: w, height: h };
  }

  function tileInfo(tileIdx) {
    if (!ready || dead) return null;
    return withTempOut(TILE_INFO_BYTES, (ptr) => {
      const rc = exports.b2_tile_info(handle, tileIdx >>> 0, ptr, TILE_INFO_LEN);
      if (rc !== TILE_INFO_LEN) return null;
      const view = new DataView(exports.memory.buffer, ptr, TILE_INFO_BYTES);
      return {
        width: view.getInt32(0, true),
        height: view.getInt32(4, true),
        xOfs: view.getInt32(8, true),
        yOfs: view.getInt32(12, true),
        numFrames: view.getInt32(16, true),
        animType: view.getInt32(20, true),
        animSpeed: view.getInt32(24, true),
        extra: view.getInt32(28, true),
      };
    }) ?? null;
  }

  function copyTilePixelsRowMajorBatch(entries, onTile) {
    if (!ready || dead || entries.length === 0) return 0;
    let maxBytes = 0;
    for (const e of entries) {
      const sz = e.width * e.height;
      if (sz > maxBytes) maxBytes = sz;
    }
    if (maxBytes === 0) return 0;
    return withTempOut(maxBytes, (ptr) => {
      let copied = 0;
      for (const e of entries) {
        const sz = e.width * e.height;
        if (sz <= 0) continue;
        const rc = exports.b2_tile_pixels_rowmajor(handle, e.id >>> 0, ptr, sz);
        if (rc === sz) {
          onTile(e, new Uint8Array(exports.memory.buffer, ptr, sz));
          copied += 1;
        }
      }
      return copied;
    }) ?? 0;
  }

  function mapStats() {
    const rc = callWasm("b2_map_stats", (e, h) => e.b2_map_stats(h, statsPtr, STATS_LEN));
    if (rc === undefined) return null;
    if (rc !== STATS_LEN) {
      if (rc < 0 && onError) {
        onError("Failed to read map stats", `b2_map_stats returned error code ${rc}.`);
      }
      return null;
    }
    const view = new DataView(exports.memory.buffer, statsPtr, STATS_BYTES);
    return {
      numSectors: view.getInt32(0, true),
      numWalls: view.getInt32(4, true),
      numSprites: view.getInt32(8, true),
      startX: view.getInt32(12, true),
      startY: view.getInt32(16, true),
      startZ: view.getInt32(20, true),
      startAng: view.getInt32(24, true),
    };
  }

  function renderTile(tileIdx, scale, outRgba) {
    const rc = callWasm("b2_render_tile", (e, h) =>
      e.b2_render_tile(h, tileIdx >>> 0, scale >>> 0, fbPtr, fbBytes)
    );
    if (rc !== undefined && rc >= 0) copyFramebuffer(outRgba);
    return rc;
  }

  function renderMap2d(camX, camY, zoomQ8, outRgba) {
    const rc = callWasm("b2_render_map2d", (e, h) =>
      e.b2_render_map2d(h, camX | 0, camY | 0, zoomQ8 | 0, fbPtr, fbBytes)
    );
    if (rc !== undefined && rc >= 0) copyFramebuffer(outRgba);
    return rc;
  }

  function palRgbaBytes() {
    return readFixedBytes("b2_pal_rgba_bytes", PAL_RGBA_BYTES, (e, h, p, n) => e.b2_pal_rgba_bytes(h, p, n));
  }

  function pluBytes() {
    return readFixedBytes("b2_plu_bytes", PLU_BYTES, (e, h, p, n) => e.b2_plu_bytes(h, p, n));
  }

  function transBytes() {
    return readFixedBytes("b2_trans_bytes", TRANS_BYTES, (e, h, p, n) => e.b2_trans_bytes(h, p, n));
  }

  function skyInfo() {
    if (!ready || dead) return null;
    return withTempOut(SKY_INFO_MAX_BYTES, (ptr) => {
      const rc = exports.b2_sky_info(handle, ptr, SKY_INFO_MAX_LEN);
      if (rc < 4) return null;
      const view = new DataView(exports.memory.buffer, ptr, rc * 4);
      const count = rc - 4;
      const offsets = new Int32Array(16);
      for (let i = 0; i < Math.min(16, count); i++) {
        offsets[i] = view.getInt32((4 + i) * 4, true);
      }
      return {
        parallaxType: view.getInt32(0, true),
        skyLogNumTiles: view.getInt32(4, true),
        horizFrac: view.getInt32(8, true),
        baseSkyTile: view.getInt32(12, true),
        offsets,
        count,
      };
    }) ?? null;
  }

  function sceneBuild() {
    return callWasm("b2_scene_build", (e, h) => e.b2_scene_build(h));
  }

  function sceneStats() {
    const rc = callWasm("b2_scene_stats", (e, h) => e.b2_scene_stats(h, statsPtr, STATS_LEN));
    if (rc !== STATS_LEN) return null;
    const view = new DataView(exports.memory.buffer, statsPtr, STATS_BYTES);
    return {
      opaqueVerts: view.getInt32(0, true),
      transVerts: view.getInt32(4, true),
      rorCapVerts: view.getInt32(8, true),
      skyVerts: view.getInt32(12, true),
      rorLinkCount: view.getInt32(16, true),
      stackCount: view.getInt32(20, true),
      drawRangeCount: view.getInt32(24, true),
    };
  }

  function sceneDrawRanges(count) {
    if (!ready || dead || count <= 0) return [];
    const byteLen = count * DRAW_RANGE_BYTES;
    return withTempOut(byteLen, (ptr) => {
      const rc = exports.b2_scene_draw_ranges(handle, ptr, byteLen);
      if (rc < 0) return [];
      const view = new DataView(exports.memory.buffer, ptr, rc * DRAW_RANGE_BYTES);
      const out = [];
      for (let i = 0; i < rc; i++) {
        const o = i * DRAW_RANGE_BYTES;
        out.push({
          stackId: view.getUint32(o, true),
          pass: view.getUint32(o + 4, true),
          startVert: view.getUint32(o + 8, true),
          countVert: view.getUint32(o + 12, true),
        });
      }
      return out;
    }) ?? [];
  }

  function cameraStack(sectId) {
    return callWasm("b2_camera_stack", (e, h) => e.b2_camera_stack(h, sectId | 0)) ?? -1;
  }

  function sceneCopyVerts(pass, totalVerts) {
    if (!ready || dead || totalVerts <= 0) return new Uint8Array(0);
    const out = new Uint8Array(totalVerts * SCENE_VERTEX_BYTES);
    const chunkBytes = Math.min(totalVerts, VERT_COPY_CHUNK_VERTS) * SCENE_VERTEX_BYTES;
    const ok = withTempOut(chunkBytes, (ptr) => {
      let copied = 0;
      while (copied < totalVerts) {
        const want = Math.min(VERT_COPY_CHUNK_VERTS, totalVerts - copied);
        const rc = exports.b2_scene_copy_verts(handle, pass >>> 0, copied >>> 0, ptr, want * SCENE_VERTEX_BYTES);
        if (rc <= 0) break;
        const src = new Uint8Array(exports.memory.buffer, ptr, rc * SCENE_VERTEX_BYTES);
        out.set(src, copied * SCENE_VERTEX_BYTES);
        copied += rc;
      }
      return copied === totalVerts;
    });
    return ok ? out : new Uint8Array(0);
  }

  function sceneDirtyRanges(maxTriples = 64) {
    if (!ready || dead) return null;
    const byteLen = maxTriples * 3 * 4;
    return withTempOut(byteLen, (ptr) => {
      const rc = exports.b2_scene_dirty_ranges(handle, ptr, maxTriples * 3);
      if (rc === B2_ERR_OVERFLOW) return { overflow: true, ranges: [] };
      if (rc < 0) return null;
      const view = new DataView(exports.memory.buffer, ptr, rc * 12);
      const ranges = [];
      for (let i = 0; i < rc; i++) {
        const o = i * 12;
        ranges.push({
          pass: view.getInt32(o, true),
          startVert: view.getInt32(o + 4, true),
          countVert: view.getInt32(o + 8, true),
        });
      }
      return { overflow: false, ranges };
    }) ?? null;
  }

  function rorLinks(count) {
    if (!ready || dead || count <= 0) return [];
    const byteLen = count * ROR_LINK_BYTES;
    return withTempOut(byteLen, (ptr) => {
      const rc = exports.b2_ror_links(handle, ptr, byteLen);
      if (rc < 0) return [];
      const view = new DataView(exports.memory.buffer, ptr, rc * ROR_LINK_BYTES);
      const out = [];
      for (let i = 0; i < rc; i++) {
        const o = i * ROR_LINK_BYTES;
        out.push({
          offsetGl: [
            view.getFloat32(o, true),
            view.getFloat32(o + 4, true),
            view.getFloat32(o + 8, true),
          ],
          linkId: view.getUint32(o + 12, true),
          srcStack: view.getUint32(o + 16, true),
          dstStack: view.getUint32(o + 20, true),
          direction: view.getUint32(o + 24, true),
          capStart: view.getUint32(o + 28, true),
          capCount: view.getUint32(o + 32, true),
          clipY: view.getFloat32(o + 36, true),
        });
      }
      return out;
    }) ?? [];
  }

  function sceneBuildSprites(camX, camY, camZ, camYaw, stackId) {
    if (!ready || dead) return null;
    return callWasm("b2_scene_build_sprites", (e, h) => {
      ensureSpriteBuf(spriteOutCap > 0 ? spriteOutCap : 65536);
      let rc = e.b2_scene_build_sprites(
        h,
        camX,
        camY,
        camZ,
        camYaw,
        stackId | 0,
        spriteCountsPtr,
        2,
        spriteOutPtr,
        spriteOutCap
      );
      let cView = new DataView(e.memory.buffer, spriteCountsPtr, 8);
      let opaqueVerts = cView.getUint32(0, true);
      let transVerts = cView.getUint32(4, true);
      if (rc === B2_ERR_BUFFER_TOO_SMALL) {
        const needed = (opaqueVerts + transVerts) * SCENE_VERTEX_BYTES;
        if (needed <= 0) return null;
        ensureSpriteBuf(needed);
        rc = e.b2_scene_build_sprites(
          h,
          camX,
          camY,
          camZ,
          camYaw,
          stackId | 0,
          spriteCountsPtr,
          2,
          spriteOutPtr,
          spriteOutCap
        );
        cView = new DataView(e.memory.buffer, spriteCountsPtr, 8);
        opaqueVerts = cView.getUint32(0, true);
        transVerts = cView.getUint32(4, true);
      }
      if (rc < 0) return null;
      const byteLen = rc * SCENE_VERTEX_BYTES;
      if (byteLen > 0) {
        spriteJsBuf.set(new Uint8Array(e.memory.buffer, spriteOutPtr, byteLen), 0);
      }
      return {
        opaqueVerts,
        transVerts,
        totalVerts: rc,
        bytes: spriteJsBuf.subarray(0, byteLen),
      };
    }) ?? null;
  }

  return {
    init,
    reset,
    open: openSession,
    close: closeSession,
    loadRff,
    loadArt,
    loadMap,
    tileCount,
    tileDims,
    tileInfo,
    copyTilePixelsRowMajorBatch,
    mapStats,
    renderTile,
    renderMap2d,
    palRgbaBytes,
    pluBytes,
    transBytes,
    skyInfo,
    sceneBuild,
    sceneStats,
    sceneDrawRanges,
    cameraStack,
    sceneCopyVerts,
    sceneDirtyRanges,
    rorLinks,
    sceneBuildSprites,
    isReady: () => ready && !dead && handle !== 0n,
    isDead: () => dead,
  };
}
