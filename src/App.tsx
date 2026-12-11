import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityLogEntry,
  BlacklistEntry,
  ConnectedAccount,
  DailyDigestReport,
  DailySummaryItem,
  EmailThread,
  MailProviderType,
  ProposedTriageAction,
  WhitelistEntry,
} from './types/mail';
import {
  buildProposedAction,
  estaEnListaBlanca,
  estaEnListaNegra,
  extractDomain,
  extractEmailAddress,
  formatMexicanDateTime,
  formatMexicanTime,
  hasTargetLabel,
  LABEL_NAME,
  registerPhishingBlacklistEntries,
  selectEligibleThreads,
  shouldAutoUncheckPhishing,
  truncatePlainBody,
} from './utils/triageEngine';
import { extractInspectableUrls } from './utils/linkSecurity';
import { pause } from './utils/gmailRateLimit';
import {
  getAccessToken,
  googleSignIn,
  initAuth,
  logout,
  removeGoogleAccountToken,
  setActiveGoogleEmail,
} from './services/firebaseAuth';
import {
  analyzeEmailBatchWithGemini,
  analyzeEmailWithGemini,
  clearGmailCache,
  executeGmailActions,
  fetchGmailThreadsByRefs,
  fetchGmailUnreadThreads,
  generateDailyDigestReport,
  inspectEmailLinks,
} from './services/gmailClient';
import {
  connectImapAccount,
  disconnectImapAccount,
  executeImapActions,
  fetchImapUnreadThreads,
} from './services/imapClient';
import { NavSection, TopBar } from './components/TopBar';
import { InboxTriageView } from './components/InboxTriageView';
import { DailySummaryView } from './components/DailySummaryView';
import { WhitelistView } from './components/WhitelistView';
import { BlacklistView } from './components/BlacklistView';
import { ActivityLogView } from './components/ActivityLogView';
import { ConfirmationModal } from './components/ConfirmationModal';
import { ConnectMailModal } from './components/ConnectMailModal';

const LEGACY_STORAGE_KEYS = {
  whitelist: 'sum_mail_whitelist_v1',
  blacklist: 'sum_mail_blacklist_v1',
  summaries: 'sum_mail_summaries_v1',
  logs: 'sum_mail_logs_v1',
};

const STORAGE_PREFIX = 'sum_mail_v2';

function scopePrefix(scopeId: string | null): string {
  const safe = (scopeId || 'default').replace(/[^a-zA-Z0-9._:@-]/g, '_');
  return `${STORAGE_PREFIX}:${safe}`;
}

function loadStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function loadAccountData(scopeId: string | null): {
  whitelist: WhitelistEntry[];
  blacklist: BlacklistEntry[];
  summaries: DailySummaryItem[];
  logs: ActivityLogEntry[];
  digest: DailyDigestReport | null;
} {
  const prefix = scopePrefix(scopeId);
  const whitelist = loadStored<WhitelistEntry[]>(
    `${prefix}:whitelist`,
    loadStored<WhitelistEntry[]>(LEGACY_STORAGE_KEYS.whitelist, [])
  );
  const blacklist = loadStored<BlacklistEntry[]>(
    `${prefix}:blacklist`,
    loadStored<BlacklistEntry[]>(LEGACY_STORAGE_KEYS.blacklist, [])
  );
  const summaries = loadStored<DailySummaryItem[]>(
    `${prefix}:summaries`,
    loadStored<DailySummaryItem[]>(LEGACY_STORAGE_KEYS.summaries, [])
  );
  const logs = loadStored<ActivityLogEntry[]>(
    `${prefix}:logs`,
    loadStored<ActivityLogEntry[]>(LEGACY_STORAGE_KEYS.logs, [])
  );
  const digest = loadStored<DailyDigestReport | null>(`${prefix}:digest`, null);

  return { whitelist, blacklist, summaries, logs, digest };
}

