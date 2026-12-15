<template>
  <!-- Pixi 示例：万级粒子 GPU 合成 -->
  <DemoShell
    title="万级粒子 GPU 合成"
    subtitle="12000 个粒子单批提交，逐帧只改位置与颜色"
    @replay="replay"
  >
    <div ref="stageRef" class="stage">
      <canvas ref="canvasRef" class="canvas"></canvas>
      <div class="caption">
        <span class="caption-label">PARTICLES</span>
        <span class="caption-value">12000</span>
      </div>
    </div>
  </DemoShell>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";

import DemoShell from "./DemoShell.vue";

import type { Application, Particle, ParticleContainer } from "pixi.js";

const stageRef = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

const COUNT = 12000;
// 粒子原点图尺寸，粒子实际大小通过 scale 控制
const DOT_TEXTURE_SIZE = 32;

// 固定种子的伪随机数，保证每次重放与不同设备上的分布一致
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 与站内其它示例同一套色板，白色占比更高以贴合原效果的碎钻质感
const PALETTE = [
  0x22d3ee, 0x60a5fa, 0xa78bfa, 0xf472b6, 0x34d399, 0xfacc15, 0xf9a8d4,
];

let app: Application | null = null;
let particles: Particle[] = [];
let stageEl: HTMLDivElement | null = null;
let resizeObserver: ResizeObserver | null = null;
let disposed = false;

// 画布 CSS 尺寸，逐帧计算粒子位置时使用
let viewW = 0;
let viewH = 0;
// 尺寸变化只做标记，真正 resize 放到下一帧 tick 里，避免清空画布后单独绘制一帧
let pendingResize = false;

// elapsed 持续累加驱动自转与闪烁；entrance 在重放时归零，只控制入场
let elapsed = 0;
let entrance = 0;

// 每个粒子的静态属性拆成 TypedArray，避免逐帧读取对象属性
const angles = new Float32Array(COUNT);
const radii = new Float32Array(COUNT);
const speeds = new Float32Array(COUNT);
const alphas = new Float32Array(COUNT);
const twinkles = new Float32Array(COUNT);
const phases = new Float32Array(COUNT);
const delays = new Float32Array(COUNT);

// 用 canvas 画一张中心亮、边缘透明的圆点贴图，所有粒子共用
function createDotTexture(Texture: typeof import("pixi.js").Texture) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = DOT_TEXTURE_SIZE;
  const ctx = canvas.getContext("2d")!;
  const half = DOT_TEXTURE_SIZE / 2;
  const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
  gradient.addColorStop(0, "rgba(255, 255, 255, 1)");
  gradient.addColorStop(0.35, "rgba(255, 255, 255, 0.85)");
  gradient.addColorStop(0.7, "rgba(255, 255, 255, 0.22)");
  gradient.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, DOT_TEXTURE_SIZE, DOT_TEXTURE_SIZE);
  return Texture.from(canvas);
}

function tick(ticker: { deltaMS: number }) {
  if (!app || particles.length === 0) return;

  // resize 会清空画布，放在 tick 里与后续绘制同帧完成，
  // 否则 ResizeObserver 回调里先清空、下一帧才绘制，拖拽缩放时会看到闪烁
  if (pendingResize && stageEl) {
    pendingResize = false;
    const w = Math.max(stageEl.clientWidth, 1);
    const h = Math.max(stageEl.clientHeight, 1);
    if (w !== viewW || h !== viewH) {
      viewW = w;
      viewH = h;
      app.renderer.resize(w, h);
    }
  }

  const dt = Math.min(ticker.deltaMS / 1000, 0.05);
  elapsed += dt;
  entrance += dt;

  const cx = viewW / 2;
  const cy = viewH / 2;
  // 半径按画布尺寸归一化，窗口变化时无需重建粒子
  const rx = viewW * 0.46;
  const ry = viewH * 0.46;

  for (let i = 0; i < COUNT; i++) {
    const p = particles[i];

    // 入场：从 2.6 倍半径处收拢，缓出曲线让收尾更慢
    const t = (entrance - delays[i]) / 1.15;
    const k = t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.pow(1 - t, 3);
    const spread = 2.6 - 1.6 * k;

    const angle = angles[i] + speeds[i] * elapsed;
    const breath = 1 + 0.04 * Math.sin(elapsed * 0.6 + phases[i]);
    const radius = radii[i] * spread * breath;

    p.x = cx + Math.cos(angle) * rx * radius;
    p.y = cy + Math.sin(angle) * ry * radius;
    // 闪烁与入场淡入叠加，颜色属性设为动态后每帧自动上传
    p.alpha =
      alphas[i] * k * (0.7 + 0.3 * Math.sin(elapsed * twinkles[i] + phases[i]));
  }
}

function replay() {
  entrance = 0;
}

