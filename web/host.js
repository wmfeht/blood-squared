// blood-squared Phase 2 browser host (zero external dependencies).

import { createGlRenderer } from "./gl_renderer.js";
import { idbClearFiles, idbGetAllFiles, idbPutFiles, isIdbAvailable } from "./idb.js";
import { CTRL_SAFE_PLAY_KEYS, FLY_KEYS, PAN_KEYS, PITCH_LIMIT, PLAY_KEYS, createInputController } from "./input.js";
import { createPlayLoop } from "./play_loop.js";
import { createWasmClient } from "./wasm_client.js";

const WASM_URL = "./blood2.wasm";
const FB_WIDTH = 640;
const FB_HEIGHT = 480;
const DEFAULT_MAP = "E1M1";
const ZOOM_DIVISOR = 4096;
const DEFAULT_ZOOM_Q8 = 256;
const MIN_ZOOM_Q8 = 16;
const MAX_ZOOM_Q8 = 65536;
const PAN_SPEED_PX_PER_SEC = 420;
const FLY_SPEED_GL_PER_SEC = 16;
const EYE_OFFSET_GL = 0.7;
const I32_MIN = -2147483648;
const I32_MAX = 2147483647;

const DOM_IDS = {
  canvas: "screen", glCanvas: "gl-screen", canvasFrame: "canvas-frame", dropOverlay: "drop-overlay",
  overlayPickBtn: "overlay-pick-btn", pickFilesBtn: "pick-files-btn",
  clearCacheBtn: "clear-cache-btn", fileInput: "file-input",
  wasmStatus: "wasm-status", wasmStatusText: "wasm-status-text",
  errorBanner: "error-banner", errorTitle: "error-banner-title",
  errorMessage: "error-banner-message", errorDismiss: "error-dismiss",
  tabPlay: "tab-play", tab3d: "tab-3d", tabMap: "tab-map", tabTiles: "tab-tiles",
  panelPlay: "panel-play", panel3d: "panel-3d", panelMap: "panel-map", panelTiles: "panel-tiles",
  controlHint: "control-hint", stageReadout: "stage-readout", cacheBadge: "cache-badge",
  assetChips: "asset-chips", assetSummary: "asset-summary",
  playMapBadge: "play-map-badge", playResetBtn: "play-reset-btn", playGrantBtn: "play-grant-btn",
  playFps: "play-stat-fps", playHp: "play-stat-hp", playAmmo: "play-stat-ammo",
  playWeapon: "play-stat-weapon", playKeys: "play-stat-keys", playSector: "play-stat-sector",
  playMsg: "play-stat-msg", playAudio: "play-stat-audio",
  playHud: "play-hud", hudHp: "hud-hp", hudAmmo: "hud-ammo", hudWeapon: "hud-weapon",
  hudKeys: "hud-keys", hudSector: "hud-sector", hudMsg: "hud-msg",
  glMapBadge: "gl-map-badge", glResetCamBtn: "gl-reset-cam-btn",
  glResGroup: "gl-res-group", glPalGroup: "gl-pal-group",
  glStatFps: "gl-stat-fps", glStatStack: "gl-stat-stack", glStatPos: "gl-stat-pos",
  glStatAngles: "gl-stat-angles", glStatVerts: "gl-stat-verts", glStatRorSky: "gl-stat-ror-sky",
  glStatAtlas: "gl-stat-atlas", glStatAnims: "gl-stat-anims",
  activeMapBadge: "active-map-badge", mapForm: "map-form", mapName: "map-name",
  mapPresets: "map-presets", zoomOutBtn: "zoom-out-btn", zoomInBtn: "zoom-in-btn",
  zoomReadout: "zoom-readout", resetCamBtn: "reset-cam-btn",
  statSectors: "stat-sectors", statWalls: "stat-walls", statSprites: "stat-sprites",
  statFps: "stat-fps", statStartPos: "stat-start-pos", statStartAng: "stat-start-ang",
  tileSpanBadge: "tile-span-badge", tilePrevBtn: "tile-prev-btn", tileNextBtn: "tile-next-btn",
  tileIndex: "tile-index", skipEmpty: "skip-empty", tileScaleGroup: "tile-scale-group",
  tileDims: "tile-dims", tileTotal: "tile-total",
};
const dom = Object.fromEntries(Object.entries(DOM_IDS).map(([k, id]) => [k, document.getElementById(id)]));
const ctx = dom.canvas.getContext("2d", { alpha: false });
const frameImage = ctx.createImageData(FB_WIDTH, FB_HEIGHT);
let glRenderer = null;
let glInitError = null;

const state = {
  rffLoaded: false, rffLumps: 0, rffError: null,
  artFiles: new Map(), totalArtTiles: 0, tileCount: 0,
  atlasDirty: false, atlasFailed: false, palDirty: false,
  mode: "map", dirty: true, rafId: 0, lastFrameTime: 0, fpsSmoothed: 0, glStartTime: performance.now(),
  mapLoaded: false, mapName: "", mapStats: null,
  camX: 0, camY: 0, zoomQ8: DEFAULT_ZOOM_Q8,
  cam3d: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 },
  camStack: 0,
  dragging: false, dragPointerId: null, dragLastX: 0, dragLastY: 0, dragDepth: 0,
  tileIdx: 0, tileScale: 1,
};

