# FitCheck AI 冒烟压测与性能基准报告

> 当前仓库已迁移至托管 PostgreSQL（Supabase + 全表 RLS），本报告记录 `main`（`23a6e6e`）在独立临时 PostgreSQL schema 下的最新冒烟压测与 SSR 只读缓存基准数据，并保留早期 SQLite 基线用于前后对比。外部 AI 接口强制走 Mock 模式（`VLM_PROVIDER=mock`、`TRYON_PROVIDER=mock`），不触碰业务数据。

## 1. 测试环境

- **代码基线**：`main` (`23a6e6e`)
- **测试日期**：2027-01-01
- **操作系统**：`Windows_NT 10.0.26300 (x64)`
- **Node.js**：`v26.15.0`
- **数据库**：PostgreSQL（`createIsolatedTestDatabase` 独立临时 schema，压测结束后自动清理）
- **运行模式**：`VLM_PROVIDER=mock`、`TRYON_PROVIDER=mock`（直调 Next.js Route Handler / 领域服务函数）
- **执行命令**：`npx tsx scripts/load-test-smoke.mts`

## 2. 场景 A：`POST /api/analyze` Route Handler（混合缓存未命中 / SHA-256 命中）

| 轮次 | 请求数 | 并发数 | 总耗时 (ms) | QPS | p50 (ms) | p95 (ms) | p99 (ms) | 5xx 率 | SHA-256 缓存命中 | 状态分布 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `baseline` | 1 | 1 | 87.74 | 11.40 | 86.98 | 86.98 | 86.98 | 0% | 0 | `{"200":1}` |
| `10c` | 40 | 10 | 256.71 | 155.82 | 47.40 | 115.74 | 125.30 | 0% | 15 | `{"200":40}` |
| `20c` | 40 | 20 | 203.24 | 196.81 | 85.39 | 114.65 | 120.23 | 0% | 10 | `{"200":40}` |

> 说明：偶数下标为唯一图片（cache-miss），奇数下标为重复图片（cache-hit）。高并发下同一批重复图片会同时进入处理并竞争写入同一条 `(userId, imageSha256)` 缓存记录，因此 `10c` / `20c` 分别产生 15 / 10 次显式 `cacheHit: true`，其余并发请求均正常返回 `200`，零 `5xx`。

## 3. 场景 B：试穿并发防超扣与在途互斥（单账户每日 3 次免费额度）

| 子场景 | 目标入口 | 并发数 | 总耗时 (ms) | 结果分布 | 已用额度 | 剩余额度 | 5xx 率 |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: |
| **B1（路由在途互斥锁）** | `POST /api/tryon` Route Handler | 20 | 53.70 | `1 × 200`, `19 × 429` (`GENERATION_IN_FLIGHT`) | 1 | 2 | 0% |
| **B2（数据库原子防超扣）** | `runTryOnForUser` | 20 | 47.63 | `3 × 200`, `17 × 402` (`DAILY_FREE_TRYON_CREDITS_EXHAUSTED`) | 3 | 0 | 0% |

> **关键设计说明**：
> - `POST /api/tryon` 在路由层启用了单用户单进程在途互斥锁（`tryAcquireUserGenerationLock`），因此同一账户瞬间打入 20 个 HTTP 并发请求时，1 个进入执行、19 个立即返回 `429 GENERATION_IN_FLIGHT`，在调用上游生图接口前就拦截了连点刷屏。
> - 绕过路由锁直接压测 `runTryOnForUser` 时，PostgreSQL 条件原子更新（`LiveUsageCounter`）确保严格 **3 次成功 / 17 次 `402`**，零超扣、零 `5xx`。

## 4. SQLite 历史基线 vs PostgreSQL 最新基线对比

| 指标 | SQLite 基线（迁库前） | PostgreSQL 最新（`23a6e6e`） | 变化 |
| --- | ---: | ---: | --- |
| `POST /api/analyze` `10c` QPS | 95.01 | **155.82** | +64.0% |
| `POST /api/analyze` `10c` `p95` | 356.69 ms | **115.74 ms** | -67.6% |
| `POST /api/analyze` `20c` QPS | 67.93 | **196.81** | **+189.7% (2.9×)** |
| `POST /api/analyze` `20c` `p95` | 427.74 ms | **114.65 ms** | **-73.2%** |
| 试穿 B2（20c 原子防超扣）总耗时 | 440.53 ms | **47.63 ms** | **-89.2% (9.2×)** |
| 非预期 `5xx` 错误率 | 0% | **0%** | 保持零错误 |

## 5. SSR 批量加载与进程内有界只读缓存基准

测试数据：独立临时 PostgreSQL schema，预置 1 个 `BodyProfile`、10 件 `WardrobeItem`、8 条 `GarmentAnalysis`、4 套 `TryOnLook`，连续执行 20 轮测量：

| 路径 | 样本数 | 均值 (ms) | p50 (ms) | p95 (ms) | 变化 |
| --- | ---: | ---: | ---: | ---: | --- |
| `loadHomePageData`（直查 DB） | 20 | 15.040 | 12.207 | 24.999 | 基线 |
| `loadHomePageData`（有界只读缓存命中） | 20 | **0.789** | **0.666** | **1.447** | **均值 -94.8% / p95 -94.2%** |

> 补充：鉴权单 SQL JOIN（`resolveUserBySessionToken` 直查 DB，20 轮）实测 `mean=5.136 ms`、`p50=3.92 ms`、`p95=7.39 ms`。本报告仅记录实际测得的 `loadHomePageData` 缓存前后对比数据。

## 6. 离线确定性效果评测快照（`npm run eval`）

| 数据切分 | 题数 | 尺码推荐命中率 (`sizeAccuracy`) | 门槛 | 毒舌避雷命中率 (`roastHitRate`) | 门槛 | 结论 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `dev` | 20 | **90.0%** (18/20) | ≥ 85% | **100.0%** | ≥ 80% | **PASS** |
| `holdout` | 5 | **100.0%** (5/5) | ≥ 85% | **100.0%** | ≥ 80% | **PASS** |

## 7. 验收阈值对照（`产品方案与技术架构.md`）

| 指标 | 目标阈值 | 实测结果 | 结论 |
| --- | --- | --- | --- |
| `POST /api/analyze` Mock `p95` | `< 1500 ms` | `baseline`: `86.98 ms` / `10c`: `115.74 ms` / `20c`: `114.65 ms` | **PASS** |
| 非预期 `5xx` 错误率 | `< 1%` | `0%`（全部场景） | **PASS** |
| 试穿额度原子扣减 | 零超扣 | B1: `used=1, remaining=2` / B2: `3 × 200, 17 × 402, used=3, remaining=0` | **PASS** |

## 8. 容量观察与渐进扩容路径

- 迁移至 PostgreSQL 后，`10c` 到 `20c` 的吞吐从 `155.82 QPS` 线性提升至 `196.81 QPS`，`p95` 稳定在 `~115 ms` 左右（不再出现早期 SQLite 单文件写锁排队导致的回落），远低于 `1500 ms` 阈值。
- 真实线上环境中外部多模态 / 生图 API 耗时（数秒至数十秒）将远高于本地 DB 耗时，瓶颈在外部并发与 `DAILY_LIVE_*_CAP` 成本上限。
- 后续若真实用户并发持续增长、CPU/IO 达 60%~70% 或多实例部署，按既定路径渐进引入共享缓存/分布式锁（如 Redis，替代进程内 `inflight-lock.ts` 与有界只读缓存）及主从读写分离（强一致读走主库）。
