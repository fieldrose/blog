<template>
  <!-- Three.js 示例：3D 线框球 + 粒子星空 -->
  <DemoShell
    title="3D 线框球与粒子"
    subtitle="WebGL 渲染 · 相机推进 · 双层线框球自转 + 背景粒子"
    @replay="replay"
  >
    <div ref="stageRef" class="stage">
      <canvas ref="canvasRef" class="canvas"></canvas>
      <div class="caption">
        <span class="caption-label">WEBGL 3D</span>
        <span class="caption-value">Three.js</span>
      </div>
    </div>
  </DemoShell>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";

import DemoShell from "./DemoShell.vue";

import type * as THREE from "three";

const stageRef = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

let disposed = false;
let stageEl: HTMLDivElement | null = null;
let resizeObserver: ResizeObserver | null = null;

// Three.js 对象引用，用于后续清理
let renderer: THREE.WebGLRenderer | null = null;
let scene: THREE.Scene | null = null;
let camera: THREE.PerspectiveCamera | null = null;
let outerSphere: THREE.LineSegments | null = null;
let innerSphere: THREE.LineSegments | null = null;
let particles: THREE.Points | null = null;
let rafId = 0;

// 入场进度：replay 时归零，控制相机推进与淡入
let entrance = 0;
// elapsed 持续累加驱动旋转与呼吸
let elapsed = 0;

// 画布 CSS 尺寸，动画循环里读取
let viewW = 0;
let viewH = 0;
// 尺寸变化只做标记，真正 resize 放到下一帧 raf 里与绘制同帧完成，
// 避免 ResizeObserver 回调里 setSize 先清空画布、下一帧才 render 导致闪烁
let pendingResize = false;

function animate() {
  if (!scene || !camera || !outerSphere || !innerSphere || !particles || disposed) return;

  // resize 会清空画布，放在 raf 里与 render 同帧完成，避免闪烁
  if (pendingResize && stageEl && renderer && camera) {
    pendingResize = false;
    const nw = Math.max(stageEl.clientWidth, 1);
    const nh = Math.max(stageEl.clientHeight, 1);
    if (nw !== viewW || nh !== viewH) {
      viewW = nw;
      viewH = nh;
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh, false);
    }
  }

  const dt = 1 / 60;
  elapsed += dt;
  entrance += dt;

  // 相机推进：入场阶段 camera.z 从 7 推进到 5，缓动让收尾更慢
  const t = Math.min(entrance / 1.2, 1);
  const ease = 1 - Math.pow(1 - t, 3);
  camera.position.z = 7 - 2 * ease;

  // 外层线框球：缓慢自转
  outerSphere.rotation.x += 0.002;
  outerSphere.rotation.y += 0.003;

  // 内层线框球：反向 + 更快转速，形成错位视觉
  innerSphere.rotation.x -= 0.004;
  innerSphere.rotation.y -= 0.006;

  // 粒子系统：整体缓慢旋转 + 呼吸缩放
  particles.rotation.y += 0.0005;
  const breath = 1 + 0.03 * Math.sin(elapsed * 0.4);
  particles.scale.setScalar(breath);

  renderer!.render(scene, camera);
  rafId = requestAnimationFrame(animate);
}

function replay() {
  entrance = 0;
}

