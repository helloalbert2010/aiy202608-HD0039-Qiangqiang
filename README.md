# MyArchive · 经历记忆库

> 帮助经历丰富但缺少整理习惯的学生，把分散的活动与想法沉淀为可检索、可追溯、可复用的成长素材。

**AIY 黑客松 2026 深圳站参赛作品**

- 命题企业 / 赛道：待团队根据组委会现场登记结果确认；当前实现是独立 Web 应用
- 团队：强强
- 团队编号：HD0039
- 在线体验：[https://www.my-archive.top/](https://www.my-archive.top/)
- GitHub：[helloalbert2010/aiy202608-HD0039-Qiangqiang](https://github.com/helloalbert2010/aiy202608-HD0039-Qiangqiang)

![MyArchive 移动端首页演示](docs/assets/myarchive-mobile-home.png)

## 团队分工

| 成员 | GitHub | 负责 |
| --- | --- | --- |
| Albert | [@helloalbert2010](https://github.com/helloalbert2010) | 队长、Web 端开发、数据库开发 |
| Peter | [@p1ter111](https://github.com/p1ter111) | Android App 端开发、页面设计 |
| Vito | [@Understanding-king](https://github.com/Understanding-king) | 开发路径整理、成长画像开发、宣传物料 |

分工来源为团队现有路演材料。提交记录只能证明已推送到 GitHub 的工作；非代码贡献与 AI 协助记录见 [团队贡献说明](docs/contributions.md)。

## 它能做什么

- 用文字、语音、文档和照片记录经历，AI 辅助生成事实型摘要、标题与分类。
- 在经历库、日历和 3D 事件星球中检索与回顾长期素材。
- 在 AI 对话中引用已有事件，整理简历、面试、申请文书或路演素材。
- 通过可追溯的规则生成成长画像，并回到原始经历核对证据。
- 在 AI 或云端依赖不可用时保留本地演示和缓存回退路径。

## 演示

推荐 3 分钟核心路径：新建一段经历 -> AI 整理并保存 -> 在 AI 对话中检索该经历 -> 打开成长画像核对来源。

- 在线体验：[https://www.my-archive.top/](https://www.my-archive.top/)
- 产品说明：[docs/MyArchive-product-overview.md](docs/MyArchive-product-overview.md)
- 测试证据：[docs/test-evidence.md](docs/test-evidence.md)

在线版是无登录共享演示环境。评委可直接体验 AI 整理、对话、图片识别和语音转写。请只使用脱敏测试数据，不要输入姓名、联系方式、证件、健康信息、账号密码或未公开申请材料。

## Android 安装包

- 可直接安装的 APK：[`android-app/MyArchive-mobile.apk`](android-app/MyArchive-mobile.apk)
- 包名：`com.myarchive.mobile`
- SHA-256：`82D05412B5AB8E667E15D6EFDF08E1DD5F3C771F557251FA5D8483A197D33CEB`
- 手机端直接调用同一套 Supabase `records` / `notes` 数据表，Web 与 Android 共享记录和随手记。
- 事件记录已对齐 Web 端核心流程：文本整理、图片分析、PDF/DOC/DOCX 文件提取分析、GLM 语音转写、DeepSeek 结构化分析，AI 分析完成后写入数据库。
- 首页保留 MyArchive 品牌、Web 同款 Slogan、大号事件记录入口和随手记输入区，不额外增加 Dashboard。

本地重新构建 APK：

```powershell
cd android-app
gradle assembleRelease
```

构建产物会复制为 `android-app/MyArchive-mobile.apk`，用于实机安装和 GitHub 下载。

## 用到的技术 / AI 工具

- Vite 多页面客户端、JavaScript、CSS
- DeepSeek V4 Pro：文字整理、对话与检索生成
- GLM-5V-Turbo / GLM-ASR-2512：图片理解与语音转写
- Supabase：共享经历、随手记和分类数据
- Three.js：事件关系星球
- Vercel：Web 部署
- Codex：开发、测试和提交文档辅助；最终产品决策与验收由团队负责

## 项目说明

当前是一个 **Vite 多页面应用**。配置 Supabase 后，事件、随手记和自定义分类以唯一一套云端数据为主存储，不区分用户，也不需要登录；浏览器本地存储作为读取缓存。未配置 Supabase 时仍使用项目内的 `data/` 文件接口，附件暂时保存在本机。

Supabase 开发项目已经完成共享结构迁移，Web 客户端会直接读写云端。`data/archive-data.json` 已一次性上传并核对为 35 条事件、31 条随手记。范围、安全边界和接入验收见 [云端数据库准备](docs/cloud-database.md)。

## 怎么跑起来

```powershell
npm ci
npm run dev
```

打开 [http://127.0.0.1:5173/](http://127.0.0.1:5173/)。

常用命令：

```powershell
npm run check    # 检查页面入口、站内资源引用与遗留方案文件
npm run clean    # 清理生成的 dist/
npm run build    # 生成生产构建到 dist/
npm run verify   # 先检查，再构建
npm run preview  # 本地预览已构建版本
npm run dev:api  # 独立启动手机共库 API：http://127.0.0.1:8787
npm run verify:mobile-api  # 对正在运行的 8787 API 执行真实云端合同验收并精确清理测试数据
```

需要 Node.js `20.19+`、`22.12+` 或更新版本。

## 手机共库 API

手机端通过独立 Node 服务访问与 Web 相同的 Supabase 表，不把数据库 key 写入 APK。服务读取被 Git 忽略的 `.env.local` 中 `SUPABASE_URL` 和 `SUPABASE_PUBLISHABLE_KEY`，默认只监听 `127.0.0.1:8787`；MuMu 使用 `adb reverse tcp:8787 tcp:8787` 后仍访问 `http://127.0.0.1:8787`。

已实现 `/health`、`/api/records`、`/api/archive/snapshot`、`/api/categories`、`POST /api/records`、`POST /api/notes` 和可选的 `POST /api/assistant/messages`。完整手机合同与实测结果见 `MYARCHIVE_MOBILE_BACKEND_READY.md`。

## 页面与入口

| URL | 入口文件 | 作用 |
| --- | --- | --- |
| `/` | `index.html` | 首页，唯一的首页实现 |
| `/record` | `record.html` | 新建经历、上传资料、生成摘要 |
| `/library` | `library.html` | 经历库与筛选 |
| `/detail?id=...` | `detail.html` | 记录详情、编辑和附件管理 |
| `/chat` | `chat.html` | 与经历助手对话和检索，在本机搜索、置顶和管理历史对话 |
| `/calendar` | `calendar.html` | 按日期查看事件与随手记 |
| `/notes` | `notes.html` | 按时间查看所有随手记正文 |
| `/atlas` | `atlas.html` | 事件关系星球 |
| `/growth` | `growth.html` | 个人成长画像、特质雷达与年度认知边界对比 |
| `/settings` | `settings.html` | 兼容入口，访问后自动回到首页 |

线上由 Vercel `cleanUrls` 提供无 `.html` 后缀路由，本地开发和预览服务提供相同映射；旧 `.html` 地址会重定向到对应的干净 URL。

首页仅由 `home.js` 和 `home.css` 实现。不要再添加方案编号页面或方案选择页；历史十套首页设计已移出工作区并归档。

## 代码结构

| 文件 | 职责 |
| --- | --- |
| `app.js` | 页面壳、共享数据同步、记录、聊天和设置的页面初始化 |
| `home.js` / `home.css` | 首页结构与首页专属样式 |
| `memory-atlas.js` | Three.js 事件关系星球 |
| `growth-profile.js` | 可追溯画像评分规则、雷达图与证据交互 |
| `ai-client.js` | DeepSeek / GLM 请求封装 |
| `styles.css` | 除首页外的共享布局与组件样式 |
| `vite.config.js` | 多页面构建入口与本机文件存储接口 |
| `scripts/check-project.mjs` | 不依赖浏览器的项目完整性检查 |
| `supabase/migrations/` | Supabase 建表、索引和 RLS 迁移 |
| `docs/cloud-database.md` | Web 与手机端共同遵守的数据合同和验收边界 |
| `docs/mobile-database-integration.md` | 可直接交付给手机端伙伴的数据库接入、CRUD 和联调文档 |
| `docs/test-evidence.md` | 本地准备验证和待完成的云端测试证据 |

更完整的修改边界和数据约定见 [AGENTS.md](AGENTS.md)。

## 数据与 AI 接口

本机共享数据：

| 路径 | 内容 |
| --- | --- |
| `data/archive-data.json` | 经历记录和随手记 |
| `data/archive-data.backup.json` | 每次写入前自动保留的上一版记录 |
| `data/media/` | 上传的文件与照片 |

这两个位置已加入 `.gitignore`，不会被误提交。首次打开新版页面时，当前浏览器已有的事件、随手记和 IndexedDB 附件会自动合并迁移。共享文件接口由 Vite 的本地开发/预览服务器提供，因此应通过 `npm run dev` 或 `npm run preview` 使用。

浏览器保留的数据键：

| 存储 | 键 / 数据库 | 内容 |
| --- | --- | --- |
| `localStorage` | `ji-records-v1` | 经历记录本地副本与旧数据迁移来源 |
| `localStorage` | `ji-notes-v1` | 随手记本地副本与旧数据迁移来源 |
| `localStorage` | `ji-settings-v1` | 自定义分类和旧设置兼容数据 |
| IndexedDB | `ji-chat-history-v1` / `conversations` | 当前浏览器的历史对话、引用和生成文档 |
| `sessionStorage` | `ji-chat-active-v1` | 当前标签页选中的对话 ID |
| `sessionStorage` | `ji-chat-v2` | 旧版对话，只在成功迁移到本地历史库后移除 |
| IndexedDB | `ji-media-v1` / `uploads` | 旧附件迁移来源和共享接口不可用时的兜底 |

聊天历史仅保存在当前网站的浏览器存储中，不同步到 Supabase 或项目共享文件。清除网站数据会删除这些对话。同一浏览器配置下的其他使用者也能打开它们。使用在线 AI 发送消息时，模型仍会收到当前对话最近最多 12 条消息及原有的经历和随手记上下文。浏览和管理历史对话不会调用模型。

Web 端的 AI 请求通过 Vercel 的 `/api/archive-ai` 转发。将 `DEEPSEEK_API_KEY` 和 `GLM_API_KEY` 配置为 Vercel 服务端 Secret，禁止加 `VITE_` 前缀。

- 公开体验时在 Vercel Production 设置 `ARCHIVE_AI_PUBLIC_DEMO=true` 并重新部署。访客无需登录，浏览器不发送访问码或会话 Cookie。只有主动使用 AI 功能才会调用供应商。网页只接收一个表示演示模式的布尔值。
- 要恢复访问码模式，配置好独立随机生成的 32 至 128 位 ASCII 可见字符 `ARCHIVE_AI_ACCESS_CODE` Secret，将开关设为 `false` 或移除并重新部署。使用者在设置页登录后，HttpOnly Cookie 有效期为 30 天。
- 演示模式要求同源浏览器请求。来源检查只能限制跨站网页调用，仍需保留两家供应商的消费上限。每个函数实例每分钟允许 6 次普通请求及 21 段转写，每个 UTC 日合计 60 次。多实例和重启会影响计数。
- 聊天会附带部分共享经历和随手记。文档只在勾选提取正文后发给 GLM，未勾选时摘要仅使用文件名。旧 Android 安装包需要升级才能使用这条代理。

## Supabase 数据库准备

第一阶段只迁移经历记录、随手记和自定义分类。附件文件、聊天会话、AI Key 和 Web 部署不在这一阶段。

- 数据库迁移：`supabase/migrations/202608030001_archive_schema.sql`、`supabase/migrations/202608030002_shared_archive.sql`
- 客户端变量模板：`.env.example`
- 详细字段合同与双端验收：`docs/cloud-database.md`

不要把数据库密码或 `service_role` Key 写入任何以 `VITE_` 开头的变量。本机只在被 Git 忽略的 `.env.local` 中配置项目 URL、publishable key 和比赛演示用 AI Key。当前共享模式没有账号隔离：任何拿到 publishable key 的客户端都能读写整库，因此只适合个人开发演示，不能直接作为公开生产架构。

## 当前限制

- Web 已使用单一共享 Supabase 数据；手机端读取与写入仍待实测。
- 当前没有身份认证或用户隔离，公开部署前必须补回访问控制。
- 附件仍只在当前项目目录或当前浏览器中保存，手机端不能取得附件本体。
- 没有自动化浏览器测试；每次修改交互或布局后，至少运行 `npm run verify` 并手动检查受影响页面。
- `app.js` 目前是集中式页面控制器。功能改动应先定位对应 `init*` 函数，避免无关重构。

## 后续计划

- 将旧 Android 端的模型调用迁移至服务端代理。
- 增加身份认证和用户级数据隔离，再把共享演示数据库用于真实个人资料。
- 完成三次连续核心 Demo、手机实机联调和离线/录屏备份。
- 继续补齐人工核对、隐私提示、导出备份和依赖失败状态。

## 版权与许可

本作品版权归 **Albert、Peter、Vito** 共同所有，采用 [MIT License](LICENSE) 开源，使用请署名。

本项目为 AIY 黑客松参赛作品，作品归团队所有；AIY 组委会仅作收录与展示。
