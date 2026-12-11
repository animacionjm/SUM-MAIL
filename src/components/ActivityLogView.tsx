import React, { useMemo, useState } from 'react';
import { Clock, Terminal, Trash2 } from 'lucide-react';
import { ActivityLogEntry, LogRetentionDays, LogTag } from '../types/mail';
import {
  DEFAULT_LOG_MAX_ENTRIES,
  DEFAULT_LOG_RETENTION_DAYS,
  getRetentionOptionLabel,
  LOG_RETENTION_OPTIONS,
} from '../utils/logRetention';

interface ActivityLogViewProps {
  logs: ActivityLogEntry[];
  retentionDays?: LogRetentionDays;
  maxEntries?: number;
  onChangeRetentionDays?: (days: LogRetentionDays) => void;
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
  retentionDays = DEFAULT_LOG_RETENTION_DAYS,
  maxEntries = DEFAULT_LOG_MAX_ENTRIES,
  onChangeRetentionDays,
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
      <div className="bg-white border border-slate-200/85 rounded-2xl p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex flex-wrap items-center p-1 bg-slate-100/90 rounded-xl gap-0.5"
          role="group"
          aria-label="Filtrar eventos del registro"
        >
          {LOG_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all duration-150 whitespace-nowrap cursor-pointer ${
                filter === f.id
                  ? 'bg-white text-slate-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 ml-auto">
          {onChangeRetentionDays && (
            <div className="inline-flex items-center gap-2 bg-white border border-slate-200/90 rounded-xl px-3 py-1.5">
              <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
              <label
                htmlFor="log-retention-select"
                className="text-xs font-medium text-slate-600 whitespace-nowrap"
              >
                Limpieza automática:
              </label>
              <select
                id="log-retention-select"
                value={retentionDays}
                onChange={(e) =>
                  onChangeRetentionDays(Number(e.target.value) as LogRetentionDays)
                }
                className="text-xs font-medium text-slate-900 bg-transparent focus:outline-none cursor-pointer"
              >
                {LOG_RETENTION_OPTIONS.map((opt) => (
                  <option key={opt.days} value={opt.days}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {logs.length > 0 && (
            <button
              type="button"
              onClick={onClearLogs}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200/90 rounded-xl hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Trash2 className="w-4 h-4 text-slate-500" aria-hidden="true" />
              <span>Limpiar registro</span>
            </button>
          )}
        </div>
      </div>

      <div className="bg-white border border-slate-200/85 rounded-2xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="px-6 py-4 border-b border-slate-200/80 bg-slate-50/50 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-sm font-semibold text-slate-950">
            Registro de ejecución ({filteredLogs.length})
          </h2>
          <span className="text-xs text-slate-500">
            Limpieza automática: {getRetentionOptionLabel(retentionDays).toLowerCase()} · Máx. {maxEntries} eventos
          </span>
        </div>

        {filteredLogs.length === 0 ? (
          <div className="px-6 py-14 text-center text-sm text-slate-500">
            <div className="w-11 h-11 rounded-2xl bg-slate-100 flex items-center justify-center mx-auto mb-3">
              <Terminal className="w-5 h-5 text-slate-400" aria-hidden="true" />
            </div>
            <p className="font-medium text-slate-900">Aún no hay eventos registrados</p>
            <p className="text-xs text-slate-400 mt-1">
              Aquí verás cada clasificación, bloqueo y envío a Papelera.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 font-mono text-xs" data-testid="activity-log">
            {filteredLogs.map((log) => (
              <li key={log.id} className="px-6 py-3.5 hover:bg-slate-50/80 transition-colors">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-400 tabular-nums">{log.timestamp}</span>
                  <span className={`font-semibold ${getTagColor(log.tag)}`}>
                    [{log.tag}]
                  </span>
                  <span className="text-slate-900 font-medium">{log.subject}</span>
                </div>
                <p className="text-slate-600 mt-1 font-sans text-xs leading-relaxed">
                  De: {log.from} <span aria-hidden="true">·</span> {log.detail}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
};