const clampI32 = (v) => (Number.isFinite(v) ? Math.max(I32_MIN, Math.min(I32_MAX, Math.round(v))) | 0 : 0);
const clampCamCoord = (v) => (Number.isFinite(v) ? Math.max(I32_MIN, Math.min(I32_MAX, v)) : 0);
const errText = (err) => (err instanceof Error ? err.message : String(err));
const syncCacheBadge = () => { if (!isIdbAvailable()) dom.cacheBadge.textContent = "No cache"; };
const clearError = () => { dom.errorBanner.hidden = true; };

function setWasmStatus(kind, text) {
  dom.wasmStatus.className = `status-pill is-${kind}`;
  dom.wasmStatusText.textContent = text;
}

function showError(title, message) {
  dom.errorTitle.textContent = title;
  dom.errorMessage.textContent = message;
  dom.errorBanner.hidden = false;
}

function clearCanvasPlaceholder() {
  ctx.fillStyle = "#090809";
  ctx.fillRect(0, 0, FB_WIDTH, FB_HEIGHT);
}

function ensureGlRenderer() {
  if (glRenderer) return glRenderer;
  if (glInitError) return null;
  try {
    glRenderer = createGlRenderer(dom.glCanvas);
    return glRenderer;
  } catch (err) {
    glInitError = errText(err);
    showError("WebGL2 unavailable", glInitError);
    return null;
  }
}

const input = createInputController(dom.glCanvas, {
  getMode: () => state.mode,
  onFreeCamLook(dYaw, dPitch) {
    state.cam3d.yaw += dYaw;
    state.cam3d.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, state.cam3d.pitch + dPitch));
  },
});

const wasm = createWasmClient(WASM_URL, FB_WIDTH, FB_HEIGHT, {
  onError: showError,
  onTrap(err) {
    playLoop.stop();
    input.clearAll();
    if (state.rafId) cancelAnimationFrame(state.rafId);
    state.rafId = 0;
    setWasmStatus("error", "WASM trapped");
    showError("WASM runtime trap", `${errText(err)}. The instance has been halted — reload the page to restart.`);
    updateDropOverlay();
  },
});

const playLoop = createPlayLoop({
  wasm,
  input,
  getRenderer: () => glRenderer,
  onError: showError,
  dom,
});

function updateDropOverlay() {
  const isGlMode = state.mode === "3d" || state.mode === "play";
  const show = state.dragDepth > 0 || !(state.rffLoaded || state.artFiles.size > 0);
  dom.dropOverlay.classList.toggle("is-hidden", !show);
  dom.canvasFrame.classList.toggle("is-dragover", state.dragDepth > 0);
  dom.canvasFrame.classList.toggle("is-map-ready", state.mode === "map" && state.mapLoaded && !wasm.isDead());
  dom.canvasFrame.classList.toggle("is-3d-ready", isGlMode && Boolean(glRenderer?.isSceneReady()) && !wasm.isDead());
  dom.canvasFrame.classList.toggle("is-dragging", state.dragging);
}

function makeChip(stateClass, text, title = "") {
  const chip = document.createElement("span");
  chip.className = `chip ${stateClass}`;
  chip.textContent = text;
  if (title) chip.title = title;
  return chip;
}

function updateAssetUI() {
  const chips = [
    state.rffLoaded
      ? makeChip("is-loaded", `BLOOD.RFF (${state.rffLumps})`)
      : state.rffError
        ? makeChip("is-error", "BLOOD.RFF (err)", state.rffError)
        : makeChip("is-missing", "BLOOD.RFF"),
  ];
  const sortedArtNames = Array.from(state.artFiles.keys()).sort((a, b) => a.localeCompare(b));
  if (sortedArtNames.length === 0) {
    chips.push(makeChip("is-missing", "TILES*.ART (0)"));
  } else {
    for (const name of sortedArtNames) {
      const info = state.artFiles.get(name);
      chips.push(
        info.error
          ? makeChip("is-error", `${name} (err)`, info.error)
          : makeChip("is-loaded", name.replace(/^TILES/i, "T").replace(/\.ART$/i, ""), `${name} — ${info.tiles} tile(s)`)
      );
    }
  }
  dom.assetChips.replaceChildren(...chips);

  const parts = [];
  if (state.rffLoaded) parts.push(`BLOOD.RFF ready (${state.rffLumps} lumps)`);
  if (sortedArtNames.length > 0) {
    const okCount = sortedArtNames.filter((n) => !state.artFiles.get(n).error).length;
    parts.push(`${okCount} ART file${okCount === 1 ? "" : "s"} (${state.totalArtTiles} tiles loaded)`);
  }
  dom.assetSummary.textContent = parts.length > 0 ? parts.join(" · ") : "No files loaded yet. Drop files anywhere on the window.";
  updateDropOverlay();
}

