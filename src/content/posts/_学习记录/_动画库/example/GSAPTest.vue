<template>
  <!-- GSAP 示例 -->
  <div ref="card">
    <DemoShell
      title="一条时间轴，控制多个元素"
      subtitle="elastic / back / expo 三档缓动"
      :replay-disabled="isPlaying"
      @replay="replay"
    >
      <div class="metric">
        <span class="number" ref="numberRef">0</span>
      </div>

      <div class="bars">
        <div class="bar-row" v-for="(bar, i) in bars" :key="bar.label">
          <span class="bar-label">{{ bar.label }}</span>
          <span class="bar-track">
            <span
              class="bar-fill"
              :style="{ width: bar.width }"
              :ref="el => (barRefs[i] = el)"
            ></span>
          </span>
        </div>
      </div>

      <div class="timeline" ref="timelineRef"></div>
    </DemoShell>
  </div>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount, nextTick } from "vue";
import { gsap } from "gsap";
import DemoShell from "./DemoShell.vue";

const card = ref(null);
const numberRef = ref(null);
const timelineRef = ref(null);
const barRefs = ref([]);

// 播放锁：动画进行中禁用重放按钮，避免重复触发导致 tween 叠加
const isPlaying = ref(false);
let tl = null;

// 五个错峰出场的元素：四条进度条 + 底部时间轴
const bars = [
  { label: "expo", width: "100%", ease: "expo.out" },
  { label: "back 1.6", width: "78%", ease: "back.out(1.6)" },
  { label: "elastic 1, 0.5", width: "56%", ease: "elastic.out(1, 0.5)" },
  { label: "back 2", width: "36%", ease: "back.out(2)" },
];

function buildTimeline() {
  const fills = barRefs.value.filter(Boolean);
  const counter = { val: 0 };

  // transformOrigin 固定在左侧，保证条从左向右生长
  gsap.set(fills, { transformOrigin: "left center" });
  gsap.set(timelineRef.value, { transformOrigin: "left center" });
  numberRef.value.textContent = "0.0";

  // paused 创建后手动 play；fromTo 固定起点，restart 时一定从初始态重新开始
  const t = gsap.timeline({
    paused: true,
    onStart: () => {
      isPlaying.value = true;
    },
    onComplete: () => {
      isPlaying.value = false;
    },
  });

  t.fromTo(
    card.value,
    { opacity: 0 },
    { opacity: 1, duration: 0.9, ease: "power2.out" },
    0
  )
    .fromTo(
      counter,
      { val: 0 },
      {
        val: 128.7,
        duration: 3,
        ease: "expo.out",
        onUpdate: () => {
          numberRef.value.textContent = counter.val.toFixed(1);
        },
      },
      0.4
    )
    .fromTo(
      fills[0],
      { scaleX: 0 },
      { scaleX: 1, duration: 1.4, ease: bars[0].ease },
      1.0
    )
    .fromTo(
      fills[1],
      { scaleX: 0 },
      { scaleX: 1, duration: 1.5, ease: bars[1].ease },
      1.4
    )
    .fromTo(
      fills[2],
      { scaleX: 0 },
      { scaleX: 1, duration: 1.8, ease: bars[2].ease },
      1.8
    )
    .fromTo(
      fills[3],
      { scaleX: 0 },
      { scaleX: 1, duration: 1.4, ease: bars[3].ease },
      2.2
    )
    .fromTo(
      timelineRef.value,
      { scaleX: 0 },
      { scaleX: 1, duration: 1.8, ease: "expo.out" },
      2.0
    );

  return t;
}

// 防抖：播放中（isPlaying / tl.isActive）一律忽略点击
function replay() {
  if (!tl || isPlaying.value || tl.isActive()) return;
  tl.restart();
}

onMounted(() => {
  nextTick(() => {
    tl = buildTimeline();
    tl.play();
  });
});

onBeforeUnmount(() => {
  if (tl) tl.kill();
});
</script>

<style scoped>
.metric {
  display: flex;
  align-items: baseline;
  gap: 12px;
  margin-top: 28px;
}

.number {
  font-size: clamp(48px, 9vw, 92px);
  font-weight: 800;
  line-height: 1;
  letter-spacing: -0.02em;
  background: linear-gradient(
    90deg,
    #22d3ee 0%,
    #3b82f6 40%,
    #a78bfa 70%,
    #ec4899 100%
  );
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

.unit {
  font-size: clamp(16px, 2.2vw, 22px);
  font-weight: 600;
  color: rgba(255, 255, 255, 0.9);
}

.bars {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin-top: 30px;
}

.bar-row {
  display: flex;
  align-items: center;
  gap: 14px;
}

.bar-label {
  width: 64px;
  flex-shrink: 0;
  font-size: clamp(13px, 1.4vw, 15px);
  color: rgba(255, 255, 255, 0.72);
}

.bar-track {
  flex: 1;
  height: 14px;
}

.bar-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #22d3ee, #3b82f6, #a78bfa, #ec4899);
}

.timeline {
  margin-top: 28px;
  height: 4px;
  border-radius: 999px;
  background: linear-gradient(90deg, #22d3ee, #60a5fa, #a78bfa, #ec4899);
}
</style>
