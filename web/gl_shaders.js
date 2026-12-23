// GLSL ES 3.00 shaders for indexed-palette WebGL2 rendering.

export const MAIN_VERT_SRC = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec2 a_uv;
layout(location = 2) in uint a_tile;
layout(location = 3) in uint a_flags;
layout(location = 4) in float a_shade;
layout(location = 5) in float a_vis;

uniform mat4 u_view_proj;
uniform mat4 u_view;

out vec3 v_world_pos;
out vec2 v_uv;
flat out uint v_tile;
flat out uint v_plu;
flat out uint v_trans;
out float v_shade;
out float v_vis;
out float v_view_dist;

void main() {
    vec4 view_pos = u_view * vec4(a_pos, 1.0);
    v_world_pos = a_pos;
    v_view_dist = -view_pos.z;
    v_uv = a_uv;
    v_tile = a_tile;
    v_plu = a_flags & 15u;
    v_trans = (a_flags >> 4u) & 3u;
    v_shade = a_shade;
    v_vis = a_vis;
    gl_Position = u_view_proj * vec4(a_pos, 1.0);
}
`;

export const MAIN_FRAG_SRC = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp usampler2DArray;

uniform usampler2DArray u_atlas;
uniform usampler2D u_tile_meta;
uniform usampler2DArray u_plu;
uniform sampler2D u_pal;
uniform int u_atlas_layers;
uniform float u_global_vis;
uniform float u_vis_scale;
uniform int u_cur_pal;
uniform int u_clip_enabled;
uniform vec4 u_clip_plane;

in vec3 v_world_pos;
in vec2 v_uv;
flat in uint v_tile;
flat in uint v_plu;
flat in uint v_trans;
in float v_shade;
in float v_vis;
in float v_view_dist;

out vec4 frag_color;

void main() {
    if (u_clip_enabled != 0 && dot(vec4(v_world_pos, 1.0), u_clip_plane) < 0.0) {
        discard;
    }
    int tid = int(min(v_tile, 5119u));
    uvec4 meta = texelFetch(u_tile_meta, ivec2(tid & 1023, tid >> 10), 0);
    int w_px = int(meta.b & 4095u);
    int h_px = int(meta.a);
    if (w_px <= 0 || h_px <= 0) {
        discard;
    }
    int layer = clamp(int(meta.b >> 12u), 0, max(u_atlas_layers - 1, 0));
    ivec2 origin = ivec2(int(meta.r), int(meta.g));
    vec2 local = fract(v_uv);
    ivec2 tex_xy = clamp(
        origin + clamp(ivec2(floor(local * vec2(float(w_px), float(h_px)))), ivec2(0), ivec2(w_px - 1, h_px - 1)),
        ivec2(0),
        ivec2(2047)
    );
    uint raw_idx = texelFetch(u_atlas, ivec3(tex_xy, layer), 0).r;
    if (raw_idx == 255u) {
        discard;
    }

    float comb_vis = u_global_vis * (v_vis == 0.0 ? 16.0 : mod(v_vis + 16.0, 256.0));
    float dist_build = v_view_dist * 64.0;
    int shade_row = clamp(int(floor(v_shade + dist_build * comb_vis * u_vis_scale)), 0, 63);

    int plu_id = clamp(int(v_plu), 0, 14);
    int pal_row = clamp(u_cur_pal, 0, 4);
    uint shaded_idx = texelFetch(u_plu, ivec3(int(raw_idx), shade_row, plu_id), 0).r;
    vec3 rgb = texelFetch(u_pal, ivec2(int(shaded_idx), pal_row), 0).rgb;

    // Matches NBlood screen.cpp:198-203 (bloodglblend: 1/3 and 2/3).
    float alpha = (v_trans == 1u) ? (1.0 / 3.0) : ((v_trans == 2u) ? (2.0 / 3.0) : 1.0);
    frag_color = vec4(rgb, alpha);
}
`;

export const SKY_VERT_SRC = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec3 a_pos;
layout(location = 2) in uint a_tile;