function updateMapUI() {
  const pxPerUnit = state.zoomQ8 / ZOOM_DIVISOR;
  dom.zoomReadout.textContent = `${pxPerUnit.toFixed(pxPerUnit >= 1 ? 2 : 3)} px/u`;
  dom.zoomReadout.title = `zoom_q8 = ${state.zoomQ8} (${pxPerUnit.toFixed(4)} px/unit)`;
  dom.activeMapBadge.textContent = state.mapLoaded ? state.mapName : "—";
  for (const btn of dom.mapPresets.querySelectorAll(".preset-btn")) {
    btn.classList.toggle("is-active", state.mapLoaded && btn.dataset.map === state.mapName);
  }
  const s = state.mapStats;
  const deg = s ? ((((s.startAng % 2048) + 2048) % 2048) * 360) / 2048 : 0;
  const statText = s
    ? [s.numSectors.toLocaleString(), s.numWalls.toLocaleString(), s.numSprites.toLocaleString(), `${s.startX}, ${s.startY}, ${s.startZ}`, `${s.startAng} (${deg.toFixed(1)}°)`]
    : ["—", "—", "—", "—", "—"];
  [dom.statSectors, dom.statWalls, dom.statSprites, dom.statStartPos, dom.statStartAng].forEach((el, i) => { el.textContent = statText[i]; });
  if (state.mode === "map") {
    dom.stageReadout.textContent = state.mapLoaded
      ? `${state.mapName} · cam (${clampI32(state.camX)}, ${clampI32(state.camY)}) · q8=${state.zoomQ8}`
      : `${FB_WIDTH}×${FB_HEIGHT}`;
  }
  updateDropOverlay();
}

function update3dUI() {
  dom.glMapBadge.textContent = state.mapLoaded ? state.mapName : "—";
  dom.playMapBadge.textContent = state.mapLoaded ? state.mapName : "—";
  const c = state.cam3d;
  const yawDeg = (((c.yaw * 180) / Math.PI) % 360 + 360) % 360;
  const pitchDeg = (c.pitch * 180) / Math.PI;
  dom.glStatStack.textContent = String(state.camStack);
  dom.glStatPos.textContent = `${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}`;
  dom.glStatAngles.textContent = `${yawDeg.toFixed(1)}° / ${pitchDeg.toFixed(1)}°`;
  const info = glRenderer?.getInfo();
  if (info?.sceneStats) {
    const ss = info.sceneStats;
    dom.glStatVerts.textContent = `${ss.opaqueVerts.toLocaleString()} / ${ss.transVerts.toLocaleString()}`;
    dom.glStatRorSky.textContent = `${ss.rorLinkCount} / ${ss.skyVerts.toLocaleString()}`;
    dom.glStatAtlas.textContent = `${info.atlasLayers} (${info.packedTileCount.toLocaleString()})`;
    dom.glStatAnims.textContent = String(info.animTileCount);
  } else {
    dom.glStatVerts.textContent = "—";
    dom.glStatRorSky.textContent = "—";
    dom.glStatAtlas.textContent = "—";
    dom.glStatAnims.textContent = "—";
  }
  const activePal = glRenderer?.getPal() ?? 0;
  for (const btn of dom.glPalGroup.querySelectorAll(".preset-btn")) {
    btn.classList.toggle("is-active", Number(btn.dataset.pal) === activePal);
  }
  const isNative = Boolean(glRenderer?.isNativeRes());
  dom.glCanvas.classList.toggle("is-native", isNative);
  for (const btn of dom.glResGroup.querySelectorAll(".seg-btn")) {
    btn.classList.toggle("is-active", (btn.dataset.res === "native") === isNative);
  }
  if (state.mode === "3d") {
    const resLabel = isNative ? `${dom.glCanvas.width}×${dom.glCanvas.height}` : `${FB_WIDTH}×${FB_HEIGHT}`;
    dom.stageReadout.textContent = state.mapLoaded
      ? `${state.mapName} · stack ${state.camStack} · ${resLabel}`
      : resLabel;
  } else if (state.mode === "play") {
    const hud = playLoop.getLastHud();
    dom.stageReadout.textContent = state.mapLoaded && hud
      ? `${state.mapName} · PLAY · sec ${hud.curSector} · 30 Hz`
      : "Play E1M1";
  }
  updateDropOverlay();
}

function updateTileUI() {
  const count = state.tileCount;
  dom.tileSpanBadge.textContent = `${count} tile${count === 1 ? "" : "s"}`;
  dom.tileTotal.textContent = count.toLocaleString();
  dom.tileIndex.max = String(Math.max(0, count - 1));
  dom.tileIndex.value = String(state.tileIdx);
  const dims = wasm.isReady() && count > 0 ? wasm.tileDims(state.tileIdx) : null;
  const dimsText = wasm.isReady() && count > 0 ? (dims ? `${dims.width} × ${dims.height}` : "empty") : "—";
  dom.tileDims.textContent = dimsText;
  for (const btn of dom.tileScaleGroup.querySelectorAll(".seg-btn")) {
    btn.classList.toggle("is-active", Number(btn.dataset.scale) === state.tileScale);
  }
  if (state.mode === "tiles") {
    dom.stageReadout.textContent = count > 0 ? `Tile #${state.tileIdx} · ${dimsText} · ${state.tileScale}x` : `${FB_WIDTH}×${FB_HEIGHT}`;
  }
}

