# FitCheck AI — 接口契约锚点（API Contract）

> **契约纪律**：
> 1. 本文档是前后端与跨会话开发的唯一接口契约锚点（对应 [产品方案与技术架构.md](../产品方案与技术架构.md) 与 [schema.prisma](../prisma/schema.prisma)）。
> 2. **已落地接口（Day 1~6 + `/api/health` + `/api/model-avatar`）** 字段已按现有真实实现校准冻结，严禁私自改名或删除字段；如需向后兼容扩展字段，必须先更新本文档并经用户确认。
> 3. 任何后续新增或调整接口字段前，必须先停下提出变更、更新本文档并获用户点头后再改代码。

---

## 全局通用约定

- **数据库与迁移**：PostgreSQL（Prisma 6），运行时连接串通过 `DATABASE_URL` 配置（Transaction Pooler），迁移直连串通过 `DIRECT_URL` 配置（Session / Direct 连接，切勿加 `pgbouncer=true`）；迁移基线包含 `0001_init` 与 `0002_enable_rls`（全表启用 RLS）。
- **认证机制**：除免登录白名单接口（`GET /api/health`、`POST /api/auth/register`、`POST /api/auth/login`、`POST /api/auth/logout`）外，其余 `/api/*` 接口均通过 `requireApiUser` 校验 HttpOnly Cookie（`fitcheck_session`）。未登录统一返回 `401`：
  ```json
  { "error": "UNAUTHORIZED", "message": "请先登录个人账号后再使用该功能" }
  ```
- **数据隔离红线（C 档安全项）**：所有读写查询必须以服务端会话解析出的 `auth.user.id` 为准过滤，严禁信任前端传入的 `userId`（仅 `POST /api/auth/destroy` 额外核对 `expectedUserId === auth.user.id` 做防跨标签页串号二次确认）。
- **CSRF 与请求体保护**：
  - 所有状态修改接口（`POST` / `PUT` / `PATCH` / `DELETE`）均调用 `verifySameOriginMutation` 校验同源 `Origin` / `Referer` / `Sec-Fetch-Site`（不通过返回 `403 FORBIDDEN_CROSS_ORIGIN | ORIGIN_MISMATCH | REFERER_MISMATCH | INVALID_ORIGIN | INVALID_REFERER | ORIGIN_RESOLUTION_FAILED | MISSING_ORIGIN_PROOF`）；开启 `requireJsonContentType: true` 的接口在 `Content-Type` 非 `application/json` 时返回 `415 UNSUPPORTED_MEDIA_TYPE`。
  - 所有**接收 JSON 请求体**的写接口均调用 `readBoundedJsonBody` 流式限制体积（默认 `32KB`，注册/登录 `16KB`，识衣 `24MB`；超限返回 `413 PAYLOAD_TOO_LARGE`，非法/空 JSON 返回 `400 INVALID_JSON | INVALID_PAYLOAD | READ_BODY_FAILED`）。无请求体的写接口（`POST /api/auth/logout`、`DELETE /api/profile/wardrobe/[id]`、`DELETE /api/analyze`）不调用 `readBoundedJsonBody`。
- **统一错误响应结构**：
  ```json
  { "error": "<UPPER_SNAKE_ERROR_CODE>", "message": "<面向用户的中文可读提示>" }
  ```
- **隐私零落盘红线**：图片 Data URL 仅在请求内存中解析/校验/转发推理，服务端严禁写入磁盘文件、云端对象存储或数据库列（数据库仅存 `imageSha256`、结构化参数 JSON 与对应浏览器 `IndexedDB` 的 `localImageKey`）。

---

## 一、系统探活接口（已落地）

### `GET /api/health`（免登录）
- **用途**：本地启动自检、CI 冒烟与部署平台存活探针。
- **响应 `200`**（`Cache-Control: no-store, max-age=0`）：
  ```json
  {
    "status": "ok",
    "service": "fitcheck-ai",
    "timestamp": "2026-12-24T00:00:00.000Z"
  }
  ```

---

## 二、认证与隐私销毁接口（Day 1~2 已落地，契约冻结）

