<script setup>
import { usePageBack } from '@/composables/usePageBack'
import AppIcon from '@/components/AppIcon.vue'

const goBack = usePageBack('/settings')
</script>

<template>
  <div class="page">
    <div class="page-head sub-head">
      <div class="head-left">
        <button class="back-btn" type="button" aria-label="返回" @click="goBack">
          <AppIcon name="arrowLeft" :size="18" />
        </button>
        <div>
          <h1>关于流影</h1>
          <div class="sub">品牌与使用说明</div>
        </div>
      </div>
    </div>

    <div class="card about-card">
      <div class="about-logo">流影 Flux</div>
      <p class="muted small">
        个人自用的图片刷览系统，纯前端、零后端。推荐通过 Chrome 打开使用，可获得完整的导入与存储能力。
      </p>
      <p class="muted small">
        手机可将本站「添加到主屏幕」像 App 一样使用；若桌面版点击「选择图片」没有弹出选择器，
        请长按桌面图标 → 应用信息 → 权限，允许「照片和视频」后重试。
      </p>
    </div>
  </div>
</template>

<style scoped>
.small { font-size: 12px; }
.about-card { text-align: center; }
.about-logo {
  font-size: 20px;
  font-weight: 800;
  letter-spacing: 2px;
  margin-bottom: 10px;
  background: linear-gradient(120deg, #fff, #ff8fa3);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.about-card .muted { text-align: left; }
.about-card .muted:last-child { margin-bottom: 0; }
</style>
