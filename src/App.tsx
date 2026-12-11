import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { User } from 'firebase/auth';
import {
  ActivityLogEntry,
  BlacklistEntry,
  DailySummaryItem,
  EmailThread,
  ProposedTriageAction,
  WhitelistEntry,
} from './types/mail';
import {
  buildProposedAction,
  estaEnListaBlanca,
  estaEnListaNegra,
  extractDomain,
  extractEmailAddress,
  formatMexicanTime,
  hasTargetLabel,
  LABEL_NAME,
  registerPhishingBlacklistEntries,
  selectEligibleThreads,
  truncatePlainBody,
} from './utils/triageEngine';
import { extractInspectableUrls } from './utils/linkSecurity';
import { pause } from './utils/gmailRateLimit';
import {
  clearAccessToken,
  getAccessToken,
  googleSignIn,
  initAuth,
  logout,
} from './services/firebaseAuth';
import {
  analyzeEmailBatchWithGemini,
  analyzeEmailWithGemini,
  clearGmailCache,
  executeGmailActions,
  fetchGmailThreadsByRefs,
  fetchGmailUnreadThreads,
  inspectEmailLinks,
} from './services/gmailClient';
import { NavSection, TopBar } from './components/TopBar';
import { InboxTriageView } from './components/InboxTriageView';
import { DailySummaryView } from './components/DailySummaryView';
import { WhitelistView } from './components/WhitelistView';
import { BlacklistView } from './components/BlacklistView';
import { ActivityLogView } from './components/ActivityLogView';
import { ConfirmationModal } from './components/ConfirmationModal';

const STORAGE_KEYS = {
  whitelist: 'sum_mail_whitelist_v1',
  blacklist: 'sum_mail_blacklist_v1',
  summaries: 'sum_mail_summaries_v1',
  logs: 'sum_mail_logs_v1',
};

function loadStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('inbox');

  // Auth state
  const [user, setUser] = useState<User | null>(null);
  const [hasGmailToken, setHasGmailToken] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Domain state
  const [whitelist, setWhitelist] = useState<WhitelistEntry[]>(() =>
    loadStored(STORAGE_KEYS.whitelist, [])
  );
  const [blacklist, setBlacklist] = useState<BlacklistEntry[]>(() =>
    loadStored(STORAGE_KEYS.blacklist, [])
  );
  const [summaries, setSummaries] = useState<DailySummaryItem[]>(() =>
    loadStored(STORAGE_KEYS.summaries, [])
  );
  const [logs, setLogs] = useState<ActivityLogEntry[]>(() =>
    loadStored(STORAGE_KEYS.logs, [])
  );

  // Live Gmail threads state
  const [gmailThreads, setGmailThreads] = useState<EmailThread[]>([]);
  const [pendingUnreadRefs, setPendingUnreadRefs] = useState<
    Array<{ id: string; threadId: string }>
  >([]);
  const [totalUnreadRemaining, setTotalUnreadRemaining] = useState<number | null>(null);
  const [isRemainingEstimate, setIsRemainingEstimate] = useState(false);
  const [isLoadingThreads, setIsLoadingThreads] = useState(false);
  const [loadingProgress, setLoadingProgress] = useState<string | null>(null);

  // Analysis & Confirmation state
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisProgress, setAnalysisProgress] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [proposedActions, setProposedActions] = useState<ProposedTriageAction[]>([]);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);
  const [executionProgress, setExecutionProgress] = useState<string | null>(null);

  // Persist domain state
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.whitelist, JSON.stringify(whitelist));
    } catch {
      // Ignore storage quota errors
    }
  }, [whitelist]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.blacklist, JSON.stringify(blacklist));
    } catch {
      // Ignore storage quota errors
    }
  }, [blacklist]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.summaries, JSON.stringify(summaries));
    } catch {
      // Ignore storage quota errors
    }
  }, [summaries]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.logs, JSON.stringify(logs));
    } catch {
      // Ignore storage quota errors
    }
  }, [logs]);

  const loadLiveGmailThreads = useCallback(async (token: string) => {
    setIsLoadingThreads(true);
    setLoadingProgress('Conectando con Gmail...');
    setErrorMessage(null);
    try {
      const data = await fetchGmailUnreadThreads(
        token,
        (loaded, total) => {
          if (total > 0) {
            setLoadingProgress(`Cargando ${loaded}/${total}...`);
          }
        },
        (statusMsg) => {
          setLoadingProgress(statusMsg);
        }
      );
      setGmailThreads(data.threads);
      setPendingUnreadRefs(data.pendingRefs);
      setTotalUnreadRemaining(data.totalRemainingCount);
      setIsRemainingEstimate(data.isRemainingEstimate);
      if (data.warningMessage) {
        setErrorMessage(data.warningMessage);
      }
    } catch (err: unknown) {
      const e = err as Error;
      setErrorMessage(e.message || 'No se pudieron cargar los correos de Gmail.');
    } finally {
      setIsLoadingThreads(false);
      setLoadingProgress(null);
    }
  }, []);

  const handleLoadAllUnreadThreads = useCallback(async () => {
    if (pendingUnreadRefs.length === 0) return;
    const token = getAccessToken();
    if (!token) {
      setHasGmailToken(false);
      setErrorMessage(
        'Tu sesión de Google expiró. Vuelve a conectar con Google para descargar todos los correos.'
      );
      return;
    }

    setIsLoadingThreads(true);
    setLoadingProgress(`Cargando 0/${pendingUnreadRefs.length} restantes...`);
    setErrorMessage(null);
    try {
      const extra = await fetchGmailThreadsByRefs(
        token,
        pendingUnreadRefs,
        (loaded, total) => {
          setLoadingProgress(`Cargando ${loaded}/${total} restantes...`);
        },
        (statusMsg) => {
          setLoadingProgress(statusMsg);
        }
      );
      setPendingUnreadRefs(extra.remainingUnfetchedRefs);
      if (extra.threads.length > 0) {
        setGmailThreads((prev) => {
          const existingIds = new Set(prev.map((t) => t.threadId));
          return [
            ...prev,
            ...extra.threads.filter((t) => !existingIds.has(t.threadId)),
          ];
        });
      }
      if (extra.warningMessage) {
        setErrorMessage(extra.warningMessage);
      }
    } catch (err: unknown) {
      const e = err as Error;
      setErrorMessage(e.message || 'No se pudieron cargar todos los correos.');
    } finally {
      setIsLoadingThreads(false);
      setLoadingProgress(null);
    }
  }, [pendingUnreadRefs]);

  useEffect(() => {
    const unsubscribe = initAuth(
      (authedUser, token) => {
        setUser(authedUser);
        setHasGmailToken(Boolean(token));
      },
      (authedUser) => {
        setUser(authedUser);
        setHasGmailToken(false);
      }
    );
    return () => unsubscribe();
  }, []);

  const handleGoogleSignIn = async () => {
    setIsLoggingIn(true);
    setErrorMessage(null);
    try {
      const result = await googleSignIn();
      if (result) {
        setUser(result.user);
        setHasGmailToken(true);
        await loadLiveGmailThreads(result.accessToken);
      }
    } catch (err: unknown) {
      const e = err as Error;
      setErrorMessage(e.message || 'No se pudo iniciar sesión con Google.');
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleSignOut = async () => {
    await logout();
    clearAccessToken();
    clearGmailCache();
    setUser(null);
    setHasGmailToken(false);
    setGmailThreads([]);
    setPendingUnreadRefs([]);
    setTotalUnreadRemaining(null);
    setIsRemainingEstimate(false);
  };

  const appendLogs = useCallback((entries: Omit<ActivityLogEntry, 'id'>[]) => {
    if (entries.length === 0) return;
    setLogs((prev) => [
      ...entries.map((entry, idx) => ({
        ...entry,
        id: `log-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      })),
      ...prev,
    ]);
  }, []);

  const runAnalysisForThreads = async (
    targetThreads: EmailThread[],
    options?: { initialWarning?: string; skipStartLoading?: boolean }
  ) => {
    if (!options?.skipStartLoading) {
      setErrorMessage(options?.initialWarning || null);
      setIsAnalyzing(true);
    } else if (options?.initialWarning) {
      setErrorMessage(options.initialWarning);
    }

    const pendingLogs: Omit<ActivityLogEntry, 'id'>[] = [];
    const actions: ProposedTriageAction[] = [];
    let partialWarning = options?.initialWarning || '';

    try {
      const alreadyLabeled = targetThreads.filter((t) =>
        hasTargetLabel(t.labels, LABEL_NAME)
      );
      for (const labeled of alreadyLabeled) {
        const skippedAction = buildProposedAction(labeled, null, false, LABEL_NAME);
        actions.push(skippedAction);
        pendingLogs.push({
          timestamp: formatMexicanTime(),
          tag: 'OMITIDO - YA ETIQUETADO',
          from: labeled.from,
          subject: labeled.subject,
          detail: `Hilo omitido porque ya cuenta con la etiqueta ${LABEL_NAME}.`,
        });
      }

      const eligible = selectEligibleThreads(targetThreads, LABEL_NAME, Infinity);

      // 1. Check Blacklist first (instant TRASH without Gemini)
      const blacklistedThreads = eligible.filter((t) =>
        estaEnListaNegra(t.from, blacklist)
      );
      // 2. Check Whitelist (instant LABEL_AND_SUMMARIZE without Gemini)
      const whitelistedThreads = eligible.filter(
        (t) => !estaEnListaNegra(t.from, blacklist) && estaEnListaBlanca(t.from, whitelist)
      );
      // 3. Remaining threads require Gemini classification
      const externalThreads = eligible.filter(
        (t) => !estaEnListaNegra(t.from, blacklist) && !estaEnListaBlanca(t.from, whitelist)
      );

      for (const bt of blacklistedThreads) {
        actions.push(buildProposedAction(bt, null, false, LABEL_NAME, true));
      }

      for (const wt of whitelistedThreads) {
        actions.push(buildProposedAction(wt, null, true, LABEL_NAME, false));
      }

      if (externalThreads.length === 1) {
        setAnalysisProgress('Analizando 1 hilo con Gemini...');
        const t = externalThreads[0];
        const analysis = await analyzeEmailWithGemini({
          remitente: t.from,
          asunto: t.subject,
          cuerpo: truncatePlainBody(t.plainBody),
        });
        actions.push(buildProposedAction(t, analysis, false, LABEL_NAME));
      } else if (externalThreads.length > 1) {
        const isLargeRun = externalThreads.length > 60;
        const BATCH_CHUNK = isLargeRun ? 35 : 15;
        const BODY_LIMIT = isLargeRun ? 950 : 1800;
        const CONCURRENT_BATCHES = isLargeRun ? 1 : 2;
        const chunks: EmailThread[][] = [];
        for (let i = 0; i < externalThreads.length; i += BATCH_CHUNK) {
          chunks.push(externalThreads.slice(i, i + BATCH_CHUNK));
        }

        let processedCount = 0;
        let stopRemainingWaves = false;
        setAnalysisProgress(
          `Analizando 0 de ${externalThreads.length} hilos con Gemini...`
        );

        const analyzeChunkWithRetry = async (chunk: EmailThread[]) => {
          const payload = chunk.map((t) => ({
            threadId: t.threadId,
            remitente: t.from,
            asunto: t.subject,
            cuerpo: truncatePlainBody(t.plainBody, BODY_LIMIT),
          }));
          try {
            return await analyzeEmailBatchWithGemini(payload);
          } catch {
            await pause(3000);
            try {
              return await analyzeEmailBatchWithGemini(payload);
            } catch {
              await pause(8000);
              return analyzeEmailBatchWithGemini(payload);
            }
          }
        };

        for (let i = 0; i < chunks.length && !stopRemainingWaves; i += CONCURRENT_BATCHES) {
          const wave = chunks.slice(i, i + CONCURRENT_BATCHES);
          const waveSettled = await Promise.allSettled(
            wave.map(async (chunk) => {
              const batchResults = await analyzeChunkWithRetry(chunk);
              processedCount += chunk.length;
              setAnalysisProgress(
                `Analizando ${Math.min(processedCount, externalThreads.length)} de ${externalThreads.length} hilos...`
              );
              return { chunk, batchResults };
            })
          );

          for (const outcome of waveSettled) {
            if (outcome.status === 'fulfilled') {
              const { chunk, batchResults } = outcome.value;
              const byId = new Map(batchResults.map((r) => [r.threadId, r]));
              for (const t of chunk) {
                const analysis = byId.get(t.threadId) || null;
                actions.push(buildProposedAction(t, analysis, false, LABEL_NAME));
              }
            } else {
              const reason = outcome.reason as Error;
              partialWarning =
                reason?.message ||
                'Se interrumpió parte del análisis con Gemini. Se muestran los correos procesados hasta el momento.';
              stopRemainingWaves = true;
            }
          }

          if (!stopRemainingWaves && i + CONCURRENT_BATCHES < chunks.length && isLargeRun) {
            await pause(900);
          }
        }
      }

      // Automatically inspect links on suspicious or phishing items (bounded for large batches)
      const threadById = new Map(targetThreads.map((t) => [t.threadId, t]));
      const suspiciousIndices = actions
        .map((a, idx) => ({ a, idx }))
        .filter(
          ({ a }) =>
            a.action === 'TRASH' ||
            a.nivelRiesgo === 'alto' ||
            a.nivelRiesgo === 'medio'
        )
        .sort((x, y) => {
          const score = (item: ProposedTriageAction) =>
            item.action === 'TRASH' && !item.isBlacklisted
              ? 3
              : item.action === 'TRASH' || item.nivelRiesgo === 'alto'
              ? 2
              : 1;
          return score(y.a) - score(x.a);
        });

      const tasksToInspect = suspiciousIndices
        .map(({ a, idx }) => {
          const t = threadById.get(a.threadId);
          if (!t) return null;
          const urls =
            t.links && t.links.length > 0
              ? t.links.slice(0, 3)
              : extractInspectableUrls(t.plainBody, '', 3);
          if (urls.length === 0) return null;
          return { idx, urls, senderDomain: extractDomain(t.from) };
        })
        .filter(
          (item): item is { idx: number; urls: string[]; senderDomain: string } =>
            item !== null
        )
        .slice(0, 25);

      if (tasksToInspect.length > 0) {
        const LINK_CONCURRENCY = 4;
        for (let i = 0; i < tasksToInspect.length; i += LINK_CONCURRENCY) {
          const slice = tasksToInspect.slice(i, i + LINK_CONCURRENCY);
          setAnalysisProgress(
            `Verificando enlaces sospechosos (${Math.min(i + slice.length, tasksToInspect.length)}/${tasksToInspect.length})...`
          );
          await Promise.all(
            slice.map(async (task) => {
              try {
                const linkInspections = await inspectEmailLinks(
                  task.urls,
                  task.senderDomain
                );
                if (linkInspections.length > 0) {
                  actions[task.idx] = {
                    ...actions[task.idx],
                    linkInspections,
                  };
                }
              } catch {
                // Link inspection failures should never block email triage
              }
            })
          );
        }
      }

      if (pendingLogs.length > 0) {
        appendLogs(pendingLogs);
      }

      if (partialWarning) {
        setErrorMessage(partialWarning);
      }

      if (actions.length > 0) {
        setProposedActions(actions);
        setIsConfirmOpen(true);
      } else if (!partialWarning) {
        setErrorMessage('No se encontraron correos pendientes por clasificar.');
      }
    } catch (err: unknown) {
      const e = err as Error;
      if (actions.length > 0) {
        setProposedActions(actions);
        setIsConfirmOpen(true);
      }
      setErrorMessage(e.message || 'Ocurrió un error al analizar los correos.');
    } finally {
      setIsAnalyzing(false);
      setAnalysisProgress(null);
    }
  };

  const handleRunBatchTriage = async () => {
    setErrorMessage(null);
    let combinedThreads = gmailThreads;
    let downloadWarning: string | undefined;

    if (pendingUnreadRefs.length > 0) {
      const token = getAccessToken();
      if (!token) {
        setHasGmailToken(false);
        setErrorMessage(
          'Tu sesión de Google expiró. Vuelve a conectar con Google para descargar los correos pendientes.'
        );
        return;
      }

      setIsAnalyzing(true);
      setAnalysisProgress(
        `Descargando correos restantes (0/${pendingUnreadRefs.length})...`
      );
      try {
        const extra = await fetchGmailThreadsByRefs(
          token,
          pendingUnreadRefs,
          (loaded, total) => {
            setAnalysisProgress(`Descargando correos restantes (${loaded}/${total})...`);
          },
          (statusMsg) => {
            setAnalysisProgress(statusMsg);
          }
        );
        downloadWarning = extra.warningMessage;
        setPendingUnreadRefs(extra.remainingUnfetchedRefs);

        if (extra.threads.length > 0) {
          const existingIds = new Set(gmailThreads.map((t) => t.threadId));
          const merged = [
            ...gmailThreads,
            ...extra.threads.filter((t) => !existingIds.has(t.threadId)),
          ];
          combinedThreads = merged;
          setGmailThreads(merged);
        }
      } catch (err: unknown) {
        const e = err as Error;
        setIsAnalyzing(false);
        setAnalysisProgress(null);
        setErrorMessage(e.message || 'No se pudieron descargar los correos pendientes.');
        return;
      }
    }

    const pending = combinedThreads.filter((t) => t.status === 'pending');
    if (pending.length === 0) {
      setIsAnalyzing(false);
      setAnalysisProgress(null);
      if (downloadWarning) setErrorMessage(downloadWarning);
      return;
    }

    await runAnalysisForThreads(pending, {
      initialWarning: downloadWarning,
      skipStartLoading: true,
    });
  };

  const handleAnalyzeSingleThread = (thread: EmailThread) => {
    void runAnalysisForThreads([thread]);
  };

  const handleToggleConfirmSelect = (threadId: string) => {
    setProposedActions((prev) =>
      prev.map((item) =>
        item.threadId === threadId ? { ...item, selected: !item.selected } : item
      )
    );
  };

  const handleToggleAllConfirm = (selectAll: boolean) => {
    setProposedActions((prev) =>
      prev.map((item) =>
        item.action === 'TRASH' || item.action === 'SPAM' || item.action === 'LABEL_AND_SUMMARIZE'
          ? { ...item, selected: selectAll }
          : item
      )
    );
  };

  const handleOverrideActionAsSafe = (threadId: string) => {
    setProposedActions((prev) =>
      prev.map((item) => {
        if (item.threadId !== threadId) return item;
        return {
          ...item,
          action: 'LABEL_AND_SUMMARIZE',
          logTag: 'GUARDADO PARA RESUMEN',
          categoria: 'INFORMATIVO',
          nivelRiesgo: 'bajo',
          isBlacklisted: false,
          resumen:
            item.resumen && item.resumen.trim()
              ? item.resumen
              : `Correo revisado manualmente como seguro. Asunto: ${item.subject}.`,
          razon: 'Marcado manualmente como legítimo tras revisar el destino de los enlaces.',
          selected: true,
        };
      })
    );
  };

  const handleConfirmExecute = async () => {
    const confirmed = proposedActions.filter(
      (a) =>
        a.selected &&
        (a.action === 'TRASH' || a.action === 'SPAM' || a.action === 'LABEL_AND_SUMMARIZE')
    );
    if (confirmed.length === 0) {
      setIsConfirmOpen(false);
      return;
    }

    setIsExecuting(true);
    setErrorMessage(null);

    try {
      const newLogs: Omit<ActivityLogEntry, 'id'>[] = [];
      const newSummaries: DailySummaryItem[] = [];
      const phishingToBlacklist: Array<{ from: string; razon: string }> = [];
      const nowTime = formatMexicanTime();
      const todayKey = new Date().toISOString().slice(0, 10);

      const token = getAccessToken();
      if (!token) {
        setHasGmailToken(false);
        throw new Error(
          'Tu sesión de Google expiró. Vuelve a conectar con Google para aplicar los cambios.'
        );
      }

      setExecutionProgress(`Aplicando 0/${confirmed.length}...`);
      const apiRes = await executeGmailActions(
        token,
        confirmed.map((c) => ({
          threadId: c.threadId,
          action: c.action as 'LABEL_AND_SUMMARIZE' | 'TRASH' | 'SPAM',
        })),
        (done, total) => {
          setExecutionProgress(`Aplicando ${done}/${total}...`);
        }
      );

      if (apiRes.labelCreated) {
        newLogs.push({
          timestamp: nowTime,
          tag: 'ETIQUETA CREADA',
          from: 'Gmail',
          subject: LABEL_NAME,
          detail: `Se creó automáticamente la etiqueta "${LABEL_NAME}" en tu cuenta.`,
        });
      }

      const successfulIds = new Set(
        apiRes.results.filter((r) => r.ok).map((r) => r.threadId)
      );
      const failedResults = apiRes.results.filter((r) => !r.ok);
      if (failedResults.length > 0) {
        setErrorMessage(
          failedResults[0].error ||
            `No se pudieron actualizar ${failedResults.length} hilo(s) en Gmail.`
        );
      }

      for (const item of confirmed) {
        if (!successfulIds.has(item.threadId)) continue;

        if (item.action === 'TRASH') {
          newLogs.push({
            timestamp: nowTime,
            tag: item.isBlacklisted ? 'LISTA NEGRA' : 'ELIMINADO - PHISHING',
            from: item.from,
            subject: item.subject,
            detail: item.razon,
          });
          phishingToBlacklist.push({
            from: item.from,
            razon: item.razon,
          });
        } else if (item.action === 'SPAM') {
          newLogs.push({
            timestamp: nowTime,
            tag: 'SPAM - PROMOCIÓN',
            from: item.from,
            subject: item.subject,
            detail: item.razon,
          });
        } else if (item.action === 'LABEL_AND_SUMMARIZE') {
          newLogs.push({
            timestamp: nowTime,
            tag: item.logTag,
            from: item.from,
            subject: item.subject,
            detail: item.resumen,
          });
          newSummaries.push({
            id: `sum-${Date.now()}-${item.threadId}`,
            threadId: item.threadId,
            remitente: item.from,
            asunto: item.subject,
            resumen: item.resumen,
            enlace: item.permalink,
            fecha: nowTime,
            dateKey: todayKey,
            origen: item.isWhitelisted ? 'lista_blanca' : 'gemini',
            categoria: item.categoria,
          });
        }
      }

      if (phishingToBlacklist.length > 0) {
        setBlacklist((prev) =>
          registerPhishingBlacklistEntries(prev, phishingToBlacklist, todayKey)
        );
      }

      if (newSummaries.length > 0) {
        setSummaries((prev) => {
          const existingThreadIds = new Set(prev.map((s) => s.threadId));
          const uniqueNew = newSummaries.filter(
            (s) => !existingThreadIds.has(s.threadId)
          );
          return [...uniqueNew, ...prev];
        });
      }

      appendLogs(newLogs);

      const actionMap = new Map(confirmed.map((c) => [c.threadId, c.action]));
      setGmailThreads((list) =>
        list.map((t) => {
          if (!successfulIds.has(t.threadId)) return t;
          const act = actionMap.get(t.threadId);
          if (act === 'TRASH') {
            return { ...t, status: 'trashed' as const };
          }
          if (act === 'SPAM') {
            return { ...t, status: 'spam' as const };
          }
          if (act === 'LABEL_AND_SUMMARIZE') {
            const withoutUnread = t.labels.filter(
              (lbl) => lbl.trim().toUpperCase() !== 'UNREAD'
            );
            const updatedLabels = hasTargetLabel(withoutUnread, LABEL_NAME)
              ? withoutUnread
              : [...withoutUnread, LABEL_NAME];
            return {
              ...t,
              isUnread: false,
              status: 'labeled' as const,
              labels: updatedLabels,
            };
          }
          return t;
        })
      );

      if (successfulIds.size > 0) {
        setTotalUnreadRemaining((prev) =>
          prev === null ? null : Math.max(0, prev - successfulIds.size)
        );
      }

      setIsConfirmOpen(false);
      setProposedActions([]);
    } catch (err: unknown) {
      const e = err as Error;
      setErrorMessage(e.message || 'No se pudieron aplicar las acciones.');
      setIsConfirmOpen(false);
    } finally {
      setIsExecuting(false);
      setExecutionProgress(null);
    }
  };

  const handleAddWhitelist = (pattern: string, note: string) => {
    const newEntry: WhitelistEntry = {
      id: `wl-${Date.now()}`,
      pattern,
      note,
      addedAt: new Date().toISOString().slice(0, 10),
    };
    setWhitelist((prev) => [newEntry, ...prev]);
  };

  const handleQuickAddWhitelist = (fromHeader: string) => {
    const email = extractEmailAddress(fromHeader);
    if (!email) return;
    if (whitelist.some((w) => w.pattern.toLowerCase() === email)) return;
    handleAddWhitelist(email, 'Agregado desde bandeja');
  };

  const handleRemoveWhitelist = (id: string) => {
    setWhitelist((prev) => prev.filter((w) => w.id !== id));
  };

  const handleAddBlacklist = (pattern: string, reason: string) => {
    const newEntry: BlacklistEntry = {
      id: `bl-${Date.now()}`,
      pattern,
      reason,
      addedAt: new Date().toISOString().slice(0, 10),
      source: 'manual',
      hits: 0,
    };
    setBlacklist((prev) => [newEntry, ...prev]);
  };

  const handleQuickAddBlacklist = (fromHeader: string) => {
    const email = extractEmailAddress(fromHeader);
    if (!email) return;
    if (blacklist.some((b) => b.pattern.toLowerCase() === email)) return;
    handleAddBlacklist(email, 'Bloqueado manualmente desde bandeja');
  };

  const handleRemoveBlacklist = (id: string) => {
    setBlacklist((prev) => prev.filter((b) => b.id !== id));
  };

  // KPI metrics
  const kpiPending = useMemo(
    () =>
      gmailThreads.filter(
        (t) => t.status === 'pending' && t.isUnread && !hasTargetLabel(t.labels, LABEL_NAME)
      ).length,
    [gmailThreads]
  );
  const kpiThreatSpam = useMemo(
    () =>
      logs.filter(
        (l) =>
          l.tag === 'ELIMINADO - PHISHING' ||
          l.tag === 'LISTA NEGRA' ||
          l.tag === 'SPAM - PROMOCIÓN'
      ).length,
    [logs]
  );

  const sectionTitleMap: Record<NavSection, string> = {
    inbox: 'Bandeja y Triaje',
    summary: 'Resumen Diario',
    whitelist: 'Lista Blanca',
    blacklist: 'Lista Negra',
    logs: 'Registro de Ejecución',
  };

  return (
    <div id="top" className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <TopBar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        user={user}
        hasGmailToken={hasGmailToken}
        isLoggingIn={isLoggingIn}
        onSignIn={handleGoogleSignIn}
        onSignOut={handleSignOut}
      />

      <main className="flex-1 w-full max-w-[1280px] mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Page Header & Breadcrumb */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <p className="text-xs font-medium text-slate-500">
              Espacio de trabajo · {sectionTitleMap[activeSection]}
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 mt-1">
              {sectionTitleMap[activeSection]}
            </h1>
          </div>
          <p className="text-xs text-slate-500 font-mono">
            {user && hasGmailToken ? `Gmail: ${user.email}` : 'Gmail: Sin conectar'} · Etiqueta: {LABEL_NAME}
          </p>
        </div>

        {/* Single-Elevation 4-Column KPI Strip */}
        <div className="bg-slate-200 border border-slate-200 rounded-xl overflow-hidden grid grid-cols-2 lg:grid-cols-4 gap-px">
          <div className="bg-white px-5 py-4">
            <p className="text-xs text-slate-500">Faltan por resumir (no leídos)</p>
            <p className="font-display text-2xl font-bold tabular-nums text-slate-900 mt-1">
              {totalUnreadRemaining !== null
                ? `${isRemainingEstimate ? '~' : ''}${totalUnreadRemaining}`
                : kpiPending}
            </p>
          </div>
          <div className="bg-white px-5 py-4">
            <p className="text-xs text-slate-500">Lista blanca / negra</p>
            <p className="font-display text-2xl font-bold tabular-nums text-slate-900 mt-1">
              {whitelist.length} / {blacklist.length}
            </p>
          </div>
          <div className="bg-white px-5 py-4">
            <p className="text-xs text-slate-500">Correos resumidos</p>
            <p className="font-display text-2xl font-bold tabular-nums text-slate-900 mt-1">
              {summaries.length}
            </p>
          </div>
          <div className="bg-white px-5 py-4">
            <p className="text-xs text-slate-500">Phishing y spam filtrados</p>
            <p className="font-display text-2xl font-bold tabular-nums text-slate-900 mt-1">
              {kpiThreatSpam}
            </p>
          </div>
        </div>

        {/* Active View */}
        {activeSection === 'inbox' && (
          <InboxTriageView
            hasGmailToken={hasGmailToken}
            isLoggingIn={isLoggingIn}
            onRequestGoogleSignIn={handleGoogleSignIn}
            threads={gmailThreads}
            pendingRefsCount={pendingUnreadRefs.length}
            totalUnreadRemaining={totalUnreadRemaining}
            isRemainingEstimate={isRemainingEstimate}
            whitelist={whitelist}
            blacklist={blacklist}
            isLoadingThreads={isLoadingThreads}
            loadingProgress={loadingProgress}
            isAnalyzing={isAnalyzing}
            analysisProgress={analysisProgress}
            errorMessage={errorMessage}
            onDismissError={() => setErrorMessage(null)}
            onRefreshThreads={() => {
              const token = getAccessToken();
              if (token) void loadLiveGmailThreads(token);
            }}
            onLoadAllThreads={() => void handleLoadAllUnreadThreads()}
            onRunBatchTriage={() => void handleRunBatchTriage()}
            onAnalyzeSingleThread={handleAnalyzeSingleThread}
            onQuickAddWhitelist={handleQuickAddWhitelist}
            onQuickAddBlacklist={handleQuickAddBlacklist}
          />
        )}

        {activeSection === 'summary' && (
          <DailySummaryView
            summaries={summaries}
            onClearSummaries={() => setSummaries([])}
            onGoToInbox={() => setActiveSection('inbox')}
          />
        )}

        {activeSection === 'whitelist' && (
          <WhitelistView
            entries={whitelist}
            onAddEntry={handleAddWhitelist}
            onRemoveEntry={handleRemoveWhitelist}
          />
        )}

        {activeSection === 'blacklist' && (
          <BlacklistView
            entries={blacklist}
            onAddEntry={handleAddBlacklist}
            onRemoveEntry={handleRemoveBlacklist}
          />
        )}

        {activeSection === 'logs' && (
          <ActivityLogView logs={logs} onClearLogs={() => setLogs([])} />
        )}
      </main>

      <ConfirmationModal
        isOpen={isConfirmOpen}
        actions={proposedActions}
        isExecuting={isExecuting}
        executionProgress={executionProgress}
        onToggleSelect={handleToggleConfirmSelect}
        onToggleAll={handleToggleAllConfirm}
        onMarkAsLegit={handleOverrideActionAsSafe}
        onCancel={() => {
          setIsConfirmOpen(false);
          setProposedActions([]);
        }}
        onConfirm={handleConfirmExecute}
      />
    </div>
  );
}
