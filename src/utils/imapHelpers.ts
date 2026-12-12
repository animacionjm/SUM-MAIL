export type ImapProviderPresetId =
  | 'yahoo'
  | 'icloud'
  | 'zoho'
  | 'hostinger'
  | 'fastmail'
  | 'gmx'
  | 'outlook'
  | 'custom';

export interface ImapProviderPreset {
  id: ImapProviderPresetId;
  label: string;
  host: string;
  port: number;
  secure: boolean;
  placeholder: string;
  tip: string;
  oauthOnlyNotice?: string;
}

export const IMAP_PROVIDER_PRESETS: ImapProviderPreset[] = [
  {
    id: 'yahoo',
    label: 'Yahoo Mail',
    host: 'imap.mail.yahoo.com',
    port: 993,
    secure: true,
    placeholder: 'nombre@yahoo.com',
    tip: 'Yahoo requiere una contraseña de aplicación generada desde Seguridad de la cuenta (puedes pegarla con o sin espacios).',
  },
  {
    id: 'icloud',
    label: 'iCloud Mail',
    host: 'imap.mail.me.com',
    port: 993,
    secure: true,
    placeholder: 'nombre@icloud.com',
    tip: 'Usa una contraseña específica de aplicación (con guiones, ej. abcd-efgh-ijkl-mnop) creada en account.apple.com.',
  },
  {
    id: 'zoho',
    label: 'Zoho Mail',
    host: 'imap.zoho.com',
    port: 993,
    secure: true,
    placeholder: 'nombre@zoho.com',
    tip: 'Activa el acceso IMAP en Zoho Mail. Si tienes verificación en 2 pasos usa una contraseña de aplicación. Regiones: imap.zoho.com, imap.zoho.com.mx o imap.zoho.eu.',
  },
  {
    id: 'hostinger',
    label: 'Hostinger',
    host: 'imap.hostinger.com',
    port: 993,
    secure: true,
    placeholder: 'contacto@tudominio.com',
    tip: 'Usa el correo completo y la contraseña de tu buzón en Hostinger (puerto 993 SSL/TLS).',
  },
  {
    id: 'fastmail',
    label: 'Fastmail',
    host: 'imap.fastmail.com',
    port: 993,
    secure: true,
    placeholder: 'nombre@fastmail.com',
    tip: 'Genera una contraseña de aplicación con acceso IMAP desde Ajustes → Privacidad y seguridad → Integraciones.',
  },
  {
    id: 'gmx',
    label: 'GMX / Mail.com',
    host: 'imap.gmx.com',
    port: 993,
    secure: true,
    placeholder: 'nombre@gmx.com',
    tip: 'Habilita primero el acceso POP3/IMAP en la configuración web de GMX.',
  },
  {
    id: 'outlook',
    label: 'Outlook / Hotmail',
    host: 'outlook.office365.com',
    port: 993,
    secure: true,
    placeholder: 'nombre@outlook.com',
    tip: 'Microsoft desactivó el acceso IMAP con contraseña y contraseñas de aplicación en outlook.office365.com.',
    oauthOnlyNotice:
      'Microsoft desactivó permanentemente el inicio de sesión IMAP con contraseña (y también con contraseñas de aplicación) para Outlook, Hotmail y Live. Estos servidores ahora solo aceptan autorización moderna de Microsoft (OAuth2), que requiere registrar una aplicación en Microsoft Azure.',
  },
  {
    id: 'custom',
    label: 'Otro servidor IMAP',
    host: '',
    port: 993,
    secure: true,
    placeholder: 'usuario@tudominio.com',
    tip: 'Ingresa el servidor IMAP oficial de tu dominio o hosting (puerto 993 SSL/TLS o 143 STARTTLS). Si tu usuario de acceso no es el correo completo, indícalo en Opciones avanzadas.',
  },
];

export const IMAP_FETCH_MAX_BYTES = 65_536;
export const IMAP_FETCH_CHUNK_SIZE = 20;
export const IMAP_INITIAL_UNREAD_LIMIT = 60;

const MICROSOFT_OAUTH_ONLY_HOSTS = new Set([
  'outlook.office365.com',
  'imap-mail.outlook.com',
  'outlook.office.com',
]);

