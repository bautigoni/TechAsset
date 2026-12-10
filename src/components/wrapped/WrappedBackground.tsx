import { useEffect, useRef } from 'react';

// El fondo del Wrapped: bandas de color que ondulan sobre negro, como un mapa
// de contornos. Es un shader (WebGL) que se dibuja en chico y se agranda: las
// bandas quedan suaves y no le pesa a una compu del colegio. Sin WebGL queda el
// fondo fijo de wrapped.css.

export type Art = 'globe' | 'arcs' | 'rings' | 'blobs' | 'fan' | 'portal';
export type Tone = 'violeta' | 'fuego' | 'coral' | 'lima';

const ARTS: Art[] = ['globe', 'arcs', 'rings', 'blobs', 'fan', 'portal'];

// De lo más tenue a lo más intenso.
const RAMPS: Record<Tone, string[]> = {
  violeta: ['2a1f5c', '4b35cf', '5f86ea', '55b3a0', '4f9a3a', '9cc94f', 'c9f3e4', 'f0cf72'],
  fuego: ['2b0f52', '6a1fb5', 'b52a9a', 'ec4a63', 'ff8a3d', 'ffc24a', 'fff0a8', 'fffbe8'],
  coral: ['4a1d2c', 'a8323f', 'd9663a', 'b8a23c', '4bd262', '2fb5a4', '4f93f0', 'b6fbff'],
  lima: ['23401f', '4f8a28', '97a33a', 'c9566a', 'a9529c', '7a6cf2', '9fbef9', 'c2ecff']
};
const rampOf = (tone: Tone) => RAMPS[tone].flatMap(hex => [0, 2, 4].map(at => parseInt(hex.slice(at, at + 2), 16) / 255));

const CHANGE_MS = 700;

