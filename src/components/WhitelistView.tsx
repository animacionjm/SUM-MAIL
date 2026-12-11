import React, { useState } from 'react';
import { Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { WhitelistEntry } from '../types/mail';
import { estaEnListaBlanca, validateWhitelistPattern } from '../utils/triageEngine';

interface WhitelistViewProps {
  entries: WhitelistEntry[];
  onAddEntry: (pattern: string, note: string) => void;
  onRemoveEntry: (id: string) => void;
}

export const WhitelistView: React.FC<WhitelistViewProps> = ({
  entries,
  onAddEntry,
  onRemoveEntry,
}) => {
  const [patternInput, setPatternInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [testSender, setTestSender] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const result = validateWhitelistPattern(patternInput);
    if (!result.valid) {
      setFormError(result.error || 'Patrón inválido.');
      return;
    }

    const duplicate = entries.some(
      (entry) => entry.pattern.toLowerCase() === result.normalized
    );
    if (duplicate) {
      setFormError(`"${result.normalized}" ya está registrado en la lista blanca.`);
      return;
    }

    onAddEntry(result.normalized, noteInput.trim() || 'Remitente de confianza');
    setPatternInput('');
    setNoteInput('');
    setFormError(null);
  };

  const testMatch =
    testSender.trim().length > 0 ? estaEnListaBlanca(testSender, entries) : null;

  return (
    <section aria-label="Lista Blanca" className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* Add Form + Tester */}
      <div className="lg:col-span-5 space-y-5">
        <form
          onSubmit={handleSubmit}
          noValidate
          className="bg-white border border-slate-200/85 rounded-2xl p-6 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-4"
        >
          <div>
            <h2 className="font-display text-base font-semibold text-slate-950">
              Agregar a Lista Blanca
            </h2>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Los correos de estos remitentes reciben la etiqueta IA-Resumidos y pasan al Resumen Diario sin consumir análisis de IA.
            </p>
          </div>

          <div>
            <label
              htmlFor="whitelist-pattern"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Correo o dominio (@empresa.com)
            </label>
            <input
              id="whitelist-pattern"
              type="text"
              value={patternInput}
              onChange={(e) => {
                setPatternInput(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="ej. equipo@empresa.mx o @empresa.mx"
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
            {formError && (
              <p role="alert" className="text-xs text-red-700 mt-1.5">
                {formError}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="whitelist-note"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Nota (opcional)
            </label>
            <input
              id="whitelist-note"
              type="text"
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder="ej. Facturación o equipo interno"
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <button
            type="submit"
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm font-medium text-white bg-blue-600 rounded-xl shadow-[0_1px_2px_rgba(37,99,235,0.2)] hover:bg-blue-700 transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Agregar regla</span>
          </button>
        </form>

        {/* Live Tester */}
        <div className="bg-white border border-slate-200/85 rounded-2xl p-6 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-3">
          <label
            htmlFor="whitelist-tester"
            className="block font-display text-sm font-semibold text-slate-950"
          >
            Probar coincidencia de remitente
          </label>
          <input
            id="whitelist-tester"
            type="text"
            value={testSender}
            onChange={(e) => setTestSender(e.target.value)}
            placeholder="ej. Stripe <facturacion@stripe.com>"
            className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
          />
          {testMatch !== null && (
            <p
              className={`text-xs font-medium ${
                testMatch ? 'text-emerald-700' : 'text-slate-600'
              }`}
            >
              {testMatch
                ? 'Coincide con la lista blanca: se etiquetará y guardará directamente.'
                : 'No coincide: se enviará a análisis con Gemini.'}
            </p>
          )}
        </div>
      </div>

      {/* Rules List */}
      <div className="lg:col-span-7 bg-white border border-slate-200/85 rounded-2xl overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="px-6 py-4 border-b border-slate-200/80 bg-slate-50/50 flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-slate-950">
            Reglas activas ({entries.length})
          </h2>
        </div>

        {entries.length === 0 ? (
          <div className="px-6 py-14 text-center text-sm text-slate-500">
            <div className="w-11 h-11 rounded-2xl bg-slate-100 flex items-center justify-center mx-auto mb-3">
              <ShieldCheck className="w-5 h-5 text-slate-400" aria-hidden="true" />
            </div>
            <p className="font-medium text-slate-900">No hay remitentes en la lista blanca todavía</p>
            <p className="text-xs text-slate-400 mt-1">
              Agrega direcciones o dominios de confianza usando el formulario.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100" data-testid="whitelist-entries">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className="px-6 py-4 flex items-center justify-between gap-4 hover:bg-slate-50/80 transition-colors"
              >
                <div className="min-w-0">
                  <p className="text-sm font-mono font-medium text-slate-900 truncate">
                    {entry.pattern}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5 truncate tabular-nums">
                    {entry.note} <span aria-hidden="true">·</span> Agregado {entry.addedAt}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onRemoveEntry(entry.id)}
                  aria-label={`Eliminar ${entry.pattern} de lista blanca`}
                  className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-colors cursor-pointer shrink-0"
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
