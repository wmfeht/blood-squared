// Indexed-palette WebGL2 renderer coordinating atlas, ROR stencil portals, dirty VBO patches, and QAV overlays.

import { createGlAtlas } from "./gl_atlas.js";
import { createGlQav } from "./gl_qav.js";
import {
  DEPTH_CLEAR_FRAG_SRC,
  DEPTH_CLEAR_VERT_SRC,
  MAIN_FRAG_SRC,
  MAIN_VERT_SRC,
  MASK_FRAG_SRC,
  MASK_VERT_SRC,
  SKY_FRAG_SRC,
  SKY_VERT_SRC,
  TINT_FRAG_SRC,
  TINT_VERT_SRC,
  createProgram,
} from "./gl_shaders.js";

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

  const atlas = createGlAtlas(gl);
  const qav = createGlQav(gl, atlas);

  const mainProg = createProgram(gl, MAIN_VERT_SRC, MAIN_FRAG_SRC, "main");
  const skyProg = createProgram(gl, SKY_VERT_SRC, SKY_FRAG_SRC, "sky");
  const maskProg = createProgram(gl, MASK_VERT_SRC, MASK_FRAG_SRC, "mask");
  const depthClearProg = createProgram(gl, DEPTH_CLEAR_VERT_SRC, DEPTH_CLEAR_FRAG_SRC, "depthClear");
  const tintProg = createProgram(gl, TINT_VERT_SRC, TINT_FRAG_SRC, "tint");
  const maskViewProjLoc = gl.getUniformLocation(maskProg, "u_view_proj");
  const tintRgbLoc = gl.getUniformLocation(tintProg, "u_tint_rgb");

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

  let fbo = null;
  let fboColor = null;
  let fboDepthStencil = null;
  let fboWidth = 0;
  let fboHeight = 0;
  let nativeRes = false;

  let curPal = 0;
  let globalVis = DEFAULT_GLOBAL_VIS;
  let skyLog = 0;
  let skyOffsets = new Int32Array(16);

  let sceneReady = false;
  let disposed = false;
  let sceneStats = null;
  let drawRanges = [];
  let rorLinks = [];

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
    if (!disposed) atlas.uploadPalettes(wasm);
  }

  function buildAtlas(wasm) {
    if (!disposed) atlas.buildAtlas(wasm);
  }

  function refreshSceneBuffers(wasm) {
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
        gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.DYNAMIC_DRAW);
      } else {
        gl.bufferData(gl.ARRAY_BUFFER, 0, gl.DYNAMIC_DRAW);
      }
    }
    sceneReady = true;
    return 0;
  }

  function uploadScene(wasm) {
    if (disposed) return -1;
    const rc = wasm.sceneBuild();
    if (rc === undefined || rc < 0) {
      sceneReady = false;
      return rc ?? -1;
    }
    return refreshSceneBuffers(wasm);
  }

  function syncDirtyScene(wasm) {
    if (disposed || !sceneReady || !wasm.isReady()) return;
    const dirty = wasm.sceneDirtyRanges();
    if (!dirty) return;
    if (dirty.overflow) {
      refreshSceneBuffers(wasm);
      return;
    }
    for (const r of dirty.ranges) {
      if (r.pass < 0 || r.pass >= 4 || r.countVert <= 0) continue;
      const bytes = wasm.sceneCopyVertsRange(r.pass, r.startVert, r.countVert);
      if (bytes.byteLength !== r.countVert * VERTEX_BYTES) {
        refreshSceneBuffers(wasm);
        return;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, passVbos[r.pass]);
      gl.bufferSubData(gl.ARRAY_BUFFER, r.startVert * VERTEX_BYTES, bytes);
    }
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
    gl.uniform1i(mainLoc.atlasLayers, atlas.getAtlasLayers());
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
    gl.uniform1i(skyLoc.atlasLayers, atlas.getAtlasLayers());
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

  function drawScreenTint(tint) {
    if (!tint) return;
    const pain = Math.max(0, Math.min(tint.pain || 0, 85));
    const pickup = Math.max(0, tint.pickup || 0);
    const blind = Math.max(0, tint.blind || 0);
    const choke = Math.max(0, tint.choke || 0);
    const clampDelta = (v) => Math.max(-255, Math.min(255, v));
    const r = clampDelta(pickup + pain * 2 - blind - (choke >> 6));
    const g = clampDelta(pickup - pain * 3 - blind - (choke >> 5));
    const b = clampDelta(-pickup - pain * 3 - blind - (choke >> 6));
    const addR = Math.max(0, r) / 255;
    const addG = Math.max(0, g) / 255;
    const addB = Math.max(0, b) / 255;
    const subR = Math.max(0, -r) / 255;
    const subG = Math.max(0, -g) / 255;
    const subB = Math.max(0, -b) / 255;
    const hasAdd = addR > 0 || addG > 0 || addB > 0;
    const hasSub = subR > 0 || subG > 0 || subB > 0;
    if (!hasAdd && !hasSub) return;

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(tintProg);
    gl.bindVertexArray(depthClearVao);

    if (hasAdd) {
      gl.blendEquation(gl.FUNC_ADD);
      gl.uniform3f(tintRgbLoc, addR, addG, addB);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    if (hasSub) {
      gl.blendEquation(gl.FUNC_REVERSE_SUBTRACT);
      gl.uniform3f(tintRgbLoc, subR, subG, subB);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
  }

  function render(wasm, cam, curStack, timeSec, qavQuads = null, hudQuads = null, screenTint = null) {
    if (disposed || !sceneReady || !wasm.isReady()) return;

    const targetW = nativeRes ? Math.max(320, canvas.clientWidth | 0) : 640;
    const targetH = nativeRes ? Math.max(240, canvas.clientHeight | 0) : 480;
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ensureFbo(targetW, targetH);

    atlas.updateTileAnims(Math.floor(timeSec * 120));
    atlas.bindTextures();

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

    // Defer curStack translucent surfaces until after ROR passes so portals never double-draw them.
    const mainSp = drawWorldStack(wasm, curStack, camPos, cam.yaw, view, viewProj, false, noClip, false);

    const activeLinks = rorLinks.filter((l) => l.srcStack === curStack && l.capCount > 0);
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

        gl.stencilFunc(gl.EQUAL, link.linkId, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        gl.stencilMask(0x00);
        gl.colorMask(false, false, false, false);
        gl.depthMask(true);
        gl.depthFunc(gl.ALWAYS);
        gl.enable(gl.CULL_FACE);
        gl.useProgram(maskProg);
        gl.uniformMatrix4fv(maskViewProjLoc, false, viewProj);
        gl.bindVertexArray(passVaos[PASS_ROR_CAP]);
        gl.drawArrays(gl.TRIANGLES, link.capStart, link.capCount);
        gl.colorMask(true, true, true, true);
      }
      gl.disable(gl.STENCIL_TEST);
      gl.stencilMask(0xff);
      gl.colorMask(true, true, true, true);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      drawTransStack(curStack, step7Sp, view, viewProj, false, noClip, true);
    } else {
      drawTransStack(curStack, step7Sp, view, viewProj, false, noClip, false);
    }
    if (qavQuads && qavQuads.length > 0) {
      qav.draw(qavQuads, curPal);
    }
    if (hudQuads && hudQuads.length > 0) {
      qav.drawUi(hudQuads, curPal);
    }
    if (screenTint) {
      drawScreenTint(screenTint);
    }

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
    spriteVboCap = 0;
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
    gl.deleteProgram(mainProg);
    gl.deleteProgram(skyProg);
    gl.deleteProgram(maskProg);
    gl.deleteProgram(depthClearProg);
    gl.deleteProgram(tintProg);
    qav.dispose();
    atlas.dispose();
  }

  return {
    uploadPalettes,
    buildAtlas,
    uploadScene,
    refreshSceneBuffers,
    syncDirtyScene,
    render,
    clearScene,
    dispose,
    getAtlas: () => atlas,
    setPal: (palId) => { curPal = Math.max(0, Math.min(4, palId | 0)); },
    getPal: () => curPal,
    setNativeRes: (enabled) => { nativeRes = Boolean(enabled); },
    isNativeRes: () => nativeRes,
    setGlobalVis: (v) => { globalVis = v > 0 ? v : DEFAULT_GLOBAL_VIS; },
    isSceneReady: () => sceneReady,
    getInfo: () => ({
      atlasLayers: atlas.getAtlasLayers(),
      packedTileCount: atlas.getPackedTileCount(),
      animTileCount: atlas.getAnimTileCount(),
      sceneStats,
      rorLinkCount: rorLinks.length,
    }),
  };
}
