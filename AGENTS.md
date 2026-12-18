<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## FitCheck AI 项目规格与推进准则

1. **唯一规格与进度总账**：本项目的产品定位、功能规格、数据模型、目录结构、技术选型及 7 天冲刺计划，均以根目录下的 `产品方案与技术架构.md` 为唯一权威基准（Single Source of Truth）。每次开始新任务或跨会话续接前，必须先读取 `产品方案与技术架构.md` 确认当前阶段与验收标准；每完成一个阶段任务并通过验收后，及时更新该文档第六节对应的进度复选框（`[ ]` -> `[x]`）。
2. **隐私与数据边界红线**：
   - 所有业务数据（账号、身材档案、衣橱标签、体检记录、试穿槽位与收藏）严格按 `userId` 隔离。
   - 用户全身照、遮脸照及试穿成片实体仅保存在浏览器本地 `IndexedDB`，服务端仅在内存中临时转发推理请求，严禁落盘或上传至云端对象存储；必须保障「一键彻底销毁」闭环可用。
3. **成本与防刷红线**：
   - 高频识衣、尺码测算、毒舌避雷与衣橱百搭必须走免费多模态（`GLM-4V-Flash` / `Mock`）+ 确定性尺码引擎 + SHA-256 缓存去重，严禁自动触发付费生图。
   - 试穿与槽位叠穿始终基于「原始人物底座 + 当前激活槽位单品」合成（防人脸漂移），默认保持 `TRYON_PROVIDER=mock` 防误烧钱，并严格执行免费额度事务扣减、全局日上限（`DAILY_LIVE_TRYON_CAP`）与 BYOK 兜底。
4. **安全与范围红线**：
   - 严格遵守 `产品方案与技术架构.md` 第七节非目标清单（不做实时视频换衣、不做电商爬虫、不强依赖云端付费抠图/存储、首周不做商业支付接入）。
   - 严禁将任何真实 API 密钥字面量、用户测试照片或本地 SQLite 数据库文件提交至 Git。

