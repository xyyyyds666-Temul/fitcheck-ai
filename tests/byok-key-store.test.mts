import assert from 'node:assert/strict';
import test from 'node:test';
import {
  type StorageLike,
  buildUserByokStorageKey,
  clearAllUserByokKeys,
  deleteUserByokKey,
  diagnoseTryOnError,
  diagnoseVlmError,
  getUserByokKeys,
  maskApiKey,
  saveUserByokKey,
} from '../src/lib/byok-store.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

test('maskApiKey masks middle characters safely including 9-12 char short keys', () => {
  assert.equal(maskApiKey(''), '');
  assert.equal(maskApiKey('short'), '****');
  assert.equal(maskApiKey('123456789'), '****6789');
  assert.equal(maskApiKey('123456789012'), '****9012');
  assert.equal(maskApiKey('sk-1234567890abcdef'), 'sk-1****cdef');
});

test('save, get, isolate by userId, and delete VLM vs try-on keys independently', () => {
  const storage = createMemoryStorage();

  // Save VLM key (DashScope qwen-vl-plus) and Try-On key (Volcengine) for userA
  const resVlm = saveUserByokKey('userA', 'vlm', 'dashscope', 'sk-vlm-key-11112222', storage);
  assert.equal(resVlm.ok, true);
  const resTryOn = saveUserByokKey(
    'userA',
    'tryon',
    'volcengine',
    'ark-tryon-key-33334444',
    storage,
  );
  assert.equal(resTryOn.ok, true);

  // Storage key uses fitcheck:<userId>: prefix so clearScopedWebStorage clears it on destroy
  assert.equal(buildUserByokStorageKey('userA'), 'fitcheck:userA:byok-keys');

  // Strict per-user isolation
  assert.deepEqual(getUserByokKeys('userB', storage), { vlm: null, tryon: null });

  const loadedA = getUserByokKeys('userA', storage);
  assert.equal(loadedA.vlm?.provider, 'dashscope');
  assert.equal(loadedA.tryon?.provider, 'volcengine');

  // Deleting try-on key must NOT touch VLM key
  const afterDeleteTryOn = deleteUserByokKey('userA', 'tryon', storage);
  assert.equal(afterDeleteTryOn.ok, true);
  assert.equal(afterDeleteTryOn.keys.tryon, null);
  assert.equal(afterDeleteTryOn.keys.vlm?.provider, 'dashscope');

  // Clear all removes the storage entry cleanly
  clearAllUserByokKeys('userA', storage);
  assert.deepEqual(getUserByokKeys('userA', storage), { vlm: null, tryon: null });
});

test('saveUserByokKey rejects malformed keys and mismatched provider channels', () => {
  const storage = createMemoryStorage();
  assert.equal(saveUserByokKey('u1', 'vlm', 'dashscope', 'short', storage).ok, false);
  assert.equal(saveUserByokKey('u1', 'vlm', 'dashscope', 'sk-has space 123', storage).ok, false);
  assert.equal(
    saveUserByokKey('u1', 'vlm', 'volcengine' as never, 'ark-valid-key-1234', storage).ok,
    false,
  );
  assert.equal(
    saveUserByokKey('u1', 'tryon', 'zhipu' as never, 'zhipu-valid-key-1234', storage).ok,
    false,
  );
  // Alibaba Cloud DashScope aitryon-plus is removed from selectable try-on BYOK options.
  assert.equal(
    saveUserByokKey('u1', 'tryon', 'dashscope' as never, 'sk-valid-key-123456', storage).ok,
    false,
  );
  // Legacy dashscope try-on entries in localStorage are ignored on read.
  storage.setItem(
    buildUserByokStorageKey('legacy'),
    JSON.stringify({
      tryon: { provider: 'dashscope', apiKey: 'sk-legacy-12345678', updatedAt: '2026-12-28T00:00:00Z' },
    }),
  );
  assert.equal(getUserByokKeys('legacy', storage).tryon, null);
});