### 公共类型 `PublicUser` & `QuotaSummary`
```json
{
  "PublicUser": {
    "id": "cuid",
    "username": "alice",
    "email": "alice@example.com",
    "freeTryOnCredits": 3,
    "privacyMode": "L1_PRESET | L2_BLUR_FACE | L3_FULL_LOCAL",
    "createdAt": "2026-12-24T00:00:00.000Z",
    "hasBodyProfile": true,
    "wardrobeCount": 4
  },
  "QuotaSummary": {
    "userId": "cuid",
    "freeTryOnCreditsRemaining": 3,
    "dailyFreeTryOnLimit": 3,
    "dailyFreeTryOnRemaining": 3,
    "dailyFreeResetTimezone": "Asia/Shanghai",
    "freeAnalysisUnlimited": true,
    "byokSupported": true,
    "vlmProvider": "mock | zhipu | dashscope",
    "tryOnProvider": "mock | dashscope | volcengine",
    "dailyLiveTryOnCap": 300
  }
}
```

### `POST /api/auth/register`（免登录，同源 JSON ≤ 16KB）
- **请求体**：`{ "username": string, "email"?: string, "password": string }`（`email` 选填，缺省时由服务端派生内部唯一标识）
- **成功 `201`**：`{ "user": PublicUser }`，同时通过 `Set-Cookie` 写入 HttpOnly `fitcheck_session`。
- **错误**：`400 REGISTER_REJECTED`（用户名/邮箱/密码格式不合法）、`409 REGISTER_REJECTED`（预检发现用户名或邮箱已存在）、`409 REGISTER_CONFLICT`（底层并发唯一索引冲突 `P2002`）。

### `POST /api/auth/login`（免登录，同源 JSON ≤ 16KB）
- **请求体**：`{ "identifier": string, "password": string }`（支持用户名或邮箱登录）
- **成功 `200`**：`{ "user": PublicUser }`，同时写入 `fitcheck_session` Cookie。
- **错误**：`400/401 LOGIN_REJECTED`。

### `POST /api/auth/logout`（免登录鉴权，同源请求，无 JSON 请求体）
- **行为**：无需有效会话即可调用；若携带 Cookie 则尽力吊销对应 `Session` 记录，并始终下发 `maxAge: 0` 清除客户端 `fitcheck_session` Cookie（确保会话已过期时前端仍能正常登出跳转）。
- **成功 `200`**：`{ "ok": true }`。

### `GET /api/auth/me`（需登录）
- **成功 `200`**（`Cache-Control: no-store, max-age=0`）：`{ "user": PublicUser, "quota": QuotaSummary }`。

### `POST /api/auth/destroy`（需登录，同源 JSON ≤ 32KB）
- **请求体**（严格白名单键 `confirmText`、`expectedUserId`）：
  ```json
  { "confirmText": "DESTROY", "expectedUserId": "<当前登录 user.id>" }
  ```
- **成功 `200`**：`{ "ok": true, "destroyedUserId": string }`，事务级删除 `Session`、`TryOnLook`、`GarmentAnalysis`、`WardrobeItem`、`BodyProfile` 与 `User` 记录并清除 Cookie（注：不重置 `LiveUsageCounter` 单向哈希公共额度计数，防止删号重注刷免费实模额度）。
- **错误**：`400 DESTROY_REJECTED`（`confirmText` 不等于 `"DESTROY"` 或缺少 `expectedUserId`）、`409 DESTROY_REJECTED`（`expectedUserId` 与当前会话 `user.id` 不一致，防跨标签页误删）、`404 DESTROY_REJECTED`。

### `GET /api/quota`（需登录）
- **成功 `200`**：`{ "quota": QuotaSummary }`。

---

## 三、个人长期记忆库接口（Day 2 已落地，契约冻结）

### `GET /api/profile`（需登录）
- **成功 `200`**：`{ "snapshot": UserMemorySnapshot }`，其中：
  - `snapshot` 顶层字段为 `userId`、`username`、`email`、`privacyMode`、`freeTryOnCredits`、`bodyProfile`（未建档时为 `null`）、`wardrobeItems`；
  - `styleMemory`（`{ "liked": string[], "avoid": string[], "priorityRanking"?: ("fabric"|"warmth"|"fit"|"appearance"|"style"|"value")[], "dimensionPreferences"?: DimensionPreferences }`，其中 `priorityRanking` 为 6 项不重复全排列，对应权重 `30%/22%/18%/13%/10%/7%`；老数据 5 维排序会自动将 `style` 追加到第 6 位；`dimensionPreferences` 非风格字段服务端严格按白名单校验）、`presetAvatarId`、`presetAvatarLocked` 位于 `snapshot.bodyProfile` 对象内部。