interface AccountInboxSnapshot {
  threads: EmailThread[];
  pendingRefs: Array<{ id: string; threadId: string }>;
  totalRemaining: number | null;
  isEstimate: boolean;
}

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('inbox');

  // Connected accounts state (Gmail + IMAP)
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === activeAccountId) || null,
    [accounts, activeAccountId]
  );

  // Per-account inbox snapshot cache for instant 1-click switching
  const inboxCacheRef = useRef<Map<string, AccountInboxSnapshot>>(new Map());

  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isImapModalOpen, setIsImapModalOpen] = useState(false);
  const [isConnectingImap, setIsConnectingImap] = useState(false);
  const [imapError, setImapError] = useState<string | null>(null);

  // Per-account scoped domain state
  const initialData = useMemo(() => loadAccountData(null), []);
  const [whitelist, setWhitelist] = useState<WhitelistEntry[]>(initialData.whitelist);
  const [blacklist, setBlacklist] = useState<BlacklistEntry[]>(initialData.blacklist);
  const [summaries, setSummaries] = useState<DailySummaryItem[]>(initialData.summaries);
  const [logs, setLogs] = useState<ActivityLogEntry[]>(initialData.logs);
  const [digest, setDigest] = useState<DailyDigestReport | null>(initialData.digest);

  // Live inbox state for currently active account
  const [threads, setThreads] = useState<EmailThread[]>([]);
  const [pendingUnreadRefs, setPendingUnreadRefs] = useState<
    Array<{ id: string; threadId: string }>
  >([]);
  const [totalUnreadRemaining, setTotalUnreadRemaining] = useState<number | null>(null);
  const [isRemainingEstimate, setIsRemainingEstimate] = useState(false);
  const [isLoadingThreads, setIsLoadingThreads] = useState(false);
  const [loadingProgress, setLoadingProgress] = useState<string | null>(null);

  // Analysis, Digest & Delete states
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisProgress, setAnalysisProgress] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [proposedActions, setProposedActions] = useState<ProposedTriageAction[]>([]);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);
  const [executionProgress, setExecutionProgress] = useState<string | null>(null);
  const [isGeneratingDigest, setIsGeneratingDigest] = useState(false);
  const [digestError, setDigestError] = useState<string | null>(null);
  const [isDeletingFromMailbox, setIsDeletingFromMailbox] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Persist scoped domain data whenever active account or domain arrays change
  const storageScopeId = activeAccount ? activeAccount.id : null;

  useEffect(() => {
    const prefix = scopePrefix(storageScopeId);
    try {
      localStorage.setItem(`${prefix}:whitelist`, JSON.stringify(whitelist));
      localStorage.setItem(`${prefix}:blacklist`, JSON.stringify(blacklist));
      localStorage.setItem(`${prefix}:summaries`, JSON.stringify(summaries));
      localStorage.setItem(`${prefix}:logs`, JSON.stringify(logs));
      if (digest) {
        localStorage.setItem(`${prefix}:digest`, JSON.stringify(digest));
      } else {
        localStorage.removeItem(`${prefix}:digest`);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [storageScopeId, whitelist, blacklist, summaries, logs, digest]);

  // Keep current account's inbox snapshot synced in memory
  useEffect(() => {
    if (!activeAccountId) return;
    inboxCacheRef.current.set(activeAccountId, {
      threads,
      pendingRefs: pendingUnreadRefs,
      totalRemaining: totalUnreadRemaining,
      isEstimate: isRemainingEstimate,
    });
  }, [activeAccountId, threads, pendingUnreadRefs, totalUnreadRemaining, isRemainingEstimate]);

  const loadLiveGmailThreads = useCallback(async (token: string, accountId?: string) => {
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
      setThreads(data.threads);
      setPendingUnreadRefs(data.pendingRefs);
      setTotalUnreadRemaining(data.totalRemainingCount);
      setIsRemainingEstimate(data.isRemainingEstimate);
      if (accountId) {
        inboxCacheRef.current.set(accountId, {
          threads: data.threads,
          pendingRefs: data.pendingRefs,
          totalRemaining: data.totalRemainingCount,
          isEstimate: data.isRemainingEstimate,
        });
      }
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

  const loadLiveImapThreads = useCallback(async (sessionId: string, accountId?: string) => {
    setIsLoadingThreads(true);
    setLoadingProgress('Conectando por IMAP...');
    setErrorMessage(null);
    try {
      const data = await fetchImapUnreadThreads(sessionId, 150);
      setThreads(data.threads);
      setPendingUnreadRefs([]);
      setTotalUnreadRemaining(data.totalRemainingCount);
      setIsRemainingEstimate(false);
      if (accountId) {
        inboxCacheRef.current.set(accountId, {
          threads: data.threads,
          pendingRefs: [],
          totalRemaining: data.totalRemainingCount,
          isEstimate: false,
        });
      }
    } catch (err: unknown) {
      const e = err as Error;
      setErrorMessage(e.message || 'No se pudieron cargar los correos IMAP.');
    } finally {
      setIsLoadingThreads(false);
      setLoadingProgress(null);
    }
  }, []);

  const activateAccountScope = useCallback((account: ConnectedAccount | null) => {
    if (!account) {
      setActiveAccountId(null);
      setActiveGoogleEmail(null);
      const fallback = loadAccountData(null);
      setWhitelist(fallback.whitelist);
      setBlacklist(fallback.blacklist);
      setSummaries(fallback.summaries);
      setLogs(fallback.logs);
      setDigest(fallback.digest);
      setThreads([]);
      setPendingUnreadRefs([]);
      setTotalUnreadRemaining(null);
      setIsRemainingEstimate(false);
      return;
    }

    setActiveAccountId(account.id);
    if (account.provider === 'gmail') {
      setActiveGoogleEmail(account.email);
    }

    const loaded = loadAccountData(account.id);
    setWhitelist(loaded.whitelist);
    setBlacklist(loaded.blacklist);
    setSummaries(loaded.summaries);
    setLogs(loaded.logs);
    setDigest(loaded.digest);
    setDigestError(null);
    setDeleteError(null);
    setErrorMessage(null);

    const snapshot = inboxCacheRef.current.get(account.id);
    if (snapshot) {
      setThreads(snapshot.threads);
      setPendingUnreadRefs(snapshot.pendingRefs);
      setTotalUnreadRemaining(snapshot.totalRemaining);
      setIsRemainingEstimate(snapshot.isEstimate);
    } else {
      setThreads([]);
      setPendingUnreadRefs([]);
      setTotalUnreadRemaining(null);
      setIsRemainingEstimate(false);
    }
  }, []);

  const handleLoadAllUnreadThreads = useCallback(async () => {
    if (pendingUnreadRefs.length === 0 || activeAccount?.provider !== 'gmail') return;
    const token = getAccessToken(activeAccount.email);
    if (!token) {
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
        setThreads((prev) => {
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
  }, [pendingUnreadRefs, activeAccount]);

  useEffect(() => {
    const unsubscribe = initAuth(
      (authedUser, token) => {
        if (!authedUser.email || !token) return;
        const emailLower = authedUser.email.toLowerCase();
        const accountId = `gmail:${emailLower}`;
        setAccounts((prev) => {
          if (prev.some((a) => a.id === accountId)) return prev;
          return [
            ...prev,
            {
              id: accountId,
              provider: 'gmail',
              email: emailLower,
              label: 'Google / Gmail',
              connectedAt: new Date().toISOString(),
            },
          ];
        });
      },
      () => {
        // Keep other connected IMAP or cached Google accounts intact
      }
    );
    return () => unsubscribe();
  }, []);

  const handleAddGoogleAccount = async () => {
    setIsLoggingIn(true);
    setErrorMessage(null);
    try {
      const result = await googleSignIn();
      if (result && result.user.email) {
        const emailLower = result.user.email.toLowerCase();
        const accountId = `gmail:${emailLower}`;
        const newAccount: ConnectedAccount = {
          id: accountId,
          provider: 'gmail',
          email: emailLower,
          label: 'Google / Gmail',
          connectedAt: new Date().toISOString(),
        };

        setAccounts((prev) => {
          const exists = prev.some((a) => a.id === accountId);
          return exists ? prev : [...prev, newAccount];
        });
        activateAccountScope(newAccount);
        await loadLiveGmailThreads(result.accessToken, accountId);
      }
    } catch (err: unknown) {
      const e = err as Error;
      setErrorMessage(e.message || 'No se pudo iniciar sesión con Google.');
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleConnectImap = async (params: {
    email: string;
    password: string;
    host: string;
    port: number;
    secure: boolean;
    label: string;
  }) => {
    setIsConnectingImap(true);
    setImapError(null);
    try {
      const connected = await connectImapAccount(params);
      const emailLower = connected.email.toLowerCase();
      const accountId = `imap:${emailLower}`;
      const newAccount: ConnectedAccount = {
        id: accountId,
        provider: 'imap',
        email: emailLower,
        label: `${params.label} (IMAP)`,
        imapSessionId: connected.sessionId,
        imapHost: connected.host,
        imapPort: connected.port,
        imapSecure: connected.secure,
        connectedAt: new Date().toISOString(),
      };

      setAccounts((prev) => [
        ...prev.filter((a) => a.id !== accountId),
        newAccount,
      ]);
      setIsImapModalOpen(false);
      activateAccountScope(newAccount);
      await loadLiveImapThreads(connected.sessionId, accountId);
    } catch (err: unknown) {
      const e = err as Error;
      setImapError(e.message || 'No se pudo conectar la cuenta IMAP.');
    } finally {
      setIsConnectingImap(false);
    }
  };

  const handleSwitchAccount = (accountId: string) => {
    const target = accounts.find((a) => a.id === accountId);
    if (!target || target.id === activeAccountId) return;

    activateAccountScope(target);

    const cached = inboxCacheRef.current.get(target.id);
    if (!cached || cached.threads.length === 0) {
      if (target.provider === 'gmail') {
        const token = getAccessToken(target.email);
        if (token) {
          void loadLiveGmailThreads(token, target.id);
        } else {
          setErrorMessage(
            `La sesión temporal de ${target.email} venció. Haz clic en "Agregar otra cuenta Google" para renovarla.`
          );
        }
      } else if (target.provider === 'imap' && target.imapSessionId) {
        void loadLiveImapThreads(target.imapSessionId, target.id);
      }
    }
  };

  const handleDisconnectAccount = async (accountId: string) => {
    const target = accounts.find((a) => a.id === accountId);
    if (!target) return;

    if (target.provider === 'imap' && target.imapSessionId) {
      await disconnectImapAccount(target.imapSessionId);
    } else if (target.provider === 'gmail') {
      removeGoogleAccountToken(target.email);
    }

    inboxCacheRef.current.delete(accountId);
    const remaining = accounts.filter((a) => a.id !== accountId);
    setAccounts(remaining);

    if (remaining.length === 0) {
      await logout().catch(() => {});
      clearGmailCache();
      activateAccountScope(null);
    } else if (activeAccountId === accountId) {
      const next = remaining[0];
      activateAccountScope(next);
    }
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

      const blacklistedThreads = eligible.filter((t) =>
        estaEnListaNegra(t.from, blacklist)
      );
      const whitelistedThreads = eligible.filter(
        (t) => !estaEnListaNegra(t.from, blacklist) && estaEnListaBlanca(t.from, whitelist)
      );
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

      // Inspect links on phishing & medium/high-risk items and flag likely false positives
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
                  const updatedAction: ProposedTriageAction = {
                    ...actions[task.idx],
                    linkInspections,
                  };
                  if (shouldAutoUncheckPhishing(updatedAction)) {
                    updatedAction.possibleFalsePositive = true;
                    updatedAction.selected = false;
                  }
                  actions[task.idx] = updatedAction;
                }
              } catch {
                // Link inspection failures should never block email triage
              }
            })
          );
        }
      }

      // Persist analyzed categories onto inbox threads so Phishing / Spam / Relevantes filters work immediately
      const analyzedByThreadId = new Map(actions.map((a) => [a.threadId, a]));
      setThreads((prev) =>
        prev.map((t) => {
          const act = analyzedByThreadId.get(t.threadId);
          if (!act || !act.categoria) return t;
          return {
            ...t,
            triageCategory: act.categoria,
            triageReason: act.razon,
            triageSummary: act.resumen,
          };
        })
      );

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
    let combinedThreads = threads;
    let downloadWarning: string | undefined;

    if (pendingUnreadRefs.length > 0 && activeAccount?.provider === 'gmail') {
      const token = getAccessToken(activeAccount.email);
      if (!token) {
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
          const existingIds = new Set(threads.map((t) => t.threadId));
          const merged = [
            ...threads,
            ...extra.threads.filter((t) => !existingIds.has(t.threadId)),
          ];
          combinedThreads = merged;
          setThreads(merged);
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

  const handleToggleAllConfirm = (selectAll: boolean, targetThreadIds?: string[]) => {
    const allowedSet = targetThreadIds ? new Set(targetThreadIds) : null;
    setProposedActions((prev) =>
      prev.map((item) => {
        if (allowedSet && !allowedSet.has(item.threadId)) return item;
        return item.action === 'TRASH' ||
          item.action === 'SPAM' ||
          item.action === 'LABEL_AND_SUMMARIZE'
          ? { ...item, selected: selectAll }
          : item;
      })
    );
  };

  const handleOverrideActionAsSafe = (threadId: string, alsoTrustAlways: boolean = false) => {
    const targetItem = proposedActions.find((p) => p.threadId === threadId);
    if (alsoTrustAlways && targetItem) {
      handleQuickAddWhitelist(targetItem.from);
    }

    setProposedActions((prev) =>
      prev.map((item) => {
        if (item.threadId !== threadId) return item;
        return {
          ...item,
          action: 'LABEL_AND_SUMMARIZE',
          logTag: alsoTrustAlways ? 'LISTA BLANCA' : 'GUARDADO PARA RESUMEN',
          categoria: alsoTrustAlways ? 'IMPORTANTE' : 'INFORMATIVO',
          nivelRiesgo: 'bajo',
          isWhitelisted: alsoTrustAlways || item.isWhitelisted,
          isBlacklisted: false,
          possibleFalsePositive: false,
          resumen:
            item.resumen && item.resumen.trim()
              ? item.resumen
              : `Correo revisado manualmente como seguro. Asunto: ${item.subject}.`,
          razon: alsoTrustAlways
            ? 'Agregado a Lista Blanca y marcado como remitente legítimo.'
            : 'Marcado manualmente como legítimo tras revisar el destino de los enlaces.',
          selected: true,
        };
      })
    );

    setThreads((prev) =>
      prev.map((t) =>
        t.threadId === threadId
          ? {
              ...t,
              triageCategory: alsoTrustAlways ? 'IMPORTANTE' : 'INFORMATIVO',
              triageReason: 'Marcado manualmente como legítimo.',
            }
          : t
      )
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

    if (!activeAccount) {
      setErrorMessage('No hay una cuenta de correo activa conectada.');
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

      let apiRes: {
        labelCreated?: boolean;
        results: Array<{ threadId: string; action: string; ok: boolean; error?: string }>;
      };

      const actionPayload = confirmed.map((c) => ({
        threadId: c.threadId,
        action: c.action as 'LABEL_AND_SUMMARIZE' | 'TRASH' | 'SPAM',
      }));

      setExecutionProgress(`Aplicando 0/${confirmed.length}...`);

      if (activeAccount.provider === 'gmail') {
        const token = getAccessToken(activeAccount.email);
        if (!token) {
          throw new Error(
            'Tu sesión de Google expiró. Vuelve a conectar con Google para aplicar los cambios.'
          );
        }
        apiRes = await executeGmailActions(token, actionPayload, (done, total) => {
          setExecutionProgress(`Aplicando ${done}/${total}...`);
        });
      } else {
        if (!activeAccount.imapSessionId) {
          throw new Error('La sesión IMAP expiró. Vuelve a conectar la cuenta.');
        }
        apiRes = await executeImapActions(activeAccount.imapSessionId, actionPayload);
      }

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
            `No se pudieron actualizar ${failedResults.length} hilo(s) en la bandeja.`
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
            fecha: item.receivedAt || formatMexicanDateTime(),
            receivedTimestamp: item.receivedTimestamp ?? Date.now(),
            provider: activeAccount.provider,
            dateKey: todayKey,
            origen: item.isWhitelisted ? 'lista_blanca' : 'gemini',
            categoria: item.categoria,
          });
        }
      }

      if (phishingToBlacklist.length > 0) {
        setBlacklist((prev) =>
          registerPhishingBlacklistEntries(prev, phishingToBlacklist, todayKey, whitelist)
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

      const confirmedByThread = new Map(confirmed.map((c) => [c.threadId, c]));
      setThreads((list) =>
        list.map((t) => {
          if (!successfulIds.has(t.threadId)) return t;
          const actItem = confirmedByThread.get(t.threadId);
          if (!actItem) return t;
          if (actItem.action === 'TRASH') {
            return { ...t, status: 'trashed' as const, triageCategory: 'PHISHING' };
          }
          if (actItem.action === 'SPAM') {
            return { ...t, status: 'spam' as const, triageCategory: 'PROMOCION' };
          }
          if (actItem.action === 'LABEL_AND_SUMMARIZE') {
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
              triageCategory: actItem.categoria || t.triageCategory,
              triageSummary: actItem.resumen,
              triageReason: actItem.razon,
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

  const handleGenerateDigest = async () => {
    if (summaries.length === 0) return;
    setIsGeneratingDigest(true);
    setDigestError(null);
    try {
      const lines = await generateDailyDigestReport(summaries);
      setDigest({
        lines,
        generatedAt: formatMexicanDateTime(),
        itemCount: summaries.length,
      });
    } catch (err: unknown) {
      const e = err as Error;
      setDigestError(e.message || 'No se pudo generar el resumen de 6 líneas.');
    } finally {
      setIsGeneratingDigest(false);
    }
  };

  const handleDeleteSummaryItems = async (
    itemsToDelete: DailySummaryItem[],
    _label: string
  ) => {
    if (itemsToDelete.length === 0) return;
    setIsDeletingFromMailbox(true);
    setDeleteError(null);

    try {
      const deletedThreadIds = new Set<string>();

      if (activeAccount) {
        const mailboxActions = itemsToDelete.map((item) => ({
          threadId: item.threadId,
          action: 'TRASH' as const,
        }));

        if (activeAccount.provider === 'gmail') {
          const token = getAccessToken(activeAccount.email);
          if (!token) {
            throw new Error(
              'Tu sesión de Google expiró. Vuelve a conectar con Google para mover los correos a la Papelera de Gmail.'
            );
          }
          const res = await executeGmailActions(token, mailboxActions);
          for (const r of res.results) {
            if (r.ok) deletedThreadIds.add(r.threadId);
          }
          const firstFail = res.results.find((r) => !r.ok);
          if (firstFail && deletedThreadIds.size === 0) {
            throw new Error(
              firstFail.error || 'No se pudieron mover los correos a la Papelera de Gmail.'
            );
          }
          if (firstFail) {
            setDeleteError(
              `Se movieron ${deletedThreadIds.size} correo(s) a Papelera, pero ${
                itemsToDelete.length - deletedThreadIds.size
              } fallaron: ${firstFail.error || 'Error de Gmail'}.`
            );
          }
        } else if (activeAccount.provider === 'imap' && activeAccount.imapSessionId) {
          const res = await executeImapActions(activeAccount.imapSessionId, mailboxActions);
          for (const r of res.results) {
            if (r.ok) deletedThreadIds.add(r.threadId);
          }
          const firstFail = res.results.find((r) => !r.ok);
          if (firstFail && deletedThreadIds.size === 0) {
            throw new Error(
              firstFail.error || 'No se pudieron mover los correos a la Papelera IMAP.'
            );
          }
        }
      } else {
        for (const item of itemsToDelete) {
          deletedThreadIds.add(item.threadId);
        }
      }

      if (deletedThreadIds.size > 0) {
        setSummaries((prev) =>
          prev.filter((s) => !deletedThreadIds.has(s.threadId))
        );
        setThreads((prev) =>
          prev.map((t) =>
            deletedThreadIds.has(t.threadId) ? { ...t, status: 'trashed' as const } : t
          )
        );
        const nowTime = formatMexicanTime();
        appendLogs(
          itemsToDelete
            .filter((item) => deletedThreadIds.has(item.threadId))
            .map((item) => ({
              timestamp: nowTime,
              tag: 'ELIMINADO DE BANDEJA',
              from: item.remitente,
              subject: item.asunto,
              detail: activeAccount
                ? `Movido a Papelera en ${activeAccount.provider === 'gmail' ? 'Gmail' : 'IMAP'} desde Resumen Diario.`
                : 'Eliminado del Resumen Diario local.',
            }))
        );
      }
    } catch (err: unknown) {
      const e = err as Error;
      setDeleteError(e.message || 'No se pudieron eliminar los correos seleccionados.');
    } finally {
      setIsDeletingFromMailbox(false);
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
      threads.filter(
        (t) => t.status === 'pending' && t.isUnread && !hasTargetLabel(t.labels, LABEL_NAME)
      ).length,
    [threads]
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

  const activeProvider: MailProviderType = activeAccount?.provider || 'gmail';

  return (
    <div id="top" className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <TopBar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        accounts={accounts}
        activeAccount={activeAccount}
        isLoggingIn={isLoggingIn}
        onAddGoogleAccount={() => void handleAddGoogleAccount()}
        onOpenImapModal={() => {
          setImapError(null);
          setIsImapModalOpen(true);
        }}
        onSwitchAccount={handleSwitchAccount}
        onDisconnectAccount={(id) => void handleDisconnectAccount(id)}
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
            {activeAccount
              ? `${activeAccount.provider === 'gmail' ? 'Gmail' : 'IMAP'}: ${activeAccount.email}`
              : 'Cuenta: Sin conectar'}{' '}
            · Etiqueta: {LABEL_NAME}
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
            isConnected={Boolean(activeAccount)}
            activeProvider={activeProvider}
            isLoggingIn={isLoggingIn}
            onRequestGoogleSignIn={() => void handleAddGoogleAccount()}
            onOpenImapModal={() => {
              setImapError(null);
              setIsImapModalOpen(true);
            }}
            threads={threads}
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
              if (!activeAccount) return;
              if (activeAccount.provider === 'gmail') {
                const token = getAccessToken(activeAccount.email);
                if (token) void loadLiveGmailThreads(token, activeAccount.id);
              } else if (activeAccount.imapSessionId) {
                void loadLiveImapThreads(activeAccount.imapSessionId, activeAccount.id);
              }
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
            digest={digest}
            isGeneratingDigest={isGeneratingDigest}
            digestError={digestError}
            isDeletingFromMailbox={isDeletingFromMailbox}
            deleteError={deleteError}
            isConnected={Boolean(activeAccount)}
            activeProvider={activeProvider}
            onGenerateDigest={() => void handleGenerateDigest()}
            onDeleteSummaryItems={handleDeleteSummaryItems}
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
        provider={activeProvider}
        actions={proposedActions}
        isExecuting={isExecuting}
        executionProgress={executionProgress}
        onToggleSelect={handleToggleConfirmSelect}
        onToggleAll={handleToggleAllConfirm}
        onMarkAsLegit={(id) => handleOverrideActionAsSafe(id, false)}
        onTrustAlways={(id) => handleOverrideActionAsSafe(id, true)}
        onCancel={() => {
          setIsConfirmOpen(false);
          setProposedActions([]);
        }}
        onConfirm={() => void handleConfirmExecute()}
      />

      <ConnectMailModal
        isOpen={isImapModalOpen}
        isConnecting={isConnectingImap}
        errorMessage={imapError}
        onConnectImap={handleConnectImap}
        onConnectGoogleInstead={() => void handleAddGoogleAccount()}
        onClose={() => setIsImapModalOpen(false)}
      />
    </div>
  );
}
