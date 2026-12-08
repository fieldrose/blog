#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform vec2 u_resolution;
uniform float u_time;
uniform vec4 u_params;
uniform vec2 u_view;

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

vec3 finishColor(vec3 c, vec2 p) {
  c = max(c, 0.0);
  c *= 1.0 - 0.06 * smoothstep(0.5, 2.3, length(p));
  c += (hash21(gl_FragCoord.xy) - 0.5) / 255.0;
  return clamp(c, 0.0, 1.0);
}

// C2 quintic-smoothed 2D value noise (zero derivative seams -> silky fluid ridges!)
float qnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// IQ Rotated fBM using exact Pythagorean 3-4-5 rotation matrix M2 (kills axis-aligned grid artifacts!)
const mat2 FBM_ROT = mat2(0.80, 0.60, -0.60, 0.80);

float fbm4(vec2 p) {
  float f = 0.0, a = 0.50;
  for (int i = 0; i < 4; i++) {
    f += a * qnoise(p);
    p = FBM_ROT * p * 2.02 + vec2(11.3, 7.1);
    a *= 0.50;
  }
  return f / 0.9375;
}

float fbm6(vec2 p) {
  float f = 0.0, a = 0.50;
  for (int i = 0; i < 6; i++) {
    f += a * qnoise(p);
    p = FBM_ROT * p * 2.03 + vec2(13.7, 9.2);
    a *= 0.50;
  }
  return f / 0.984375;
}

// Crisp multi-layer Hubble starfield with subtle 4-point telescope diffraction spikes
vec3 hubbleStars(vec2 p, float t) {
  vec3 stars = vec3(0.0);
  for (int layer = 0; layer < 2; layer++) {
    float sc = (layer == 0) ? 26.0 : 12.0;
    vec2 gv = fract(p * sc) - 0.5;
    vec2 id = floor(p * sc) + float(layer) * 71.0;
    vec2 rnd = hash22(id);
    if (rnd.x > ((layer == 0) ? 0.86 : 0.92)) {
      vec2 sp = gv - (rnd - 0.5) * 0.65;
      float d = length(sp);
      float tw = 0.72 + 0.28 * sin(t * (2.2 + rnd.y * 3.5) + rnd.x * 40.0);
      float core = exp(-d * ((layer == 0) ? 42.0 : 28.0));
      vec3 scol = mix(vec3(0.70, 0.86, 1.15), vec3(1.15, 0.90, 0.68), fract(rnd.y * 13.7));
      float spike = 0.0;
      if (layer == 1 && rnd.x > 0.955) {
        float sx = exp(-abs(sp.y) * 95.0) * exp(-abs(sp.x) * 8.5);
        float sy = exp(-abs(sp.x) * 95.0) * exp(-abs(sp.y) * 8.5);
        spike = (sx + sy) * 0.65;
      }
      stars += scol * (core * ((layer == 0) ? 0.55 : 1.15) + spike) * tw;
    }
  }
  return stars;
}

