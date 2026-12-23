// Indexed-palette WebGL2 renderer with shelf-packed R8UI atlas, picanm LUT animation, and ROR stencil portals.

import {
  DEPTH_CLEAR_FRAG_SRC,
  DEPTH_CLEAR_VERT_SRC,
  MAIN_FRAG_SRC,
  MAIN_VERT_SRC,
  MASK_FRAG_SRC,
  MASK_VERT_SRC,
  SKY_FRAG_SRC,
  SKY_VERT_SRC,
  createProgram,
} from "./gl_shaders.js";

const ATLAS_SIZE = 2048;
const ATLAS_GUTTER = 1;
const TILE_META_WIDTH = 1024;
const TILE_META_HEIGHT = 5;
const MAX_TILE_SLOTS = TILE_META_WIDTH * TILE_META_HEIGHT;
const VERTEX_BYTES = 36;
const PASS_OPAQUE = 0;
const PASS_TRANS = 1;
const PASS_ROR_CAP = 2;
const PASS_SKY = 3;
const DEFAULT_GLOBAL_VIS = 800;
const DEFAULT_VIS_SCALE = 1.0 / 3276800.0;
const SKY_V_SCALE = 0.5;
const CLIP_EPS = 1e-4;
const FOV_Y_RAD = (68 * Math.PI) / 180;
const NEAR_Z = 0.05;
const FAR_Z = 1024.0;
const PICANM_OSC = 64;
const PICANM_FWD = 128;
const PICANM_BACK = 192;

function mat4Perspective(fovy, aspect, near, far) {
  const f = 1.0 / Math.tan(fovy * 0.5);
  const nf = 1.0 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function mat4LookDir(eye, yaw, pitch) {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const fx = sy * cp;
  const fy = sp;
  const fz = -cy * cp;
  const rx = cy;
  const ry = 0;
  const rz = sy;
  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;
  const dotR = -(rx * eye[0] + ry * eye[1] + rz * eye[2]);
  const dotU = -(ux * eye[0] + uy * eye[1] + uz * eye[2]);
  const dotF = fx * eye[0] + fy * eye[1] + fz * eye[2];
  return new Float32Array([
    rx, ux, -fx, 0,
    ry, uy, -fy, 0,
    rz, uz, -fz, 0,
    dotR, dotU, dotF, 1,
  ]);
}

function mat4Mul(a, b) {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    const c = col * 4;
    const b0 = b[c];
    const b1 = b[c + 1];
    const b2 = b[c + 2];
    const b3 = b[c + 3];
    out[c] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function setupSceneVao(gl, vbo) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, VERTEX_BYTES, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, VERTEX_BYTES, 12);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, VERTEX_BYTES, 20);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, VERTEX_BYTES, 24);
  gl.enableVertexAttribArray(4);
  gl.vertexAttribPointer(4, 1, gl.FLOAT, false, VERTEX_BYTES, 28);
  gl.enableVertexAttribArray(5);
  gl.vertexAttribPointer(5, 1, gl.FLOAT, false, VERTEX_BYTES, 32);
  gl.bindVertexArray(null);
  return vao;
}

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

