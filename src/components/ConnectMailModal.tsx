import React, { useState } from 'react';
import { Loader2, Mail, ShieldCheck, X } from 'lucide-react';
import { validateImapHostname } from '../utils/linkSecurity';

interface ConnectMailModalProps {
  isOpen: boolean;
  isConnecting: boolean;
  errorMessage: string | null;
  onConnectImap: (params: {
    email: string;
    password: string;
    host: string;
    port: number;
    secure: boolean;
    label: string;
  }) => Promise<void>;
  onConnectGoogleInstead: () => void;
  onClose: () => void;
}

type ProviderPresetId = 'outlook' | 'yahoo' | 'icloud' | 'zoho' | 'custom';

const PROVIDER_PRESETS: Array<{
  id: ProviderPresetId;
  label: string;
  host: string;
  port: number;
  secure: boolean;
  tip: string;
}> = [
  {
    id: 'outlook',
    label: 'Outlook / Hotmail',
    host: 'outlook.office365.com',
    port: 993,
    secure: true,
    tip: 'Si tienes verificación en 2 pasos en Microsoft, genera una contraseña de aplicación en tu cuenta.',
  },
  {
    id: 'yahoo',
    label: 'Yahoo Mail',
    host: 'imap.mail.yahoo.com',
    port: 993,
    secure: true,
    tip: 'Yahoo requiere crear una contraseña de aplicación desde Seguridad de cuenta.',
  },
  {
    id: 'icloud',
    label: 'iCloud Mail',
    host: 'imap.mail.me.com',
    port: 993,
    secure: true,
    tip: 'Usa una contraseña específica de aplicación generada en appleid.apple.com.',
  },
  {
    id: 'zoho',
    label: 'Zoho Mail',
    host: 'imap.zoho.com',
    port: 993,
    secure: true,
    tip: 'Habilita el acceso IMAP en la configuración de Zoho Mail (puerto 993).',
  },
  {
    id: 'custom',
    label: 'Otro servidor IMAP',
    host: '',
    port: 993,
    secure: true,
    tip: 'Ingresa el servidor IMAP de tu dominio corporativo o proveedor (puerto 993 SSL o 143 STARTTLS).',
  },
];

export const ConnectMailModal: React.FC<ConnectMailModalProps> = ({
  isOpen,
  isConnecting,
  errorMessage,
  onConnectImap,
  onConnectGoogleInstead,
  onClose,
}) => {
  const [preset, setPreset] = useState<ProviderPresetId>('outlook');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [host, setHost] = useState('outlook.office365.com');
  const [port, setPort] = useState<number>(993);
  const [localError, setLocalError] = useState<string | null>(null);

  if (!isOpen) return null;

  const currentPreset = PROVIDER_PRESETS.find((p) => p.id === preset) || PROVIDER_PRESETS[0];

  const handleSelectPreset = (id: ProviderPresetId) => {
    setPreset(id);
    const found = PROVIDER_PRESETS.find((p) => p.id === id);
    if (found) {
      if (found.host) setHost(found.host);
      else if (preset !== 'custom') setHost('');
      setPort(found.port);
    }
    setLocalError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setLocalError('Ingresa una dirección de correo electrónico válida.');
      return;
    }
    if (!password) {
      setLocalError('Ingresa tu contraseña o contraseña de aplicación.');
      return;
    }
    const hostValidation = validateImapHostname(host, port);
    if (!hostValidation.valid) {
      setLocalError(hostValidation.reason || 'Servidor IMAP inválido.');
      return;
    }

    await onConnectImap({
      email: trimmedEmail,
      password,
      host: hostValidation.host,
      port,
      secure: port === 993,
      label: currentPreset.label,
    });
  };

  const displayError = localError || errorMessage;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-mail-modal-title"
    >
      <div className="bg-white border border-slate-200/90 rounded-2xl max-w-lg w-full max-h-[90vh] flex flex-col shadow-2xl shadow-slate-900/15 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200/80 flex items-start justify-between gap-4">
          <div>
            <h2
              id="connect-mail-modal-title"
              className="font-display text-lg font-semibold text-slate-950"
            >
              Conectar otro correo (IMAP)
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              Conecta cuentas de Outlook, Yahoo, iCloud, Zoho o tu propio dominio.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isConnecting}
            aria-label="Cerrar ventana de conexión"
            className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="overflow-y-auto px-6 py-5 space-y-4">
          {/* Provider presets */}
          <div>
            <p className="text-xs font-medium text-slate-700 mb-2">Proveedor de correo</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {PROVIDER_PRESETS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectPreset(item.id)}
                  className={`px-3 py-2.5 text-xs font-medium rounded-xl border text-left transition-colors cursor-pointer ${
                    preset === item.id
                      ? 'bg-blue-50/90 border-blue-600 text-blue-950 shadow-xs'
                      : 'bg-white border-slate-200/90 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <p className="text-xs text-slate-600 bg-slate-50/90 border border-slate-200/80 rounded-xl px-3.5 py-2.5 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{currentPreset.tip}</span>
          </p>

          {displayError && (
            <div
              role="alert"
              className="text-xs text-red-900 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5"
            >
              {displayError}
            </div>
          )}

          <div>
            <label htmlFor="imap-email" className="block text-xs font-medium text-slate-700 mb-1.5">
              Correo electrónico
            </label>
            <input
              id="imap-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nombre@outlook.com"
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div>
            <label htmlFor="imap-password" className="block text-xs font-medium text-slate-700 mb-1.5">
              Contraseña o contraseña de aplicación
            </label>
            <input
              id="imap-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••••"
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
            <p className="text-[11px] text-slate-500 mt-1.5">
              Tu contraseña no se guarda en el navegador ni en disco; se mantiene solo durante tu sesión activa.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
            <div className="sm:col-span-3">
              <label htmlFor="imap-host" className="block text-xs font-medium text-slate-700 mb-1.5">
                Servidor IMAP
              </label>
              <input
                id="imap-host"
                type="text"
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="imap.tudominio.com"
                className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="imap-port" className="block text-xs font-medium text-slate-700 mb-1.5">
                Puerto
              </label>
              <select
                id="imap-port"
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className="w-full px-3 py-2.5 text-sm font-mono bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              >
                <option value={993}>993 (SSL)</option>
                <option value={143}>143 (TLS)</option>
              </select>
            </div>
          </div>

          <div className="pt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => {
                onClose();
                onConnectGoogleInstead();
              }}
              className="text-xs font-medium text-blue-700 hover:text-blue-900 underline cursor-pointer"
            >
              ¿Usas Gmail? Conectar cuenta Google
            </button>

            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={onClose}
                disabled={isConnecting}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isConnecting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-xl shadow-[0_1px_2px_rgba(37,99,235,0.2)] hover:bg-blue-700 disabled:opacity-50 transition-colors cursor-pointer"
              >
                {isConnecting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    <span>Conectando...</span>
                  </>
                ) : (
                  <>
                    <Mail className="w-4 h-4" aria-hidden="true" />
                    <span>Conectar bandeja</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
