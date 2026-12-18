<script setup>
import { computed } from 'vue'
import AppIcon from '@/components/AppIcon.vue'

const props = defineProps({
  image: { type: Object, required: true },
  tags: { type: Array, default: () => [] },
})
const emit = defineEmits(['expand'])

const isCandidate = computed(() => props.image.captionStatus === 'candidate')
const shownText = computed(() =>
  isCandidate.value ? props.image.captionCandidate : props.image.caption,
)
const hasText = computed(() => !!shownText.value)
const visibleTags = computed(() => props.tags.slice(0, 3))
</script>

<template>
  <!-- 左下角单行配文：默认只占一行，点击展开完整详情 -->
  <div class="brief" @click.stop="emit('expand')">
    <div class="line">
      <span v-if="isCandidate && hasText" class="cand">候选</span>
      <span class="text" :class="{ placeholder: !hasText }">
        {{ hasText ? shownText : '点击添加配文' }}
      </span>
      <span class="detail">
        详情
        <AppIcon name="chevronDown" :size="12" />
      </span>
    </div>

    <div v-if="tags.length" class="tags">
      <span v-for="t in visibleTags" :key="t.id" class="tag"># {{ t.name }}</span>
      <span v-if="tags.length > 3" class="tag more">+{{ tags.length - 3 }}</span>
    </div>
  </div>
</template>

<style scoped>
.brief {
  position: absolute;
  left: 16px;
  right: 84px;
  bottom: calc(18px + var(--safe-bottom));
  z-index: 4;
  color: #fff;
  cursor: pointer;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.65);
}
.line { display: flex; align-items: center; gap: 8px; min-width: 0; }
.text {
  flex: 0 1 auto;
  min-width: 0;
  font-size: 14px;
  line-height: 1.45;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.placeholder { color: rgba(255, 255, 255, 0.7); }
.cand {
  flex: none;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(255, 45, 85, 0.88);
  font-size: 10px;
  line-height: 1.6;
  text-shadow: none;
}
.detail {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 1px;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.62);
}
.tags {
  display: flex;
  flex-wrap: nowrap;
  gap: 6px;
  margin-top: 6px;
  overflow: hidden;
}
.tag {
  flex: none;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  font-size: 11px;
  color: #ffd3dc;
  text-shadow: none;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tag.more { color: rgba(255, 255, 255, 0.7); }
</style>
