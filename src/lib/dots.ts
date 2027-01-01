// The cover as a grid of light points, one WebGL2 draw call. The size of a point follows the brightness there;
// `ring` is read by distance from the middle, so each beat runs outward.

/** CSS px between points. */
const PITCH = 10;
const TEX = 512;

const VERTEX = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
out vec4 o;
uniform vec2 size, cells, crop;
uniform float t, mid, high, blend, lod, ring[32];
uniform sampler2D before, after;

float noise(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
vec3 cover(vec2 p, float l) {
  p = (p - 0.5) * crop + 0.5;
  p.y = 1.0 - p.y;
  return mix(textureLod(before, p, l).rgb, textureLod(after, p, l).rgb, blend);
}
float beat(float x) {
  x = clamp(x, 0.0, 1.0) * 31.0;
  int i = int(x);
  return mix(ring[i], ring[min(31, i + 1)], fract(x));
}

void main() {
  vec2 uv = gl_FragCoord.xy / size;
  vec2 g = floor(uv * cells) + 0.5;
  vec2 at = g / cells;
  vec2 from = (at - 0.5) * size;
  float w = beat(length(from) / (0.5 * length(size)));
  vec2 dir = from / max(0.001, length(from));
  vec3 c = cover(at - dir * w * 0.035, lod);
  float grey = dot(c, vec3(0.3, 0.59, 0.11));
  c = max(vec3(0.0), mix(vec3(grey), c, 1.3));
  // dark parts are opened up so their shapes read, and a black cover still shows points
  c *= 1.0 + 1.5 * max(0.0, 1.0 - grey * 3.0);
  c += max(0.0, 0.24 - grey) * vec3(0.8, 0.85, 1.05);
  float l = dot(c, vec3(0.3, 0.59, 0.11));
  // a few points at a time catch the high tones
  float spark = high * step(0.86, noise(g)) * pow(max(0.0, sin(t * 3.0 + noise(g.yx) * 40.0)), 6.0);
  vec2 cell = size / cells;
  float unit = min(cell.x, cell.y);
  vec2 f = (uv * cells - g) * cell / unit - dir * w * 0.16;
  float d = length(f);
  // never wider than this, so gaps stay on a white cover
  float r = min(0.465, 0.12 + 0.23 * sqrt(l) + 0.27 * w * (0.45 + l) + 0.05 * spark);
  float aa = 0.75 / unit;
  float dot_ = smoothstep(r + aa, r - aa, d);
  vec3 ground = cover(at, 6.0) * 0.1 + 0.012;
  float halo = exp(-d * d * 9.0) * (0.07 + 0.4 * w) * (0.3 + l);
  float light = 0.82 + 0.12 * mid + 1.1 * w + 0.7 * spark;
  o = vec4(ground + c * (dot_ * light + halo), 1.0);
  o.rgb += (noise(gl_FragCoord.xy) - 0.5) * 0.012;
}`;

export type Frame = { t: number; mid: number; high: number; blend: number; ring: Float32Array };

/** A square copy of the picture, cropped to its middle; without one, a quiet slate field. */
export function square(img: HTMLImageElement | null): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = TEX;
  const ctx = canvas.getContext("2d")!;
  if (img) {
    // crop by placing the whole picture: a source rectangle goes wrong for an SVG with no size of its own
    const w = img.naturalWidth || TEX;
    const h = img.naturalHeight || TEX;
    const scale = TEX / Math.min(w, h);
    ctx.drawImage(img, (TEX - w * scale) / 2, (TEX - h * scale) / 2, w * scale, h * scale);
  } else {
    const field = ctx.createRadialGradient(TEX * 0.5, TEX * 0.4, 0, TEX * 0.5, TEX * 0.4, TEX * 0.75);
    field.addColorStop(0, "#7d8597");
    field.addColorStop(1, "#262a33");
    ctx.fillStyle = field;
    ctx.fillRect(0, 0, TEX, TEX);
  }
  return canvas;
}

/** Null without WebGL2. Make a new one after a lost context comes back. */
export function createDots(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "low-power" });
  if (!gl || gl.isContextLost()) return null;
  const program = gl.createProgram();
  const shaders = ([[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const).map(([type, source]) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    return shader;
  });
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  // one triangle over the whole canvas
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(program, "a");
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  const u = (name: string) => gl.getUniformLocation(program, name);
  const at = Object.fromEntries(["size", "cells", "crop", "t", "mid", "high", "blend", "lod", "ring", "before", "after"].map((n) => [n, u(n)]));

  const textures = [gl.createTexture(), gl.createTexture()];
  const upload = (unit: number, source: HTMLCanvasElement) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, textures[unit]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.MIRRORED_REPEAT);
  };
  gl.uniform1i(at.before, 0);
  gl.uniform1i(at.after, 1);

  return {
    /** `before` is the picture the points blend away from. */
    pictures(before: HTMLCanvasElement, after: HTMLCanvasElement) {
      upload(0, before);
      upload(1, after);
    },
    /** `w` and `h` are CSS px. */
    resize(w: number, h: number) {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(w * ratio));
      canvas.height = Math.max(1, Math.round(h * ratio));
      gl.viewport(0, 0, canvas.width, canvas.height);
      // whole points at every edge, about PITCH apart
      const cols = Math.max(1, Math.round(w / PITCH));
      const rows = Math.max(1, Math.round(h / PITCH));
      const long = Math.max(w, h, 1);
      // like object-fit: cover
      const crop = [w / long, h / long];
      gl.uniform2f(at.size, canvas.width, canvas.height);
      gl.uniform2f(at.cells, cols, rows);
      gl.uniform2f(at.crop, crop[0], crop[1]);
      // the mip level whose texel is about half a cell
      gl.uniform1f(at.lod, Math.max(0, Math.log2((TEX * crop[0]) / cols) - 1));
    },
    draw({ t, mid, high, blend, ring }: Frame) {
      gl.uniform1f(at.t, t);
      gl.uniform1f(at.mid, mid);
      gl.uniform1f(at.high, high);
      gl.uniform1f(at.blend, blend);
      gl.uniform1fv(at.ring, ring);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    destroy() {
      textures.forEach((x) => gl.deleteTexture(x));
      gl.deleteBuffer(buffer);
      shaders.forEach((x) => gl.deleteShader(x));
      gl.deleteProgram(program);
      // a page may hold only a few contexts
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
