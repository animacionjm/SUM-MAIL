import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBackoffDelayMs,
  computeQuotaCooldownMs,
  formatGmailApiError,
  isGmailQuotaError,
} from './gmailRateLimit';

test('isGmailQuotaError detects 429 and 403 Total Query Cost quota errors', () => {
  assert.equal(isGmailQuotaError(429, 'Too many requests'), true);
  assert.equal(
    isGmailQuotaError(
      403,
      "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user' of service 'gmail.googleapis.com'."
    ),
    true
  );
  assert.equal(
    isGmailQuotaError(403, 'User-rate limit exceeded', 'userRateLimitExceeded'),
    true
  );
  assert.equal(isGmailQuotaError(403, 'Insufficient Permission', 'insufficientPermissions'), false);
  assert.equal(isGmailQuotaError(401, 'Invalid Credentials'), false);
});

test('formatGmailApiError maps quota and auth errors to clear Spanish messages', () => {
  const quotaMsg = formatGmailApiError(
    429,
    "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user'"
  );
  assert.match(quotaMsg, /límite temporal de consultas por minuto/i);
  assert.doesNotMatch(quotaMsg, /project_number/);

  const authMsg = formatGmailApiError(401, 'Invalid Credentials');
  assert.match(authMsg, /sesión de Gmail expiró/i);

  const genericMsg = formatGmailApiError(500, 'Backend Error');
  assert.equal(genericMsg, 'Backend Error');
});

test('computeBackoffDelayMs respects Retry-After and uses exponential backoff', () => {
  assert.equal(computeBackoffDelayMs(0, '5', 2000), 5000);
  assert.equal(computeBackoffDelayMs(0, '90', 2000), 30000);
  assert.equal(computeBackoffDelayMs(0, null, 2000), 2000);
  assert.equal(computeBackoffDelayMs(1, null, 2000), 4000);
  assert.equal(computeBackoffDelayMs(2, null, 2000), 8000);
});

test('computeQuotaCooldownMs escalates across per-minute Gmail quota windows', () => {
  assert.equal(computeQuotaCooldownMs(0, null), 10000);
  assert.equal(computeQuotaCooldownMs(1, null), 18000);
  assert.equal(computeQuotaCooldownMs(2, null), 28000);
  assert.equal(computeQuotaCooldownMs(3, null), 42000);
  assert.equal(computeQuotaCooldownMs(0, '15'), 15000);
  assert.equal(computeQuotaCooldownMs(0, '120'), 60000);
});
