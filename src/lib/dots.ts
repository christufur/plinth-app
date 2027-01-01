// Background levels visualizer: two WebGL2 draws (colour ground + grid of light dots).
// Colours drift slowly across the cover texture; bass rises in the middle, high tones at the sides.

const TEX = 512;

const SHARED = `uniform sampler2D before, after;
uniform float blend, flow, dimFrom;
vec3 vivid(vec3 c, float s) {
  float l = dot(c, vec3(0.3, 0.59, 0.11));
  return max(vec3(0.0), mix(vec3(l), c, s));
}
vec3 pal(vec2 p, float lod) {
  vec2 q = p * 1.1;
  float f = flow * 0.16;
  for (int i = 1; i < 4; i++) {
    float n = float(i);
    q += 0.55 / n * sin(n * 1.5 * q.yx + vec2(f, -f * 0.8) + n * vec2(1.7, 2.6));
  }
  vec2 uv = 0.5 + 0.44 * sin(q);
  return mix(textureLod(before, uv, lod).rgb, textureLod(after, uv, lod).rgb, blend);
}
float dimMask(float x) {
  if (dimFrom >= 0.99) return 0.0;
  if (dimFrom <= 0.01) return 1.0;
  return smoothstep(dimFrom - 0.07, dimFrom, x);
}`;

const BG_VERT = `#version 300 es
in vec2 a;
out vec2 uv;
void main() {
  uv = a * 0.5 + 0.5;
  gl_Position = vec4(a, 0.0, 1.0);
}`;

