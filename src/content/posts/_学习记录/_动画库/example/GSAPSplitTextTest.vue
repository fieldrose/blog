vue3 组件
<template>
  <DemoShell
    title="GSAP SplitText"
    subtitle="同一组件内三种拆字动画"
    :replay-disabled="isPlaying"
    @replay="replay"
  >
    <div class="split-text">
      <span ref="line1" class="line-splitText">GSAP SplitText 逐字上浮</span>
      <span ref="line2" class="line-splitText"
        >GSAP SplitText 从中间向两侧缩放弹出</span
      >
      <span ref="line3" class="line-splitText"
        >GSAP SplitText 从遮罩下方升起</span
      >
    </div>
  </DemoShell>
</template>
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

import { gsap } from "gsap";
import { SplitText } from "gsap/SplitText";

import DemoShell from "./DemoShell.vue";

// SplitText 的 ESM 入口不会自动拿到 gsap 核心实例（内部依赖 window.gsap），
// 不注册会在 SplitText.create 时抛出 toArray 相关的 undefined 错误。
gsap.registerPlugin(SplitText);

const line1 = ref<HTMLElement | null>(null);
const line2 = ref<HTMLElement | null>(null);
const line3 = ref<HTMLElement | null>(null);

// 播放锁：动画进行中禁用重放按钮，避免重复触发导致 tween 叠加
const isPlaying = ref(false);

let tl: gsap.core.Timeline | null = null;
let splits: SplitText[] = [];

function buildTimeline() {
  const lines = [line1.value, line2.value, line3.value];
  if (lines.some(el => !el)) return null;

  // 每行独立拆分。一次 create 多行时 chars 顺序会被合并，
  // 逐行拆才能各自控制错峰方向与缓动。
  splits = lines.map((el, i) =>
    SplitText.create(el!, {
      type: "chars,words",
      // 第一行用 mask 包一层，字符从下方进入时被裁切，形成遮罩式上浮
      mask: i === 0 ? "words" : undefined,
    })
  );

  const [split1, split2, split3] = splits;

  const t = gsap.timeline({
    paused: true,
    onStart: () => {
      isPlaying.value = true;
    },
    onComplete: () => {
      isPlaying.value = false;
    },
  });

  // 第一行：逐字上浮（字符从遮罩下方升起）
  t.fromTo(
    split1.chars,
    { yPercent: 120, opacity: 0 },
    {
      yPercent: 0,
      opacity: 1,
      duration: 0.8,
      ease: "power3.out",
      stagger: 0.05,
    },
    0
  );

  // 第二行：从中间向两侧缩放弹出
  t.fromTo(
    split2.chars,
    { scale: 0, opacity: 0, rotate: -15 },
    {
      scale: 1,
      opacity: 1,
      rotate: 0,
      duration: 0.7,
      ease: "back.out(2)",
      stagger: { each: 0.045, from: "center" },
    },
    0.4
  );

  // 第三行：3D 翻转归位，弹性收尾
  t.fromTo(
    split3.chars,
    { rotationX: -90, yPercent: 60, opacity: 0, transformOrigin: "50% 100%" },
    {
      rotationX: 0,
      yPercent: 0,
      opacity: 1,
      duration: 1.1,
      ease: "elastic.out(1, 0.6)",
      stagger: 0.045,
    },
    0.75
  );

  return t;
}

// 防抖：播放中（isPlaying / tl.isActive）一律忽略点击
function replay() {
  if (!tl || isPlaying.value || tl.isActive()) return;
  tl.restart();
}

onMounted(() => {
  tl = buildTimeline();
  tl?.play();
});

onBeforeUnmount(() => {
  tl?.kill();
  splits.forEach(split => split.revert());
  tl = null;
  splits = [];
});
</script>

<style scoped>
.split-text {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 24px;
  /* 第三行的 rotationX 需要透视才有立体感 */
  perspective: 800px;
}

.line-splitText {
  display: block;
  font-size: clamp(20px, 3vw, 34px);
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: 0.01em;
}

/* SplitText 生成的字符/单词默认 inline-block，继承行内颜色与字重 */
.line :deep(.char) {
  display: inline-block;
  will-change: transform, opacity;
}
</style>
