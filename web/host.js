// blood-squared Phase 0 browser host (zero external dependencies).
//
// WASM ABI contract (docs/spike.md §5):
//   Compile: blood build pkg/wasm --target wasm32-unknown-unknown --emit cdylib -o web/blood2.wasm
//   Imports: none (asserted strictly before instantiation).
//   Runtime exports:
//     memory
//     blood_alloc(bytes, align) -> ptr   (align = 16; returns 0 on failure; use >>> 0)
//     blood_free(ptr, bytes)
//     __wasm_call_ctors()                (optional; called once on instantiation)
//
//   Slice convention in Blood's C/WASM ABI:
//     [T] / mut [T] are lowered to (ptr: u32, element_count: u32).
//     - [u8] / mut [u8]: element size is 1 byte, so fbLen = 640 * 480 * 4 bytes.
//     - mut [i32]:       element size is 4 bytes, so outLen = 7 elements (28 bytes allocated).
//
//   Exported b2_* entry points (JS receives u32 as signed Number -> >>> 0, u64 as BigInt):
//     1. b2_open(width: u32, height: u32) -> u64
//     2. b2_close(handle: u64)
//     3. b2_load_rff(handle: u64, ptr: u32, len: u32) -> i32
//     4. b2_load_art(handle: u64, ptr: u32, len: u32) -> i32
//     5. b2_load_map(handle: u64, namePtr: u32, nameLen: u32) -> i32
//     6. b2_tile_count(handle: u64) -> u32
//     7. b2_tile_dims(handle: u64, tileIdx: u32) -> u32
//     8. b2_map_stats(handle: u64, outPtr: u32, outLen: u32) -> i32
//     9. b2_render_tile(handle: u64, tileIdx: u32, scale: u32, fbPtr: u32, fbLen: u32) -> i32
//    10. b2_render_map2d(handle: u64, camX: i32, camY: i32, zoomQ8: i32, fbPtr: u32, fbLen: u32) -> i32

const WASM_URL = "./blood2.wasm";
const FB_WIDTH = 640;
const FB_HEIGHT = 480;
const FB_BYTES = FB_WIDTH * FB_HEIGHT * 4; // 1,228,800 bytes
const STATS_LEN = 7; // element count for mut [i32]
const STATS_BYTES = STATS_LEN * 4; // 28 bytes (7 x i32 LE)
const WASM_ALIGN = 16;

const DB_NAME = "blood-squared-assets";
const DB_VERSION = 1;
const DB_STORE = "files";

const DEFAULT_MAP = "E1M1";
const ZOOM_DIVISOR = 4096; // render2d computes sx = (fb_w / 2) + ((world_x - cam_x) * zoom_q8) >> 12
const DEFAULT_ZOOM_Q8 = 256; // 256 / 4096 = 1/16 px/unit (~10240 world units across 640px)
const MIN_ZOOM_Q8 = 16; // 16 / 4096 = 1/256 px/unit
const MAX_ZOOM_Q8 = 65536; // 65536 / 4096 = 16 px/unit
const PAN_SPEED_PX_PER_SEC = 420;
const I32_MIN = -2147483648;
const I32_MAX = 2147483647;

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

// ---------------------------------------------------------------------------
// DOM references
// ---------------------------------------------------------------------------

const dom = {
  canvas: document.getElementById("screen"),
  canvasFrame: document.getElementById("canvas-frame"),
  dropOverlay: document.getElementById("drop-overlay"),
  overlayPickBtn: document.getElementById("overlay-pick-btn"),
  pickFilesBtn: document.getElementById("pick-files-btn"),
  clearCacheBtn: document.getElementById("clear-cache-btn"),
  fileInput: document.getElementById("file-input"),

  wasmStatus: document.getElementById("wasm-status"),
  wasmStatusText: document.getElementById("wasm-status-text"),
  errorBanner: document.getElementById("error-banner"),
  errorTitle: document.getElementById("error-banner-title"),
  errorMessage: document.getElementById("error-banner-message"),
  errorDismiss: document.getElementById("error-dismiss"),

  tabMap: document.getElementById("tab-map"),
  tabTiles: document.getElementById("tab-tiles"),
  panelMap: document.getElementById("panel-map"),
  panelTiles: document.getElementById("panel-tiles"),

  controlHint: document.getElementById("control-hint"),
  stageReadout: document.getElementById("stage-readout"),
  cacheBadge: document.getElementById("cache-badge"),
  assetChips: document.getElementById("asset-chips"),
  assetSummary: document.getElementById("asset-summary"),

  activeMapBadge: document.getElementById("active-map-badge"),
  mapForm: document.getElementById("map-form"),
  mapName: document.getElementById("map-name"),
  mapPresets: document.getElementById("map-presets"),
  zoomOutBtn: document.getElementById("zoom-out-btn"),
  zoomInBtn: document.getElementById("zoom-in-btn"),
  zoomReadout: document.getElementById("zoom-readout"),
  resetCamBtn: document.getElementById("reset-cam-btn"),

  statSectors: document.getElementById("stat-sectors"),
  statWalls: document.getElementById("stat-walls"),
  statSprites: document.getElementById("stat-sprites"),
  statFps: document.getElementById("stat-fps"),
  statStartPos: document.getElementById("stat-start-pos"),
  statStartAng: document.getElementById("stat-start-ang"),

  tileSpanBadge: document.getElementById("tile-span-badge"),
  tilePrevBtn: document.getElementById("tile-prev-btn"),
  tileNextBtn: document.getElementById("tile-next-btn"),
  tileIndex: document.getElementById("tile-index"),
  skipEmpty: document.getElementById("skip-empty"),
  tileScaleGroup: document.getElementById("tile-scale-group"),
  tileDims: document.getElementById("tile-dims"),
  tileTotal: document.getElementById("tile-total"),
};