const VERTEX = 'attribute vec2 a; void main() { gl_Position = vec4(a, 0., 1.); }';
const FRAGMENT = `
precision highp float;
uniform vec2 uSize;
uniform float uTime, uPulse, uFrom, uTo, uMix;
uniform vec3 uRamp[8];

const vec3 GROUND = vec3(.043, .036, .075);

vec3 ramp(float v) {
  float x = clamp(v, 0., 1.) * 8.;
  vec3 c = GROUND;
  for (int i = 0; i < 8; i++) c = mix(c, uRamp[i], smoothstep(0., 1., clamp(x - float(i), 0., 1.)));
  return c;
}

// p: de -.5 a .5 en alto; el ancho va de -a/2 a a/2.
float globe(vec2 p, float a, float t) {
  vec2 c = a > 1.2 ? vec2(a * .5 - .4, -.02) : vec2(.1, -.34);
  float R = (a > 1.2 ? .45 : .32) * (1. + uPulse * .012);
  vec2 q = p - c;
  float r = length(q);
  float glow = exp(-max(0., r - R) * 8.) * .2;
  if (r >= R) return glow;
  float z = sqrt(R * R - r * r) / R;
  vec3 n = vec3(q / R, z);
  float s = t * .35;
  n = vec3(n.x * cos(s) + n.z * sin(s), n.y, n.z * cos(s) - n.x * sin(s));
  float h = sin(n.x * 3. + sin(n.y * 2.3 + t * .3) * 1.3) + sin(n.y * 3.7 - n.z * 2.1) + sin(n.z * 2.9 + n.x * 1.7);
  float v = .5 + .5 * sin(h * 2.4 - t * .9);
  float inside = v * (.3 + .7 * z) + pow(1. - z, 3.) * .25;
  return mix(glow, inside, smoothstep(R, R * .975, r));
}

// Ondas que nacen arriba y abajo y se apagan hacia el medio.
float arcs(vec2 p, float a, float t) {
  vec2 q = vec2(p.x / max(1., a * .8), abs(p.y + .02 * sin(t * .4)));
  vec2 from = q - vec2(0., .64);
  float d = length(from);
  float cut = mix(.3, 1., smoothstep(.3, .9, abs(from.y) / max(d, .001)));
  float wave = .5 + .5 * cos(d * 40. - t * 2.6);
  return smoothstep(.66, .12, d) * (.1 + wave) * cut;
}

// Un anillo enorme que cruza arriba y un disco que asoma en la esquina.
float rings(vec2 p, float a, float t) {
  float d = length(p - vec2(-.25 * a, 1.02 + .02 * sin(t * .5)));
  float e = (d - .68 - .015 * sin(t * .8)) / .13;
  float ring = exp(-e * e) * (.8 + .25 * sin(d * 42. - t * 1.7));
  float r = length(p - vec2(a * .5, -.6));
  float disc = smoothstep(.66, .05, r) * (.62 + .42 * sin(r * 34. + t * 1.9));
  return max(ring, disc);
}

// Manchas con contornos, en diagonal.
float blobs(vec2 p, float a, float t) {
  vec2 q = p + .045 * vec2(sin(p.y * 7. + t * .9), cos(p.x * 6. - t * .7));
  float g = 0.;
  float tight = mix(34., 13., smoothstep(.5, 1.4, a));
  for (int i = 0; i < 4; i++) {
    float k = float(i) / 3.;
    vec2 c = mix(vec2(-.5 * a, .46), vec2(.5 * a, -.4), k) + .05 * vec2(sin(t * .6 + k * 9.), cos(t * .5 + k * 7.));
    vec2 w = q - c;
    g += exp(-dot(w, w) * tight);
  }
  vec2 far = q - vec2(.52 * a, .5);
  g += exp(-dot(far, far) * (tight + 3.)) * .8;
  return g * (.82 + .16 * sin(g * 18. - t * 1.6));
}

// Pétalos inclinados que suben desde abajo.
float fan(vec2 p, float a, float t) {
  float x = p.x + p.y * .4 + .03 * sin(t * .8 + p.y * 5.);
  float at = x / .17 + t * .12;
  float f = abs(fract(at) - .5) * 2.;
  float low = p.y + .5;
  float side = a > 1.2 ? smoothstep(-.5 * a, .5 * a, p.x) * .3 : 0.;
  float tall = .36 + side + .06 * sin(t * 1.1 + floor(at) * 1.9);
  float up = smoothstep(tall, 0., low + f * f * .24);
  float down = smoothstep(.24, 0., .5 - p.y + f * .16) * .8;
  return max(up, down);
}

// Un marco con ondas que lo recorren.
float portal(vec2 p, float a, float t) {
  vec2 half_ = vec2(a * .5 - .07, .43);
  float r = min(half_.x, half_.y) * .85;
  vec2 q = abs(p) - half_ + r;
  float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r;
  float turn = atan(p.y * a, p.x) * 3.;
  float wave = .5 + .5 * cos(d * 52. - t * 2.4 + turn);
  float outside = smoothstep(-.02, .025, d) * (.4 + .6 * wave);
  return max(outside, exp(-abs(d) * 22.) * .55);
}

float field(float kind, vec2 p, float a, float t) {
  if (kind < .5) return globe(p, a, t);
  if (kind < 1.5) return arcs(p, a, t);
  if (kind < 2.5) return rings(p, a, t);
  if (kind < 3.5) return blobs(p, a, t);
  if (kind < 4.5) return fan(p, a, t);
  return portal(p, a, t);
}

void main() {
  float a = uSize.x / uSize.y;
  vec2 p = (gl_FragCoord.xy - .5 * uSize) / uSize.y;
  float v = field(uTo, p, a, uTime);
  if (uMix < 1.) v = mix(field(uFrom, p, a, uTime), v, uMix);
  v *= 1. + uPulse * .16;
  // Detrás del texto las bandas bajan a casi negro, para que se lea.
  float edge = smoothstep(.35, .5, abs(p.y));
  float side = a > 1.2 ? smoothstep(.6, .88, p.x / a + .5) : 0.;
  v *= mix(.15, 1., max(edge, side));
  vec3 c = ramp(v);
  // Grano, a 12 cuadros por segundo.
  vec3 g = fract(vec3(gl_FragCoord.xyx + mod(floor(uTime * 12.), 64.) * 7.13) * .1031);
  g += dot(g, g.yzx + 33.33);
  c += (fract((g.x + g.y) * g.z) - .5) * .05;
  gl_FragColor = vec4(c, 1.);
}`;

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** pulse: de 0 a 1, el golpe de la música. */
export function WrappedBackground({ art, tone, pulse }: { art: Art; tone: Tone; pulse: () => number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pulseRef = useRef(pulse);
  pulseRef.current = pulse;
  const changeRef = useRef<((art: Art, tone: Tone) => void) | null>(null);
  const firstRef = useRef({ art, tone });

  useEffect(() => {
    const canvas = canvasRef.current;
    const gl = canvas?.getContext('webgl', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' });
    if (!canvas || !gl) return;
    const program = build(gl);
    // Placa vieja que no compila el shader: queda el fondo fijo.
    if (!program) { canvas.style.visibility = 'hidden'; return; }
    const at = (name: string) => gl.getUniformLocation(program, name);
    const uniforms = { size: at('uSize'), time: at('uTime'), pulse: at('uPulse'), from: at('uFrom'), to: at('uTo'), mix: at('uMix'), ramp: at('uRamp') };

    const still = prefersReducedMotion();
    let from = ARTS.indexOf(firstRef.current.art);
    let to = from;
    let rampFrom = rampOf(firstRef.current.tone);
    let rampTo = rampFrom;
    let changedAt = -CHANGE_MS;
    const colors = new Float32Array(rampTo.length);
    let frame = 0;

    const draw = (now: number) => {
      const raw = still ? 1 : Math.min(1, (now - changedAt) / CHANGE_MS);
      const k = raw * raw * (3 - 2 * raw);
      rampTo.forEach((value, i) => { colors[i] = rampFrom[i] + (value - rampFrom[i]) * k; });
      gl.uniform2f(uniforms.size, canvas.width, canvas.height);
      gl.uniform1f(uniforms.time, still ? 2 : now / 1000);
      gl.uniform1f(uniforms.pulse, still ? 0 : pulseRef.current());
      gl.uniform1f(uniforms.from, from);
      gl.uniform1f(uniforms.to, to);
      gl.uniform1f(uniforms.mix, k);
      gl.uniform3fv(uniforms.ramp, colors);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const loop = (now: number) => {
      draw(now);
      frame = requestAnimationFrame(loop);
    };
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const scale = Math.min(.5, 720 / Math.max(1, width));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      gl.viewport(0, 0, canvas.width, canvas.height);
      draw(performance.now());
    });
    observer.observe(canvas);
    if (!still) frame = requestAnimationFrame(loop);

    changeRef.current = (nextArt, nextTone) => {
      from = to;
      rampFrom = Array.from(colors);
      to = ARTS.indexOf(nextArt);
      rampTo = rampOf(nextTone);
      changedAt = performance.now();
      if (still) draw(changedAt);
    };
    return () => {
      changeRef.current = null;
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => { changeRef.current?.(art, tone); }, [art, tone]);

  return <canvas ref={canvasRef} className="wr-art" aria-hidden="true" />;
}

function build(gl: WebGLRenderingContext) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('[wrapped] sin fondo animado:', gl.getProgramInfoLog(program));
    return null;
  }
  gl.useProgram(program);
  // Un triángulo que tapa toda la pantalla.
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(program, 'a');
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  return program;
}
