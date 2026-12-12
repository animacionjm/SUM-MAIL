import 'dotenv/config';
import crypto from 'crypto';
import dns from 'dns/promises';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { createServer as createViteServer } from 'vite';
import {
  classifyDestination,
  extractInspectableUrls,
  extractSafeHtmlTitle,
  isPrivateOrReservedIp,
  validateExternalHttpUrl,
  validateImapHostname,
} from './src/utils/linkSecurity.ts';
import {
  computeModelCooldownMs,
  isTransientModelError,
  stripMarkdownCodeFence,
} from './src/utils/apiResponse.ts';
import {
  buildImapAuthCandidates,
  chunkArray,
  classifyImapError,
  IMAP_FETCH_CHUNK_SIZE,
  IMAP_FETCH_MAX_BYTES,
  IMAP_INITIAL_UNREAD_LIMIT,
  isImapAuthError,
  parseImapHostInput,
} from './src/utils/imapHelpers.ts';
import {
  buildSessionCookieOptions,
  buildStateCookieOptions,
  consumeOAuthState,
  createOAuthState,
  findImapAccountInVault,
  getBrowserSession,
  getOrCreateBrowserSession,
  getRedirectUri,
  isAllowedRequestOrigin,
  parseCookieHeader,
  renderOAuthCallbackHtml,
  serializePublicSessionAccounts,
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  type StoredMicrosoftAccount,
} from './server/oauthHelpers.ts';

const MICROSOFT_AUTHORIZE_URL =
  'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
const MICROSOFT_TOKEN_URL =
  'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const MICROSOFT_GRAPH_BASE = 'https://graph.microsoft.com/v1.0';
const MICROSOFT_SCOPES = [
  'openid',
  'profile',
  'email',
  'offline_access',
  'User.Read',
  'Mail.ReadWrite',
].join(' ');

function getMicrosoftOAuthConfig(): {
  clientId: string;
  clientSecret: string;
  configured: boolean;
} {
  const clientId = (process.env['MICROSOFT_CLIENT_ID'] || '').trim();
  const clientSecret = (process.env['MICROSOFT_CLIENT_SECRET'] || '').trim();
  return {
    clientId,
    clientSecret,
    configured: Boolean(clientId && clientSecret),
  };
}

function getRequestBrowserSessionId(req: express.Request): string | undefined {
  const cookies = parseCookieHeader(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME];
}

function assertSameOriginForMutation(
  req: express.Request,
  res: express.Response
): boolean {
  const origin = req.headers.origin;
  if (!isAllowedRequestOrigin(origin, req.headers['x-forwarded-host'])) {
    res.status(403).json({
      error: 'Origen de solicitud no autorizado. Recarga la aplicación desde su URL oficial.',
    });
    return false;
  }
  return true;
}

async function ensureMicrosoftAccessToken(
  account: StoredMicrosoftAccount
): Promise<string> {
  if (Date.now() < account.expiresAt - 120_000 && account.accessToken) {
    return account.accessToken;
  }
  const { clientId, clientSecret, configured } = getMicrosoftOAuthConfig();
  if (!configured || !account.refreshToken) {
    throw new Error(
      'Tu sesión de Microsoft expiró. Vuelve a conectar tu cuenta desde "Otro correo".'
    );
  }
  const form = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
    refresh_token: account.refreshToken,
    scope: MICROSOFT_SCOPES,
  });
  const tokenRes = await fetch(MICROSOFT_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const tokenText = await tokenRes.text();
  let parsed: {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error_description?: string;
  } = {};
  try {
    parsed = JSON.parse(tokenText) as typeof parsed;
  } catch {
    throw new Error('No se pudo renovar el token de Microsoft.');
  }
  if (!tokenRes.ok || !parsed.access_token) {
    throw new Error(
      'Tu sesión de Microsoft venció. Vuelve a conectar tu cuenta de Outlook / Hotmail.'
    );
  }
  account.accessToken = parsed.access_token;
  if (parsed.refresh_token) {
    account.refreshToken = parsed.refresh_token;
  }
  account.expiresAt = Date.now() + Math.max(Number(parsed.expires_in) || 3600, 300) * 1000;
  return account.accessToken;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const MAX_BODY_LENGTH = 3000;
const IMAP_SESSION_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_IMAP_SESSIONS = 100;

interface ImapSession {
  id: string;
  email: string;
  username?: string;
  password: string;
  host: string;
  port: number;
  secure: boolean;
  createdAt: number;
  lastUsedAt: number;
}

const imapSessions = new Map<string, ImapSession>();

function pruneImapSessions(now: number = Date.now()): void {
  for (const [id, session] of imapSessions.entries()) {
    if (now - session.lastUsedAt > IMAP_SESSION_TTL_MS) {
      imapSessions.delete(id);
    }
  }
  while (imapSessions.size >= MAX_IMAP_SESSIONS) {
    let oldestId: string | null = null;
    let oldestTs = Infinity;
    for (const [id, session] of imapSessions.entries()) {
      if (session.lastUsedAt < oldestTs) {
        oldestTs = session.lastUsedAt;
        oldestId = id;
      }
    }
    if (!oldestId) break;
    imapSessions.delete(oldestId);
  }
}

const SPANISH_SHORT_MONTHS = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
];

function formatImapDateTime(date: Date): string {
  const valid = Number.isNaN(date.getTime()) ? new Date() : date;
  const day = String(valid.getDate()).padStart(2, '0');
  const month = SPANISH_SHORT_MONTHS[valid.getMonth()] || 'ene';
  const year = valid.getFullYear();
  const hours = String(valid.getHours()).padStart(2, '0');
  const minutes = String(valid.getMinutes()).padStart(2, '0');
  return `${day} ${month} ${year}, ${hours}:${minutes}`;
}

function getActiveImapSession(sessionId: string): ImapSession | null {
  if (!sessionId) return null;
  const session = imapSessions.get(sessionId);
  if (!session) return null;
  if (Date.now() - session.lastUsedAt > IMAP_SESSION_TTL_MS) {
    imapSessions.delete(sessionId);
    return null;
  }
  session.lastUsedAt = Date.now();
  return session;
}

async function assertPublicImapHostname(rawHost: string, port: number): Promise<string> {
  const check = validateImapHostname(rawHost, port);
  if (!check.valid) {
    throw new Error(check.reason || 'Servidor IMAP inválido.');
  }
  const resolved = await runWithTimeout(
    dns.lookup(check.host, { all: true }),
    8000,
    'DNS IMAP'
  );
  if (
    resolved.length === 0 ||
    resolved.some((entry) => isPrivateOrReservedIp(entry.address))
  ) {
    throw new Error('El servidor IMAP apunta a una dirección privada o reservada bloqueada.');
  }
  return check.host;
}

function createImapClient(
  session: {
    email: string;
    username?: string;
    password: string;
    host: string;
    port: number;
    secure: boolean;
  },
  socketTimeoutMs: number = 22_000
): ImapFlow {
  const useDirectTls = session.port === 993;
  const client = new ImapFlow({
    host: session.host,
    port: session.port,
    secure: useDirectTls,
    doSTARTTLS: useDirectTls ? undefined : true,
    tls: {
      minVersion: 'TLSv1.2',
      servername: session.host,
    },
    auth: {
      user: (session.username || '').trim() || session.email,
      pass: session.password,
    },
    logger: false,
    connectionTimeout: 14_000,
    greetingTimeout: 12_000,
    socketTimeout: socketTimeoutMs,
  });
  // Prevent asynchronous remote socket resets from triggering uncaught EventEmitter errors.
  client.on('error', () => {});
  return client;
}

