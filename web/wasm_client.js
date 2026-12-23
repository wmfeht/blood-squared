// WASM client encapsulating Blood's 34 exported b2_* entry points with an opaque session handle.

import {
  AMBIENT_OUT_BYTES,
  AUDIO_EVENT_BYTES,
  AUDIO_MAX_BATCH,
  B2_ERR_BUFFER_TOO_SMALL,
  B2_ERR_INVALID_ARG,
  B2_ERR_NOT_FOUND,
  B2_ERR_OVERFLOW,
  DRAW_RANGE_BYTES,
  HUD_SNAPSHOT_BYTES,
  PAL_RGBA_BYTES,
  PLU_BYTES,
  QAV_OUT_BYTES,
  REQUIRED_B2_EXPORTS,
  REQUIRED_RUNTIME_EXPORTS,
  ROR_LINK_BYTES,
  SCENE_VERTEX_BYTES,
  SECTOR_FX_ENTRY_BYTES,
  SECTOR_FX_OUT_BYTES,
  SFX_META_BYTES,
  SFX_META_LEN,
  SKY_INFO_MAX_BYTES,
  SKY_INFO_MAX_LEN,
  STATS_BYTES,
  STATS_LEN,
  TILE_INFO_BYTES,
  TILE_INFO_LEN,
  TRANS_BYTES,
  VERT_COPY_CHUNK_VERTS,
  WASM_ALIGN,
  compileWasmModule,
  createBufferHelpers,
  decodeAmbientState,
  decodeAudioEvents,
  decodeDirtyRanges,
  decodeDrawRanges,
  decodeHudSnapshot,
  decodeMapStats,
  decodeQavQuads,
  decodeRorLinks,
  decodeSceneStats,
  decodeSfxMeta,
  decodeSkyInfo,
  decodeTileInfo,
} from "./wasm_buffers.js";

const textEncoder = new TextEncoder();

