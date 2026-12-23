// Shelf-packed R8UI tile atlas, picanm LUT animation, tile pivot cache, and PAL/PLU/TRANS textures.

const ATLAS_SIZE = 2048;
const ATLAS_GUTTER = 1;
const TILE_META_WIDTH = 1024;
const TILE_META_HEIGHT = 5;
const MAX_TILE_SLOTS = TILE_META_WIDTH * TILE_META_HEIGHT;
const PICANM_OSC = 64;
const PICANM_FWD = 128;
const PICANM_BACK = 192;

function makeDefaultPalRgba() {
  const out = new Uint8Array(256 * 5 * 4);
  for (let row = 0; row < 5; row++) {
    for (let i = 0; i < 256; i++) {
      const o = (row * 256 + i) * 4;
      out[o] = i;
      out[o + 1] = i;
      out[o + 2] = i;
      out[o + 3] = i === 255 ? 0 : 255;
    }
  }
  return out;
}

function makeDefaultPlu() {
  const out = new Uint8Array(256 * 64 * 15);
  for (let layer = 0; layer < 15; layer++) {
    for (let row = 0; row < 64; row++) {
      const base = (layer * 64 + row) * 256;
      for (let i = 0; i < 256; i++) out[base + i] = i;
    }
  }
  return out;
}

