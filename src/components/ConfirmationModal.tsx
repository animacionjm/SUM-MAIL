import React from 'react';
import {
  AlertTriangle,
  Check,
  Link2,
  ShieldAlert,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { LinkInspectionResult, ProposedTriageAction } from '../types/mail';
import { LABEL_NAME } from '../utils/triageEngine';

interface ConfirmationModalProps {
  isOpen: boolean;
  actions: ProposedTriageAction[];
  isExecuting: boolean;
  executionProgress?: string | null;
  onToggleSelect: (threadId: string) => void;
  onToggleAll?: (selectAll: boolean) => void;
  onMarkAsLegit?: (threadId: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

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
  actions,
  isExecuting,
  executionProgress,
  onToggleSelect,
  onToggleAll,
  onMarkAsLegit,
  onCancel,
  onConfirm,
}) => {
  if (!isOpen) return null;

  const actionable = actions.filter(
    (a) => a.action === 'TRASH' || a.action === 'SPAM' || a.action === 'LABEL_AND_SUMMARIZE'
  );
  const skipped = actions.filter((a) => a.action === 'SKIP');
  const selected = actionable.filter((a) => a.selected);

  const trashCount = selected.filter((a) => a.action === 'TRASH').length;
  const spamCount = selected.filter((a) => a.action === 'SPAM').length;
  const labelCount = selected.filter((a) => a.action === 'LABEL_AND_SUMMARIZE').length;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full max-h-[88vh] flex flex-col shadow-xl">
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div>
            <h2
              id="confirm-modal-title"
              className="font-display text-lg font-semibold text-slate-900"
            >
              Confirmar cambios en tu cuenta de Gmail
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              Revisa las acciones propuestas antes de mover mensajes o aplicar la etiqueta{' '}
              <span className="font-mono text-slate-900">{LABEL_NAME}</span>.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isExecuting}
            aria-label="Cerrar confirmación"
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Summary counts */}
        <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-700 tabular-nums">
          <div className="flex flex-wrap items-center gap-4">
            <span>
              <strong className="text-red-700">{trashCount}</strong> a Papelera (Phishing)
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="text-amber-700">{spamCount}</strong> a Spam (Promoción)
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="text-emerald-700">{labelCount}</strong> con etiqueta {LABEL_NAME} y leídos
            </span>
            {skipped.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-slate-500">
                  {skipped.length} omitido(s) por ya tener etiqueta
                </span>
              </>
            )}
          </div>
          {onToggleAll && actionable.length > 0 && (
            <button
              type="button"
              disabled={isExecuting}
              onClick={() => onToggleAll(selected.length < actionable.length)}
              className="text-xs font-medium text-blue-700 hover:text-blue-900 underline cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {selected.length < actionable.length
                ? 'Seleccionar todo'
                : 'Deseleccionar todo'}
            </button>
          )}
        </div>

        <div className="overflow-y-auto px-6 py-4 divide-y divide-slate-200">
          {actionable.length === 0 ? (
            <p className="text-sm text-slate-600 py-4">
              No hay acciones pendientes para aplicar. Los hilos seleccionados ya estaban etiquetados.
            </p>
          ) : (
            actionable.map((item) => {
              const isTrash = item.action === 'TRASH';
              const isSpam = item.action === 'SPAM';
              const checkboxId = `confirm-thread-${item.threadId}`;

              return (
                <div
                  key={item.threadId}
                  className="py-3.5 flex items-start gap-3.5 hover:bg-slate-50/70 -mx-2 px-2 rounded-lg transition-colors"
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
                        className="text-sm font-semibold text-slate-900 truncate cursor-pointer"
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
                            : `Etiquetar ${LABEL_NAME}, marcar leído y resumir`}
                        </span>
                      </span>
                    </div>

                    <p className="text-xs text-slate-500 mt-0.5 truncate">
                      De: {item.from} ·{' '}
                      {item.isBlacklisted
                        ? 'Lista Negra'
                        : item.isWhitelisted
                        ? 'Lista Blanca'
                        : item.categoria}
                    </p>

                    <p className="text-sm text-slate-700 mt-1.5 leading-relaxed">
                      {item.action === 'LABEL_AND_SUMMARIZE' ? item.resumen : item.razon}
                    </p>

                    {item.linkInspections && item.linkInspections.length > 0 && (
                      <div className="mt-2.5 bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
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
                                className="text-xs text-slate-700 border-t border-slate-200/80 pt-1.5 first:border-t-0 first:pt-0"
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

                    {isTrash && onMarkAsLegit && (
                      <div className="mt-2">
                        <button
                          type="button"
                          disabled={isExecuting}
                          onClick={() => onMarkAsLegit(item.threadId)}
                          className="text-xs font-medium text-blue-700 hover:text-blue-900 underline cursor-pointer disabled:opacity-50"
                        >
                          No es phishing · Resumir como seguro
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 rounded-b-xl flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-600 flex items-center gap-1.5">
            <ShieldAlert className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
            <span>
              Esta acción modificará los hilos en Gmail y registrará los remitentes de phishing en Lista Negra.
            </span>
          </p>
          <div className="flex items-center gap-3 ml-auto">
            <button
              type="button"
              onClick={onCancel}
              disabled={isExecuting}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={isExecuting || selected.length === 0}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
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