const ctx = dom.canvas.getContext("2d", { alpha: false });
const frameImage = ctx.createImageData(FB_WIDTH, FB_HEIGHT);

// ---------------------------------------------------------------------------
// Application state
// ---------------------------------------------------------------------------

const state = {
  // WASM session
  exports: null,
  handle: 0n,
  fbPtr: 0,
  statsPtr: 0,
  ready: false,
  dead: false,

  // IndexedDB availability
  dbAvailable: true,

  // Loaded asset metadata
  rffLoaded: false,
  rffLumps: 0,
  rffError: null,
  artFiles: new Map(), // uppercased name -> { tiles: number, error: string | null }
  totalArtTiles: 0,
  tileCount: 0,

  // View mode
  mode: "map", // "map" | "tiles"
  dirty: true,
  rafId: 0,
  lastFrameTime: 0,
  fpsSmoothed: 0,

  // 2D Map state
  mapLoaded: false,
  mapName: "",
  mapStats: null,
  camX: 0,
  camY: 0,
  zoomQ8: DEFAULT_ZOOM_Q8,
  keysHeld: new Set(),
  dragging: false,
  dragPointerId: null,
  dragLastX: 0,
  dragLastY: 0,
  dragDepth: 0,

  // Tile Viewer state
  tileIdx: 0,
  tileScale: 1,
};

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------

function setWasmStatus(kind, text) {
  dom.wasmStatus.className = `status-pill is-${kind}`;
  dom.wasmStatusText.textContent = text;
}

function showError(title, message) {
  dom.errorTitle.textContent = title;
  dom.errorMessage.textContent = message;
  dom.errorBanner.hidden = false;
}

function clearError() {
  dom.errorBanner.hidden = true;
}

function clampI32(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(I32_MIN, Math.min(I32_MAX, Math.round(value))) | 0;
}

function clampCamCoord(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(I32_MIN, Math.min(I32_MAX, value));
}

function clearCanvasPlaceholder() {
  ctx.fillStyle = "#090809";
  ctx.fillRect(0, 0, FB_WIDTH, FB_HEIGHT);
}

function hasAnyAsset() {
  return state.rffLoaded || state.artFiles.size > 0;
}

function updateDropOverlay() {
  const show = state.dragDepth > 0 || !hasAnyAsset();
  dom.dropOverlay.classList.toggle("is-hidden", !show);
  dom.canvasFrame.classList.toggle("is-dragover", state.dragDepth > 0);
  dom.canvasFrame.classList.toggle("is-map-ready", state.mode === "map" && state.mapLoaded && !state.dead);
  dom.canvasFrame.classList.toggle("is-dragging", state.dragging);
}

function updateAssetUI() {
  const chips = [];

  const rffChip = document.createElement("span");
  if (state.rffLoaded) {
    rffChip.className = "chip is-loaded";
    rffChip.textContent = `BLOOD.RFF (${state.rffLumps})`;
  } else if (state.rffError) {
    rffChip.className = "chip is-error";
    rffChip.textContent = "BLOOD.RFF (err)";
    rffChip.title = state.rffError;
  } else {
    rffChip.className = "chip is-missing";
    rffChip.textContent = "BLOOD.RFF";
  }
  chips.push(rffChip);

  const sortedArtNames = Array.from(state.artFiles.keys()).sort((a, b) => a.localeCompare(b));
  if (sortedArtNames.length === 0) {
    const emptyArtChip = document.createElement("span");
    emptyArtChip.className = "chip is-missing";
    emptyArtChip.textContent = "TILES*.ART (0)";
    chips.push(emptyArtChip);
  } else {
    for (const name of sortedArtNames) {
      const info = state.artFiles.get(name);
      const chip = document.createElement("span");
      if (info.error) {
        chip.className = "chip is-error";
        chip.textContent = `${name} (err)`;
        chip.title = info.error;
      } else {
        chip.className = "chip is-loaded";
        chip.textContent = name.replace(/^TILES/i, "T").replace(/\.ART$/i, "");
        chip.title = `${name} — ${info.tiles} tile(s)`;
      }
      chips.push(chip);
    }
  }

  dom.assetChips.replaceChildren(...chips);

  const parts = [];
  if (state.rffLoaded) {
    parts.push(`BLOOD.RFF ready (${state.rffLumps} lumps)`);
  }
  if (sortedArtNames.length > 0) {
    const loadedCount = sortedArtNames.filter((n) => !state.artFiles.get(n).error).length;
    parts.push(`${loadedCount} ART file${loadedCount === 1 ? "" : "s"} (${state.totalArtTiles} tiles loaded)`);
  }
  dom.assetSummary.textContent =
    parts.length > 0
      ? parts.join(" · ")
      : "No files loaded yet. Drop files anywhere on the window.";

  updateDropOverlay();
}

