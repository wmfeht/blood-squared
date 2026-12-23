// WASM client encapsulating Blood's C/WASM ABI (docs/spike.md §5) with an opaque handle.
// Slice params [T] / mut [T] lower to (ptr: u32, element_count: u32); JS receives u32 signed (>>> 0) and u64 as BigInt.

const WASM_ALIGN = 16;
const STATS_LEN = 7;
const STATS_BYTES = STATS_LEN * 4;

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
      // Refetch once if streaming compilation failed despite the MIME header.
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
  let ready = false;
  let dead = false;

  function markDead(err) {
    if (dead) return;
    dead = true;
    ready = false;
    handle = 0n;
    fbPtr = 0;
    statsPtr = 0;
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

  function openSession() {
    if (!exports || dead || handle !== 0n) return false;
    let nextHandle = 0n;
    let nextFbPtr = 0;
    let nextStatsPtr = 0;
    try {
      nextHandle = exports.b2_open(width, height);
      if (typeof nextHandle !== "bigint" || nextHandle === 0n) {
        throw new Error(`b2_open(${width}, ${height}) failed and returned 0n.`);
      }
      nextFbPtr = allocBytes(fbBytes);
      nextStatsPtr = allocBytes(STATS_BYTES);
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        markDead(err);
      } else if (!dead && nextHandle !== 0n) {
        try {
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
    ready = true;
    return true;
  }

  function closeSession() {
    if (!exports || dead || handle === 0n) return;
    try {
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
    ready = false;
  }

  function copyFramebuffer(outRgba) {
    if (!outRgba || !exports || dead || fbPtr === 0) return;
    // Rebuild view immediately after the WASM call so memory.grow cannot leave a detached buffer.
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
    mapStats,
    renderTile,
    renderMap2d,
    isReady: () => ready && !dead && handle !== 0n,
    isDead: () => dead,
  };
}