const BG_FRAG = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 o;
uniform float bass;
${SHARED}
void main() {
  vec3 c = vivid(pal((uv - 0.5) * 1.6, 5.2), 1.25);
  vec3 bg = c * (0.15 + 0.07 * bass) + 0.008;
  o = vec4(bg * mix(1.0, 0.50, dimMask(uv.x)), 1.0);
}`;

const DOT_VERT = `#version 300 es
precision highp float;
${SHARED}
uniform vec2 size;
uniform float cell;
uniform ivec2 n;
uniform float band[32];
out vec3 col;
out float core;
float B(float x) {
  x = clamp(x, 0.0, 1.0) * 31.0;
  int i = int(x);
  return mix(band[i], band[min(31, i + 1)], smoothstep(0.0, 1.0, fract(x)));
}
void main() {
  vec2 g = vec2(gl_VertexID % n.x, gl_VertexID / n.x);
  vec2 p = (g + 0.5) * cell;
  float x = abs(p.x / size.x - 0.5) * 2.0;
  float y = p.y / size.y;
  float lev = 0.06 + 0.86 * pow(B(x * 0.96), 1.1);
  float lit = smoothstep(lev + 0.035, lev - 0.035, y);
  float edge = exp(-pow((y - lev) * 16.0, 2.0));
  float R = cell * (0.075 + lit * (0.13 + 0.17 * y / lev) + 0.13 * edge);
  float light = 0.20 + lit * (0.30 + 0.50 * y / lev) + 0.55 * edge;
  vec3 c = vivid(pal((p / size - 0.5) * 1.7, 3.6), 1.45);
  float l = dot(c, vec3(0.3, 0.59, 0.11));
  // dark covers still lift into visible cool dots; bright covers normalize below clipping
  c += max(0.0, 0.30 - l) * vec3(0.8, 0.85, 1.0);
  c /= max(0.55, max(c.r, max(c.g, c.b))) / 0.95;
  vec3 col0 = c * light;
  float m = dimMask(p.x / size.x);
  vec3 dimmed = col0 * 0.52;
  // cap dimmed luminance so text stays >= 4.5:1 even on a white cover at full level
  float lum = dot(dimmed * dimmed, vec3(0.2126, 0.7152, 0.0722));
  if (lum > 0.055) dimmed *= sqrt(0.055 / lum);
  col = mix(col0, dimmed, m);
  float P = max(R, 0.9);
  core = 1.0 / 2.6;
  gl_PointSize = P * 2.0 * 2.6;
  gl_Position = vec4(p / size * 2.0 - 1.0, 0.0, 1.0);
}`;

const DOT_FRAG = `#version 300 es
precision highp float;
in vec3 col;
in float core;
out vec4 o;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r = length(d);
  float aa = fwidth(d.x) * 1.2;
  float a = smoothstep(core + aa, core - aa, r);
  float h = exp(-r * r * 7.0) * 0.22 * max(0.0, 1.0 - r);
  o = vec4(col * (a + h * (1.0 - a)), 1.0);
}`;

export type Frame = { flow: number; bass: number; blend: number; dimFrom: number; band: Float32Array };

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

function linkProgram(gl: WebGL2RenderingContext, vert: string, frag: string) {
  const program = gl.createProgram();
  const shaders = (
    [
      [gl.VERTEX_SHADER, vert],
      [gl.FRAGMENT_SHADER, frag],
    ] as const
  ).map(([type, source]) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    return shader;
  });
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    shaders.forEach((s) => gl.deleteShader(s));
    gl.deleteProgram(program);
    return null;
  }
  return { program, shaders };
}

/** Null without WebGL2. Make a new one after a lost context comes back. */
export function createDots(canvas: HTMLCanvasElement, mini = false) {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "low-power" });
  if (!gl || gl.isContextLost()) return null;

  const bg = linkProgram(gl, BG_VERT, BG_FRAG);
  const dot = linkProgram(gl, DOT_VERT, DOT_FRAG);
  if (!bg || !dot) {
    bg?.shaders.forEach((s) => gl.deleteShader(s));
    if (bg) gl.deleteProgram(bg.program);
    dot?.shaders.forEach((s) => gl.deleteShader(s));
    if (dot) gl.deleteProgram(dot.program);
    return null;
  }

  const bgVao = gl.createVertexArray();
  const dotVao = gl.createVertexArray();
  gl.bindVertexArray(bgVao);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(bg.program, "a");
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);

  const locs = (p: WebGLProgram, names: string[]) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)]));
  const uBg = locs(bg.program, ["before", "after", "blend", "flow", "bass", "dimFrom"]);
  const uDot = locs(dot.program, ["before", "after", "blend", "flow", "dimFrom", "size", "cell", "n", "band"]);

  gl.useProgram(bg.program);
  gl.uniform1i(uBg.before, 0);
  gl.uniform1i(uBg.after, 1);
  gl.useProgram(dot.program);
  gl.uniform1i(uDot.before, 0);
  gl.uniform1i(uDot.after, 1);

  const textures = [gl.createTexture(), gl.createTexture()];
  const upload = (unit: number, source: HTMLCanvasElement) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, textures[unit]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.MIRRORED_REPEAT);
  };

  let W = 1;
  let H = 1;
  let nx = 1;
  let ny = 1;
  let cell = 8;

  return {
    /** `before` is the picture the colours blend away from. */
    pictures(before: HTMLCanvasElement, after: HTMLCanvasElement) {
      upload(0, before);
      upload(1, after);
    },
    /** `w` and `h` are CSS px. */
    resize(w: number, h: number) {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      W = Math.max(1, Math.round(w * ratio));
      H = Math.max(1, Math.round(h * ratio));
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }
      const c0 = (mini ? 8.5 : 8) * ratio;
      nx = Math.max(1, Math.round(W / c0));
      cell = W / nx;
      ny = Math.max(1, Math.ceil(H / cell));
    },
    draw({ flow, bass, blend, dimFrom, band }: Frame) {
      gl.viewport(0, 0, W, H);
      gl.disable(gl.BLEND);
      gl.useProgram(bg.program);
      gl.bindVertexArray(bgVao);
      gl.uniform1f(uBg.blend, blend);
      gl.uniform1f(uBg.flow, flow);
      gl.uniform1f(uBg.bass, bass);
      gl.uniform1f(uBg.dimFrom, dimFrom);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(dot.program);
      gl.bindVertexArray(dotVao);
      gl.uniform1f(uDot.blend, blend);
      gl.uniform1f(uDot.flow, flow);
      gl.uniform1f(uDot.dimFrom, dimFrom);
      gl.uniform2f(uDot.size, W, H);
      gl.uniform1f(uDot.cell, cell);
      gl.uniform2i(uDot.n, nx, ny);
      gl.uniform1fv(uDot.band, band);
      gl.drawArrays(gl.POINTS, 0, nx * ny);
    },
    destroy() {
      textures.forEach((x) => gl.deleteTexture(x));
      gl.deleteBuffer(buffer);
      gl.deleteVertexArray(bgVao);
      gl.deleteVertexArray(dotVao);
      bg.shaders.forEach((x) => gl.deleteShader(x));
      dot.shaders.forEach((x) => gl.deleteShader(x));
      gl.deleteProgram(bg.program);
      gl.deleteProgram(dot.program);
      // a page may hold only a few contexts
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
