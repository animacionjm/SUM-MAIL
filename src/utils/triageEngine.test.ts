import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProposedAction,
  estaEnListaBlanca,
  estaEnListaNegra,
  extractEmailAddress,
  formatMexicanDateTime,
  formatSummaryMarkdown,
  getActionFilterBucket,
  getAnalysisBatchConfig,
  getThreadFilterBucket,
  hasTargetLabel,
  LABEL_NAME,
  registerPhishingBlacklistEntries,
  selectEligibleThreads,
  selectLoadedThreadsForBatch,
  shouldAutoUncheckPhishing,
  sortByReceivedDate,
  summarizeUnreadBacklog,
  truncatePlainBody,
  validateWhitelistPattern,
} from './triageEngine';
import type {
  BlacklistEntry,
  EmailThread,
  ProposedTriageAction,
  WhitelistEntry,
} from '../types/mail';

const sampleWhitelist: WhitelistEntry[] = [
  { id: 'w1', pattern: 'facturacion@stripe.com', note: 'Facturas', addedAt: '2026-12-10' },
  { id: 'w2', pattern: '@estudio-sur.mx', note: 'Equipo', addedAt: '2026-12-10' },
  { id: 'w3', pattern: 'bbva.mx', note: 'Banco', addedAt: '2026-12-10' },
];

const sampleBlacklist: BlacklistEntry[] = [
  {
    id: 'b1',
    pattern: 'alerta@banca-falsa.xyz',
    reason: 'Suplantación bancaria',
    addedAt: '2026-12-10',
    source: 'auto',
    hits: 1,
  },
  {
    id: 'b2',
    pattern: '@envios-fraude.top',
    reason: 'Cobro fraudulento de aduana',
    addedAt: '2026-12-10',
    source: 'manual',
    hits: 0,
  },
];

function makeThread(overrides: Partial<EmailThread> = {}): EmailThread {
  return {
    id: 'm1',
    threadId: 't1',
    from: 'Ana Torres <ana@cliente.mx>',
    subject: 'Propuesta Q1',
    snippet: 'Adjunto propuesta...',
    plainBody: 'Hola equipo, les comparto la propuesta revisada para el Q1.',
    receivedAt: '10 dic 2026, 09:15',
    receivedTimestamp: 1765358100000,
    isUnread: true,
    labels: ['INBOX', 'UNREAD'],
    permalink: 'https://mail.google.com/mail/u/0/#inbox/t1',
    status: 'pending',
    ...overrides,
  };
}

test('extractEmailAddress parses display name and bare address', () => {
  assert.equal(extractEmailAddress('Stripe <Facturacion@Stripe.COM>'), 'facturacion@stripe.com');
  assert.equal(extractEmailAddress('soporte@dominio.mx'), 'soporte@dominio.mx');
});

test('estaEnListaBlanca matches exact email, @domain, and prevents partial domain spoofing', () => {
  assert.equal(estaEnListaBlanca('Stripe <facturacion@stripe.com>', sampleWhitelist), true);
  assert.equal(estaEnListaBlanca('Carlos <carlos@estudio-sur.mx>', sampleWhitelist), true);
  assert.equal(estaEnListaBlanca('Alertas <notificaciones@bbva.mx>', sampleWhitelist), true);
  assert.equal(estaEnListaBlanca('Phish <avisos@fake-bbva.mx>', sampleWhitelist), false);
  assert.equal(estaEnListaBlanca('Otro <ventas@stripe.com>', sampleWhitelist), false);
});

test('estaEnListaNegra detects exact phishing sender and blacklisted domain', () => {
  assert.equal(estaEnListaNegra('Soporte <alerta@banca-falsa.xyz>', sampleBlacklist), true);
  assert.equal(estaEnListaNegra('Paquetes <rastreo@envios-fraude.top>', sampleBlacklist), true);
  assert.equal(estaEnListaNegra('Real <hola@estafeta.com>', sampleBlacklist), false);
});

