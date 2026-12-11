import type { LinkInspectionResult } from '../types/mail.ts';

const MULTI_PART_TLDS = new Set([
  'com.mx',
  'org.mx',
  'gob.mx',
  'edu.mx',
  'net.mx',
  'co.uk',
  'org.uk',
  'ac.uk',
  'com.br',
  'com.ar',
  'com.co',
  'com.es',
  'com.pe',
  'com.cl',
  'com.au',
]);

const IGNORED_ASSET_EXT_REGEX =
  /\.(?:png|jpe?g|gif|svg|webp|ico|css|woff2?|ttf|eot|mp4|mp3)(?:$|\?)/i;

const SUSPICIOUS_TLDS = new Set([
  'xyz',
  'top',
  'click',
  'loan',
  'gq',
  'tk',
  'ml',
  'cf',
  'ga',
  'work',
  'zip',
  'mov',
]);

// Legitimate email service providers (ESPs), click-trackers, and SaaS link wrappers
// used routinely by real companies (banks, e-commerce, airlines, SaaS, notifications).
export const TRUSTED_REDIRECT_ROOTS = new Set([
  'sendgrid.net',
  'mandrillapp.com',
  'list-manage.com',
  'mailchi.mp',
  'hubspotlinks.com',
  'hs-email.com',
  'awstrack.me',
  'mailgun.org',
  'klaviyo.com',
  'rs6.net',
  'constantcontact.com',
  'salesforce.com',
  'exacttarget.com',
  'pardot.com',
  'marketo.com',
  'mktroute.com',
  'intercom-mail.com',
  'intercom.io',
  'zendesk.com',
  'postmarkapp.com',
  'sparkpostmail.com',
  'mailjet.com',
  'brevo.com',
  'sendinblue.com',
  'cust-email.com',
  'click.email',
  'links.gov',
  'safelinks.protection.outlook.com',
  'google.com',
  'apple.com',
  'microsoft.com',
  'stripe.com',
  'paypal.com',
  'mercadolibre.com',
  'mercadopago.com',
  'amazon.com',
]);

export function getRegistrableDomain(hostname: string): string {
  const clean = (hostname || '').trim().toLowerCase().replace(/\.$/, '');
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = (ip || '').trim().toLowerCase();
  if (!clean) return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  if (clean.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(clean.slice(7));
  }

  // IPv4 checks
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) {
    const octets = clean.split('.').map(Number);
    if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = octets;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  // IPv6 checks
  if (clean === '::' || clean === '::1') return true;
  if (
    clean.startsWith('fe80:') ||
    clean.startsWith('fe90:') ||
    clean.startsWith('fea0:') ||
    clean.startsWith('feb0:')
  ) {
    return true; // link-local fe80::/10
  }
  if (clean.startsWith('fc') || clean.startsWith('fd')) {
    return true; // unique local fc00::/7
  }

  return false;
}

export function validateImapHostname(
  rawHost: string,
  port: number = 993
): { valid: boolean; host: string; reason?: string } {
  const host = (rawHost || '').trim().toLowerCase().replace(/\.$/, '');
  if (!host) {
    return { valid: false, host: '', reason: 'Ingresa el servidor IMAP (ej. outlook.office365.com).' };
  }
  if (port !== 993 && port !== 143) {
    return {
      valid: false,
      host,
      reason: 'Solo se permiten los puertos estándar IMAP 993 (SSL/TLS) o 143 (STARTTLS).',
    };
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    !host.includes('.') ||
    /[\s/@\\]/.test(host)
  ) {
    return {
      valid: false,
      host,
      reason: 'Servidor IMAP interno o inválido no permitido.',
    };
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
    if (isPrivateOrReservedIp(host)) {
      return {
        valid: false,
        host,
        reason: 'Direcciones IP privadas o reservadas no permitidas para IMAP.',
      };
    }
  }
  return { valid: true, host };
}

export function validateExternalHttpUrl(rawUrl: string): {
  valid: boolean;
  url?: URL;
  reason?: string;
} {
  try {
    const parsed = new URL((rawUrl || '').trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, reason: 'Solo se permiten enlaces HTTP o HTTPS.' };
    }
    if (parsed.username || parsed.password) {
      return { valid: false, reason: 'Enlace con credenciales incrustadas bloqueado.' };
    }
    if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
      return { valid: false, reason: 'Puerto no estándar bloqueado por seguridad.' };
    }

    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      !host.includes('.')
    ) {
      return { valid: false, reason: 'Destino interno o local no permitido.' };
    }

    if (isPrivateOrReservedIp(host)) {
      return { valid: false, reason: 'Dirección IP privada o reservada bloqueada.' };
    }

    return { valid: true, url: parsed };
  } catch {
    return { valid: false, reason: 'URL inválida.' };
  }
}

