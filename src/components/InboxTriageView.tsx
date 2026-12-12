import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpDown,
  Check,
  Download,
  ExternalLink,
  Link2,
  Loader2,
  Mail,
  MailPlus,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserPlus,
} from 'lucide-react';
import heroIllustration from '../assets/images/inbox_hero_editorial_1796979068477.jpg';
import {
  BlacklistEntry,
  DateSortOrder,
  EmailThread,
  LinkInspectionResult,
  MailProviderType,
  WhitelistEntry,
} from '../types/mail';
import {
  estaEnListaBlanca,
  estaEnListaNegra,
  extractDomain,
  getThreadFilterBucket,
  hasTargetLabel,
  LABEL_NAME,
  selectLoadedThreadsForBatch,
  sortByReceivedDate,
} from '../utils/triageEngine';
import { extractInspectableUrls } from '../utils/linkSecurity';
import { inspectEmailLinks } from '../services/gmailClient';
import { GoogleSignInButton } from './GoogleSignInButton';

interface InboxTriageViewProps {
  isConnected: boolean;
  activeProvider?: MailProviderType;
  isLoggingIn: boolean;
  onRequestGoogleSignIn: () => void;
  onOpenImapModal: () => void;
  threads: EmailThread[];
  pendingRefsCount?: number;
  totalUnreadRemaining: number | null;
  isRemainingEstimate: boolean;
  whitelist: WhitelistEntry[];
  blacklist: BlacklistEntry[];
  isLoadingThreads: boolean;
  loadingProgress?: string | null;
  isAnalyzing: boolean;
  analysisProgress: string | null;
  errorMessage: string | null;
  onDismissError: () => void;
  onRefreshThreads: () => void;
  onLoadAllThreads?: () => void;
  onRunBatchTriage: () => void;
  onAnalyzeSingleThread: (thread: EmailThread) => void;
  onQuickAddWhitelist: (fromHeader: string) => void;
  onQuickAddBlacklist: (fromHeader: string) => void;
}

type ThreadFilter = 'pending' | 'phishing' | 'spam' | 'relevante' | 'all';

