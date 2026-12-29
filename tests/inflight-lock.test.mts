import assert from 'node:assert/strict';
import test from 'node:test';
import { tryAcquireUserGenerationLock } from '../src/lib/inflight-lock.ts';
import {
  DEFAULT_VOLCENGINE_IMAGE_SIZE,
  resolveVolcengineImageSize,
} from '../src/lib/providers/tryon-provider.ts';

test('per-user inflight lock rejects duplicate concurrent calls, isolates users, and releases cleanly', () => {
  const leaseA = tryAcquireUserGenerationLock('tryon', 'lock-user-a', 30_000, 1_000);
  assert.ok(leaseA);

  // Same user + same scope is blocked while in flight.
  const duplicate = tryAcquireUserGenerationLock('tryon', 'lock-user-a', 30_000, 2_000);
  assert.equal(duplicate, null);

  // Different user or scope proceeds independently.
  const leaseB = tryAcquireUserGenerationLock('tryon', 'lock-user-b', 30_000, 2_000);
  const leaseOtherScope = tryAcquireUserGenerationLock('model-avatar', 'lock-user-a', 30_000, 2_000);
  assert.ok(leaseB);
  assert.ok(leaseOtherScope);

  // Releasing unlocks the user for the next request.
  leaseA.release();
  const leaseA2 = tryAcquireUserGenerationLock('tryon', 'lock-user-a', 30_000, 3_000);
  assert.ok(leaseA2);

  leaseA2.release();
  leaseB.release();
  leaseOtherScope.release();
});

test('expired inflight lock is reclaimed safely and late release does not steal newer owner lock', () => {
  const oldLease = tryAcquireUserGenerationLock('tryon', 'ttl-user', 5_000, 10_000);
  assert.ok(oldLease);

  // Before TTL expires, new request is blocked.
  assert.equal(tryAcquireUserGenerationLock('tryon', 'ttl-user', 5_000, 14_999), null);

  // After TTL expires, a new request acquires a fresh lease.
  const newLease = tryAcquireUserGenerationLock('tryon', 'ttl-user', 5_000, 15_001);
  assert.ok(newLease);

  // Late release from the expired lease MUST NOT clear the new owner's lock.
  oldLease.release();
  assert.equal(tryAcquireUserGenerationLock('tryon', 'ttl-user', 5_000, 16_000), null);

  newLease.release();
  const finalLease = tryAcquireUserGenerationLock('tryon', 'ttl-user', 5_000, 16_500);
  assert.ok(finalLease);
  finalLease.release();
});

test('resolveVolcengineImageSize applies safe allowlist and defaults to 1024x1536', () => {
  assert.equal(resolveVolcengineImageSize(''), DEFAULT_VOLCENGINE_IMAGE_SIZE);
  assert.equal(DEFAULT_VOLCENGINE_IMAGE_SIZE, '1024x1536');
  assert.equal(resolveVolcengineImageSize('1024x1024'), '1024x1024');
  assert.equal(resolveVolcengineImageSize('1536x2048'), '1536x2048');
  assert.equal(resolveVolcengineImageSize('2K'), '2K');
  assert.equal(resolveVolcengineImageSize('768x1152'), DEFAULT_VOLCENGINE_IMAGE_SIZE);
  assert.equal(resolveVolcengineImageSize('9999x9999'), DEFAULT_VOLCENGINE_IMAGE_SIZE);
  assert.equal(resolveVolcengineImageSize('invalid'), DEFAULT_VOLCENGINE_IMAGE_SIZE);
});