uniform mat4 u_view_proj;

out vec3 v_world_pos;
flat out uint v_tile;

void main() {
    v_world_pos = a_pos;
    v_tile = a_tile;
    gl_Position = u_view_proj * vec4(a_pos, 1.0);
}
`;

export const SKY_FRAG_SRC = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp usampler2DArray;

uniform usampler2DArray u_atlas;
uniform usampler2D u_tile_meta;
uniform sampler2D u_pal;
uniform int u_atlas_layers;
uniform int u_cur_pal;
uniform vec3 u_cam_pos;
uniform int u_sky_log;
uniform int u_sky_offsets[16];
uniform float u_sky_v_scale;
uniform int u_clip_enabled;
uniform vec4 u_clip_plane;

in vec3 v_world_pos;
flat in uint v_tile;

out vec4 frag_color;

const float PI = 3.141592653589793;

void main() {
    if (u_clip_enabled != 0 && dot(vec4(v_world_pos, 1.0), u_clip_plane) < 0.0) {
        discard;
    }
    vec3 to_frag = v_world_pos - u_cam_pos;
    float to_len = length(to_frag);
    vec3 ray = (to_len < 1e-5) ? vec3(0.0, 1.0, 0.0) : (to_frag / to_len);
    float xz_len = length(ray.xz);
    float az = (xz_len < 1e-4) ? 0.0 : fract((atan(ray.z, ray.x) + PI) / (2.0 * PI));
    int sky_count = 1 << clamp(u_sky_log, 0, 4);
    int slot = int(floor(az * float(sky_count))) & (sky_count - 1);
    int tile_id = clamp(int(min(v_tile, 5119u)) + clamp(u_sky_offsets[slot], -5119, 5119), 0, 5119);

    uvec4 meta = texelFetch(u_tile_meta, ivec2(tile_id & 1023, tile_id >> 10), 0);
    int w_px = int(meta.b & 4095u);
    int h_px = int(meta.a);
    if (w_px <= 0 || h_px <= 0) {
        discard;
    }
    int layer = clamp(int(meta.b >> 12u), 0, max(u_atlas_layers - 1, 0));
    ivec2 origin = ivec2(int(meta.r), int(meta.g));
    float u_local = fract(az * float(sky_count));
    float v_local = clamp(0.5 - (asin(clamp(ray.y, -1.0, 1.0)) / (0.5 * PI)) * u_sky_v_scale, 0.0, 1.0);
    ivec2 tex_xy = clamp(
        origin + clamp(ivec2(floor(vec2(u_local, v_local) * vec2(float(w_px), float(h_px)))), ivec2(0), ivec2(w_px - 1, h_px - 1)),
        ivec2(0),
        ivec2(2047)
    );
    uint raw_idx = texelFetch(u_atlas, ivec3(tex_xy, layer), 0).r;
    if (raw_idx == 255u) {
        discard;
    }
    int pal_row = clamp(u_cur_pal, 0, 4);
    vec3 rgb = texelFetch(u_pal, ivec2(int(raw_idx), pal_row), 0).rgb;
    frag_color = vec4(rgb, 1.0);
}
`;

export const MASK_VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec3 a_pos;

uniform mat4 u_view_proj;

void main() {
    gl_Position = u_view_proj * vec4(a_pos, 1.0);
}
`;

export const MASK_FRAG_SRC = `#version 300 es
precision highp float;

out vec4 frag_color;

void main() {
    frag_color = vec4(0.0);
}
`;

export const DEPTH_CLEAR_VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_ndc;

void main() {
    gl_Position = vec4(a_ndc, 1.0, 1.0);
}
`;

export const DEPTH_CLEAR_FRAG_SRC = `#version 300 es
precision highp float;

out vec4 frag_color;

void main() {
    frag_color = vec4(0.0);
}
`;

