# FitCheck AI — Day 4 效果评测基线（BASELINE）

- **记录日期**：2026-12-26
- **引擎版本**：`fit-engine-v1`
- **基线来源**：`feat/day4-fit-engine` 施工版（基于 `9e5f620`；提交后重跑将生成干净 commit SHA 记录，未提交运行自动带 `-dirty` 后缀）
- **评测集**：`evals/golden_set.jsonl`（共 25 条：20 条 `dev` 调优题 + 5 条 `holdout` 独立验收题；`holdout` 严禁参与调参或写入 prompt）
- **隔离方式**：纯内存确定性调用，零上游付费 API、零连接 `dev.db`；结果归档至 `evals/results/`（已加入 `.gitignore`）。

## 首版基线成绩

| 数据切分 | 题数 | 尺码推荐命中率 (`sizeAccuracy`) | 门槛 | 毒舌/避雷关键词命中率 (`roastHitRate`) | 门槛 | 状态 |
|---|---:|---:|---:|---:|---:|---|
| `dev` | 20 | **90.0%** (18/20) | ≥ 85% | **100.0%** | ≥ 80% | 达标 |
| `holdout` | 5 | **100.0%** (5/5) | ≥ 85% | **100.0%** | ≥ 80% | 达标 |

## `dev` 集未命中样例记录（保留用于后续迭代参考）

- `g007`（只填身高体重 `162cm/52kg`，宽松卫衣）：`expected=M`，`actual=S`（宽松版型预设 `ideal` 余量 `+14cm`，估算胸围偏小导致偏向 `S`）。
- `g012`（小个子 `159cm/49kg`，宽松高腰拖地阔腿裤）：`expected=S`，`actual=M`（宽松版型腰围 `ideal` 余量 `+5.5cm`，偏向留余量更大的 `M`）。

> **规则**：后续凡调整 `fit-engine.ts` 余量阈值、VLM prompt 或切换多模态模型，必须重跑 `npm run eval` 与 `npm run eval -- --split holdout` 并汇报「改前 vs 改后」，核心指标不得低于本基线。
