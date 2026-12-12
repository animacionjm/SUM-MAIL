import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildImapAuthCandidates,
  chunkArray,
  classifyImapError,
  inferImapProviderFromEmail,
  isImapAuthError,
  isMicrosoftOAuthOnlyHost,
  parseImapHostInput,
} from './imapHelpers.ts';

test('parseImapHostInput trims schemes, paths, and embedded ports cleanly', () => {
  assert.deepEqual(parseImapHostInput('  imaps://IMAP.MAIL.YAHOO.COM:993/ ', 143), {
    host: 'imap.mail.yahoo.com',
    port: 993,
  });
  assert.deepEqual(parseImapHostInput('imap://mail.empresa.com', 993), {
    host: 'mail.empresa.com',
    port: 143,
  });
  assert.deepEqual(parseImapHostInput('mail.empresa.com:143', 993), {
    host: 'mail.empresa.com',
    port: 143,
  });
  assert.deepEqual(parseImapHostInput('imap.zoho.com.mx.', 993), {
    host: 'imap.zoho.com.mx',
    port: 993,
  });
});

test('inferImapProviderFromEmail detects major providers and regional Zoho domains', () => {
  assert.equal(inferImapProviderFromEmail('ana@yahoo.com.mx')?.host, 'imap.mail.yahoo.com');
  assert.equal(inferImapProviderFromEmail('carlos@icloud.com')?.host, 'imap.mail.me.com');
  assert.equal(inferImapProviderFromEmail('equipo@zoho.com.mx')?.host, 'imap.zoho.com.mx');
  assert.equal(inferImapProviderFromEmail('sales@zoho.eu')?.host, 'imap.zoho.eu');
  assert.equal(inferImapProviderFromEmail('dev@fastmail.com')?.host, 'imap.fastmail.com');
  assert.equal(inferImapProviderFromEmail('user@gmx.es')?.host, 'imap.gmx.com');
  assert.equal(inferImapProviderFromEmail('user@gmail.com')?.isGmail, true);
  assert.equal(inferImapProviderFromEmail('user@hotmail.com')?.isMicrosoftOAuthOnly, true);
  assert.equal(inferImapProviderFromEmail('user@outlook.es')?.isMicrosoftOAuthOnly, true);
  assert.equal(inferImapProviderFromEmail('contacto@miempresa.com'), null);
});

test('buildImapAuthCandidates supports custom usernames and space-separated app passwords without stripping hyphens', () => {
  const yahoo = buildImapAuthCandidates({
    email: 'ana@yahoo.com',
    password: 'abcd efgh ijkl mnop',
  });
  assert.deepEqual(yahoo, [
    { user: 'ana@yahoo.com', pass: 'abcd efgh ijkl mnop' },
    { user: 'ana@yahoo.com', pass: 'abcdefghijklmnop' },
  ]);

  const icloud = buildImapAuthCandidates({
    email: 'ana@icloud.com',
    password: 'abcd-efgh-ijkl-mnop',
  });
  assert.deepEqual(icloud, [{ user: 'ana@icloud.com', pass: 'abcd-efgh-ijkl-mnop' }]);

  const custom = buildImapAuthCandidates({
    email: 'ventas@empresa.com',
    username: 'ventas_imap',
    password: 'secret',
  });
  assert.deepEqual(custom, [{ user: 'ventas_imap', pass: 'secret' }]);
});

test('classifyImapError distinguishes Microsoft LOGINDISABLED, TLS errors, DNS errors, timeouts, and provider auth failures', () => {
  assert.equal(isMicrosoftOAuthOnlyHost('outlook.office365.com'), true);
  assert.equal(isMicrosoftOAuthOnlyHost('imap.mail.yahoo.com'), false);

  const msDisabled = classifyImapError(
    { message: 'Login is disabled', authenticationFailed: true },
    'outlook.office365.com'
  );
  assert.equal(msDisabled.status, 400);
  assert.equal(msDisabled.code, 'LOGIN_DISABLED');
  assert.equal(isImapAuthError({ message: 'Login is disabled', authenticationFailed: true }), false);

  const yahooAuth = classifyImapError(
    { authenticationFailed: true, responseText: 'AUTHENTICATE Invalid credentials' },
    'imap.mail.yahoo.com'
  );
  assert.equal(yahooAuth.status, 401);
  assert.match(yahooAuth.message, /Yahoo/i);

  const zohoAuth = classifyImapError(
    { authenticationFailed: true, responseText: 'Invalid credentials(Failure)' },
    'imap.zoho.com'
  );
  assert.equal(zohoAuth.status, 401);
  assert.match(zohoAuth.message, /imap\.zoho\.com\.mx/i);

  const tlsCert = classifyImapError({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' }, 'mail.empresa.com');
  assert.equal(tlsCert.status, 502);
  assert.equal(tlsCert.code, 'TLS_CERT_ERROR');

  const tlsMismatch = classifyImapError({ message: 'ssl routines:wrong version number' }, 'mail.empresa.com');
  assert.equal(tlsMismatch.status, 502);
  assert.equal(tlsMismatch.code, 'TLS_MISMATCH');

  const dnsErr = classifyImapError({ code: 'ENOTFOUND' }, 'imap.noexiste.invalid');
  assert.equal(dnsErr.status, 502);
  assert.equal(dnsErr.code, 'HOST_NOT_FOUND');

  const timeoutErr = classifyImapError({ code: 'ETIMEDOUT' }, 'mail.empresa.com');
  assert.equal(timeoutErr.status, 504);
  assert.equal(timeoutErr.code, 'CONNECTION_TIMEOUT');
});

test('chunkArray splits UID lists into bounded batches', () => {
  assert.deepEqual(chunkArray([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunkArray([], 20), []);
});
