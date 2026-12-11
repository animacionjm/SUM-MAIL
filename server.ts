import 'dotenv/config';
import dns from 'dns/promises';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import {
  classifyDestination,
  extractSafeHtmlTitle,
  isPrivateOrReservedIp,
  validateExternalHttpUrl,
} from './src/utils/linkSecurity.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const MAX_BODY_LENGTH = 3000;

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

  return { status, message: rawMessage };
}

async function generateWithFallback(
  ai: GoogleGenAI,
  params: {
    contents: string;
    systemInstruction: string;
    responseSchema: Record<string, unknown>;
  }
) {
  const candidates: Array<{ model: string; thinkingLevel?: ThinkingLevel }> = [
    { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW },
    { model: 'gemini-3.5-flash-lite' },
  ];

  let lastError: unknown;
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    try {
      return await ai.models.generateContent({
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
      });
    } catch (error: unknown) {
      lastError = error;
      if (isQuotaError(error) && i < candidates.length - 1) {
        console.warn(
          `Quota exhausted on ${candidate.model}, switching to ${candidates[i + 1].model}`
        );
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
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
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
        systemInstruction:
          'Eres un especialista en ciberseguridad y clasificación de correo electrónico. Clasifica cada correo en exactamente una categoría: PHISHING (suplantación de identidad, enlaces maliciosos, urgencia falsa, solicitud de claves/pagos sospechosos), PROMOCION (publicidad, boletines comerciales, ofertas masivas, marketing), IMPORTANTE (mensajes de trabajo, clientes, facturación real, seguridad legítima o acciones requeridas) o INFORMATIVO (notificaciones legítimas sin urgencia crítica). Devuelve un resumen breve y claro en español (máximo 2 oraciones) y una razón puntual.',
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
      if (formatted.status === 429) {
        console.warn('Quota reached in /api/analyze:', formatted.message);
      } else {
        console.error('Error in /api/analyze:', error);
      }
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Batch analysis (1 Gemini call for up to 10 threads)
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
        contents: `Analiza cada correo del siguiente arreglo JSON y devuelve un resultado para cada threadId exacto:\n\n${JSON.stringify(
          serializedBatch
        )}`,
        systemInstruction:
          'Eres un especialista en ciberseguridad y clasificación de correo electrónico. Para cada correo de entrada, devuelve un objeto en español con su threadId exacto, categoria (PHISHING, PROMOCION, IMPORTANTE o INFORMATIVO), resumen (máximo 2 oraciones claras), nivelRiesgo (alto, medio o bajo) y razon breve.',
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

      const rawText = (response.text ?? '')
        .trim()
        .replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')
        .trim();
      if (!rawText) {
        res.status(502).json({
          error: 'Gemini no devolvió contenido estructurado para el lote.',
        });
        return;
      }

      const parsedArray = JSON.parse(rawText) as Array<Record<string, unknown>>;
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
      if (formatted.status === 429) {
        console.warn('Quota reached in /api/analyze-batch:', formatted.message);
      } else {
        console.error('Error in /api/analyze-batch:', error);
      }
      res.status(formatted.status).json({ error: formatted.message });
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