test('validateWhitelistPattern validates and normalizes patterns', () => {
  assert.deepEqual(validateWhitelistPattern('  Usuario@Empresa.MX '), {
    valid: true,
    normalized: 'usuario@empresa.mx',
  });
  assert.deepEqual(validateWhitelistPattern('empresa.com'), {
    valid: true,
    normalized: '@empresa.com',
  });
  assert.equal(validateWhitelistPattern('').valid, false);
  assert.equal(validateWhitelistPattern('texto invalido').valid, false);
});

test('hasTargetLabel and selectEligibleThreads respect IA-Resumidos and limit 100', () => {
  const labeled = makeThread({ threadId: 't-labeled', labels: ['INBOX', LABEL_NAME] });
  const read = makeThread({ threadId: 't-read', isUnread: false });
  const eligible = Array.from({ length: 105 }, (_, idx) =>
    makeThread({ threadId: `t-${idx}` })
  );

  assert.equal(hasTargetLabel(labeled.labels), true);
  assert.equal(hasTargetLabel(['INBOX']), false);

  const selected = selectEligibleThreads([labeled, read, ...eligible]);
  assert.equal(selected.length, 100);
  assert.equal(selected[0].threadId, 't-0');

  const allSelected = selectEligibleThreads([labeled, read, ...eligible], LABEL_NAME, Infinity);
  assert.equal(allSelected.length, 105);
});

test('selectLoadedThreadsForBatch returns only loaded pending threads and accurate eligible count', () => {
  const loaded = [
    makeThread({ threadId: 't-pending-1', status: 'pending', isUnread: true, labels: ['INBOX', 'UNREAD'] }),
    makeThread({ threadId: 't-pending-2', status: 'pending', isUnread: true, labels: ['INBOX', 'UNREAD'] }),
    makeThread({ threadId: 't-already-labeled', status: 'pending', isUnread: true, labels: ['INBOX', 'UNREAD', LABEL_NAME] }),
    makeThread({ threadId: 't-read', status: 'pending', isUnread: false, labels: ['INBOX'] }),
    makeThread({ threadId: 't-done', status: 'labeled', isUnread: false, labels: ['INBOX', LABEL_NAME] }),
    makeThread({ threadId: 't-trashed', status: 'trashed', isUnread: true, labels: ['TRASH'] }),
  ];

  const batch = selectLoadedThreadsForBatch(loaded, LABEL_NAME);
  assert.equal(batch.pendingThreads.length, 4);
  assert.equal(batch.eligibleCount, 2);
});

test('getAnalysisBatchConfig keeps chunk sizes responsive across small and large batches', () => {
  assert.deepEqual(getAnalysisBatchConfig(8), {
    chunkSize: 6,
    bodyLimit: 1800,
    concurrency: 2,
    wavePauseMs: 0,
  });
  assert.deepEqual(getAnalysisBatchConfig(30), {
    chunkSize: 8,
    bodyLimit: 1200,
    concurrency: 2,
    wavePauseMs: 200,
  });
  assert.deepEqual(getAnalysisBatchConfig(100), {
    chunkSize: 10,
    bodyLimit: 900,
    concurrency: 2,
    wavePauseMs: 300,
  });
});

test('truncatePlainBody truncates body to 3000 characters', () => {
  const longText = 'a'.repeat(3500);
  assert.equal(truncatePlainBody(longText).length, 3000);
});

test('formatMexicanDateTime includes full date and time and sortByReceivedDate orders newest/oldest', () => {
  const dt = new Date(2026, 11, 10, 14, 5, 0);
  assert.equal(formatMexicanDateTime(dt), '10 dic 2026, 14:05');

  const older = makeThread({ threadId: 'old', receivedTimestamp: 1000 });
  const newer = makeThread({ threadId: 'new', receivedTimestamp: 5000 });
  assert.deepEqual(
    sortByReceivedDate([older, newer], 'newest').map((t) => t.threadId),
    ['new', 'old']
  );
  assert.deepEqual(
    sortByReceivedDate([newer, older], 'oldest').map((t) => t.threadId),
    ['old', 'new']
  );
});