function findNonEmptyTile(startIdx, direction) {
  const count = state.tileCount;
  for (let step = 1; step <= count; step++) {
    const idx = (((startIdx + direction * step) % count) + count) % count;
    if (wasm.tileDims(idx)) return idx;
  }
  return -1;
}

function syncGlResources(forceScene) {
  if (!wasm.isReady() || (!state.mapLoaded && !state.atlasDirty && !state.palDirty)) return;
  const glr = ensureGlRenderer();
  if (!glr) return;
  if (state.palDirty) {
    glr.uploadPalettes(wasm);
    state.palDirty = false;
  }
  if (state.atlasDirty && state.tileCount > 0) {
    try {
      glr.buildAtlas(wasm);
      state.atlasDirty = false;
      state.atlasFailed = false;
    } catch (err) {
      state.atlasDirty = false;
      state.atlasFailed = true;
      glr.clearScene();
      showError("Tile atlas build failed", errText(err));
      update3dUI();
      return;
    }
  }
  if (forceScene && state.mapLoaded && !state.atlasFailed) {
    const rc = glr.uploadScene(wasm);
    if (rc < 0) {
      showError("3D scene build failed", `b2_scene_build returned error code ${rc}.`);
    } else {
      resetCamera3d();
    }
  }
  update3dUI();
}

function resetCamera3d() {
  const s = state.mapStats;
  if (s) {
    state.cam3d = {
      x: s.startX / 64.0,
      y: -s.startZ / 1024.0 + EYE_OFFSET_GL,
      z: s.startY / 64.0,
      yaw: (s.startAng * Math.PI * 2) / 2048 + Math.PI * 0.5,
      pitch: 0,
    };
  } else {
    state.cam3d = { x: 0, y: 0.7, z: 0, yaw: 0, pitch: 0 };
  }
  const st = wasm.cameraStack(-1);
  state.camStack = st >= 0 ? st : 0;
  update3dUI();
  markDirty();
}

function setMode(nextMode) {
  if (nextMode !== "play" && nextMode !== "3d" && nextMode !== "map" && nextMode !== "tiles") return;
  if ((state.mode === "3d" || state.mode === "play") && nextMode !== "3d" && nextMode !== "play") {
    input.exitLock();
  }
  if (state.mode === "play" && nextMode !== "play") {
    playLoop.stop();
  }
  state.mode = nextMode;
  input.clearAll();
  const isPlay = nextMode === "play";
  const is3d = nextMode === "3d";
  const isMap = nextMode === "map";
  const isTiles = nextMode === "tiles";

  dom.tabPlay.classList.toggle("is-active", isPlay);
  dom.tabPlay.setAttribute("aria-selected", String(isPlay));
  dom.tab3d.classList.toggle("is-active", is3d);
  dom.tab3d.setAttribute("aria-selected", String(is3d));
  dom.tabMap.classList.toggle("is-active", isMap);
  dom.tabMap.setAttribute("aria-selected", String(isMap));
  dom.tabTiles.classList.toggle("is-active", isTiles);
  dom.tabTiles.setAttribute("aria-selected", String(isTiles));

  dom.panelPlay.hidden = !isPlay;
  dom.panel3d.hidden = !is3d;
  dom.panelMap.hidden = !isMap;
  dom.panelTiles.hidden = !isTiles;
  dom.canvas.hidden = is3d || isPlay;
  dom.glCanvas.hidden = !(is3d || isPlay);
  dom.playHud.hidden = !isPlay;

  if (isPlay) {
    dom.controlHint.textContent = "Click for Pointer Lock · WASD move · LMB/RMB fire · E use · Space jump · C crouch · 1-3 weapons · G grant · R reset";
    syncGlResources(!glRenderer?.isSceneReady());
    if (state.mapLoaded && state.rffLoaded && glRenderer?.isSceneReady()) {
      playLoop.startSession();
    } else {
      playLoop.renderHud();
    }
    update3dUI();
  } else if (is3d) {
    dom.controlHint.textContent = "Click canvas for Pointer Lock (or drag) · WASD/Arrows move · Space/Shift fly · R reset";
    syncGlResources(!glRenderer?.isSceneReady());
    update3dUI();
  } else if (isMap) {
    dom.controlHint.textContent = "Drag to pan · Scroll to zoom · WASD / Arrows · +/− zoom · R reset camera";
    updateMapUI();
  } else {
    dom.controlHint.textContent = "Left / Right arrows to browse tiles · Enter tile index · Toggle Skip empty";
    if (state.tileCount > 0 && dom.skipEmpty.checked && !wasm.tileDims(state.tileIdx)) {
      const first = findNonEmptyTile(state.tileIdx, 1);
      if (first !== -1) state.tileIdx = first;
    }
    updateTileUI();
  }
  markDirty();
}

function setAssetStatus(kind, name, ok, count, error) {
  if (kind === "rff") {
    Object.assign(state, { rffLoaded: ok, rffLumps: ok ? count : 0, rffError: ok ? null : error });
  } else {
    state.artFiles.set(name, { tiles: ok ? count : 0, error: ok ? null : error });
  }
}