async function safeCloseImapClient(client: ImapFlow): Promise<void> {
  try {
    await runWithTimeout(client.logout(), 3000, 'IMAP logout');
  } catch {
    try {
      client.close();
    } catch {
      // Ignore close cleanup errors
    }
  }
}

const ANTI_FALSE_POSITIVE_PROMPT = [
  'Eres un especialista en ciberseguridad y clasificación de correo electrónico.',
  'Clasifica cada correo en exactamente una categoría:',
  '- PHISHING: SOLO cuando haya señales claras de engaño o suplantación (dominio falso o lookalike, incoherencia grave entre remitente y marca suplantada, solicitud explícita de contraseñas/NIP/códigos OTP o rescate financiero fraudulento).',
  '- PROMOCION: boletines comerciales, descuentos, ofertas masivas, marketing o campañas promocionales legítimas.',
  '- IMPORTANTE: mensajes de trabajo, clientes, compras reales, facturas, transferencias bancarias legítimas, alertas reales de cuenta o seguridad, o acciones requeridas.',
  '- INFORMATIVO: notificaciones legítimas de plataformas, confirmaciones de envío, recibos automáticos, avisos de sistema o resúmenes sin urgencia crítica.',
  'REGLA ANTI-FALSOS POSITIVOS: NO marques como PHISHING correos reales de bancos, comercios, servicios en la nube, paqueterías o empresas legítimas solo porque usen tono de alerta o enlaces de seguimiento (sendgrid, mailchimp, hubspot, awstrack, etc.). Si tienes duda razonable entre phishing y notificación corporativa legítima, clasifícalo como INFORMATIVO o PROMOCION en lugar de PHISHING.',
].join('\n');

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY no está configurada en el entorno del servidor.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isQuotaError(error: unknown): boolean {
  const err = error as Error & { status?: number };
  if (err.status === 429) return true;
  const msg = err.message || '';
  return msg.includes('"code":429') || msg.includes('RESOURCE_EXHAUSTED');
}

function formatGeminiError(error: unknown): { status: number; message: string } {
  const err = error as Error & { status?: number };
  let status = err.status || 500;
  let rawMessage = err.message || 'Error al analizar el correo con Gemini.';

  try {
    if (rawMessage.trim().startsWith('{')) {
      const parsed = JSON.parse(rawMessage) as {
        error?: { code?: number; status?: string; message?: string };
      };
      if (parsed?.error?.code) {
        status = parsed.error.code;
      }
      if (
        status === 429 ||
        parsed?.error?.status === 'RESOURCE_EXHAUSTED'
      ) {
        return {
          status: 429,
          message:
            'Se alcanzó el límite diario de cuota gratuita en Gemini API. Para ampliar tu cuota, selecciona una clave con facturación en el panel Settings > Secrets.',
        };
      }
      if (parsed?.error?.message) {
        rawMessage = parsed.error.message;
      }
    }
  } catch {
    // Keep original message if not JSON
  }

  if (status === 429 || isQuotaError(error)) {
    return {
      status: 429,
      message:
        'Se alcanzó el límite diario de cuota gratuita en Gemini API. Para ampliar tu cuota, selecciona una clave con facturación en el panel Settings > Secrets.',
    };
  }
  if (status === 400 || status === 403) {
    return {
      status,
      message:
        'La clave de Gemini API no es válida o no tiene permisos. Verifica tu clave en Settings > Secrets.',
    };
  }
  if (
    status === 503 ||
    rawMessage.toLowerCase().includes('high demand') ||
    rawMessage.toLowerCase().includes('unavailable')
  ) {
    return {
      status: 503,
      message:
        'Los servidores de Gemini están experimentando alta demanda temporal. Intenta de nuevo en unos segundos.',
    };
  }
  if (rawMessage.toLowerCase().includes('timeout')) {
    return {
      status: 504,
      message:
        'El análisis tardó demasiado en responder. Reintenta con los correos pendientes.',
    };
  }

  return { status, message: rawMessage };
}

let primaryModelCooldownUntil = 0;