test('getThreadFilterBucket and getActionFilterBucket separate phishing, spam, relevante, and pendiente', () => {
  assert.equal(getThreadFilterBucket(makeThread({ triageCategory: 'PHISHING' })), 'phishing');
  assert.equal(getThreadFilterBucket(makeThread({ status: 'trashed' })), 'phishing');
  assert.equal(getThreadFilterBucket(makeThread({ triageCategory: 'PROMOCION' })), 'spam');
  assert.equal(getThreadFilterBucket(makeThread({ status: 'spam' })), 'spam');
  assert.equal(getThreadFilterBucket(makeThread({ triageCategory: 'IMPORTANTE' })), 'relevante');
  assert.equal(getThreadFilterBucket(makeThread({ triageCategory: 'INFORMATIVO' })), 'relevante');
  assert.equal(getThreadFilterBucket(makeThread({ status: 'pending' })), 'pendiente');

  const action = buildProposedAction(
    makeThread(),
    { categoria: 'PROMOCION', resumen: 'Promo', nivelRiesgo: 'bajo', razon: 'Marketing' },
    false
  );
  assert.equal(getActionFilterBucket(action), 'spam');
});

test('shouldAutoUncheckPhishing flags non-blacklisted TRASH actions whose verified links match sender domain', () => {
  const baseAction: ProposedTriageAction = {
    threadId: 't-fp',
    from: 'Notificaciones <avisos@bbva.mx>',
    subject: 'Alerta de movimiento',
    permalink: 'https://mail.google.com',
    action: 'TRASH',
    logTag: 'ELIMINADO - PHISHING',
    categoria: 'PHISHING',
    nivelRiesgo: 'alto',
    razon: 'Menciona alerta urgente bancaria',
    resumen: 'Movimiento en cuenta.',
    isWhitelisted: false,
    isBlacklisted: false,
    selected: true,
    linkInspections: [
      {
        originalUrl: 'https://click.bbva.mx/alerta',
        originalHost: 'click.bbva.mx',
        finalUrl: 'https://www.bbva.mx/seguridad',
        finalHost: 'www.bbva.mx',
        redirectCount: 1,
        redirectHosts: ['www.bbva.mx'],
        statusCode: 200,
        pageTitle: 'BBVA México',
        matchesSenderDomain: true,
        verdict: 'coincide_remitente',
        note: 'Redirige al dominio oficial.',
      },
    ],
  };

  assert.equal(shouldAutoUncheckPhishing(baseAction), true);
  assert.equal(shouldAutoUncheckPhishing({ ...baseAction, isBlacklisted: true }), false);
  assert.equal(
    shouldAutoUncheckPhishing({
      ...baseAction,
      linkInspections: [
        {
          ...baseAction.linkInspections![0],
          matchesSenderDomain: false,
          verdict: 'sospechoso',
        },
      ],
    }),
    false
  );
});

