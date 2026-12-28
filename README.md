# 流影 Flux

> 流影（Flux）：流动的光影。上下滑动，让影在指尖流动。

一个**纯前端、零后端**的个人图片刷览系统：图片与数据只保存在你自己的浏览器里，部署在 GitHub Pages，免服务器、免运维。核心体验类似抖音的全屏上下滑图，另有「发现图库」直连外部图站的图片流。

| 项目 | 内容 |
| --- | --- |
| 在线地址 | https://ethanadil.github.io/liuying-flux/ |
| 技术栈 | Vue 3 + Vite 5 + Pinia + 原生 JavaScript |
| 本地存储 | OPFS（原图/缩略图）+ IndexedDB（元数据/标签/事件/设置） |
| 部署 | GitHub Actions → GitHub Pages（`main` 分支推送后自动构建发布） |
| 设计文档 | [项目主文档](docs/CURRENT.md) · [功能需求](docs/reference/功能需求文档.md) · [实现方案](docs/reference/实现方案.md) · [品牌设计](docs/reference/品牌设计说明.md) · [推送算法说明](docs/推送算法说明.md) |

## 功能

**刷图**
- 全屏单图，支持上下滑动、滚轮、方向键切换；底部进度显示当前位置
- 两种模式：随机刷图（洗牌袋一轮不重复）/ 个性推荐（标签画像 + 内容相似 + 新图加权 + ε-greedy 探索 + 多样性约束）
- 配文浮层：自动候选配文（EXIF/IPTC 元数据 + 文件名清洗）+ 人工确认；候选不入检索
- 喜欢 / 收藏、打标、浏览事件记录，停留时长计入画像

**整理与检索**
- 标签管理：创建、改色、批量打标、筛选
- 中文分词全文检索（配文 / 文件名）+ 标签 + 收藏组合筛选
- 资源管理：导入、网格浏览、批量打标/删除、配文覆盖率、回收站
- 统计：图片/标签/事件数、存储用量与配额

**数据**
- 导入：选文件 / 授权目录（Chrome、Edge）/ 拖拽，SHA-256 去重，Canvas 生成缩略图
- 备份：导出元数据 JSON + 恢复导入，便于手动迁移或防止浏览器数据被清理
- 不跨设备同步：手机与电脑各自独立

**发现图库**
- 服务端抓取参考站元数据生成 `gallery.json`（当前 150 条，Actions 每次构建前及每日 UTC 02:00 低频刷新）
- 图片为外站直链（`referrerpolicy="no-referrer"`），不在本仓库保存、不下载分发
- 一行两列瀑布流 / 全屏单图双视图，视图偏好自动记忆；滚动到底自动加载下一批、循环洗牌持续刷新
- 标签筛选、关键词搜索、灯箱大图、跳转来源页

**PWA**
- 可「添加到主屏幕」全屏启动，离线缓存应用外壳（图片与本地数据仍需在线/本机存储）

## 本地运行

需要 Node 18+（推荐 Node 20）。

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # 产物在 dist/
npm run preview  # 预览构建产物
```

可选：刷新发现图库元数据（会向参考站发约 150 次低频请求，耗时约 1 分钟）：

```bash
node scripts/fetch-gallery.mjs
```

仓库已包含一份 `public/gallery.json`；不执行抓取也能正常使用。抓取失败时 Actions 会沿用仓库内已有数据。

本地开发默认根路径 `/`；测试 GitHub Pages 子路径时设置 `VITE_BASE=/liuying-flux/` 后重新构建。

## 部署到 GitHub Pages

本仓库已配置好 `.github/workflows/deploy.yml`，无需改代码：

1. 把 `main` 分支推送到 `https://github.com/EthanAdil/liuying-flux.git`。
2. 首次在仓库 **Settings → Pages → Build and deployment**：Source 选 **GitHub Actions**。
3. 每次 push 到 `main` 会自动执行 `npm ci` → 刷新图库元数据 → `npm run build` → 发布到 Pages。
   - 构建时 `VITE_BASE` 自动取 `github.event.repository.name`，生成 `/liuying-flux/` 子路径。
   - 路由使用 **hash 模式**（`#/...`），刷新子路径不会 404，无需服务端 rewrite。
