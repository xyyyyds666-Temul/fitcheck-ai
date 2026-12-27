<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# FitCheck AI 项目家规（B 档 MVP · 安全隐私按 C 档）

## 一、项目事实与常用命令

- **权威基准（Single Source of Truth）**：产品规格与 7 天进度总账以 [产品方案与技术架构.md](./产品方案与技术架构.md) 为准；接口契约以 [docs/API.md](./docs/API.md) 为准；数据模型以 [prisma/schema.prisma](./prisma/schema.prisma) 为准。每次新任务或跨会话续接前必须先读取上述文档，阶段验收后及时勾选 `产品方案与技术架构.md` 第六节复选框（`[ ]` -> `[x]`）。
- **技术栈与目录**：Next.js 16 (App Router) + React 19 + TypeScript + Tailwind CSS v4 + Prisma 6 (SQLite)，依赖仅在 `package.json` 管理。核心目录：`src/app/`（页面与 `api/` 路由）、`src/lib/`（鉴权、隐私、尺码引擎与 `providers/` AI 适配层）、`src/components/`、`prisma/`、`tests/`、`docs/`、`evals/`（Day 4 起）。
- **标准检查命令**：
  - 类型检查：`npm run typecheck`
  - 单元与回归测试：`npm test`
  - 生产构建检查：`npm run build`
  - 新库迁移验证：`npx prisma migrate deploy`（注：若本地已有早期 `npm run db:push` 创建的 `prisma/dev.db`，首次切换迁移流程时先执行一次 `npx prisma migrate resolve --applied 0001_init` 无损对齐迁移历史，切勿重置已有数据）
  - OCR 规则命中自检：`ocr rules check <文件路径>`

## 二、标准六步工作流（Gemini 施工 + DeepSeek 交叉审查）

1. **先出用例与计划**：动手写码前，先列出大白话【验收用例清单】（正常 / 异常 / 边界 / 越权）与实现计划，**等用户点头确认后再改代码**。
2. **按契约实现与补测**：严格遵循 `docs/API.md`，每条确认过的验收标准都必须有对应的自动化断言测试。
3. **本地三件套全绿**：依次跑通 `npm run typecheck`、`npm test`、`npm run build`。
4. **效果评测回归（建 `evals/` 后）**：凡涉及 VLM prompt、模型切换或 `fit-engine` 规则调整，必须跑评测汇报「改前 vs 改后」，核心指标不得低于 `evals/BASELINE.md`。
5. **异构交叉审查（铁律：写代码的不审自己）**：汇报（改动文件 / 测试结果 / 验收用例对应测试名 / 遗留风险）后，通过 `agent-cast` 调用 **DeepSeek（`dsh`）** 按 `open-code-review-delegate` 流程独立交叉审查并输出到 `.ocr/review-<分支名>.md`，**严禁由写代码的同一模型自审代替交叉审查**。
6. **逐条核实与门禁放行**：对 DeepSeek 意见逐条核实（属实修复并补测；误报引用代码行写清理由；拿不准列给用户决定），确保 `critical` / `high` 及影响正确性的 `medium` 清零并复审通过后，在功能分支提交、推送并等 CI 全绿后再合并 `main`。

## 三、隐私、成本与测试边界（C 档安全红线）

- **账号隔离与原图零落盘**：所有业务数据严格按服务端会话 `userId` 隔离；用户全身照、遮脸照及试穿成片实体**仅存浏览器本地 `IndexedDB`**，服务端仅在内存中临时转发推理请求，严禁落盘或传云端存储；必须保障「一键彻底销毁」零残留。
- **漏斗省钱与防漂移**：高频识衣、尺码测算、毒舌避雷与衣橱百搭必须走免费多模态（`GLM-4V-Flash` / `Mock`）+ 确定性尺码引擎 + SHA-256 缓存去重，严禁自动触发付费生图；试穿叠穿始终基于「原始人物底座 + 当前激活槽位单品」合成（防人脸漂移）。**早期小规模试用阶段统一使用服务端 `.env` 预置的平台 API Key；试穿额度改为「每账户每日 3 次免费（按北京时间 `Asia/Shanghai` 自然日重置）」，当日还有额度时前端默认隐藏 BYOK 输入框免打扰用户，当日 3 次用完后弹出 BYOK 双选弹窗（① 填入个人试穿 Key 并附官方获取链接与一句话步骤 / ② 不填 Key 使用浏览器本地 Canvas 简易叠放预览图并标注非 AI 效果）。试穿模型与识衣模型的 API Key 必须彻底分离（独立 `TRYON_*` 环境变量），严禁复用识衣 Key**；默认仍以 `VLM_PROVIDER=mock`、`TRYON_PROVIDER=mock` 跑测试，严格执行免费额度原子扣减与 `DAILY_LIVE_*_CAP` 全局日上限。
- **测试与评测环境隔离**：`npm test` 中外部 AI 接口一律 mock，数据库一律使用 `tests/helpers/test-db.mts` 独立临时库（严禁碰 `dev.db` 或生产库）；`evals/` 评测必须使用独立评测库与 `.env.eval` 专用 Key，不塞进 `npm test`。

## 四、禁止事项与已知坑（每踩一次追加一条）

- **禁止事项**：
  - 禁止删除、跳过或弱化已有测试断言来凑绿；禁止修改评测集、拿 `holdout` 题调参或将评测题塞入 prompt；
  - 禁止未经用户同意修改 `schema.prisma` 字段、`docs/API.md` 契约或新增第三方依赖；
  - 禁止在 MVP 阶段过度设计提前引入 Redis 或读写分离；须保持「数据访问收口在 `src/lib/` + 高频字段建索引 + 额度扣减原子化」，上线前做 10~20 并发冒烟压测，上线后按监控预警线（CPU/IO 60%~70%、连接池趋紧、`p95` 抬头）按“补索引/切托管 Postgres → Redis → 主从读写分离（强一致读走主库）”渐进扩容；
  - 禁止触碰非目标清单（不做实时视频换衣、不做电商爬虫、不强依赖云端付费抠图/存储、首周不做商业支付）；
  - 禁止将真实 API 密钥、测试照片或 `*.db` 提交至 Git；日志与错误响应严禁输出密钥、密码、Session Token 或图片 Base64；
  - 禁止直接向 `main` 提交推送、禁止 `git push --force` 或对共享分支 `git reset --hard`。
- **已知坑（Day 1~3 审计沉淀）**：
  - 隐私档位降级（L3 → L2/L1）或注销时若页面刷新中断，须依赖持久化待清理标记在下次加载时补偿清空 `IndexedDB` 本地原图；
  - 注销删号级联清理时，`LiveUsageCounter` 必须保持无 `userId` 外键的单向哈希键，严禁随删号重置已消耗的每日公共实模额度；
  - 实模请求超时或 HTTP 200 后解析失败属“上游计费不确定”，必须保守保留当日 `DAILY_LIVE_*_CAP` 槽位（计入 `uncertain`），仅明确未计费错误才回退槽位；
  - `GarmentAnalysis` 命中 SHA-256 缓存时，必须同时校验 `provider`、`model`、`parserVersion` 一致，防止 Mock 模拟数据污染实模结果。
