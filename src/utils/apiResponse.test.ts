import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeModelCooldownMs,
  isHtmlPayload,
  isTransientModelError,
  parseApiJsonOrThrow,
  shouldRetryApiResponse,
  stripMarkdownCodeFence,
} from './apiResponse';

test('isHtmlPayload detects HTML content-type and markup bodies', () => {
  assert.equal(isHtmlPayload('{"ok":true}', 'application/json'), false);
  assert.equal(isHtmlPayload('<!doctype html><html></html>', 'text/html'), true);
  assert.equal(isHtmlPayload('  <html><head></head></html>', ''), true);
});

test('shouldRetryApiResponse flags transient 5xx proxy responses and HTML without looping on JSON errors', () => {
  assert.equal(shouldRetryApiResponse(200, '<html>login</html>', 'text/html'), true);
  assert.equal(shouldRetryApiResponse(503, 'Service Unavailable', 'text/plain'), true);
  assert.equal(shouldRetryApiResponse(503, '{"error":"high demand"}', 'application/json'), false);
  assert.equal(shouldRetryApiResponse(200, '{"results":[]}', 'application/json'), false);
  assert.equal(shouldRetryApiResponse(429, '{"error":"quota"}', 'application/json'), false);
});

test('isTransientModelError detects 503 high demand, 429 quota, and timeouts for model fallback', () => {
  assert.equal(isTransientModelError({ status: 503, message: 'high demand' }), true);
  assert.equal(
    isTransientModelError(new Error('This model is currently experiencing high demand.')),
    true
  );
  assert.equal(isTransientModelError({ status: 429, message: 'RESOURCE_EXHAUSTED' }), true);
  assert.equal(isTransientModelError(new Error('Model timeout after 20000ms')), true);
  assert.equal(isTransientModelError({ status: 400, message: 'Invalid API key' }), false);
});

test('computeModelCooldownMs respects retryDelay and distinguishes 429 quota vs 503 transient spikes', () => {
  assert.equal(
    computeModelCooldownMs({
      status: 429,
      message: '{"error":{"details":[{"retryDelay":"3600s"}]}}',
    }),
    3_600_000
  );
  assert.equal(
    computeModelCooldownMs({ status: 429, message: 'RESOURCE_EXHAUSTED' }),
    3_600_000
  );
  assert.equal(
    computeModelCooldownMs({ status: 503, message: 'high demand' }),
    120_000
  );
});

test('stripMarkdownCodeFence removes optional json fences cleanly', () => {
  assert.equal(stripMarkdownCodeFence('```json\n{"a":1}\n```'), '{"a":1}');
  assert.equal(stripMarkdownCodeFence('{"a":1}'), '{"a":1}');
});

test('parseApiJsonOrThrow parses valid JSON and throws actionable message on HTML', () => {
  assert.deepEqual(
    parseApiJsonOrThrow<{ ok: boolean }>(200, '{"ok":true}', 'application/json'),
    { ok: true }
  );

  assert.throws(
    () => parseApiJsonOrThrow(200, '<!DOCTYPE html><html></html>', 'text/html'),
    /devolvió HTML en lugar de JSON/i
  );
});
