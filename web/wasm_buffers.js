// WASM ABI constants, export manifest, temporary allocation helpers, and little-endian decoders.

export const WASM_ALIGN = 16;
export const STATS_LEN = 7;
export const STATS_BYTES = STATS_LEN * 4;
export const TILE_INFO_LEN = 8;
export const TILE_INFO_BYTES = TILE_INFO_LEN * 4;
export const SKY_INFO_MAX_LEN = 20;
export const SKY_INFO_MAX_BYTES = SKY_INFO_MAX_LEN * 4;
export const PAL_RGBA_BYTES = 5120;
export const PLU_BYTES = 245760;
export const TRANS_BYTES = 65536;
export const SCENE_VERTEX_BYTES = 36;
export const DRAW_RANGE_BYTES = 16;
export const ROR_LINK_BYTES = 40;
export const HUD_SNAPSHOT_BYTES = 176;
export const AUDIO_EVENT_BYTES = 28;
export const AUDIO_MAX_BATCH = 32;
export const QAV_QUAD_BYTES = 32;
export const QAV_MAX_QUADS = 8;
export const QAV_OUT_BYTES = QAV_QUAD_BYTES * QAV_MAX_QUADS;
export const SFX_META_LEN = 5;
export const SFX_META_BYTES = SFX_META_LEN * 4;
export const MAX_AMBIENT_CHANNELS = 64;
export const AMBIENT_CHANNEL_BYTES = 8;
export const AMBIENT_OUT_BYTES = MAX_AMBIENT_CHANNELS * AMBIENT_CHANNEL_BYTES;
export const SECTOR_FX_ENTRY_BYTES = 4;
export const SECTOR_FX_MAX_SECTORS = 1024;
export const SECTOR_FX_OUT_BYTES = SECTOR_FX_MAX_SECTORS * SECTOR_FX_ENTRY_BYTES;
export const VERT_COPY_CHUNK_VERTS = 4096;

export const B2_ERR_BAD_HANDLE = -1;
export const B2_ERR_PARSE = -2;
export const B2_ERR_PALETTE = -3;
export const B2_ERR_NO_RFF = -4;
export const B2_ERR_NOT_FOUND = -5;
export const B2_ERR_BAD_NAME = -6;
export const B2_ERR_NO_MAP = -7;
export const B2_ERR_BUFFER_TOO_SMALL = -8;
export const B2_ERR_INVALID_ARG = -9;
export const B2_ERR_OVERFLOW = -10;

