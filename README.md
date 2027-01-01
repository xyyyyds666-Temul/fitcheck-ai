# FitCheck AI — 跨平台个人穿搭避雷与试穿决策台

面向国内普通网购用户的独立 AI 穿搭决策工作台，支持桌面端 `Ctrl+V` 贴图与手机端 H5 竖屏截屏上传。坚持**免费高频避雷 + 按需试穿生图 + 本地原图零上云**的产品架构。

---

## 核心功能一览

1. **个人身材与衣橱长期记忆库**
   - 记录身高/体重（必填）、三围/肩宽/体型/肤色（选填）以及常穿衣橱单品（上限 50 件）。
   - 支持 **6 维权重偏好排序**（面料/保暖/版型/颜值/风格/性价比，按 `30% / 22% / 18% / 13% / 10% / 7%` 个性化加权）与喜欢/避雷标签沉淀，越用越懂你。
2. **三档隐私保护与一键物理销毁**
   - `L1_PRESET`（零照片标准素体）、`L2_BLUR_FACE`（浏览器本地遮脸）、`L3_FULL_LOCAL`（真人原图仅存本机浏览器 `IndexedDB`）。
   - 服务端**原图零落盘、零云端对象存储**；支持「一键彻底销毁」事务级清空账号与业务记录，并联动清空本地 `IndexedDB` 原图与成片（含中断补偿标记）。
3. **专属 AI 试衣模特（`POST /api/model-avatar`）**
   - 基于本地上传参考照与身材特征生成标准全身试衣模特底座（默认 Mock 零费用演示；实模支持火山方舟 Seedream，单用户每日免费 5 次）。
4. **免费两阶段时尚总监点评 + 确定性尺码引擎**
   - 支持淘宝 / 拼多多 / 小红书 / 抖音 / 京东等跨平台截图粘贴，可选附加最多 4 张尺码表 / 面料水洗标截图。
   - 第一阶段客观 OCR 提取参数 + 确定性数学尺码余量测算；第二阶段时尚总监锐评、改进建议与衣橱百搭分；支持 SHA-256 去重缓存防重复调用。
5. **原始底座防漂移槽位叠穿试穿（`POST /api/tryon`）**
   - 每次始终以「原始人物底座 + 当前激活槽位单品（上装/下装/外套/配饰）」一次性合成，杜绝连续二次送模导致人脸漂移。
   - 每账户每日 **3 次免费试穿**（按北京时间 `Asia/Shanghai` 自然日重置）；额度用尽后支持 BYOK 个人密钥弹窗续用，或使用浏览器本地 Canvas 简易叠放预览（标注非 AI 效果）。
6. **三套杂志拼贴穿搭海报与纯本地离线人像抠图**
   - 内置 **粉樱杂志 / 天空手账 / 牛皮纸图鉴** 3 套杂志拼贴模板，支持在浏览器本地导出高清 `4:5` 海报，不经服务端中转。
   - 自托管 `@mediapipe/tasks-vision` WASM 与 `selfie_segmenter.tflite` 于 `public/mediapipe/`，**100% 浏览器本地离线抠图（零外网 CDN、原图零上传）**；支持人物、背景相框、拍立得相框、单品贴纸与标签便签自由拖拽（含键盘方向键微调）与按模板独立持久化。
7. **跨平台 2~4 套同屏 PK 对比看板与 AI 拍板推荐**
   - 支持将试穿套装保存并按分组同屏对比价格、平台、尺码建议、避雷点与百搭分。
   - 调用 `POST /api/looks/recommend` 结合个人身材、衣橱与 6 维权重给出最优套装及理由；收藏/淘汰自动反哺审美记忆标签。
8. **移动端 H5 竖屏适配与 `/keys` 本地密钥管理**
   - 适配手机浏览器竖屏浏览与操作：工作台提供「选衣上传 / 试穿舞台 / 穿搭测评」三态 Tab 切换、单品卡片右下角一键「试穿」上槽、`/compare` 横向滑动 PK 对比滑轨；`/keys` 页面支持在用户本机管理个人 BYOK 密钥（不入服务端数据库）。

---

## 本地快速启动

