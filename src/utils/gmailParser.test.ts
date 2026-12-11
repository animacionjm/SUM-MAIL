import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeBase64Url,
  extractPlainTextFromPayload,
  getHeaderValue,
} from './gmailParser';

function encodeBase64Url(text: string): string {
  return Buffer.from(text, 'utf-8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

test('decodeBase64Url decodes UTF-8 Spanish characters accurately', () => {
  const sample = 'Confirmación de envío — Facturación #12';
  const encoded = encodeBase64Url(sample);
  assert.equal(decodeBase64Url(encoded), sample);
});

test('getHeaderValue finds headers case-insensitively', () => {
  const headers = [
    { name: 'From', value: 'Ana <ana@empresa.mx>' },
    { name: 'Subject', value: 'Avance semanal' },
  ];
  assert.equal(getHeaderValue(headers, 'from'), 'Ana <ana@empresa.mx>');
  assert.equal(getHeaderValue(headers, 'SUBJECT'), 'Avance semanal');
  assert.equal(getHeaderValue(headers, 'Date'), '');
});

test('extractPlainTextFromPayload prefers text/plain over text/html in multipart payloads', () => {
  const payload = {
    mimeType: 'multipart/alternative',
    parts: [
      {
        mimeType: 'text/plain',
        body: { data: encodeBase64Url('Texto plano limpio') },
      },
      {
        mimeType: 'text/html',
        body: { data: encodeBase64Url('<p>Texto HTML</p>') },
      },
    ],
  };
  assert.equal(extractPlainTextFromPayload(payload), 'Texto plano limpio');
});

test('extractPlainTextFromPayload strips HTML tags when only text/html exists', () => {
  const payload = {
    mimeType: 'multipart/alternative',
    parts: [
      {
        mimeType: 'text/html',
        body: {
          data: encodeBase64Url(
            '<html><style>body{color:red}</style><body><h1>Oferta</h1><p>50% descuento</p></body></html>'
          ),
        },
      },
    ],
  };
  assert.equal(extractPlainTextFromPayload(payload), 'Oferta 50% descuento');
});
