<script setup>
import { ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from '@/composables/useToast'
import { collectFromDirectory } from '@/services/importer'
import ImageTile from '@/components/ImageTile.vue'

const store = useAppStore()
const { show } = useToast()
const fileInput = ref(null)
const dirInput = ref(null)

async function onFiles(e) {
  const files = Array.from(e.target.files || [])
  if (!files.length) return
  const r = await store.importPicked(files)
  show(`导入 ${r.imported} 张，重复 ${r.duplicated} 张，失败 ${r.failed} 张`)
  e.target.value = ''
}

async function onDirectory(e) {
  const files = Array.from(e.target.files || [])
  if (!files.length) return
  const r = await store.importPicked(files)
  show(`导入 ${r.imported} 张，重复 ${r.duplicated} 张`)
  e.target.value = ''
}

async function grantDirectory() {
  const nav = navigator
  if (!nav.showDirectoryPicker) {
    show('当前浏览器不支持目录授权，请用多文件选择')
    return
  }
  try {
    const handle = await nav.showDirectoryPicker()
    const picked = await collectFromDirectory(handle)
    const r = await store.importPicked(picked.map((x) => x.file))
    show(`已从文件夹导入 ${r.imported} 张，重复 ${r.duplicated} 张`)
  } catch {
    // 用户取消
  }
}

function onDrop(e) {
  const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type.startsWith('image/'))
  if (files.length) store.importPicked(files).then((r) => show(`拖入导入 ${r.imported} 张`))
}

function candidates() {
  return store.images.filter((i) => i.captionStatus === 'candidate').length
}
</script>

<template>
  <div class="page" @dragover.prevent @drop.prevent="onDrop">
    <div class="card">
      <h2>导入图片</h2>
      <p class="muted">图片只保存在你的浏览器本地，不会上传。支持选文件、选文件夹或拖拽。</p>
      <div class="row" style="flex-wrap: wrap">
        <input ref="fileInput" type="file" accept="image/*" multiple hidden @change="onFiles" />
        <button class="btn" :disabled="store.loading" @click="fileInput?.click()">
          {{ store.loading ? '导入中…' : '选择图片' }}
        </button>
        <input ref="dirInput" type="file" webkitdirectory directory multiple hidden @change="onDirectory" />
        <button class="btn ghost" @click="dirInput?.click()">选择文件夹</button>
        <button class="btn ghost" @click="grantDirectory">授权目录（批量）</button>
      </div>
      <p class="muted" style="margin-top: 10px">
        共 {{ store.images.length }} 张图片 · {{ candidates() }} 张待确认配文
      </p>
    </div>

    <div class="grid">
      <ImageTile v-for="img in store.images" :key="img.id" :image="img" />
    </div>
    <div v-if="!store.images.length" class="empty muted">还没有图片，先导入一些吧。</div>
  </div>
</template>

<style scoped>
.page { height: 100%; overflow-y: auto; padding: 16px; }
.card { background: #16161a; border: 1px solid rgba(255,255,255,.07); border-radius: 14px; padding: 16px; margin-bottom: 16px; }
h2 { margin: 0 0 6px; font-size: 18px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 8px; }
.empty { text-align: center; padding: 40px 0; }
</style>