export function createGlRenderer(canvas) {
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    stencil: true,
    alpha: false,
    preserveDrawingBuffer: false,
  });
  if (!gl) {
    throw new Error("WebGL2 is not available in this browser context.");
  }

  const mainProg = createProgram(gl, MAIN_VERT_SRC, MAIN_FRAG_SRC, "main");
  const skyProg = createProgram(gl, SKY_VERT_SRC, SKY_FRAG_SRC, "sky");
  const maskProg = createProgram(gl, MASK_VERT_SRC, MASK_FRAG_SRC, "mask");
  const depthClearProg = createProgram(gl, DEPTH_CLEAR_VERT_SRC, DEPTH_CLEAR_FRAG_SRC, "depthClear");
  const maskViewProjLoc = gl.getUniformLocation(maskProg, "u_view_proj");

  const mainLoc = {
    viewProj: gl.getUniformLocation(mainProg, "u_view_proj"),
    view: gl.getUniformLocation(mainProg, "u_view"),
    atlas: gl.getUniformLocation(mainProg, "u_atlas"),
    tileMeta: gl.getUniformLocation(mainProg, "u_tile_meta"),
    plu: gl.getUniformLocation(mainProg, "u_plu"),
    pal: gl.getUniformLocation(mainProg, "u_pal"),
    atlasLayers: gl.getUniformLocation(mainProg, "u_atlas_layers"),
    globalVis: gl.getUniformLocation(mainProg, "u_global_vis"),
    visScale: gl.getUniformLocation(mainProg, "u_vis_scale"),
    curPal: gl.getUniformLocation(mainProg, "u_cur_pal"),
    clipEnabled: gl.getUniformLocation(mainProg, "u_clip_enabled"),
    clipPlane: gl.getUniformLocation(mainProg, "u_clip_plane"),
  };

  const skyLoc = {
    viewProj: gl.getUniformLocation(skyProg, "u_view_proj"),
    atlas: gl.getUniformLocation(skyProg, "u_atlas"),
    tileMeta: gl.getUniformLocation(skyProg, "u_tile_meta"),
    pal: gl.getUniformLocation(skyProg, "u_pal"),
    atlasLayers: gl.getUniformLocation(skyProg, "u_atlas_layers"),
    curPal: gl.getUniformLocation(skyProg, "u_cur_pal"),
    camPos: gl.getUniformLocation(skyProg, "u_cam_pos"),
    skyLog: gl.getUniformLocation(skyProg, "u_sky_log"),
    skyOffsets: gl.getUniformLocation(skyProg, "u_sky_offsets"),
    skyVScale: gl.getUniformLocation(skyProg, "u_sky_v_scale"),
    clipEnabled: gl.getUniformLocation(skyProg, "u_clip_enabled"),
    clipPlane: gl.getUniformLocation(skyProg, "u_clip_plane"),
  };

  const depthClearVbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, depthClearVbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const depthClearVao = gl.createVertexArray();
  gl.bindVertexArray(depthClearVao);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
  gl.bindVertexArray(null);

  const passVbos = [0, 1, 2, 3].map(() => gl.createBuffer());
  const passVaos = passVbos.map((vbo) => setupSceneVao(gl, vbo));
  const spriteVbo = gl.createBuffer();
  const spriteVao = setupSceneVao(gl, spriteVbo);
  let spriteVboCap = 0;

  const atlasTex = gl.createTexture();
  const tileMetaTex = gl.createTexture();
  const pluTex = gl.createTexture();
  const palTex = gl.createTexture();
  const transTex = gl.createTexture();

  let fbo = null;
  let fboColor = null;
  let fboDepthStencil = null;
  let fboWidth = 0;
  let fboHeight = 0;
  let nativeRes = false;

  let atlasLayers = 0;
  let packedTileCount = 0;
  let curPal = 0;
  let globalVis = DEFAULT_GLOBAL_VIS;
  let skyLog = 0;
  let skyOffsets = new Int32Array(16);
  let tileCount = 0;
  let baseTileMeta = new Uint16Array(MAX_TILE_SLOTS * 4);
  let animTiles = [];
  let singleTexelScratch = new Uint16Array(4);

  let sceneReady = false;
  let disposed = false;
  let sceneStats = null;
  let drawRanges = [];
  let rorLinks = [];

  function initLookupTexDefaults() {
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

  function ensureFbo(targetW, targetH) {
    const w = Math.max(1, targetW | 0);
    const h = Math.max(1, targetH | 0);
    if (fbo && fboWidth === w && fboHeight === h) return;
    if (fbo) gl.deleteFramebuffer(fbo);
    if (fboColor) gl.deleteRenderbuffer(fboColor);
    if (fboDepthStencil) gl.deleteRenderbuffer(fboDepthStencil);

    fbo = gl.createFramebuffer();
    fboColor = gl.createRenderbuffer();
    fboDepthStencil = gl.createRenderbuffer();

    gl.bindRenderbuffer(gl.RENDERBUFFER, fboColor);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);

    gl.bindRenderbuffer(gl.RENDERBUFFER, fboDepthStencil);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, w, h);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, fboColor);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, fboDepthStencil);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Offscreen framebuffer incomplete (0x${status.toString(16)}).`);
    }
    fboWidth = w;
    fboHeight = h;
  }

  function uploadPalettes(wasm) {
    if (disposed) return;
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
    if (disposed) return;
    const nextTileCount = Math.min(wasm.tileCount() ?? 0, MAX_TILE_SLOTS);
    const nextBaseTileMeta = new Uint16Array(MAX_TILE_SLOTS * 4);
    const nextAnimTiles = [];

    const items = [];
    for (let id = 0; id < nextTileCount; id++) {
      const info = wasm.tileInfo(id);
      if (!info) continue;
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
    tileCount = nextTileCount;
    baseTileMeta = nextBaseTileMeta;
    animTiles = nextAnimTiles;
    atlasLayers = totalLayers;
    packedTileCount = items.length;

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
      baseTileMeta
    );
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

  function uploadScene(wasm) {
    if (disposed) return -1;
    const rc = wasm.sceneBuild();
    if (rc === undefined || rc < 0) {
      sceneReady = false;
      return rc ?? -1;
    }
    const stats = wasm.sceneStats();
    if (!stats) {
      sceneReady = false;
      return -1;
    }
    sceneStats = stats;
    drawRanges = wasm.sceneDrawRanges(stats.drawRangeCount);
    rorLinks = wasm.rorLinks(stats.rorLinkCount);

    const sky = wasm.skyInfo();
    if (sky) {
      skyLog = Math.max(0, Math.min(4, sky.skyLogNumTiles));
      skyOffsets = sky.offsets;
    } else {
      skyLog = 0;
      skyOffsets = new Int32Array(16);
    }

    const vertCounts = [stats.opaqueVerts, stats.transVerts, stats.rorCapVerts, stats.skyVerts];
    for (let p = 0; p < 4; p++) {
      gl.bindBuffer(gl.ARRAY_BUFFER, passVbos[p]);
      if (vertCounts[p] > 0) {
        const bytes = wasm.sceneCopyVerts(p, vertCounts[p]);
        const expected = vertCounts[p] * VERTEX_BYTES;
        if (!bytes || bytes.byteLength !== expected) {
          sceneReady = false;
          return -1;
        }
        gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STATIC_DRAW);
      } else {
        gl.bufferData(gl.ARRAY_BUFFER, 0, gl.STATIC_DRAW);
      }
    }
    sceneReady = true;
    return 0;
  }

  function uploadSprites(bytes) {
    if (!bytes || bytes.byteLength === 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, spriteVbo);
    if (bytes.byteLength > spriteVboCap) {
      spriteVboCap = Math.max(bytes.byteLength, 65536);
      gl.bufferData(gl.ARRAY_BUFFER, spriteVboCap, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, bytes);
  }

  function drawStackPass(stackId, pass) {
    gl.bindVertexArray(passVaos[pass]);
    for (const r of drawRanges) {
      if (r.stackId === stackId && r.pass === pass && r.countVert > 0) {
        gl.drawArrays(gl.TRIANGLES, r.startVert, r.countVert);
      }
    }
  }

  function bindMainUniforms(view, viewProj, clipEnabled, clipPlane) {
    gl.useProgram(mainProg);
    gl.uniformMatrix4fv(mainLoc.viewProj, false, viewProj);
    gl.uniformMatrix4fv(mainLoc.view, false, view);
    gl.uniform1i(mainLoc.atlas, 0);
    gl.uniform1i(mainLoc.tileMeta, 1);
    gl.uniform1i(mainLoc.plu, 2);
    gl.uniform1i(mainLoc.pal, 3);
    gl.uniform1i(mainLoc.atlasLayers, atlasLayers);
    gl.uniform1f(mainLoc.globalVis, globalVis);
    gl.uniform1f(mainLoc.visScale, DEFAULT_VIS_SCALE);
    gl.uniform1i(mainLoc.curPal, curPal);
    gl.uniform1i(mainLoc.clipEnabled, clipEnabled ? 1 : 0);
    gl.uniform4f(mainLoc.clipPlane, clipPlane[0], clipPlane[1], clipPlane[2], clipPlane[3]);
  }

  function bindSkyUniforms(viewProj, camPos, clipEnabled, clipPlane) {
    gl.useProgram(skyProg);
    gl.uniformMatrix4fv(skyLoc.viewProj, false, viewProj);
    gl.uniform1i(skyLoc.atlas, 0);
    gl.uniform1i(skyLoc.tileMeta, 1);
    gl.uniform1i(skyLoc.pal, 3);
    gl.uniform1i(skyLoc.atlasLayers, atlasLayers);
    gl.uniform1i(skyLoc.curPal, curPal);
    gl.uniform3f(skyLoc.camPos, camPos[0], camPos[1], camPos[2]);
    gl.uniform1i(skyLoc.skyLog, skyLog);
    gl.uniform1iv(skyLoc.skyOffsets, skyOffsets);
    gl.uniform1f(skyLoc.skyVScale, SKY_V_SCALE);
    gl.uniform1i(skyLoc.clipEnabled, clipEnabled ? 1 : 0);
    gl.uniform4f(skyLoc.clipPlane, clipPlane[0], clipPlane[1], clipPlane[2], clipPlane[3]);
  }

  function drawWorldStack(wasm, stackId, camPos, yaw, view, viewProj, clipEnabled, clipPlane, includeTransNow) {
    const sp = wasm.sceneBuildSprites(camPos[0], camPos[1], camPos[2], yaw, stackId);
    const hasSp = sp && sp.totalVerts > 0;
    if (hasSp) uploadSprites(sp.bytes);

    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);

    bindMainUniforms(view, viewProj, clipEnabled, clipPlane);
    drawStackPass(stackId, PASS_OPAQUE);

    if (hasSp && sp.opaqueVerts > 0) {
      gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(spriteVao);
      gl.drawArrays(gl.TRIANGLES, 0, sp.opaqueVerts);
      gl.enable(gl.CULL_FACE);
    }

    gl.depthFunc(gl.LEQUAL);
    bindSkyUniforms(viewProj, camPos, clipEnabled, clipPlane);
    drawStackPass(stackId, PASS_SKY);
    gl.depthFunc(gl.LESS);

    if (includeTransNow) {
      drawTransStack(stackId, sp, view, viewProj, clipEnabled, clipPlane, false);
    }
    return sp;
  }

  function drawTransStack(stackId, sp, view, viewProj, clipEnabled, clipPlane, reuploadSprites) {
    bindMainUniforms(view, viewProj, clipEnabled, clipPlane);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);

    drawStackPass(stackId, PASS_TRANS);
    if (sp && sp.transVerts > 0) {
      if (reuploadSprites) uploadSprites(sp.bytes);
      gl.bindVertexArray(spriteVao);
      gl.drawArrays(gl.TRIANGLES, sp.opaqueVerts, sp.transVerts);
    }

    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
  }

  function render(wasm, cam, curStack, timeSec) {
    if (disposed || !sceneReady || !wasm.isReady()) return;

    const targetW = nativeRes ? Math.max(320, canvas.clientWidth | 0) : 640;
    const targetH = nativeRes ? Math.max(240, canvas.clientHeight | 0) : 480;
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ensureFbo(targetW, targetH);

    updateTileAnims(Math.floor(timeSec * 120));

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, atlasTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tileMetaTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, pluTex);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, palTex);

    const proj = mat4Perspective(FOV_Y_RAD, fboWidth / fboHeight, NEAR_Z, FAR_Z);
    const camPos = [cam.x, cam.y, cam.z];
    const view = mat4LookDir(camPos, cam.yaw, cam.pitch);
    const viewProj = mat4Mul(proj, view);
    const noClip = [0, 0, 0, 0];

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, fboWidth, fboHeight);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.stencilMask(0xff);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.clearColor(0.05, 0.04, 0.05, 1.0);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    // Defer curStack translucent surfaces until Step 7 so ROR portals never double-draw them.
    const mainSp = drawWorldStack(wasm, curStack, camPos, cam.yaw, view, viewProj, false, noClip, false);

    const activeLinks = rorLinks.filter((l) => l.srcStack === curStack && l.capCount > 0);
    // Preserve main stack sprites before ROR sub-passes reuse the shared sprite buffer.
    const step7Sp = activeLinks.length > 0 && mainSp && mainSp.transVerts > 0
      ? { opaqueVerts: mainSp.opaqueVerts, transVerts: mainSp.transVerts, bytes: mainSp.bytes.slice() }
      : mainSp;
    if (activeLinks.length > 0) {
      gl.enable(gl.STENCIL_TEST);
      for (const link of activeLinks) {
        gl.stencilMask(0xff);
        gl.stencilFunc(gl.ALWAYS, link.linkId, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        gl.colorMask(false, false, false, false);
        gl.depthMask(false);
        gl.depthFunc(gl.LESS);
        gl.enable(gl.CULL_FACE);
        gl.useProgram(maskProg);
        gl.uniformMatrix4fv(maskViewProjLoc, false, viewProj);
        gl.bindVertexArray(passVaos[PASS_ROR_CAP]);
        gl.drawArrays(gl.TRIANGLES, link.capStart, link.capCount);

        gl.stencilFunc(gl.EQUAL, link.linkId, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        gl.depthMask(true);
        gl.depthFunc(gl.ALWAYS);
        gl.disable(gl.CULL_FACE);
        gl.useProgram(depthClearProg);
        gl.bindVertexArray(depthClearVao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        gl.colorMask(true, true, true, true);
        gl.depthFunc(gl.LESS);
        gl.stencilMask(0x00);

        const sgn = link.direction === 0 ? -1 : 1;
        const camShifted = [
          camPos[0] + sgn * link.offsetGl[0],
          camPos[1] + sgn * link.offsetGl[1],
          camPos[2] + sgn * link.offsetGl[2],
        ];
        const clipPlane = link.direction === 0
          ? [0, -1, 0, link.clipY + CLIP_EPS]
          : [0, 1, 0, -link.clipY + CLIP_EPS];
        const viewShifted = mat4LookDir(camShifted, cam.yaw, cam.pitch);
        const viewProjShifted = mat4Mul(proj, viewShifted);
        drawWorldStack(wasm, link.dstStack, camShifted, cam.yaw, viewShifted, viewProjShifted, true, clipPlane, true);
      }
      gl.disable(gl.STENCIL_TEST);
      gl.stencilMask(0xff);
      gl.colorMask(true, true, true, true);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
    }

    drawTransStack(curStack, step7Sp, view, viewProj, false, noClip, activeLinks.length > 0);

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, fboWidth, fboHeight, 0, 0, canvas.width, canvas.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function clearScene() {
    sceneReady = false;
    sceneStats = null;
    drawRanges = [];
    rorLinks = [];
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearScene();
    animTiles = [];
    atlasLayers = 0;
    packedTileCount = 0;
    spriteVboCap = 0;
    tileCount = 0;
    if (fbo) gl.deleteFramebuffer(fbo);
    if (fboColor) gl.deleteRenderbuffer(fboColor);
    if (fboDepthStencil) gl.deleteRenderbuffer(fboDepthStencil);
    fbo = null;
    fboColor = null;
    fboDepthStencil = null;
    fboWidth = 0;
    fboHeight = 0;
    for (const vao of passVaos) gl.deleteVertexArray(vao);
    for (const vbo of passVbos) gl.deleteBuffer(vbo);
    gl.deleteVertexArray(spriteVao);
    gl.deleteBuffer(spriteVbo);
    gl.deleteVertexArray(depthClearVao);
    gl.deleteBuffer(depthClearVbo);
    gl.deleteTexture(atlasTex);
    gl.deleteTexture(tileMetaTex);
    gl.deleteTexture(pluTex);
    gl.deleteTexture(palTex);
    gl.deleteTexture(transTex);
    gl.deleteProgram(mainProg);
    gl.deleteProgram(skyProg);
    gl.deleteProgram(maskProg);
    gl.deleteProgram(depthClearProg);
  }

  initLookupTexDefaults();

  return {
    uploadPalettes,
    buildAtlas,
    uploadScene,
    render,
    clearScene,
    dispose,
    setPal: (palId) => { curPal = Math.max(0, Math.min(4, palId | 0)); },
    getPal: () => curPal,
    setNativeRes: (enabled) => { nativeRes = Boolean(enabled); },
    isNativeRes: () => nativeRes,
    setGlobalVis: (v) => { globalVis = v > 0 ? v : DEFAULT_GLOBAL_VIS; },
    isSceneReady: () => sceneReady,
    getInfo: () => ({
      atlasLayers,
      packedTileCount,
      animTileCount: animTiles.length,
      sceneStats,
      rorLinkCount: rorLinks.length,
    }),
  };
}