function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout waiting for ${label} after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function generateWithFallback(
  ai: GoogleGenAI,
  params: {
    contents: string;
    systemInstruction: string;
    responseSchema: Record<string, unknown>;
    preferLite?: boolean;
  }
) {
  const primaryCandidate = { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW };
  const liteCandidate = { model: 'gemini-3.5-flash-lite' };
  const primaryInCooldown = Date.now() < primaryModelCooldownUntil;

  const candidates: Array<{
    model: string;
    thinkingLevel?: ThinkingLevel;
    timeoutMs: number;
    delayBeforeMs?: number;
  }> =
    params.preferLite || primaryInCooldown
      ? [
          { ...liteCandidate, timeoutMs: 25_000 },
          { ...liteCandidate, timeoutMs: 25_000, delayBeforeMs: 1200 },
          ...(primaryInCooldown ? [] : [{ ...primaryCandidate, timeoutMs: 22_000 }]),
        ]
      : [
          { ...primaryCandidate, timeoutMs: 20_000 },
          { ...liteCandidate, timeoutMs: 25_000 },
          { ...liteCandidate, timeoutMs: 25_000, delayBeforeMs: 1200 },
        ];

  let lastError: unknown;
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (candidate.delayBeforeMs) {
      await new Promise((r) => setTimeout(r, candidate.delayBeforeMs));
    }
    try {
      return await runWithTimeout(
        ai.models.generateContent({
          model: candidate.model,
          contents: params.contents,
          config: {
            ...(candidate.thinkingLevel
              ? { thinkingConfig: { thinkingLevel: candidate.thinkingLevel } }
              : {}),
            systemInstruction: params.systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: params.responseSchema,
          },
        }),
        candidate.timeoutMs,
        candidate.model
      );
    } catch (error: unknown) {
      lastError = error;
      const transient = isQuotaError(error) || isTransientModelError(error);
      if (transient && candidate.model === primaryCandidate.model) {
        primaryModelCooldownUntil = Date.now() + computeModelCooldownMs(error);
      }
      if (transient && i < candidates.length - 1) {
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

function normalizeAnalysisItem(parsed: Record<string, unknown>, fallbackSubject: string) {
  const allowedCategories = ['PHISHING', 'PROMOCION', 'IMPORTANTE', 'INFORMATIVO'];
  const normalizedCat = String(parsed.categoria || '').toUpperCase();
  const categoria = allowedCategories.includes(normalizedCat)
    ? normalizedCat
    : 'INFORMATIVO';

  const allowedRisk = ['alto', 'medio', 'bajo'];
  const normalizedRisk = String(parsed.nivelRiesgo || 'bajo').toLowerCase();
  const nivelRiesgo = allowedRisk.includes(normalizedRisk) ? normalizedRisk : 'bajo';

  return {
    categoria,
    resumen: String(parsed.resumen || fallbackSubject),
    nivelRiesgo,
    razon: String(parsed.razon || 'Clasificado automáticamente.'),
  };
}

async function startServer() {
  const app = express();
  // Trust upstream Nginx reverse proxy so Secure cookies work when TLS terminates upstream.
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Restore remembered Microsoft OAuth & IMAP accounts for this browser session (never exposes secrets)
  app.get('/api/sessions', (req, res) => {
    const cookieSid = getRequestBrowserSessionId(req);
    const vault = getBrowserSession(cookieSid);
    if (vault) {
      res.cookie(
        SESSION_COOKIE_NAME,
        vault.id,
        buildSessionCookieOptions(req.headers['x-forwarded-proto'])
      );
    }
    res.json({ accounts: serializePublicSessionAccounts(vault) });
  });

  // Microsoft OAuth 2.0 status & exact redirect URI derived strictly from APP_URL
  app.get('/api/auth/microsoft/status', (_req, res) => {
    const { configured } = getMicrosoftOAuthConfig();
    res.json({
      configured,
      redirectUri: getRedirectUri('/auth/callback'),
    });
  });

  // Generate Microsoft OAuth 2.0 authorization URL with PKCE (S256) and browser-bound CSRF state
  const handleMicrosoftAuthUrl: express.RequestHandler = (req, res) => {
    const { clientId, configured } = getMicrosoftOAuthConfig();
    if (!configured) {
      res.status(400).json({
        error:
          'Falta configurar MICROSOFT_CLIENT_ID y MICROSOFT_CLIENT_SECRET en Settings > Secrets para conectar Outlook / Hotmail.',
      });
      return;
    }
    const { state, nonce, codeChallenge } = createOAuthState();
    res.cookie(
      STATE_COOKIE_NAME,
      nonce,
      buildStateCookieOptions(req.headers['x-forwarded-proto'])
    );
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: getRedirectUri('/auth/callback'),
      response_mode: 'query',
      scope: MICROSOFT_SCOPES,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    res.json({ url: `${MICROSOFT_AUTHORIZE_URL}?${params.toString()}` });
  };
  app.get('/api/auth/url', handleMicrosoftAuthUrl);
  app.get('/api/auth/microsoft/url', handleMicrosoftAuthUrl);

  // Microsoft OAuth 2.0 callback (register both /auth/callback and /auth/callback/)
  const handleOAuthCallback: express.RequestHandler = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieNonce = cookies[STATE_COOKIE_NAME];
    const clearStateOpts = buildStateCookieOptions(req.headers['x-forwarded-proto']);
    res.clearCookie(STATE_COOKIE_NAME, { ...clearStateOpts, maxAge: undefined });

    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
    if (oauthError) {
      const desc =
        typeof req.query.error_description === 'string'
          ? req.query.error_description.slice(0, 180)
          : 'Autorización cancelada o denegada por Microsoft.';
      res.status(400).send(renderOAuthCallbackHtml(false, desc));
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const verified = consumeOAuthState(state, cookieNonce);
    if (!code || !verified.valid || !verified.codeVerifier) {
      res
        .status(400)
        .send(
          renderOAuthCallbackHtml(
            false,
            'La verificación de seguridad expiró o las cookies de terceros están bloqueadas. Intenta de nuevo.'
          )
        );
      return;
    }

    const { clientId, clientSecret, configured } = getMicrosoftOAuthConfig();
    if (!configured) {
      res
        .status(500)
        .send(
          renderOAuthCallbackHtml(
            false,
            'Credenciales OAuth de Microsoft no configuradas en el servidor.'
          )
        );
      return;
    }

    try {
      const form = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: getRedirectUri('/auth/callback'),
        code_verifier: verified.codeVerifier,
        scope: MICROSOFT_SCOPES,
      });
      const tokenRes = await fetch(MICROSOFT_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(15_000),
      });
      const tokenText = await tokenRes.text();
      const tokenJson = JSON.parse(tokenText) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        error?: string;
        error_description?: string;
        error_codes?: number[];
      };
      if (!tokenRes.ok || !tokenJson.access_token) {
        const desc = String(tokenJson.error_description || '');
        const codes = Array.isArray(tokenJson.error_codes) ? tokenJson.error_codes : [];
        let userMsg =
          'Microsoft rechazó el intercambio de código. Verifica la URI de redirección y el Client Secret.';
        if (codes.includes(7000215) || desc.includes('AADSTS7000215')) {
          userMsg =
            'El MICROSOFT_CLIENT_SECRET no es válido. Asegúrate de copiar la columna "Valor" (no el "Id. de secreto") de un secreto creado dentro de la misma app de Azure que corresponde a tu Client ID actual.';
        } else if (codes.includes(7000222) || desc.includes('AADSTS7000222')) {
          userMsg =
            'El MICROSOFT_CLIENT_SECRET expiró. Crea un secreto nuevo en Azure Portal → Certificados y secretos y pega su "Valor".';
        } else if (
          codes.includes(9002325) ||
          codes.includes(9002327) ||
          codes.includes(700025) ||
          desc.includes('AADSTS9002325') ||
          desc.includes('AADSTS9002327') ||
          desc.includes('AADSTS700025')
        ) {
          userMsg =
            'La URI de redirección en Azure está registrada como "Aplicación de página única (SPA)" o cliente público. Muévela a la plataforma "Web" en Autenticación.';
        } else if (codes.includes(50011) || desc.includes('AADSTS50011')) {
          userMsg =
            'La URI de redirección no coincide exactamente con las registradas en Azure Portal → Autenticación → Web.';
        } else if (
          codes.includes(70008) ||
          codes.includes(54005) ||
          desc.includes('AADSTS70008') ||
          desc.includes('AADSTS54005')
        ) {
          userMsg =
            'El código temporal de Microsoft expiró o ya fue utilizado. Cierra esta ventana e intenta "Conectar con Microsoft" de nuevo.';
        } else if (codes[0]) {
          userMsg = `Microsoft rechazó el inicio de sesión (código AADSTS${codes[0]}). Verifica el Client Secret ("Valor") y que la plataforma en Autenticación sea "Web".`;
        } else if (!desc) {
          userMsg = 'No se pudo obtener el token de acceso de Microsoft.';
        }
        res.status(400).send(renderOAuthCallbackHtml(false, userMsg));
        return;
      }

      const profileRes = await fetch(`${MICROSOFT_GRAPH_BASE}/me?$select=mail,userPrincipalName,displayName`, {
        headers: {
          Authorization: `Bearer ${tokenJson.access_token}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(12_000),
      });
      const profileText = await profileRes.text();
      const profile = JSON.parse(profileText) as {
        mail?: string;
        userPrincipalName?: string;
        displayName?: string;
      };
      const email = (profile.mail || profile.userPrincipalName || '').trim().toLowerCase();
      if (!profileRes.ok || !email) {
        res
          .status(400)
          .send(
            renderOAuthCallbackHtml(
              false,
              'No se pudo leer la dirección de correo de tu cuenta de Microsoft.'
            )
          );
        return;
      }

      const { vault } = getOrCreateBrowserSession(cookies[SESSION_COOKIE_NAME]);
      const accountId = `microsoft:${email}`;
      vault.microsoftAccounts.set(accountId, {
        id: accountId,
        email,
        label: 'Outlook / Microsoft',
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token || '',
        expiresAt:
          Date.now() + Math.max(Number(tokenJson.expires_in) || 3600, 300) * 1000,
        connectedAt: new Date().toISOString(),
      });

      res.cookie(
        SESSION_COOKIE_NAME,
        vault.id,
        buildSessionCookieOptions(req.headers['x-forwarded-proto'])
      );
      res.status(200).send(renderOAuthCallbackHtml(true));
    } catch {
      // Avoid 502/503/504 from callback routes so the upstream proxy never swallows the page.
      res
        .status(500)
        .send(
          renderOAuthCallbackHtml(
            false,
            'Ocurrió un error al comunicarse con Microsoft. Intenta de nuevo en unos segundos.'
          )
        );
    }
  };
  app.get('/auth/callback', (req, res, next) => {
    void handleOAuthCallback(req, res, next);
  });
  app.get('/auth/callback/', (req, res, next) => {
    void handleOAuthCallback(req, res, next);
  });

  // Microsoft Graph unread messages for connected Outlook / Hotmail / Live / M365 account
  app.post('/api/microsoft/unread', async (req, res) => {
    if (!assertSameOriginForMutation(req, res)) return;
    const vault = getBrowserSession(getRequestBrowserSessionId(req));
    const body = (req.body || {}) as { accountId?: unknown; nextLink?: unknown };
    const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : '';
    const account = vault?.microsoftAccounts.get(accountId);
    if (!vault || !account) {
      res.status(401).json({
        error: 'La sesión de Microsoft expiró o no existe. Vuelve a conectar tu cuenta.',
      });
      return;
    }

    const rawNextLink = typeof body.nextLink === 'string' ? body.nextLink.trim() : '';
    let requestUrl = `${MICROSOFT_GRAPH_BASE}/me/mailFolders/inbox/messages?$filter=${encodeURIComponent(
      'isRead eq false'
    )}&$top=50&$orderby=${encodeURIComponent(
      'receivedDateTime desc'
    )}&$count=true&$select=id,conversationId,subject,bodyPreview,body,from,receivedDateTime,isRead,categories,webLink`;
    if (rawNextLink) {
      if (!rawNextLink.startsWith(`${MICROSOFT_GRAPH_BASE}/`)) {
        res.status(400).json({ error: 'Enlace de paginación inválido.' });
        return;
      }
      requestUrl = rawNextLink;
    }

    try {
      const accessToken = await ensureMicrosoftAccessToken(account);
      const graphRes = await fetch(requestUrl, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
          ConsistencyLevel: 'eventual',
        },
        signal: AbortSignal.timeout(25_000),
      });
      const text = await graphRes.text();
      if (!graphRes.ok) {
        if (graphRes.status === 401) {
          vault.microsoftAccounts.delete(accountId);
          res.status(401).json({
            error: 'La autorización de Microsoft fue revocada o venció. Vuelve a conectar tu cuenta.',
          });
          return;
        }
        res.status(502).json({
          error: 'No se pudieron leer los correos no leídos desde Microsoft Outlook.',
        });
        return;
      }

      const payload = JSON.parse(text) as {
        '@odata.nextLink'?: string;
        '@odata.count'?: number;
        value?: Array<{
          id?: string;
          subject?: string;
          bodyPreview?: string;
          body?: { contentType?: string; content?: string };
          from?: { emailAddress?: { name?: string; address?: string } };
          receivedDateTime?: string;
          isRead?: boolean;
          categories?: string[];
          webLink?: string;
        }>;
      };

      const items = Array.isArray(payload.value) ? payload.value : [];
      const threads = items
        .filter((msg) => typeof msg.id === 'string' && msg.id.length > 0)
        .map((msg) => {
          const msgId = msg.id as string;
          const senderName = msg.from?.emailAddress?.name?.trim() || '';
          const senderEmail = msg.from?.emailAddress?.address?.trim() || '';
          const fromAddr = senderName && senderEmail
            ? `${senderName} <${senderEmail}>`
            : senderEmail || senderName || 'Remitente desconocido';
          const subject = msg.subject || '(Sin asunto)';
          const rawContent = msg.body?.content || '';
          const isHtml = (msg.body?.contentType || '').toLowerCase() === 'html';
          const htmlText = isHtml ? rawContent : '';
          const plainText = isHtml
            ? rawContent
                .replace(/<style[\s\S]*?<\/style>/gi, ' ')
                .replace(/<script[\s\S]*?<\/script>/gi, ' ')
                .replace(/<[^>]+>/g, ' ')
                .replace(/\s+/g, ' ')
                .trim()
            : rawContent.trim();
          const cleanedPlain = (plainText || msg.bodyPreview || subject).substring(
            0,
            MAX_BODY_LENGTH
          );
          const receivedDate = msg.receivedDateTime
            ? new Date(msg.receivedDateTime)
            : new Date();
          const links = extractInspectableUrls(cleanedPlain, htmlText, 4);
          const categories = Array.isArray(msg.categories) ? msg.categories : [];
          const safePermalink =
            typeof msg.webLink === 'string' && msg.webLink.startsWith('https://')
              ? msg.webLink
              : 'https://outlook.live.com/mail/';

          return {
            id: msgId,
            threadId: `ms-${msgId}`,
            provider: 'microsoft',
            from: fromAddr,
            subject,
            snippet: (msg.bodyPreview || cleanedPlain).slice(0, 160),
            plainBody: cleanedPlain,
            links,
            receivedAt: formatImapDateTime(receivedDate),
            receivedTimestamp: Number.isNaN(receivedDate.getTime())
              ? Date.now()
              : receivedDate.getTime(),
            isUnread: msg.isRead === false,
            labels: categories.includes('IA-Resumidos')
              ? ['INBOX', 'IA-Resumidos']
              : ['INBOX'],
            permalink: safePermalink,
            status: 'pending',
          };
        });

      const nextLink =
        typeof payload['@odata.nextLink'] === 'string' &&
        payload['@odata.nextLink'].startsWith(`${MICROSOFT_GRAPH_BASE}/`)
          ? payload['@odata.nextLink']
          : null;
      const totalRemainingCount =
        typeof payload['@odata.count'] === 'number' && payload['@odata.count'] >= threads.length
          ? payload['@odata.count']
          : threads.length + (nextLink ? 50 : 0);

      res.json({ threads, nextLink, totalRemainingCount });
    } catch (err: unknown) {
      const e = err as Error;
      res.status(401).json({
        error: e.message || 'No se pudieron obtener los correos de Microsoft.',
      });
    }
  });

  app.post('/api/microsoft/actions', async (req, res) => {
    if (!assertSameOriginForMutation(req, res)) return;
    const vault = getBrowserSession(getRequestBrowserSessionId(req));
    const body = (req.body || {}) as {
      accountId?: unknown;
      actions?: Array<{
        threadId: string;
        action: 'LABEL_AND_SUMMARIZE' | 'TRASH' | 'SPAM';
      }>;
    };
    const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : '';
    const account = vault?.microsoftAccounts.get(accountId);
    if (!vault || !account) {
      res.status(401).json({
        error: 'La sesión de Microsoft expiró o no existe. Vuelve a conectar tu cuenta.',
      });
      return;
    }

    const actions = Array.isArray(body.actions) ? body.actions : [];
    const allowedActions = new Set(['LABEL_AND_SUMMARIZE', 'TRASH', 'SPAM']);
    const results: Array<{ threadId: string; action: string; ok: boolean; error?: string }> = [];

    try {
      const accessToken = await ensureMicrosoftAccessToken(account);
      for (const item of actions) {
        if (!item || typeof item.threadId !== 'string' || !allowedActions.has(item.action)) {
          results.push({
            threadId: String(item?.threadId || ''),
            action: String(item?.action || ''),
            ok: false,
            error: 'Acción inválida.',
          });
          continue;
        }
        const msgId = item.threadId.replace(/^ms-/, '');
        if (!msgId) {
          results.push({
            threadId: item.threadId,
            action: item.action,
            ok: false,
            error: 'Identificador de mensaje inválido.',
          });
          continue;
        }
        const encodedId = encodeURIComponent(msgId);
        try {
          if (item.action === 'LABEL_AND_SUMMARIZE') {
            const patchRes = await fetch(`${MICROSOFT_GRAPH_BASE}/me/messages/${encodedId}`, {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ isRead: true, categories: ['IA-Resumidos'] }),
              signal: AbortSignal.timeout(12_000),
            });
            if (!patchRes.ok) {
              throw new Error(`HTTP ${patchRes.status}`);
            }
          } else {
            const destinationId = item.action === 'TRASH' ? 'deleteditems' : 'junkemail';
            const moveRes = await fetch(`${MICROSOFT_GRAPH_BASE}/me/messages/${encodedId}/move`, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ destinationId }),
              signal: AbortSignal.timeout(12_000),
            });
            if (!moveRes.ok) {
              throw new Error(`HTTP ${moveRes.status}`);
            }
          }
          results.push({ threadId: item.threadId, action: item.action, ok: true });
        } catch {
          results.push({
            threadId: item.threadId,
            action: item.action,
            ok: false,
            error: 'No se pudo actualizar el correo en Outlook.',
          });
        }
      }
      res.json({ results });
    } catch (err: unknown) {
      const e = err as Error;
      res.status(401).json({
        error: e.message || 'Error al aplicar acciones en Outlook.',
      });
    }
  });

  app.post('/api/microsoft/disconnect', (req, res) => {
    if (!assertSameOriginForMutation(req, res)) return;
    const vault = getBrowserSession(getRequestBrowserSessionId(req));
    const body = (req.body || {}) as { accountId?: unknown };
    const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : '';
    if (vault && accountId) {
      vault.microsoftAccounts.delete(accountId);
    }
    res.json({ ok: true });
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Single-email analysis
  app.post('/api/analyze', async (req, res) => {
    try {
      const bodyPayload = (req.body || {}) as {
        remitente?: string;
        asunto?: string;
        cuerpo?: string;
      };
      const remitente = bodyPayload.remitente;
      const asunto = bodyPayload.asunto;
      const cuerpo = bodyPayload.cuerpo;

      if (!remitente || !asunto) {
        res.status(400).json({
          error: 'Los campos remitente y asunto son obligatorios para el análisis.',
        });
        return;
      }

      const bodyExcerpt = (cuerpo || '').substring(0, MAX_BODY_LENGTH);
      const ai = getGeminiClient();

      const response = await generateWithFallback(ai, {
        contents: [
          'Analiza el siguiente correo electrónico en español.',
          `Remitente: ${remitente}`,
          `Asunto: ${asunto}`,
          `Cuerpo (extracto hasta 3000 caracteres):\n${bodyExcerpt}`,
        ].join('\n\n'),
        systemInstruction: `${ANTI_FALSE_POSITIVE_PROMPT}\nDevuelve un resumen breve y claro en español (máximo 2 oraciones) y una razón puntual.`,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            categoria: {
              type: Type.STRING,
              description:
                'Categoría exacta: PHISHING, PROMOCION, IMPORTANTE o INFORMATIVO.',
            },
            resumen: {
              type: Type.STRING,
              description:
                'Resumen conciso en español de máximo 2 oraciones con los puntos clave.',
            },
            nivelRiesgo: {
              type: Type.STRING,
              description: 'Nivel de riesgo: alto, medio o bajo.',
            },
            razon: {
              type: Type.STRING,
              description:
                'Justificación breve en español de la clasificación asignada.',
            },
          },
          required: ['categoria', 'resumen', 'nivelRiesgo', 'razon'],
        },
      });

      const rawText = (response.text ?? '')
        .trim()
        .replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')
        .trim();
      if (!rawText) {
        res.status(502).json({
          error: 'Gemini no devolvió contenido estructurado para este correo.',
        });
        return;
      }

      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      res.json(normalizeAnalysisItem(parsed, asunto));
    } catch (error: unknown) {
      const formatted = formatGeminiError(error);
      if (![429, 503, 504].includes(formatted.status)) {
        console.error('Error in /api/analyze:', formatted.message);
      }
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Batch analysis (1 Gemini call for up to 35 threads)
  app.post('/api/analyze-batch', async (req, res) => {
    try {
      const bodyPayload = (req.body || {}) as {
        emails?: Array<{
          threadId: string;
          remitente: string;
          asunto: string;
          cuerpo: string;
        }>;
      };
      const emails = Array.isArray(bodyPayload.emails) ? bodyPayload.emails : [];

      if (emails.length === 0) {
        res.json({ results: [] });
        return;
      }

      const BATCH_BODY_LIMIT = 1800;
      const ai = getGeminiClient();
      const serializedBatch = emails.map((email) => ({
        threadId: email.threadId,
        remitente: email.remitente,
        asunto: email.asunto,
        cuerpo: (email.cuerpo || '').substring(0, BATCH_BODY_LIMIT),
      }));

      const response = await generateWithFallback(ai, {
        preferLite: true,
        contents: `Analiza cada correo del siguiente arreglo JSON y devuelve un resultado para cada threadId exacto:\n\n${JSON.stringify(
          serializedBatch
        )}`,
        systemInstruction: `${ANTI_FALSE_POSITIVE_PROMPT}\nPara cada correo de entrada, devuelve un objeto en español con su threadId exacto, categoria (PHISHING, PROMOCION, IMPORTANTE o INFORMATIVO), resumen (máximo 2 oraciones claras), nivelRiesgo (alto, medio o bajo) y razon breve.`,
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              threadId: { type: Type.STRING },
              categoria: { type: Type.STRING },
              resumen: { type: Type.STRING },
              nivelRiesgo: { type: Type.STRING },
              razon: { type: Type.STRING },
            },
            required: ['threadId', 'categoria', 'resumen', 'nivelRiesgo', 'razon'],
          },
        },
      });

      const rawText = stripMarkdownCodeFence(response.text ?? '');
      if (!rawText) {
        res.status(502).json({
          error: 'Gemini no devolvió contenido estructurado para el lote.',
        });
        return;
      }

      let parsedArray: Array<Record<string, unknown>>;
      try {
        const parsed = JSON.parse(rawText) as unknown;
        if (!Array.isArray(parsed)) {
          throw new Error('Expected JSON array');
        }
        parsedArray = parsed as Array<Record<string, unknown>>;
      } catch {
        res.status(502).json({
          error: 'La respuesta del lote no tuvo el formato JSON esperado. Intenta con menos correos.',
        });
        return;
      }
      const subjectMap = new Map(emails.map((e) => [e.threadId, e.asunto]));

      const results = parsedArray.map((item) => {
        const threadId = String(item.threadId || '');
        return {
          threadId,
          ...normalizeAnalysisItem(item, subjectMap.get(threadId) || ''),
        };
      });

      res.json({ results });
    } catch (error: unknown) {
      const formatted = formatGeminiError(error);
      if (![429, 503, 504].includes(formatted.status)) {
        console.error('Error in /api/analyze-batch:', formatted.message);
      }
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // 6-line executive digest of the most important daily summary items
  app.post('/api/daily-digest', async (req, res) => {
    try {
      const bodyPayload = (req.body || {}) as {
        items?: Array<{
          remitente?: string;
          asunto?: string;
          resumen?: string;
          fecha?: string;
          categoria?: string;
        }>;
      };
      const rawItems = Array.isArray(bodyPayload.items) ? bodyPayload.items : [];
      if (rawItems.length === 0) {
        res.status(400).json({
          error: 'Necesitas al menos un correo resumido para generar el resumen ejecutivo de 6 líneas.',
        });
        return;
      }

      // Prioritize IMPORTANTE items first, capped at 50 items to stay well within token budget
      const sortedForPrompt = [...rawItems]
        .sort((a, b) => {
          const aImp = (a.categoria || '').toUpperCase() === 'IMPORTANTE' ? 1 : 0;
          const bImp = (b.categoria || '').toUpperCase() === 'IMPORTANTE' ? 1 : 0;
          return bImp - aImp;
        })
        .slice(0, 50)
        .map((item) => ({
          categoria: item.categoria || 'INFORMATIVO',
          fecha: item.fecha || '',
          remitente: String(item.remitente || '').slice(0, 100),
          asunto: String(item.asunto || '').slice(0, 150),
          resumen: String(item.resumen || '').slice(0, 320),
        }));

      const ai = getGeminiClient();
      const response = await generateWithFallback(ai, {
        contents: `Genera un resumen ejecutivo de exactamente 6 líneas claras en español con lo más importante de estos correos:\n\n${JSON.stringify(
          sortedForPrompt
        )}`,
        systemInstruction:
          'Eres un asistente ejecutivo. Resume lo más crítico e importante de los correos recibidos en exactamente 6 líneas breves y accionables en español. Prioriza absolutamente los correos marcados como IMPORTANTE (trabajo, clientes, fechas límite, bancos, facturas o seguridad). Si hay pocos correos importantes, completa las 6 líneas con los puntos informativos más útiles sin inventar información.',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            lines: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Arreglo con exactamente 6 líneas breves en español.',
            },
          },
          required: ['lines'],
        },
      });

      const rawText = (response.text ?? '')
        .trim()
        .replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')
        .trim();
      if (!rawText) {
        res.status(502).json({
          error: 'Gemini no devolvió contenido estructurado para el resumen de 6 líneas.',
        });
        return;
      }

      const parsed = JSON.parse(rawText) as { lines?: unknown };
      const lines = Array.isArray(parsed.lines)
        ? parsed.lines
            .map((line) =>
              String(line || '')
                .replace(/^\s*(?:\d+[.)]\s*|[-•*]\s*)/, '')
                .trim()
            )
            .filter(Boolean)
            .slice(0, 6)
        : [];

      if (lines.length === 0) {
        res.status(502).json({
          error: 'No se pudieron extraer las 6 líneas del resumen ejecutivo.',
        });
        return;
      }

      res.json({ lines });
    } catch (error: unknown) {
      const formatted = formatGeminiError(error);
      if (![429, 503, 504].includes(formatted.status)) {
        console.error('Error in /api/daily-digest:', formatted.message);
      }
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Connect a non-Gmail IMAP account (credentials stay strictly in server memory, bound to HttpOnly cookie)
  app.post('/api/imap/connect', async (req, res) => {
    if (!assertSameOriginForMutation(req, res)) return;
    const body = (req.body || {}) as {
      email?: unknown;
      username?: unknown;
      password?: unknown;
      host?: unknown;
      port?: unknown;
      label?: unknown;
    };

    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const rawHost = typeof body.host === 'string' ? body.host : '';
    const rawLabel = typeof body.label === 'string' ? body.label.trim() : '';
    const requestedPort =
      typeof body.port === 'number' ? body.port : Number(body.port || 993);

    if (!email || !email.includes('@') || !password) {
      res.status(400).json({
        error: 'Ingresa el correo electrónico y la contraseña o contraseña de aplicación.',
      });
      return;
    }

    const parsedHost = parseImapHostInput(rawHost, requestedPort);
    const port = parsedHost.port;
    const secure = port === 993;

    const hostCheck = validateImapHostname(parsedHost.host, port);
    if (!hostCheck.valid) {
      res.status(400).json({ error: hostCheck.reason || 'Servidor IMAP no válido.' });
      return;
    }

    let safeHost: string;
    try {
      safeHost = await assertPublicImapHostname(hostCheck.host, port);
    } catch (err: unknown) {
      const classified = classifyImapError(err, hostCheck.host);
      res.status(classified.status === 502 && classified.code === 'HOST_NOT_FOUND' ? 502 : 400).json({
        error: classified.message,
      });
      return;
    }

    const authCandidates = buildImapAuthCandidates({ email, username, password });
    let lastError: unknown;

    for (let i = 0; i < authCandidates.length; i++) {
      const candidate = authCandidates[i];
      const client = createImapClient(
        {
          email,
          username: candidate.user,
          password: candidate.pass,
          host: safeHost,
          port,
          secure,
        },
        20_000
      );

      try {
        await client.connect();
        const lock = await client.getMailboxLock('INBOX');
        try {
          // Verify INBOX read access
        } finally {
          lock.release();
        }
        await safeCloseImapClient(client);

        const now = Date.now();
        pruneImapSessions(now);
        const sessionId = crypto.randomBytes(32).toString('base64url');
        const emailLower = email.toLowerCase();
        const accountId = `imap:${emailLower}`;
        const accountLabel = rawLabel
          ? rawLabel.includes('(IMAP)')
            ? rawLabel
            : `${rawLabel} (IMAP)`
          : 'Correo IMAP';

        const { vault } = getOrCreateBrowserSession(getRequestBrowserSessionId(req), now);
        vault.imapAccounts.set(accountId, {
          id: accountId,
          sessionId,
          email: emailLower,
          username: candidate.user,
          password: candidate.pass,
          host: safeHost,
          port,
          secure,
          label: accountLabel,
          connectedAt: new Date(now).toISOString(),
        });
        res.cookie(
          SESSION_COOKIE_NAME,
          vault.id,
          buildSessionCookieOptions(req.headers['x-forwarded-proto'])
        );

        imapSessions.set(sessionId, {
          id: sessionId,
          email: emailLower,
          username: candidate.user,
          password: candidate.pass,
          host: safeHost,
          port,
          secure,
          createdAt: now,
          lastUsedAt: now,
        });

        res.json({
          sessionId,
          email: emailLower,
          host: safeHost,
          port,
          secure,
        });
        return;
      } catch (err: unknown) {
        lastError = err;
        try {
          client.close();
        } catch {
          // Ignore close errors
        }
        // Only retry with space-stripped app password if credentials were rejected.
        if (i < authCandidates.length - 1 && isImapAuthError(err)) {
          continue;
        }
        break;
      }
    }

    const classified = classifyImapError(lastError, safeHost);
    res.status(classified.status).json({ error: classified.message });
  });

  app.post('/api/imap/disconnect', (req, res) => {
    if (!assertSameOriginForMutation(req, res)) return;
    const body = (req.body || {}) as { sessionId?: unknown };
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
    const vault = getBrowserSession(getRequestBrowserSessionId(req));
    if (vault && sessionId) {
      for (const [key, acc] of vault.imapAccounts.entries()) {
        if (acc.sessionId === sessionId || key === sessionId) {
          vault.imapAccounts.delete(key);
        }
      }
    }
    if (sessionId) {
      imapSessions.delete(sessionId);
    }
    res.json({ ok: true });
  });

  app.post('/api/imap/unread', async (req, res) => {
    if (!assertSameOriginForMutation(req, res)) return;
    const body = (req.body || {}) as {
      sessionId?: unknown;
      limit?: unknown;
      uids?: unknown;
    };
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
    const vault = getBrowserSession(getRequestBrowserSessionId(req));
    const vaultAccount = findImapAccountInVault(vault, sessionId);
    const session = vaultAccount || getActiveImapSession(sessionId);
    if (!session) {
      res.status(401).json({
        error: 'La sesión IMAP expiró o no existe. Vuelve a conectar la cuenta.',
      });
      return;
    }

    try {
      await assertPublicImapHostname(session.host, session.port);
    } catch (err: unknown) {
      const classified = classifyImapError(err, session.host);
      res.status(400).json({ error: classified.message });
      return;
    }

    const explicitUids = Array.isArray(body.uids)
      ? body.uids
          .map((u) => Number(u))
          .filter((u) => Number.isInteger(u) && u > 0)
          .slice(0, IMAP_INITIAL_UNREAD_LIMIT)
      : [];
    const limit = Math.min(
      Math.max(Number(body.limit) || IMAP_INITIAL_UNREAD_LIMIT, 1),
      100
    );
    const client = createImapClient(session, 35_000);

    try {
      await client.connect();
      const lock = await client.getMailboxLock('INBOX');
      const threads: Array<Record<string, unknown>> = [];
      let totalRemainingCount = 0;
      let remainingUids: number[] = [];

      try {
        let targetUids: number[];
        if (explicitUids.length > 0) {
          targetUids = explicitUids;
          totalRemainingCount = explicitUids.length;
        } else {
          const searchResult = await client.search({ seen: false }, { uid: true });
          const allUnseenUids = Array.isArray(searchResult) ? searchResult : [];
          const sortedDesc = [...allUnseenUids].sort((a, b) => b - a);
          totalRemainingCount = sortedDesc.length;
          targetUids = sortedDesc.slice(0, limit);
          remainingUids = sortedDesc.slice(limit);
        }

        const uidChunks = chunkArray(targetUids, IMAP_FETCH_CHUNK_SIZE);
        for (const uidChunk of uidChunks) {
          for await (const msg of client.fetch(
            uidChunk,
            {
              uid: true,
              envelope: true,
              flags: true,
              internalDate: true,
              source: { start: 0, maxLength: IMAP_FETCH_MAX_BYTES },
            },
            { uid: true }
          )) {
            const envelopeFrom =
              msg.envelope?.from
                ?.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address))
                .filter(Boolean)
                .join(', ') || 'Remitente desconocido';
            const envelopeSubject = msg.envelope?.subject || '(Sin asunto)';
            const fallbackDate =
              msg.internalDate instanceof Date
                ? msg.internalDate
                : msg.internalDate
                ? new Date(msg.internalDate)
                : new Date();

            let fromAddr = envelopeFrom;
            let subject = envelopeSubject;
            let cleanedPlain = '';
            let htmlText = '';
            let receivedDate = fallbackDate;

            try {
              const parsed = await simpleParser(msg.source || Buffer.alloc(0));
              if (parsed.from?.text) fromAddr = parsed.from.text;
              if (parsed.subject) subject = parsed.subject;
              const plainText = (parsed.text || '').trim();
              htmlText = typeof parsed.html === 'string' ? parsed.html : '';
              cleanedPlain = (
                plainText ||
                htmlText
                  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
                  .replace(/<script[\s\S]*?<\/script>/gi, ' ')
                  .replace(/<[^>]+>/g, ' ')
                  .replace(/\s+/g, ' ')
                  .trim()
              ).substring(0, MAX_BODY_LENGTH);
              if (parsed.date && !Number.isNaN(parsed.date.getTime())) {
                receivedDate = parsed.date;
              }
            } catch {
              // Keep envelope fallback when a single MIME payload is malformed or truncated
              cleanedPlain = envelopeSubject;
            }

            const links = extractInspectableUrls(cleanedPlain, htmlText, 4);
            const flagsList = Array.from(msg.flags || []);

            threads.push({
              id: String(msg.uid),
              threadId: `imap-${msg.uid}`,
              provider: 'imap',
              from: fromAddr,
              subject,
              snippet: (cleanedPlain || subject).slice(0, 160),
              plainBody: cleanedPlain || subject,
              links,
              receivedAt: formatImapDateTime(receivedDate),
              receivedTimestamp: receivedDate.getTime(),
              isUnread: !flagsList.includes('\\Seen'),
              labels: flagsList.includes('IA-Resumidos')
                ? ['INBOX', 'IA-Resumidos']
                : ['INBOX'],
              permalink: `mailto:${encodeURIComponent(fromAddr)}`,
              status: 'pending',
            });
          }
        }
      } finally {
        lock.release();
      }

      await safeCloseImapClient(client);
      threads.sort(
        (a, b) => Number(b.receivedTimestamp || 0) - Number(a.receivedTimestamp || 0)
      );
      res.json({ threads, remainingUids, totalRemainingCount });
    } catch (err: unknown) {
      try {
        client.close();
      } catch {
        // Ignore
      }
      const classified = classifyImapError(err, session.host);
      res.status(classified.status).json({ error: classified.message });
    }
  });

  app.post('/api/imap/actions', async (req, res) => {
    if (!assertSameOriginForMutation(req, res)) return;
    const body = (req.body || {}) as {
      sessionId?: unknown;
      actions?: Array<{
        threadId: string;
        action: 'LABEL_AND_SUMMARIZE' | 'TRASH' | 'SPAM';
      }>;
    };
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
    const vault = getBrowserSession(getRequestBrowserSessionId(req));
    const vaultAccount = findImapAccountInVault(vault, sessionId);
    const session = vaultAccount || getActiveImapSession(sessionId);
    if (!session) {
      res.status(401).json({
        error: 'La sesión IMAP expiró o no existe. Vuelve a conectar la cuenta.',
      });
      return;
    }

    try {
      await assertPublicImapHostname(session.host, session.port);
    } catch (err: unknown) {
      const classified = classifyImapError(err, session.host);
      res.status(400).json({ error: classified.message });
      return;
    }

    const actions = Array.isArray(body.actions) ? body.actions : [];
    if (actions.length === 0) {
      res.json({ results: [] });
      return;
    }

    const allowedActions = new Set(['LABEL_AND_SUMMARIZE', 'TRASH', 'SPAM']);
    const client = createImapClient(session, 30_000);
    const results: Array<{ threadId: string; action: string; ok: boolean; error?: string }> = [];

    try {
      await client.connect();
      const mailboxes = await client.list();
      const getLeafName = (mailbox: { name: string; path: string }) =>
        (mailbox.name || mailbox.path.split(/[./]/).pop() || '').trim();
      const trashBox =
        mailboxes.find((m) => m.specialUse === '\\Trash') ||
        mailboxes.find((m) =>
          /^(trash|papelera|deleted|deleted items|deleted messages|eliminados|elementos eliminados|bin)$/i.test(
            getLeafName(m)
          )
        );
      const junkBox =
        mailboxes.find((m) => m.specialUse === '\\Junk') ||
        mailboxes.find((m) =>
          /^(junk|spam|bulk|bulk mail|correo no deseado|junk email|junk e-mail)$/i.test(
            getLeafName(m)
          )
        );

      const lock = await client.getMailboxLock('INBOX');
      try {
        for (const item of actions) {
          if (!item || typeof item.threadId !== 'string' || !allowedActions.has(item.action)) {
            results.push({
              threadId: String(item?.threadId || ''),
              action: String(item?.action || ''),
              ok: false,
              error: 'Acción IMAP inválida.',
            });
            continue;
          }
          const uidStr = item.threadId.replace(/^imap-/, '');
          const uid = Number(uidStr);
          if (!Number.isInteger(uid) || uid <= 0) {
            results.push({
              threadId: item.threadId,
              action: item.action,
              ok: false,
              error: 'UID IMAP inválido.',
            });
            continue;
          }

          try {
            if (item.action === 'LABEL_AND_SUMMARIZE') {
              await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
              try {
                await client.messageFlagsAdd(uid, ['IA-Resumidos'], { uid: true });
              } catch {
                // Some IMAP servers disallow custom keywords; \Seen is already applied
              }
            } else if (item.action === 'TRASH') {
              if (trashBox) {
                await client.messageMove(uid, trashBox.path, { uid: true });
              } else {
                await client.messageDelete(uid, { uid: true });
              }
            } else if (item.action === 'SPAM') {
              if (junkBox) {
                await client.messageMove(uid, junkBox.path, { uid: true });
              } else {
                await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
              }
            }
            results.push({ threadId: item.threadId, action: item.action, ok: true });
          } catch (actErr: unknown) {
            const classifiedAct = classifyImapError(actErr, session.host);
            results.push({
              threadId: item.threadId,
              action: item.action,
              ok: false,
              error: classifiedAct.message || 'Error al actualizar mensaje IMAP.',
            });
          }
        }
      } finally {
        lock.release();
      }

      await safeCloseImapClient(client);
      res.json({ results });
    } catch (err: unknown) {
      try {
        client.close();
      } catch {
        // Ignore
      }
      const classified = classifyImapError(err, session.host);
      res.status(classified.status).json({ error: classified.message });
    }
  });

  // Safe link-destination inspector for possible phishing verification
  app.post('/api/inspect-links', async (req, res) => {
    try {
      const bodyPayload = (req.body || {}) as {
        urls?: unknown;
        senderDomain?: unknown;
      };
      const rawUrls = Array.isArray(bodyPayload.urls)
        ? bodyPayload.urls.filter((u): u is string => typeof u === 'string').slice(0, 8)
        : [];
      const senderDomain =
        typeof bodyPayload.senderDomain === 'string'
          ? bodyPayload.senderDomain.trim().toLowerCase()
          : '';

      if (rawUrls.length === 0) {
        res.json({ results: [] });
        return;
      }

      const inspectSingleUrl = async (rawUrl: string) => {
        const initialCheck = validateExternalHttpUrl(rawUrl);
        if (!initialCheck.valid || !initialCheck.url) {
          return {
            originalUrl: rawUrl,
            originalHost: '',
            finalUrl: rawUrl,
            finalHost: '',
            redirectCount: 0,
            redirectHosts: [] as string[],
            statusCode: null as number | null,
            pageTitle: '',
            matchesSenderDomain: false,
            verdict: 'sospechoso' as const,
            note: initialCheck.reason || 'Enlace bloqueado por seguridad.',
            error: initialCheck.reason,
          };
        }

        const originalUrl = initialCheck.url.toString();
        const originalHost = initialCheck.url.hostname.toLowerCase();
        const redirectHosts: string[] = [];
        let currentUrl = originalUrl;
        let finalHost = originalHost;
        let statusCode: number | null = null;
        let pageTitle = '';
        let reachable = false;

        try {
          const MAX_HOPS = 5;
          for (let hop = 0; hop <= MAX_HOPS; hop++) {
            const parsedHop = new URL(currentUrl);
            finalHost = parsedHop.hostname.toLowerCase();

            // Verify DNS resolution does not point to private/loopback/metadata IPs
            const resolved = await dns.lookup(finalHost, { all: true });
            if (
              resolved.length === 0 ||
              resolved.some((entry) => isPrivateOrReservedIp(entry.address))
            ) {
              return {
                originalUrl,
                originalHost,
                finalUrl: currentUrl,
                finalHost,
                redirectCount: redirectHosts.length,
                redirectHosts,
                statusCode: null,
                pageTitle: '',
                matchesSenderDomain: false,
                verdict: 'sospechoso' as const,
                note: 'El enlace apunta a una dirección privada o reservada bloqueada.',
                error: 'Blocked private IP resolution',
              };
            }

            const response = await fetch(currentUrl, {
              method: 'GET',
              redirect: 'manual',
              signal: AbortSignal.timeout(3500),
              headers: {
                'User-Agent': 'SUM-MAIL-LinkInspector/1.0',
                Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
              },
            });

            statusCode = response.status;

            if (response.status >= 300 && response.status < 400) {
              await response.body?.cancel();
              const location = response.headers.get('location');
              if (!location || hop === MAX_HOPS) {
                reachable = true;
                break;
              }
              const nextAbsolute = new URL(location, currentUrl).toString();
              const nextCheck = validateExternalHttpUrl(nextAbsolute);
              if (!nextCheck.valid || !nextCheck.url) {
                return {
                  originalUrl,
                  originalHost,
                  finalUrl: nextAbsolute,
                  finalHost,
                  redirectCount: redirectHosts.length + 1,
                  redirectHosts,
                  statusCode,
                  pageTitle: '',
                  matchesSenderDomain: false,
                  verdict: 'sospechoso' as const,
                  note: nextCheck.reason || 'Redirección bloqueada hacia destino no permitido.',
                };
              }
              redirectHosts.push(nextCheck.url.hostname.toLowerCase());
              currentUrl = nextCheck.url.toString();
              continue;
            }

            reachable = true;
            const ct = (response.headers.get('content-type') || '').toLowerCase();
            if (ct.includes('text/html') && response.body) {
              const reader = response.body.getReader();
              const chunks: Uint8Array[] = [];
              let totalBytes = 0;
              while (totalBytes < 16384) {
                const { value, done } = await reader.read();
                if (done || !value) break;
                chunks.push(value);
                totalBytes += value.byteLength;
              }
              await reader.cancel();
              const combined = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
              pageTitle = extractSafeHtmlTitle(combined);
            } else {
              await response.body?.cancel();
            }
            break;
          }
        } catch {
          reachable = false;
        }

        const classified = classifyDestination({
          originalHost,
          finalHost,
          senderDomain,
          redirectCount: redirectHosts.length,
          reachable,
        });

        return {
          originalUrl,
          originalHost,
          finalUrl: currentUrl,
          finalHost,
          redirectCount: redirectHosts.length,
          redirectHosts,
          statusCode,
          pageTitle,
          matchesSenderDomain: classified.matchesSenderDomain,
          verdict: classified.verdict,
          note: classified.note,
        };
      };

      const results = await Promise.all(rawUrls.map((u) => inspectSingleUrl(u)));
      res.json({ results });
    } catch (error) {
      console.error('Error in /api/inspect-links:', error);
      res.status(500).json({ error: 'No se pudieron inspeccionar los enlaces.' });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Ruta de API no encontrada.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