// Compute IQ 2-stage nested domain warp + pigment shading for luxury jade / obsidian fluid art
vec3 shadeFluidResin(vec2 sp, float warpAmt, float goldAmt, float t, vec3 lightDir, float mode, int stages) {
  vec2 q = vec2(0.0);
  vec2 r = vec2(0.0);
  float f = 0.0;
  vec2 dom = sp;

  if (stages == 0) {
    // Stage 0: Plain rotated fBM (cloudy baseline)
    f = fbm6(sp + vec2(t * 0.22, -t * 0.14));
    q = vec2(f, f * 0.85);
    r = vec2(f * 0.7, f * 0.5);
    dom = sp + vec2(t * 0.22, -t * 0.14);
  } else if (stages == 1) {
    // Stage 1: Single-level warp f(p + w * q)
    q = vec2(
      fbm4(sp + vec2(0.0, 0.0) + t * vec2(0.18, 0.12)),
      fbm4(sp + vec2(5.2, 1.3) - t * vec2(0.14, 0.19))
    );
    dom = sp + warpAmt * 2.8 * (q - 0.5);
    f = fbm6(dom);
    r = q;
  } else {
    // Stage 2: Full IQ Two-Stage Nested Domain Warp f(p + w * f(p + w * f(p)))
    q = vec2(
      fbm4(sp + vec2(0.0, 0.0) + t * vec2(0.16, 0.11)),
      fbm4(sp + vec2(5.2, 1.3) - t * vec2(0.13, 0.17))
    );
    r = vec2(
      fbm4(sp + warpAmt * 3.2 * (q - 0.5) + vec2(1.7, 9.2) + t * vec2(0.24, -0.14)),
      fbm4(sp + warpAmt * 3.2 * (q - 0.5) + vec2(8.3, 2.8) + t * vec2(-0.18, 0.22))
    );
    dom = sp + warpAmt * 3.1 * (r - 0.5);
    f = fbm6(dom);
  }

  vec3 colVoid, colDeep, colMid, colLight, colCream, goldBase, goldSpec;
  if (mode < 0.5 || mode > 2.5) {
    // Imperial Burmese Jade & 24K Kintsugi Gold Leaf
    colVoid  = vec3(0.002, 0.012, 0.014);
    colDeep  = vec3(0.005, 0.055, 0.052);
    colMid   = vec3(0.014, 0.235, 0.185);
    colLight = vec3(0.110, 0.540, 0.410);
    colCream = vec3(0.760, 0.860, 0.780);
    goldBase = vec3(0.950, 0.620, 0.130);
    goldSpec = vec3(1.350, 1.140, 0.620);
  } else {
    // Obsidian Matte Ink & Molten Copper-Gold Acrylic Pour
    colVoid  = vec3(0.005, 0.004, 0.008);
    colDeep  = vec3(0.032, 0.014, 0.022);
    colMid   = vec3(0.290, 0.058, 0.026);
    colLight = vec3(0.760, 0.230, 0.045);
    colCream = vec3(0.960, 0.780, 0.520);
    goldBase = vec3(1.050, 0.720, 0.200);
    goldSpec = vec3(1.400, 1.200, 0.720);
  }

  // IQ Multi-Stage Color Architecture: use BOTH final f AND intermediate warp fields q & r!
  float fContrast = smoothstep(0.16, 0.86, f);
  vec3 col = mix(colVoid, colDeep, smoothstep(0.08, 0.52, f));
  col = mix(col, colMid, smoothstep(0.30, 0.76, fContrast * 0.75 + q.x * 0.45));
  float silkMask = smoothstep(0.42, 0.84, r.x) * smoothstep(0.24, 0.78, f);
  col = mix(col, colLight, silkMask * 0.82);
  float creamMask = smoothstep(0.62, 0.92, r.x * 0.55 + f * 0.60) * smoothstep(0.35, 0.85, q.y);
  col = mix(col, colCream, creamMask * 0.42);
  float inkCrevice = 1.0 - smoothstep(0.18, 0.50, r.y);
  col = mix(col, colVoid, inkCrevice * 0.74);

  // Tactile 2-axis surface normal of the glossy liquid-resin heightfield!
  float eps = 0.014;
  float fx = fbm6(dom + vec2(eps, 0.0));
  float fy = fbm6(dom + vec2(0.0, eps));
  vec2 grad = vec2(fx - f, fy - f) / eps;
  vec3 N = normalize(vec3(-grad * 0.48, 1.0));
  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 H = normalize(lightDir + V);
  float dif  = clamp(dot(N, lightDir), 0.0, 1.0);
  float spec = pow(clamp(dot(N, H), 0.0, 1.0), 56.0);
  float rimSpec = pow(clamp(dot(N, normalize(vec3(-lightDir.x, -lightDir.y, 0.9) + V)), 0.0, 1.0), 22.0);

  float ao = 0.42 + 0.58 * smoothstep(0.12, 0.74, f);
  col *= (0.34 + 0.96 * dif) * ao;
  col += mix(colCream, vec3(1.0), 0.6) * spec * 0.36;
  col += colLight * rimSpec * 0.10;

  // Razor-sharp 24K Kintsugi Metallic Gold-Leaf Veins tracing the intermediate warp contour!
  if (stages >= 2 && goldAmt > 0.01) {
    float contourA = abs(fract(r.y * 2.15 + f * 1.35 + 0.12) - 0.5);
    float contourB = abs(fract(r.x * 1.65 - q.y * 1.20 + 0.35) - 0.5);
    float widthMod = 0.65 + 0.75 * q.x;
    float veinMain = exp(-contourA * (72.0 / widthMod)) * smoothstep(0.22, 0.68, f);
    float veinFine = exp(-contourB * 115.0) * smoothstep(0.45, 0.82, r.x) * 0.58;
    float goldMask = clamp((veinMain + veinFine) * goldAmt, 0.0, 1.0);

    float flake = 0.72 + 0.56 * qnoise(dom * 36.0);
    float goldLit = 0.38 + 1.15 * dif + 1.45 * pow(clamp(dot(N, H), 0.0, 1.0), 24.0);
    vec3 goldCol = goldBase * goldLit * flake + goldSpec * spec * 1.35;

    float goldShadow = exp(-abs(contourA - 0.022) * 85.0) * smoothstep(0.24, 0.70, f) * goldAmt;
    col *= (1.0 - 0.42 * goldShadow);
    col = mix(col, goldCol, clamp(goldMask * 0.92, 0.0, 0.96));
    col += goldSpec * pow(veinMain, 3.0) * goldAmt * (0.20 + 0.55 * spec);
  }
  return col;
}

