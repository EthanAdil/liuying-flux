import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'
import { SHARE_TARGET_MANIFEST } from './src/services/shareTargetManifest.js'

// GitHub Pages 项目站点部署在 https://<账号>.github.io/<仓库名>/
// 通过 VITE_BASE 环境变量注入 base；本地开发默认 '/'
// 配合 hash 路由，刷新子路径不会 404。
const base = process.env.VITE_BASE || '/'

// 构建身份：用于前端检测“是否发布了新版本”。GitHub Actions 使用 commit SHA，
// 本地构建使用时间戳，保证每次构建可区分。
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
const buildId = process.env.GITHUB_SHA
  ? `${pkg.version}-${process.env.GITHUB_SHA.slice(0, 7)}`
  : `${pkg.version}-${Date.now().toString(36)}`

// 构建时额外产出版本描述文件，旧页面可 no-store 拉取它来发现新部署
function versionManifest() {
  return {
    name: 'flux-version-manifest',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ version: pkg.version, buildId }, null, 2),
      })
    },
  }
}

export default defineConfig({
  base,
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_ID__: JSON.stringify(buildId),
  },
  plugins: [
    vue(),
    versionManifest(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'icons/*.png'],
      manifest: {
        name: '流影 Flux — 图片刷览',
        short_name: '流影',
        description: '个人自用的类抖音图片刷览系统',
        theme_color: '#0b0b0d',
        background_color: '#0b0b0d',
        display: 'standalone',
        start_url: base,
        share_target: SHARE_TARGET_MANIFEST,
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icons/icon-512.svg', sizes: '512x512', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png}'],
        navigateFallback: undefined,
        // 注入 P3-01 分享接收处理器：拦截 share-target 的 POST 并暂存至 IndexedDB
        importScripts: ['share-target.js'],
      },
      devOptions: { enabled: false },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  // host 设为 0.0.0.0 才能从手机/局域网通过本机 IP 访问（默认只绑 ::1 本机回环）
  server: { port: 5173, host: '0.0.0.0' },
})
