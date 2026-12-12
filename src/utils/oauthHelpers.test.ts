import test from 'node:test';
import assert from 'node:assert/strict';
import {
  consumeOAuthState,
  createOAuthState,
  getBrowserSession,
  getOrCreateBrowserSession,
  isAllowedRequestOrigin,
  parseCookieHeader,
  renderOAuthCallbackHtml,
  serializePublicSessionAccounts,
} from '../../server/oauthHelpers.ts';

test('parseCookieHeader decodes multiple cookie pairs safely', () => {
  const parsed = parseCookieHeader('foo=bar; sum_mail_session=abc%2B123; empty=');
  assert.equal(parsed.foo, 'bar');
  assert.equal(parsed.sum_mail_session, 'abc+123');
  assert.equal(parsed.empty, '');
  assert.deepEqual(parseCookieHeader(undefined), {});
});

test('createOAuthState and consumeOAuthState enforce browser-bound single-use state and return PKCE verifier', () => {
  const { state, nonce, codeVerifier, codeChallenge } = createOAuthState();
  assert.ok(codeVerifier.length >= 32);
  assert.ok(codeChallenge.length >= 32);
  assert.notEqual(codeVerifier, codeChallenge);

  // Wrong nonce invalidates and consumes state
  const bad = createOAuthState();
  assert.equal(consumeOAuthState(bad.state, 'wrong-nonce').valid, false);
  assert.equal(consumeOAuthState(bad.state, bad.nonce).valid, false);

  // Matching nonce succeeds once, replay fails
  const ok = consumeOAuthState(state, nonce);
  assert.equal(ok.valid, true);
  assert.equal(ok.codeVerifier, codeVerifier);
  assert.equal(consumeOAuthState(state, nonce).valid, false);
});

test('browser session vault stores IMAP and Microsoft accounts and strips secrets on serialization', () => {
  const { vault, created } = getOrCreateBrowserSession(undefined);
  assert.equal(created, true);

  vault.imapAccounts.set('imap:ana@yahoo.com', {
    id: 'imap:ana@yahoo.com',
    sessionId: 'tok-1',
    email: 'ana@yahoo.com',
    username: 'ana@yahoo.com',
    password: 'super-secret-password',
    host: 'imap.mail.yahoo.com',
    port: 993,
    secure: true,
    label: 'Yahoo Mail (IMAP)',
    connectedAt: '2026-12-11T00:00:00.000Z',
  });
  vault.microsoftAccounts.set('microsoft:luis@outlook.com', {
    id: 'microsoft:luis@outlook.com',
    email: 'luis@outlook.com',
    label: 'Outlook / Microsoft',
    accessToken: 'secret-access',
    refreshToken: 'secret-refresh',
    expiresAt: Date.now() + 3600_000,
    connectedAt: '2026-12-11T00:00:00.000Z',
  });

  const fetched = getBrowserSession(vault.id);
  assert.ok(fetched);
  const serialized = JSON.stringify(serializePublicSessionAccounts(fetched));
  assert.equal(serialized.includes('super-secret-password'), false);
  assert.equal(serialized.includes('secret-access'), false);
  assert.equal(serialized.includes('secret-refresh'), false);
  assert.equal(serialized.includes('ana@yahoo.com'), true);
  assert.equal(serialized.includes('luis@outlook.com'), true);
});

test('isAllowedRequestOrigin rejects missing and cross-site origins', () => {
  assert.equal(isAllowedRequestOrigin(undefined, 'ais-dev.run.app'), false);
  assert.equal(isAllowedRequestOrigin('https://evil.example.com', 'ais-dev.run.app'), false);
  const prevAppUrl = process.env['APP_URL'];
  process.env['APP_URL'] = 'https://app.example.run.app';
  try {
    assert.equal(isAllowedRequestOrigin('https://app.example.run.app', 'app.example.run.app'), true);
    assert.equal(isAllowedRequestOrigin('http://localhost:3000', 'app.example.run.app'), false);
  } finally {
    if (prevAppUrl === undefined) delete process.env['APP_URL'];
    else process.env['APP_URL'] = prevAppUrl;
  }
});

test('renderOAuthCallbackHtml escapes script tags and posts strictly to window.location.origin', () => {
  const html = renderOAuthCallbackHtml(false, '</script><script>alert(1)</script>');
  assert.equal(html.includes('</script><script>alert(1)'), false);
  assert.equal(html.includes('window.location.origin'), true);
});
