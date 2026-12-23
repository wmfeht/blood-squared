// R8UI indexed-palette framebuffer and TRANS.TLU backdrop copy/resolve pass for WebGL2.

import {
  DEPTH_CLEAR_IDX_FRAG_SRC,
  DEPTH_CLEAR_VERT_SRC,
  MAIN_IDX_FRAG_SRC,
  MAIN_VERT_SRC,
  MASK_IDX_FRAG_SRC,
  MASK_VERT_SRC,
  RESOLVE_FRAG_SRC,
  RESOLVE_VERT_SRC,
  SKY_IDX_FRAG_SRC,
  SKY_VERT_SRC,
  createProgram,
} from "./gl_shaders.js";

function createNearestR8uiTex(gl, w, h) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, w, h, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, null);
  return tex;
}

export function createGlTrans(gl) {
  const mainProg = createProgram(gl, MAIN_VERT_SRC, MAIN_IDX_FRAG_SRC, "mainIdx");
  const skyProg = createProgram(gl, SKY_VERT_SRC, SKY_IDX_FRAG_SRC, "skyIdx");
  const maskProg = createProgram(gl, MASK_VERT_SRC, MASK_IDX_FRAG_SRC, "maskIdx");
  const depthClearProg = createProgram(gl, DEPTH_CLEAR_VERT_SRC, DEPTH_CLEAR_IDX_FRAG_SRC, "depthClearIdx");
  const resolveProg = createProgram(gl, RESOLVE_VERT_SRC, RESOLVE_FRAG_SRC, "resolve");

  const mainLoc = {
    viewProj: gl.getUniformLocation(mainProg, "u_view_proj"),
    view: gl.getUniformLocation(mainProg, "u_view"),
    sectorFx: gl.getUniformLocation(mainProg, "u_sector_fx"),
    isSprite: gl.getUniformLocation(mainProg, "u_is_sprite"),
    atlas: gl.getUniformLocation(mainProg, "u_atlas"),
    tileMeta: gl.getUniformLocation(mainProg, "u_tile_meta"),
    plu: gl.getUniformLocation(mainProg, "u_plu"),
    trans: gl.getUniformLocation(mainProg, "u_trans"),
    backdrop: gl.getUniformLocation(mainProg, "u_backdrop"),
    useTrans: gl.getUniformLocation(mainProg, "u_use_trans"),
    atlasLayers: gl.getUniformLocation(mainProg, "u_atlas_layers"),
    globalVis: gl.getUniformLocation(mainProg, "u_global_vis"),
    visScale: gl.getUniformLocation(mainProg, "u_vis_scale"),
    clipEnabled: gl.getUniformLocation(mainProg, "u_clip_enabled"),
    clipPlane: gl.getUniformLocation(mainProg, "u_clip_plane"),
  };

  const skyLoc = {
    viewProj: gl.getUniformLocation(skyProg, "u_view_proj"),
    atlas: gl.getUniformLocation(skyProg, "u_atlas"),
    tileMeta: gl.getUniformLocation(skyProg, "u_tile_meta"),
    atlasLayers: gl.getUniformLocation(skyProg, "u_atlas_layers"),
    camPos: gl.getUniformLocation(skyProg, "u_cam_pos"),
    skyLog: gl.getUniformLocation(skyProg, "u_sky_log"),
    skyOffsets: gl.getUniformLocation(skyProg, "u_sky_offsets"),
    skyVScale: gl.getUniformLocation(skyProg, "u_sky_v_scale"),
    clipEnabled: gl.getUniformLocation(skyProg, "u_clip_enabled"),
    clipPlane: gl.getUniformLocation(skyProg, "u_clip_plane"),
  };

  const maskViewProjLoc = gl.getUniformLocation(maskProg, "u_view_proj");
  const resolveLoc = {
    idxTex: gl.getUniformLocation(resolveProg, "u_idx_tex"),
    pal: gl.getUniformLocation(resolveProg, "u_pal"),
    curPal: gl.getUniformLocation(resolveProg, "u_cur_pal"),
  };

  const bgClearBuf = new Uint32Array([0, 0, 0, 0]);
  let fboIdx = null;
  let idxTex = null;
  let fboIdxCopyFbo = null;
  let idxCopyTex = null;
  let curW = 0;
  let curH = 0;
  let supported = true;

  function destroyTargets() {
    if (fboIdx) gl.deleteFramebuffer(fboIdx);
    if (idxTex) gl.deleteTexture(idxTex);
    if (fboIdxCopyFbo) gl.deleteFramebuffer(fboIdxCopyFbo);
    if (idxCopyTex) gl.deleteTexture(idxCopyTex);
    fboIdx = null;
    idxTex = null;
    fboIdxCopyFbo = null;
    idxCopyTex = null;
    curW = 0;
    curH = 0;
  }

  function ensure(w, h, sharedDepthStencil) {
    if (!supported) return false;
    if (fboIdx && fboIdxCopyFbo && curW === w && curH === h) return true;
    destroyTargets();

    // Allocate and leave idxCopyTex on TEXTURE6 so other texture units are never clobbered.
    gl.activeTexture(gl.TEXTURE6);
    idxTex = createNearestR8uiTex(gl, w, h);
    fboIdx = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboIdx);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, idxTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, sharedDepthStencil);
    const idxStatus = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

    idxCopyTex = createNearestR8uiTex(gl, w, h);
    fboIdxCopyFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboIdxCopyFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, idxCopyTex, 0);
    const copyStatus = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (idxStatus !== gl.FRAMEBUFFER_COMPLETE || copyStatus !== gl.FRAMEBUFFER_COMPLETE) {
      destroyTargets();
      supported = false;
      return false;
    }
    gl.bindTexture(gl.TEXTURE_2D, idxCopyTex);
    curW = w;
    curH = h;
    return true;
  }

  function beginFrame(bgIdx = 0) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboIdx);
    gl.viewport(0, 0, curW, curH);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.stencilMask(0xff);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    bgClearBuf[0] = bgIdx & 0xff;
    gl.clearBufferuiv(gl.COLOR, 0, bgClearBuf);
    gl.clearStencil(0);
    gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    // Keep TEXTURE6 bound to idxCopyTex (never idxTex) to prevent feedback loops with fboIdx.
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, idxCopyTex);
  }

  function copyBackdrop() {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fboIdx);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fboIdxCopyFbo);
    gl.blitFramebuffer(0, 0, curW, curH, 0, 0, curW, curH, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboIdx);
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, idxCopyTex);
  }

  function resolveTo(targetFbo, fullscreenVao, curPal) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, curW, curH);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.colorMask(true, true, true, true);
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, idxTex);
    gl.useProgram(resolveProg);
    gl.uniform1i(resolveLoc.idxTex, 6);
    gl.uniform1i(resolveLoc.pal, 3);
    gl.uniform1i(resolveLoc.curPal, curPal);
    gl.bindVertexArray(fullscreenVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, idxCopyTex);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
  }

  function dispose() {
    destroyTargets();
    gl.deleteProgram(mainProg);
    gl.deleteProgram(skyProg);
    gl.deleteProgram(maskProg);
    gl.deleteProgram(depthClearProg);
    gl.deleteProgram(resolveProg);
  }

  return {
    ensure,
    beginFrame,
    copyBackdrop,
    resolveTo,
    dispose,
    isSupported: () => supported,
    mainProg,
    mainLoc,
    skyProg,
    skyLoc,
    maskProg,
    maskViewProjLoc,
    depthClearProg,
  };
}