### `PUT /api/profile`（需登录，同源 JSON ≤ 32KB）
- **用途**：创建或更新 `BodyProfile`（`heightCm`、`weightKg` 必填；`chestCm`、`waistCm`、`hipCm`、`shoulderCm`、`bodyShape`、`skinTone`、`presetAvatarId`、`privacyMode`、`styleMemory` 选填；严禁包含任何原始图片字段）。
- **成功 `200`**：`{ "ok": true, "snapshot": UserMemorySnapshot }`。
- **错误**：`400/404 VALIDATION_ERROR`。

### `PATCH /api/profile`（需登录，同源 JSON ≤ 32KB）
- **用途**：更新隐私档位（`privacyMode` **必传**：`L1_PRESET | L2_BLUR_FACE | L3_FULL_LOCAL`），可选同时传入 `presetAvatarId`（传有效素体 ID 锁定素体，传 `null` 或 `""` 恢复按身材自动推荐）。
- **成功 `200`**：
  ```json
  {
    "ok": true,
    "privacyMode": "L1_PRESET",
    "presetAvatarId": "female-standard-m (若用户尚未创建 BodyProfile 则为 null)",
    "presetAvatarLocked": false,
    "presetPersisted": true
  }
  ```
- **错误**：`400/404 VALIDATION_ERROR`。

### `GET /api/profile/wardrobe` & `POST /api/profile/wardrobe`（需登录）
- `GET` 成功 `200`：`{ "items": SerializedWardrobeItem[] }`
- `POST`（同源 JSON ≤ 32KB）请求体：`{ "name": string, "category": "top"|"bottom"|"outerwear"|"dress"|"accessory", "color": string, "fitStyle": string, "season"?: string | null, "summaryText"?: string | null }`（单用户上限 50 件）
- `POST` 成功 `201`：`{ "ok": true, "item": SerializedWardrobeItem }`。

### `DELETE /api/profile/wardrobe/[id]`（需登录，同源请求，无 JSON 请求体）
- **成功 `200`**：`{ "ok": true, "deletedId": string }`（严格按 `{ id, userId }` 删除，ID 非法返回 `400 DELETE_WARDROBE_ERROR`，越权或不存在返回 `404 DELETE_WARDROBE_ERROR`）。

---

## 四、跨平台截图识衣与毒舌体检接口（Day 3 已落地，Day 4 向后兼容升级）

### `GET /api/analyze?limit=16`（需登录）
- **成功 `200`**（`Cache-Control: no-store, max-age=0`）：`{ "analyses": SerializedGarmentAnalysis[] }`（`limit` 自动钳制在 `1..50`，仅返回当前登录用户记录，按创建时间倒序）。

### `POST /api/analyze`（需登录，同源 JSON ≤ 24MB）
- **请求体**（严格白名单字段，未知字段返回 `400 UNEXPECTED_FIELD`）：
  ```json
  {
    "garmentImageDataUrl": "data:image/jpeg;base64,...",
    "outfitImageDataUrls": ["data:image/jpeg;base64,... (可选，最多 3 张额外搭配槽位图，连同主图合计 ≤ 4 张)"],
    "sizeChartImageDataUrl": "data:image/png;base64,... (可选，单图向后兼容，跳过传 null 或省略)",
    "sizeChartImageDataUrls": ["data:image/png;base64,... (可选，最多 4 张尺码表/面料/水洗标截图)"],
    "platformTag": "淘宝 | 拼多多 | 小红书 | 抖音 | 京东 | 其他 (可选，≤24字符)",
    "priceCny": 199.0,
    "clientHintColor": "浅蓝 (可选)",
    "forceRefresh": false,
    "byokApiKey": "可选，用户自备智谱/百炼 Key，仅当次内存转发绝不落库",
    "byokProvider": "zhipu | dashscope (可选，传此项必须同时提供有效 byokApiKey)"
  }
  ```
