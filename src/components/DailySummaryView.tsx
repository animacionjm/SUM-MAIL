import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpDown,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Loader2,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  DailyDigestReport,
  DailySummaryItem,
  DateSortOrder,
  MailProviderType,
} from '../types/mail';
import { formatSummaryMarkdown, sortByReceivedDate } from '../utils/triageEngine';

interface DailySummaryViewProps {
  summaries: DailySummaryItem[];
  digest: DailyDigestReport | null;
  isGeneratingDigest: boolean;
  digestError: string | null;
  isDeletingFromMailbox: boolean;
  deleteError: string | null;
  isConnected: boolean;
  activeProvider?: MailProviderType;
  onGenerateDigest: () => void;
  onDeleteSummaryItems: (items: DailySummaryItem[], label: string) => Promise<void>;
  onGoToInbox: () => void;
}

type SummaryFilter = 'all' | 'importante' | 'informativo' | 'lista_blanca';

type PendingDeleteAction =
  | { mode: 'informative'; items: DailySummaryItem[] }
  | { mode: 'all'; items: DailySummaryItem[] }
  | { mode: 'single'; items: [DailySummaryItem] }
  | null;

export const DailySummaryView: React.FC<DailySummaryViewProps> = ({
  summaries,
  digest,
  isGeneratingDigest,
  digestError,
  isDeletingFromMailbox,
  deleteError,
  isConnected,
  activeProvider = 'gmail',
  onGenerateDigest,
  onDeleteSummaryItems,
  onGoToInbox,
}) => {
  const [query, setQuery] = useState('');
  const [originFilter, setOriginFilter] = useState<SummaryFilter>('all');
  const [sortOrder, setSortOrder] = useState<DateSortOrder>('newest');
  const [copied, setCopied] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteAction>(null);

  const getEffectiveCategory = (item: DailySummaryItem) =>
    item.categoria || (item.origen === 'lista_blanca' ? 'IMPORTANTE' : 'INFORMATIVO');

  const informativeItems = useMemo(
    () => summaries.filter((item) => getEffectiveCategory(item) !== 'IMPORTANTE'),
    [summaries]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = summaries.filter((item) => {
      const effectiveCategory = getEffectiveCategory(item);

      if (originFilter === 'importante' && effectiveCategory !== 'IMPORTANTE') {
        return false;
      }
      if (originFilter === 'informativo' && effectiveCategory === 'IMPORTANTE') {
        return false;
      }
      if (originFilter === 'lista_blanca' && item.origen !== 'lista_blanca') {
        return false;
      }

      if (!q) return true;
      return (
        item.asunto.toLowerCase().includes(q) ||
        item.remitente.toLowerCase().includes(q) ||
        item.resumen.toLowerCase().includes(q)
      );
    });
    return sortByReceivedDate(matched, sortOrder);
  }, [summaries, query, originFilter, sortOrder]);

  const handleCopyMarkdown = async () => {
    const md = formatSummaryMarkdown(filtered);
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    const label =
      pendingDelete.mode === 'informative'
        ? 'informativos'
        : pendingDelete.mode === 'all'
        ? 'todos'
        : pendingDelete.items[0].asunto;
    await onDeleteSummaryItems(pendingDelete.items, label);
    setPendingDelete(null);
  };

  const mailboxLabel =
    activeProvider === 'imap'
      ? 'tu bandeja IMAP'
      : activeProvider === 'microsoft'
      ? 'Outlook'
      : 'Gmail';

  return (
    <section aria-label="Resumen Diario" className="space-y-5">
      {/* 6-line Executive Summary Card */}
      <div className="bg-gradient-to-br from-blue-50/55 via-white to-slate-50/60 border border-blue-200/75 rounded-2xl p-6 shadow-[0_1px_3px_rgba(15,23,42,0.03)] space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-950">
              Resumen ejecutivo de lo más importante (6 líneas)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Síntesis generada con Gemini priorizando tus correos marcados como IMPORTANTE.
            </p>
          </div>
          <button
            type="button"
            disabled={isGeneratingDigest || summaries.length === 0}
            onClick={onGenerateDigest}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-xl shadow-[0_1px_2px_rgba(37,99,235,0.2)] hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {isGeneratingDigest ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                <span>Generando 6 líneas...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {digest ? 'Actualizar resumen de 6 líneas' : 'Generar resumen de 6 líneas'}
                </span>
              </>
            )}
          </button>
        </div>

        {digestError && (
          <div
            role="alert"
            className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-xs text-red-900 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{digestError}</span>
          </div>
        )}

        {digest && digest.lines.length > 0 ? (
          <div className="bg-white/90 border border-blue-100 rounded-xl p-4 sm:p-5 space-y-3">
            <ol className="space-y-2.5 text-sm text-slate-800">
              {digest.lines.slice(0, 6).map((line, index) => (
                <li key={index} className="flex items-start gap-3 leading-relaxed">
                  <span className="font-mono text-xs font-semibold text-blue-700 tabular-nums pt-0.5 shrink-0">
                    {String(index + 1).padStart(2, '0')}.
                  </span>
                  <span>{line.replace(/^\s*(?:\d+[.)]\s*|[-•*]\s*)/, '')}</span>
                </li>
              ))}
            </ol>
            <p className="text-[11px] font-mono text-slate-400 pt-2 border-t border-slate-100 tabular-nums">
              Generado: {digest.generatedAt} <span aria-hidden="true">·</span> {digest.itemCount} correo(s) evaluado(s)
            </p>
          </div>
        ) : (
          <p className="text-xs text-slate-500 bg-white/80 border border-slate-200/80 rounded-xl px-4 py-3.5">
            {summaries.length === 0
              ? 'Cuando resumas correos desde Bandeja, podrás generar aquí tu resumen ejecutivo de 6 líneas.'
              : 'Haz clic en "Generar resumen de 6 líneas" para obtener la síntesis prioritaria de tus correos guardados.'}
          </p>
        )}
      </div>

      {/* Filter, sort & real delete toolbar */}
      <div className="bg-white border border-slate-200/85 rounded-2xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3 flex-1">
            <div className="relative flex-1 min-w-[235px] max-w-xs">
              <label htmlFor="summary-search" className="sr-only">
                Buscar en el resumen diario
              </label>
              <Search
                className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                id="summary-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar asunto o remitente..."
                className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div
              className="inline-flex flex-wrap items-center p-1 bg-slate-100/90 rounded-xl gap-0.5"
              role="group"
              aria-label="Filtrar resumen diario"
            >
              {(
                [
                  { id: 'all', label: 'Todos' },
                  { id: 'importante', label: 'Importantes' },
                  { id: 'informativo', label: `Informativos (${informativeItems.length})` },
                  { id: 'lista_blanca', label: 'Lista Blanca' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setOriginFilter(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all duration-150 whitespace-nowrap cursor-pointer ${
                    originFilter === tab.id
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
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200/90 rounded-xl hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
              <span>
                {sortOrder === 'newest' ? 'Más reciente primero' : 'Más antiguo primero'}
              </span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleCopyMarkdown}
              disabled={filtered.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200/90 rounded-xl hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
              )}
              <span>{copied ? 'Copiado' : 'Copiar Markdown'}</span>
            </button>

            {informativeItems.length > 0 && (
              <button
                type="button"
                disabled={isDeletingFromMailbox}
                onClick={() =>
                  setPendingDelete({ mode: 'informative', items: informativeItems })
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-amber-800 bg-amber-50/90 border border-amber-200 rounded-xl hover:bg-amber-100 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Eliminar solo informativos ({informativeItems.length})</span>
              </button>
            )}

            {summaries.length > 0 && (
              <button
                type="button"
                disabled={isDeletingFromMailbox}
                onClick={() => setPendingDelete({ mode: 'all', items: summaries })}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-xl hover:bg-red-50 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Eliminar todos ({summaries.length})</span>
              </button>
            )}
          </div>
        </div>

        {/* Inline safe delete confirmation bar */}
        {pendingDelete && (
          <div
            role="alertdialog"
            aria-label="Confirmar eliminación en correo"
            className="bg-red-50/90 border border-red-200 rounded-xl px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
          >
            <div className="text-xs text-red-900">
              <p className="font-semibold">
                {pendingDelete.mode === 'informative'
                  ? `¿Mover ${pendingDelete.items.length} correo(s) informativos a la Papelera de ${mailboxLabel} y quitarlos del resumen?`
                  : pendingDelete.mode === 'all'
                  ? `¿Mover todos (${pendingDelete.items.length}) los correos del Resumen Diario a la Papelera de ${mailboxLabel}?`
                  : `¿Mover "${pendingDelete.items[0].asunto}" a la Papelera de ${mailboxLabel} y quitarlo del resumen?`}
              </p>
              <p className="text-red-800 mt-0.5">
                {isConnected
                  ? `Se enviarán directamente a la Papelera de ${mailboxLabel} para limpiar tu bandeja.`
                  : 'Tu cuenta no está conectada en este momento: se quitarán del resumen guardado localmente.'}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isDeletingFromMailbox}
                onClick={() => setPendingDelete(null)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isDeletingFromMailbox}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-red-700 rounded-lg hover:bg-red-800 disabled:opacity-50 cursor-pointer"
              >
                {isDeletingFromMailbox ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    <span>Eliminando...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Confirmar eliminación</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {deleteError && (
          <div
            role="alert"
            className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-xs text-red-900 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{deleteError}</span>
          </div>
        )}
      </div>

      {/* Saved summaries list */}
      <div className="bg-white border border-slate-200/85 rounded-2xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="px-6 py-4 border-b border-slate-200/80 bg-slate-50/50 flex items-center justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-950">
              Correos Resumidos ({filtered.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Correos guardados con etiqueta IA-Resumidos. Puedes eliminarlos en tu bandeja desde aquí.
            </p>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <div className="w-11 h-11 rounded-2xl bg-slate-100 flex items-center justify-center mx-auto mb-3">
              <FileText className="w-5 h-5 text-slate-400" aria-hidden="true" />
            </div>
            <p className="text-sm font-semibold text-slate-900">
              {summaries.length === 0
                ? 'Aún no hay correos en tu Resumen Diario'
                : 'No hay coincidencias con tu búsqueda'}
            </p>
            <p className="text-sm text-slate-500 mt-1">
              {summaries.length === 0
                ? 'Procesa los hilos pendientes de tu bandeja para generar resúmenes aquí.'
                : 'Prueba con otro término o restablece el filtro.'}
            </p>
            {summaries.length === 0 && (
              <button
                type="button"
                onClick={onGoToInbox}
                className="mt-5 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-xl hover:bg-blue-700 transition-colors cursor-pointer"
              >
                Ir a Bandeja
              </button>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-slate-100" data-testid="summary-list">
            {filtered.map((item) => {
              const effectiveCategory = getEffectiveCategory(item);
              const isImportant = effectiveCategory === 'IMPORTANTE';

              return (
                <li
                  key={item.id}
                  className={`px-6 py-5 transition-colors ${
                    isImportant
                      ? 'bg-blue-50/35 hover:bg-blue-50/55'
                      : 'hover:bg-slate-50/80'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2.5">
                        {isImportant ? (
                          <span className="text-xs font-extrabold tracking-wider uppercase text-blue-700 shrink-0">
                            IMPORTANTE
                          </span>
                        ) : (
                          <span className="text-[11px] font-normal text-slate-400 shrink-0">
                            Informativo
                          </span>
                        )}
                        <span className="text-slate-300" aria-hidden="true">·</span>
                        <h3
                          className={`text-sm truncate ${
                            isImportant
                              ? 'font-bold text-slate-950'
                              : 'font-medium text-slate-800'
                          }`}
                        >
                          {item.asunto}
                        </h3>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1.5">
                        <span>{item.remitente}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{item.fecha}</span>
                        {item.origen === 'lista_blanca' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-slate-600 font-medium">Lista Blanca</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-3.5 shrink-0">
                      {item.provider !== 'imap' && item.enlace.startsWith('https://') && (
                        <a
                          href={item.enlace}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-800 whitespace-nowrap"
                        >
                          <span>Abrir hilo</span>
                          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        </a>
                      )}
                      <button
                        type="button"
                        disabled={isDeletingFromMailbox}
                        onClick={() => setPendingDelete({ mode: 'single', items: [item] })}
                        aria-label={`Eliminar "${item.asunto}" del correo`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:text-red-900 cursor-pointer whitespace-nowrap disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Eliminar</span>
                      </button>
                    </div>
                  </div>
                  <p
                    className={`text-sm mt-2.5 leading-relaxed ${
                      isImportant ? 'text-slate-800' : 'text-slate-600'
                    }`}
                  >
                    {item.resumen}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
};
