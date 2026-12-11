export type TriageCategory = 'IMPORTANTE' | 'INFORMATIVO' | 'PROMOCION' | 'PHISHING';

export type RiskLevel = 'alto' | 'medio' | 'bajo';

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
  | 'ETIQUETA CREADA'
  | 'ERROR - ANÁLISIS';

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
  from: string;
  subject: string;
  snippet: string;
  plainBody: string;
  links?: string[];
  receivedAt: string;
  isUnread: boolean;
  labels: string[];
  permalink: string;
  historyId?: string;
  status: 'pending' | 'labeled' | 'trashed' | 'spam';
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
  action: TriageActionType;
  logTag: LogTag;
  categoria?: TriageCategory;
  nivelRiesgo?: RiskLevel;
  razon: string;
  resumen: string;
  isWhitelisted: boolean;
  isBlacklisted?: boolean;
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
  dateKey: string;
  origen: 'lista_blanca' | 'gemini';
  categoria?: TriageCategory;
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

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  tag: LogTag;
  from: string;
  subject: string;
  detail: string;
}
