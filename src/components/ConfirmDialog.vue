<script setup>
import { ref } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import { useDialogFocus } from '@/composables/useDialogFocus'

const props = defineProps({
  open: { type: Boolean, default: false },
  title: { type: String, default: '请确认' },
  message: { type: String, default: '' },
  confirmText: { type: String, default: '确定' },
  cancelText: { type: String, default: '取消' },
  danger: { type: Boolean, default: false },
})
const emit = defineEmits(['confirm', 'cancel'])

const sheet = ref(null)
const cancelBtn = ref(null)

function cancel() {
  emit('cancel')
}

useDialogFocus(sheet, {
  active: () => props.open,
  onClose: cancel,
  initialFocus: () => cancelBtn.value,
})
</script>

<template>
  <div v-if="open" class="sheet-mask" @click.self="cancel">
    <div
      ref="sheet"
      class="sheet confirm-sheet"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      tabindex="-1"
    >
      <div class="sheet-grabber"></div>
      <div class="sheet-head">
        <span id="confirm-dialog-title" class="sheet-title">{{ title }}</span>
        <button class="sheet-close" aria-label="关闭" @click="cancel">
          <AppIcon name="close" :size="16" />
        </button>
      </div>
      <p class="confirm-message">{{ message }}</p>
      <div class="confirm-actions">
        <button ref="cancelBtn" class="btn ghost" @click="cancel">{{ cancelText }}</button>
        <button class="btn" :class="{ danger }" @click="emit('confirm')">{{ confirmText }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.confirm-sheet { max-width: 440px; }
.confirm-message {
  margin: 0 0 16px;
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--text-2);
  white-space: pre-wrap;
}
.confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
