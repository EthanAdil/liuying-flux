<script setup>
import { ref } from 'vue'
import { usePageBack } from '@/composables/usePageBack'
import { useUpdateStatus } from '@/composables/useUpdateStatus'
import { BUILD_SHORT } from '@/services/version'
import AppIcon from '@/components/AppIcon.vue'

const goBack = usePageBack('/settings')
const { updateStore, updateStatusText } = useUpdateStatus()

const confirmRepair = ref(false)

async function checkUpdate() {
  await updateStore.checkNow()
}

function doRepair() {
  confirmRepair.value = false
  updateStore.repair()
}
</script>

<template>
  <div class="page">
    <div class="page-head sub-head">
      <div class="head-left">
        <button class="back-btn" type="button" aria-label="返回" @click="goBack">
          <AppIcon name="arrowLeft" :size="18" />
        </button>
        <div>
          <h1>应用更新</h1>
          <div class="sub">版本、更新状态与缓存修复</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <AppIcon name="refresh" :size="18" />
        当前版本
      </div>
      <div class="version-row">
        <span>当前版本</span>
        <b>v{{ updateStore.version }} · {{ BUILD_SHORT }}</b>
      </div>
      <div class="version-row">
        <span>更新状态</span>
        <span class="upd-status" :class="updateStore.status">{{ updateStatusText }}</span>
      </div>
      <div class="row wrap" style="margin-top: 12px">
        <button
          class="btn ghost"
          type="button"
          :disabled="updateStore.checking || updateStore.status === 'applying'"
          @click="checkUpdate"
        >
          <AppIcon name="refresh" :size="15" />
          {{ updateStore.checking ? '检查中…' : '检查更新' }}
        </button>
        <button class="btn outline" type="button" @click="confirmRepair = true">修复更新缓存</button>
      </div>
      <div v-if="confirmRepair" class="confirm-bar">
        <span>修复会重新下载应用外壳并清除旧缓存，不会删除图片、标签与设置。</span>
        <div class="row">
          <button class="btn sm danger" type="button" @click="doRepair">确定修复</button>
          <button class="btn sm ghost" type="button" @click="confirmRepair = false">取消</button>
        </div>
      </div>
      <p class="muted small" style="margin-top: 12px">
        自动刷新在导入、配文/标签编辑、备份恢复期间会被暂停；连续刷新失败 3 次会暂停当日自动刷新。
      </p>
    </div>
  </div>
</template>

<style scoped>
.card-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 15px;
  font-weight: 650;
  margin-bottom: 14px;
  color: var(--text);
}
.card-title .app-icon { color: var(--text-3); }
.small { font-size: 12px; }
.version-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 0;
  font-size: 12.5px;
  color: var(--text-2);
  border-bottom: 1px dashed var(--line);
}
.version-row b { color: var(--text); font-weight: 600; }
.upd-status { color: var(--text-2); }
.upd-status.available, .upd-status.scheduled, .upd-status.critical { color: var(--accent-2); }
.upd-status.failed, .upd-status.locked { color: var(--warn); }
</style>
