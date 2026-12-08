// Cosmic Cliffs Nebula — Stylized 2D Domain Warping
// Based on Inigo Quilez's 2-stage nested domain warping f(p + f(p + f(p)))
// Drag with mouse to pan the nebula & starfield.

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

vec3 finishColor(vec3 c, vec2 p, vec2 fragCoord) {
    c = max(c, 0.0);
    c *= 1.0 - 0.06 * smoothstep(0.5, 2.3, length(p));
    c += (hash21(fragCoord) - 0.5) / 255.0;
    return clamp(c, 0.0, 1.0);
}

// C2 quintic-smoothed 2D value noise (zero 1st & 2nd derivative seams)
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

// Rotated fBM using exact 3-4-5 Pythagorean rotation matrix
const mat2 FBM_ROT = mat2(0.80, 0.60, -0.60, 0.80);

float fbm4(vec2 p) {
    float f = 0.0;
    float a = 0.50;
    for (int i = 0; i < 4; i++) {
        f += a * qnoise(p);
        p = FBM_ROT * p * 2.02 + vec2(11.3, 7.1);
        a *= 0.50;
    }
    return f / 0.9375;
}

float fbm6(vec2 p) {
    float f = 0.0;
    float a = 0.50;
    for (int i = 0; i < 6; i++) {
        f += a * qnoise(p);
        p = FBM_ROT * p * 2.03 + vec2(13.7, 9.2);
        a *= 0.50;
    }
    return f / 0.984375;
}

// Multi-layer deep-space starfield with subtle 4-point diffraction spikes
vec3 cosmicStars(vec2 p, float t) {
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

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
    vec2 uv = fragCoord / iResolution.xy;
    float aspect = iResolution.x / max(iResolution.y, 1.0);
    vec2 p = (uv * 2.0 - 1.0) * vec2(aspect, 1.0);

    float warpAmt = 1.05;
    float glowAmt = 1.05;
    float spd     = 0.60;
    float t       = iTime * spd * 0.22;

    // Optional mouse drag parallax (matches default neutral view when untouched)
    vec2 drag = vec2(0.0);
    if (iMouse.z > 0.0 || iMouse.x > 0.0) {
        vec2 m = iMouse.xy / iResolution.xy;
        drag = (m - 0.5) * 1.1;
    }

    vec2 np = p * 1.38 + drag * 0.35;

    // 2-stage nested domain warp
    vec2 q = vec2(
        fbm4(np + t * vec2(0.11, 0.07)),
        fbm4(np + vec2(5.2, 1.3) - t * vec2(0.08, 0.12))
    );
    vec2 r = vec2(
        fbm4(np + warpAmt * 3.0 * (q - 0.5) + vec2(1.7, 9.2) + t * vec2(0.16, -0.09)),
        fbm4(np + warpAmt * 3.0 * (q - 0.5) + vec2(8.3, 2.8) + t * vec2(-0.13, 0.14))
    );
    vec2 dom = np + warpAmt * 2.8 * (r - 0.5);
    float f = fbm6(dom);

    // Warped diagonal cosmic cliff silhouette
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

    // Ionized upper deep-space glow
    float steam = smoothstep(0.28, 0.85, f * 0.60 + q.y * 0.55) * exp(-max(p.y - cliffLine, 0.0) * 2.4);
    vec3 skyCol = mix(spaceVoid, deepBlue, smoothstep(0.32, 0.88, q.x * 0.55 + f * 0.50) * 0.65);
    skyCol += cyanMist * steam * 0.55;
    skyCol += rimCyan * rimZone * (0.20 + 0.55 * f) * 0.42;

    // 2-axis finite-difference heightfield relief lighting on lower cosmic dust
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
    gas += rimGold * (rimZone * 0.42 + tightRim * 0.68) * (0.45 + 0.75 * uvLight) * (0.65 + 0.45 * glowAmt);
    gas += rimCyan * tightRim * smoothstep(0.35, 0.85, q.x) * 0.35;

    vec3 stars = cosmicStars(p + drag * 0.14, iTime)
               + cosmicStars(p * 1.65 + vec2(3.7, -2.1) + drag * 0.08, iTime) * 0.55;
    float starVis = mix(0.22 * (1.0 - 0.65 * darkPillar), 1.15, inSpace);
    vec3 col = gas + stars * starVis * (0.65 + 0.55 * glowAmt);

    // Filmic ACES tone mapping + sRGB gamma
    col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
    col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));
    fragColor = vec4(finishColor(col, p, fragCoord), 1.0);
}