void main() {
  vec2 uv = v_uv;
  float aspect = u_resolution.x / u_resolution.y;
  vec2 p = (uv * 2.0 - 1.0) * vec2(aspect, 1.0);

  float warpAmt = u_params.x;
  float goldAmt = u_params.y;
  float spd     = u_params.z;
  float mode    = u_params.w;
  float t       = u_time * spd * 0.22;

  vec2 drag = vec2((u_view.x - 0.35) * 0.55, (u_view.y - 0.12) * 0.55);
  vec3 lightDir = normalize(vec3(-0.52 + drag.x * 0.65, 0.62 + drag.y * 0.55, 0.78));
  vec2 sp = p * 1.48 + drag * 0.45;

  vec3 col = vec3(0.0);

  if (mode > 2.5) {
    // Mode 3: 3-Column Teaching Comparison (0-stage fBM | 1-stage Warp | 2-stage IQ Nested Warp)
    int stages = (uv.x < 0.3333) ? 0 : ((uv.x < 0.6666) ? 1 : 2);
    col = shadeFluidResin(sp, max(warpAmt, 0.85), goldAmt, t, lightDir, 0.0, stages);

    float d1 = abs(uv.x - 0.3333);
    float d2 = abs(uv.x - 0.6666);
    float divLine = max(1.0 - smoothstep(0.0, 0.0028, d1), 1.0 - smoothstep(0.0, 0.0028, d2));
    float divGlow = (exp(-d1 * 180.0) + exp(-d2 * 180.0)) * 0.18;
    col += vec3(0.60, 0.95, 0.85) * divGlow;
    col = mix(col, vec3(0.95, 0.99, 0.97), divLine);
  } else if (mode > 0.5 && mode < 1.5) {
    // Mode 1: JWST / Stylized Cosmic Cliffs Nebula
    vec2 np = p * 1.38 + drag * 0.35;
    vec2 q = vec2(
      fbm4(np + vec2(0.0, 0.0) + t * vec2(0.11, 0.07)),
      fbm4(np + vec2(5.2, 1.3) - t * vec2(0.08, 0.12))
    );
    vec2 r = vec2(
      fbm4(np + warpAmt * 3.0 * (q - 0.5) + vec2(1.7, 9.2) + t * vec2(0.16, -0.09)),
      fbm4(np + warpAmt * 3.0 * (q - 0.5) + vec2(8.3, 2.8) + t * vec2(-0.13, 0.14))
    );
    vec2 dom = np + warpAmt * 2.8 * (r - 0.5);
    float f = fbm6(dom);

    float cliffLine = -0.04 + 0.24 * sin(p.x * 1.25 - 0.45) - 0.14 * p.x
                    + (f - 0.5) * 0.92 + (r.x - 0.5) * 0.52;
    float inSpace   = smoothstep(cliffLine - 0.12, cliffLine + 0.28, p.y);
    float rimZone   = exp(-abs(p.y - cliffLine) * 8.5);
    float tightRim  = exp(-abs(p.y - cliffLine) * 26.0);

    vec3 spaceVoid = vec3(0.001, 0.002, 0.008);
    vec3 deepBlue  = vec3(0.006, 0.038, 0.145);
    vec3 cyanMist  = vec3(0.025, 0.240, 0.460);
    vec3 dustDark  = vec3(0.012, 0.005, 0.006);
    vec3 dustRust  = vec3(0.145, 0.036, 0.012);
    vec3 dustAmber = vec3(0.560, 0.185, 0.032);
    vec3 rimGold   = vec3(1.180, 0.620, 0.180);
    vec3 rimCyan   = vec3(0.280, 0.720, 1.050);

    float steam = smoothstep(0.28, 0.85, f * 0.60 + q.y * 0.55) * exp(-max(p.y - cliffLine, 0.0) * 2.4);
    vec3 skyCol = mix(spaceVoid, deepBlue, smoothstep(0.32, 0.88, q.x * 0.55 + f * 0.50) * 0.65);
    skyCol += cyanMist * steam * 0.55;
    skyCol += rimCyan * rimZone * (0.20 + 0.55 * f) * 0.42;

    float eps = 0.016;
    float fx = fbm6(dom + vec2(eps, 0.0));
    float fy = fbm6(dom + vec2(0.0, eps));
    vec2 grad = vec2(fx - f, fy - f) / eps;
    vec3 N = normalize(vec3(-grad * 0.55, 1.0));
    float uvLight = clamp(dot(N, normalize(vec3(-0.22, 0.88, 0.42))), 0.0, 1.0);

    vec3 dustCol = mix(dustDark, dustRust, smoothstep(0.18, 0.74, f));
    dustCol = mix(dustCol, dustAmber, smoothstep(0.40, 0.86, f * 0.62 + r.x * 0.52) * (0.35 + 0.65 * uvLight));
    float darkPillar = 1.0 - smoothstep(0.22, 0.56, r.y);
    dustCol = mix(dustCol, dustDark * 0.45, darkPillar * 0.80);
    dustCol *= (0.38 + 0.92 * uvLight);
    dustCol += dustAmber * pow(clamp(length(grad) * 0.42, 0.0, 1.0), 1.6) * smoothstep(0.35, 0.80, f) * 0.45;

    vec3 gas = mix(dustCol, skyCol, inSpace);
    gas += rimGold * (rimZone * 0.42 + tightRim * 0.68) * (0.45 + 0.75 * uvLight) * (0.65 + 0.45 * goldAmt);
    gas += rimCyan * tightRim * smoothstep(0.35, 0.85, q.x) * 0.35;

    vec3 stars = hubbleStars(p + drag * 0.14, u_time) + hubbleStars(p * 1.65 + vec2(3.7, -2.1) + drag * 0.08, u_time) * 0.55;
    float starVis = mix(0.22 * (1.0 - 0.65 * darkPillar), 1.15, inSpace);
    col = gas + stars * starVis * (0.65 + 0.55 * goldAmt);
  } else {
    // Mode 0 (翡翠鎏金流体画) & Mode 2 (黑曜熔金丙烯画)
    col = shadeFluidResin(sp, warpAmt, goldAmt, t, lightDir, mode, 2);
  }

  // Filmic ACES tone mapping + sRGB gamma
  col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
  col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));
  outColor = vec4(finishColor(col, p), 1.0);
}