function loadAsset(kind, name, u8) {
  if (!wasm.isReady()) return false;
  try {
    const rc = kind === "rff" ? wasm.loadRff(u8) : wasm.loadArt(u8);
    if (rc === undefined) return false;
    if (rc < 0) {
      setAssetStatus(kind, name, false, 0, `Error code ${rc}`);
      showError(`Failed to load ${name}`, `b2_load_${kind} returned error code ${rc}.`);
      return false;
    }
    setAssetStatus(kind, name, true, rc, null);
    playLoop.stop();
    if (kind === "rff") {
      state.palDirty = true;
      state.mapLoaded = false;
      state.mapName = "";
      state.mapStats = null;
      glRenderer?.clearScene();
    } else {
      state.atlasDirty = true;
      state.atlasFailed = false;
    }
    return true;
  } catch (err) {
    const msg = errText(err);
    setAssetStatus(kind, name, false, 0, msg);
    showError(`Failed to load ${name}`, msg);
    return false;
  }
}

function refreshTileMetrics() {
  let total = 0;
  for (const info of state.artFiles.values()) if (!info.error) total += info.tiles;
  state.totalArtTiles = total;
  state.tileCount = wasm.tileCount() ?? 0;
  state.tileIdx = state.tileCount === 0 ? 0 : Math.max(0, Math.min(state.tileCount - 1, state.tileIdx));
  if (state.tileCount > 0 && dom.skipEmpty.checked && !wasm.tileDims(state.tileIdx)) {
    const first = findNonEmptyTile(state.tileIdx, 1);
    if (first !== -1) state.tileIdx = first;
  }
}

function loadMap(rawName) {
  const name = rawName.trim().toUpperCase();
  if (!name) return false;
  dom.mapName.value = name;
  if (!wasm.isReady()) return false;
  if (!state.rffLoaded) {
    showError("BLOOD.RFF not loaded", "Drop BLOOD.RFF before loading a map.");
    return false;
  }
  try {
    const rc = wasm.loadMap(name);
    if (rc === undefined) return false;
    if (rc < 0) {
      showError(`Could not load map "${name}"`, `b2_load_map returned error code ${rc}.`);
      return false;
    }
    clearError();
    playLoop.stop();
    Object.assign(state, { mapLoaded: true, mapName: name, mapStats: wasm.mapStats() });
    glRenderer?.clearScene();
    resetCamera();
    if (state.tileCount > 0 && !glInitError) {
      syncGlResources(true);
      if (state.mode === "play" && glRenderer?.isSceneReady()) {
        playLoop.startSession();
      } else if (state.mode !== "3d" && state.mode !== "play" && glRenderer?.isSceneReady()) {
        setMode("3d");
      }
    }
    return true;
  } catch (err) {
    showError(`Could not load map "${name}"`, errText(err));
    return false;
  }
}

function resetCamera() {
  Object.assign(state, {
    camX: state.mapStats ? clampI32(state.mapStats.startX) : 0,
    camY: state.mapStats ? clampI32(state.mapStats.startY) : 0,
    zoomQ8: DEFAULT_ZOOM_Q8,
  });
  updateMapUI();
  markDirty();
}

async function ingestEntries(entries, { persist = true } = {}) {
  if (!wasm.isReady()) return;
  const rffEntries = [];
  const artEntries = [];
  const ignored = [];
  for (const entry of entries) {
    const upper = entry.name.toUpperCase();
    const isRff = upper === "BLOOD.RFF";
    if (!isRff && !/^TILES.*\.ART$/.test(upper)) {
      ignored.push(entry.name);
      continue;
    }
    (isRff ? rffEntries : artEntries).push({ name: upper, data: entry.data, size: entry.data.byteLength, updatedAt: Date.now() });
  }
  if (rffEntries.length === 0 && artEntries.length === 0) {
    if (ignored.length > 0) showError("No supported assets found", `Expected BLOOD.RFF or TILES*.ART. Ignored: ${ignored.slice(0, 6).join(", ")}.`);
    return;
  }

  clearError();
  const prevMapName = state.mapLoaded ? state.mapName : "";
  artEntries.sort((a, b) => a.name.localeCompare(b.name));
  const loadGroup = (kind, list) => list.filter((e) => loadAsset(kind, e.name, new Uint8Array(e.data)));
  const loadedRff = loadGroup("rff", rffEntries);
  const loadedArt = loadGroup("art", artEntries);
  const loadedEntries = [...loadedRff, ...loadedArt];

  refreshTileMetrics();
  updateAssetUI();
  updateTileUI();
  if (loadedRff.length > 0) {
    loadMap(prevMapName || dom.mapName.value.trim() || DEFAULT_MAP);
    updateMapUI();
    update3dUI();
  } else if (loadedArt.length > 0 && state.mapLoaded && !glInitError) {
    syncGlResources(true);
    if (state.mode === "play" && glRenderer?.isSceneReady()) playLoop.startSession();
    else if (state.mode !== "3d" && state.mode !== "play" && glRenderer?.isSceneReady()) setMode("3d");
  } else if (loadedArt.length > 0 && !state.mapLoaded) {
    setMode("tiles");
  }
  markDirty();

  if (persist && loadedEntries.length > 0) {
    await idbPutFiles(loadedEntries);
    syncCacheBadge();
  }
}