test('diagnoseTryOnError maps key failure codes and HTTP statuses distinctly', () => {
  assert.match(
    diagnoseTryOnError('UNSUPPORTED_SLOT_FOR_PROVIDER')?.reason ?? '',
    /上装\+外套/,
  );
  assert.match(
    diagnoseTryOnError('MISSING_TRYON_API_KEY')?.reason ?? '',
    /TRYON_VOLCENGINE_API_KEY/,
  );
  assert.match(
    diagnoseTryOnError('LIVE_TRYON_DAILY_CAP_REACHED', 429)?.title ?? '',
    /保护上限/,
  );
  assert.match(diagnoseTryOnError('UPSTREAM_RATE_LIMITED', 429)?.title ?? '', /余额不足/);
  assert.match(diagnoseTryOnError('UNAUTHORIZED', 401)?.title ?? '', /Key 无效/);
  assert.match(diagnoseTryOnError(402)?.title ?? '', /免费 3 次/);
  assert.match(diagnoseTryOnError('INTERNAL_ERROR', 500)?.title ?? '', /上游接口异常/);
  assert.match(diagnoseTryOnError('SOME_NEW_ERROR', 502)?.title ?? '', /上游接口异常/);

  // Upstream safety-block diagnosis
  const safetyDiag = diagnoseTryOnError(
    'UPSTREAM_BAD_REQUEST',
    502,
    '火山方舟触发内容/实人安全审核拦截（InputImageSensitiveContentDetected.PrivacyInformation）',
  );
  assert.equal(safetyDiag?.code, '400 / UPSTREAM_SAFETY_BLOCKED');
  assert.match(safetyDiag?.title ?? '', /安全审核/);

  // Upstream bad-request parameter diagnosis
  const paramDiag = diagnoseTryOnError(
    'UPSTREAM_BAD_REQUEST',
    502,
    '火山方舟拒绝了本次请求参数（HTTP 400，InvalidParameter / param: size）',
  );
  assert.equal(paramDiag?.code, '400 / UPSTREAM_BAD_REQUEST');
  assert.match(paramDiag?.reason ?? '', /错误码/);

  // Provider-neutral / DashScope routing + billing-uncertain wording
  const dsSafety = diagnoseTryOnError(
    'UPSTREAM_BAD_REQUEST',
    502,
    '阿里云百炼任务查询触发内容/实人安全审核拦截（DataInspectionFailed）：sensitive（计费状态不确定，已保守保留当日额度计数）。',
  );
  assert.equal(dsSafety?.code, '400 / UPSTREAM_SAFETY_BLOCKED');
  assert.match(dsSafety?.title ?? '', /阿里云百炼/);
  assert.match(dsSafety?.fix ?? '', /保守保留/);

  // Copyright / PolicyViolation dedicated diagnosis
  const copyrightDiag = diagnoseTryOnError(
    'UPSTREAM_BAD_REQUEST',
    502,
    '火山方舟触发版权或品牌标识审核拦截（OutputImageSensitiveContentDetected.PolicyViolation）：copyright restrictions',
  );
  assert.equal(copyrightDiag?.code, '400 / UPSTREAM_COPYRIGHT_BLOCKED');
  assert.match(copyrightDiag?.title ?? '', /火山方舟.*版权或品牌标识审核/);
  assert.match(copyrightDiag?.reason ?? '', /Logo|水印/);
});

test('diagnoseVlmError routes VLM-specific errors to VLM key guidance', () => {
  assert.match(diagnoseVlmError('MISSING_VLM_API_KEY', 503)?.title ?? '', /识衣 Key 未配置/);
  assert.match(
    diagnoseVlmError('LIVE_VLM_DAILY_CAP_REACHED', 429)?.fix ?? '',
    /第 1 栏填入个人识衣 Key/,
  );
  assert.match(
    diagnoseVlmError('LIVE_VLM_REFRESH_COOLDOWN', 429)?.title ?? '',
    /识衣请求过于频繁/,
  );
});