```bash
# 1. 复制环境变量模板（默认运行零费用 Mock 通道）
cp .env.example .env

# 2. 安装依赖
npm install

# 3. 初始化 / 升级 PostgreSQL 数据库（基于 Prisma 迁移历史，含全表 RLS）
npx prisma migrate deploy

# 4. 启动开发服务器
npm run dev
```

打开 `http://localhost:3000` 即可使用（健康检查：`GET /api/health`）。

---

## 环境变量配置（与 `.env.example` 100% 对齐）

> **铁律：识衣 Key 与试穿 Key 彻底分离**。`TRYON_*` 适配层绝不回退或复用 `ZHIPU_API_KEY` / `DASHSCOPE_API_KEY`。

| 变量名 | 默认值 | 必填 | 用途说明 |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL` | PostgreSQL Pooler URI | 是 | Prisma PostgreSQL 运行时连接串（Supabase Transaction Pooler，建议附 `?pgbouncer=true&connection_limit=5`） |
| `DIRECT_URL` | PostgreSQL 直连 / Session URI | 是 | Prisma 迁移专用连接串（Supabase Session Pooler 端口 `5432` 或直连） |
| `TEST_DATABASE_URL` | PostgreSQL 测试库 URI | 跑 `npm test` 必填 | 隔离测试专用连接串（须为直连或 Session Pooler，严禁填 `:6543` 事务池；不会回退到 `DATABASE_URL`） |
| `MODEL_AVATAR_ENABLED` | `false` | 否 | 是否启用 `/api/model-avatar` 专属 AI 模特生成（默认关闭返回 `410 MODEL_AVATAR_DISABLED`，引导直接上传全身照） |
| `APP_ORIGIN` | `http://localhost:3000` | 公网必填 | 站点公开访问源，反向代理 / HTTPS 部署时用于严格同源 CSRF 校验 |
| `VLM_PROVIDER` | `mock` | 否 | 多模态识衣与点评提供方：`mock` \| `zhipu` \| `dashscope` |
| `ZHIPU_API_KEY` | `""` | `zhipu` 模式必填 | 智谱多模态识衣 / 二阶段点评 / 文本推荐 API Key（**仅识衣/点评/PK 推荐使用**） |
| `ZHIPU_VLM_MODEL` | `glm-4v-flash` | 否 | 智谱多模态识衣与二阶段时尚总监点评模型 ID |
| `ZHIPU_TEXT_MODEL` | `glm-4-flash` | 否 | 智谱 PK 对比 AI 推荐纯文本模型 ID（二阶段时尚总监点评仍走 `ZHIPU_VLM_MODEL`） |
| `DASHSCOPE_API_KEY` | `""` | `dashscope` VLM 模式必填 | 阿里云百炼多模态识衣 / 二阶段点评 / 文本推荐 API Key（**绝不用于试穿生图**） |
| `DASHSCOPE_VLM_MODEL` | `qwen-vl-plus` | 否 | 阿里云百炼多模态识衣与二阶段时尚总监点评模型 ID |
| `DASHSCOPE_TEXT_MODEL` | `qwen-plus` | 否 | 阿里云百炼 PK 对比 AI 推荐纯文本模型 ID（二阶段时尚总监点评仍走 `DASHSCOPE_VLM_MODEL`） |
| `TRYON_PROVIDER` | `mock` | 否 | 试穿生图提供方：`mock` \| `dashscope` \| `volcengine`（注：`/api/model-avatar` 非 Mock 模式固定使用火山方舟 Seedream 及 `TRYON_VOLCENGINE_API_KEY`） |
| `TRYON_DASHSCOPE_API_KEY` | `""` | `dashscope` 试穿必填 | 阿里云百炼试穿专用 API Key（与识衣 Key 彻底隔离） |
| `TRYON_DASHSCOPE_MODEL` | `aitryon-plus` | 否 | 阿里云百炼试穿模型 ID |
| `TRYON_VOLCENGINE_API_KEY` | `""` | `volcengine` 试穿/模特必填 | 火山方舟 Seedream 试穿与专属模特专用 API Key（与识衣 Key 彻底隔离） |
| `TRYON_VOLCENGINE_MODEL` | `doubao-seedream-5-0-pro-260628` | 否 | 火山方舟 Seedream 模型 ID |
| `TRYON_IMAGE_SIZE` | `1024x1536` | 否 | 火山方舟生图分辨率白名单（`1024x1536` \| `1024x1024` \| `1536x2048` \| `2K`） |
| `TRYON_TIMEOUT_MS` | `90000` | 否 | 试穿与专属模特上游请求超时（毫秒，有效范围 `10000`~`180000`；越界或非法值回退默认 `90000`） |
| `DAILY_LIVE_TRYON_CAP` | `300` | 否 | 全局每日实模试穿/模特生成调用硬上限（公开内测建议按预算下调） |
| `DAILY_LIVE_VLM_CAP` | `200` | 否 | 全局每日实模多模态识衣/文本推荐调用硬上限 |
| `DAILY_FREE_TRYON_LIMIT` | `3` | 否 | 单账户每日免费试穿次数（按 `Asia/Shanghai` 自然日重置，实际扣减以此变量为准） |
| `INITIAL_FREE_TRYON_CREDITS` | `3` | 否 | 注册时写入 `User.freeTryOnCredits` 的历史初始字段值（实际每日可用免费试穿次数由 `DAILY_FREE_TRYON_LIMIT` 决定） |