async function handleFileList(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  try {
    const entries = await Promise.all(files.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() })));
    await ingestEntries(entries, { persist: true });
  } catch (err) {
    showError("Failed to read dropped files", errText(err));
  }
}

async function restoreCachedAssets() {
  const rows = await idbGetAllFiles();
  syncCacheBadge();
  if (rows.length > 0) await ingestEntries(rows, { persist: false });
}

async function clearCachedAssets() {
  await idbClearFiles();
  playLoop.stop();
  input.clearAll();
  state.artFiles.clear();
  glRenderer?.clearScene();
  Object.assign(state, {
    rffLoaded: false, rffLumps: 0, rffError: null, totalArtTiles: 0, tileCount: 0,
    atlasDirty: false, atlasFailed: false, palDirty: false, tileIdx: 0, mapLoaded: false, mapName: "",
    mapStats: null, camX: 0, camY: 0, zoomQ8: DEFAULT_ZOOM_Q8, fpsSmoothed: 0,
  });
  dom.statFps.textContent = "—";
  dom.glStatFps.textContent = "—";
  dom.playFps.textContent = "—";
  clearError();
  if (!wasm.isDead()) {
    try {
      wasm.reset();
      if (wasm.isReady()) setWasmStatus("ready", "WASM ready");
    } catch (err) {
      if (!wasm.isDead()) {
        setWasmStatus("error", "WASM reset failed");
        showError("Failed to reset WASM session", errText(err));
      }
    }
  }
  clearCanvasPlaceholder();
  updateAssetUI();
  updateMapUI();
  updateTileUI();
  update3dUI();
  playLoop.renderHud();
}

function presentFrame(rc, title, fnName) {
  if (rc === undefined) return;
  if (rc < 0) showError(title, `${fnName} returned error code ${rc}.`);
  else ctx.putImageData(frameImage, 0, 0);
}

function applyHeldMovement(dtSec) {
  if (state.mode !== "map" || !state.mapLoaded || input.keysHeld.size === 0) return false;
  const k = input.keysHeld;
  const dx = (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0);
  const dy = (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0) - (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0);
  if (dx === 0 && dy === 0) return false;
  const step = (PAN_SPEED_PX_PER_SEC * dtSec * (ZOOM_DIVISOR / Math.max(1, state.zoomQ8))) / Math.hypot(dx, dy);
  state.camX = clampCamCoord(state.camX + dx * step);
  state.camY = clampCamCoord(state.camY + dy * step);
  return true;
}

function applyHeldFlyMovement(dtSec) {
  if (state.mode !== "3d" || input.keysHeld.size === 0) return;
  const k = input.keysHeld;
  const fwd = (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0) - (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0);
  const strafe = (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0);
  const vert = (k.has("Space") || k.has("KeyE") ? 1 : 0) - (k.has("ShiftLeft") || k.has("ShiftRight") || k.has("KeyQ") ? 1 : 0);
  if (fwd === 0 && strafe === 0 && vert === 0) return;
  const speed = FLY_SPEED_GL_PER_SEC * dtSec;
  const sy = Math.sin(state.cam3d.yaw);
  const cy = Math.cos(state.cam3d.yaw);
  state.cam3d.x += (sy * fwd + cy * strafe) * speed;
  state.cam3d.z += (-cy * fwd + sy * strafe) * speed;
  state.cam3d.y += vert * speed;
}

function markDirty() {
  state.dirty = true;
  if (!state.rafId && !wasm.isDead()) {
    state.lastFrameTime = performance.now();
    state.rafId = requestAnimationFrame(tick);
  }
}

function tick(now) {
  state.rafId = 0;
  if (wasm.isDead()) return;
  const dtSec = Math.min(0.1, Math.max(0.001, (now - state.lastFrameTime) / 1000));
  state.lastFrameTime = now;

  if (state.mode === "play") {
    playLoop.frame(dtSec);
    if (playLoop.isActive()) {
      const instFps = 1 / dtSec;
      state.fpsSmoothed = state.fpsSmoothed > 0 ? state.fpsSmoothed * 0.88 + instFps * 0.12 : instFps;
      dom.playFps.textContent = state.fpsSmoothed.toFixed(0);
    }
    update3dUI();
    state.rafId = requestAnimationFrame(tick);
    return;
  }

  if (state.mode === "3d") {
    applyHeldFlyMovement(dtSec);
    if (glRenderer?.isSceneReady()) {
      const timeSec = (now - state.glStartTime) / 1000;
      glRenderer.render(wasm, state.cam3d, state.camStack, timeSec);
      const instFps = 1 / dtSec;
      state.fpsSmoothed = state.fpsSmoothed > 0 ? state.fpsSmoothed * 0.88 + instFps * 0.12 : instFps;
      dom.glStatFps.textContent = state.fpsSmoothed.toFixed(0);
    }
    update3dUI();
    state.rafId = requestAnimationFrame(tick);
    return;
  }

  const moved = applyHeldMovement(dtSec);
  if (state.dirty || moved) {
    const t0 = performance.now();
    state.dirty = false;
    if (!wasm.isReady()) clearCanvasPlaceholder();
    else if (state.mode === "map") {
      if (state.mapLoaded) {
        presentFrame(wasm.renderMap2d(clampI32(state.camX), clampI32(state.camY), clampI32(state.zoomQ8), frameImage.data), "Map render failed", "b2_render_map2d");
      } else clearCanvasPlaceholder();
      updateMapUI();
    } else {
      if (state.tileCount > 0) {
        presentFrame(wasm.renderTile(state.tileIdx, state.tileScale, frameImage.data), "Tile render failed", "b2_render_tile");
      } else clearCanvasPlaceholder();
      updateTileUI();
    }
    const instFps = 1000 / Math.max(1, moved ? dtSec * 1000 : performance.now() - t0);
    if (moved) {
      state.fpsSmoothed = state.fpsSmoothed > 0 ? state.fpsSmoothed * 0.8 + instFps * 0.2 : instFps;
      dom.statFps.textContent = state.fpsSmoothed.toFixed(0);
    } else if (state.mode === "map" && state.mapLoaded) {
      const renderMs = performance.now() - t0;
      dom.statFps.textContent = renderMs < 1 ? "60+" : Math.min(999, Math.round(1000 / renderMs));
    }
  }
  if (state.dirty || (state.mode === "map" && state.mapLoaded && input.keysHeld.size > 0)) {
    state.rafId = requestAnimationFrame(tick);
  }
}