function updateMapUI() {
  const pxPerUnit = state.zoomQ8 / ZOOM_DIVISOR;
  const zoomText = pxPerUnit >= 1 ? `${pxPerUnit.toFixed(2)} px/u` : `${pxPerUnit.toFixed(3)} px/u`;
  dom.zoomReadout.textContent = zoomText;
  dom.zoomReadout.title = `zoom_q8 = ${state.zoomQ8} (${pxPerUnit.toFixed(4)} px/unit)`;

  dom.activeMapBadge.textContent = state.mapLoaded ? state.mapName : "—";

  for (const btn of dom.mapPresets.querySelectorAll(".preset-btn")) {
    btn.classList.toggle("is-active", state.mapLoaded && btn.dataset.map === state.mapName);
  }

  if (state.mapStats) {
    const s = state.mapStats;
    dom.statSectors.textContent = s.numSectors.toLocaleString();
    dom.statWalls.textContent = s.numWalls.toLocaleString();
    dom.statSprites.textContent = s.numSprites.toLocaleString();
    dom.statStartPos.textContent = `${s.startX}, ${s.startY}, ${s.startZ}`;
    const deg = ((s.startAng % 2048) + 2048) % 2048;
    const degText = ((deg * 360) / 2048).toFixed(1);
    dom.statStartAng.textContent = `${s.startAng} (${degText}°)`;
  } else {
    dom.statSectors.textContent = "—";
    dom.statWalls.textContent = "—";
    dom.statSprites.textContent = "—";
    dom.statStartPos.textContent = "—";
    dom.statStartAng.textContent = "—";
  }

  if (state.mode === "map") {
    dom.stageReadout.textContent = state.mapLoaded
      ? `${state.mapName} · cam (${clampI32(state.camX)}, ${clampI32(state.camY)}) · q8=${state.zoomQ8}`
      : `${FB_WIDTH}×${FB_HEIGHT}`;
  }

  updateDropOverlay();
}

function updateTileUI() {
  const count = state.tileCount;
  dom.tileSpanBadge.textContent = `${count} tile${count === 1 ? "" : "s"}`;
  dom.tileTotal.textContent = count.toLocaleString();
  dom.tileIndex.max = String(Math.max(0, count - 1));
  dom.tileIndex.value = String(state.tileIdx);

  let dimsText = "—";
  if (state.ready && !state.dead && count > 0) {
    const dims = getTileDims(state.tileIdx);
    dimsText = dims ? `${dims.width} × ${dims.height}` : "empty";
  }
  dom.tileDims.textContent = dimsText;

  for (const btn of dom.tileScaleGroup.querySelectorAll(".seg-btn")) {
    btn.classList.toggle("is-active", Number(btn.dataset.scale) === state.tileScale);
  }

  if (state.mode === "tiles") {
    dom.stageReadout.textContent =
      count > 0 ? `Tile #${state.tileIdx} · ${dimsText} · ${state.tileScale}x` : `${FB_WIDTH}×${FB_HEIGHT}`;
  }
}

function setMode(nextMode) {
  if (nextMode !== "map" && nextMode !== "tiles") return;
  state.mode = nextMode;
  state.keysHeld.clear();

  const isMap = nextMode === "map";
  dom.tabMap.classList.toggle("is-active", isMap);
  dom.tabMap.setAttribute("aria-selected", String(isMap));
  dom.tabTiles.classList.toggle("is-active", !isMap);
  dom.tabTiles.setAttribute("aria-selected", String(!isMap));
  dom.panelMap.hidden = !isMap;
  dom.panelTiles.hidden = isMap;

  dom.controlHint.textContent = isMap
    ? "Drag to pan · Scroll to zoom · WASD / Arrows · +/− zoom · R reset camera"
    : "Left / Right arrows to browse tiles · Enter tile index · Toggle Skip empty";

  if (!isMap && state.tileCount > 0 && dom.skipEmpty.checked && !getTileDims(state.tileIdx)) {
    const first = findNonEmptyTile(state.tileIdx, 1);
    if (first !== -1) state.tileIdx = first;
  }

  updateMapUI();
  updateTileUI();
  markDirty();
}

// ---------------------------------------------------------------------------
// IndexedDB cache
// ---------------------------------------------------------------------------

function openAssetDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available in this browser context."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.createObjectStore(DB_STORE, { keyPath: "name" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB."));
  });
}

async function idbPutFiles(entries) {
  if (!state.dbAvailable || entries.length === 0) return;
  let db = null;
  try {
    db = await openAssetDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      const store = tx.objectStore(DB_STORE);
      for (const entry of entries) {
        store.put(entry);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB write failed."));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB write aborted."));
    });
  } catch (err) {
    state.dbAvailable = false;
    dom.cacheBadge.textContent = "No cache";
    console.warn("IndexedDB write skipped:", err);
  } finally {
    if (db) db.close();
  }
}

async function idbGetAllFiles() {
  if (!state.dbAvailable) return [];
  let db = null;
  try {
    db = await openAssetDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readonly");
      const req = tx.objectStore(DB_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error || new Error("IndexedDB read failed."));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB read aborted."));
    });
  } catch (err) {
    state.dbAvailable = false;
    dom.cacheBadge.textContent = "No cache";
    console.warn("IndexedDB read skipped:", err);
    return [];
  } finally {
    if (db) db.close();
  }
}

async function idbClearFiles() {
  if (!state.dbAvailable) return;
  let db = null;
  try {
    db = await openAssetDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      tx.objectStore(DB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB clear failed."));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB clear aborted."));
    });
  } catch (err) {
    console.warn("IndexedDB clear failed:", err);
  } finally {
    if (db) db.close();
  }
}

// ---------------------------------------------------------------------------
// WASM bridge & safe memory helpers
// ---------------------------------------------------------------------------