- **成功 `200`**（保留 Day 3 既有全部必选字段，`dimensionChecks` / `proportionNote` / `wardrobeMatchSuggestions` / `styleMemoryHits` / `scoreBreakdown` / `directorVerdict` / `upgradeTip` / `outfitHarmony` / `directorDegraded` 为扩展可选字段；采用「第一阶段客观提取 OCR (`temperature: 0.1`) + 第二阶段时尚总监点评 (`temperature: 0.65`)」双阶段架构，**合并计为 1 个 `DAILY_LIVE_VLM_CAP` 槽位**；若第二阶段超时/异常，槽位不回退并优雅降级为启发式 6 维分与 `directorDegraded: true`）：
  ```json
  {
    "ok": true,
    "cacheHit": false,
    "analysis": {
      "id": "cuid",
      "userId": "cuid",
      "imageSha256": "64-hex",
      "title": "高腰直筒牛仔裤",
      "platformTag": "淘宝",
      "priceCny": 159,
      "category": "bottom",
      "parsedSpecs": { "...Day 3 已冻结 ParsedGarmentSpecs 结构..." },
      "fitReport": {
        "schemaVersion": 1,
        "stage": "day3_specs_ready | day4_evaluated",
        "recommendedSize": "M",
        "summaryHeadline": "一句话结论",
        "roastWarnings": ["毒舌避雷提醒 1"],
        "sizeChartReady": true,
        "isSimulatedData": true,
        "dimensionChecks": [
          {
            "dimension": "waist | hip | chest | shoulder | length",
            "label": "腰围",
            "bodyCm": 68,
            "garmentCm": 72,
            "easeCm": 4,
            "verdict": "fit | tight | loose | risky",
            "note": "腰围余量 +4cm 贴合舒适"
          }
        ],
        "proportionNote": "裤长 102cm 在 160cm 身高上预计盖过脚面",
        "wardrobeMatchSuggestions": ["可搭配你衣橱里的白色修身针织短上衣"],
        "styleMemoryHits": ["命中你避雷的『高比例聚酯纤维易闷汗』"],
        "directorVerdict": "时尚总监一句话锐评（可选）",
        "upgradeTip": "如果只能改一处立刻更高级的具体建议（可选）",
        "outfitHarmony": {
          "trend": { "score": 84, "note": "符合当季静奢/松弛感叠穿主线" },
          "color": { "score": 82, "note": "主辅色克制有层次" },
          "proportion": { "score": 78, "note": "高腰线显腿长" },
          "silhouette": { "score": 80, "note": "松紧对比明确" },
          "fabricMix": { "score": 76, "note": "挺括外层与柔软内搭形成反差" }
        },
        "scoreBreakdown": {
          "schemaVersion": 1,
          "ranking": ["fit", "appearance", "fabric", "value", "warmth"],
          "totalScore": 84,
          "decisionLabel": "值得入 | 建议斟酌 | 谨慎避雷",
          "priceOmitted": false,
          "isPersonalizedRanking": true,
          "items": [
            {
              "key": "fit",
              "label": "版型/尺码（上身效果）",
              "rank": 1,
              "weightPct": 35,
              "score": 86,
              "contribution": 30.1,
              "pros": ["推荐 M 码，关键围度余量稳妥"],
              "cons": []
            }
          ],
          "prosSummary": ["[版型] 推荐 M 码，关键围度余量稳妥"],
          "consSummary": []
        }
      },
      "wardrobeScore": 84,
      "createdAt": "2026-12-24T00:00:00.000Z"
    }
  }
  ```
- **错误**：
  - `400`：`UNEXPECTED_FIELD`、`INVALID_OUTFIT_IMAGE_LIST`、`TOO_MANY_OUTFIT_IMAGES`、`INVALID_IMAGE_DATA`、`INVALID_DATA_URL`、`UNSUPPORTED_IMAGE_MIME`、`CORRUPT_BASE64`、`IMAGE_TOO_SMALL`、`INVALID_IMAGE_MAGIC`、`IMAGE_MIME_MISMATCH`、`UNSAFE_IMAGE_DIMENSIONS`、`INVALID_PLATFORM_TAG`、`INVALID_PRICE`、`INVALID_BYOK_KEY`、`INVALID_BYOK_PROVIDER`、`BYOK_KEY_REQUIRED_FOR_OVERRIDE`、`INVALID_JSON`、`INVALID_PAYLOAD`、`READ_BODY_FAILED`；
  - `401`：`UNAUTHORIZED`（未登录）或 `UPSTREAM_AUTH_FAILED`（实模/BYOK 密钥被上游拒绝）；
  - `403`：CSRF 同源校验拒绝；
  - `413`：`PAYLOAD_TOO_LARGE`（请求体超 24MB）或 `IMAGE_TOO_LARGE`（单张图片超 2MB 上限）；
  - `415`：`UNSUPPORTED_MEDIA_TYPE`；
  - `429`：`LIVE_VLM_REFRESH_COOLDOWN`、`LIVE_VLM_RATE_LIMITED`、`LIVE_VLM_DAILY_CAP_REACHED`、`UPSTREAM_RATE_LIMITED`；
  - `502 / 503 / 504`：`MISSING_VLM_API_KEY`（`503`）、`UPSTREAM_HTTP_ERROR` / `UPSTREAM_INVALID_JSON_BODY` / `UPSTREAM_EMPTY_RESPONSE` / `UPSTREAM_EMPTY_CHOICES` / `UPSTREAM_EMPTY_CONTENT` / `UPSTREAM_PARSE_ERROR` / `UPSTREAM_EMPTY_SPECS` / `UPSTREAM_NETWORK_ERROR`（`502`）、`UPSTREAM_TIMEOUT` / `UPSTREAM_BODY_TIMEOUT`（`504`）。