export function extractInspectableUrls(
  plainText: string = '',
  htmlText: string = '',
  maxLinks: number = 4
): string[] {
  const candidates: string[] = [];

  // Prefer explicit <a href="..."> links from HTML first
  if (htmlText) {
    const hrefRegex = /href\s*=\s*["']([^"']+)["']/gi;
    let match: RegExpExecArray | null;
    while ((match = hrefRegex.exec(htmlText)) !== null) {
      candidates.push(match[1]);
    }
  }

  // Also collect URLs from plain text
  if (plainText) {
    const urlRegex = /https?:\/\/[^\s<>"'`]+/gi;
    let match: RegExpExecArray | null;
    while ((match = urlRegex.exec(plainText)) !== null) {
      candidates.push(match[0]);
    }
  }

  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of candidates) {
    const cleaned = raw.trim().replace(/[),.;!?'"\]>]+$/, '');
    if (!cleaned || IGNORED_ASSET_EXT_REGEX.test(cleaned)) continue;

    const check = validateExternalHttpUrl(cleaned);
    if (!check.valid || !check.url) continue;

    const normalized = check.url.toString();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);

    if (result.length >= maxLinks) break;
  }

  return result;
}

export function extractSafeHtmlTitle(htmlSnippet: string): string {
  const match = (htmlSnippet || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return '';
  return match[1]
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

export function isTrustedRedirectInfrastructure(hostname: string): boolean {
  const clean = (hostname || '').trim().toLowerCase();
  const root = getRegistrableDomain(clean);
  return TRUSTED_REDIRECT_ROOTS.has(clean) || TRUSTED_REDIRECT_ROOTS.has(root);
}

export function classifyDestination(params: {
  originalHost: string;
  finalHost: string;
  senderDomain?: string;
  redirectCount: number;
  reachable: boolean;
}): {
  matchesSenderDomain: boolean;
  verdict: LinkInspectionResult['verdict'];
  note: string;
} {
  const originalRoot = getRegistrableDomain(params.originalHost);
  const finalRoot = getRegistrableDomain(params.finalHost);
  const senderRoot = params.senderDomain
    ? getRegistrableDomain(params.senderDomain)
    : '';
  const matchesSenderDomain = Boolean(senderRoot && finalRoot === senderRoot);

  const tld = finalRoot.split('.').pop() || '';
  const isPunycode = params.finalHost.toLowerCase().includes('xn--');
  const isIpHost = /^\d{1,3}(\.\d{1,3}){3}$/.test(params.finalHost);

  if (!params.reachable) {
    return {
      matchesSenderDomain,
      verdict: 'inacceso',
      note: 'No se pudo acceder al destino final (sitio caído o bloqueado).',
    };
  }

  if (matchesSenderDomain) {
    return {
      matchesSenderDomain: true,
      verdict: 'coincide_remitente',
      note:
        params.redirectCount > 0
          ? `Redirige al dominio oficial del remitente (${finalRoot}).`
          : `Pertenece al dominio del remitente (${finalRoot}).`,
    };
  }

  if (isIpHost || isPunycode || SUSPICIOUS_TLDS.has(tld)) {
    return {
      matchesSenderDomain: false,
      verdict: 'sospechoso',
      note: `Destino de alto riesgo (${params.finalHost}) distinto al remitente.`,
    };
  }

  if (
    isTrustedRedirectInfrastructure(params.originalHost) ||
    isTrustedRedirectInfrastructure(params.finalHost)
  ) {
    return {
      matchesSenderDomain: false,
      verdict: 'externo',
      note: `Plataforma legítima de envíos o servicio externo (${finalRoot}).`,
    };
  }

  if (params.redirectCount > 0 && originalRoot !== finalRoot && senderRoot) {
    return {
      matchesSenderDomain: false,
      verdict: 'externo',
      note: `Redirige a dominio externo (${finalRoot}); verifica si coincide con la empresa.`,
    };
  }

  return {
    matchesSenderDomain: false,
    verdict: 'externo',
    note: `Apunta al dominio externo ${finalRoot}.`,
  };
}
