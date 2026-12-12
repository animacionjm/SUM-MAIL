import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  Mail,
  ShieldCheck,
  X,
} from 'lucide-react';
import { validateImapHostname } from '../utils/linkSecurity';
import {
  IMAP_PROVIDER_PRESETS,
  ImapProviderPresetId,
  inferImapProviderFromEmail,
  isGmailAddress,
  isMicrosoftOAuthOnlyHost,
  parseImapHostInput,
} from '../utils/imapHelpers';

interface ConnectMailModalProps {
  isOpen: boolean;
  isConnecting: boolean;
  isConnectingMicrosoft?: boolean;
  microsoftConfigured?: boolean;
  microsoftRedirectUri?: string;
  errorMessage: string | null;
  onClearError?: () => void;
  onConnectImap: (params: {
    email: string;
    username?: string;
    password: string;
    host: string;
    port: number;
    secure: boolean;
    label: string;
  }) => Promise<boolean | void>;
  onConnectMicrosoft?: () => void;
  onConnectGoogleInstead: () => void;
  onClose: () => void;
}

export const ConnectMailModal: React.FC<ConnectMailModalProps> = ({
  isOpen,
  isConnecting,
  isConnectingMicrosoft = false,
  microsoftConfigured = false,
  microsoftRedirectUri = '',
  errorMessage,
  onClearError,
  onConnectImap,
  onConnectMicrosoft,
  onConnectGoogleInstead,
  onClose,
}) => {
  const [preset, setPreset] = useState<ImapProviderPresetId>('yahoo');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [host, setHost] = useState('imap.mail.yahoo.com');
  const [hostEditedManually, setHostEditedManually] = useState(false);
  const [port, setPort] = useState<number>(993);
  const [localError, setLocalError] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);

  const effectiveRedirectUri =
    microsoftRedirectUri ||
    (typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : '/auth/callback');

  const handleCopyRedirectUri = async () => {
    try {
      await navigator.clipboard.writeText(effectiveRedirectUri);
      setCopiedUri(true);
      setTimeout(() => setCopiedUri(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  useEffect(() => {
    if (!isOpen) {
      setPassword('');
      setShowPassword(false);
      setLocalError(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const currentPreset =
    IMAP_PROVIDER_PRESETS.find((p) => p.id === preset) || IMAP_PROVIDER_PRESETS[0];
  const parsedCurrentHost = parseImapHostInput(host, port);
  const microsoftOAuthBlocked =
    preset === 'outlook' || isMicrosoftOAuthOnlyHost(parsedCurrentHost.host);
  const gmailTyped = isGmailAddress(email);

  const clearErrors = () => {
    if (localError) setLocalError(null);
    if (errorMessage && onClearError) onClearError();
  };

  const handleSelectPreset = (id: ImapProviderPresetId) => {
    setPreset(id);
    setHostEditedManually(false);
    const found = IMAP_PROVIDER_PRESETS.find((p) => p.id === id);
    if (found) {
      if (found.host) setHost(found.host);
      else if (preset !== 'custom') setHost('');
      setPort(found.port);
    }
    clearErrors();
  };

  const handleEmailChange = (nextEmail: string) => {
    setEmail(nextEmail);
    clearErrors();

    if (!hostEditedManually) {
      const inferred = inferImapProviderFromEmail(nextEmail);
      if (inferred) {
        setPreset(inferred.presetId);
        setHost(inferred.host);
        setPort(inferred.port);
      }
    }
  };

  const handleHostChange = (nextHost: string) => {
    setHost(nextHost);
    setHostEditedManually(true);
    clearErrors();
  };

  const handleHostBlur = () => {
    if (!host.trim()) return;
    const parsed = parseImapHostInput(host, port);
    if (parsed.host !== host.trim().toLowerCase()) {
      setHost(parsed.host);
    }
    if ((parsed.port === 993 || parsed.port === 143) && parsed.port !== port) {
      setPort(parsed.port);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearErrors();

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setLocalError('Ingresa una dirección de correo electrónico válida.');
      return;
    }

    const parsed = parseImapHostInput(host, port);
    if (isMicrosoftOAuthOnlyHost(parsed.host)) {
      setLocalError(
        'Microsoft desactivó el acceso IMAP con contraseña (y contraseñas de aplicación) en Outlook/Hotmail/Live. Ese servidor solo admite autorización moderna OAuth2.'
      );
      return;
    }

    if (!password) {
      setLocalError('Ingresa tu contraseña o contraseña de aplicación.');
      return;
    }

    const hostValidation = validateImapHostname(parsed.host, parsed.port);
    if (!hostValidation.valid) {
      setLocalError(hostValidation.reason || 'Servidor IMAP inválido.');
      return;
    }

    if (hostValidation.host !== host) {
      setHost(hostValidation.host);
    }
    if (parsed.port !== port) {
      setPort(parsed.port);
    }

    const ok = await onConnectImap({
      email: trimmedEmail,
      username: username.trim() || undefined,
      password,
      host: hostValidation.host,
      port: parsed.port,
      secure: parsed.port === 993,
      label: currentPreset.label,
    });

    if (ok) {
      setPassword('');
    }
  };

  const displayError = localError || errorMessage;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-mail-modal-title"
    >
      <div className="bg-white border border-slate-200/90 rounded-2xl max-w-xl w-full max-h-[90vh] flex flex-col shadow-2xl shadow-slate-900/15 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200/80 flex items-start justify-between gap-4 shrink-0">
          <div>
            <h2
              id="connect-mail-modal-title"
              className="font-display text-lg font-semibold text-slate-950"
            >
              Conectar otro correo (IMAP)
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Conecta Outlook, Hotmail, Yahoo, iCloud, Zoho, Hostinger, Fastmail, GMX o cualquier servidor IMAP.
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

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col min-h-0 flex-1">
          <div className="overflow-y-auto px-6 py-4 space-y-3.5">
            <div>
              <p className="text-xs font-medium text-slate-700 mb-2">Proveedor de correo</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {IMAP_PROVIDER_PRESETS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectPreset(item.id)}
                    className={`px-3 py-2 text-xs font-medium rounded-xl border text-left transition-colors cursor-pointer flex items-center leading-tight ${
                      preset === item.id
                        ? item.oauthOnlyNotice
                          ? 'bg-amber-50 border-amber-500 text-amber-950 shadow-xs'
                          : 'bg-blue-50/90 border-blue-600 text-blue-950 shadow-xs'
                        : 'bg-white border-slate-200/90 text-slate-700 hover:bg-slate-50 hover:border-slate-300'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {microsoftOAuthBlocked ? (
              <div
                role="status"
                className="text-xs text-slate-800 bg-blue-50/75 border border-blue-200 rounded-xl px-4 py-3 space-y-2.5 leading-relaxed"
              >
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div>
                    <p className="font-semibold text-slate-950">
                      Inicio de sesión oficial de Microsoft (Outlook / Hotmail / Live)
                    </p>
                    <p className="text-slate-600 mt-0.5">
                      Microsoft solo permite acceso mediante OAuth2 seguro (sin contraseña IMAP).
                    </p>
                  </div>
                  {onConnectMicrosoft && (
                    <button
                      type="button"
                      onClick={onConnectMicrosoft}
                      disabled={isConnectingMicrosoft || !microsoftConfigured}
                      className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-xl hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {isConnectingMicrosoft ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          <span>Autorizando...</span>
                        </>
                      ) : (
                        <span>Conectar con Microsoft</span>
                      )}
                    </button>
                  )}
                </div>

                {!microsoftConfigured && (
                  <div className="bg-white/90 border border-blue-200/80 rounded-lg p-2.5 space-y-1.5 text-[11px] text-slate-700">
                    <p>
                      Para activar Outlook / Hotmail, agrega{' '}
                      <span className="font-mono font-semibold text-slate-900">MICROSOFT_CLIENT_ID</span> y{' '}
                      <span className="font-mono font-semibold text-slate-900">MICROSOFT_CLIENT_SECRET</span>{' '}
                      en <strong>Settings → Secrets</strong> y registra esta URI de redirección en Microsoft Entra:
                    </p>
                    <div className="flex items-center gap-1.5">
                      <code className="flex-1 bg-slate-100 text-slate-900 px-2 py-1 rounded font-mono text-[11px] truncate">
                        {effectiveRedirectUri}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyRedirectUri()}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-50 cursor-pointer shrink-0"
                      >
                        {copiedUri ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-600" aria-hidden="true" />
                            <span>Copiada</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" aria-hidden="true" />
                            <span>Copiar</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                <p className="text-[11px] text-slate-500">
                  Si tu correo usa un servidor corporativo IMAP propio (distinto a{' '}
                  <span className="font-mono">outlook.office365.com</span>), escríbelo abajo en{' '}
                  <strong>Servidor IMAP</strong>.
                </p>
              </div>
            ) : (
              <p className="text-xs text-slate-600 bg-slate-50/90 border border-slate-200/80 rounded-xl px-3.5 py-2.5 flex items-start gap-2 leading-relaxed">
                <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{currentPreset.tip}</span>
              </p>
            )}

            {gmailTyped && (
              <div className="text-xs text-blue-950 bg-blue-50 border border-blue-200 rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3">
                <span>Detectamos una cuenta de Gmail. Conéctala más fácil y sin contraseña IMAP.</span>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onConnectGoogleInstead();
                  }}
                  className="font-semibold text-blue-700 hover:text-blue-900 underline whitespace-nowrap cursor-pointer"
                >
                  Usar Google
                </button>
              </div>
            )}

            {displayError && (
              <div
                role="alert"
                className="text-xs text-red-900 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5 leading-relaxed"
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
                onChange={(e) => handleEmailChange(e.target.value)}
                placeholder={currentPreset.placeholder}
                className="w-full px-3.5 py-2 text-sm bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="imap-password" className="block text-xs font-medium text-slate-700 mb-1.5">
                Contraseña o contraseña de aplicación
              </label>
              <div className="relative">
                <input
                  id="imap-password"
                  type={showPassword ? 'text' : 'password'}
                  required={!microsoftOAuthBlocked}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    clearErrors();
                  }}
                  placeholder="••••••••••••"
                  className="w-full pl-3.5 pr-10 py-2 text-sm bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <p className="text-[11px] text-slate-500 mt-1">
                Tu contraseña nunca se guarda en el navegador ni en disco; tu sesión se recuerda de forma segura durante 7 días.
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
                  onChange={(e) => handleHostChange(e.target.value)}
                  onBlur={handleHostBlur}
                  placeholder="imap.tudominio.com"
                  className="w-full px-3.5 py-2 text-sm font-mono bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="imap-port" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Puerto
                </label>
                <select
                  id="imap-port"
                  value={port}
                  onChange={(e) => {
                    setPort(Number(e.target.value));
                    clearErrors();
                  }}
                  className="w-full pl-3 pr-7 py-2 text-sm font-mono bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                >
                  <option value={993}>993 (SSL/TLS)</option>
                  <option value={143}>143 (STARTTLS)</option>
                </select>
              </div>
            </div>

            <div>
              <button
                type="button"
                onClick={() => setShowAdvanced((prev) => !prev)}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                {showAdvanced ? (
                  <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Opciones avanzadas (usuario IMAP distinto)</span>
              </button>

              {showAdvanced && (
                <div className="mt-2">
                  <label htmlFor="imap-username" className="block text-xs font-medium text-slate-700 mb-1">
                    Usuario de acceso IMAP (opcional)
                  </label>
                  <input
                    id="imap-username"
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      clearErrors();
                    }}
                    placeholder="Déjalo vacío para usar tu correo completo"
                    className="w-full px-3.5 py-2 text-sm bg-white border border-slate-200/90 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
              )}
            </div>
          </div>

          <div className="px-6 py-3.5 bg-slate-50/70 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                onClose();
                onConnectGoogleInstead();
              }}
              className="text-xs font-medium text-blue-700 hover:text-blue-900 underline cursor-pointer whitespace-nowrap"
            >
              ¿Usas Gmail? Conectar con Google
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
                disabled={isConnecting || microsoftOAuthBlocked}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-xl shadow-[0_1px_2px_rgba(37,99,235,0.2)] hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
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
