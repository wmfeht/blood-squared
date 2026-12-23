// Asset ingestion, classification, and IndexedDB persistence for RFF/ART/SOUNDS/OGG files.

import { idbClearFiles, idbGetAllFiles, idbPutFiles, isIdbAvailable } from "./idb.js";

const OGG_RE = /^BLOOD0[2-9]\.OGG$/;
const ART_RE = /^TILES.*\.ART$/;

export function createAssetLoader({
  wasm,
  audio,
  state,
  dom,
  getRenderer,
  playLoop,
  clearError,
  showError,
  errText,
  onAfterChange,
  onLoadMap,
  onSetMode,
  onResetState,
  defaultMap,
}) {
  function syncCacheBadge() {
    if (!isIdbAvailable()) dom.cacheBadge.textContent = "No cache";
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
      state.soundsLoaded
        ? makeChip("is-loaded", `SOUNDS.RFF (${state.soundsLumps})`)
        : state.soundsError
          ? makeChip("is-error", "SOUNDS.RFF (err)", state.soundsError)
          : makeChip("is-missing", "SOUNDS.RFF"),
    ];
    if (state.surfaceLoaded) chips.push(makeChip("is-loaded", "SURFACE.DAT"));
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
    const tracks = audio ? audio.getTrackNames() : [];
    if (tracks.length > 0) {
      chips.push(makeChip("is-loaded", `MUSIC (${tracks.length} ogg)`, tracks.join(", ")));
    }
    dom.assetChips.replaceChildren(...chips);

    const parts = [];
    if (state.rffLoaded) parts.push(`BLOOD.RFF (${state.rffLumps})`);
    if (state.soundsLoaded) parts.push(`SOUNDS.RFF (${state.soundsLumps})`);
    if (sortedArtNames.length > 0) {
      const okCount = sortedArtNames.filter((n) => !state.artFiles.get(n).error).length;
      parts.push(`${okCount} ART (${state.totalArtTiles} tiles)`);
    }
    if (tracks.length > 0) parts.push(`${tracks.length} OGG track${tracks.length === 1 ? "" : "s"}`);
    dom.assetSummary.textContent = parts.length > 0
      ? parts.join(" · ")
      : "No files loaded yet. Drop files anywhere on the window.";
  }

  function syncMusicTrackSelect() {
    if (!dom.musicTrackSelect || !audio) return;
    const tracks = audio.getTrackNames();
    const sel = audio.getSelectedTrack();
    const opts = [];
    if (tracks.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "No .ogg loaded";
      opts.push(opt);
      dom.musicTrackSelect.disabled = true;
    } else {
      for (const t of tracks) {
        const opt = document.createElement("option");
        opt.value = t;
        opt.textContent = t.toLowerCase();
        if (t === sel) opt.selected = true;
        opts.push(opt);
      }
      dom.musicTrackSelect.disabled = false;
    }
    dom.musicTrackSelect.replaceChildren(...opts);
  }

  function setAssetStatus(kind, name, ok, count, error) {
    if (kind === "rff") {
      Object.assign(state, { rffLoaded: ok, rffLumps: ok ? count : 0, rffError: ok ? null : error });
    } else if (kind === "surface") {
      state.surfaceLoaded = ok;
    } else if (kind === "sounds") {
      Object.assign(state, { soundsLoaded: ok, soundsLumps: ok ? count : 0, soundsError: ok ? null : error });
    } else {
      state.artFiles.set(name, { tiles: ok ? count : 0, error: ok ? null : error });
    }
  }

  function loadAsset(kind, name, u8) {
    if (!wasm.isReady()) return false;
    try {
      const rc = kind === "rff"
        ? wasm.loadRff(u8)
        : kind === "sounds"
          ? wasm.loadSoundsRff(u8)
          : kind === "surface" ? wasm.loadSurface(u8) : wasm.loadArt(u8);
      if (rc === undefined) return false;
      if (rc < 0) {
        setAssetStatus(kind, name, false, 0, `Error code ${rc}`);
        const fnName = kind === "sounds" ? "b2_load_sounds_rff" : `b2_load_${kind}`;
        showError(`Failed to load ${name}`, `${fnName} returned error code ${rc}.`);
        if (kind === "sounds") audio?.setSoundBankReady(false);
        return false;
      }
      setAssetStatus(kind, name, true, rc, null);
      if (kind === "surface") return true;
      if (kind === "sounds") {
        audio?.setSoundBankReady(true);
        return true;
      }
      playLoop.stop();
      if (kind === "rff") {
        state.palDirty = true;
        state.mapLoaded = false;
        state.mapName = "";
        state.mapStats = null;
        getRenderer()?.clearScene();
      } else {
        state.atlasDirty = true;
        state.atlasFailed = false;
      }
      return true;
    } catch (err) {
      const msg = errText(err);
      setAssetStatus(kind, name, false, 0, msg);
      showError(`Failed to load ${name}`, msg);
      if (kind === "sounds") audio?.setSoundBankReady(false);
      return false;
    }
  }

  async function ingestEntries(entries, { persist = true } = {}) {
    if (!wasm.isReady()) return;
    const rffEntries = [];
    const surfaceEntries = [];
    const soundsEntries = [];
    const artEntries = [];
    const oggEntries = [];
    const ignored = [];
    for (const entry of entries) {
      const upper = entry.name.toUpperCase();
      const row = { name: upper, data: entry.data, size: entry.data.byteLength, updatedAt: Date.now() };
      if (upper === "BLOOD.RFF") rffEntries.push(row);
      else if (upper === "SOUNDS.RFF") soundsEntries.push(row);
      else if (upper === "SURFACE.DAT") surfaceEntries.push(row);
      else if (ART_RE.test(upper)) artEntries.push(row);
      else if (OGG_RE.test(upper)) oggEntries.push(row);
      else ignored.push(entry.name);
    }
    if (surfaceEntries.length === 0 && rffEntries.length === 0 && soundsEntries.length === 0 && artEntries.length === 0 && oggEntries.length === 0) {
      if (ignored.length > 0) {
        showError("No supported assets found", `Expected BLOOD.RFF, SOUNDS.RFF, SURFACE.DAT, TILES*.ART, or blood02-09.ogg. Ignored: ${ignored.slice(0, 6).join(", ")}.`);
      }
      return;
    }

    clearError();
    const prevMapName = state.mapLoaded ? state.mapName : "";
    artEntries.sort((a, b) => a.name.localeCompare(b.name));
    oggEntries.sort((a, b) => a.name.localeCompare(b.name));
    const loadGroup = (kind, list) => list.filter((e) => loadAsset(kind, e.name, new Uint8Array(e.data)));

    const loadedRff = loadGroup("rff", rffEntries);
    const loadedSurface = loadGroup("surface", surfaceEntries);
    const loadedArt = loadGroup("art", artEntries);
    const loadedSounds = loadGroup("sounds", soundsEntries);
    for (const ogg of oggEntries) {
      audio?.setMusicTrack(ogg.name, ogg.data);
    }
    const loadedEntries = [...loadedRff, ...loadedSurface, ...loadedArt, ...loadedSounds, ...oggEntries];

    onAfterChange?.();
    updateAssetUI();
    syncMusicTrackSelect();

    if (loadedRff.length > 0) {
      onLoadMap?.(prevMapName || dom.mapName.value.trim() || defaultMap);
    } else if (loadedArt.length > 0 && state.mapLoaded) {
      onLoadMap?.(prevMapName, { onlySyncGl: true });
    } else if (loadedArt.length > 0 && !state.mapLoaded) {
      onSetMode?.("tiles");
    }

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
    audio?.setSoundBankReady(false);
    audio?.clearMusicTracks();
    syncMusicTrackSelect();
    onResetState?.();
    updateAssetUI();
  }

  return {
    syncCacheBadge,
    syncMusicTrackSelect,
    updateAssetUI,
    ingestEntries,
    handleFileList,
    restoreCachedAssets,
    clearCachedAssets,
  };
}