export const InboxTriageView: React.FC<InboxTriageViewProps> = ({
  isConnected,
  activeProvider = 'gmail',
  isLoggingIn,
  onRequestGoogleSignIn,
  onOpenImapModal,
  threads,
  pendingRefsCount = 0,
  totalUnreadRemaining,
  isRemainingEstimate,
  whitelist,
  blacklist,
  isLoadingThreads,
  loadingProgress,
  isAnalyzing,
  analysisProgress,
  errorMessage,
  onDismissError,
  onRefreshThreads,
  onLoadAllThreads,
  onRunBatchTriage,
  onAnalyzeSingleThread,
  onQuickAddWhitelist,
  onQuickAddBlacklist,
}) => {
  const [filter, setFilter] = useState<ThreadFilter>('all');
  const [sortOrder, setSortOrder] = useState<DateSortOrder>('newest');
  const [selectedId, setSelectedId] = useState<string | null>(threads[0]?.threadId || null);
  const [inspectedLinksByThread, setInspectedLinksByThread] = useState<
    Record<string, LinkInspectionResult[]>
  >({});
  const [inspectingThreadId, setInspectingThreadId] = useState<string | null>(null);
  const [inspectErrorByThread, setInspectErrorByThread] = useState<Record<string, string>>({});

  const bucketCounts = useMemo(() => {
    let pending = 0;
    let phishing = 0;
    let spam = 0;
    let relevante = 0;
    for (const t of threads) {
      const bucket = getThreadFilterBucket(t);
      if (bucket === 'phishing') phishing += 1;
      else if (bucket === 'spam') spam += 1;
      else if (bucket === 'relevante') relevante += 1;
      else pending += 1;
    }
    return {
      pending,
      phishing,
      spam,
      relevante,
      all: threads.length,
    };
  }, [threads]);

  const filteredThreads = useMemo(() => {
    const base =
      filter === 'all'
        ? threads
        : threads.filter((t) => {
            const bucket = getThreadFilterBucket(t);
            if (filter === 'pending') return bucket === 'pendiente';
            return bucket === filter;
          });
    return sortByReceivedDate(base, sortOrder);
  }, [threads, filter, sortOrder]);

  const activeThread = useMemo(() => {
    return (
      filteredThreads.find((t) => t.threadId === selectedId) ||
      filteredThreads[0] ||
      null
    );
  }, [filteredThreads, selectedId]);

  const eligiblePendingCount = useMemo(
    () => selectLoadedThreadsForBatch(threads, LABEL_NAME).eligibleCount,
    [threads]
  );

  const activeThreadLinks = useMemo(() => {
    if (!activeThread) return [];
    if (activeThread.links && activeThread.links.length > 0) {
      return activeThread.links;
    }
    return extractInspectableUrls(activeThread.plainBody, '', 4);
  }, [activeThread]);

  const activeInspections = activeThread
    ? inspectedLinksByThread[activeThread.threadId]
    : undefined;
  const activeInspectError = activeThread
    ? inspectErrorByThread[activeThread.threadId]
    : undefined;

  const handleInspectActiveLinks = async () => {
    if (!activeThread || activeThreadLinks.length === 0) return;
    const threadId = activeThread.threadId;
    setInspectingThreadId(threadId);
    setInspectErrorByThread((prev) => {
      const next = { ...prev };
      delete next[threadId];
      return next;
    });
    try {
      const results = await inspectEmailLinks(
        activeThreadLinks.slice(0, 4),
        extractDomain(activeThread.from)
      );
      setInspectedLinksByThread((prev) => ({
        ...prev,
        [threadId]: results,
      }));
    } catch (err: unknown) {
      const e = err as Error;
      setInspectErrorByThread((prev) => ({
        ...prev,
        [threadId]: e.message || 'No se pudieron investigar los enlaces de este correo.',
      }));
    } finally {
      setInspectingThreadId(null);
    }
  };

  const activeThreadWhitelisted = activeThread
    ? estaEnListaBlanca(activeThread.from, whitelist)
    : false;
  const activeThreadBlacklisted = activeThread
    ? estaEnListaNegra(activeThread.from, blacklist)
    : false;
  const activeThreadLabeled = activeThread
    ? hasTargetLabel(activeThread.labels, LABEL_NAME)
    : false;

  if (!isConnected) {
    return (
      <section aria-label="Conectar cuenta de correo" className="space-y-5">
        {errorMessage && (
          <div
            role="alert"
            className="bg-red-50/90 border border-red-200 rounded-2xl px-5 py-3.5 flex items-start justify-between gap-4 text-sm text-red-900"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <p className="font-semibold">No se pudo completar la operación</p>
                <p className="text-red-800 mt-0.5">{errorMessage}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onDismissError}
              className="text-xs font-medium text-red-700 hover:text-red-900 underline shrink-0 cursor-pointer"
            >
              Cerrar
            </button>
          </div>
        )}

        <div className="bg-white border border-slate-200/85 rounded-2xl overflow-hidden shadow-[0_2px_10px_-4px_rgba(15,23,42,0.06)] grid grid-cols-1 lg:grid-cols-12 items-stretch">
          <div className="lg:col-span-7 p-7 sm:p-10 lg:p-12 flex flex-col justify-center">
            <p className="text-xs font-semibold text-blue-700 tracking-wide">
              Triaje seguro <span aria-hidden="true">·</span> Gmail, Outlook, Yahoo e IMAP
            </p>
            <h2 className="font-display text-2xl sm:text-[30px] font-bold tracking-tight text-slate-950 mt-2 leading-tight">
              Tu bandeja ordenada en minutos, sin phishing ni ruido
            </h2>
            <p className="text-sm sm:text-[15px] text-slate-600 mt-3 max-w-xl leading-relaxed">
              Conecta una o varias cuentas para clasificar correos no leídos, verificar destinos de enlaces sospechosos y generar tu Resumen Diario ejecutivo en 6 líneas.
            </p>

            <ul className="mt-6 space-y-2.5 text-sm text-slate-700">
              <li className="flex items-center gap-2.5">
                <Check className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />
                <span>Separa Phishing, Spam y correos relevantes con protección antifalsos positivos</span>
              </li>
              <li className="flex items-center gap-2.5">
                <Check className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />
                <span>Resumen ejecutivo prioritario y limpieza directa a Papelera</span>
              </li>
              <li className="flex items-center gap-2.5">
                <Check className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />
                <span>Contadores, listas blanca/negra y resúmenes aislados por cada cuenta</span>
              </li>
            </ul>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <GoogleSignInButton
                onClick={onRequestGoogleSignIn}
                disabled={isLoggingIn}
                label={isLoggingIn ? 'Conectando...' : 'Conectar con Google'}
              />
              <button
                type="button"
                onClick={onOpenImapModal}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-[10px] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer whitespace-nowrap"
              >
                <MailPlus className="w-4 h-4 text-blue-600" aria-hidden="true" />
                <span>Conectar otro correo (IMAP)</span>
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 relative min-h-[240px] lg:min-h-full bg-gradient-to-br from-blue-50 via-slate-50 to-indigo-50 border-t lg:border-t-0 lg:border-l border-slate-200/80">
            <img
              src={heroIllustration}
              alt="Espacio de trabajo tranquilo con correos organizados y escudo de verificación"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover object-center"
            />
          </div>
        </div>
      </section>
    );
  }

  const totalPendingBacklog =
    totalUnreadRemaining !== null
      ? Math.max(eligiblePendingCount + pendingRefsCount, totalUnreadRemaining)
      : eligiblePendingCount + pendingRefsCount;

  return (
    <section aria-label="Bandeja y triaje" className="space-y-5">
      {/* Toolbar */}
      <div className="bg-white border border-slate-200/85 rounded-2xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Post-analysis & status filter tabs */}
          <div
            className="inline-flex flex-wrap items-center p-1 bg-slate-100/90 rounded-xl gap-0.5"
            role="group"
            aria-label="Filtrar correos por estado o categoría"
          >
            {(
              [
                { id: 'pending', label: `Pendientes (${bucketCounts.pending})` },
                { id: 'phishing', label: `Phishing (${bucketCounts.phishing})` },
                { id: 'spam', label: `Spam (${bucketCounts.spam})` },
                { id: 'relevante', label: `Relevantes (${bucketCounts.relevante})` },
                { id: 'all', label: `Todos (${bucketCounts.all})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all duration-150 whitespace-nowrap cursor-pointer ${
                  filter === tab.id
                    ? 'bg-white text-slate-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setSortOrder((prev) => (prev === 'newest' ? 'oldest' : 'newest'))}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200/90 rounded-xl hover:bg-slate-50 hover:border-slate-300 transition-colors whitespace-nowrap cursor-pointer"
          >
            <ArrowUpDown className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
            <span>
              {sortOrder === 'newest' ? 'Más reciente primero' : 'Más antiguo primero'}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onRefreshThreads}
            disabled={isLoadingThreads || isAnalyzing}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200/90 rounded-xl hover:bg-slate-50 hover:border-slate-300 transition-colors whitespace-nowrap cursor-pointer"
          >
            <RefreshCw
              className={`w-4 h-4 text-slate-500 ${isLoadingThreads ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>
              {isLoadingThreads
                ? loadingProgress || 'Cargando...'
                : activeProvider === 'imap'
                ? 'Actualizar correo'
                : activeProvider === 'microsoft'
                ? 'Actualizar Outlook'
                : 'Actualizar Gmail'}
            </span>
          </button>

          {pendingRefsCount > 0 && onLoadAllThreads && (
            <button
              type="button"
              onClick={onLoadAllThreads}
              disabled={isLoadingThreads || isAnalyzing}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-blue-700 bg-blue-50/80 border border-blue-200 rounded-xl hover:bg-blue-100/80 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              <span>Cargar todos ({totalPendingBacklog})</span>
            </button>
          )}

          <button
            type="button"
            onClick={onRunBatchTriage}
            disabled={isAnalyzing || isLoadingThreads || eligiblePendingCount === 0}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-xl shadow-[0_1px_2px_rgba(37,99,235,0.2)] hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            <Play className="w-4 h-4" aria-hidden="true" />
            <span>
              {isAnalyzing
                ? analysisProgress || 'Analizando...'
                : `Procesar correos cargados (${eligiblePendingCount})`}
            </span>
          </button>
        </div>
      </div>

      {isAnalyzing && (
        <div
          role="status"
          aria-live="polite"
          className="bg-blue-50/85 border border-blue-200/90 rounded-2xl px-5 py-3 flex items-center justify-between gap-4 text-sm text-blue-950"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" aria-hidden="true" />
            <span className="font-medium truncate">
              {analysisProgress || 'Analizando correos con Gemini...'}
            </span>
          </div>
          <span className="text-xs text-blue-700 font-medium shrink-0">
            En curso
          </span>
        </div>
      )}

      {/* Error banner */}
      {errorMessage && (
        <div
          role="alert"
          className="bg-red-50/90 border border-red-200 rounded-2xl px-5 py-3.5 flex items-start justify-between gap-4 text-sm text-red-900"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-semibold">No se pudo completar la operación</p>
              <p className="text-red-800 mt-0.5">{errorMessage}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onDismissError}
            className="text-xs font-medium text-red-700 hover:text-red-900 underline shrink-0 cursor-pointer"
          >
            Cerrar
          </button>
        </div>
      )}

      {/* Main Split View */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: High-density thread list */}
        <div className="lg:col-span-7 bg-white border border-slate-200/85 rounded-2xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="px-5 py-3.5 border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 bg-slate-50/50">
            <h2 className="font-display text-sm font-semibold text-slate-900 whitespace-nowrap">
              Hilos en bandeja ({filteredThreads.length})
            </h2>
            <span className="text-xs text-slate-500 font-mono truncate tabular-nums">
              {totalUnreadRemaining !== null
                ? `Faltan por resumir sin leer: ${isRemainingEstimate ? '~' : ''}${totalUnreadRemaining}`
                : `Filtro: ${LABEL_NAME}`}
            </span>
          </div>

          {isLoadingThreads ? (
            <div className="divide-y divide-slate-100">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="px-5 py-4 animate-pulse space-y-2.5">
                  <div className="h-4 bg-slate-200/80 rounded-md w-1/3" />
                  <div className="h-4 bg-slate-100 rounded-md w-3/4" />
                </div>
              ))}
            </div>
          ) : filteredThreads.length === 0 ? (
            <div className="px-6 py-14 text-center">
              <div className="w-11 h-11 rounded-2xl bg-slate-100 flex items-center justify-center mx-auto mb-3">
                <Mail className="w-5 h-5 text-slate-400" aria-hidden="true" />
              </div>
              <p className="text-sm font-semibold text-slate-900">
                No hay correos en esta vista
              </p>
              <p className="text-sm text-slate-500 mt-1 max-w-sm mx-auto">
                {filter === 'pending'
                  ? `No se encontraron hilos no leídos pendientes sin la etiqueta ${LABEL_NAME}.`
                  : 'Cambia de pestaña para ver hilos de otra categoría.'}
              </p>
            </div>
          ) : (
            <ul
              className="divide-y divide-slate-100 max-h-[720px] overflow-y-auto"
              data-testid="thread-list"
            >
              {filteredThreads.map((thread) => {
                const isSelected = activeThread?.threadId === thread.threadId;
                const isWhitelisted = estaEnListaBlanca(thread.from, whitelist);
                const isBlacklisted = estaEnListaNegra(thread.from, blacklist);
                const hasIaLabel = hasTargetLabel(thread.labels, LABEL_NAME);

                return (
                  <li key={thread.threadId}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(thread.threadId)}
                      className={`w-full text-left px-5 py-4 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-blue-600 ${
                        isSelected
                          ? 'bg-blue-50/75 ring-1 ring-inset ring-blue-200/70'
                          : 'hover:bg-slate-50/90'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-sm font-semibold text-slate-900 truncate">
                          {thread.from}
                        </span>
                        <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                          {thread.receivedAt}
                        </span>
                      </div>
                      <p className="text-sm font-medium text-slate-800 mt-0.5 truncate">
                        {thread.subject}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 mt-1.5 text-xs text-slate-500">
                        {thread.triageCategory === 'PHISHING' || thread.status === 'trashed' ? (
                          <span className="text-red-700 font-semibold">
                            {thread.status === 'trashed' ? 'Phishing · Papelera' : 'Phishing detectado'}
                          </span>
                        ) : thread.triageCategory === 'PROMOCION' || thread.status === 'spam' ? (
                          <span className="text-amber-700 font-semibold">
                            {thread.status === 'spam' ? 'Spam · Promoción' : 'Promoción / Spam'}
                          </span>
                        ) : thread.triageCategory === 'IMPORTANTE' ? (
                          <span className="text-blue-700 font-bold">Importante</span>
                        ) : thread.triageCategory === 'INFORMATIVO' ? (
                          <span className="text-emerald-700 font-medium">Informativo</span>
                        ) : hasIaLabel ? (
                          <span className="text-emerald-700 font-medium">
                            Etiqueta: {LABEL_NAME}
                          </span>
                        ) : (
                          <span>Sin procesar</span>
                        )}
                        {isBlacklisted && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-red-700 font-medium">Lista negra</span>
                          </>
                        )}
                        {!isBlacklisted && isWhitelisted && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-blue-700 font-medium">Lista blanca</span>
                          </>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 mt-1.5 truncate">
                        {thread.triageSummary || thread.snippet}
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Right: Inspector Panel */}
        <div className="lg:col-span-5 bg-white border border-slate-200/85 rounded-2xl p-6 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          {!activeThread ? (
            <div className="py-12 text-center text-sm text-slate-500">
              Selecciona un hilo de la bandeja para inspeccionar su contenido y analizarlo.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                <div className="min-w-0">
                  <h3 className="font-display text-base font-semibold text-slate-950 leading-snug">
                    {activeThread.subject}
                  </h3>
                  <div className="mt-2 text-xs text-slate-600 space-y-1">
                    <p className="truncate">
                      <span className="font-medium text-slate-700">De:</span> {activeThread.from}
                    </p>
                    <p className="font-mono text-slate-500 tabular-nums">
                      Fecha: {activeThread.receivedAt} <span aria-hidden="true">·</span> Etiquetas:{' '}
                      {activeThread.labels.join(', ')}
                    </p>
                  </div>
                </div>
                {activeThread.provider !== 'imap' && activeThread.permalink.startsWith('https://') && (
                  <a
                    href={activeThread.permalink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-2 text-slate-400 hover:text-blue-700 hover:bg-blue-50 rounded-xl transition-colors shrink-0"
                    aria-label="Abrir hilo en Gmail"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                )}
              </div>

              {activeThread.triageCategory && (
                <div className="bg-slate-50/90 border border-slate-200/80 rounded-xl px-4 py-3 text-xs space-y-1">
                  <p className="font-semibold text-slate-900">
                    Clasificación: {activeThread.triageCategory}
                  </p>
                  {activeThread.triageSummary && (
                    <p className="text-slate-700 leading-relaxed">{activeThread.triageSummary}</p>
                  )}
                  {activeThread.triageReason && (
                    <p className="text-slate-500">{activeThread.triageReason}</p>
                  )}
                </div>
              )}

              {/* Whitelist / Blacklist / Label indicators */}
              <div className="text-xs flex flex-wrap items-center gap-3 text-slate-600">
                {activeThreadBlacklisted ? (
                  <span className="inline-flex items-center gap-1.5 text-red-700 font-medium">
                    <ShieldAlert className="w-4 h-4" aria-hidden="true" />
                    Remitente en lista negra de phishing (irá a Papelera sin gastar IA)
                  </span>
                ) : activeThreadWhitelisted ? (
                  <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                    <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                    Remitente en lista blanca (omitirá llamada a Gemini)
                  </span>
                ) : (
                  <span>Remitente externo: se analizará con Gemini</span>
                )}
                {activeThreadLabeled && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-slate-700 font-medium">
                      Ya tiene etiqueta {LABEL_NAME} (se omitirá en lote)
                    </span>
                  </>
                )}
              </div>

              {/* Plain body excerpt (3000 chars limit) */}
              <div className="bg-slate-50/80 border border-slate-200/80 rounded-xl p-4 max-h-72 overflow-y-auto">
                <p className="text-[11px] font-mono text-slate-400 mb-2 tabular-nums">
                  Extracto de texto plano ({activeThread.plainBody.length} / 3000 caracteres)
                </p>
                <pre className="text-sm text-slate-800 whitespace-pre-wrap font-sans leading-relaxed">
                  {activeThread.plainBody}
                </pre>
              </div>

              {/* Link destination inspector */}
              {activeThreadLinks.length > 0 && (
                <div className="bg-slate-50/80 border border-slate-200/80 rounded-xl p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                      <Link2 className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                      <span>Enlaces detectados ({activeThreadLinks.length})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleInspectActiveLinks()}
                      disabled={inspectingThreadId === activeThread.threadId}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {inspectingThreadId === activeThread.threadId ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          <span>Investigando...</span>
                        </>
                      ) : (
                        <>
                          <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>
                            {activeInspections ? 'Volver a investigar' : 'Investigar enlaces'}
                          </span>
                        </>
                      )}
                    </button>
                  </div>

                  {activeInspectError && (
                    <p className="text-xs text-red-700">{activeInspectError}</p>
                  )}

                  {activeInspections && activeInspections.length > 0 ? (
                    <ul className="space-y-2">
                      {activeInspections.map((link, idx) => (
                        <li
                          key={`${link.originalUrl}-${idx}`}
                          className="text-xs bg-white border border-slate-200/85 rounded-lg p-3 space-y-1"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono text-slate-900 break-all">
                              {link.originalHost || link.originalUrl} →{' '}
                              {link.finalHost || 'Destino bloqueado'}
                            </span>
                            <span
                              className={`font-semibold whitespace-nowrap ${
                                link.verdict === 'coincide_remitente'
                                  ? 'text-emerald-700'
                                  : link.verdict === 'sospechoso'
                                  ? 'text-red-700'
                                  : link.verdict === 'externo'
                                  ? 'text-amber-700'
                                  : 'text-slate-600'
                              }`}
                            >
                              {link.verdict === 'coincide_remitente'
                                ? 'Coincide con remitente'
                                : link.verdict === 'sospechoso'
                                ? 'Destino sospechoso'
                                : link.verdict === 'externo'
                                ? 'Dominio externo'
                                : 'Sin respuesta'}
                            </span>
                          </div>
                          <p className="text-slate-600">
                            {link.note}
                            {link.redirectCount > 0 &&
                              ` (${link.redirectCount} ${
                                link.redirectCount === 1 ? 'redirección' : 'redirecciones'
                              })`}
                            {link.statusCode !== null && ` · HTTP ${link.statusCode}`}
                          </p>
                          {link.pageTitle && (
                            <p className="text-slate-700 truncate">
                              Página: &ldquo;{link.pageTitle}&rdquo;
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <ul className="space-y-1">
                      {activeThreadLinks.map((url) => (
                        <li
                          key={url}
                          className="text-xs font-mono text-slate-500 truncate"
                        >
                          {url}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* Inspector Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <div className="flex flex-wrap items-center gap-2">
                  {!activeThreadWhitelisted && !activeThreadBlacklisted && (
                    <button
                      type="button"
                      onClick={() => onQuickAddWhitelist(activeThread.from)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <UserPlus className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                      <span>Lista blanca</span>
                    </button>
                  )}
                  {!activeThreadBlacklisted && !activeThreadWhitelisted && (
                    <button
                      type="button"
                      onClick={() => onQuickAddBlacklist(activeThread.from)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-xl hover:bg-red-50 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Bloquear phishing</span>
                    </button>
                  )}
                  {activeThreadWhitelisted && (
                    <span className="text-xs text-slate-500">En lista blanca</span>
                  )}
                  {activeThreadBlacklisted && (
                    <span className="text-xs text-red-700 font-medium">En lista negra</span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={
                    isAnalyzing || activeThread.status !== 'pending' || activeThreadLabeled
                  }
                  onClick={() => onAnalyzeSingleThread(activeThread)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-xl hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap ml-auto"
                >
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Analizar este hilo</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
