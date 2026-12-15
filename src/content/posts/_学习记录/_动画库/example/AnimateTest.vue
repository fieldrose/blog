<template>
  <!-- Animate 示例 -->
  <div ref="card">
    <DemoShell
      title="轻量级动效解决方案"
      subtitle="路径变形 + 环绕粒子"
      @replay="replay"
    >
      <div class="stage">
        <svg class="art" viewBox="0 0 400 300" aria-hidden="true">
          <defs>
            <linearGradient id="anime-stroke" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#38bdf8" />
              <stop offset="50%" stop-color="#a78bfa" />
              <stop offset="100%" stop-color="#f472b6" />
            </linearGradient>
            <linearGradient id="anime-fill" x1="0" y1="0" x2="0.7" y2="1">
              <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.16" />
              <stop offset="55%" stop-color="#a855f7" stop-opacity="0.2" />
              <stop offset="100%" stop-color="#ec4899" stop-opacity="0.12" />
            </linearGradient>
          </defs>

          <!-- 变形目标：只提供路径数据，不参与绘制 -->
          <g class="targets">
            <path
              v-for="(d, i) in SHAPES"
              :key="i"
              :d="d"
              :ref="el => (shapeEls[i] = el)"
            />
          </g>

          <g ref="ringRef" class="ring">
            <circle
              v-for="dot in dots"
              :key="dot.id"
              :cx="dot.cx"
              :cy="dot.cy"
              :r="dot.r"
              :fill="dot.fill"
              :opacity="dot.opacity"
            />
          </g>

          <path ref="shapeRef" class="shape" :d="SHAPES[0]" />
        </svg>
      </div>
    </DemoShell>
  </div>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount, nextTick } from "vue";
import { animate, svg } from "animejs";
import DemoShell from "./DemoShell.vue";

const shapeRef = ref(null);
const ringRef = ref(null);
const shapeEls = ref([]);

// 单步变形时长，四个形态循环一圈约 7.5s
const STEP_DURATION = 1500;

// 每次重放递增，旧的链式回调据此失效，避免 cancel 后旧动画继续接龙
let runId = 0;
let morphAnim = null;
let ringAnim = null;
let step = 0;

const VIEW_W = 400;
const VIEW_H = 300;
const CX = VIEW_W / 2;
const CY = VIEW_H / 2;
const R = 82;

const fmt = n => Number(n.toFixed(2));

// 极坐标转笛卡尔坐标
const polarPoint = (angle, radius) => [
  fmt(CX + Math.cos(angle) * radius),
  fmt(CY + Math.sin(angle) * radius),
];

// 点集转闭合折线路径
const toLinePath = points =>
  `M${points.map(([x, y]) => `${x} ${y}`).join(" L")} Z`;

// 正多边形
const polygonPath = (sides, radius, offset = -Math.PI / 2) =>
  toLinePath(
    Array.from({ length: sides }, (_, i) =>
      polarPoint(offset + (i * Math.PI * 2) / sides, radius)
    )
  );

// 外/内顶点交替的星形
const starPath = (tips, outer, inner, offset = -Math.PI / 2) =>
  toLinePath(
    Array.from({ length: tips * 2 }, (_, i) =>
      polarPoint(offset + (i * Math.PI) / tips, i % 2 ? inner : outer)
    )
  );

// Catmull-Rom 闭合样条转三次贝塞尔，用于生成柔和的团块轮廓
function smoothClosedPath(points) {
  const n = points.length;
  let d = `M${points[0][0]} ${points[0][1]}`;
  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n];
    const p1 = points[i];
    const p2 = points[(i + 1) % n];
    const p3 = points[(i + 2) % n];
    const c1 = [
      fmt(p1[0] + (p2[0] - p0[0]) / 6),
      fmt(p1[1] + (p2[1] - p0[1]) / 6),
    ];
    const c2 = [
      fmt(p2[0] - (p3[0] - p1[0]) / 6),
      fmt(p2[1] - (p3[1] - p1[1]) / 6),
    ];
    d += ` C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${p2[0]} ${p2[1]}`;
  }
  return `${d} Z`;
}

// 用正弦扰动半径得到不规则但平滑的团块，相位固定以保证 SSR 与客户端一致
const blobPath = (radius, wobble, phase, lobes = 3) =>
  smoothClosedPath(
    Array.from({ length: 8 }, (_, i) => {
      const angle = (i * Math.PI * 2) / 8;
      return polarPoint(
        angle,
        radius * (1 + wobble * Math.sin(lobes * angle + phase))
      );
    })
  );

// 变形序列：方块 → 团块 → 五角星 → 六边形 → 团块
const SHAPES = [
  polygonPath(4, R * 1.02, -Math.PI / 2 + 0.12),
  blobPath(R * 0.98, 0.05, 0.6),
  starPath(5, R * 1.1, R * 0.46),
  polygonPath(6, R * 1.02),
  blobPath(R, 0.06, 2.2),
];

// 环绕粒子环：半径固定，尺寸与透明度按序号做确定性变化
const DOT_COUNT = 44;
const DOT_RING = 132;
const DOT_COLORS = ["#22d3ee", "#38bdf8", "#a78bfa", "#f472b6"];

const dots = Array.from({ length: DOT_COUNT }, (_, i) => {
  const [cx, cy] = polarPoint((i * Math.PI * 2) / DOT_COUNT, DOT_RING);
  return {
    id: i,
    cx,
    cy,
    r: fmt(1.5 + ((i * 5) % 4) * 0.4),
    fill: DOT_COLORS[i % DOT_COLORS.length],
    opacity: fmt(0.55 + ((i * 3) % 3) * 0.15),
  };
});

// 每步单独建动画：morphTo 在创建时读取当前 d，保证从上一步的形态接着变形
function morphNext() {
  const id = runId;
  morphAnim = animate(shapeRef.value, {
    d: svg.morphTo(shapeEls.value[(step + 1) % SHAPES.length], 0.6),
    duration: STEP_DURATION,
    ease: "inOutQuad",
    onComplete: () => {
      if (id !== runId) return;
      step = (step + 1) % SHAPES.length;
      morphNext();
    },
  });
}

// 重放：清掉当前变形，回到起始形态后重新接龙
function replay() {
  if (morphAnim) morphAnim.cancel();
  runId += 1;
  step = 0;
  shapeRef.value.setAttribute("d", SHAPES[0]);
  morphNext();
}

onMounted(() => {
  nextTick(() => {
    // 粒子环匀速自转，与形状变形彼此独立
    ringAnim = animate(ringRef.value, {
      rotate: 360,
      duration: 24000,
      ease: "linear",
      loop: true,
    });

    animate([shapeRef.value, ringRef.value], {
      opacity: [0, 1],
      duration: 700,
      ease: "outCubic",
    });

    morphNext();
  });
});

onBeforeUnmount(() => {
  if (morphAnim) morphAnim.cancel();
  if (ringAnim) ringAnim.cancel();
});
</script>

<style scoped>
.stage {
  display: flex;
  justify-content: center;
  margin-top: 24px;
}

.art {
  width: 100%;
  max-width: 420px;
  height: auto;
  overflow: visible;
}

.targets {
  fill: none;
  stroke: none;
  opacity: 0;
  pointer-events: none;
}

.ring {
  transform-origin: 200px 150px;
}

.shape {
  fill: url(#anime-fill);
  stroke: url(#anime-stroke);
  stroke-width: 2.4;
  stroke-linejoin: round;
  filter: drop-shadow(0 0 6px rgba(56, 189, 248, 0.5))
    drop-shadow(0 0 20px rgba(168, 85, 247, 0.35));
}
</style>
