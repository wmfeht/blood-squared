// 2D QAV weapon overlay and UI status-bar quad renderer sharing atlas, tile_meta, PLU, and PAL textures.

import { QAV_FRAG_SRC, QAV_VERT_SRC, createProgram } from "./gl_shaders.js";

const MAX_QAV_QUADS = 8;
export const MAX_UI_QUADS = 128;
const VERTS_PER_QUAD = 6;
const FLOATS_PER_VERT = 8;
const VERT_BYTES = FLOATS_PER_VERT * 4;

export function createGlQav(gl, atlas) {
  const prog = createProgram(gl, QAV_VERT_SRC, QAV_FRAG_SRC, "qav");
  const loc = {
    atlas: gl.getUniformLocation(prog, "u_atlas"),
    tileMeta: gl.getUniformLocation(prog, "u_tile_meta"),
    plu: gl.getUniformLocation(prog, "u_plu"),
    pal: gl.getUniformLocation(prog, "u_pal"),
    atlasLayers: gl.getUniformLocation(prog, "u_atlas_layers"),
    curPal: gl.getUniformLocation(prog, "u_cur_pal"),
  };

  function createQuadBatch(maxQuads) {
    const bufBytes = new ArrayBuffer(maxQuads * VERTS_PER_QUAD * VERT_BYTES);
    const f32 = new Float32Array(bufBytes);
    const u32 = new Uint32Array(bufBytes);
    const vbo = gl.createBuffer();
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, bufBytes.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, VERT_BYTES, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, VERT_BYTES, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, VERT_BYTES, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, VERT_BYTES, 20);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, VERT_BYTES, 24);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribIPointer(5, 1, gl.UNSIGNED_INT, VERT_BYTES, 28);
    gl.bindVertexArray(null);
    return { maxQuads, f32, u32, vbo, vao };
  }

  const qavBatch = createQuadBatch(MAX_QAV_QUADS);
  const uiBatch = createQuadBatch(MAX_UI_QUADS);

  function writeVert(batch, vertIdx, vx, vy, u, v, tileId, palId, shade, flags) {
    const o = vertIdx * FLOATS_PER_VERT;
    batch.f32[o] = vx / 160.0 - 1.0;
    batch.f32[o + 1] = 1.0 - vy / 100.0;
    batch.f32[o + 2] = u;
    batch.f32[o + 3] = v;
    batch.u32[o + 4] = tileId >>> 0;
    batch.u32[o + 5] = palId >>> 0;
    batch.f32[o + 6] = shade;
    batch.u32[o + 7] = flags >>> 0;
  }

  function emitQuad(batch, vertCount, q) {
    const metrics = atlas.getTileMetrics(q.tileId);
    if (metrics.width <= 0 || metrics.height <= 0) return vertCount;

    const shade = q.shade ?? 0;
    const palId = q.palId ?? 0;
    const statFlags = q.statFlags ?? 0;

    if (q.x !== undefined && q.y !== undefined) {
      const baseW = q.w ?? metrics.width;
      const baseH = q.h ?? metrics.height;
      const crop = q.cropRatioX !== undefined ? Math.max(0, Math.min(1, q.cropRatioX)) : null;
      const u0 = q.u0 ?? 0.0;
      const v0 = q.v0 ?? 0.0;
      const u1 = q.u1 ?? (crop !== null ? crop : 1.0);
      const v1 = q.v1 ?? 1.0;
      const drawW = crop !== null ? baseW * crop : baseW;
      if (drawW <= 0 || baseH <= 0 || u1 <= u0 || v1 <= v0) return vertCount;

      const x0 = q.x;
      const y0 = q.y;
      const x1 = x0 + drawW;
      const y1 = y0 + baseH;

      writeVert(batch, vertCount++, x0, y0, u0, v0, q.tileId, palId, shade, statFlags);
      writeVert(batch, vertCount++, x0, y1, u0, v1, q.tileId, palId, shade, statFlags);
      writeVert(batch, vertCount++, x1, y1, u1, v1, q.tileId, palId, shade, statFlags);
      writeVert(batch, vertCount++, x0, y0, u0, v0, q.tileId, palId, shade, statFlags);
      writeVert(batch, vertCount++, x1, y1, u1, v1, q.tileId, palId, shade, statFlags);
      writeVert(batch, vertCount++, x1, y0, u1, v0, q.tileId, palId, shade, statFlags);
      return vertCount;
    }

    const x0 = -metrics.width * 0.5 - metrics.xOfs;
    const x1 = metrics.width * 0.5 - metrics.xOfs;
    const rawYTop = -metrics.height * 0.5 - metrics.yOfs;
    const rawYBot = metrics.height * 0.5 - metrics.yOfs;
    // RS_YFLIP (bit1) negates local quad Y (reflecting yOfs about pivot) without flipping UV v.
    const yflip = (statFlags & 2) !== 0;
    const yTop = yflip ? -rawYTop : rawYTop;
    const yBot = yflip ? -rawYBot : rawYBot;

    const sx = q.scaleX ?? 1.0;
    const sy = q.scaleY ?? 1.0;
    const angle = q.angleRad ?? 0.0;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const cx = q.centerX;
    const cy = q.centerY;
    const u0 = q.u0 ?? 0.0;
    const v0 = q.v0 ?? 0.0;
    const u1 = q.u1 ?? 1.0;
    const v1 = q.v1 ?? 1.0;

    // Rotate in virtual 320x200 Y-down space before NDC aspect scaling.
    const transform = (lx, ly) => {
      const slx = lx * sx;
      const sly = ly * sy;
      return [cx + slx * cosA - sly * sinA, cy + slx * sinA + sly * cosA];
    };

    const tl = transform(x0, yTop);
    const tr = transform(x1, yTop);
    const br = transform(x1, yBot);
    const bl = transform(x0, yBot);

    writeVert(batch, vertCount++, tl[0], tl[1], u0, v0, q.tileId, palId, shade, statFlags);
    writeVert(batch, vertCount++, bl[0], bl[1], u0, v1, q.tileId, palId, shade, statFlags);
    writeVert(batch, vertCount++, br[0], br[1], u1, v1, q.tileId, palId, shade, statFlags);
    writeVert(batch, vertCount++, tl[0], tl[1], u0, v0, q.tileId, palId, shade, statFlags);
    writeVert(batch, vertCount++, br[0], br[1], u1, v1, q.tileId, palId, shade, statFlags);
    writeVert(batch, vertCount++, tr[0], tr[1], u1, v0, q.tileId, palId, shade, statFlags);
    return vertCount;
  }

  function drawBatch(batch, quads, curPal) {
    if (!quads || quads.length === 0) return;

    let vertCount = 0;
    const count = Math.min(batch.maxQuads, quads.length);
    for (let i = 0; i < count; i++) {
      vertCount = emitQuad(batch, vertCount, quads[i]);
    }
    if (vertCount === 0) return;

    gl.bindBuffer(gl.ARRAY_BUFFER, batch.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, batch.f32.subarray(0, vertCount * FLOATS_PER_VERT));

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(prog);
    gl.uniform1i(loc.atlas, 0);
    gl.uniform1i(loc.tileMeta, 1);
    gl.uniform1i(loc.plu, 2);
    gl.uniform1i(loc.pal, 3);
    gl.uniform1i(loc.atlasLayers, atlas.getAtlasLayers());
    gl.uniform1i(loc.curPal, curPal);

    gl.bindVertexArray(batch.vao);
    gl.drawArrays(gl.TRIANGLES, 0, vertCount);

    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
  }

  function draw(quads, curPal) {
    drawBatch(qavBatch, quads, curPal);
  }

  function drawUi(quads, curPal) {
    drawBatch(uiBatch, quads, curPal);
  }

  function dispose() {
    gl.deleteVertexArray(qavBatch.vao);
    gl.deleteBuffer(qavBatch.vbo);
    gl.deleteVertexArray(uiBatch.vao);
    gl.deleteBuffer(uiBatch.vbo);
    gl.deleteProgram(prog);
  }

  return { draw, drawUi, dispose };
}