4. 访问 https://ethanadil.github.io/liuying-flux/ 。

若把仓库改名为 `<账号>.github.io`（根站点），需把工作流里的 `VITE_BASE` 改为 `/`。

## 数据存储与隐私

- 原图与缩略图存于浏览器 **OPFS**；元数据、标签、事件、设置存于 **IndexedDB**。
- 数据**不会上传**，也不进 Git 仓库；仓库只有代码，公开无隐私风险。
- **不跨设备同步**：清理浏览器数据会丢失，请定期在「设置」页导出备份。
- 建议控制图片规模（约 1,000–3,000 张以内），以缩略图为主，避免触及浏览器配额。
- 发现图库为外站直链，版权归原作者，仅个人浏览；来源站不可用时图片会失效。

## 浏览器支持

| 浏览器 | 支持情况 |
| --- | --- |
| Chrome / Edge | 功能完整，含「授权目录批量导入」 |
| Safari | 基本导入与刷图可用；目录授权退化为多文件选择 |
| 其他 | 需支持 OPFS、Web Crypto、IndexedDB 的现代版本 |

## 目录结构

```
src/
  views/        # 刷图 / 检索 / 资源 / 标签 / 发现 / 设置
  components/   # 配文浮层 / 操作条 / 图片卡片
  composables/  # useImageUrl / useToast
  services/     # db / storage / importer / captioner / search / recommender / backup
  stores/       # Pinia 全局状态
  router/       # hash 路由
public/
  gallery.json  # 发现图库元数据（构建时抓取）
  logo.svg / favicon.svg / icons/   # 品牌标识与多尺寸图标
scripts/
  fetch-gallery.mjs  # 图库元数据抓取
  check-archive.mjs  # 提交前归档校验 / 最近 7 天归档巡检
githooks/
  pre-commit    # 调用 check-archive.mjs，缺归档时拒绝提交
docs/
  CURRENT.md    # 项目主文档（当前任务与计划）
  推送算法说明.md / 视频功能方案.md
  reference/    # 已定稿查阅文档（功能需求 / 实现方案 / 品牌设计）
  tasks/archive/  # 历史归档（仅本地，不进 Git）
```

## 归档流程（每次调整必做）

1. 调整完成 → 按 `docs/tasks/archive/_TEMPLATE.md` 新建 `docs/tasks/archive/YYYY-MM-DD_<主题>.md`，写明需求、改动、验证与对应 commit。
2. 同步 `docs/CURRENT.md`：已完成项移出，只保留未完成工作。
3. 归档仅保存在本地，无需 `git add`；`pre-commit` 会校验本地当日归档，缺失则拒绝提交代码。
4. 克隆后先执行一次 `git config core.hooksPath githooks` 启用本地守卫；纯 chore / 回滚等无需归档的提交用 `SKIP_ARCHIVE_CHECK=1 git commit -m "... [no-archive]"`。
5. 可手动运行 `npm run check:archive`（提交前校验）或 `npm run audit:archive`（最近 7 天本地巡检）。

## 常见问题

- **页面空白或资源 404**：确认 `VITE_BASE` 与仓库名一致；本地用根路径 `/`，Pages 用 `/<仓库名>/`。
- **发现图库图片不显示**：图片是外站直链，需联网且来源站可用；刷新元数据可运行抓取脚本。
- **导入的图片"不见了"**：数据只在当前浏览器；换设备或清理数据后需用备份恢复。IndexedDB 内部库名保持 `dilidili` 以兼容旧数据，不影响品牌显示。
- **PWA 打开的是旧版**：Service Worker 会自动更新；仍异常可在浏览器开发者工具中注销 Service Worker 后刷新。

详细需求、方案与任务状态见 `docs/` 下文档。