export const QAV_VERT_SRC = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 a_ndc;
layout(location = 1) in vec2 a_uv;
layout(location = 2) in uint a_tile;
layout(location = 3) in uint a_plu;
layout(location = 4) in float a_shade;
layout(location = 5) in uint a_flags;

out vec2 v_uv;
flat out uint v_tile;
flat out uint v_plu;
out float v_shade;
flat out uint v_flags;

void main() {
    v_uv = a_uv;
    v_tile = a_tile;
    v_plu = a_plu;
    v_shade = a_shade;
    v_flags = a_flags;
    gl_Position = vec4(a_ndc, 0.0, 1.0);
}
`;

export const QAV_FRAG_SRC = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp usampler2DArray;

uniform usampler2DArray u_atlas;
uniform usampler2D u_tile_meta;
uniform usampler2DArray u_plu;
uniform sampler2D u_pal;
uniform int u_atlas_layers;
uniform int u_cur_pal;

in vec2 v_uv;
flat in uint v_tile;
flat in uint v_plu;
in float v_shade;
flat in uint v_flags;

out vec4 frag_color;

void main() {
    int tid = int(min(v_tile, 5119u));
    uvec4 meta = texelFetch(u_tile_meta, ivec2(tid & 1023, tid >> 10), 0);
    int w_px = int(meta.b & 4095u);
    int h_px = int(meta.a);
    if (w_px <= 0 || h_px <= 0) {
        discard;
    }
    int layer = clamp(int(meta.b >> 12u), 0, max(u_atlas_layers - 1, 0));
    ivec2 origin = ivec2(int(meta.r), int(meta.g));
    // CPU already negates local quad Y for bit1 (RS_YFLIP); only flip U here for bit0.
    float u_coord = ((v_flags & 1u) != 0u) ? (1.0 - v_uv.x) : v_uv.x;
    vec2 local = clamp(vec2(u_coord, v_uv.y), vec2(0.0), vec2(1.0));
    ivec2 tex_xy = clamp(
        origin + clamp(ivec2(floor(local * vec2(float(w_px), float(h_px)))), ivec2(0), ivec2(w_px - 1, h_px - 1)),
        ivec2(0),
        ivec2(2047)
    );
    uint raw_idx = texelFetch(u_atlas, ivec3(tex_xy, layer), 0).r;
    if (raw_idx == 255u) {
        discard;
    }
    // Negative QAV shade (e.g. SHOTF3 -128) clamps to row 0 (fullbright).
    int shade_row = clamp(int(floor(v_shade)), 0, 63);
    int plu_id = clamp(int(v_plu), 0, 14);
    int pal_row = clamp(u_cur_pal, 0, 4);
    uint shaded_idx = texelFetch(u_plu, ivec3(int(raw_idx), shade_row, plu_id), 0).r;
    vec3 rgb = texelFetch(u_pal, ivec2(int(shaded_idx), pal_row), 0).rgb;
    float alpha = ((v_flags & 4u) != 0u) ? (1.0 / 3.0) : (((v_flags & 8u) != 0u) ? (2.0 / 3.0) : 1.0);
    frag_color = vec4(rgb, alpha);
}
`;

export const TINT_VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_ndc;

void main() {
    gl_Position = vec4(a_ndc, 0.0, 1.0);
}
`;

export const TINT_FRAG_SRC = `#version 300 es
precision highp float;

uniform vec3 u_tint_rgb;
out vec4 frag_color;

void main() {
    frag_color = vec4(u_tint_rgb, 0.0);
}
`;

export function compileShader(gl, type, source, label) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error(`Failed to allocate shader (${label}).`);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || "unknown error";
    gl.deleteShader(shader);
    throw new Error(`Shader compile error (${label}): ${log}`);
  }
  return shader;
}

export function createProgram(gl, vertSrc, fragSrc, label) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc, `${label}.vert`);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc, `${label}.frag`);
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error(`Failed to allocate program (${label}).`);
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || "unknown error";
    gl.deleteProgram(prog);
    throw new Error(`Program link error (${label}): ${log}`);
  }
  return prog;
}