### `DELETE /api/analyze?id=<analysisId>`（需登录，同源请求，无 JSON 请求体）
- **成功 `200`**：`{ "ok": true }`。
- **错误**：`400 INVALID_ANALYSIS_ID`（缺失或超长 ID）、`404 ANALYSIS_NOT_FOUND`（不存在或非本人记录）。

---

## 五、按需试穿生图与槽位叠穿接口（Day 5 契约）

### `POST /api/tryon`（需登录，同源 JSON ≤ 10MB）
- **防漂移原则**：前端每次提交的人物底座必须是 **原始人物底座**（L1 预置素体 / L2 本地遮脸底座 / L3 本地真人全身底座），结合当前激活槽位单品一次性合成，**禁止把上一轮试穿结果图作为人物底座二次送模**。
- **独立 Key 隔离原则**：试穿适配层仅读取独立的 `TRYON_DASHSCOPE_API_KEY` / `TRYON_VOLCENGINE_API_KEY`，**严禁复用识衣模型的 `DASHSCOPE_API_KEY` 或 `ZHIPU_API_KEY`**。
- **请求体（严格白名单字段，未知字段返回 `400 UNEXPECTED_FIELD`）**：
  ```json
  {
    "avatarSource": "L1_PRESET | L2_BLUR_FACE | L3_FULL_LOCAL",
    "presetAvatarId": "female-standard-m (当 L1_PRESET 时必传)",
    "avatarImageDataUrl": "data:image/jpeg;base64,... (当 L2/L3 时必传，推理完即焚)",
    "slots": {
      "top": { "analysisId": "可选", "imageDataUrl": "data:image/...", "label": "白色针织衫" },
      "bottom": { "analysisId": "可选", "imageDataUrl": "data:image/...", "label": "高腰直筒裤" },
      "outerwear": null,
      "accessory": null
    },
    "speedMode": "fast | quality (可选，默认 fast 极速试穿；传 quality 切换高清精修)",
    "byokApiKey": "可选，当日免费额度用尽或自愿走个人百炼/火山 Key 时透传（仅当次内存转发绝不落库）",
    "byokProvider": "dashscope | volcengine (可选，需配对 byokApiKey)"
  }
  ```
- **额度与防刷规则**：
  - 每账户**每日 3 次免费试穿额度**（按北京时间 `Asia/Shanghai` 自然日重置），复用 `LiveUsageCounter` 单向哈希日维度计数键做单条条件 SQL 原子预扣，防止并发超扣与删号重注绕过。
  - 非 `mock` 且未传 `byokApiKey` 时，同步原子预扣全局 `DAILY_LIVE_TRYON_CAP`；达上限返回 `429 LIVE_TRYON_DAILY_CAP_REACHED`。
  - 明确未计费错误（缺 Key、鉴权失败、参数错、明确拒单/限流、连接失败）回滚预扣额度与全局槽位；超时或 HTTP 200 后解析失败属“计费不确定”，保守保留当日全局 `DAILY_LIVE_TRYON_CAP` 计数。
  - 当日免费额度为 `0` 且无 `byokApiKey` 时返回 `402 DAILY_FREE_TRYON_CREDITS_EXHAUSTED`（前端若本机已保存个人试穿 Key 则自动带 Key 计费，否则弹出个人 Key 填写与 `/keys` 管理弹窗）。
- **成功 `200`**（返回生成图片 Data URL 供浏览器直接写入本地 `IndexedDB`，服务端零落盘）：
  ```json
  {
    "ok": true,
    "resultImageDataUrl": "data:image/svg+xml;base64,... | data:image/png;base64,...",
    "provider": "mock | dashscope | volcengine",
    "model": "fitcheck-mock-tryon-v1 | aitryon | aitryon-plus | doubao-seedream-5-0-pro-260628",
    "usedByok": false,
    "speedMode": "fast | quality",
    "freeTryOnCreditsRemaining": 2,
    "dailyFreeTryOnLimit": 3,
    "dailyFreeResetTimezone": "Asia/Shanghai",
    "accessoryTip": "全身视角下细小耳环/项链建议切半身特写展示（当含细小配饰时返回）",
    "elapsedMs": 12000,
    "timings": {
      "parseAndValidateMs": 3,
      "quotaReserveMs": 24,
      "upstreamSubmitMs": 0,
      "upstreamInferMs": 11970,
      "resultDecodeMs": 2,
      "totalMs": 12000
    }
  }
  ```