function markInstanceDead(err) {
  state.dead = true;
  state.ready = false;
  state.handle = 0n;
  state.fbPtr = 0;
  state.statsPtr = 0;
  state.keysHeld.clear();
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = 0;
  }
  setWasmStatus("error", "WASM trapped");
  const detail = err && err.message ? err.message : String(err);
  showError("WASM runtime trap", `${detail}. The instance has been halted — reload the page to restart.`);
  updateDropOverlay();
}

function callWasm(label, fn) {
  if (!state.exports || state.dead || state.handle === 0n) return undefined;
  try {
    return fn(state.exports, state.handle);
  } catch (err) {
    if (err instanceof WebAssembly.RuntimeError) {
      markInstanceDead(err);
      return undefined;
    }
    showError(`WASM error (${label})`, err instanceof Error ? err.message : String(err));
    return undefined;
  }
}

function allocBytes(byteLen) {
  const ptr = state.exports.blood_alloc(byteLen, WASM_ALIGN) >>> 0;
  if (ptr === 0) {
    throw new Error(`blood_alloc(${byteLen}, ${WASM_ALIGN}) returned null`);
  }
  return ptr;
}

function freeBytes(ptr, byteLen) {
  if (ptr === 0 || state.dead || !state.exports) return;
  try {
    state.exports.blood_free(ptr, byteLen);
  } catch (err) {
    if (err instanceof WebAssembly.RuntimeError) {
      markInstanceDead(err);
    }
  }
}

