import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isHtmlPayload,
  parseApiJsonOrThrow,
  shouldRetryApiResponse,
  stripMarkdownCodeFence,
} from './apiResponse';

test('isHtmlPayload detects HTML content-type and markup bodies', () => {
  assert.equal(isHtmlPayload('{"ok":true}', 'application/json'), false);
  assert.equal(isHtmlPayload('<!doctype html><html></html>', 'text/html'), true);
  assert.equal(isHtmlPayload('  <html><head></head></html>', ''), true);
});

test('shouldRetryApiResponse flags transient 5xx and HTML proxy responses', () => {
  assert.equal(shouldRetryApiResponse(200, '<html>login</html>', 'text/html'), true);
  assert.equal(shouldRetryApiResponse(503, 'Service Unavailable', 'text/plain'), true);
  assert.equal(shouldRetryApiResponse(200, '{"results":[]}', 'application/json'), false);
  assert.equal(shouldRetryApiResponse(429, '{"error":"quota"}', 'application/json'), false);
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
