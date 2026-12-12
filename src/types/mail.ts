export type TriageCategory = 'IMPORTANTE' | 'INFORMATIVO' | 'PROMOCION' | 'PHISHING';

export type RiskLevel = 'alto' | 'medio' | 'bajo';

export type MailProviderType = 'gmail' | 'microsoft' | 'imap';

export type TriageFilterBucket = 'pendiente' | 'phishing' | 'spam' | 'relevante';

export type DateSortOrder = 'newest' | 'oldest';

export type TriageActionType =
  | 'SKIP'
  | 'LABEL_AND_SUMMARIZE'
  | 'TRASH'
  | 'SPAM'
  | 'ERROR';

export type LogTag =
  | 'OMITIDO - YA ETIQUETADO'
  | 'LISTA BLANCA'
  | 'ELIMINADO - PHISHING'
  | 'LISTA NEGRA'
  | 'SPAM - PROMOCIÓN'
  | 'GUARDADO PARA RESUMEN'
  | 'ELIMINADO DE BANDEJA'
  | 'ETIQUETA CREADA'
  | 'ERROR - ANÁLISIS';

export interface ConnectedAccount {
  id: string;
  provider: MailProviderType;
  email: string;
  label: string;
  imapSessionId?: string;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  connectedAt: string;
}

export interface LinkInspectionResult {
  originalUrl: string;
  originalHost: string;
  finalUrl: string;
  finalHost: string;
  redirectCount: number;
  redirectHosts: string[];
  statusCode: number | null;
  pageTitle: string;
  matchesSenderDomain: boolean;
  verdict: 'coincide_remitente' | 'sospechoso' | 'externo' | 'inacceso';
  note: string;
  error?: string;
}

export interface EmailThread {
  id: string;
  threadId: string;
  provider?: MailProviderType;
  from: string;
  subject: string;
  snippet: string;
  plainBody: string;
  links?: string[];
  receivedAt: string;
  receivedTimestamp: number;
  isUnread: boolean;
  labels: string[];
  permalink: string;
  historyId?: string;
  status: 'pending' | 'labeled' | 'trashed' | 'spam';
  triageCategory?: TriageCategory;
  triageReason?: string;
  triageSummary?: string;
}

export interface GeminiAnalysisResult {
  categoria: TriageCategory;
  resumen: string;
  nivelRiesgo: RiskLevel;
  razon: string;
}

export interface ProposedTriageAction {
  threadId: string;
  from: string;
  subject: string;
  permalink: string;
  receivedAt?: string;
  receivedTimestamp?: number;
  action: TriageActionType;
  logTag: LogTag;
  categoria?: TriageCategory;
  nivelRiesgo?: RiskLevel;
  razon: string;
  resumen: string;
  isWhitelisted: boolean;
  isBlacklisted?: boolean;
  possibleFalsePositive?: boolean;
  linkInspections?: LinkInspectionResult[];
  selected: boolean;
}

export interface DailySummaryItem {
  id: string;
  threadId: string;
  remitente: string;
  asunto: string;
  resumen: string;
  enlace: string;
  fecha: string;
  receivedTimestamp?: number;
  provider?: MailProviderType;
  dateKey: string;
  origen: 'lista_blanca' | 'gemini';
  categoria?: TriageCategory;
}

export interface DailyDigestReport {
  lines: string[];
  generatedAt: string;
  itemCount: number;
}

export interface WhitelistEntry {
  id: string;
  pattern: string;
  note: string;
  addedAt: string;
}

export interface BlacklistEntry {
  id: string;
  pattern: string;
  reason: string;
  addedAt: string;
  source: 'auto' | 'manual';
  hits: number;
}

export type LogRetentionDays = 1 | 3 | 7 | 30;

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  createdAt?: number;
  tag: LogTag;
  from: string;
  subject: string;
  detail: string;
}