- **常见错误码**：
  - `400`：`UNEXPECTED_FIELD`、`INVALID_SPEED_MODE`、`INVALID_AVATAR_SOURCE`、`INVALID_PRESET_AVATAR`、`AVATAR_IMAGE_REQUIRED`、`NO_ACTIVE_SLOTS`、`INVALID_SLOT`、`INVALID_BYOK_KEY`、`INVALID_BYOK_PROVIDER`、`BYOK_KEY_REQUIRED_FOR_OVERRIDE`、各类图片校验错误；
  - `401`：`UNAUTHORIZED`、`UPSTREAM_AUTH_FAILED`；
  - `402`：`DAILY_FREE_TRYON_CREDITS_EXHAUSTED`；
  - `403`：CSRF 同源拒绝或 `ANALYSIS_FORBIDDEN`；
  - `404`：`ANALYSIS_NOT_FOUND`（槽位关联的 `analysisId` 不存在或不属于当前用户）；
  - `413`：`PAYLOAD_TOO_LARGE` / `IMAGE_TOO_LARGE`；
  - `415`：`UNSUPPORTED_MEDIA_TYPE`；
  - `429`：`LIVE_TRYON_DAILY_CAP_REACHED`、`UPSTREAM_RATE_LIMITED`；
  - `503`：`MISSING_TRYON_API_KEY`；
  - `502 / 504`：`UPSTREAM_HTTP_ERROR`、`UPSTREAM_PARSE_ERROR`、`UPSTREAM_TIMEOUT` 等。

---

## 六、试穿保存、跨平台 PK 与收藏反哺记忆接口（Day 6 已落地，契约冻结）

### `GET /api/looks?pkGroupName=<可选>&onlyFavorites=<true|false>`（需登录）
- **成功 `200`**：`{ "looks": SerializedTryOnLook[] }`（仅含元数据与 `localImageKey`，前端凭 `localImageKey` 从本机 `IndexedDB` 读取成片渲染）。

### `POST /api/looks`（需登录，同源 JSON ≤ 64KB，严禁上传成片二进制）
- **请求体**：
  ```json
  {
    "title": "淘宝复古直筒裤套装",
    "localImageKey": "tryon:<userId>:<signature>",
    "slots": { "...槽位摘要与关联 analysisId（不含图片 Base64）..." },
    "platformTag": "淘宝",
    "priceCny": 159,
    "pkGroupName": "春装通勤裤对比"
  }
  ```
- **成功 `201`**：`{ "ok": true, "look": SerializedTryOnLook }`。

### `PATCH /api/looks/[id]`（需登录，同源 JSON ≤ 32KB）
- **用途**：切换「❤️ 收藏（`isFavorite`）」、标记「淘汰避雷（`verdict: "favorite" | "eliminate"`）」或更新 `pkGroupName`（亦支持可选更新 `title` / `platformTag` / `priceCny`）；当触发收藏/淘汰时，自动从搭配标题、槽位单品名与关联体检中提炼版型/材质与风格关键词（如 `学院风`、`法式慵懒`；淘汰避雷加 `避雷` 前缀）写回当前用户 `BodyProfile.styleMemoryJson`（保留 `presetLocked`）。
- **成功 `200`**：`{ "ok": true, "look": SerializedTryOnLook, "updatedStyleMemory": { "liked": [...], "avoid": [...] }, "addedTags": [...], "hasBodyProfile": true }`。

### `DELETE /api/looks/[id]`（需登录，同源请求，无 JSON 请求体）
- **成功 `200`**：`{ "ok": true, "deletedId": string, "localImageKey": string, "canDeleteLocalImage": true }`（仅当 `canDeleteLocalImage === true` 时前端同步删除本机 `IndexedDB` 对应 `localImageKey` 成片）。