function zoomAroundCanvasPoint(factor, canvasX, canvasY) {
  if (!state.mapLoaded) return;
  const oldZoom = state.zoomQ8;
  let newZoom = Math.round(oldZoom * factor);
  if (newZoom === oldZoom) newZoom += factor > 1 ? 1 : -1;
  newZoom = Math.max(MIN_ZOOM_Q8, Math.min(MAX_ZOOM_Q8, newZoom));
  if (newZoom === oldZoom) return;
  const invDelta = ZOOM_DIVISOR / oldZoom - ZOOM_DIVISOR / newZoom;
  state.camX = clampCamCoord(state.camX + (canvasX - FB_WIDTH / 2) * invDelta);
  state.camY = clampCamCoord(state.camY + (canvasY - FB_HEIGHT / 2) * invDelta);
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
    state.tileIdx = (((state.tileIdx + direction) % state.tileCount) + state.tileCount) % state.tileCount;
  }
  updateTileUI();
  markDirty();
}

function getCanvasPoint(clientX, clientY) {
  const rect = dom.canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return { x: FB_WIDTH / 2, y: FB_HEIGHT / 2 };
  return { x: ((clientX - rect.left) / rect.width) * FB_WIDTH, y: ((clientY - rect.top) / rect.height) * FB_HEIGHT };
}

function isEditableTarget(target) {
  return target instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);
}

