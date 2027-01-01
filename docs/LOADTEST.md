# FitCheck AI Day 7 冒烟压测报告

> 本报告记录早期 SQLite 基线压测数据；当前仓库已迁至托管 PostgreSQL（Supabase + 全表 RLS），最新压测脚本 [`scripts/load-test-smoke.mts`](../scripts/load-test-smoke.mts) 使用 `createIsolatedTestDatabase` 独立临时 PostgreSQL schema 隔离（不触碰 `public` 业务数据），外部 AI 接口强制走 Mock 模式（`VLM_PROVIDER=mock`、`TRYON_PROVIDER=mock`）。

## 1. 测试环境

- **操作系统**：`Windows_NT 10.0.26300 (x64)`
- **Node.js**：`v26.15.0`
- **数据库**：SQLite（`createIsolatedTestDatabase` 独立临时库，压测结束后自动清理）
- **运行模式**：`VLM_PROVIDER=mock`、`TRYON_PROVIDER=mock`（直调 Next.js Route Handler / 领域服务函数）
- **执行命令**：`npx tsx scripts/load-test-smoke.mts`

## 2. 场景 A：`POST /api/analyze` Route Handler（混合缓存未命中 / SHA-256 命中）

| 轮次 | 请求数 | 并发数 | 总耗时 (ms) | QPS | p50 (ms) | p95 (ms) | p99 (ms) | 5xx 率 | SHA-256 缓存命中 | 状态分布 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `baseline` | 1 | 1 | 32.18 | 31.08 | 31.62 | 31.62 | 31.62 | 0% | 0 | `{"200":1}` |
| `10c` | 40 | 10 | 420.99 | 95.01 | 13.09 | 356.69 | 418.7 | 0% | 15 | `{"200":40}` |
| `20c` | 40 | 20 | 588.82 | 67.93 | 81.75 | 427.74 | 585.17 | 0% | 10 | `{"200":40}` |

> 说明：偶数下标为唯一图片（cache-miss），奇数下标为重复图片（cache-hit）。高并发下同一批重复图片会同时进入处理并竞争写入同一条 `(userId, imageSha256)` 缓存记录，因此 `10c` / `20c` 分别产生 15 / 10 次显式 `cacheHit: true`，其余并发请求均正常返回 `200`，零 `5xx`。

## 3. 场景 B：试穿并发防超扣与在途互斥（单账户每日 3 次免费额度）

| 子场景 | 目标入口 | 并发数 | 总耗时 (ms) | 结果分布 | 已用额度 | 剩余额度 | 5xx 率 |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: |
| **B1（路由在途互斥锁）** | `POST /api/tryon` Route Handler | 20 | 19.21 | `1 × 200`, `19 × 429` (`GENERATION_IN_FLIGHT`) | 1 | 2 | 0% |
| **B2（数据库原子防超扣）** | `runTryOnForUser` | 20 | 440.53 | `3 × 200`, `17 × 402` (`DAILY_FREE_TRYON_CREDITS_EXHAUSTED`) | 3 | 0 | 0% |

> **关键设计说明**：
> - `POST /api/tryon` 在路由层启用了单用户单进程在途互斥锁（`tryAcquireUserGenerationLock`），因此同一账户瞬间打入 20 个 HTTP 并发请求时，1 个进入执行、19 个立即返回 `429 GENERATION_IN_FLIGHT`，在调用上游生图接口前就拦截了连点刷屏。
> - 绕过路由锁直接压测 `runTryOnForUser` 时，SQLite 条件原子更新（`LiveUsageCounter`）确保严格 **3 次成功 / 17 次 `402`**，零超扣、零 `5xx`。

## 4. 验收阈值对照（`产品方案与技术架构.md`）

| 指标 | 目标阈值 | 实测结果 | 结论 |
| --- | --- | --- | --- |
| `POST /api/analyze` Mock `p95` | `< 1500 ms` | `baseline`: `31.62 ms` / `10c`: `356.69 ms` / `20c`: `427.74 ms` | **PASS** |
| 非预期 `5xx` 错误率 | `< 1%` | `0%`（全部场景） | **PASS** |
| 试穿额度原子扣减 | 零超扣 | B1: `used=1, remaining=2` / B2: `3 × 200, 17 × 402, used=3, remaining=0` | **PASS** |

## 5. 容量观察与扩容建议

- SQLite 单文件库在 `10c` 时达到 **95.01 QPS**，到 `20c` 时受写锁排队影响略微回落至 **67.93 QPS**，`p95` 从 `356.69 ms` 升至 `427.74 ms`，仍远低于 `1500 ms` 阈值，完全满足早期小规模试用阶段（B 档 MVP）。
- 真实线上环境中外部多模态 / 生图 API 耗时（数秒至数十秒）将远高于本地 DB 耗时，瓶颈在外部并发与 `DAILY_LIVE_*_CAP` 成本上限。
- 后续若真实用户并发上升并触发 SQLite 写锁竞争或 CPU/IO 持续 60%~70%，按项目既定演进路径迁移至托管 Postgres（须同步切换 `prisma/schema.prisma` provider、重新生成 Postgres 迁移并替换 `INSERT OR IGNORE` 等 SQLite 专有 raw SQL），并在需要多实例部署时将 `inflight-lock.ts` 替换为共享锁（如 Redis）。
