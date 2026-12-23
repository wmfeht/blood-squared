// 2D QAV weapon overlay renderer sharing atlas, tile_meta, PLU, and PAL textures.

import { QAV_FRAG_SRC, QAV_VERT_SRC, createProgram } from "./gl_shaders.js";

const MAX_QAV_QUADS = 8;
const VERTS_PER_QUAD = 6;
const FLOATS_PER_VERT = 8;
const VERT_BYTES = FLOATS_PER_VERT * 4;
const MAX_VERTS = MAX_QAV_QUADS * VERTS_PER_QUAD;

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

  const bufBytes = new ArrayBuffer(MAX_VERTS * VERT_BYTES);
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

  function writeVert(vertIdx, vx, vy, u, v, tileId, palId, shade, flags) {
    const o = vertIdx * FLOATS_PER_VERT;
    f32[o] = vx / 160.0 - 1.0;
    f32[o + 1] = 1.0 - vy / 100.0;
    f32[o + 2] = u;
    f32[o + 3] = v;
    u32[o + 4] = tileId >>> 0;
    u32[o + 5] = palId >>> 0;
    f32[o + 6] = shade;
    u32[o + 7] = flags >>> 0;
  }

  function draw(quads, curPal) {
    if (!quads || quads.length === 0) return;

    let vertCount = 0;
    const count = Math.min(MAX_QAV_QUADS, quads.length);
    for (let i = 0; i < count; i++) {
      const q = quads[i];
      const metrics = atlas.getTileMetrics(q.tileId);
      if (metrics.width <= 0 || metrics.height <= 0) continue;

      const x0 = -metrics.width * 0.5 - metrics.xOfs;
      const x1 = metrics.width * 0.5 - metrics.xOfs;
      const rawYTop = -metrics.height * 0.5 - metrics.yOfs;
      const rawYBot = metrics.height * 0.5 - metrics.yOfs;
      // RS_YFLIP (bit1) negates local quad Y (reflecting yOfs about pivot) without flipping UV v.
      const yflip = (q.statFlags & 2) !== 0;
      const yTop = yflip ? -rawYTop : rawYTop;
      const yBot = yflip ? -rawYBot : rawYBot;

      const sx = q.scaleX;
      const sy = q.scaleY;
      const cosA = Math.cos(q.angleRad);
      const sinA = Math.sin(q.angleRad);
      const cx = q.centerX;
      const cy = q.centerY;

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

      writeVert(vertCount++, tl[0], tl[1], 0.0, 0.0, q.tileId, q.palId, q.shade, q.statFlags);
      writeVert(vertCount++, bl[0], bl[1], 0.0, 1.0, q.tileId, q.palId, q.shade, q.statFlags);
      writeVert(vertCount++, br[0], br[1], 1.0, 1.0, q.tileId, q.palId, q.shade, q.statFlags);
      writeVert(vertCount++, tl[0], tl[1], 0.0, 0.0, q.tileId, q.palId, q.shade, q.statFlags);
      writeVert(vertCount++, br[0], br[1], 1.0, 1.0, q.tileId, q.palId, q.shade, q.statFlags);
      writeVert(vertCount++, tr[0], tr[1], 1.0, 0.0, q.tileId, q.palId, q.shade, q.statFlags);
    }

    if (vertCount === 0) return;

    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, f32.subarray(0, vertCount * FLOATS_PER_VERT));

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

    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLES, 0, vertCount);

    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
  }

  function dispose() {
    gl.deleteVertexArray(vao);
    gl.deleteBuffer(vbo);
    gl.deleteProgram(prog);
  }

  return { draw, dispose };
}