onMounted(async () => {
  await nextTick();
  const stage = stageRef.value;
  const canvas = canvasRef.value;
  if (!stage || !canvas || disposed) return;

  // pixi 体积较大，仅在客户端按需加载，避免参与 SSR 与首屏包体
  const { Application, Particle, ParticleContainer, Texture } =
    await import("pixi.js");
  if (disposed) return;

  const pixiApp = new Application();
  await pixiApp.init({
    canvas,
    width: Math.max(stage.clientWidth, 1),
    height: Math.max(stage.clientHeight, 1),
    backgroundAlpha: 0,
    antialias: false,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
    // 不交给 pixi 写内联尺寸，画布尺寸始终由 CSS 的 100% 兜住，
    // 避免 resize 与样式更新之间出现画布与容器尺寸不一致的空隙
    autoDensity: false,
  });
  if (disposed) {
    pixiApp.destroy({ removeView: false }, { children: true });
    return;
  }

  app = pixiApp;
  stageEl = stage;
  viewW = Math.max(stage.clientWidth, 1);
  viewH = Math.max(stage.clientHeight, 1);

  const texture = createDotTexture(Texture);
  const rand = mulberry32(20261215);
  const list: Particle[] = [];

  for (let i = 0; i < COUNT; i++) {
    // 半径取幂次让中心更密；再抽少量粒子铺到外圈形成稀疏光晕
    let radius = Math.pow(rand(), 1.7);
    if (rand() < 0.09) radius = 0.85 + rand() * 0.38;

    angles[i] = rand() * Math.PI * 2;
    radii[i] = radius;
    // 角速度略有差异，整体呈现错位的旋涡而不是刚性转盘
    speeds[i] = 0.01 + rand() * 0.03;
    // 少数大颗粒更亮，模拟原效果里的高光碎钻
    const sizeRoll = rand();
    const size = sizeRoll > 0.92 ? 4.4 + rand() * 2.6 : 1.6 + rand() * 2.2;
    const colorRoll = rand();
    const tint =
      colorRoll < 0.36
        ? 0xe2e8f0
        : PALETTE[Math.floor(rand() * PALETTE.length)];
    alphas[i] = 0.4 + rand() * 0.6;
    twinkles[i] = 0.8 + rand() * 2.2;
    phases[i] = rand() * Math.PI * 2;
    delays[i] = rand() * 0.55;

    list.push(
      new Particle({
        texture,
        x: 0,
        y: 0,
        anchorX: 0.5,
        anchorY: 0.5,
        scaleX: size / DOT_TEXTURE_SIZE,
        scaleY: size / DOT_TEXTURE_SIZE,
        tint,
        alpha: 0,
      })
    );
  }

  particles = list;

  // 所有粒子共用一个贴图与一个容器，整批交给 GPU 一次合成
  const cloud: ParticleContainer = new ParticleContainer({
    texture,
    particles: list,
    dynamicProperties: { position: true, color: true },
  });
  // 叠加混合让密集处的光点自然堆亮，形成中心高光
  cloud.blendMode = "add";
  // 构造函数直接注入粒子不会标记脏数据，需手动触发一次静态属性（尺寸/锚点）上传
  cloud.update();

  app.stage.addChild(cloud);

  app.ticker.add(tick);

  // 只记录尺寸变化，实际 resize 与绘制在 tick 中同帧完成
  resizeObserver = new ResizeObserver(() => {
    pendingResize = true;
  });
  resizeObserver.observe(stage);
});

onBeforeUnmount(() => {
  disposed = true;
  resizeObserver?.disconnect();
  resizeObserver = null;
  pendingResize = false;
  stageEl = null;
  if (app) {
    app.ticker.remove(tick);
    app.destroy(
      { removeView: false },
      { children: true, texture: true, textureSource: true }
    );
    app = null;
  }
  particles = [];
});
</script>

<style scoped>
.stage {
  position: relative;
  height: clamp(220px, 32vw, 340px);
  margin-top: 24px;
  border-radius: 14px;
  overflow: hidden;
  background:
    radial-gradient(
      32% 48% at 50% 50%,
      rgba(191, 219, 254, 0.14),
      transparent 72%
    ),
    radial-gradient(
      70% 90% at 50% 50%,
      rgba(59, 130, 246, 0.16),
      transparent 70%
    ),
    radial-gradient(120% 120% at 50% 50%, #0b1220 0%, #05070e 70%);
}

.canvas {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
}

.stage::after {
  position: absolute;
  inset: 0;
  background: radial-gradient(
    120% 120% at 50% 50%,
    transparent 55%,
    rgba(5, 7, 14, 0.82) 100%
  );
  content: "";
  pointer-events: none;
}

.caption {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  pointer-events: none;
}

.caption-label {
  color: rgba(226, 232, 240, 0.55);
  font-size: clamp(9px, 1vw, 11px);
  letter-spacing: 0.42em;
  text-indent: 0.42em;
  text-shadow: 0 1px 10px rgba(5, 7, 14, 0.9);
}

.caption-value {
  background: linear-gradient(90deg, #7dd3fc 0%, #c7d2fe 45%, #f9a8d4 100%);
  background-clip: text;
  color: transparent;
  font-size: clamp(46px, 9vw, 88px);
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1;
  opacity: 0.92;
  filter: drop-shadow(0 0 18px rgba(125, 211, 252, 0.25));
  -webkit-background-clip: text;
}
</style>