export function isMicrosoftOAuthOnlyHost(rawHost: string): boolean {
  const clean = (rawHost || '').trim().toLowerCase().replace(/\.$/, '');
  return MICROSOFT_OAUTH_ONLY_HOSTS.has(clean);
}

export function isGmailAddress(email: string): boolean {
  const domain = (email || '').trim().toLowerCase().split('@')[1] || '';
  return domain === 'gmail.com' || domain === 'googlemail.com';
}

export function parseImapHostInput(
  rawHost: string,
  fallbackPort: number = 993
): { host: string; port: number } {
  let cleaned = (rawHost || '').trim().toLowerCase();
  let port = Number.isFinite(fallbackPort) ? fallbackPort : 993;

  const schemeMatch = cleaned.match(/^(imaps?|https?):\/\//i);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme === 'imap') port = 143;
    if (scheme === 'imaps') port = 993;
    cleaned = cleaned.slice(schemeMatch[0].length);
  }

  // Strip trailing slash/path if user copied a URL
  const slashIdx = cleaned.indexOf('/');
  if (slashIdx !== -1) {
    cleaned = cleaned.slice(0, slashIdx);
  }

  // Extract optional host:port for domain or IPv4 (avoid splitting bare IPv6 literals)
  const colonCount = (cleaned.match(/:/g) || []).length;
  if (colonCount === 1) {
    const [hostPart, portPart] = cleaned.split(':');
    const parsedPort = Number(portPart);
    if (Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535) {
      cleaned = hostPart.trim();
      port = parsedPort;
    }
  }

  cleaned = cleaned.replace(/\.$/, '').trim();
  return { host: cleaned, port };
}

export interface InferredImapProvider {
  presetId: ImapProviderPresetId;
  host: string;
  port: number;
  isGmail?: boolean;
  isMicrosoftOAuthOnly?: boolean;
}

export function inferImapProviderFromEmail(email: string): InferredImapProvider | null {
  const trimmed = (email || '').trim().toLowerCase();
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex <= 0) return null;
  const domain = trimmed.slice(atIndex + 1).trim();
  if (!domain || !domain.includes('.')) return null;

  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    return {
      presetId: 'custom',
      host: 'imap.gmail.com',
      port: 993,
      isGmail: true,
    };
  }

  if (
    domain === 'outlook.com' ||
    domain.startsWith('outlook.') ||
    domain === 'hotmail.com' ||
    domain.startsWith('hotmail.') ||
    domain === 'live.com' ||
    domain.startsWith('live.') ||
    domain === 'msn.com'
  ) {
    return {
      presetId: 'outlook',
      host: 'outlook.office365.com',
      port: 993,
      isMicrosoftOAuthOnly: true,
    };
  }

  if (
    domain === 'yahoo.com' ||
    domain.startsWith('yahoo.') ||
    domain === 'ymail.com' ||
    domain === 'rocketmail.com'
  ) {
    return { presetId: 'yahoo', host: 'imap.mail.yahoo.com', port: 993 };
  }

  if (domain === 'aol.com' || domain === 'verizon.net') {
    return { presetId: 'custom', host: 'imap.aol.com', port: 993 };
  }

  if (domain === 'icloud.com' || domain === 'me.com' || domain === 'mac.com') {
    return { presetId: 'icloud', host: 'imap.mail.me.com', port: 993 };
  }

  if (domain === 'zoho.com.mx') {
    return { presetId: 'zoho', host: 'imap.zoho.com.mx', port: 993 };
  }
  if (domain === 'zoho.eu') {
    return { presetId: 'zoho', host: 'imap.zoho.eu', port: 993 };
  }
  if (domain === 'zoho.in') {
    return { presetId: 'zoho', host: 'imap.zoho.in', port: 993 };
  }
  if (domain === 'zoho.com.au') {
    return { presetId: 'zoho', host: 'imap.zoho.com.au', port: 993 };
  }
  if (domain === 'zoho.com' || domain === 'zohomail.com') {
    return { presetId: 'zoho', host: 'imap.zoho.com', port: 993 };
  }

  if (domain === 'fastmail.com' || domain === 'fastmail.fm') {
    return { presetId: 'fastmail', host: 'imap.fastmail.com', port: 993 };
  }

  if (domain === 'gmx.com' || domain === 'gmx.es' || domain === 'gmx.net' || domain === 'gmx.de') {
    return { presetId: 'gmx', host: 'imap.gmx.com', port: 993 };
  }

  if (domain === 'mail.com') {
    return { presetId: 'gmx', host: 'imap.mail.com', port: 993 };
  }

  if (domain === 'yandex.com' || domain === 'yandex.ru' || domain === 'ya.ru') {
    return { presetId: 'custom', host: 'imap.yandex.com', port: 993 };
  }

  if (domain === 'ionos.com' || domain === 'ionos.mx' || domain === 'ionos.es') {
    return { presetId: 'custom', host: `imap.${domain}`, port: 993 };
  }

  if (domain === 'privateemail.com') {
    return { presetId: 'custom', host: 'mail.privateemail.com', port: 993 };
  }

  if (domain === 'titan.email') {
    return { presetId: 'custom', host: 'imap.titan.email', port: 993 };
  }

  return null;
}

