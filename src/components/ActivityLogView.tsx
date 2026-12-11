import React, { useMemo, useState } from 'react';
import { Terminal, Trash2 } from 'lucide-react';
import { ActivityLogEntry, LogTag } from '../types/mail';

interface ActivityLogViewProps {
  logs: ActivityLogEntry[];
  onClearLogs: () => void;
}

const LOG_FILTERS: Array<{ id: 'ALL' | LogTag; label: string }> = [
  { id: 'ALL', label: 'Todos' },
  { id: 'GUARDADO PARA RESUMEN', label: 'Guardados' },
  { id: 'LISTA BLANCA', label: 'Lista Blanca' },
  { id: 'ELIMINADO - PHISHING', label: 'Phishing' },
  { id: 'LISTA NEGRA', label: 'Lista Negra' },
  { id: 'SPAM - PROMOCIÓN', label: 'Promoción' },
  { id: 'ELIMINADO DE BANDEJA', label: 'Eliminados' },
  { id: 'OMITIDO - YA ETIQUETADO', label: 'Omitidos' },
];

export const ActivityLogView: React.FC<ActivityLogViewProps> = ({
  logs,
  onClearLogs,
}) => {
  const [filter, setFilter] = useState<'ALL' | LogTag>('ALL');

  const filteredLogs = useMemo(() => {
    if (filter === 'ALL') return logs;
    return logs.filter((entry) => entry.tag === filter);
  }, [logs, filter]);

  const getTagColor = (tag: LogTag) => {
    switch (tag) {
      case 'ELIMINADO - PHISHING':
      case 'LISTA NEGRA':
      case 'ELIMINADO DE BANDEJA':
      case 'ERROR - ANÁLISIS':
        return 'text-red-700';
      case 'SPAM - PROMOCIÓN':
        return 'text-amber-700';
      case 'GUARDADO PARA RESUMEN':
      case 'LISTA BLANCA':
        return 'text-emerald-700';
      default:
        return 'text-slate-600';
    }
  };

  return (
    <section aria-label="Registro de ejecución" className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex flex-wrap items-center p-1 bg-slate-100 rounded-lg gap-1"
          role="group"
          aria-label="Filtrar eventos del registro"
        >
          {LOG_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                filter === f.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {logs.length > 0 && (
          <button
            type="button"
            onClick={onClearLogs}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <Trash2 className="w-4 h-4" aria-hidden="true" />
            <span>Limpiar registro</span>
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold text-slate-900">
            Registro de ejecución ({filteredLogs.length})
          </h2>
          <span className="text-xs text-slate-500">Historial cronológico de acciones</span>
        </div>

        {filteredLogs.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-500">
            <Terminal className="w-8 h-8 text-slate-300 mx-auto mb-2" aria-hidden="true" />
            <p>Aún no hay eventos registrados.</p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-200 font-mono text-xs" data-testid="activity-log">
            {filteredLogs.map((log) => (
              <li key={log.id} className="px-5 py-3 hover:bg-slate-50/70">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-500 tabular-nums">{log.timestamp}</span>
                  <span className={`font-semibold ${getTagColor(log.tag)}`}>
                    [{log.tag}]
                  </span>
                  <span className="text-slate-900 font-medium">{log.subject}</span>
                </div>
                <p className="text-slate-600 mt-1 font-sans text-xs">
                  De: {log.from} · {log.detail}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
};
