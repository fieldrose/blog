<template>
  <!-- 示例外壳：统一承载背景、标题区与右上角重放按钮 -->
  <div class="shell">
    <button
      class="replay-btn"
      type="button"
      :disabled="replayDisabled"
      title="重新播放动画"
      @click="emit('replay')"
    >
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M4 12a8 8 0 0 1 13.66-5.66M20 12a8 8 0 0 1-13.66 5.66"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
        />
        <path
          d="M17 3v4h-4M7 21v-4h4"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      <span>重放</span>
    </button>
    <div class="title">{{ title }}</div>
    <div v-if="subtitle" class="subtitle">{{ subtitle }}</div>
    <slot />
  </div>
</template>

<script setup>
defineProps({
  // 主标题
  title: { type: String, required: true },
  // 副标题，留空则不渲染副标题行
  subtitle: { type: String, default: "" },
  // 动画播放中禁用重放按钮，避免重复触发导致 tween 叠加
  replayDisabled: { type: Boolean, default: false },
});

const emit = defineEmits(["replay"]);
</script>

<style scoped>
.shell {
  position: relative;
  width: 100%;
  padding: 40px 44px 32px;
  border-radius: 18px;
  color: #fff;
  overflow: hidden;
  background:
    radial-gradient(
      90% 70% at 85% 100%,
      rgba(236, 72, 153, 0.22),
      transparent 60%
    ),
    radial-gradient(
      70% 60% at 10% 0%,
      rgba(56, 189, 248, 0.12),
      transparent 55%
    ),
    #0a0f1f;
  font-family:
    ui-sans-serif,
    system-ui,
    -apple-system,
    "Segoe UI",
    Roboto,
    "Helvetica Neue",
    Arial,
    "PingFang SC",
    "Microsoft YaHei",
    sans-serif;
}

.title {
  padding-right: 76px;
  font-size: clamp(18px, 2.4vw, 26px);
  font-weight: 700;
  letter-spacing: 0.01em;
}

.subtitle {
  margin-top: 8px;
  font-size: clamp(12px, 1.3vw, 14px);
  color: rgba(255, 255, 255, 0.45);
  letter-spacing: 0.02em;
}

.replay-btn {
  position: absolute;
  top: 20px;
  right: 20px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  color: rgba(255, 255, 255, 0.85);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  transition:
    background 0.2s,
    border-color 0.2s,
    opacity 0.2s;
}

.replay-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
  border-color: rgba(255, 255, 255, 0.3);
}

.replay-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.replay-btn svg {
  width: 14px;
  height: 14px;
}
</style>
