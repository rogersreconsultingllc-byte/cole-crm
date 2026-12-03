// Real-time beach rendered with WebGL that follows the clock: sunrise on the left, the sun arcing across a blue
// sky, golden sunset into the water, then dusk, stars and the moon overnight. Sunrise/sunset are worked out for
// St. Petersburg, FL for today's date. Falls back (returns false) if WebGL is unavailable.

const VERT = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`

const FRAG = `
precision highp float;
uniform vec2 R; uniform float T; uniform vec2 M; uniform float HZ;
uniform vec2 SUN; uniform float SE;   // sun position on screen, sun elevation (-1 below .. 1 overhead)
uniform vec2 MOON; uniform float MA;  // moon position on screen, moon visibility

float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x), mix(hash(i + vec2(0., 1.)), hash(i + vec2(1., 1.)), f.x), f.y); }
float fbm(vec2 p){ float v = 0., a = .5; for (int i = 0; i < 4; i++){ v += a * noise(p); p = p * 2.03 + 17.1; a *= .5; } return v; }

float dayW, goldW, nightW, sunVis;
vec3 sunCol;

vec3 blend3(vec3 n, vec3 d, vec3 g){ return (n * nightW + d * dayW + g * goldW) / (nightW + dayW + goldW + 1e-3); }

vec3 skyCol(vec3 rd, vec3 sd, vec3 md){
  float e = max(rd.y, 0.);
  vec3 top = blend3(vec3(.012, .03, .08), vec3(.10, .33, .70), vec3(.13, .14, .36));
  vec3 hor = blend3(vec3(.10, .26, .43), vec3(.60, .79, .93), vec3(.98, .56, .30));
  vec3 col = mix(hor, top, pow(clamp(e * 2.3, 0., 1.), .55));
  float s = max(dot(rd, sd), 0.);
  col += sunCol * sunVis * (.18 * pow(s, 6.) + .5 * goldW * pow(s, 3.) * exp(-e * 6.) + 1.4 * pow(s, 900.));
  float side = .5 + .5 * clamp(dot(normalize(rd.xz + 1e-4), normalize(sd.xz + 1e-4)), -1., 1.);
  col += vec3(1., .45, .22) * .35 * goldW * exp(-e * 9.) * (.35 + .65 * side);
  float m = max(dot(rd, md), 0.);
  col += MA * (vec3(.70, .80, 1.) * .10 * pow(m, 6.) + vec3(1., .95, .84) * .22 * pow(m, 90.));
  return col;
}

float waves(vec2 p, float t, float dist, out vec2 g){
  g = vec2(0.); float h = 0.;
  #define W(dx, dz, fr, amp, sp) { vec2 d = normalize(vec2(dx, dz)); float a = amp * smoothstep(90., 6., dist * fr); float ph = dot(d, p) * fr + t * sp; h += a * sin(ph); g += a * fr * cos(ph) * d; }
  W( .15, -1.,  .32, .16,  .9)
  W(-.35, -1.,  .55, .08, 1.25)
  W( .60, -1., 1.05, .035, 1.7)
  W(-.80, -1., 2.10, .014, 2.4)
  W( .25, -1., 4.30, .006, 3.4)
  W(-.10, -1., 8.70, .0025, 4.6)
  return h;
}

vec3 disc(vec3 col, vec2 uv, float asp, vec2 c, float r, vec3 tint, float craters){
  vec2 q = vec2(uv.x * asp, uv.y), cp = vec2(c.x * asp, c.y);
  float d = length(q - cp);
  float k = smoothstep(r, r - .003, d);
  float cr = craters * (fbm((q - cp) * 60.) * .22 + fbm((q - cp) * 18. + 4.) * .18);
  return mix(col, tint * (1. - cr), k);
}