test('buildProposedAction maps skipped, blacklist, whitelist, phishing, promotion, and summary branches', () => {
  const labeledThread = makeThread({ labels: ['INBOX', LABEL_NAME] });
  assert.equal(buildProposedAction(labeledThread, null, false).action, 'SKIP');
  assert.equal(buildProposedAction(labeledThread, null, false).logTag, 'OMITIDO - YA ETIQUETADO');

  const blackThread = makeThread({ from: 'Alerta <alerta@banca-falsa.xyz>' });
  const blackAction = buildProposedAction(blackThread, null, false, LABEL_NAME, true);
  assert.equal(blackAction.action, 'TRASH');
  assert.equal(blackAction.logTag, 'LISTA NEGRA');
  assert.equal(blackAction.isBlacklisted, true);

  const whiteThread = makeThread({ from: 'Stripe <facturacion@stripe.com>', subject: 'Recibo #402' });
  const whiteAction = buildProposedAction(whiteThread, null, true);
  assert.equal(whiteAction.action, 'LABEL_AND_SUMMARIZE');
  assert.equal(whiteAction.logTag, 'LISTA BLANCA');
  assert.match(whiteAction.resumen, /Recibo #402/);

  const phishAction = buildProposedAction(
    makeThread(),
    { categoria: 'PHISHING', resumen: 'Suplantación bancaria.', nivelRiesgo: 'alto', razon: 'Dominio sospechoso' },
    false
  );
  assert.equal(phishAction.action, 'TRASH');
  assert.equal(phishAction.logTag, 'ELIMINADO - PHISHING');

  const promoAction = buildProposedAction(
    makeThread(),
    { categoria: 'PROMOCION', resumen: 'Oferta comercial.', nivelRiesgo: 'bajo', razon: 'Boletín de descuentos' },
    false
  );
  assert.equal(promoAction.action, 'SPAM');
  assert.equal(promoAction.logTag, 'SPAM - PROMOCIÓN');

  const summaryAction = buildProposedAction(
    makeThread(),
    { categoria: 'IMPORTANTE', resumen: 'Requiere revisión de presupuesto.', nivelRiesgo: 'bajo', razon: 'Correo de cliente' },
    false
  );
  assert.equal(summaryAction.action, 'LABEL_AND_SUMMARIZE');
  assert.equal(summaryAction.logTag, 'GUARDADO PARA RESUMEN');
});

test('registerPhishingBlacklistEntries adds new phishing senders, increments hits, and ignores whitelisted senders', () => {
  const updated = registerPhishingBlacklistEntries(
    sampleBlacklist,
    [
      { from: 'Seguridad <alerta@banca-falsa.xyz>', razon: 'Segundo intento phishing' },
      { from: 'Nuevo Phish <robo@clave-segura.net>', razon: 'Enlace falso de verificación' },
      { from: 'Stripe <facturacion@stripe.com>', razon: 'Falso positivo protegido' },
    ],
    '2026-12-10',
    sampleWhitelist
  );

  assert.equal(updated.length, 3);
  const existing = updated.find((e) => e.pattern === 'alerta@banca-falsa.xyz');
  assert.equal(existing?.hits, 2);
  const added = updated.find((e) => e.pattern === 'robo@clave-segura.net');
  assert.equal(added?.source, 'auto');
  assert.equal(added?.hits, 1);
  assert.equal(
    updated.some((e) => e.pattern === 'facturacion@stripe.com'),
    false
  );
});

test('summarizeUnreadBacklog deduplicates threads and computes exact vs estimated remaining counts', () => {
  const msgs = [
    { id: 'm1', threadId: 't1' },
    { id: 'm2', threadId: 't1' },
    ...Array.from({ length: 120 }, (_, i) => ({
      id: `m-${i + 10}`,
      threadId: `t-${i + 10}`,
    })),
  ];

  const exact = summarizeUnreadBacklog(msgs, undefined, 122, 100);
  assert.equal(exact.batchRefs.length, 100);
  assert.equal(exact.totalRemaining, 121);
  assert.equal(exact.isEstimate, false);

  const estimated = summarizeUnreadBacklog(msgs, 'page-2', 245, 100);
  assert.equal(estimated.batchRefs.length, 100);
  assert.equal(estimated.totalRemaining, 245);
  assert.equal(estimated.isEstimate, true);

  const fullBacklog = Array.from({ length: 720 }, (_, i) => ({
    id: `msg-720-${i}`,
    threadId: `thread-720-${i}`,
  }));
  const exact720 = summarizeUnreadBacklog(fullBacklog, undefined, 201, 100);
  assert.equal(exact720.batchRefs.length, 100);
  assert.equal(exact720.remainingRefs.length, 620);
  assert.equal(exact720.totalRemaining, 720);
  assert.equal(exact720.isEstimate, false);
});

test('formatSummaryMarkdown renders clean markdown digest', () => {
  const md = formatSummaryMarkdown([
    {
      id: 's1',
      threadId: 't1',
      remitente: 'Ana <ana@cliente.mx>',
      asunto: 'Propuesta Q1',
      resumen: 'Solicita confirmación de fechas.',
      enlace: 'https://mail.google.com/mail/u/0/#inbox/t1',
      fecha: '10 dic 2026, 09:15',
      dateKey: '2026-12-10',
      origen: 'gemini',
      categoria: 'IMPORTANTE',
    },
  ]);
  assert.match(md, /# Resumen Diario de Correos/);
  assert.match(md, /Propuesta Q1/);
  assert.match(md, /IMPORTANTE/);
  assert.match(md, /10 dic 2026, 09:15/);
  assert.match(md, /Solicita confirmación de fechas/);
});