---

## 验证、评测与压测命令

```bash
# 类型检查（含 Prisma 生成与 Next typegen）
npm run typecheck

# 单元与回归测试（全 Mock + 独立临时库，绝不碰 dev.db）
npm test

# 生产构建检查
npm run build

# 识衣 / 尺码引擎效果评测（开发集 & 留出验证集）
npm run eval
npm run eval -- --split holdout

# 轻量级并发冒烟压测（脚本就绪后可执行）
npx tsx scripts/load-test-smoke.mts
```

---

## 隐私、安全与公网轻量部署指南

### C 档安全与隐私红线
- **会话与数据隔离**：所有业务接口均经 `requireApiUser` 校验 HttpOnly `fitcheck_session` Cookie，所有数据库查询严格绑定服务端会话 `userId`。
- **同源 CSRF 与体积限制**：写接口统一校验同源 `Origin` / `Referer` / `Sec-Fetch-Site` 与 JSON 请求体流式上限，图片上传经 Data URL 校验与文件头魔数验证。
- **原图零上云与防刷计数**：用户全身照、遮脸照及试穿成片仅存本机 `IndexedDB`；`LiveUsageCounter` 采用无 `userId` 外键的单向哈希键，注销删号不会重置已消耗的每日公共实模额度。
- **计费不确定保守扣槽**：实模请求超时或 HTTP `200` 后解析失败时保守保留当日全局槽位，仅在明确未计费错误（缺 Key、鉴权失败、参数错误、限流、连接失败）时回滚槽位。

### 公网部署与成本护栏建议
1. **严格配置 `APP_ORIGIN`**：反向代理或 HTTPS 公网部署时务必设为真实对外访问源（如 `https://your-domain.example`），避免同源 CSRF 校验误拒或失配。
2. **收紧公共实模上限**：小规模内测建议按预算调低 `DAILY_LIVE_TRYON_CAP`（默认本地模板为 `300`），防止公共试穿预算超支。
3. **数据库与连接池**：已统一使用托管 **PostgreSQL（Supabase 免费档 + 全表 RLS）**，业务表与 `_prisma_migrations` 均默认开启 Row Level Security（无公开策略，默认拒绝 Data API）；运行时走 `DATABASE_URL`（Transaction Pooler），迁移走 `DIRECT_URL`（Session Pooler）。
4. **探活与回滚**：
   - 健康检查探针指向 `GET /api/health`（返回 `200 {"status":"ok"}`，`Cache-Control: no-store`）。
   - 发布前保留上一版本构建产物或 Git Tag，并备份数据库；若上线后出现异常，立即回退应用镜像/版本并恢复对应数据库快照（注：`prisma/migrations/` 坚持向前兼容变更，不随意删改历史列）。

---

## 相关文档

- 产品规格与 7 天进度总账：[产品方案与技术架构.md](./产品方案与技术架构.md)
- 接口契约锚点：[docs/API.md](./docs/API.md)
- 数据模型：[prisma/schema.prisma](./prisma/schema.prisma)
