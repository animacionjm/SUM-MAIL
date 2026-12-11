import React, { useState } from 'react';
import { Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { BlacklistEntry } from '../types/mail';
import { estaEnListaNegra, validateSenderPattern } from '../utils/triageEngine';

interface BlacklistViewProps {
  entries: BlacklistEntry[];
  onAddEntry: (pattern: string, reason: string) => void;
  onRemoveEntry: (id: string) => void;
}

export const BlacklistView: React.FC<BlacklistViewProps> = ({
  entries,
  onAddEntry,
  onRemoveEntry,
}) => {
  const [patternInput, setPatternInput] = useState('');
  const [reasonInput, setReasonInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [testSender, setTestSender] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const result = validateSenderPattern(patternInput);
    if (!result.valid) {
      setFormError(result.error || 'Patrón inválido.');
      return;
    }

    const duplicate = entries.some(
      (entry) => entry.pattern.toLowerCase() === result.normalized
    );
    if (duplicate) {
      setFormError(`"${result.normalized}" ya está registrado en la lista negra.`);
      return;
    }

    onAddEntry(
      result.normalized,
      reasonInput.trim() || 'Bloqueado manualmente por phishing'
    );
    setPatternInput('');
    setReasonInput('');
    setFormError(null);
  };

  const testMatch =
    testSender.trim().length > 0 ? estaEnListaNegra(testSender, entries) : null;

  return (
    <section
      aria-label="Lista Negra"
      className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start"
    >
      {/* Add Form + Tester */}
      <div className="lg:col-span-5 space-y-6">
        <form
          onSubmit={handleSubmit}
          noValidate
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Agregar a Lista Negra
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Los correos detectados como phishing se registran aquí automáticamente para enviar futuros mensajes de estos remitentes directo a la Papelera sin gastar IA.
            </p>
          </div>

          <div>
            <label
              htmlFor="blacklist-pattern"
              className="block text-sm font-medium text-slate-700 mb-1.5"
            >
              Correo o dominio (@dominio-sospechoso.com)
            </label>
            <input
              id="blacklist-pattern"
              type="text"
              value={patternInput}
              onChange={(e) => {
                setPatternInput(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="ej. alerta@banco-falso.xyz o @phishing.top"
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
            />
            {formError && (
              <p role="alert" className="text-xs text-red-700 mt-1.5">
                {formError}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="blacklist-reason"
              className="block text-sm font-medium text-slate-700 mb-1.5"
            >
              Motivo (opcional)
            </label>
            <input
              id="blacklist-reason"
              type="text"
              value={reasonInput}
              onChange={(e) => setReasonInput(e.target.value)}
              placeholder="ej. Suplantación de banco o enlaces fraudulentos"
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>

          <button
            type="submit"
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-red-700 rounded-lg hover:bg-red-800 transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Bloquear remitente</span>
          </button>
        </form>

        {/* Live Tester */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <label
            htmlFor="blacklist-tester"
            className="block font-display text-sm font-semibold text-slate-900"
          >
            Verificar remitente bloqueado
          </label>
          <input
            id="blacklist-tester"
            type="text"
            value={testSender}
            onChange={(e) => setTestSender(e.target.value)}
            placeholder="ej. Seguridad <alerta@banco-falso.xyz>"
            className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
          />
          {testMatch !== null && (
            <p
              className={`text-xs font-medium ${
                testMatch ? 'text-red-700' : 'text-slate-600'
              }`}
            >
              {testMatch
                ? 'Bloqueado en lista negra: se propondrá mover a Papelera al instante.'
                : 'No figura en lista negra: pasará a análisis normal.'}
            </p>
          )}
        </div>
      </div>

      {/* Blocked Senders List */}
      <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Remitentes de phishing registrados ({entries.length})
          </h2>
        </div>

        {entries.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-slate-500">
            <ShieldAlert className="w-8 h-8 text-slate-300 mx-auto mb-2" aria-hidden="true" />
            <p>No hay remitentes registrados en la lista negra todavía.</p>
            <p className="text-xs text-slate-400 mt-1">
              Cada correo confirmado como PHISHING se agregará aquí automáticamente.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-200" data-testid="blacklist-entries">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-slate-50/70"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-mono font-medium text-slate-900 truncate">
                      {entry.pattern}
                    </p>
                    <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200">
                      {entry.source === 'auto' ? 'Phishing IA' : 'Manual'}
                    </span>
                    {entry.hits > 0 && (
                      <span className="text-xs text-slate-500 tabular-nums">
                        · {entry.hits} {entry.hits === 1 ? 'detección' : 'detecciones'}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 truncate">
                    {entry.reason} · Registrado {entry.addedAt}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onRemoveEntry(entry.id)}
                  aria-label={`Eliminar ${entry.pattern} de lista negra`}
                  className="p-2 text-slate-500 hover:text-red-700 rounded-lg transition-colors cursor-pointer shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
};