onMounted(async () => {
  await nextTick();
  const stage = stageRef.value;
  const canvas = canvasRef.value;
  if (!stage || !canvas || disposed) return;

  // three 体积较大，按需动态加载，避免参与 SSR 与首屏包体
  const THREE = await import("three");
  if (disposed) return;

  stageEl = stage;
  viewW = Math.max(stage.clientWidth, 1);
  viewH = Math.max(stage.clientHeight, 1);

  // ---- 渲染器 ----
  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(viewW, viewH, false);

  // ---- 场景与相机 ----
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(60, viewW / viewH, 0.1, 100);
  camera.position.set(0, 0, 7);

  // ---- 外层线框球 ----
  const outerGeo = new THREE.IcosahedronGeometry(1.8, 2);
  const outerMat = new THREE.LineBasicMaterial({
    color: 0x22d3ee,
    transparent: true,
    opacity: 0.55,
  });
  outerSphere = new THREE.LineSegments(
    new THREE.EdgesGeometry(outerGeo),
    outerMat
  );
  scene.add(outerSphere);

  // ---- 内层线框球 ----
  const innerGeo = new THREE.IcosahedronGeometry(0.9, 1);
  const innerMat = new THREE.LineBasicMaterial({
    color: 0xf472b6,
    transparent: true,
    opacity: 0.7,
  });
  innerSphere = new THREE.LineSegments(
    new THREE.EdgesGeometry(innerGeo),
    innerMat
  );
  scene.add(innerSphere);

  // ---- 背景粒子 ----
  const PARTICLE_COUNT = 1200;
  const positions = new Float32Array(PARTICLE_COUNT * 3);
  const colors = new Float32Array(PARTICLE_COUNT * 3);

  const palette = [
    [0.9, 0.95, 1],    // 白
    [0.13, 0.83, 0.93], // cyan
    [0.64, 0.55, 0.98], // violet
    [0.96, 0.45, 0.71], // pink
    [0.6, 0.84, 0.69],  // green
  ];

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    // 在半径 4~10 的球壳上散布
    const radius = 4 + Math.random() * 6;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    positions[i * 3]     = radius * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = radius * Math.sin(phi) * Math.sin(theta);
    positions[i * 3 + 2] = radius * Math.cos(phi);

    // 从色板取颜色
    const c = palette[Math.floor(Math.random() * palette.length)];
    colors[i * 3]     = c[0];
    colors[i * 3 + 1] = c[1];
    colors[i * 3 + 2] = c[2];
  }

  const particleGeo = new THREE.BufferGeometry();
  particleGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  particleGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));

  const particleMat = new THREE.PointsMaterial({
    size: 0.05,
    vertexColors: true,
    transparent: true,
    opacity: 0.85,
    sizeAttenuation: true,
  });

  particles = new THREE.Points(particleGeo, particleMat);
  scene.add(particles);

  // ---- 启动循环 ----
  rafId = requestAnimationFrame(animate);

  // 只记录尺寸变化，真正 resize 与绘制在 raf 中同帧完成
  resizeObserver = new ResizeObserver(() => {
    pendingResize = true;
  });
  resizeObserver.observe(stage);
});

onBeforeUnmount(() => {
  disposed = true;
  cancelAnimationFrame(rafId);
  resizeObserver?.disconnect();
  resizeObserver = null;
  stageEl = null;

  // Three.js 资源清理
  if (outerSphere) {
    outerSphere.geometry.dispose();
    (outerSphere.material as THREE.Material).dispose();
  }
  if (innerSphere) {
    innerSphere.geometry.dispose();
    (innerSphere.material as THREE.Material).dispose();
  }
  if (particles) {
    particles.geometry.dispose();
    (particles.material as THREE.Material).dispose();
  }
  if (renderer) {
    renderer.dispose();
    renderer = null;
  }
  scene = null;
  camera = null;
  outerSphere = null;
  innerSphere = null;
  particles = null;
});
</script>

<style scoped>
.stage {
  position: relative;
  height: clamp(260px, 38vw, 400px);
  margin-top: 24px;
  border-radius: 14px;
  overflow: hidden;
  background:
    radial-gradient(
      50% 60% at 50% 50%,
      rgba(99, 102, 241, 0.18),
      transparent 65%
    ),
    radial-gradient(120% 120% at 50% 50%, #0a0f1f 0%, #040611 100%);
}

.canvas {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
}

.caption {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  pointer-events: none;
}

.caption-label {
  color: rgba(226, 232, 240, 0.4);
  font-size: clamp(8px, 0.9vw, 10px);
  letter-spacing: 0.5em;
  text-indent: 0.5em;
  text-shadow: 0 1px 8px rgba(5, 7, 14, 0.85);
}

.caption-value {
  background: linear-gradient(90deg, #22d3ee 0%, #c084fc 55%, #f472b6 100%);
  background-clip: text;
  color: transparent;
  font-size: clamp(36px, 7vw, 68px);
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1;
  opacity: 0.88;
  filter: drop-shadow(0 0 16px rgba(34, 211, 238, 0.2));
  -webkit-background-clip: text;
}
</style>