// Safely allocates temporary WASM memory, copies input bytes (rebuilding the
// Uint8Array view from exports.memory.buffer after allocation in case memory.grow
// ran), invokes `fn(ptr, len)`, and always frees in finally.
function withTempBytes(u8, fn) {
  if (!state.exports || state.dead || state.handle === 0n) return undefined;
  if (u8.byteLength === 0) {
    return callWasm("withTempBytes(empty)", () => fn(0, 0));
  }

  let ptr = 0;
  try {
    ptr = allocBytes(u8.byteLength);
    // Rebuild view from current exports.memory.buffer after blood_alloc.
    new Uint8Array(state.exports.memory.buffer, ptr, u8.byteLength).set(u8);
    return fn(ptr, u8.byteLength);
  } catch (err) {
    if (err instanceof WebAssembly.RuntimeError) {
      markInstanceDead(err);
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
  const handle = state.exports.b2_open(FB_WIDTH, FB_HEIGHT);
  if (typeof handle !== "bigint" || handle === 0n) {
    throw new Error("b2_open(640, 480) failed and returned 0n.");
  }
  let fbPtr = 0;
  let statsPtr = 0;
  try {
    fbPtr = allocBytes(FB_BYTES);
    statsPtr = allocBytes(STATS_BYTES);
  } catch (err) {
    if (!(err instanceof WebAssembly.RuntimeError) && !state.dead) {
      try {
        if (statsPtr !== 0) freeBytes(statsPtr, STATS_BYTES);
        if (fbPtr !== 0) freeBytes(fbPtr, FB_BYTES);
        if (!state.dead) state.exports.b2_close(handle);
      } catch (cleanupErr) {
        console.warn("Error cleaning up failed WASM session:", cleanupErr);
      }
    }
    throw err;
  }
  state.handle = handle;
  state.fbPtr = fbPtr;
  state.statsPtr = statsPtr;
  state.ready = true;
}

function closeSession() {
  if (!state.exports || state.dead || state.handle === 0n) return;
  try {
    if (state.statsPtr !== 0) state.exports.blood_free(state.statsPtr, STATS_BYTES);
    if (state.fbPtr !== 0) state.exports.blood_free(state.fbPtr, FB_BYTES);
    state.exports.b2_close(state.handle);
  } catch (err) {
    if (err instanceof WebAssembly.RuntimeError) {
      markInstanceDead(err);
      return;
    }
    console.warn("Error closing WASM session:", err);
  }
  state.handle = 0n;
  state.fbPtr = 0;
  state.statsPtr = 0;
  state.ready = false;
}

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

  // Prefer compileStreaming when MIME type is application/wasm, otherwise fall back cleanly.
  const ct = res.headers.get("content-type") || "";
  if (typeof WebAssembly.compileStreaming === "function" && ct.includes("application/wasm")) {
    try {
      return await WebAssembly.compileStreaming(res);
    } catch {
      // Refetch once if streaming compilation failed for server header reasons.
      const retry = await fetch(url);
      if (!retry.ok) {
        throw new Error(`Could not load ${url} (HTTP ${retry.status}).`);
      }
      return WebAssembly.compile(await retry.arrayBuffer());
    }
  }
  return WebAssembly.compile(await res.arrayBuffer());
}

async function initWasm() {
  setWasmStatus("loading", "Loading WASM…");
  clearCanvasPlaceholder();

  try {
    const module = await compileWasmModule(WASM_URL);

    // Strictly verify zero host imports.
    const imports = WebAssembly.Module.imports(module);
    if (imports.length !== 0) {
      const names = imports.map((i) => `${i.module}.${i.name}`).join(", ");
      throw new Error(`Expected zero WASM imports, found ${imports.length}: ${names}`);
    }

    const instance = await WebAssembly.instantiate(module, {});
    const exports = instance.exports;

    const missing = [...REQUIRED_RUNTIME_EXPORTS, ...REQUIRED_B2_EXPORTS].filter(
      (name) => !(name in exports)
    );
    if (missing.length > 0) {
      throw new Error(`WASM module is missing required export(s): ${missing.join(", ")}`);
    }

    state.exports = exports;

    if (typeof exports.__wasm_call_ctors === "function") {
      exports.__wasm_call_ctors();
    }

    openSession();
    setWasmStatus("ready", "WASM ready");
    clearError();
  } catch (err) {
    if (err instanceof WebAssembly.RuntimeError) {
      markInstanceDead(err);
      return false;
    }
    state.ready = false;
    setWasmStatus("error", "WASM unavailable");
    showError(
      "Failed to initialize blood2.wasm",
      err instanceof Error ? err.message : String(err)
    );
    return false;
  }

  return true;
}

// ---------------------------------------------------------------------------
// Asset loading (RFF, ART, MAP)
// ---------------------------------------------------------------------------

function classifyAssetFilename(filename) {
  const upper = filename.toUpperCase();
  if (upper === "BLOOD.RFF") return { kind: "rff", name: upper };
  if (/^TILES.*\.ART$/.test(upper)) return { kind: "art", name: upper };
  return null;
}

function loadRffBytes(u8) {
  if (!state.ready || state.dead) return false;
  try {
    const rc = withTempBytes(u8, (ptr, len) => state.exports.b2_load_rff(state.handle, ptr, len));
    if (rc === undefined) return false;
    if (rc < 0) {
      state.rffLoaded = false;
      state.rffLumps = 0;
      state.rffError = `Error code ${rc}`;
      showError("Failed to load BLOOD.RFF", `b2_load_rff returned error code ${rc}.`);
      return false;
    }
    state.rffLoaded = true;
    state.rffLumps = rc;
    state.rffError = null;
    return true;
  } catch (err) {
    state.rffLoaded = false;
    state.rffError = err instanceof Error ? err.message : String(err);
    showError("Failed to load BLOOD.RFF", state.rffError);
    return false;
  }
}

function loadArtBytes(name, u8) {
  if (!state.ready || state.dead) return false;
  try {
    const rc = withTempBytes(u8, (ptr, len) => state.exports.b2_load_art(state.handle, ptr, len));
    if (rc === undefined) return false;
    if (rc < 0) {
      state.artFiles.set(name, { tiles: 0, error: `Error code ${rc}` });
      showError(`Failed to load ${name}`, `b2_load_art returned error code ${rc}.`);
      return false;
    }
    state.artFiles.set(name, { tiles: rc, error: null });
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    state.artFiles.set(name, { tiles: 0, error: msg });
    showError(`Failed to load ${name}`, msg);
    return false;
  }
}

function refreshTileMetrics() {
  let total = 0;
  for (const info of state.artFiles.values()) {
    if (!info.error) total += info.tiles;
  }
  state.totalArtTiles = total;

  const count = callWasm("b2_tile_count", (e, h) => e.b2_tile_count(h) >>> 0);
  state.tileCount = count === undefined ? 0 : count;

  if (state.tileCount === 0) {
    state.tileIdx = 0;
  } else {
    state.tileIdx = Math.max(0, Math.min(state.tileCount - 1, state.tileIdx));
    if (dom.skipEmpty.checked && !getTileDims(state.tileIdx)) {
      const first = findNonEmptyTile(state.tileIdx, 1);
      if (first !== -1) state.tileIdx = first;
    }
  }
}

function getTileDims(tileIdx) {
  const packed = callWasm("b2_tile_dims", (e, h) => e.b2_tile_dims(h, tileIdx >>> 0) >>> 0);
  if (!packed) return null;
  const width = (packed >>> 16) & 0xffff;
  const height = packed & 0xffff;
  if (width === 0 || height === 0) return null;
  return { width, height };
}

function findNonEmptyTile(startIdx, direction) {
  const count = state.tileCount;
  if (count === 0) return -1;
  for (let step = 1; step <= count; step++) {
    const idx = ((startIdx + direction * step) % count + count) % count;
    if (getTileDims(idx)) return idx;
  }
  return -1;
}

function readMapStats() {
  const rc = callWasm("b2_map_stats", (e, h) => e.b2_map_stats(h, state.statsPtr, STATS_LEN));
  if (rc === undefined) return null;
  if (rc !== STATS_LEN) {
    if (rc < 0) {
      showError("Failed to read map stats", `b2_map_stats returned error code ${rc}.`);
    }
    return null;
  }
  // Rebuild view from current exports.memory.buffer right after the WASM call.
  const view = new DataView(state.exports.memory.buffer, state.statsPtr, STATS_BYTES);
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

function loadMap(rawName) {
  const name = rawName.trim().toUpperCase();
  if (!name) return false;
  dom.mapName.value = name;

  if (!state.ready || state.dead) return false;
  if (!state.rffLoaded) {
    showError("BLOOD.RFF not loaded", "Drop BLOOD.RFF before loading a map.");
    return false;
  }

  try {
    const nameBytes = textEncoder.encode(name);
    const rc = withTempBytes(nameBytes, (ptr, len) =>
      state.exports.b2_load_map(state.handle, ptr, len)
    );
    if (rc === undefined) return false;
    if (rc < 0) {
      showError(`Could not load map "${name}"`, `b2_load_map returned error code ${rc}.`);
      return false;
    }

    clearError();
    state.mapLoaded = true;
    state.mapName = name;
    state.mapStats = readMapStats();
    resetCamera();
    updateMapUI();
    markDirty();
    return true;
  } catch (err) {
    showError(`Could not load map "${name}"`, err instanceof Error ? err.message : String(err));
    return false;
  }
}

function resetCamera() {
  if (state.mapStats) {
    state.camX = clampI32(state.mapStats.startX);
    state.camY = clampI32(state.mapStats.startY);
  } else {
    state.camX = 0;
    state.camY = 0;
  }
  state.zoomQ8 = DEFAULT_ZOOM_Q8;
  updateMapUI();
  markDirty();
}

async function ingestEntries(entries, { persist = true } = {}) {
  if (!state.ready || state.dead) return;

  const rffEntries = [];
  const artEntries = [];
  const ignored = [];

  for (const entry of entries) {
    const info = classifyAssetFilename(entry.name);
    if (!info) {
      ignored.push(entry.name);
      continue;
    }
    const normalized = {
      name: info.name,
      data: entry.data,
      size: entry.data.byteLength,
      updatedAt: Date.now(),
    };
    if (info.kind === "rff") rffEntries.push(normalized);
    else artEntries.push(normalized);
  }

  if (rffEntries.length === 0 && artEntries.length === 0) {
    if (ignored.length > 0) {
      showError(
        "No supported assets found",
        `Expected BLOOD.RFF or TILES*.ART. Ignored: ${ignored.slice(0, 6).join(", ")}.`
      );
    }
    return;
  }

  clearError();

  // Sort ART files alphabetically before calling b2_load_art.
  artEntries.sort((a, b) => a.name.localeCompare(b.name));

  const loadedEntries = [];
  let rffOk = false;
  for (const entry of rffEntries) {
    if (loadRffBytes(new Uint8Array(entry.data))) {
      rffOk = true;
      loadedEntries.push(entry);
    }
  }

  let artLoaded = 0;
  for (const entry of artEntries) {
    if (loadArtBytes(entry.name, new Uint8Array(entry.data))) {
      artLoaded += 1;
      loadedEntries.push(entry);
    }
  }

  refreshTileMetrics();
  updateAssetUI();
  updateTileUI();

  if (rffOk) {
    const targetMap = state.mapLoaded ? state.mapName : dom.mapName.value.trim() || DEFAULT_MAP;
    loadMap(targetMap);
  } else if (artLoaded > 0 && !state.mapLoaded) {
    // If user dropped ART files first without RFF, switch straight to Tile Viewer.
    setMode("tiles");
  }

  markDirty();

  if (persist && loadedEntries.length > 0) {
    await idbPutFiles(loadedEntries);
  }
}

async function handleFileList(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  try {
    const entries = await Promise.all(
      files.map(async (file) => ({
        name: file.name,
        data: await file.arrayBuffer(),
      }))
    );
    await ingestEntries(entries, { persist: true });
  } catch (err) {
    showError("Failed to read dropped files", err instanceof Error ? err.message : String(err));
  }
}

async function restoreCachedAssets() {
  const rows = await idbGetAllFiles();
  if (rows.length === 0) return;
  await ingestEntries(rows, { persist: false });
}

async function clearCachedAssets() {
  await idbClearFiles();

  state.rffLoaded = false;
  state.rffLumps = 0;
  state.rffError = null;
  state.artFiles.clear();
  state.totalArtTiles = 0;
  state.tileCount = 0;
  state.tileIdx = 0;
  state.mapLoaded = false;
  state.mapName = "";
  state.mapStats = null;
  state.camX = 0;
  state.camY = 0;
  state.zoomQ8 = DEFAULT_ZOOM_Q8;
  state.fpsSmoothed = 0;
  dom.statFps.textContent = "—";
  clearError();

  if (state.exports && !state.dead) {
    closeSession();
    if (!state.dead) {
      try {
        openSession();
        setWasmStatus("ready", "WASM ready");
      } catch (err) {
        if (err instanceof WebAssembly.RuntimeError) {
          markInstanceDead(err);
        } else {
          setWasmStatus("error", "WASM reset failed");
          showError("Failed to reset WASM session", err instanceof Error ? err.message : String(err));
        }
      }
    }
  }

  clearCanvasPlaceholder();
  updateAssetUI();
  updateMapUI();
  updateTileUI();
}

// ---------------------------------------------------------------------------
// Rendering loop
// ---------------------------------------------------------------------------

function presentFramebuffer() {
  // Rebuild Uint8ClampedArray from exports.memory.buffer right before putImageData
  // so memory.grow can never leave a stale detached buffer view.
  const rgba = new Uint8ClampedArray(state.exports.memory.buffer, state.fbPtr, FB_BYTES);
  frameImage.data.set(rgba);
  ctx.putImageData(frameImage, 0, 0);
}

function renderMapFrame() {
  if (!state.mapLoaded) {
    clearCanvasPlaceholder();
    return;
  }
  const rc = callWasm("b2_render_map2d", (e, h) =>
    e.b2_render_map2d(
      h,
      clampI32(state.camX),
      clampI32(state.camY),
      clampI32(state.zoomQ8),
      state.fbPtr,
      FB_BYTES
    )
  );
  if (rc === undefined) return;
  if (rc < 0) {
    showError("Map render failed", `b2_render_map2d returned error code ${rc}.`);
    return;
  }
  presentFramebuffer();
}

function renderTileFrame() {
  if (state.tileCount === 0) {
    clearCanvasPlaceholder();
    return;
  }
  const rc = callWasm("b2_render_tile", (e, h) =>
    e.b2_render_tile(h, state.tileIdx >>> 0, state.tileScale >>> 0, state.fbPtr, FB_BYTES)
  );
  if (rc === undefined) return;
  if (rc < 0) {
    showError("Tile render failed", `b2_render_tile returned error code ${rc}.`);
    return;
  }
  presentFramebuffer();
}

function applyHeldMovement(dtSec) {
  if (state.mode !== "map" || !state.mapLoaded || state.keysHeld.size === 0) return false;
  let dx = 0;
  let dy = 0;
  if (state.keysHeld.has("KeyA") || state.keysHeld.has("ArrowLeft")) dx -= 1;
  if (state.keysHeld.has("KeyD") || state.keysHeld.has("ArrowRight")) dx += 1;
  if (state.keysHeld.has("KeyW") || state.keysHeld.has("ArrowUp")) dy -= 1;
  if (state.keysHeld.has("KeyS") || state.keysHeld.has("ArrowDown")) dy += 1;
  if (dx === 0 && dy === 0) return false;

  const worldUnitsPerPx = ZOOM_DIVISOR / Math.max(1, state.zoomQ8);
  const step = PAN_SPEED_PX_PER_SEC * dtSec * worldUnitsPerPx;
  const len = Math.hypot(dx, dy);
  state.camX = clampCamCoord(state.camX + (dx / len) * step);
  state.camY = clampCamCoord(state.camY + (dy / len) * step);
  return true;
}

function markDirty() {
  state.dirty = true;
  if (!state.rafId && !state.dead) {
    state.lastFrameTime = performance.now();
    state.rafId = requestAnimationFrame(tick);
  }
}

function tick(now) {
  state.rafId = 0;
  if (state.dead) return;

  const dtSec = Math.min(0.1, Math.max(0.001, (now - state.lastFrameTime) / 1000));
  state.lastFrameTime = now;

  const moved = applyHeldMovement(dtSec);
  if (state.dirty || moved) {
    const t0 = performance.now();
    state.dirty = false;

    if (state.ready) {
      if (state.mode === "map") {
        renderMapFrame();
        updateMapUI();
      } else {
        renderTileFrame();
        updateTileUI();
      }
    } else {
      clearCanvasPlaceholder();
    }

    const instFps = 1000 / Math.max(1, moved ? dtSec * 1000 : performance.now() - t0);
    if (moved) {
      state.fpsSmoothed =
        state.fpsSmoothed > 0 ? state.fpsSmoothed * 0.8 + instFps * 0.2 : instFps;
      dom.statFps.textContent = state.fpsSmoothed.toFixed(0);
    } else if (state.mode === "map" && state.mapLoaded) {
      const renderMs = performance.now() - t0;
      dom.statFps.textContent = renderMs < 1 ? "60+" : Math.min(999, Math.round(1000 / renderMs));
    }
  }

  if (state.dirty || (state.mode === "map" && state.mapLoaded && state.keysHeld.size > 0)) {
    state.rafId = requestAnimationFrame(tick);
  }
}

// ---------------------------------------------------------------------------
// Interaction handlers
// ---------------------------------------------------------------------------

function zoomAroundCanvasPoint(factor, canvasX, canvasY) {
  if (!state.mapLoaded) return;
  const oldZoom = state.zoomQ8;
  let newZoom = Math.round(oldZoom * factor);
  if (newZoom === oldZoom) newZoom += factor > 1 ? 1 : -1;
  newZoom = Math.max(MIN_ZOOM_Q8, Math.min(MAX_ZOOM_Q8, newZoom));
  if (newZoom === oldZoom) return;

  const dx = canvasX - FB_WIDTH / 2;
  const dy = canvasY - FB_HEIGHT / 2;
  state.camX = clampCamCoord(state.camX + dx * (ZOOM_DIVISOR / oldZoom - ZOOM_DIVISOR / newZoom));
  state.camY = clampCamCoord(state.camY + dy * (ZOOM_DIVISOR / oldZoom - ZOOM_DIVISOR / newZoom));
  state.zoomQ8 = newZoom;
  updateMapUI();
  markDirty();
}

function stepTile(direction) {
  if (state.tileCount === 0) return;
  if (dom.skipEmpty.checked) {
    const next = findNonEmptyTile(state.tileIdx, direction);
    if (next !== -1) state.tileIdx = next;
  } else {
    state.tileIdx = ((state.tileIdx + direction) % state.tileCount + state.tileCount) % state.tileCount;
  }
  updateTileUI();
  markDirty();
}

function getCanvasPoint(clientX, clientY) {
  const rect = dom.canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return { x: FB_WIDTH / 2, y: FB_HEIGHT / 2 };
  return {
    x: ((clientX - rect.left) / rect.width) * FB_WIDTH,
    y: ((clientY - rect.top) / rect.height) * FB_HEIGHT,
  };
}

function isEditableTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function bindEvents() {
  // Mode tabs
  dom.tabMap.addEventListener("click", () => setMode("map"));
  dom.tabTiles.addEventListener("click", () => setMode("tiles"));

  // Error banner
  dom.errorDismiss.addEventListener("click", clearError);

  // File picker & cache clear
  const openPicker = () => {
    dom.fileInput.value = "";
    dom.fileInput.click();
  };
  dom.overlayPickBtn.addEventListener("click", openPicker);
  dom.pickFilesBtn.addEventListener("click", openPicker);
  dom.fileInput.addEventListener("change", (e) => handleFileList(e.target.files));
  dom.clearCacheBtn.addEventListener("click", clearCachedAssets);

  // Window-wide drag & drop
  const isFileDrag = (e) =>
    e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");

  window.addEventListener("dragenter", (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    state.dragDepth += 1;
    updateDropOverlay();
  });

  window.addEventListener("dragover", (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  });

  window.addEventListener("dragleave", (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    updateDropOverlay();
  });

  window.addEventListener("drop", (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    state.dragDepth = 0;
    updateDropOverlay();
    handleFileList(e.dataTransfer.files);
  });

  // Map form & presets
  dom.mapForm.addEventListener("submit", (e) => {
    e.preventDefault();
    loadMap(dom.mapName.value);
  });

  dom.mapPresets.addEventListener("click", (e) => {
    const btn = e.target.closest(".preset-btn");
    if (!btn || !btn.dataset.map) return;
    loadMap(btn.dataset.map);
  });

  dom.zoomInBtn.addEventListener("click", () => zoomAroundCanvasPoint(1.25, FB_WIDTH / 2, FB_HEIGHT / 2));
  dom.zoomOutBtn.addEventListener("click", () => zoomAroundCanvasPoint(0.8, FB_WIDTH / 2, FB_HEIGHT / 2));
  dom.resetCamBtn.addEventListener("click", resetCamera);

  // Pointer pan & wheel zoom on canvas
  dom.canvas.addEventListener("pointerdown", (e) => {
    if (state.mode !== "map" || !state.mapLoaded || e.button !== 0) return;
    state.dragging = true;
    state.dragPointerId = e.pointerId;
    state.dragLastX = e.clientX;
    state.dragLastY = e.clientY;
    dom.canvas.setPointerCapture(e.pointerId);
    updateDropOverlay();
  });

  dom.canvas.addEventListener("pointermove", (e) => {
    if (!state.dragging || e.pointerId !== state.dragPointerId) return;
    const rect = dom.canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? FB_WIDTH / rect.width : 1;
    const scaleY = rect.height > 0 ? FB_HEIGHT / rect.height : 1;
    const dxPx = (e.clientX - state.dragLastX) * scaleX;
    const dyPx = (e.clientY - state.dragLastY) * scaleY;
    state.dragLastX = e.clientX;
    state.dragLastY = e.clientY;

    const worldPerPx = ZOOM_DIVISOR / Math.max(1, state.zoomQ8);
    state.camX = clampCamCoord(state.camX - dxPx * worldPerPx);
    state.camY = clampCamCoord(state.camY - dyPx * worldPerPx);
    updateMapUI();
    markDirty();
  });

  const endDrag = (e) => {
    if (!state.dragging || (e && e.pointerId !== state.dragPointerId)) return;
    state.dragging = false;
    state.dragPointerId = null;
    updateDropOverlay();
  };
  dom.canvas.addEventListener("pointerup", endDrag);
  dom.canvas.addEventListener("pointercancel", endDrag);

  dom.canvas.addEventListener(
    "wheel",
    (e) => {
      if (state.mode !== "map" || !state.mapLoaded) return;
      e.preventDefault();
      const pt = getCanvasPoint(e.clientX, e.clientY);
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      zoomAroundCanvasPoint(factor, pt.x, pt.y);
    },
    { passive: false }
  );

  // Tile viewer controls
  dom.tilePrevBtn.addEventListener("click", () => stepTile(-1));
  dom.tileNextBtn.addEventListener("click", () => stepTile(1));

  dom.tileIndex.addEventListener("change", () => {
    if (state.tileCount === 0) {
      dom.tileIndex.value = "0";
      return;
    }
    const parsed = Number.parseInt(dom.tileIndex.value, 10);
    if (Number.isFinite(parsed)) {
      state.tileIdx = Math.max(0, Math.min(state.tileCount - 1, parsed));
    }
    updateTileUI();
    markDirty();
  });

  dom.tileScaleGroup.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn || !btn.dataset.scale) return;
    state.tileScale = Number(btn.dataset.scale) || 1;
    updateTileUI();
    markDirty();
  });

  // Keyboard controls
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e.target)) return;

    if (state.mode === "map") {
      if (
        e.code === "KeyW" ||
        e.code === "KeyA" ||
        e.code === "KeyS" ||
        e.code === "KeyD" ||
        e.code === "ArrowUp" ||
        e.code === "ArrowDown" ||
        e.code === "ArrowLeft" ||
        e.code === "ArrowRight"
      ) {
        if (!state.mapLoaded) return;
        e.preventDefault();
        state.keysHeld.add(e.code);
        markDirty();
      } else if (e.key === "+" || e.key === "=") {
        if (!state.mapLoaded) return;
        e.preventDefault();
        zoomAroundCanvasPoint(1.25, FB_WIDTH / 2, FB_HEIGHT / 2);
      } else if (e.key === "-" || e.key === "_") {
        if (!state.mapLoaded) return;
        e.preventDefault();
        zoomAroundCanvasPoint(0.8, FB_WIDTH / 2, FB_HEIGHT / 2);
      } else if (e.code === "KeyR") {
        if (!state.mapLoaded) return;
        e.preventDefault();
        resetCamera();
      }
    } else {
      if (e.code === "ArrowLeft") {
        e.preventDefault();
        stepTile(-1);
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        stepTile(1);
      }
    }
  });

  window.addEventListener("keyup", (e) => {
    state.keysHeld.delete(e.code);
  });

  window.addEventListener("blur", () => {
    state.keysHeld.clear();
  });

  window.addEventListener("pagehide", (e) => {
    if (!e.persisted) closeSession();
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function boot() {
  bindEvents();
  updateAssetUI();
  updateMapUI();
  updateTileUI();
  clearCanvasPlaceholder();

  const ok = await initWasm();
  if (ok) {
    await restoreCachedAssets();
    markDirty();
  }
}

boot();
