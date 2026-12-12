import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Check,
  Link2,
  ShieldAlert,
  ShieldCheck,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  DateSortOrder,
  LinkInspectionResult,
  MailProviderType,
  ProposedTriageAction,
} from '../types/mail';
import {
  getActionFilterBucket,
  LABEL_NAME,
  sortByReceivedDate,
} from '../utils/triageEngine';

interface ConfirmationModalProps {
  isOpen: boolean;
  provider?: MailProviderType;
  actions: ProposedTriageAction[];
  isExecuting: boolean;
  executionProgress?: string | null;
  onToggleSelect: (threadId: string) => void;
  onToggleAll?: (selectAll: boolean, threadIds?: string[]) => void;
  onMarkAsLegit?: (threadId: string) => void;
  onTrustAlways?: (threadId: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

type ConfirmCategoryFilter = 'all' | 'phishing' | 'spam' | 'relevante';

const VERDICT_META: Record<
  LinkInspectionResult['verdict'],
  { label: string; className: string }
> = {
  coincide_remitente: {
    label: 'Coincide con remitente',
    className: 'text-emerald-700',
  },
  sospechoso: {
    label: 'Destino sospechoso',
    className: 'text-red-700',
  },
  externo: {
    label: 'Dominio externo',
    className: 'text-amber-700',
  },
  inacceso: {
    label: 'Sin respuesta',
    className: 'text-slate-600',
  },
};

export const ConfirmationModal: React.FC<ConfirmationModalProps> = ({
  isOpen,
  provider = 'gmail',
  actions,
  isExecuting,
  executionProgress,
  onToggleSelect,
  onToggleAll,
  onMarkAsLegit,
  onTrustAlways,
  onCancel,
  onConfirm,
}) => {
  const [categoryFilter, setCategoryFilter] = useState<ConfirmCategoryFilter>('all');
  const [sortOrder, setSortOrder] = useState<DateSortOrder>('newest');

  const actionable = useMemo(
    () =>
      actions.filter(
        (a) =>
          a.action === 'TRASH' ||
          a.action === 'SPAM' ||
          a.action === 'LABEL_AND_SUMMARIZE'
      ),
    [actions]
  );

  const counts = useMemo(() => {
    let phishing = 0;
    let spam = 0;
    let relevante = 0;
    for (const item of actionable) {
      const b = getActionFilterBucket(item);
      if (b === 'phishing') phishing += 1;
      else if (b === 'spam') spam += 1;
      else relevante += 1;
    }
    return { all: actionable.length, phishing, spam, relevante };
  }, [actionable]);

  const visibleActionable = useMemo(() => {
    const filtered =
      categoryFilter === 'all'
        ? actionable
        : actionable.filter((a) => getActionFilterBucket(a) === categoryFilter);
    return sortByReceivedDate(filtered, sortOrder);
  }, [actionable, categoryFilter, sortOrder]);

  if (!isOpen) return null;

  const skipped = actions.filter((a) => a.action === 'SKIP');
  const selected = actionable.filter((a) => a.selected);

  const trashCount = selected.filter((a) => a.action === 'TRASH').length;
  const spamCount = selected.filter((a) => a.action === 'SPAM').length;
  const labelCount = selected.filter((a) => a.action === 'LABEL_AND_SUMMARIZE').length;

  const visibleSelectedCount = visibleActionable.filter((a) => a.selected).length;
  const falsePositiveCount = actionable.filter((a) => a.possibleFalsePositive).length;
  const accountLabel =
    provider === 'imap'
      ? 'tu correo'
      : provider === 'microsoft'
      ? 'tu cuenta de Outlook'
      : 'tu cuenta de Gmail';

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
    >
      <div className="bg-white border border-slate-200/90 rounded-2xl max-w-3xl w-full max-h-[90vh] flex flex-col shadow-2xl shadow-slate-900/15 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200/80 flex items-start justify-between gap-4">
          <div>
            <h2
              id="confirm-modal-title"
              className="font-display text-lg font-semibold text-slate-950"
            >
              Confirmar cambios en {accountLabel}
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              Filtra entre Phishing, Spam o Relevantes antes de mover mensajes o aplicar la etiqueta{' '}
              <span className="font-mono text-slate-900">{LABEL_NAME}</span>.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isExecuting}
            aria-label="Cerrar confirmación"
            className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Summary counts & Filter toolbar */}
        <div className="px-6 py-3.5 bg-slate-50/75 border-b border-slate-200/80 space-y-2.5 text-xs text-slate-700 tabular-nums">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                <strong className="text-red-700">{trashCount}</strong> a Papelera (Phishing)
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="text-amber-700">{spamCount}</strong> a Spam (Promoción)
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <strong className="text-emerald-700">{labelCount}</strong> a Resumen y leídos
              </span>
              {skipped.length > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-slate-500">{skipped.length} omitido(s)</span>
                </>
              )}
            </div>

            {onToggleAll && visibleActionable.length > 0 && (
              <button
                type="button"
                disabled={isExecuting}
                onClick={() =>
                  onToggleAll(
                    visibleSelectedCount < visibleActionable.length,
                    visibleActionable.map((v) => v.threadId)
                  )
                }
                className="text-xs font-medium text-blue-700 hover:text-blue-900 underline cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {visibleSelectedCount < visibleActionable.length
                  ? 'Seleccionar visibles'
                  : 'Deseleccionar visibles'}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              className="inline-flex flex-wrap items-center p-1 bg-slate-200/65 rounded-xl gap-0.5"
              role="group"
              aria-label="Filtrar resultados de análisis"
            >
              {(
                [
                  { id: 'all', label: `Todos (${counts.all})` },
                  { id: 'phishing', label: `Phishing (${counts.phishing})` },
                  { id: 'spam', label: `Spam (${counts.spam})` },
                  { id: 'relevante', label: `Relevantes (${counts.relevante})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategoryFilter(tab.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-lg transition-all duration-150 cursor-pointer whitespace-nowrap ${
                    categoryFilter === tab.id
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
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
              <span>{sortOrder === 'newest' ? 'Más reciente primero' : 'Más antiguo primero'}</span>
            </button>
          </div>

          {falsePositiveCount > 0 && (
            <p className="text-xs text-amber-900 bg-amber-50/90 border border-amber-200 rounded-xl px-3.5 py-2">
              Detectamos {falsePositiveCount} posible(s) falso(s) positivo(s) porque sus enlaces coinciden con el dominio real del remitente; se desmarcaron automáticamente para protegerlos.
            </p>
          )}
        </div>

        <div className="overflow-y-auto px-6 py-4 divide-y divide-slate-100">
          {visibleActionable.length === 0 ? (
            <p className="text-sm text-slate-600 py-8 text-center">
              {actionable.length === 0
                ? 'No hay acciones pendientes para aplicar. Los hilos seleccionados ya estaban etiquetados.'
                : 'No hay correos en esta categoría del análisis.'}
            </p>
          ) : (
            visibleActionable.map((item) => {
              const isTrash = item.action === 'TRASH';
              const isSpam = item.action === 'SPAM';
              const checkboxId = `confirm-thread-${item.threadId}`;

              return (
                <div
                  key={item.threadId}
                  className="py-4 flex items-start gap-3.5 hover:bg-slate-50/80 -mx-2 px-2 rounded-xl transition-colors"
                >
                  <input
                    id={checkboxId}
                    type="checkbox"
                    checked={item.selected}
                    disabled={isExecuting}
                    onChange={() => onToggleSelect(item.threadId)}
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 cursor-pointer"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-3">
                      <label
                        htmlFor={checkboxId}
                        className="text-sm font-semibold text-slate-950 truncate cursor-pointer"
                      >
                        {item.subject}
                      </label>
                      <span
                        className={`inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap shrink-0 ${
                          isTrash
                            ? 'text-red-700'
                            : isSpam
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                        }`}
                      >
                        {isTrash && <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
                        {isSpam && <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />}
                        {!isTrash && !isSpam && <Tag className="w-3.5 h-3.5" aria-hidden="true" />}
                        <span>
                          {isTrash
                            ? item.isBlacklisted
                              ? 'Papelera (Lista Negra)'
                              : 'Mover a Papelera (Phishing)'
                            : isSpam
                            ? 'Mover a Spam (Promoción)'
                            : `Etiquetar ${LABEL_NAME}, leer y resumir`}
                        </span>
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5">
                      <span className="truncate max-w-full">
                        De: {item.from} ·{' '}
                        {item.isBlacklisted
                          ? 'Lista Negra'
                          : item.isWhitelisted
                          ? 'Lista Blanca'
                          : item.categoria}
                      </span>
                      {item.receivedAt && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{item.receivedAt}</span>
                        </>
                      )}
                    </div>

                    {item.possibleFalsePositive && (
                      <div className="mt-2 bg-amber-50/90 border border-amber-200 rounded-xl px-3.5 py-2 text-xs text-amber-900">
                        Posible falso positivo: el enlace verificado apunta al dominio oficial del remitente. Se desmarcó para evitar borrar un correo real.
                      </div>
                    )}

                    <p className="text-sm text-slate-700 mt-1.5 leading-relaxed">
                      {item.action === 'LABEL_AND_SUMMARIZE' ? item.resumen : item.razon}
                    </p>

                    {item.linkInspections && item.linkInspections.length > 0 && (
                      <div className="mt-2.5 bg-slate-50/80 border border-slate-200/80 rounded-xl p-3 space-y-2">
                        <p className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                          <Link2 className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                          <span>
                            Destinos de enlaces verificados ({item.linkInspections.length})
                          </span>
                        </p>
                        <ul className="space-y-1.5">
                          {item.linkInspections.map((link, idx) => {
                            const meta = VERDICT_META[link.verdict];
                            return (
                              <li
                                key={`${link.originalUrl}-${idx}`}
                                className="text-xs text-slate-700 border-t border-slate-200/70 pt-1.5 first:border-t-0 first:pt-0"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-mono text-slate-900 break-all">
                                    {link.originalHost || link.originalUrl} →{' '}
                                    {link.finalHost || 'Destino bloqueado'}
                                  </span>
                                  <span className={`font-semibold whitespace-nowrap ${meta.className}`}>
                                    {meta.label}
                                  </span>
                                </div>
                                <p className="text-slate-600 mt-0.5">
                                  {link.note}
                                  {link.redirectCount > 0 &&
                                    ` (${link.redirectCount} ${
                                      link.redirectCount === 1 ? 'redirección' : 'redirecciones'
                                    })`}
                                  {link.statusCode !== null && ` · HTTP ${link.statusCode}`}
                                </p>
                                {link.pageTitle && (
                                  <p className="text-slate-700 mt-0.5 truncate">
                                    Página: &ldquo;{link.pageTitle}&rdquo;
                                  </p>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}

                    {isTrash && (onMarkAsLegit || onTrustAlways) && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-4">
                        {onMarkAsLegit && (
                          <button
                            type="button"
                            disabled={isExecuting}
                            onClick={() => onMarkAsLegit(item.threadId)}
                            className="text-xs font-medium text-blue-700 hover:text-blue-900 underline cursor-pointer disabled:opacity-50"
                          >
                            No es phishing · Resumir como seguro
                          </button>
                        )}
                        {onTrustAlways && (
                          <button
                            type="button"
                            disabled={isExecuting}
                            onClick={() => onTrustAlways(item.threadId)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-900 underline cursor-pointer disabled:opacity-50"
                          >
                            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Confiar siempre (Lista Blanca)</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200/80 bg-slate-50/75 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-600 flex items-center gap-1.5">
            <ShieldAlert className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
            <span>
              Esta acción modificará los hilos seleccionados en {accountLabel} y registrará el phishing confirmado en Lista Negra.
            </span>
          </p>
          <div className="flex items-center gap-3 ml-auto">
            <button
              type="button"
              onClick={onCancel}
              disabled={isExecuting}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={isExecuting || selected.length === 0}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-xl shadow-[0_1px_2px_rgba(37,99,235,0.2)] hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
            >
              <Check className="w-4 h-4" aria-hidden="true" />
              <span>
                {isExecuting
                  ? executionProgress || 'Aplicando...'
                  : `Confirmar y aplicar (${selected.length})`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