export function buildImapAuthCandidates(params: {
  email: string;
  username?: string;
  password: string;
}): Array<{ user: string; pass: string }> {
  const user = (params.username || '').trim() || params.email.trim();
  const candidates: Array<{ user: string; pass: string }> = [
    { user, pass: params.password },
  ];

  // App passwords copied from Yahoo/Zoho/Gmail/Fastmail often include spaces (e.g. "abcd efgh ijkl mnop").
  // Keep hyphens untouched because Apple iCloud requires "xxxx-xxxx-xxxx-xxxx".
  const compact = params.password.replace(/\s+/g, '');
  if (compact && compact !== params.password) {
    candidates.push({ user, pass: compact });
  }

  return candidates;
}

export function chunkArray<T>(items: T[], size: number): T[][] {
  const safeSize = Math.max(1, Math.floor(size));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize));
  }
  return chunks;
}

export interface ClassifiedImapError {
  status: number;
  code: string;
  message: string;
}

export function isImapAuthError(error: unknown): boolean {
  const err = (error || {}) as {
    authenticationFailed?: boolean;
    serverResponseCode?: string;
    message?: string;
    responseText?: string;
  };
  const combined = `${err.message || ''} ${err.responseText || ''} ${err.serverResponseCode || ''}`.toLowerCase();
  if (combined.includes('login is disabled') || combined.includes('logindisabled')) {
    return false;
  }
  return Boolean(
    err.authenticationFailed ||
      combined.includes('authenticationfailed') ||
      combined.includes('invalid credentials') ||
      combined.includes('authentication failed') ||
      combined.includes('login failed') ||
      combined.includes('application-specific password') ||
      combined.includes('app password')
  );
}