export const REQUIRED_RUNTIME_EXPORTS = ["memory", "blood_alloc", "blood_free"];
export const REQUIRED_B2_EXPORTS = [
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

export async function compileWasmModule(url) {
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

export function createBufferHelpers(getState, { allocBytes, freeBytes, callWasm, markDead }) {
  function withTempBytes(u8, fn) {
    const { exports, dead, handle } = getState();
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
    const { exports, dead, handle } = getState();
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

  function readFixedBytes(expectedBytes, fn) {
    const { exports, ready, dead, handle } = getState();
    if (!ready || dead) return null;
    return withTempOut(expectedBytes, (ptr) => {
      const rc = fn(exports, handle, ptr, expectedBytes);
      if (rc !== expectedBytes) return null;
      return new Uint8Array(exports.memory.buffer, ptr, expectedBytes).slice();
    }) ?? null;
  }

  return { withTempBytes, withTempOut, readFixedBytes };
}

export function decodeTileInfo(buffer, ptr) {
  const view = new DataView(buffer, ptr, TILE_INFO_BYTES);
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
}

export function decodeMapStats(buffer, ptr) {
  const view = new DataView(buffer, ptr, STATS_BYTES);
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

export function decodeSceneStats(buffer, ptr) {
  const view = new DataView(buffer, ptr, STATS_BYTES);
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

export function decodeSkyInfo(buffer, ptr, rc) {
  const view = new DataView(buffer, ptr, rc * 4);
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
}

export function decodeDrawRanges(buffer, ptr, count) {
  const view = new DataView(buffer, ptr, count * DRAW_RANGE_BYTES);
  const out = [];
  for (let i = 0; i < count; i++) {
    const o = i * DRAW_RANGE_BYTES;
    out.push({
      stackId: view.getUint32(o, true),
      pass: view.getUint32(o + 4, true),
      startVert: view.getUint32(o + 8, true),
      countVert: view.getUint32(o + 12, true),
    });
  }
  return out;
}

export function decodeDirtyRanges(buffer, ptr, count) {
  const view = new DataView(buffer, ptr, count * 12);
  const ranges = [];
  for (let i = 0; i < count; i++) {
    const o = i * 12;
    ranges.push({
      pass: view.getInt32(o, true),
      startVert: view.getInt32(o + 4, true),
      countVert: view.getInt32(o + 8, true),
    });
  }
  return ranges;
}

export function decodeRorLinks(buffer, ptr, count) {
  const view = new DataView(buffer, ptr, count * ROR_LINK_BYTES);
  const out = [];
  for (let i = 0; i < count; i++) {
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
}

export function decodeHudSnapshot(buffer, ptr) {
  const view = new DataView(buffer, ptr, HUD_SNAPSHOT_BYTES);
  const ammo = new Int32Array(12);
  for (let i = 0; i < 12; i++) {
    ammo[i] = view.getInt32(88 + i * 4, true);
  }
  const packAmounts = new Uint8Array(5);
  for (let i = 0; i < 5; i++) {
    packAmounts[i] = view.getUint8(148 + i);
  }
  return {
    health: view.getInt32(0, true),
    armorBasic: view.getInt32(4, true),
    armorBody: view.getInt32(8, true),
    armorFire: view.getInt32(12, true),
    armorSpirit: view.getInt32(16, true),
    weaponId: view.getInt32(20, true),
    ammoCur: view.getInt32(24, true),
    ammoReserve: view.getInt32(28, true),
    keysMask: view.getUint32(32, true),
    curSector: view.getUint32(36, true),
    msgId: view.getUint32(40, true),
    eyePos: [
      view.getFloat32(44, true),
      view.getFloat32(48, true),
      view.getFloat32(52, true),
    ],
    yawRad: view.getFloat32(56, true),
    pitchRad: view.getFloat32(60, true),
    painEffect: view.getInt32(64, true),
    pickupEffect: view.getInt32(68, true),
    blindEffect: view.getInt32(72, true),
    palId: view.getInt32(76, true),
    chokeEffect: view.getInt32(80, true),
    deathRollRad: view.getFloat32(84, true),
    ammo,
    throwPower: view.getInt32(136, true),
    packItemId: view.getInt32(140, true),
    packItemTime: view.getInt32(144, true),
    packAmounts,
    packActiveMask: view.getUint8(153),
    weaponAmmo: view.getInt8(154),
    killsFound: view.getUint16(156, true),
    killsTotal: view.getUint16(158, true),
    secretsFound: view.getUint16(160, true),
    secretsTotal: view.getUint16(162, true),
    superSecrets: view.getUint16(164, true),
    flags: view.getUint16(166, true),
    levelTicks: view.getUint32(168, true),
    msgItemKind: view.getInt32(172, true),
  };
}

export function decodeAudioEvents(buffer, ptr, count) {
  const view = new DataView(buffer, ptr, count * AUDIO_EVENT_BYTES);
  const out = [];
  for (let i = 0; i < count; i++) {
    const o = i * AUDIO_EVENT_BYTES;
    out.push({
      sfxId: view.getInt32(o, true),
      chanId: view.getInt32(o + 4, true),
      pos: [
        view.getFloat32(o + 8, true),
        view.getFloat32(o + 12, true),
        view.getFloat32(o + 16, true),
      ],
      flags: view.getUint8(o + 20),
      vol: view.getUint8(o + 21),
      emitter: view.getUint16(o + 22, true),
      pitchQ16: view.getInt32(o + 24, true),
    });
  }
  return out;
}

export function decodeQavQuads(buffer, ptr, count) {
  const view = new DataView(buffer, ptr, count * QAV_QUAD_BYTES);
  const out = [];
  for (let i = 0; i < count; i++) {
    const o = i * QAV_QUAD_BYTES;
    out.push({
      tileId: view.getInt32(o, true),
      centerX: view.getFloat32(o + 4, true),
      centerY: view.getFloat32(o + 8, true),
      scaleX: view.getFloat32(o + 12, true),
      scaleY: view.getFloat32(o + 16, true),
      angleRad: view.getFloat32(o + 20, true),
      shade: view.getInt8(o + 24),
      palId: view.getUint8(o + 25),
      statFlags: view.getUint16(o + 26, true),
    });
  }
  return out;
}

export function decodeSfxMeta(buffer, ptr) {
  const view = new DataView(buffer, ptr, SFX_META_BYTES);
  return {
    sampleRate: view.getInt32(0, true),
    relVol: view.getInt32(4, true),
    pitchQ16: view.getInt32(8, true),
    loopStart: view.getInt32(12, true),
    pitchRange: view.getInt32(16, true),
  };
}

export function decodeAmbientState(buffer, ptr, count) {
  const view = new DataView(buffer, ptr, count * AMBIENT_CHANNEL_BYTES);
  const out = [];
  for (let i = 0; i < count; i++) {
    const o = i * AMBIENT_CHANNEL_BYTES;
    out.push({
      sfxId: view.getInt32(o, true),
      vol: view.getInt32(o + 4, true),
    });
  }
  return out;
}
