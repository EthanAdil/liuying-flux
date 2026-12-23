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
  left: 12px;
  right: 74px;
  bottom: var(--content-bottom);
  z-index: 4;
  min-height: 44px;
  padding: 4px 2px;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  color: var(--bottom-text);
  cursor: pointer;
  text-shadow: var(--bottom-text-shadow);
}
.line { display: flex; align-items: center; gap: 8px; min-width: 0; }
.line .detail { flex: none; }
.text {
  flex: 0 1 auto;
  min-width: 0;
  font-size: var(--bottom-font-lg);
  line-height: var(--bottom-line);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.placeholder { color: var(--bottom-text-3); }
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
  font-size: var(--bottom-font-sm);
  color: var(--bottom-text-3);
}
.tags {
  display: flex;
  flex-wrap: nowrap;
  gap: var(--bottom-gap);
  margin-top: 6px;
  overflow: hidden;
}
.tag {
  flex: none;
  padding: 3px 9px;
  border: 1px solid var(--bottom-tag-border);
  border-radius: 999px;
  background: transparent;
  font-size: var(--bottom-font-xs);
  line-height: 1.35;
  color: var(--bottom-tag-color);
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tag.more { color: var(--bottom-text-3); }
</style>
