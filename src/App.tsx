import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityLogEntry,
  BlacklistEntry,
  ConnectedAccount,
  DailyDigestReport,
  DailySummaryItem,
  EmailThread,
  LogRetentionDays,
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
  getAnalysisBatchConfig,
  hasTargetLabel,
  LABEL_NAME,
  registerPhishingBlacklistEntries,
  selectEligibleThreads,
  selectLoadedThreadsForBatch,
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
import {
  disconnectMicrosoftAccount,
  executeMicrosoftActions,
  fetchMicrosoftAuthUrl,
  fetchMicrosoftOAuthStatus,
  fetchMicrosoftUnreadThreads,
  fetchSavedServerSessions,
} from './services/mailSessionClient';
import {
  getAccountMetricsSummary,
  loadScopedAccountData,
  readAccountQuickStats,
  saveScopedAccountData,
} from './utils/accountScope';
import {
  DEFAULT_LOG_MAX_ENTRIES,
  DEFAULT_LOG_RETENTION_DAYS,
  stampAndPruneLogs,
} from './utils/logRetention';
import {
  getProviderShortLabel,
  loadSessionPrefs,
  mergeRestoredAccounts,
  saveSessionPrefs,
} from './utils/sessionPrefs';
import { NavSection, TopBar } from './components/TopBar';
import { InboxTriageView } from './components/InboxTriageView';
import { DailySummaryView } from './components/DailySummaryView';
import { WhitelistView } from './components/WhitelistView';
import { BlacklistView } from './components/BlacklistView';
import { ActivityLogView } from './components/ActivityLogView';
import { ConfirmationModal } from './components/ConfirmationModal';
import { ConnectMailModal } from './components/ConnectMailModal';

interface AccountInboxSnapshot {
  threads: EmailThread[];
  pendingRefs: Array<{ id: string; threadId: string }>;
  totalRemaining: number | null;
  isEstimate: boolean;
}