void main(){
  vec2 uv = gl_FragCoord.xy / R;
  float asp = R.x / R.y;
  float t = T;
  dayW = smoothstep(.04, .38, SE);
  goldW = (1. - smoothstep(.10, .40, SE)) * smoothstep(-.20, .02, SE);
  nightW = smoothstep(.0, -.22, SE);
  sunVis = smoothstep(-.12, .04, SE);
  sunCol = mix(vec3(1., .97, .90), vec3(1., .58, .28), goldW);
  vec3 sd = normalize(vec3((SUN.x - .5) * asp, SUN.y - HZ, 1.));
  vec3 md = normalize(vec3((MOON.x - .5) * asp, MOON.y - HZ, 1.));
  vec3 hazeC = blend3(vec3(.10, .25, .40), vec3(.55, .74, .88), vec3(.85, .52, .36));
  vec3 col;

  float base = .19 + .016 * sin(uv.x * 4.1 + 1.3) + .009 * sin(uv.x * 9.7 + .4);
  float w = pow(.5 + .5 * sin(t * .62), 1.7);
  float shore = base - .055 * w + .012 * (fbm(vec2(uv.x * 5., t * .18)) - .5);
  float reach = base - .058;

  if (uv.y > HZ) {
    vec3 rd = normalize(vec3((uv.x - .5) * asp + M.x * .02, uv.y - HZ, 1.));
    col = skyCol(rd, sd, md);
    float cl = smoothstep(.55, .85, fbm(vec2(uv.x * asp * 2.2 + t * .006, uv.y * 6.)));
    col = mix(col, mix(vec3(1.), vec3(1., .72, .55), goldW) * (.85 + .15 * dayW), cl * (.35 * dayW + .25 * goldW) * smoothstep(HZ + .05, HZ + .3, uv.y));
    vec2 st = uv * vec2(asp, 1.) * 140.; vec2 cell = floor(st); float hs = hash(cell);
    if (hs > .982) { vec2 sp = vec2(hash(cell + 3.1), hash(cell + 7.7)); float d = length(fract(st) - sp);
      float tw = .55 + .45 * sin(t * (1.5 + hs * 4.) + hs * 60.); col += vec3(.9, .95, 1.) * smoothstep(.12, .0, d) * tw * nightW * smoothstep(HZ, HZ + .25, uv.y); }
    col = mix(col, disc(col, uv, asp, MOON, .042, vec3(.98, .95, .86), 1.), MA);
    col = mix(col, disc(col, uv, asp, SUN, mix(.034, .044, goldW), mix(vec3(1., .99, .94), vec3(1., .66, .36), goldW) * 1.25, 0.), sunVis);
  } else {
    vec3 ro = vec3(M.x * .25, 1.15, 0.);
    vec3 rd = normalize(vec3((uv.x - .5) * asp + M.x * .02, uv.y - HZ - .0005, 1.));
    float tz = ro.y / max(-rd.y, 1e-4);
    vec2 p = ro.xz + rd.xz * tz;
    vec2 g; float h = waves(p, t, tz, g);
    float near = smoothstep(60., 3., tz);
    vec2 rp = p * 2.2 + vec2(t * .35, -t * .6);
    g += (vec2(noise(rp), noise(rp + 9.3)) - .5) * .55 * near + (vec2(noise(rp * 3.1 - t), noise(rp * 2.7 + 4.)) - .5) * .35 * near;
    vec3 n = normalize(vec3(-g.x, 1., -g.y));
    vec3 rf = reflect(rd, n); rf.y = abs(rf.y);
    float fres = .02 + .98 * pow(1. - max(dot(-rd, n), 0.), 5.);
    vec3 deep = blend3(vec3(.006, .045, .10), vec3(.02, .22, .32), vec3(.06, .10, .20));
    vec3 body = deep + blend3(vec3(.02, .11, .17), vec3(.04, .30, .34), vec3(.10, .12, .16)) * clamp(h * 3. + .4, 0., 1.) * smoothstep(40., 4., tz);
    col = mix(body, skyCol(rf, sd, md), fres);
    float ss = max(dot(rf, sd), 0.), ms = max(dot(rf, md), 0.);
    col += sunCol * sunVis * (pow(ss, 300.) * mix(4., 7., goldW) + pow(ss, 30.) * mix(.18, .40, goldW));
    col += vec3(1., .94, .80) * MA * (pow(ms, 260.) * 6. + pow(ms, 28.) * .28);
    col = mix(col, hazeC, smoothstep(30., 220., tz) * .85);
    float k = (uv.y - shore) / .15;
    if (k > 0. && k < 1.) {
      float band = fract(k * 2.6 - t * .21 + .25 * fbm(vec2(uv.x * 3., t * .1)));
      float line = smoothstep(.88, .97, band) * smoothstep(1., .97, band) * (1. - k) * smoothstep(0., .1, k);
      float patchy = smoothstep(.38, .72, fbm(vec2(uv.x * 7. + k * 2., t * .15 + k * 4.)));
      line *= patchy * (.35 + .65 * fbm(vec2(uv.x * 48., uv.y * 140. + t * .6)));
      col = mix(col, mix(vec3(.70, .78, .84), vec3(.96, .98, 1.), dayW), line * .6);
    }
  }

  if (uv.y < shore + .04 && uv.y < HZ) {
    float grain = fbm(uv * vec2(asp, 1.) * 220.) * .06 + fbm(uv * vec2(asp, 1.) * 8.) * .08;
    vec3 sandTop = blend3(vec3(.24, .20, .15), vec3(.86, .76, .58), vec3(.72, .52, .36));
    vec3 sandBot = blend3(vec3(.11, .09, .07), vec3(.66, .56, .40), vec3(.42, .30, .22));
    vec3 sand = mix(sandTop, sandBot, smoothstep(base, 0., uv.y)) + (grain - .05) * (1. + dayW);
    float wet = smoothstep(reach - .015, reach + .03, uv.y);
    sand = mix(sand, sand * .62 + vec3(.0, .01, .02), wet);
    vec3 srd = normalize(vec3((uv.x - .5) * asp, uv.y - HZ, 1.));
    vec3 sref = reflect(srd, vec3(0., 1., 0.));
    sand += (sunCol * sunVis * pow(max(dot(sref, sd), 0.), 30.) + vec3(1., .94, .82) * MA * pow(max(dot(sref, md), 0.), 30.)) * .35 * wet;
    float sheet = smoothstep(shore - .003, shore + .035, uv.y);
    vec3 under = uv.y < shore ? sand : mix(sand, col, .55);
    float lace = smoothstep(.42, .8, fbm(vec2(uv.x * 22., uv.y * 60. + t * .7)));
    float foam = exp(-abs(uv.y - shore) * 220.) * (.35 + .65 * lace);
    foam += exp(-max(uv.y - shore, 0.) * 55.) * step(shore, uv.y) * .35 * smoothstep(.45, .85, fbm(vec2(uv.x * 36., uv.y * 110. - t)));
    col = uv.y < shore ? sand : mix(under, col, sheet);
    col = mix(col, mix(vec3(.80, .86, .90), vec3(1.), dayW), clamp(foam, 0., 1.) * .7);
  }

  col = mix(col, hazeC, exp(-abs(uv.y - HZ) * 260.) * .55);
  vec2 vq = uv - .5; col *= 1. - mix(.35, .18, dayW) * dot(vq, vq) * 1.6;
  gl_FragColor = vec4(pow(col, vec3(.95)), 1.);
}`

// Sunrise / sunset (local clock hours) for St. Petersburg, FL on a given date
export function sunTimes(date = new Date()) {
  const lat = 27.77 * Math.PI / 180, lon = -82.64
  const start = new Date(date.getFullYear(), 0, 0), N = Math.floor((date - start) / 864e5)
  const decl = 23.44 * Math.PI / 180 * Math.sin(2 * Math.PI * (284 + N) / 365)
  const ha = Math.acos(Math.max(-1, Math.min(1, -Math.tan(lat) * Math.tan(decl)))) * 180 / Math.PI
  const tz = -date.getTimezoneOffset() / 60
  const noon = 12 - (lon - tz * 15) / 15
  return { sunrise: noon - ha / 15, sunset: noon + ha / 15 }
}

// Where the sun and moon sit for a clock hour (0–24). Adding ?hour=17.5 to the address previews any time of day.
export function skyState(hour, HZ = .42) {
  const { sunrise, sunset } = sunTimes()
  const s = (hour - sunrise) / (sunset - sunrise)
  const SE = Math.sin(Math.PI * Math.max(-.5, Math.min(1.5, s)))
  const sun = [0.08 + 0.84 * s, HZ + 0.50 * SE]
  const nightLen = 24 - (sunset - sunrise)
  const mp = ((((hour - sunset) % 24) + 24) % 24) / nightLen
  const mUp = mp <= 1 ? Math.sin(Math.PI * mp) : -.3
  const moon = [0.1 + 0.8 * Math.min(1, mp), HZ + 0.42 * mUp]
  const MA = Math.max(0, Math.min(1, -SE * 4 + .15)) * Math.max(0, Math.min(1, mUp * 5))
  return { SE, sun, moon, MA, sunrise, sunset }
}

export function startBeachGL(host, { reduced = false } = {}) {
  const canvas = document.createElement('canvas')
  canvas.className = 'beach-gl'
  const gl = canvas.getContext('webgl', { antialias: false, alpha: false, depth: false, powerPreference: 'low-power' })
  if (!gl) return false
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn(gl.getShaderInfoLog(s)); return null } return s }
  const vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, FRAG)
  if (!vs || !fs) return false
  const prog = gl.createProgram(); gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false
  gl.useProgram(prog)
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
  const U = n => gl.getUniformLocation(prog, n)
  const u = { R: U('R'), T: U('T'), M: U('M'), HZ: U('HZ'), SUN: U('SUN'), SE: U('SE'), MOON: U('MOON'), MA: U('MA') }
  host.prepend(canvas)

  const SCALE = 0.55 // render at about half resolution and let CSS scale it: soft, and light on the laptop
  const resize = () => {
    const w = Math.max(320, Math.round(innerWidth * SCALE)), h = Math.max(200, Math.round(innerHeight * SCALE))
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h) }
  }
  resize(); addEventListener('resize', resize)
  let mx = 0, tmx = 0
  addEventListener('pointermove', e => { tmx = e.clientX / innerWidth - .5 }, { passive: true })
  const forced = parseFloat(new URLSearchParams(location.search).get('hour'))
  const clockHour = () => { if (!isNaN(forced)) return forced; const d = new Date(); return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600 }
  const HZ = .42
  let sky = null, skyAt = -1e9
  const t0 = performance.now()
  let last = 0
  const frame = now => {
    if (!reduced) requestAnimationFrame(frame)
    if (document.hidden || now - last < 33) return // ~30 fps, paused while the tab is hidden
    last = now
    if (now - skyAt > 1000) { // follow the clock continuously (recomputed every second)
      sky = skyState(clockHour(), HZ); skyAt = now
      document.documentElement.style.setProperty('--day', Math.max(0, Math.min(1, (sky.SE + .05) / .4)).toFixed(3))
    }
    mx += (tmx - mx) * .05
    gl.uniform2f(u.R, canvas.width, canvas.height)
    gl.uniform1f(u.T, ((now - t0) / 1000) % 3600)
    gl.uniform2f(u.M, mx, 0)
    gl.uniform1f(u.HZ, HZ)
    gl.uniform2f(u.SUN, sky.sun[0], sky.sun[1]); gl.uniform1f(u.SE, sky.SE)
    gl.uniform2f(u.MOON, sky.moon[0], sky.moon[1]); gl.uniform1f(u.MA, sky.MA)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
  requestAnimationFrame(frame)
  if (reduced) setTimeout(() => frame(performance.now() + 100), 50)
  return true
}
