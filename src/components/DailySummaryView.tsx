import React, { useMemo, useState } from 'react';
import { Check, Copy, ExternalLink, FileText, Search, Trash2 } from 'lucide-react';
import { DailySummaryItem } from '../types/mail';
import { formatSummaryMarkdown } from '../utils/triageEngine';

interface DailySummaryViewProps {
  summaries: DailySummaryItem[];
  onClearSummaries: () => void;
  onGoToInbox: () => void;
}

type SummaryFilter = 'all' | 'importante' | 'gemini' | 'lista_blanca';

export const DailySummaryView: React.FC<DailySummaryViewProps> = ({
  summaries,
  onClearSummaries,
  onGoToInbox,
}) => {
  const [query, setQuery] = useState('');
  const [originFilter, setOriginFilter] = useState<SummaryFilter>('all');
  const [copied, setCopied] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return summaries.filter((item) => {
      const effectiveCategory =
        item.categoria || (item.origen === 'lista_blanca' ? 'IMPORTANTE' : 'INFORMATIVO');

      if (originFilter === 'importante' && effectiveCategory !== 'IMPORTANTE') {
        return false;
      }
      if (originFilter === 'gemini' && item.origen !== 'gemini') {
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
  }, [summaries, query, originFilter]);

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

  return (
    <section aria-label="Resumen Diario" className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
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
              placeholder="Buscar por asunto, remitente o resumen..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>

          <div
            className="inline-flex flex-wrap items-center p-1 bg-slate-100 rounded-lg"
            role="group"
            aria-label="Filtrar por categoría u origen"
          >
            {(
              [
                { id: 'all', label: 'Todos' },
                { id: 'importante', label: 'Importantes' },
                { id: 'gemini', label: 'Gemini' },
                { id: 'lista_blanca', label: 'Lista Blanca' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setOriginFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  originFilter === tab.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={handleCopyMarkdown}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            {copied ? (
              <Check className="w-4 h-4 text-emerald-600" aria-hidden="true" />
            ) : (
              <Copy className="w-4 h-4" aria-hidden="true" />
            )}
            <span>{copied ? 'Copiado' : 'Copiar Markdown'}</span>
          </button>

          {summaries.length > 0 && (
            <button
              type="button"
              onClick={onClearSummaries}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-red-700 bg-white border border-slate-300 rounded-lg hover:bg-red-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
              <span>Limpiar</span>
            </button>
          )}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Resumen Diario ({filtered.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Correos clasificados para seguimiento con etiqueta IA-Resumidos.
            </p>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <FileText className="w-8 h-8 text-slate-300 mx-auto mb-3" aria-hidden="true" />
            <p className="text-sm font-medium text-slate-900">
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
                className="mt-4 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer"
              >
                Ir a Bandeja
              </button>
            )}
          </div>
        ) : (
          <ul className="divide-y divide-slate-200" data-testid="summary-list">
            {filtered.map((item) => {
              const effectiveCategory =
                item.categoria ||
                (item.origen === 'lista_blanca' ? 'IMPORTANTE' : 'INFORMATIVO');
              const isImportant = effectiveCategory === 'IMPORTANTE';

              return (
                <li
                  key={item.id}
                  className={`px-6 py-4 transition-colors ${
                    isImportant
                      ? 'border-l-4 border-l-blue-600 bg-blue-50/25 hover:bg-blue-50/40'
                      : 'hover:bg-slate-50/70'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2.5">
                        {isImportant ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded bg-blue-600 text-white text-[11px] font-bold tracking-wider uppercase shrink-0">
                            IMPORTANTE
                          </span>
                        ) : (
                          <span className="text-[11px] font-normal text-slate-400 uppercase tracking-normal shrink-0">
                            Informativo
                          </span>
                        )}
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
                    <a
                      href={item.enlace}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-800 whitespace-nowrap shrink-0"
                    >
                      <span>Abrir hilo</span>
                      <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                    </a>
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