### `POST /api/looks/recommend`（需登录，同源 JSON ≤ 16KB，零图片上传）
- **用途**：结合当前登录用户的 `BodyProfile`、`WardrobeItem`、6 维偏好权重排序（`priorityRanking` / `dimensionPreferences`）以及 2~4 套候选穿搭关联的体检评分与价格，返回 AI 拍板推荐的最优套装及理由；当实模超时、返回脏 JSON 或触达 `DAILY_LIVE_VLM_CAP` 时优雅降级为确定性加权规则评估（`source: "rule_fallback"`, `degraded: true`）。
- **请求体（严格白名单）**：`{ "lookIds": ["cuid1", "cuid2"] }`（2~4 个不重复的本人 `TryOnLook.id`）。
- **成功 `200`**：
  ```json
  {
    "ok": true,
    "recommendation": {
      "winnerLookId": "cuid1",
      "headline": "一句话拍板结论",
      "confidence": "high | medium | low",
      "reasons": ["结合身材/尺码/偏好/衣橱/价格的具体理由"],
      "othersComparison": [{ "lookId": "cuid2", "note": "相对首选的短板" }],
      "dataWarning": "缺失体检/价格/身材档案时的如实提醒",
      "source": "live_llm | mock | rule_fallback",
      "degraded": false
    }
  }
  ```
- **错误**：`400`（`UNEXPECTED_FIELD` / `INVALID_LOOK_IDS` / `DUPLICATE_LOOK_IDS` / `INVALID_LOOK_COUNT` / `INVALID_JSON` / `READ_BODY_FAILED`）、`401`、`403`（CSRF）、`404 LOOK_NOT_FOUND`（含不存在或他人 `lookId`）、`413 PAYLOAD_TOO_LARGE`、`415 UNSUPPORTED_MEDIA_TYPE`、`429 TOO_MANY_REQUESTS`（同用户并发评估中）。

---

## 七、专属试衣模特生成接口（已落地，契约冻结）

### `POST /api/model-avatar`（需登录，同源 JSON ≤ 10MB；**默认关闭**）
- **默认开关 `MODEL_AVATAR_ENABLED`**：默认值为 `"false"`（校验时会 `trim().toLowerCase() === "true"`）。在通过 CSRF 同源校验（`403`）与登录鉴权（`401`）后，若未开启，直接短路返回 `410 MODEL_AVATAR_DISABLED`（`Cache-Control: no-store, max-age=0`），**不读取请求体、不预扣额度、不获取并发锁**：
  ```json
  {
    "error": "MODEL_AVATAR_DISABLED",
    "message": "专属 AI 模特生成已关闭，请直接上传个人全身照作为试衣底座（零等待、不消耗每日试穿额度）。"
  }
  ```
- **用途**（仅当显式设置 `MODEL_AVATAR_ENABLED="true"` 时启用）：基于用户本地上传的个人参考照片与基础身材参数，生成一张干净的全身标准专属试衣模特照（仅返回 Data URL 由浏览器存入本机 `IndexedDB`，服务端零落盘）。
- **认证与 CSRF 防护**：
  - 需通过 `requireApiUser` 校验 HttpOnly `fitcheck_session` Cookie（未登录返回 `401 UNAUTHORIZED`）。
  - 调用 `verifySameOriginMutation(request, { requireJsonContentType: true })` 校验同源与 `application/json` 请求头（不通过返回 `403` / `415 UNSUPPORTED_MEDIA_TYPE`）。
  - 调用 `readBoundedJsonBody(request, 10 * 1024 * 1024)` 限制 JSON 请求体 ≤ `10MB`（超限返回 `413 PAYLOAD_TOO_LARGE`）。
- **请求体（严格白名单字段，未知字段返回 `400 UNEXPECTED_FIELD`）**：
  ```json
  {
    "photoImageDataUrl": "data:image/jpeg;base64,... (必填，经 parseAndValidateImageDataUrl 校验)",
    "heightCm": 165,
    "weightKg": 52,
    "bodyShape": "均衡身型 (可选，去首尾空格后截断至 24 字符)",
    "byokApiKey": "可选，个人火山方舟 Key（8~256 位且无空白或控制字符，仅当次内存转发绝不落库）"
  }
  ```
  - `heightCm` 若为有限数字，自动钳制至 `120..230`；否则视为 `null`。
  - `weightKg` 若为有限数字，自动钳制至 `25..250`；否则视为 `null`。