export default function App() {
  const initialSessionPrefs = useMemo(() => loadSessionPrefs(localStorage), []);
  const initialRememberedGmail = useMemo<ConnectedAccount[]>(
    () =>
      initialSessionPrefs.rememberedGmailAccounts.map((acc) => ({
        id: acc.id,
        provider: 'gmail' as const,
        email: acc.email,
        label: acc.label,
        connectedAt: acc.connectedAt,
      })),
    [initialSessionPrefs]
  );
  const initialActiveGmailId = useMemo(
    () =>
      initialSessionPrefs.activeAccountId &&
      initialRememberedGmail.some((a) => a.id === initialSessionPrefs.activeAccountId)
        ? initialSessionPrefs.activeAccountId
        : null,
    [initialSessionPrefs, initialRememberedGmail]
  );

  const [activeSection, setActiveSection] = useState<NavSection>(
    initialSessionPrefs.activeSection
  );

  // Connected accounts state (Gmail + Microsoft OAuth + IMAP)
  const [accounts, setAccounts] = useState<ConnectedAccount[]>(initialRememberedGmail);
  const [activeAccountId, setActiveAccountId] = useState<string | null>(initialActiveGmailId);
  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === activeAccountId) || null,
    [accounts, activeAccountId]
  );

  // Refs to prevent stale async completions or cross-account storage writes
  const activeAccountIdRef = useRef<string | null>(initialActiveGmailId);
  const accountsRef = useRef<ConnectedAccount[]>(initialRememberedGmail);
  accountsRef.current = accounts;
  const loadedScopeRef = useRef<string | null>(initialActiveGmailId);
  const preferredAccountIdRef = useRef<string | null>(initialSessionPrefs.activeAccountId);
  const didRestoreServerSessionsRef = useRef(false);
  const inboxCacheRef = useRef<Map<string, AccountInboxSnapshot>>(new Map());
  const microsoftNextLinkRef = useRef<Map<string, string | null>>(new Map());
  const oauthPopupRef = useRef<Window | null>(null);
  const oauthPollTimerRef = useRef<number | null>(null);

  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isImapModalOpen, setIsImapModalOpen] = useState(false);
  const [isConnectingImap, setIsConnectingImap] = useState(false);
  const [isConnectingMicrosoft, setIsConnectingMicrosoft] = useState(false);
  const [microsoftOAuthConfigured, setMicrosoftOAuthConfigured] = useState(false);
  const [microsoftRedirectUri, setMicrosoftRedirectUri] = useState(
    () => `${window.location.origin}/auth/callback`
  );
  const [imapError, setImapError] = useState<string | null>(null);

  // Per-account scoped domain state
  const initialData = useMemo(
    () => loadScopedAccountData(localStorage, initialActiveGmailId),
    [initialActiveGmailId]
  );
  const [whitelist, setWhitelist] = useState<WhitelistEntry[]>(initialData.whitelist);
  const [blacklist, setBlacklist] = useState<BlacklistEntry[]>(initialData.blacklist);
  const [summaries, setSummaries] = useState<DailySummaryItem[]>(initialData.summaries);
  const [logs, setLogs] = useState<ActivityLogEntry[]>(initialData.logs);
  const [digest, setDigest] = useState<DailyDigestReport | null>(initialData.digest);
  const [logRetentionDays, setLogRetentionDays] = useState<LogRetentionDays>(
    initialData.logRetentionDays ?? DEFAULT_LOG_RETENTION_DAYS
  );
  const [archivedThreatSpamCount, setArchivedThreatSpamCount] = useState<number>(
    initialData.archivedThreatSpamCount ?? 0
  );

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
  const domainStateRef = useRef({
    whitelist,
    blacklist,
    summaries,
    logs,
    digest,
    logRetentionDays,
    archivedThreatSpamCount,
  });
  domainStateRef.current = {
    whitelist,
    blacklist,
    summaries,
    logs,
    digest,
    logRetentionDays,
    archivedThreatSpamCount,
  };

  useEffect(() => {
    if (loadedScopeRef.current !== storageScopeId) return;
    saveScopedAccountData(localStorage, storageScopeId, {
      whitelist,
      blacklist,
      summaries,
      logs,
      digest,
      logRetentionDays,
      archivedThreatSpamCount,
    });
  }, [
    storageScopeId,
    whitelist,
    blacklist,
    summaries,
    logs,
    digest,
    logRetentionDays,
    archivedThreatSpamCount,
  ]);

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
          if (total > 0 && (!accountId || activeAccountIdRef.current === accountId)) {
            setLoadingProgress(`Cargando ${loaded}/${total}...`);
          }
        },
        (statusMsg) => {
          if (!accountId || activeAccountIdRef.current === accountId) {
            setLoadingProgress(statusMsg);
          }
        }
      );
      if (accountId) {
        inboxCacheRef.current.set(accountId, {
          threads: data.threads,
          pendingRefs: data.pendingRefs,
          totalRemaining: data.totalRemainingCount,
          isEstimate: data.isRemainingEstimate,
        });
      }
      if (!accountId || activeAccountIdRef.current === accountId) {
        setThreads(data.threads);
        setPendingUnreadRefs(data.pendingRefs);
        setTotalUnreadRemaining(data.totalRemainingCount);
        setIsRemainingEstimate(data.isRemainingEstimate);
        if (data.warningMessage) {
          setErrorMessage(data.warningMessage);
        }
      }
    } catch (err: unknown) {
      const e = err as Error;
      if (!accountId || activeAccountIdRef.current === accountId) {
        setErrorMessage(e.message || 'No se pudieron cargar los correos de Gmail.');
      }
    } finally {
      if (!accountId || activeAccountIdRef.current === accountId) {
        setIsLoadingThreads(false);
        setLoadingProgress(null);
      }
    }
  }, []);

  const loadLiveImapThreads = useCallback(async (sessionId: string, accountId?: string) => {
    setIsLoadingThreads(true);
    setLoadingProgress('Conectando por IMAP...');
    setErrorMessage(null);
    try {
      const data = await fetchImapUnreadThreads(sessionId);
      const remainingRefs = (data.remainingUids || []).map((uid) => ({
        id: String(uid),
        threadId: `imap-${uid}`,
      }));
      if (accountId) {
        inboxCacheRef.current.set(accountId, {
          threads: data.threads,
          pendingRefs: remainingRefs,
          totalRemaining: data.totalRemainingCount,
          isEstimate: false,
        });
      }
      if (!accountId || activeAccountIdRef.current === accountId) {
        setThreads(data.threads);
        setPendingUnreadRefs(remainingRefs);
        setTotalUnreadRemaining(data.totalRemainingCount);
        setIsRemainingEstimate(false);
      }
    } catch (err: unknown) {
      const e = err as Error;
      if (!accountId || activeAccountIdRef.current === accountId) {
        setErrorMessage(e.message || 'No se pudieron cargar los correos IMAP.');
      }
    } finally {
      if (!accountId || activeAccountIdRef.current === accountId) {
        setIsLoadingThreads(false);
        setLoadingProgress(null);
      }
    }
  }, []);

  const loadLiveMicrosoftThreads = useCallback(async (accountId: string) => {
    setIsLoadingThreads(true);
    setLoadingProgress('Conectando con Outlook...');
    setErrorMessage(null);
    try {
      const data = await fetchMicrosoftUnreadThreads(accountId);
      microsoftNextLinkRef.current.set(accountId, data.nextLink);
      const remainingRefs = data.nextLink
        ? [{ id: data.nextLink, threadId: 'ms-next' }]
        : [];
      inboxCacheRef.current.set(accountId, {
        threads: data.threads,
        pendingRefs: remainingRefs,
        totalRemaining: data.totalRemainingCount,
        isEstimate: Boolean(data.nextLink),
      });
      if (activeAccountIdRef.current === accountId) {
        setThreads(data.threads);
        setPendingUnreadRefs(remainingRefs);
        setTotalUnreadRemaining(data.totalRemainingCount);
        setIsRemainingEstimate(Boolean(data.nextLink));
      }
    } catch (err: unknown) {
      const e = err as Error;
      if (activeAccountIdRef.current === accountId) {
        setErrorMessage(e.message || 'No se pudieron cargar los correos de Outlook.');
      }
    } finally {
      if (activeAccountIdRef.current === accountId) {
        setIsLoadingThreads(false);
        setLoadingProgress(null);
      }
    }
  }, []);

  const activateAccountScope = useCallback((account: ConnectedAccount | null) => {
    // Synchronously flush current account domain state before switching scope
    saveScopedAccountData(localStorage, loadedScopeRef.current, domainStateRef.current);

    if (!account) {
      activeAccountIdRef.current = null;
      loadedScopeRef.current = null;
      setActiveAccountId(null);
      setActiveGoogleEmail(null);
      const fallback = loadScopedAccountData(localStorage, null);
      setWhitelist(fallback.whitelist);
      setBlacklist(fallback.blacklist);
      setSummaries(fallback.summaries);
      setLogs(fallback.logs);
      setDigest(fallback.digest);
      setLogRetentionDays(fallback.logRetentionDays ?? DEFAULT_LOG_RETENTION_DAYS);
      setArchivedThreatSpamCount(fallback.archivedThreatSpamCount ?? 0);
      setThreads([]);
      setPendingUnreadRefs([]);
      setTotalUnreadRemaining(null);
      setIsRemainingEstimate(false);
      return;
    }

    activeAccountIdRef.current = account.id;
    loadedScopeRef.current = account.id;
    setActiveAccountId(account.id);
    if (account.provider === 'gmail') {
      setActiveGoogleEmail(account.email);
    }

    const loaded = loadScopedAccountData(localStorage, account.id);
    setWhitelist(loaded.whitelist);
    setBlacklist(loaded.blacklist);
    setSummaries(loaded.summaries);
    setLogs(loaded.logs);
    setDigest(loaded.digest);
    setLogRetentionDays(loaded.logRetentionDays ?? DEFAULT_LOG_RETENTION_DAYS);
    setArchivedThreatSpamCount(loaded.archivedThreatSpamCount ?? 0);
    setDigestError(null);
    setDeleteError(null);
    setErrorMessage(null);
    setIsConfirmOpen(false);
    setProposedActions([]);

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
    if (pendingUnreadRefs.length === 0 || !activeAccount) return;
    const targetAccountId = activeAccount.id;

    if (activeAccount.provider === 'microsoft') {
      const nextLink = microsoftNextLinkRef.current.get(targetAccountId);
      if (!nextLink) {
        setPendingUnreadRefs([]);
        return;
      }
      setIsLoadingThreads(true);
      setLoadingProgress('Cargando más correos de Outlook...');
      setErrorMessage(null);
      try {
        const extra = await fetchMicrosoftUnreadThreads(targetAccountId, nextLink);
        microsoftNextLinkRef.current.set(targetAccountId, extra.nextLink);
        const restRefs = extra.nextLink ? [{ id: extra.nextLink, threadId: 'ms-next' }] : [];
        if (activeAccountIdRef.current === targetAccountId) {
          setPendingUnreadRefs(restRefs);
          if (extra.threads.length > 0) {
            setThreads((prev) => {
              const existingIds = new Set(prev.map((t) => t.threadId));
              return [
                ...prev,
                ...extra.threads.filter((t) => !existingIds.has(t.threadId)),
              ];
            });
          }
        }
      } catch (err: unknown) {
        const e = err as Error;
        if (activeAccountIdRef.current === targetAccountId) {
          setErrorMessage(e.message || 'No se pudieron cargar más correos de Outlook.');
        }
      } finally {
        if (activeAccountIdRef.current === targetAccountId) {
          setIsLoadingThreads(false);
          setLoadingProgress(null);
        }
      }
      return;
    }

    if (activeAccount.provider === 'imap') {
      if (!activeAccount.imapSessionId) {
        setErrorMessage('La sesión IMAP expiró. Vuelve a conectar la cuenta.');
        return;
      }
      const batchRefs = pendingUnreadRefs.slice(0, 60);
      const restRefs = pendingUnreadRefs.slice(60);
      const uids = batchRefs
        .map((r) => Number(r.id))
        .filter((n) => Number.isInteger(n) && n > 0);
      setIsLoadingThreads(true);
      setLoadingProgress(`Cargando ${uids.length} correos IMAP adicionales...`);
      setErrorMessage(null);
      try {
        const extra = await fetchImapUnreadThreads(activeAccount.imapSessionId, uids.length, uids);
        if (activeAccountIdRef.current === targetAccountId) {
          setPendingUnreadRefs(restRefs);
          if (extra.threads.length > 0) {
            setThreads((prev) => {
              const existingIds = new Set(prev.map((t) => t.threadId));
              return [
                ...prev,
                ...extra.threads.filter((t) => !existingIds.has(t.threadId)),
              ];
            });
          }
        }
      } catch (err: unknown) {
        const e = err as Error;
        if (activeAccountIdRef.current === targetAccountId) {
          setErrorMessage(e.message || 'No se pudieron cargar más correos IMAP.');
        }
      } finally {
        if (activeAccountIdRef.current === targetAccountId) {
          setIsLoadingThreads(false);
          setLoadingProgress(null);
        }
      }
      return;
    }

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
          if (activeAccountIdRef.current === targetAccountId) {
            setLoadingProgress(`Cargando ${loaded}/${total} restantes...`);
          }
        },
        (statusMsg) => {
          if (activeAccountIdRef.current === targetAccountId) {
            setLoadingProgress(statusMsg);
          }
        }
      );
      if (activeAccountIdRef.current === targetAccountId) {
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
      } else {
        const cachedSnapshot = inboxCacheRef.current.get(targetAccountId);
        if (cachedSnapshot) {
          const existingIds = new Set(cachedSnapshot.threads.map((t) => t.threadId));
          inboxCacheRef.current.set(targetAccountId, {
            ...cachedSnapshot,
            pendingRefs: extra.remainingUnfetchedRefs,
            threads: [
              ...cachedSnapshot.threads,
              ...extra.threads.filter((t) => !existingIds.has(t.threadId)),
            ],
          });
        }
      }
    } catch (err: unknown) {
      const e = err as Error;
      if (activeAccountIdRef.current === targetAccountId) {
        setErrorMessage(e.message || 'No se pudieron cargar todos los correos.');
      }
    } finally {
      if (activeAccountIdRef.current === targetAccountId) {
        setIsLoadingThreads(false);
        setLoadingProgress(null);
      }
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

  // Persist active section/tab, active account ID, and non-sensitive Gmail profile metadata
  useEffect(() => {
    const rememberedGmailAccounts = accounts
      .filter((a) => a.provider === 'gmail')
      .map((a) => ({
        id: a.id,
        email: a.email,
        label: a.label,
        connectedAt: a.connectedAt,
      }));
    const idToSave =
      didRestoreServerSessionsRef.current
        ? activeAccountId
        : activeAccountId || preferredAccountIdRef.current;
    saveSessionPrefs(localStorage, {
      activeSection,
      activeAccountId: idToSave,
      rememberedGmailAccounts,
    });
  }, [activeSection, activeAccountId, accounts]);

  const syncServerSessions = useCallback(
    async (preferNewestMicrosoft: boolean = false) => {
      try {
        const serverAccounts = await fetchSavedServerSessions();
        didRestoreServerSessionsRef.current = true;

        const merged = mergeRestoredAccounts(accountsRef.current, serverAccounts);
        let chosenAccount: ConnectedAccount | null = null;
        if (preferNewestMicrosoft) {
          const msAccounts = serverAccounts.filter((a) => a.provider === 'microsoft');
          if (msAccounts.length > 0) {
            msAccounts.sort((a, b) => b.connectedAt.localeCompare(a.connectedAt));
            chosenAccount = msAccounts[0];
          }
        } else if (!activeAccountIdRef.current) {
          const preferredId = preferredAccountIdRef.current;
          chosenAccount =
            (preferredId && merged.find((a) => a.id === preferredId)) ||
            serverAccounts[0] ||
            merged[0] ||
            null;
        }

        setAccounts(merged);

        if (chosenAccount) {
          activateAccountScope(chosenAccount);
          if (chosenAccount.provider === 'microsoft') {
            void loadLiveMicrosoftThreads(chosenAccount.id);
          } else if (chosenAccount.provider === 'imap' && chosenAccount.imapSessionId) {
            void loadLiveImapThreads(chosenAccount.imapSessionId, chosenAccount.id);
          }
        }
      } catch {
        didRestoreServerSessionsRef.current = true;
      }
    },
    [activateAccountScope, loadLiveImapThreads, loadLiveMicrosoftThreads]
  );

  // Restore saved 7-day server sessions (Microsoft OAuth + IMAP) and load Microsoft OAuth status
  useEffect(() => {
    void syncServerSessions(false);
    void fetchMicrosoftOAuthStatus().then((status) => {
      setMicrosoftOAuthConfigured(status.configured);
      setMicrosoftRedirectUri(status.redirectUri);
    });
  }, [syncServerSessions]);

  // Listen for same-origin postMessage from Microsoft OAuth popup
  useEffect(() => {
    const clearPoll = () => {
      if (oauthPollTimerRef.current !== null) {
        window.clearInterval(oauthPollTimerRef.current);
        oauthPollTimerRef.current = null;
      }
    };
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (oauthPopupRef.current && event.source !== oauthPopupRef.current) return;
      const data = event.data as { type?: string; error?: string } | null;
      if (!data || typeof data.type !== 'string') return;
      if (data.type === 'OAUTH_AUTH_SUCCESS') {
        clearPoll();
        oauthPopupRef.current = null;
        setIsConnectingMicrosoft(false);
        setImapError(null);
        setIsImapModalOpen(false);
        void syncServerSessions(true);
      } else if (data.type === 'OAUTH_AUTH_ERROR') {
        clearPoll();
        oauthPopupRef.current = null;
        setIsConnectingMicrosoft(false);
        setImapError(data.error || 'No se pudo completar la conexión con Microsoft.');
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      clearPoll();
      window.removeEventListener('message', handleMessage);
    };
  }, [syncServerSessions]);

  const handleConnectMicrosoft = async () => {
    setIsConnectingMicrosoft(true);
    setImapError(null);
    try {
      const authUrl = await fetchMicrosoftAuthUrl();
      const popup = window.open(
        authUrl,
        'sum_mail_microsoft_oauth',
        'width=560,height=680,scrollbars=yes,resizable=yes'
      );
      if (!popup) {
        setIsConnectingMicrosoft(false);
        setImapError(
          'Tu navegador bloqueó la ventana emergente de Microsoft. Permite las ventanas emergentes e intenta de nuevo.'
        );
        return;
      }
      oauthPopupRef.current = popup;
      if (oauthPollTimerRef.current !== null) {
        window.clearInterval(oauthPollTimerRef.current);
      }
      oauthPollTimerRef.current = window.setInterval(() => {
        if (!oauthPopupRef.current || oauthPopupRef.current.closed) {
          if (oauthPollTimerRef.current !== null) {
            window.clearInterval(oauthPollTimerRef.current);
            oauthPollTimerRef.current = null;
          }
          oauthPopupRef.current = null;
          setIsConnectingMicrosoft(false);
          void syncServerSessions(true);
        }
      }, 500);
    } catch (err: unknown) {
      const e = err as Error;
      setIsConnectingMicrosoft(false);
      setImapError(e.message || 'No se pudo iniciar la conexión con Microsoft.');
    }
  };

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
    username?: string;
    password: string;
    host: string;
    port: number;
    secure: boolean;
    label: string;
  }): Promise<boolean> => {
    setIsConnectingImap(true);
    setImapError(null);
    try {
      const connected = await connectImapAccount({
        email: params.email,
        username: params.username,
        password: params.password,
        host: params.host,
        port: params.port,
        secure: params.secure,
        label: params.label,
      });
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
      void loadLiveImapThreads(connected.sessionId, accountId);
      return true;
    } catch (err: unknown) {
      const e = err as Error;
      setImapError(e.message || 'No se pudo conectar la cuenta IMAP.');
      return false;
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
      } else if (target.provider === 'microsoft') {
        void loadLiveMicrosoftThreads(target.id);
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
    } else if (target.provider === 'microsoft') {
      await disconnectMicrosoftAccount(target.id);
      microsoftNextLinkRef.current.delete(accountId);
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
    const nowMs = Date.now();
    const stamped = entries.map((entry, idx) => ({
      ...entry,
      createdAt: entry.createdAt ?? nowMs,
      id: `log-${nowMs}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
    }));

    const merged = [...stamped, ...domainStateRef.current.logs];
    const pruned = stampAndPruneLogs(merged, {
      retentionDays: domainStateRef.current.logRetentionDays,
      maxEntries: DEFAULT_LOG_MAX_ENTRIES,
      nowMs,
    });
    setLogs(pruned.keptLogs);
    if (pruned.prunedThreatSpamCount > 0) {
      setArchivedThreatSpamCount((prev) => prev + pruned.prunedThreatSpamCount);
    }
  }, []);

  // Periodic background cleanup so logs prune automatically even if the tab stays open
  useEffect(() => {
    const intervalId = setInterval(() => {
      const pruned = stampAndPruneLogs(domainStateRef.current.logs, {
        retentionDays: domainStateRef.current.logRetentionDays,
        maxEntries: DEFAULT_LOG_MAX_ENTRIES,
        nowMs: Date.now(),
      });
      if (pruned.prunedCount > 0) {
        setLogs(pruned.keptLogs);
        if (pruned.prunedThreatSpamCount > 0) {
          setArchivedThreatSpamCount((prev) => prev + pruned.prunedThreatSpamCount);
        }
      }
    }, 5 * 60 * 1000);
    return () => clearInterval(intervalId);
  }, []);

  const handleChangeLogRetention = useCallback((days: LogRetentionDays) => {
    setLogRetentionDays(days);
    const pruned = stampAndPruneLogs(domainStateRef.current.logs, {
      retentionDays: days,
      maxEntries: DEFAULT_LOG_MAX_ENTRIES,
      nowMs: Date.now(),
    });
    if (pruned.prunedCount > 0 || pruned.didNormalizeTimestamps) {
      setLogs(pruned.keptLogs);
    }
    if (pruned.prunedThreatSpamCount > 0) {
      setArchivedThreatSpamCount((prev) => prev + pruned.prunedThreatSpamCount);
    }
  }, []);

  const handleClearLogs = useCallback(() => {
    setLogs([]);
    setArchivedThreatSpamCount(0);
  }, []);

  const runAnalysisForThreads = async (
    targetThreads: EmailThread[],
    options?: { initialWarning?: string; skipStartLoading?: boolean; targetAccountId?: string | null }
  ) => {
    const targetAccountId =
      options?.targetAccountId !== undefined
        ? options.targetAccountId
        : activeAccountIdRef.current;

    if (!options?.skipStartLoading) {
      setErrorMessage(options?.initialWarning || null);
      setIsAnalyzing(true);
    } else if (options?.initialWarning) {
      setErrorMessage(options.initialWarning);
    }
    setAnalysisProgress('Preparando análisis...');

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
        if (activeAccountIdRef.current === targetAccountId) {
          setAnalysisProgress('Analizando 1 hilo con Gemini...');
        }
        const t = externalThreads[0];
        const analysis = await analyzeEmailWithGemini({
          remitente: t.from,
          asunto: t.subject,
          cuerpo: truncatePlainBody(t.plainBody),
        });
        actions.push(buildProposedAction(t, analysis, false, LABEL_NAME));
      } else if (externalThreads.length > 1) {
        const { chunkSize, bodyLimit, concurrency, wavePauseMs } =
          getAnalysisBatchConfig(externalThreads.length);
        const chunks: EmailThread[][] = [];
        for (let i = 0; i < externalThreads.length; i += chunkSize) {
          chunks.push(externalThreads.slice(i, i + chunkSize));
        }

        let processedCount = 0;
        let stopRemainingWaves = false;
        if (activeAccountIdRef.current === targetAccountId) {
          setAnalysisProgress(
            `Analizando 0 de ${externalThreads.length} hilos con Gemini...`
          );
        }

        const analyzeChunkWithRetry = async (chunk: EmailThread[]) => {
          const payload = chunk.map((t) => ({
            threadId: t.threadId,
            remitente: t.from,
            asunto: t.subject,
            cuerpo: truncatePlainBody(t.plainBody, bodyLimit),
          }));
          try {
            return await analyzeEmailBatchWithGemini(payload);
          } catch {
            await pause(1200);
            return analyzeEmailBatchWithGemini(payload);
          }
        };

        for (let i = 0; i < chunks.length && !stopRemainingWaves; i += concurrency) {
          if (activeAccountIdRef.current !== targetAccountId) break;
          const wave = chunks.slice(i, i + concurrency);
          const waveSettled = await Promise.allSettled(
            wave.map(async (chunk) => {
              const batchResults = await analyzeChunkWithRetry(chunk);
              processedCount += chunk.length;
              if (activeAccountIdRef.current === targetAccountId) {
                setAnalysisProgress(
                  `Analizando ${Math.min(processedCount, externalThreads.length)} de ${externalThreads.length} hilos...`
                );
              }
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

          if (!stopRemainingWaves && wavePauseMs > 0 && i + concurrency < chunks.length) {
            await pause(wavePauseMs);
          }
        }
      }

      if (activeAccountIdRef.current !== targetAccountId) {
        return;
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
          if (activeAccountIdRef.current !== targetAccountId) return;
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

      if (activeAccountIdRef.current !== targetAccountId) {
        return;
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
      if (activeAccountIdRef.current !== targetAccountId) return;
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
    const targetAccountId = activeAccountIdRef.current;
    const { pendingThreads, eligibleCount } = selectLoadedThreadsForBatch(
      threads,
      LABEL_NAME
    );

    if (pendingThreads.length === 0 || eligibleCount === 0) {
      setErrorMessage('No hay correos cargados pendientes por procesar.');
      return;
    }

    await runAnalysisForThreads(pendingThreads, {
      targetAccountId,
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

    const targetAccount = activeAccount;
    const targetAccountId = targetAccount.id;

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

      if (targetAccount.provider === 'gmail') {
        const token = getAccessToken(targetAccount.email);
        if (!token) {
          throw new Error(
            'Tu sesión de Google expiró. Vuelve a conectar con Google para aplicar los cambios.'
          );
        }
        apiRes = await executeGmailActions(token, actionPayload, (done, total) => {
          if (activeAccountIdRef.current === targetAccountId) {
            setExecutionProgress(`Aplicando ${done}/${total}...`);
          }
        });
      } else if (targetAccount.provider === 'microsoft') {
        apiRes = await executeMicrosoftActions(targetAccount.id, actionPayload);
      } else {
        if (!targetAccount.imapSessionId) {
          throw new Error('La sesión IMAP expiró. Vuelve a conectar la cuenta.');
        }
        apiRes = await executeImapActions(targetAccount.imapSessionId, actionPayload);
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
      if (failedResults.length > 0 && activeAccountIdRef.current === targetAccountId) {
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
            provider: targetAccount.provider,
            dateKey: todayKey,
            origen: item.isWhitelisted ? 'lista_blanca' : 'gemini',
            categoria: item.categoria,
          });
        }
      }

      const confirmedByThread = new Map(confirmed.map((c) => [c.threadId, c]));
      const applyThreadUpdates = (list: EmailThread[]): EmailThread[] =>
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
        });

      if (activeAccountIdRef.current === targetAccountId) {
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
        setThreads(applyThreadUpdates);

        if (successfulIds.size > 0) {
          setTotalUnreadRemaining((prev) =>
            prev === null ? null : Math.max(0, prev - successfulIds.size)
          );
        }

        setIsConfirmOpen(false);
        setProposedActions([]);
      } else {
        // User switched accounts while actions were in flight: persist strictly to targetAccountId
        const scoped = loadScopedAccountData(localStorage, targetAccountId);
        const updatedBlacklist =
          phishingToBlacklist.length > 0
            ? registerPhishingBlacklistEntries(
                scoped.blacklist,
                phishingToBlacklist,
                todayKey,
                scoped.whitelist
              )
            : scoped.blacklist;
        const existingThreadIds = new Set(scoped.summaries.map((s) => s.threadId));
        const uniqueNewSummaries = newSummaries.filter(
          (s) => !existingThreadIds.has(s.threadId)
        );
        const nowMs = Date.now();
        const stampedLogs: ActivityLogEntry[] = newLogs.map((entry, idx) => ({
          ...entry,
          createdAt: entry.createdAt ?? nowMs,
          id: `log-${nowMs}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        }));
        const prunedScopedLogs = stampAndPruneLogs([...stampedLogs, ...scoped.logs], {
          retentionDays: scoped.logRetentionDays ?? DEFAULT_LOG_RETENTION_DAYS,
          maxEntries: DEFAULT_LOG_MAX_ENTRIES,
          nowMs,
        });
        saveScopedAccountData(localStorage, targetAccountId, {
          ...scoped,
          blacklist: updatedBlacklist,
          summaries: [...uniqueNewSummaries, ...scoped.summaries],
          logs: prunedScopedLogs.keptLogs,
          archivedThreatSpamCount:
            (scoped.archivedThreatSpamCount ?? 0) + prunedScopedLogs.prunedThreatSpamCount,
        });
        const cachedSnapshot = inboxCacheRef.current.get(targetAccountId);
        if (cachedSnapshot) {
          inboxCacheRef.current.set(targetAccountId, {
            ...cachedSnapshot,
            threads: applyThreadUpdates(cachedSnapshot.threads),
            totalRemaining:
              cachedSnapshot.totalRemaining === null
                ? null
                : Math.max(0, cachedSnapshot.totalRemaining - successfulIds.size),
          });
        }
      }
    } catch (err: unknown) {
      const e = err as Error;
      if (activeAccountIdRef.current === targetAccountId) {
        setErrorMessage(e.message || 'No se pudieron aplicar las acciones.');
        setIsConfirmOpen(false);
      }
    } finally {
      setIsExecuting(false);
      setExecutionProgress(null);
    }
  };

  const handleGenerateDigest = async () => {
    if (summaries.length === 0) return;
    const targetAccountId = activeAccountIdRef.current;
    const snapshotSummaries = summaries;
    setIsGeneratingDigest(true);
    setDigestError(null);
    try {
      const lines = await generateDailyDigestReport(snapshotSummaries);
      const report: DailyDigestReport = {
        lines,
        generatedAt: formatMexicanDateTime(),
        itemCount: snapshotSummaries.length,
      };
      if (activeAccountIdRef.current === targetAccountId) {
        setDigest(report);
      } else {
        const scoped = loadScopedAccountData(localStorage, targetAccountId);
        saveScopedAccountData(localStorage, targetAccountId, {
          ...scoped,
          digest: report,
        });
      }
    } catch (err: unknown) {
      const e = err as Error;
      if (activeAccountIdRef.current === targetAccountId) {
        setDigestError(e.message || 'No se pudo generar el resumen de 6 líneas.');
      }
    } finally {
      setIsGeneratingDigest(false);
    }
  };

  const handleDeleteSummaryItems = async (
    itemsToDelete: DailySummaryItem[],
    _label: string
  ) => {
    if (itemsToDelete.length === 0) return;
    const targetAccount = activeAccount;
    const targetAccountId = targetAccount ? targetAccount.id : null;
    setIsDeletingFromMailbox(true);
    setDeleteError(null);

    try {
      const deletedThreadIds = new Set<string>();

      if (targetAccount) {
        const mailboxActions = itemsToDelete.map((item) => ({
          threadId: item.threadId,
          action: 'TRASH' as const,
        }));

        if (targetAccount.provider === 'gmail') {
          const token = getAccessToken(targetAccount.email);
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
          if (firstFail && activeAccountIdRef.current === targetAccountId) {
            setDeleteError(
              `Se movieron ${deletedThreadIds.size} correo(s) a Papelera, pero ${
                itemsToDelete.length - deletedThreadIds.size
              } fallaron: ${firstFail.error || 'Error de Gmail'}.`
            );
          }
        } else if (targetAccount.provider === 'microsoft') {
          const res = await executeMicrosoftActions(targetAccount.id, mailboxActions);
          for (const r of res.results) {
            if (r.ok) deletedThreadIds.add(r.threadId);
          }
          const firstFail = res.results.find((r) => !r.ok);
          if (firstFail && deletedThreadIds.size === 0) {
            throw new Error(
              firstFail.error || 'No se pudieron mover los correos a la Papelera de Outlook.'
            );
          }
        } else if (targetAccount.provider === 'imap' && targetAccount.imapSessionId) {
          const res = await executeImapActions(targetAccount.imapSessionId, mailboxActions);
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
        const nowTime = formatMexicanTime();
        const deletionLogs = itemsToDelete
          .filter((item) => deletedThreadIds.has(item.threadId))
          .map((item) => ({
            timestamp: nowTime,
            tag: 'ELIMINADO DE BANDEJA' as const,
            from: item.remitente,
            subject: item.asunto,
            detail: targetAccount
              ? `Movido a Papelera en ${getProviderShortLabel(targetAccount.provider)} desde Resumen Diario.`
              : 'Eliminado del Resumen Diario local.',
          }));

        if (activeAccountIdRef.current === targetAccountId) {
          setSummaries((prev) =>
            prev.filter((s) => !deletedThreadIds.has(s.threadId))
          );
          setThreads((prev) =>
            prev.map((t) =>
              deletedThreadIds.has(t.threadId) ? { ...t, status: 'trashed' as const } : t
            )
          );
          appendLogs(deletionLogs);
        } else {
          const scoped = loadScopedAccountData(localStorage, targetAccountId);
          const nowMs = Date.now();
          const stampedLogs: ActivityLogEntry[] = deletionLogs.map((entry, idx) => ({
            ...entry,
            createdAt: nowMs,
            id: `log-${nowMs}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          }));
          const prunedScopedLogs = stampAndPruneLogs([...stampedLogs, ...scoped.logs], {
            retentionDays: scoped.logRetentionDays ?? DEFAULT_LOG_RETENTION_DAYS,
            maxEntries: DEFAULT_LOG_MAX_ENTRIES,
            nowMs,
          });
          saveScopedAccountData(localStorage, targetAccountId, {
            ...scoped,
            summaries: scoped.summaries.filter((s) => !deletedThreadIds.has(s.threadId)),
            logs: prunedScopedLogs.keptLogs,
            archivedThreatSpamCount:
              (scoped.archivedThreatSpamCount ?? 0) + prunedScopedLogs.prunedThreatSpamCount,
          });
          if (targetAccountId) {
            const cachedSnapshot = inboxCacheRef.current.get(targetAccountId);
            if (cachedSnapshot) {
              inboxCacheRef.current.set(targetAccountId, {
                ...cachedSnapshot,
                threads: cachedSnapshot.threads.map((t) =>
                  deletedThreadIds.has(t.threadId)
                    ? { ...t, status: 'trashed' as const }
                    : t
                ),
              });
            }
          }
        }
      }
    } catch (err: unknown) {
      const e = err as Error;
      if (activeAccountIdRef.current === targetAccountId) {
        setDeleteError(e.message || 'No se pudieron eliminar los correos seleccionados.');
      }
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

  // KPI metrics scoped strictly to the currently selected account
  const kpiPending = useMemo(
    () =>
      threads.filter(
        (t) => t.status === 'pending' && t.isUnread && !hasTargetLabel(t.labels, LABEL_NAME)
      ).length,
    [threads]
  );
  const { summarizedCount: kpiSummarized, filteredThreatSpamCount: kpiThreatSpam } = useMemo(
    () => getAccountMetricsSummary(summaries, logs, archivedThreatSpamCount),
    [summaries, logs, archivedThreatSpamCount]
  );

  const accountStatsById = useMemo(() => {
    const map: Record<
      string,
      { summarizedCount: number; filteredThreatSpamCount: number }
    > = {};
    for (const acc of accounts) {
      if (acc.id === activeAccountId) {
        map[acc.id] = {
          summarizedCount: kpiSummarized,
          filteredThreatSpamCount: kpiThreatSpam,
        };
      } else {
        map[acc.id] = readAccountQuickStats(localStorage, acc.id);
      }
    }
    return map;
  }, [accounts, activeAccountId, kpiSummarized, kpiThreatSpam]);

  const sectionTitleMap: Record<NavSection, string> = {
    inbox: 'Bandeja y Triaje',
    summary: 'Resumen Diario',
    whitelist: 'Lista Blanca',
    blacklist: 'Lista Negra',
    logs: 'Registro de Ejecución',
  };

  const activeProvider: MailProviderType = activeAccount?.provider || 'gmail';

  return (
    <div id="top" className="min-h-screen flex flex-col text-slate-900">
      <TopBar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        accounts={accounts}
        activeAccount={activeAccount}
        accountStatsById={accountStatsById}
        isLoggingIn={isLoggingIn}
        onAddGoogleAccount={() => void handleAddGoogleAccount()}
        onOpenImapModal={() => {
          setImapError(null);
          setIsImapModalOpen(true);
        }}
        onSwitchAccount={handleSwitchAccount}
        onDisconnectAccount={(id) => void handleDisconnectAccount(id)}
      />

      <main className="flex-1 w-full max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6">
        {/* Page Header & Breadcrumb */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-1">
          <div>
            <p className="text-xs font-medium text-slate-500">
              Espacio de trabajo <span aria-hidden="true">·</span> {sectionTitleMap[activeSection]}
            </p>
            <h1 className="font-display text-2xl sm:text-[28px] font-bold tracking-tight text-slate-950 mt-1">
              {sectionTitleMap[activeSection]}
            </h1>
          </div>
          <p className="text-xs text-slate-500 font-mono tabular-nums">
            {activeAccount
              ? `${getProviderShortLabel(activeAccount.provider)}: ${activeAccount.email}`
              : 'Cuenta: Sin conectar'}{' '}
            <span aria-hidden="true">·</span> Etiqueta: {LABEL_NAME}
          </p>
        </div>

        {/* Single-Elevation 4-Column KPI Strip (per active account) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
          <div className="bg-white border border-slate-200/85 rounded-2xl px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <p className="text-xs font-medium text-slate-500">Faltan por resumir</p>
            <p className="font-display text-2xl sm:text-[28px] font-bold tabular-nums tracking-tight text-slate-950 mt-1.5">
              {totalUnreadRemaining !== null
                ? `${isRemainingEstimate ? '~' : ''}${totalUnreadRemaining}`
                : kpiPending}
            </p>
            <p className="text-[11px] text-slate-400 mt-1">No leídos en bandeja</p>
          </div>
          <div className="bg-white border border-slate-200/85 rounded-2xl px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <p className="text-xs font-medium text-slate-500">Lista blanca / negra</p>
            <p className="font-display text-2xl sm:text-[28px] font-bold tabular-nums tracking-tight text-slate-950 mt-1.5">
              {whitelist.length} <span className="text-slate-300 font-normal">/</span> {blacklist.length}
            </p>
            <p className="text-[11px] text-slate-400 mt-1">Reglas de esta cuenta</p>
          </div>
          <div className="bg-white border border-slate-200/85 rounded-2xl px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <p className="text-xs font-medium text-slate-500">Correos resumidos</p>
            <p
              className="font-display text-2xl sm:text-[28px] font-bold tabular-nums tracking-tight text-blue-700 mt-1.5"
              data-testid="kpi-summarized"
            >
              {kpiSummarized}
            </p>
            <p className="text-[11px] text-slate-400 mt-1">Listos en Resumen Diario</p>
          </div>
          <div className="bg-white border border-slate-200/85 rounded-2xl px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <p className="text-xs font-medium text-slate-500">Phishing y spam filtrados</p>
            <p
              className={`font-display text-2xl sm:text-[28px] font-bold tabular-nums tracking-tight mt-1.5 ${
                kpiThreatSpam > 0 ? 'text-rose-700' : 'text-slate-950'
              }`}
              data-testid="kpi-threat-spam"
            >
              {kpiThreatSpam}
            </p>
            <p className="text-[11px] text-slate-400 mt-1">Amenazas y promociones</p>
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
                else void handleAddGoogleAccount();
              } else if (activeAccount.provider === 'microsoft') {
                void loadLiveMicrosoftThreads(activeAccount.id);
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
          <ActivityLogView
            logs={logs}
            retentionDays={logRetentionDays}
            maxEntries={DEFAULT_LOG_MAX_ENTRIES}
            onChangeRetentionDays={handleChangeLogRetention}
            onClearLogs={handleClearLogs}
          />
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
        isConnectingMicrosoft={isConnectingMicrosoft}
        microsoftConfigured={microsoftOAuthConfigured}
        microsoftRedirectUri={microsoftRedirectUri}
        errorMessage={imapError}
        onClearError={() => setImapError(null)}
        onConnectImap={handleConnectImap}
        onConnectMicrosoft={() => void handleConnectMicrosoft()}
        onConnectGoogleInstead={() => void handleAddGoogleAccount()}
        onClose={() => setIsImapModalOpen(false)}
      />
    </div>
  );
}
