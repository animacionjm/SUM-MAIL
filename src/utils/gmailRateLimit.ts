export function isGmailQuotaError(
  status: number,
  message: string = '',
  reason: string = ''
): boolean {
  if (status === 429) return true;
  if (status !== 403) return false;

  const normalizedReason = reason.trim().toLowerCase();
  if (
    normalizedReason === 'ratelimitexceeded' ||
    normalizedReason === 'userratelimitexceeded' ||
    normalizedReason === 'quotaexceeded'
  ) {
    return true;
  }

  return /quota exceeded|total query cost|rate limit|userratelimitexceeded|ratelimitexceeded/i.test(
    message
  );
}

export function formatGmailApiError(
  status: number,
  rawMessage: string = '',
  reason: string = ''
): string {
  if (status === 401) {
    return 'Tu sesión de Gmail expiró. Haz clic en "Conectar con Google" para renovar el permiso.';
  }

  if (isGmailQuotaError(status, rawMessage, reason)) {
    return 'Se alcanzó el límite temporal de consultas por minuto de Gmail API. Espera 30 a 60 segundos y vuelve a intentarlo (los hilos ya cargados se conservarán en caché).';
  }

  return rawMessage || `Error de Gmail API (${status}).`;
}

export function computeBackoffDelayMs(
  attempt: number,
  retryAfterHeader?: string | null,
  baseMs: number = 2000
): number {
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(Math.round(seconds * 1000), 30000);
    }
  }
  const safeAttempt = Math.max(0, attempt);
  return Math.min(baseMs * Math.pow(2, safeAttempt), 16000);
}

/**
 * Computes a quota cooldown wait (up to 60s) so Gmail API's per-minute
 * "Units per minute per user" bucket has time to replenish on large loads.
 */
export function computeQuotaCooldownMs(
  attempt: number,
  retryAfterHeader?: string | null
): number {
  const scheduleMs = [10000, 18000, 28000, 42000];
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(Math.max(Math.round(seconds * 1000), 3000), 60000);
    }
  }
  const idx = Math.min(Math.max(0, attempt), scheduleMs.length - 1);
  return scheduleMs[idx];
}

export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