- **运行模式与密钥隔离**：
  - **Mock 模式**：当 `TRYON_PROVIDER === "mock"` 且未提供 `byokApiKey` 时，直接返回内置 SVG 示意模特图（`provider: "mock"`、`model: "fitcheck-mock-avatar-v1"`、`usedByok: false`、`elapsedMs: 0`），不占额度、不锁并发。
  - **火山方舟 Seedream 模式**：仅通过 `resolveTryOnApiKey('volcengine', rawByok)` 读取 `byokApiKey` 或独立的 `TRYON_VOLCENGINE_API_KEY`（**严禁复用识衣 Key**）；缺失时返回 `503 MISSING_TRYON_API_KEY`。上游请求 `https://ark.cn-beijing.volces.com/api/v3/images/generations`（默认模型 `doubao-seedream-5-0-pro-260628`，支持 `TRYON_VOLCENGINE_MODEL` 覆盖；分辨率取自 `TRYON_IMAGE_SIZE` 白名单，默认 `1024x1536`；超时取自 `TRYON_TIMEOUT_MS`，有效范围 `10000~180000ms`，越界或非法值回退默认 `90000ms`；返回 `b64_json` 或安全 HTTPS 图片 URL 且限制结果体积 ≤ `8MB`、禁止重定向并做魔数校验）。
- **并发锁、额度与计费不确定回滚规则**（仅非 Mock 模式生效）：
  - **并发锁**：调用 `tryAcquireUserGenerationLock('model-avatar', auth.user.id, timeoutMs + 15000)`；同一用户同时仅允许 1 个生成请求，冲突返回 `429 GENERATION_IN_FLIGHT`。
  - **免费日额度（仅未传 `byokApiKey` 时校验预扣）**：
    - 单账户每日免费上限 **5 次**（按 `Asia/Shanghai` 自然日重置，键为 `avatar:user:<sha256(email)[:32]>:<dayKey>`，超限返回 `429 DAILY_MODEL_AVATAR_LIMIT_REACHED`）。
    - 全局共享 `DAILY_LIVE_TRYON_CAP` 保护上限（键为 `tryon:global:volcengine:<dayKey>`，超限返回 `429 LIVE_TRYON_DAILY_CAP_REACHED`）。
  - **回滚规则**：
    - 未进入计费不确定阶段时（缺 Key、HTTP `401`/`403`/`429`/其他非 2xx、请求发出前的网络错误），`finally` 自动回滚本次预扣的全局与单用户日额度槽位。
    - 一旦上游返回 HTTP `200`（随后 JSON 解析或结果图拉取失败）或请求发生超时中止（`AbortError`），标记为 `billingUncertain = true`，**保守保留**已扣槽位防止重复刷费。
- **成功 `200`**（`Cache-Control: no-store, max-age=0`）：
  ```json
  {
    "ok": true,
    "modelImageDataUrl": "data:image/svg+xml;base64,... | data:image/png;base64,...",
    "provider": "mock | volcengine",
    "model": "fitcheck-mock-avatar-v1 | doubao-seedream-5-0-pro-260628",
    "usedByok": false,
    "elapsedMs": 0
  }
  ```
- **错误码清单**：
  - `400`：`UNEXPECTED_FIELD`、`INVALID_BYOK_KEY`、`INVALID_IMAGE_DATA`、`INVALID_DATA_URL`、`UNSUPPORTED_IMAGE_MIME`、`CORRUPT_BASE64`、`IMAGE_TOO_SMALL`、`INVALID_IMAGE_MAGIC`、`IMAGE_MIME_MISMATCH`、`UNSAFE_IMAGE_DIMENSIONS`、`INVALID_JSON`、`INVALID_PAYLOAD`、`READ_BODY_FAILED`；
  - `401`：`UNAUTHORIZED`（未登录）、`UPSTREAM_AUTH_FAILED`（火山方舟 Key 无效或未开通 Seedream）；
  - `403`：CSRF 同源校验拒绝；
  - `410`：`MODEL_AVATAR_DISABLED`（默认关闭，需显式设置 `MODEL_AVATAR_ENABLED="true"` 才启用）；
  - `413`：`PAYLOAD_TOO_LARGE`（请求体超 10MB）、`IMAGE_TOO_LARGE`（单张图片超上限）；
  - `415`：`UNSUPPORTED_MEDIA_TYPE`；
  - `429`：`GENERATION_IN_FLIGHT`、`DAILY_MODEL_AVATAR_LIMIT_REACHED`、`LIVE_TRYON_DAILY_CAP_REACHED`、`UPSTREAM_RATE_LIMITED`；
  - `502`：`UPSTREAM_HTTP_ERROR`、`UPSTREAM_PARSE_ERROR`、`UPSTREAM_NETWORK_ERROR`；
  - `503`：`MISSING_TRYON_API_KEY`；
  - `504`：`UPSTREAM_TIMEOUT`。
