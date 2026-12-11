import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyDestination,
  extractInspectableUrls,
  extractSafeHtmlTitle,
  getRegistrableDomain,
  isPrivateOrReservedIp,
  isTrustedRedirectInfrastructure,
  validateExternalHttpUrl,
  validateImapHostname,
} from './linkSecurity.ts';

test('isPrivateOrReservedIp blocks loopback, private ranges, cloud metadata, and IPv6 local', () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('172.16.4.2'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.10'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('fe80::1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);
  assert.equal(isPrivateOrReservedIp('142.250.72.14'), false);
});

test('validateExternalHttpUrl blocks localhost, non-http schemes, and embedded credentials', () => {
  assert.equal(validateExternalHttpUrl('http://localhost:3000/api').valid, false);
  assert.equal(validateExternalHttpUrl('file:///etc/passwd').valid, false);
  assert.equal(validateExternalHttpUrl('javascript:alert(1)').valid, false);
  assert.equal(validateExternalHttpUrl('https://user:pass@banco.com/login').valid, false);
  assert.equal(validateExternalHttpUrl('https://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(validateExternalHttpUrl('https://www.bbva.mx/seguridad').valid, true);
});

test('validateImapHostname enforces SSRF protections and standard IMAP ports', () => {
  assert.equal(validateImapHostname('localhost', 993).valid, false);
  assert.equal(validateImapHostname('127.0.0.1', 993).valid, false);
  assert.equal(validateImapHostname('169.254.169.254', 993).valid, false);
  assert.equal(validateImapHostname('192.168.1.20', 993).valid, false);
  assert.equal(validateImapHostname('mail.internal', 993).valid, false);
  assert.equal(validateImapHostname('outlook.office365.com', 22).valid, false);
  assert.equal(validateImapHostname('outlook.office365.com', 993).valid, true);
  assert.equal(validateImapHostname('imap.mail.yahoo.com', 993).valid, true);
  assert.equal(validateImapHostname('imap.zoho.com', 143).valid, true);
});

test('extractInspectableUrls pulls unique non-asset URLs from HTML and plain text', () => {
  const html = `
    <a href="https://click.bbva.com.mx/track?id=1">Ver</a>
    <img src="https://cdn.bbva.com.mx/logo.png" />
    <a href="javascript:void(0)">Ignore</a>
  `;
  const plain = 'Visita https://bit.ly/demo-link. o https://click.bbva.com.mx/track?id=1';
  const urls = extractInspectableUrls(plain, html, 4);
  assert.deepEqual(urls, [
    'https://click.bbva.com.mx/track?id=1',
    'https://bit.ly/demo-link',
  ]);
});

test('getRegistrableDomain handles multi-part TLDs like .com.mx', () => {
  assert.equal(getRegistrableDomain('click.bbva.com.mx'), 'bbva.com.mx');
  assert.equal(getRegistrableDomain('www.bbva.com.mx'), 'bbva.com.mx');
  assert.equal(getRegistrableDomain('mail.stripe.com'), 'stripe.com');
});

test('extractSafeHtmlTitle extracts and cleans HTML page titles', () => {
  assert.equal(
    extractSafeHtmlTitle('<html><head><title>BBVA &amp; Banca en Línea</title></head></html>'),
    'BBVA & Banca en Línea'
  );
});

test('classifyDestination reduces false positives for ESP trackers and clean corporate redirects', () => {
  const safe = classifyDestination({
    originalHost: 'click.bbva.com.mx',
    finalHost: 'www.bbva.com.mx',
    senderDomain: 'bbva.com.mx',
    redirectCount: 2,
    reachable: true,
  });
  assert.equal(safe.verdict, 'coincide_remitente');
  assert.equal(safe.matchesSenderDomain, true);

  assert.equal(isTrustedRedirectInfrastructure('u12345.ct.sendgrid.net'), true);
  const espTracking = classifyDestination({
    originalHost: 'u12345.ct.sendgrid.net',
    finalHost: 'portal.aeromexico.com',
    senderDomain: 'aeromexico.com',
    redirectCount: 1,
    reachable: true,
  });
  assert.equal(espTracking.verdict, 'coincide_remitente');

  const espExternal = classifyDestination({
    originalHost: 'links.list-manage.com',
    finalHost: 'ticketmaster.com.mx',
    senderDomain: 'eventos.com.mx',
    redirectCount: 2,
    reachable: true,
  });
  assert.equal(espExternal.verdict, 'externo');

  const phish = classifyDestination({
    originalHost: 'bit.ly',
    finalHost: 'verificacion-segura.xyz',
    senderDomain: 'bbva.com.mx',
    redirectCount: 2,
    reachable: true,
  });
  assert.equal(phish.verdict, 'sospechoso');
  assert.equal(phish.matchesSenderDomain, false);
});