export function createWasmClient(wasmUrl, width, height, { onTrap, onError } = {}) {
  const fbBytes = width * height * 4;

  let exports = null;
  let handle = 0n;
  let fbPtr = 0;
  let statsPtr = 0;
  let spriteCountsPtr = 0;
  let spriteOutPtr = 0;
  let spriteOutCap = 0;
  let hudPtr = 0;
  let audioPtr = 0;
  let qavPtr = 0;
  let sfxMetaPtr = 0;
  let ambientPtr = 0;
  let sectorFxPtr = 0;
  let sectorFxJsBuf = new Uint8Array(SECTOR_FX_OUT_BYTES);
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
    hudPtr = 0;
    audioPtr = 0;
    qavPtr = 0;
    sfxMetaPtr = 0;
    ambientPtr = 0;
    sectorFxPtr = 0;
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

  const { withTempBytes, withTempOut, readFixedBytes } = createBufferHelpers(
    () => ({ exports, handle, ready, dead }),
    { allocBytes, freeBytes, callWasm, markDead }
  );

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
    let nextHudPtr = 0;
    let nextAudioPtr = 0;
    let nextQavPtr = 0;
    let nextSfxMetaPtr = 0;
    let nextAmbientPtr = 0;
    let nextSectorFxPtr = 0;
    try {
      nextHandle = exports.b2_open(width, height);
      if (typeof nextHandle !== "bigint" || nextHandle === 0n) {
        throw new Error(`b2_open(${width}, ${height}) failed and returned 0n.`);
      }
      nextFbPtr = allocBytes(fbBytes);
      nextStatsPtr = allocBytes(STATS_BYTES);
      nextSpriteCountsPtr = allocBytes(8);
      nextHudPtr = allocBytes(HUD_SNAPSHOT_BYTES);
      nextAudioPtr = allocBytes(AUDIO_EVENT_BYTES * AUDIO_MAX_BATCH);
      nextQavPtr = allocBytes(QAV_OUT_BYTES);
      nextSfxMetaPtr = allocBytes(SFX_META_BYTES);
      nextAmbientPtr = allocBytes(AMBIENT_OUT_BYTES);
      nextSectorFxPtr = allocBytes(SECTOR_FX_OUT_BYTES);
    } catch (err) {
      if (err instanceof WebAssembly.RuntimeError) {
        markDead(err);
      } else if (!dead && nextHandle !== 0n) {
        try {
          if (nextSectorFxPtr !== 0) freeBytes(nextSectorFxPtr, SECTOR_FX_OUT_BYTES);
          if (nextAmbientPtr !== 0) freeBytes(nextAmbientPtr, AMBIENT_OUT_BYTES);
          if (nextSfxMetaPtr !== 0) freeBytes(nextSfxMetaPtr, SFX_META_BYTES);
          if (nextQavPtr !== 0) freeBytes(nextQavPtr, QAV_OUT_BYTES);
          if (nextAudioPtr !== 0) freeBytes(nextAudioPtr, AUDIO_EVENT_BYTES * AUDIO_MAX_BATCH);
          if (nextHudPtr !== 0) freeBytes(nextHudPtr, HUD_SNAPSHOT_BYTES);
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
    hudPtr = nextHudPtr;
    audioPtr = nextAudioPtr;
    qavPtr = nextQavPtr;
    sfxMetaPtr = nextSfxMetaPtr;
    ambientPtr = nextAmbientPtr;
    sectorFxPtr = nextSectorFxPtr;
    ready = true;
    return true;
  }

  function closeSession() {
    if (!exports || dead || handle === 0n) return;
    try {
      if (sectorFxPtr !== 0) exports.blood_free(sectorFxPtr, SECTOR_FX_OUT_BYTES);
      if (ambientPtr !== 0) exports.blood_free(ambientPtr, AMBIENT_OUT_BYTES);
      if (sfxMetaPtr !== 0) exports.blood_free(sfxMetaPtr, SFX_META_BYTES);
      if (qavPtr !== 0) exports.blood_free(qavPtr, QAV_OUT_BYTES);
      if (audioPtr !== 0) exports.blood_free(audioPtr, AUDIO_EVENT_BYTES * AUDIO_MAX_BATCH);
      if (hudPtr !== 0) exports.blood_free(hudPtr, HUD_SNAPSHOT_BYTES);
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
    hudPtr = 0;
    audioPtr = 0;
    qavPtr = 0;
    sfxMetaPtr = 0;
    ambientPtr = 0;
    sectorFxPtr = 0;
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

  function loadSurface(u8) {
    if (!ready || dead) return undefined;
    return withTempBytes(u8, (ptr, len) => exports.b2_load_surface(handle, ptr, len));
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

  function loadSoundsRff(u8) {
    if (!ready || dead) return undefined;
    return withTempBytes(u8, (ptr, len) => exports.b2_load_sounds_rff(handle, ptr, len));
  }

  function sfxPcmLen(sfxId) {
    return callWasm("b2_sfx_pcm_len", (e, h) => e.b2_sfx_pcm_len(h, sfxId | 0));
  }

  function sfxPcm(sfxId) {
    if (!ready || dead || sfxMetaPtr === 0) return null;
    const len = sfxPcmLen(sfxId);
    if (len === undefined || len === B2_ERR_NOT_FOUND || len <= 0) return null;
    return withTempOut(len, (pcmPtr) => {
      const rc = exports.b2_sfx_pcm(handle, sfxId | 0, sfxMetaPtr, SFX_META_LEN, pcmPtr, len);
      if (rc === B2_ERR_NOT_FOUND || rc <= 0) return null;
      const meta = decodeSfxMeta(exports.memory.buffer, sfxMetaPtr);
      const pcm = new Uint8Array(exports.memory.buffer, pcmPtr, rc).slice();
      return { ...meta, pcm };
    }) ?? null;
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
      return decodeTileInfo(exports.memory.buffer, ptr);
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
    return decodeMapStats(exports.memory.buffer, statsPtr);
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
    return readFixedBytes(PAL_RGBA_BYTES, (e, h, p, n) => e.b2_pal_rgba_bytes(h, p, n));
  }

  function pluBytes() {
    return readFixedBytes(PLU_BYTES, (e, h, p, n) => e.b2_plu_bytes(h, p, n));
  }

  function transBytes() {
    return readFixedBytes(TRANS_BYTES, (e, h, p, n) => e.b2_trans_bytes(h, p, n));
  }

  function skyInfo() {
    if (!ready || dead) return null;
    return withTempOut(SKY_INFO_MAX_BYTES, (ptr) => {
      const rc = exports.b2_sky_info(handle, ptr, SKY_INFO_MAX_LEN);
      if (rc < 4) return null;
      return decodeSkyInfo(exports.memory.buffer, ptr, rc);
    }) ?? null;
  }

  function sceneBuild() {
    return callWasm("b2_scene_build", (e, h) => e.b2_scene_build(h));
  }

  function sceneStats() {
    const rc = callWasm("b2_scene_stats", (e, h) => e.b2_scene_stats(h, statsPtr, STATS_LEN));
    if (rc !== STATS_LEN) return null;
    return decodeSceneStats(exports.memory.buffer, statsPtr);
  }

  function sceneDrawRanges(count) {
    if (!ready || dead || count <= 0) return [];
    const byteLen = count * DRAW_RANGE_BYTES;
    return withTempOut(byteLen, (ptr) => {
      const rc = exports.b2_scene_draw_ranges(handle, ptr, byteLen);
      if (rc < 0) return [];
      return decodeDrawRanges(exports.memory.buffer, ptr, rc);
    }) ?? [];
  }

  function cameraStack(sectId) {
    return callWasm("b2_camera_stack", (e, h) => e.b2_camera_stack(h, sectId | 0)) ?? -1;
  }

  function sceneCopyVertsRange(pass, startVert, countVert) {
    if (!ready || dead || countVert <= 0) return new Uint8Array(0);
    const out = new Uint8Array(countVert * SCENE_VERTEX_BYTES);
    const chunkBytes = Math.min(countVert, VERT_COPY_CHUNK_VERTS) * SCENE_VERTEX_BYTES;
    const ok = withTempOut(chunkBytes, (ptr) => {
      let copied = 0;
      while (copied < countVert) {
        const want = Math.min(VERT_COPY_CHUNK_VERTS, countVert - copied);
        const rc = exports.b2_scene_copy_verts(handle, pass >>> 0, (startVert + copied) >>> 0, ptr, want * SCENE_VERTEX_BYTES);
        if (rc <= 0) break;
        out.set(new Uint8Array(exports.memory.buffer, ptr, rc * SCENE_VERTEX_BYTES), copied * SCENE_VERTEX_BYTES);
        copied += rc;
      }
      return copied === countVert;
    });
    return ok ? out : new Uint8Array(0);
  }

  function sceneCopyVerts(pass, totalVerts) {
    return sceneCopyVertsRange(pass, 0, totalVerts);
  }

  function sceneDirtyRanges(maxTriples = 64) {
    if (!ready || dead) return null;
    const byteLen = maxTriples * 3 * 4;
    return withTempOut(byteLen, (ptr) => {
      const rc = exports.b2_scene_dirty_ranges(handle, ptr, maxTriples * 3);
      if (rc === B2_ERR_OVERFLOW) return { overflow: true, ranges: [] };
      if (rc < 0) return null;
      return { overflow: false, ranges: decodeDirtyRanges(exports.memory.buffer, ptr, rc) };
    }) ?? null;
  }

  function rorLinks(count) {
    if (!ready || dead || count <= 0) return [];
    const byteLen = count * ROR_LINK_BYTES;
    return withTempOut(byteLen, (ptr) => {
      const rc = exports.b2_ror_links(handle, ptr, byteLen);
      if (rc < 0) return [];
      return decodeRorLinks(exports.memory.buffer, ptr, rc);
    }) ?? [];
  }

  function sceneBuildSprites(camX, camY, camZ, camYaw, stackId) {
    if (!ready || dead) return null;
    return callWasm("b2_scene_build_sprites", (e, h) => {
      ensureSpriteBuf(spriteOutCap > 0 ? spriteOutCap : 65536);
      let rc = e.b2_scene_build_sprites(
        h, camX, camY, camZ, camYaw, stackId | 0, spriteCountsPtr, 2, spriteOutPtr, spriteOutCap
      );
      let cView = new DataView(e.memory.buffer, spriteCountsPtr, 8);
      let opaqueVerts = cView.getUint32(0, true);
      let transVerts = cView.getUint32(4, true);
      if (rc === B2_ERR_BUFFER_TOO_SMALL) {
        const needed = (opaqueVerts + transVerts) * SCENE_VERTEX_BYTES;
        if (needed <= 0) return null;
        ensureSpriteBuf(needed);
        rc = e.b2_scene_build_sprites(
          h, camX, camY, camZ, camYaw, stackId | 0, spriteCountsPtr, 2, spriteOutPtr, spriteOutCap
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

  function simReset() {
    return callWasm("b2_sim_reset", (e, h) => e.b2_sim_reset(h));
  }

  function resetSkill(skill) {
    if (!Number.isInteger(skill)) {
      return B2_ERR_INVALID_ARG;
    }
    return callWasm("b2_sim_reset_skill", (e, h) => e.b2_sim_reset_skill(h, skill >>> 0));
  }

  function ambientState() {
    if (!ready || dead || ambientPtr === 0) return [];
    return callWasm("b2_sim_ambient_state", (e, h) => {
      const rc = e.b2_sim_ambient_state(h, ambientPtr, AMBIENT_OUT_BYTES);
      if (rc <= 0) return [];
      return decodeAmbientState(e.memory.buffer, ambientPtr, rc);
    }) ?? [];
  }

  function sectorFxState() {
    if (!ready || dead || sectorFxPtr === 0) return null;
    return callWasm("b2_sector_fx_state", (e, h) => {
      const rc = e.b2_sector_fx_state(h, sectorFxPtr, SECTOR_FX_OUT_BYTES);
      if (rc <= 0) return null;
      const byteLen = rc * SECTOR_FX_ENTRY_BYTES;
      sectorFxJsBuf.set(new Uint8Array(e.memory.buffer, sectorFxPtr, byteLen), 0);
      return { count: rc, bytes: sectorFxJsBuf.subarray(0, byteLen) };
    }) ?? null;
  }

  function simTick({ inputBits = 0, moveFwd = 0, moveSide = 0, yawDelta = 0, pitchDelta = 0 } = {}) {
    if (!ready || dead || hudPtr === 0) return null;
    return callWasm("b2_sim_tick", (e, h) => {
      const rc = e.b2_sim_tick(
        h, inputBits >>> 0, moveFwd | 0, moveSide | 0, yawDelta | 0, pitchDelta | 0, hudPtr, HUD_SNAPSHOT_BYTES
      );
      if (rc < 0) return { error: rc, audioCount: 0, hud: null };
      return {
        error: 0,
        audioCount: rc,
        hud: decodeHudSnapshot(e.memory.buffer, hudPtr),
      };
    }) ?? null;
  }

  function simPopAudio() {
    if (!ready || dead || audioPtr === 0) return [];
    const maxBytes = AUDIO_EVENT_BYTES * AUDIO_MAX_BATCH;
    return callWasm("b2_sim_pop_audio", (e, h) => {
      const rc = e.b2_sim_pop_audio(h, audioPtr, maxBytes);
      if (rc <= 0) return [];
      return decodeAudioEvents(e.memory.buffer, audioPtr, rc);
    }) ?? [];
  }

  function qavQuads() {
    if (!ready || dead || qavPtr === 0) return [];
    return callWasm("b2_qav_quads", (e, h) => {
      const rc = e.b2_qav_quads(h, qavPtr, QAV_OUT_BYTES);
      if (rc <= 0) return [];
      return decodeQavQuads(e.memory.buffer, qavPtr, rc);
    }) ?? [];
  }

  return {
    init,
    reset,
    open: openSession,
    close: closeSession,
    loadRff,
    loadArt,
    loadSurface,
    loadMap,
    loadSoundsRff,
    sfxPcmLen,
    sfxPcm,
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
    sceneCopyVertsRange,
    sceneDirtyRanges,
    rorLinks,
    sceneBuildSprites,
    simReset,
    resetSkill,
    simTick,
    simPopAudio,
    ambientState,
    sectorFxState,
    qavQuads,
    isReady: () => ready && !dead && handle !== 0n,
    isDead: () => dead,
  };
}
