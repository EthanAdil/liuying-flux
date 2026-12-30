# 流影 Flux

> 流影（Flux）：流动的光影。上下滑动，让影在指尖流动。

一个**纯前端、零后端**的个人图片刷览系统：图片与数据只保存在你自己的浏览器里，部署在 GitHub Pages，免服务器、免运维。核心体验类似抖音的全屏上下滑图，另有「发现图库」直连外部图站的图片流。

| 项目 | 内容 |
| --- | --- |
| 在线地址 | https://ethanadil.github.io/liuying-flux/ |
| 技术栈 | Vue 3 + Vite 5 + Pinia + 原生 JavaScript |
| 本地存储 | OPFS（原图/缩略图）+ IndexedDB（元数据/标签/事件/设置） |
| 部署 | GitHub Actions → GitHub Pages（`main` 分支推送后自动构建发布） |
| 主要使用形态 | **浏览器「添加到主屏幕」安装的独立应用（PWA / standalone）**，而非普通浏览器标签页；浏览器页面同样可用 |
| 设计文档 | `docs/` 目录（仅本地保存、不进 Git）：项目主文档、推送算法说明、设计模式与架构演进；`docs/reference/` 定稿查阅文档（功能需求、实现方案、品牌设计、视频功能说明、界面方案存档） |

## 功能

**导航**
- 底部导航仅保留「刷图」「发现」两个一级入口；左上角菜单按钮打开侧边二级菜单，进入「图库」「标签」「设置」
- 图库 / 标签 / 设置及其子页隐藏底部导航，由顶部返回按钮回到进入前的一级页；设置内按分组进入独立二级子页

**刷图**
- 全屏单图、原图直出 + 缩放舞台（捏合/滚轮 0.5x–10x、拖拽平移、边界回弹）；支持上下滑动、滚轮、方向键切换，底部进度显示当前位置
- 两种模式：随机刷图（洗牌袋一轮不重复）/ 个性推荐（标签画像 + 内容相似（标签/主色/已确认配文）+ 新图加权 + ε-greedy 探索 + 同标签/同明暗节奏约束；每看 12 张按最新反馈重排未看余量，保留紧邻 2 张避免跳变）
- 配文浮层：自动候选配文（EXIF/IPTC 元数据 + 文件名清洗）+ 人工确认；候选不入检索；详情弹层展示「为什么刷到它」并支持编辑来源链接
- 喜欢 / 收藏（双击喜欢）、打标、浏览事件记录，停留时长/放大细看/回看上一张计入画像
- 设置 → 推荐设置（二级子页）可调探索率、权重、冷却与节奏参数，并查看本轮 / 近 7 天浏览体感指标

**图库（检索 + 资源合并）**
- 检索：中文分词全文检索（配文 / 标签名 / 文件名）+ 标签与/或 + 收藏 / 待配文 / 回收站范围 + 导入时间范围 + 来源片段筛选；支持相关度/最新/最早/拍摄时间/名称排序；筛选面板集中管理标签、匹配方式与高级条件
- 整理与管理：网格浏览（按视口懒加载、分页渐进渲染）、卡片点击进入详情管理、卡片右下角 ▶ 从该图开始刷图；批量打标/删除/收藏、配文覆盖率、回收站恢复与彻底删除
- 导入：页头「导入」打开底部面板（仅图片格式、重复内容哈希校验与确认弹窗、阶段进度、可收起继续导入；视频 Tab 仅保留待开发占位入口），支持选文件 / 文件夹 / 拖拽 / Ctrl+V
- 标签管理（二级菜单独立页）：创建、改色、分类分组、合并、批量打标、筛选；标签页可预选标签进入图库
- 统计：设置 → 数据与统计（图片/标签/事件数、浏览/喜欢次数、标签分布、存储用量与配额）

**数据**
- 导入：仅支持 JPG / PNG / GIF / WebP / HEIC 等图片，选文件 / 授权目录（Chrome、Edge）/ 拖拽，拒绝非图片文件；流式分块 SHA-256 去重，OffscreenCanvas 优先生成原图直出所需的两档 WebP 派生图（长边 1200/1920）；容量预检与阶段进度（校验/派生/写入/元数据）
- 备份：导出 `.fluxbackup` 二进制包（清单 + 原始文件，CRC32 校验，支持进度/取消与仅导出元数据），兼容恢复旧版 `.json` 备份；恢复前校验并清空替换当前数据
- IndexedDB 版本化迁移（当前 v3，含可重建的检索索引缓存表）；后台每日清理 180 天前 view/skip 事件与 OPFS 孤儿文件；批量打标/删除/收藏单事务写入
- 不跨设备同步：手机与电脑各自独立

**发现图库**
- 服务端抓取参考站元数据生成 `gallery.json`（当前 150 条，Actions 每次构建前及每日 UTC 02:00 低频刷新）
- 图片为外站直链（`referrerpolicy="no-referrer"`），不在本仓库保存、不下载分发
- 一行两列瀑布流 / 全屏单图双视图，视图偏好自动记忆；滚动到底自动加载下一批、循环洗牌持续刷新
- 标签筛选、关键词搜索、灯箱大图、跳转来源页