function bindEvents() {
  const openPicker = () => { dom.fileInput.value = ""; dom.fileInput.click(); };
  dom.tabPlay.addEventListener("click", () => setMode("play"));
  dom.tab3d.addEventListener("click", () => setMode("3d"));
  dom.tabMap.addEventListener("click", () => setMode("map"));
  dom.tabTiles.addEventListener("click", () => setMode("tiles"));
  dom.errorDismiss.addEventListener("click", clearError);
  dom.overlayPickBtn.addEventListener("click", openPicker);
  dom.pickFilesBtn.addEventListener("click", openPicker);
  dom.fileInput.addEventListener("change", (e) => handleFileList(e.target.files));
  dom.clearCacheBtn.addEventListener("click", clearCachedAssets);
  dom.playResetBtn.addEventListener("click", () => input.queueReset());
  dom.playGrantBtn.addEventListener("click", () => input.queueGrantWeapons());

  const isFileDrag = (e) => Boolean(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files"));
  const onDrag = (delta, cb) => (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    if (cb) cb(e);
    if (delta !== null) {
      state.dragDepth = delta === 0 ? 0 : Math.max(0, state.dragDepth + delta);
      updateDropOverlay();
    }
  };
  window.addEventListener("dragenter", onDrag(1));
  window.addEventListener("dragover", onDrag(null, (e) => { if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"; }));
  window.addEventListener("dragleave", onDrag(-1));
  window.addEventListener("drop", onDrag(0, (e) => handleFileList(e.dataTransfer.files)));

  dom.mapForm.addEventListener("submit", (e) => { e.preventDefault(); loadMap(dom.mapName.value); });
  dom.mapPresets.addEventListener("click", (e) => { const btn = e.target.closest(".preset-btn"); if (btn?.dataset.map) loadMap(btn.dataset.map); });
  dom.zoomInBtn.addEventListener("click", () => zoomAroundCanvasPoint(1.25, FB_WIDTH / 2, FB_HEIGHT / 2));
  dom.zoomOutBtn.addEventListener("click", () => zoomAroundCanvasPoint(0.8, FB_WIDTH / 2, FB_HEIGHT / 2));
  dom.resetCamBtn.addEventListener("click", resetCamera);

  dom.glResetCamBtn.addEventListener("click", resetCamera3d);
  dom.glPalGroup.addEventListener("click", (e) => {
    const btn = e.target.closest(".preset-btn");
    if (!btn || btn.dataset.pal === undefined) return;
    ensureGlRenderer()?.setPal(Number(btn.dataset.pal) || 0);
    update3dUI();
  });
  dom.glResGroup.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn?.dataset.res) return;
    ensureGlRenderer()?.setNativeRes(btn.dataset.res === "native");
    update3dUI();
  });

  input.bindPointerEvents();

  dom.canvas.addEventListener("pointerdown", (e) => {
    if (state.mode !== "map" || !state.mapLoaded || e.button !== 0) return;
    Object.assign(state, { dragging: true, dragPointerId: e.pointerId, dragLastX: e.clientX, dragLastY: e.clientY });
    dom.canvas.setPointerCapture(e.pointerId);
    updateDropOverlay();
  });
  dom.canvas.addEventListener("pointermove", (e) => {
    if (!state.dragging || e.pointerId !== state.dragPointerId) return;
    const rect = dom.canvas.getBoundingClientRect();
    const worldPerPx = ZOOM_DIVISOR / Math.max(1, state.zoomQ8);
    state.camX = clampCamCoord(state.camX - (e.clientX - state.dragLastX) * (rect.width > 0 ? FB_WIDTH / rect.width : 1) * worldPerPx);
    state.camY = clampCamCoord(state.camY - (e.clientY - state.dragLastY) * (rect.height > 0 ? FB_HEIGHT / rect.height : 1) * worldPerPx);
    state.dragLastX = e.clientX;
    state.dragLastY = e.clientY;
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
  dom.canvas.addEventListener("wheel", (e) => {
    if (state.mode !== "map" || !state.mapLoaded) return;
    e.preventDefault();
    const pt = getCanvasPoint(e.clientX, e.clientY);
    zoomAroundCanvasPoint(e.deltaY < 0 ? 1.18 : 1 / 1.18, pt.x, pt.y);
  }, { passive: false });

  dom.tilePrevBtn.addEventListener("click", () => stepTile(-1));
  dom.tileNextBtn.addEventListener("click", () => stepTile(1));
  dom.tileIndex.addEventListener("change", () => {
    const parsed = Number.parseInt(dom.tileIndex.value, 10);
    if (state.tileCount === 0) dom.tileIndex.value = "0";
    else if (Number.isFinite(parsed)) state.tileIdx = Math.max(0, Math.min(state.tileCount - 1, parsed));
    updateTileUI();
    markDirty();
  });
  dom.tileScaleGroup.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn?.dataset.scale) return;
    state.tileScale = Number(btn.dataset.scale) || 1;
    updateTileUI();
    markDirty();
  });

  window.addEventListener("keydown", (e) => {
    if (e.metaKey || e.altKey || isEditableTarget(e.target)) return;
    if (state.mode === "play") {
      const isCtrlKey = e.code === "ControlLeft" || e.code === "ControlRight";
      const allowWithCtrl = isCtrlKey || (document.pointerLockElement === dom.glCanvas && CTRL_SAFE_PLAY_KEYS.has(e.code));
      if ((!e.ctrlKey || allowWithCtrl) && PLAY_KEYS.has(e.code)) {
        e.preventDefault();
        input.handlePlayKeyDown(e.code, e.repeat);
      }
      return;
    }
    if (e.ctrlKey) return;
    if (state.mode === "3d") {
      if (FLY_KEYS.has(e.code)) {
        e.preventDefault();
        input.keysHeld.add(e.code);
      } else if (e.code === "KeyR") {
        e.preventDefault();
        resetCamera3d();
      }
      return;
    }
    if (state.mode !== "map") {
      if (e.code === "ArrowLeft" || e.code === "ArrowRight") {
        e.preventDefault();
        stepTile(e.code === "ArrowLeft" ? -1 : 1);
      }
      return;
    }
    if (!state.mapLoaded) return;
    if (PAN_KEYS.has(e.code)) {
      e.preventDefault();
      input.keysHeld.add(e.code);
      markDirty();
    } else if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "_") {
      e.preventDefault();
      zoomAroundCanvasPoint(e.key === "+" || e.key === "=" ? 1.25 : 0.8, FB_WIDTH / 2, FB_HEIGHT / 2);
    } else if (e.code === "KeyR") {
      e.preventDefault();
      resetCamera();
    }
  });
  window.addEventListener("keyup", (e) => input.keysHeld.delete(e.code));
  window.addEventListener("blur", () => input.clearAll());
  window.addEventListener("pagehide", (e) => {
    if (!e.persisted) {
      playLoop.stop();
      input.dispose();
      glRenderer?.dispose();
      glRenderer = null;
      wasm.close();
    }
  });
}

async function boot() {
  bindEvents();
  updateAssetUI();
  updateMapUI();
  updateTileUI();
  update3dUI();
  playLoop.renderHud();
  clearCanvasPlaceholder();
  setWasmStatus("loading", "Loading WASM…");
  try {
    await wasm.init();
    setWasmStatus("ready", "WASM ready");
    clearError();
  } catch (err) {
    if (!wasm.isDead()) {
      setWasmStatus("error", "WASM unavailable");
      showError("Failed to initialize blood2.wasm", errText(err));
    }
    return;
  }
  await restoreCachedAssets();
  markDirty();
}

boot();
