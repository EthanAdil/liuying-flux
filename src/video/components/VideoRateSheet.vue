<script setup>
import { ref } from 'vue'
import { useDialogFocus } from '@/composables/useDialogFocus'
import AppIcon from '@/components/AppIcon.vue'
import { RATE_OPTIONS, formatPlaybackRate } from '../services/playbackRate'

/**
 * 播放倍速选择面板（抖音式底部弹层）：
 * - 3 列网格卡片展示倍速，当前项高亮 + 勾选
 * - 深色玻璃质感、底部安全区适配、焦点圈定与 Esc 关闭
 */
const props = defineProps({
  open: { type: Boolean, default: false },
  modelValue: { type: Number, default: 1 },
})
const emit = defineEmits(['update:modelValue', 'close'])

const sheetRef = ref(null)
useDialogFocus(sheetRef, {
  active: () => props.open,
  onClose: () => emit('close'),
})

function isSelected(value) {
  return Math.abs(Number(props.modelValue) - value) < 0.001
}

function choose(value) {
  emit('update:modelValue', value)
  emit('close')
}
</script>

<template>
  <Teleport to="body">
    <Transition name="rate-sheet">
      <div
        v-if="open"
        class="vrs-mask"
        @click.self="emit('close')"
        @keydown.stop
        @contextmenu.prevent
      >
        <div
          ref="sheetRef"
          class="vrs-panel"
          role="dialog"
          aria-modal="true"
          aria-labelledby="vrs-title"
          tabindex="-1"
        >
          <div class="vrs-grabber" aria-hidden="true"></div>
          <div class="vrs-head">
            <div class="vrs-head-text">
              <div id="vrs-title" class="vrs-title">倍速播放</div>
              <div class="vrs-sub">选择播放速度，长按画面可临时 2.0x 加速</div>
            </div>
            <button class="vrs-close" type="button" aria-label="关闭" @click="emit('close')">
              <AppIcon name="close" :size="16" />
            </button>
          </div>

          <div class="vrs-grid" role="listbox" aria-label="倍速选项">
            <button
              v-for="opt in RATE_OPTIONS"
              :key="opt.value"
              class="vrs-option"
              :class="{ on: isSelected(opt.value) }"
              type="button"
              role="option"
              :aria-selected="isSelected(opt.value)"
              @click="choose(opt.value)"
            >
              <span class="vrs-value">{{ formatPlaybackRate(opt.value) }}</span>
              <span class="vrs-tag">{{ opt.tag }}</span>
              <span v-if="isSelected(opt.value)" class="vrs-check" aria-hidden="true">
                <AppIcon name="check" :size="12" />
              </span>
            </button>
          </div>

          <div class="vrs-tip">
            <span class="vrs-tip-dot" aria-hidden="true"></span>
            长按视频画面约 0.35 秒开启 2.0x 倍速，松手自动恢复原倍速
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.vrs-mask {
  position: fixed;
  inset: 0;
  z-index: 220;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  background: rgba(0, 0, 0, 0.48);
  backdrop-filter: blur(2px);
  -webkit-backdrop-filter: blur(2px);
}
.vrs-panel {
  width: min(100%, 520px);
  padding: 8px 16px calc(16px + var(--safe-bottom));
  border-radius: 22px 22px 0 0;
  background: linear-gradient(180deg, #1d1d26 0%, #14141b 100%);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-bottom: none;
  box-shadow: 0 -14px 40px rgba(0, 0, 0, 0.55);
  color: #fff;
  outline: none;
}
.vrs-grabber {
  width: 38px;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.22);
  margin: 0 auto 14px;
}
.vrs-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.vrs-title {
  font-size: 16px;
  font-weight: 700;
  letter-spacing: 0.2px;
}
.vrs-sub {
  margin-top: 4px;
  font-size: 11.5px;
  line-height: 1.45;
  color: rgba(255, 255, 255, 0.56);
}
.vrs-close {
  flex: none;
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.07);
  color: rgba(255, 255, 255, 0.86);
  transition: background 0.15s ease, transform 0.14s ease;
}
.vrs-close:active { transform: scale(0.93); background: rgba(255, 255, 255, 0.14); }

.vrs-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 9px;
}
.vrs-option {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-height: 68px;
  padding: 10px 6px;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.055);
  color: #fff;
  transition: transform 0.14s ease, background 0.15s ease, border-color 0.15s ease;
}
.vrs-option:active { transform: scale(0.96); }
.vrs-value {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.2px;
}
.vrs-tag {
  font-size: 10.5px;
  line-height: 1.2;
  color: rgba(255, 255, 255, 0.52);
}
.vrs-option.on {
  border-color: rgba(255, 45, 85, 0.72);
  background: linear-gradient(180deg, rgba(255, 45, 85, 0.24), rgba(255, 45, 85, 0.1));
  box-shadow: inset 0 0 0 1px rgba(255, 45, 85, 0.25), 0 8px 18px rgba(255, 45, 85, 0.12);
}
.vrs-option.on .vrs-value { color: #fff; }
.vrs-option.on .vrs-tag { color: rgba(255, 255, 255, 0.78); }
.vrs-check {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  box-shadow: 0 2px 6px rgba(255, 45, 85, 0.4);
}
.vrs-tip {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-top: 14px;
  padding: 9px 11px;
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.045);
  font-size: 11.5px;
  line-height: 1.45;
  color: rgba(255, 255, 255, 0.62);
}
.vrs-tip-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 3px rgba(255, 45, 85, 0.18);
}

.rate-sheet-enter-active,
.rate-sheet-leave-active {
  transition: opacity 0.2s ease;
}
.rate-sheet-enter-active .vrs-panel,
.rate-sheet-leave-active .vrs-panel {
  transition: transform 0.24s cubic-bezier(0.2, 0.85, 0.25, 1);
}
.rate-sheet-enter-from,
.rate-sheet-leave-to { opacity: 0; }
.rate-sheet-enter-from .vrs-panel,
.rate-sheet-leave-to .vrs-panel { transform: translateY(100%); }
@media (prefers-reduced-motion: reduce) {
  .rate-sheet-enter-active .vrs-panel,
  .rate-sheet-leave-active .vrs-panel { transition: none; }
}
</style>