**PWA（主要使用形态）**
- **默认以「浏览器添加到主屏幕」安装的独立应用（standalone）运行**，而非浏览器标签页；Android Chrome 安装为 WebAPK、iOS Safari 添加到主屏幕，离线缓存应用外壳（图片与本地数据仍存于本机 OPFS / IndexedDB）
- 独立应用启动默认进入「刷图」主页；首次加载会自动执行一次与双击底栏「刷图」相同的完整重载（重新读取本机图片/视频库并重建刷图队列），避免冷启动首屏为空
- 交互设计以独立窗口为准：不依赖浏览器地址栏、右键菜单或异步 `window.open`；发现页「查看原图 / 保存」在应用内提供原图查看层，恢复系统原生长按/右键保存能力（外站直链无 CORS，无法一键写文件）
- 视频单击暂停采用「乐观立即暂停 + 双击/滑动回滚」，暂停提示为短暂淡出的半透明播放圆钮；长按仍为 2.0x 临时倍速

## 本地运行

需要 Node 18+（推荐 Node 20）。

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # Vitest 单元测试（推荐算法/数据层/备份/检索/分段补货）
npm run lint     # ESLint 检查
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

- 原图（直出）与两档 WebP 派生图（长边 1200/1920，用于网格/虚化/兜底）存于浏览器 **OPFS**；元数据、标签、事件、设置存于 **IndexedDB**。
- 数据**不会上传**，也不进 Git 仓库；仓库只有代码，公开无隐私风险。
- **不跨设备同步**：清理浏览器数据会丢失，请定期在「设置」页导出备份。
- 建议控制图片规模（约 1,000–3,000 张以内），避免触及浏览器配额。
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
  views/        # 刷图 / 发现 / 图库（检索+资源） / 标签 / 设置（settings/ 为二级子页）
  components/   # 配文浮层 / 图片详情 / 缩放舞台 / 喜欢动效 / 更新横幅 / 图标
  composables/  # useImageUrl / useImageZoom / useTapGesture / useVerticalSwipe / useDialogFocus / useFeedPreload / useProgressiveList / useToast / useCriticalTask
  services/     # db（兼容外观）/ storage / importer / captioner / search / recommender / insights / backup / version
  services/media/ # 媒体类型注册表（image 描述符 + 通用导入管线）
  repositories/ # idb 连接迁移、媒体/标签/事件/设置/检索索引/备份仓储
  stores/       # Pinia 全局状态（app / update）
  router/       # hash 路由
tests/          # Vitest 单元测试（recommender / db / backup / search / insights / storage / preload / progressive / store 等）
public/
  gallery.json  # 发现图库元数据（构建时抓取）
  update-config.json  # 更新检测配置
  logo.svg / favicon.svg / icons/   # 品牌标识与多尺寸图标
scripts/
  fetch-gallery.mjs  # 图库元数据抓取
  check-archive.mjs  # 提交前归档校验 / 最近 7 天归档巡检
githooks/
  pre-commit    # 调用 check-archive.mjs，缺归档时拒绝提交
docs/           # 仅本地保存、不进 Git（项目主文档 / 算法说明 / 视频方案 / 参考资料 / 历史归档）
```

## 归档流程（每次调整必做）

1. 调整完成 → 按 `docs/tasks/archive/_TEMPLATE.md` 创建或更新当日唯一的 `docs/tasks/archive/YYYY-MM-DD_<当日综合主题>.md`，写明需求、改动、验证与对应 commit。
2. 同日再次修改只在该文件追加「当日改动记录」，不新建第二个日期文件；归档规则见 `.codebuddy/rules/归档协议.mdc`，历史原文件名映射见 `docs/tasks/archive/INDEX.md`。
3. 同步 `docs/CURRENT.md`：已完成项移出，只保留未完成工作。
4. 归档仅保存在本地，无需 `git add`；`pre-commit` 会校验本地当日唯一归档，缺失或同日存在多个日期归档均拒绝提交代码。
5. 克隆后先执行一次 `git config core.hooksPath githooks` 启用本地守卫；纯 chore / 回滚等无需归档的提交用 `SKIP_ARCHIVE_CHECK=1 git commit -m "... [no-archive]"`。
6. 可手动运行 `npm run check:archive`（提交前校验）或 `npm run audit:archive`（最近 7 天本地巡检）。

## 常见问题

- **页面空白或资源 404**：确认 `VITE_BASE` 与仓库名一致；本地用根路径 `/`，Pages 用 `/<仓库名>/`。
- **发现图库图片不显示**：图片是外站直链，需联网且来源站可用；刷新元数据可运行抓取脚本。
- **导入的图片"不见了"**：数据只在当前浏览器；换设备或清理数据后需用备份恢复。IndexedDB 内部库名保持 `dilidili` 以兼容旧数据，不影响品牌显示。
- **PWA 打开的是旧版**：Service Worker 会自动更新；仍异常可在浏览器开发者工具中注销 Service Worker 后刷新。

详细需求、方案与任务状态见 `docs/` 下文档。