export function createGlAtlas(gl) {
  const atlasTex = gl.createTexture();
  const tileMetaTex = gl.createTexture();
  const pluTex = gl.createTexture();
  const palTex = gl.createTexture();
  const transTex = gl.createTexture();

  let atlasLayers = 0;
  let packedTileCount = 0;
  let tileCount = 0;
  let baseTileMeta = new Uint16Array(MAX_TILE_SLOTS * 4);
  let tileWidths = new Uint16Array(MAX_TILE_SLOTS);
  let tileHeights = new Uint16Array(MAX_TILE_SLOTS);
  let tileXOfs = new Int16Array(MAX_TILE_SLOTS);
  let tileYOfs = new Int16Array(MAX_TILE_SLOTS);
  let animTiles = [];
  const singleTexelScratch = new Uint16Array(4);

  function initDefaults() {
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    gl.bindTexture(gl.TEXTURE_2D, tileMetaTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16UI, TILE_META_WIDTH, TILE_META_HEIGHT, 0, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, baseTileMeta);

    gl.bindTexture(gl.TEXTURE_2D, palTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 5, 0, gl.RGBA, gl.UNSIGNED_BYTE, makeDefaultPalRgba());

    gl.bindTexture(gl.TEXTURE_2D_ARRAY, pluTex);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8UI, 256, 64, 15, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, makeDefaultPlu());

    gl.bindTexture(gl.TEXTURE_2D, transTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, 256, 256, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, new Uint8Array(65536));

    gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlasTex);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8UI, 1, 1, 1, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, new Uint8Array([255]));
    atlasLayers = 1;
  }

  function uploadPalettes(wasm) {
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const palBytes = wasm.palRgbaBytes();
    gl.bindTexture(gl.TEXTURE_2D, palTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      256,
      5,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      palBytes && palBytes.byteLength === 5120 ? palBytes : makeDefaultPalRgba()
    );
    const pluBytes = wasm.pluBytes();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, pluTex);
    gl.texSubImage3D(
      gl.TEXTURE_2D_ARRAY,
      0,
      0,
      0,
      0,
      256,
      64,
      15,
      gl.RED_INTEGER,
      gl.UNSIGNED_BYTE,
      pluBytes && pluBytes.byteLength === 245760 ? pluBytes : makeDefaultPlu()
    );
    const transBytes = wasm.transBytes();
    gl.bindTexture(gl.TEXTURE_2D, transTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      256,
      256,
      gl.RED_INTEGER,
      gl.UNSIGNED_BYTE,
      transBytes && transBytes.byteLength === 65536 ? transBytes : new Uint8Array(65536)
    );
  }

  function buildAtlas(wasm) {
    const nextTileCount = Math.min(wasm.tileCount() ?? 0, MAX_TILE_SLOTS);
    const nextBaseTileMeta = new Uint16Array(MAX_TILE_SLOTS * 4);
    const nextWidths = new Uint16Array(MAX_TILE_SLOTS);
    const nextHeights = new Uint16Array(MAX_TILE_SLOTS);
    const nextXOfs = new Int16Array(MAX_TILE_SLOTS);
    const nextYOfs = new Int16Array(MAX_TILE_SLOTS);
    const nextAnimTiles = [];

    const items = [];
    for (let id = 0; id < nextTileCount; id++) {
      const info = wasm.tileInfo(id);
      if (!info) continue;
      nextWidths[id] = Math.max(0, info.width);
      nextHeights[id] = Math.max(0, info.height);
      nextXOfs[id] = info.xOfs;
      nextYOfs[id] = info.yOfs;
      if (info.numFrames > 0 && info.animType !== 0) {
        nextAnimTiles.push({
          id,
          numFrames: info.numFrames,
          animType: info.animType,
          animSpeed: info.animSpeed,
          lastTarget: id,
        });
      }
      if (info.width <= 0 || info.height <= 0 || info.width > ATLAS_SIZE || info.height > ATLAS_SIZE) continue;
      items.push({ id, width: info.width, height: info.height });
    }

    items.sort((a, b) => b.height - a.height || b.width - a.width || a.id - b.id);

    const byLayer = [];
    let layer = 0;
    let curX = 0;
    let curY = 0;
    let shelfH = 0;
    for (const item of items) {
      if (curX + item.width > ATLAS_SIZE) {
        curX = 0;
        curY += shelfH + ATLAS_GUTTER;
        shelfH = 0;
      }
      if (curY + item.height > ATLAS_SIZE) {
        layer += 1;
        if (layer >= 16) {
          throw new Error("Atlas exceeded 16-layer 4-bit u_tile_meta limit");
        }
        curX = 0;
        curY = 0;
        shelfH = 0;
      }
      const placed = { id: item.id, x: curX, y: curY, width: item.width, height: item.height, layer };
      if (!byLayer[layer]) byLayer[layer] = [];
      byLayer[layer].push(placed);
      const m = item.id * 4;
      nextBaseTileMeta[m] = curX;
      nextBaseTileMeta[m + 1] = curY;
      nextBaseTileMeta[m + 2] = (item.width & 0x0fff) | ((layer & 0x000f) << 12);
      nextBaseTileMeta[m + 3] = item.height;
      curX += item.width + ATLAS_GUTTER;
      if (item.height > shelfH) shelfH = item.height;
    }

    const totalLayers = Math.max(1, byLayer.length);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlasTex);
    gl.texImage3D(
      gl.TEXTURE_2D_ARRAY,
      0,
      gl.R8UI,
      ATLAS_SIZE,
      ATLAS_SIZE,
      totalLayers,
      0,
      gl.RED_INTEGER,
      gl.UNSIGNED_BYTE,
      null
    );

    for (let li = 0; li < byLayer.length; li++) {
      const layerItems = byLayer[li];
      if (!layerItems || layerItems.length === 0) continue;
      let page = new Uint8Array(ATLAS_SIZE * ATLAS_SIZE);
      page.fill(255);
      wasm.copyTilePixelsRowMajorBatch(layerItems, (e, srcPx) => {
        for (let row = 0; row < e.height; row++) {
          const dstOff = (e.y + row) * ATLAS_SIZE + e.x;
          const srcOff = row * e.width;
          page.set(srcPx.subarray(srcOff, srcOff + e.width), dstOff);
        }
      });
      gl.texSubImage3D(
        gl.TEXTURE_2D_ARRAY,
        0,
        0,
        0,
        li,
        ATLAS_SIZE,
        ATLAS_SIZE,
        1,
        gl.RED_INTEGER,
        gl.UNSIGNED_BYTE,
        page
      );
      page = null;
    }

    gl.bindTexture(gl.TEXTURE_2D, tileMetaTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      TILE_META_WIDTH,
      TILE_META_HEIGHT,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_SHORT,
      nextBaseTileMeta
    );

    tileCount = nextTileCount;
    baseTileMeta = nextBaseTileMeta;
    tileWidths = nextWidths;
    tileHeights = nextHeights;
    tileXOfs = nextXOfs;
    tileYOfs = nextYOfs;
    animTiles = nextAnimTiles;
    atlasLayers = totalLayers;
    packedTileCount = items.length;
  }

  function updateTileAnims(totalClock120) {
    if (animTiles.length === 0 || tileCount === 0) return;
    gl.bindTexture(gl.TEXTURE_2D, tileMetaTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    for (const a of animTiles) {
      const step = totalClock120 >>> a.animSpeed;
      const num = a.numFrames;
      let offs = 0;
      if (a.animType === PICANM_OSC) {
        const mod = step % (num * 2);
        offs = mod >= num ? num * 2 - mod : mod;
      } else if (a.animType === PICANM_FWD) {
        offs = step % (num + 1);
      } else if (a.animType === PICANM_BACK) {
        offs = -(step % (num + 1));
      } else {
        continue;
      }
      let target = Math.max(0, Math.min(tileCount - 1, a.id + offs));
      const tm = target * 4;
      if ((baseTileMeta[tm + 2] & 0x0fff) === 0 || baseTileMeta[tm + 3] === 0) {
        target = a.id;
      }
      if (target === a.lastTarget) continue;
      a.lastTarget = target;
      const src = target * 4;
      singleTexelScratch[0] = baseTileMeta[src];
      singleTexelScratch[1] = baseTileMeta[src + 1];
      singleTexelScratch[2] = baseTileMeta[src + 2];
      singleTexelScratch[3] = baseTileMeta[src + 3];
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        a.id & 1023,
        a.id >> 10,
        1,
        1,
        gl.RGBA_INTEGER,
        gl.UNSIGNED_SHORT,
        singleTexelScratch
      );
    }
  }

  function bindTextures() {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlasTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tileMetaTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, pluTex);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, palTex);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, transTex);
  }

  function getTileMetrics(tileId) {
    if (tileId < 0 || tileId >= MAX_TILE_SLOTS) {
      return { width: 0, height: 0, xOfs: 0, yOfs: 0 };
    }
    return {
      width: tileWidths[tileId],
      height: tileHeights[tileId],
      xOfs: tileXOfs[tileId],
      yOfs: tileYOfs[tileId],
    };
  }

  function dispose() {
    animTiles = [];
    atlasLayers = 0;
    packedTileCount = 0;
    tileCount = 0;
    gl.deleteTexture(atlasTex);
    gl.deleteTexture(tileMetaTex);
    gl.deleteTexture(pluTex);
    gl.deleteTexture(palTex);
    gl.deleteTexture(transTex);
  }

  initDefaults();

  return {
    uploadPalettes,
    buildAtlas,
    updateTileAnims,
    bindTextures,
    getTileMetrics,
    getAtlasLayers: () => atlasLayers,
    getPackedTileCount: () => packedTileCount,
    getAnimTileCount: () => animTiles.length,
    dispose,
  };
}