export function classifyImapError(
  error: unknown,
  host: string = ''
): ClassifiedImapError {
  const err = (error || {}) as {
    message?: string;
    code?: string;
    responseText?: string;
    serverResponseCode?: string;
    authenticationFailed?: boolean;
  };
  const lowerHost = (host || '').trim().toLowerCase();
  const code = String(err.code || '').toUpperCase();
  const combined = `${err.message || ''} ${err.responseText || ''} ${err.serverResponseCode || ''} ${code}`.toLowerCase();

  if (
    combined.includes('login is disabled') ||
    combined.includes('logindisabled') ||
    (isMicrosoftOAuthOnlyHost(lowerHost) && err.authenticationFailed)
  ) {
    return {
      status: 400,
      code: 'LOGIN_DISABLED',
      message: isMicrosoftOAuthOnlyHost(lowerHost)
        ? 'Microsoft desactivó el acceso IMAP con contraseña (y contraseñas de aplicación) en Outlook/Hotmail/Live. Ese servidor solo permite inicio de sesión con OAuth2 de Microsoft.'
        : 'Este servidor IMAP tiene desactivado el inicio de sesión con contraseña (LOGINDISABLED). Verifica si requiere puerto 993 (SSL/TLS), habilitar IMAP o autenticación OAuth2.',
    };
  }

  if (
    combined.includes('wrong_version_number') ||
    combined.includes('wrong version number') ||
    combined.includes('ssl routines') ||
    combined.includes('starttls')
  ) {
    return {
      status: 502,
      code: 'TLS_MISMATCH',
      message:
        'El tipo de cifrado no coincide con el puerto del servidor IMAP. Prueba con puerto 993 (SSL/TLS) o 143 (STARTTLS).',
    };
  }

  if (
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'ERR_TLS_CERT_ALTNAME_INVALID' ||
    code === 'CERT_HAS_EXPIRED' ||
    combined.includes('certificate') ||
    combined.includes('altname')
  ) {
    return {
      status: 502,
      code: 'TLS_CERT_ERROR',
      message:
        'El certificado SSL del servidor IMAP no pudo verificarse o no coincide con el nombre del host. Usa el servidor IMAP oficial de tu proveedor de hosting en lugar de un alias (por ejemplo, el hostname asignado por tu panel de correo).',
    };
  }

  if (isImapAuthError(error)) {
    if (lowerHost.includes('yahoo.com') || lowerHost.includes('aol.com')) {
      return {
        status: 401,
        code: 'AUTH_FAILED',
        message:
          'Yahoo/AOL rechazó las credenciales. Debes usar una contraseña de aplicación (no tu contraseña normal) creada en Seguridad de la cuenta.',
      };
    }
    if (lowerHost.includes('mail.me.com') || lowerHost.includes('icloud.com')) {
      return {
        status: 401,
        code: 'AUTH_FAILED',
        message:
          'iCloud rechazó las credenciales. Genera una contraseña específica de aplicación en account.apple.com y escríbela con sus guiones (ej. abcd-efgh-ijkl-mnop).',
      };
    }
    if (lowerHost.includes('zoho.')) {
      return {
        status: 401,
        code: 'AUTH_FAILED',
        message:
          'Zoho rechazó las credenciales. Verifica que IMAP esté activado, usa una contraseña de aplicación si tienes 2FA y confirma tu servidor regional (imap.zoho.com, imap.zoho.com.mx o imap.zoho.eu).',
      };
    }
    if (lowerHost.includes('gmail.com')) {
      return {
        status: 401,
        code: 'AUTH_FAILED',
        message:
          'Para cuentas de Google te recomendamos usar el botón "Conectar con Google". Si prefieres IMAP, necesitas verificación en 2 pasos y una contraseña de aplicación de Google.',
      };
    }
    return {
      status: 401,
      code: 'AUTH_FAILED',
      message:
        'Credenciales IMAP rechazadas. Revisa el correo, el usuario IMAP (en Opciones avanzadas si es distinto), tu contraseña o contraseña de aplicación, y confirma que el acceso IMAP esté habilitado.',
    };
  }

  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || combined.includes('enotfound') || combined.includes('eai_again')) {
    return {
      status: 502,
      code: 'HOST_NOT_FOUND',
      message:
        'No se encontró el servidor IMAP indicado. Revisa que el nombre del host esté bien escrito (por ejemplo, imap.tudominio.com).',
    };
  }

  if (code === 'ECONNREFUSED' || combined.includes('econnrefused')) {
    return {
      status: 502,
      code: 'CONNECTION_REFUSED',
      message:
        'El servidor rechazó la conexión en ese puerto. Verifica si tu proveedor usa el puerto 993 (SSL/TLS) o 143 (STARTTLS).',
    };
  }

  if (
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEDOUT' ||
    code === 'ECONNRESET' ||
    combined.includes('timeout') ||
    combined.includes('etimedout') ||
    combined.includes('econnreset') ||
    combined.includes('socket closed')
  ) {
    return {
      status: 504,
      code: 'CONNECTION_TIMEOUT',
      message:
        'El servidor IMAP tardó demasiado o cerró la conexión inesperadamente. Confirma el servidor, el puerto (993 o 143) y que no bloquee accesos externos.',
    };
  }

  if (combined.includes('privada') || combined.includes('reservada') || combined.includes('no permitido')) {
    return {
      status: 400,
      code: 'INVALID_HOST',
      message: err.message || 'Servidor IMAP inválido.',
    };
  }

  return {
    status: 502,
    code: 'IMAP_ERROR',
    message: 'No se pudo completar la conexión con el servidor IMAP. Verifica tus datos e intenta de nuevo.',
  };
}
