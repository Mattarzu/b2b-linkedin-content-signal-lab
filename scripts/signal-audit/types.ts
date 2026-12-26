export const AUDITOR_SCHEMA_VERSION = "1.0";
export const AUDITOR_TOOL_NAME = "b2b-content-signal-auditor";

export const EXIT_OK = 0;
export const EXIT_VIOLATION = 1;
export const EXIT_INVALID_INPUT = 2;

export const SUPPORTED_FORMATS = [
  "text-post",
  "carousel",
  "video",
  "article",
  "newsletter"
] as const;

export type SupportedFormat = (typeof SUPPORTED_FORMATS)[number];

export const REPORT_FORMATS = ["json", "markdown", "html"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export const FINDING_CODES = [
  "SCHEMA_VIOLATION",
  "DUPLICATE_EXACT",
  "DUPLICATE_NEAR",
  "UNGROUNDED_CLAIM",
  "SPAM_HYPE",
  "PII_LEAK",
  "SECRET_LEAK"
] as const;

export type FindingCode = (typeof FINDING_CODES)[number];

export type FindingSeverity = "error" | "warning";

export type ClaimRecord = {
  text: string;
  metric: string | null;
  source_ids: string[];
};

export type SignalRecord = {
  id: string;
  expert_id: string;
  author: string;
  canonical_url: string;
  published_at: string;
  captured_at: string;
  format: string;
  themes: string[];
  body: string;
  researcher_note: string;
  source_ids: string[];
  claims: ClaimRecord[];
  index: number;
};

export type ParsedBatch = {
  schema_version: string;
  batch_id: string;
  recorded_at: string | null;
  source_kind: "signal-batch" | "linkedin-capture-queue";
  signals: SignalRecord[];
  schema_findings: Finding[];
};

export type Finding = {
  code: FindingCode;
  severity: FindingSeverity;
  signal_id: string;
  message: string;
  evidence: string;
};

export type SignalScore = {
  signal_id: string;
  quality_score: number;
  finding_codes: FindingCode[];
};

export type RecordedSignalSummary = {
  signal_id: string;
  author: string;
  body: string;
};

export type BaselineDiff = {
  baseline_digest: string | null;
  baseline_quality_score: number;
  current_quality_score: number;
  score_delta: number;
  score_regressed: boolean;
  new_finding_keys: string[];
  resolved_finding_keys: string[];
  signal_score_drops: Array<{
    signal_id: string;
    baseline_score: number;
    current_score: number;
  }>;
  regressed: boolean;
};

export type AuditReport = {
  schema_version: typeof AUDITOR_SCHEMA_VERSION;
  tool: typeof AUDITOR_TOOL_NAME;
  batch_id: string;
  source_kind: ParsedBatch["source_kind"];
  signal_count: number;
  quality_score: number;
  status: "pass" | "fail";
  finding_counts: Record<FindingCode, number>;
  signals: SignalScore[];
  recorded_signals: RecordedSignalSummary[];
  findings: Finding[];
  baseline: BaselineDiff | null;
  digest: string;
};

export type CliOptions = {
  inputPath: string;
  format: ReportFormat;
  outputPath: string | null;
  baselinePath: string | null;
  failOnRegression: boolean;
  rootDir: string;
  help: boolean;
};
