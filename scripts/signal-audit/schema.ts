import { InvalidInputError } from "./errors.js";
import {
  SUPPORTED_FORMATS,
  type ClaimRecord,
  type Finding,
  type ParsedBatch,
  type SignalRecord
} from "./types.js";

const KEBAB_CASE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_OR_UNKNOWN = /^(?:\d{4}-\d{2}-\d{2}|unknown)$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SUPPORTED_FORMAT_SET = new Set<string>(SUPPORTED_FORMATS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function schemaFinding(signalId: string, message: string, evidence: string): Finding {
  return {
    code: "SCHEMA_VIOLATION",
    severity: "error",
    signal_id: signalId,
    message,
    evidence
  };
}

function isLinkedInPostUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const isLinkedIn = host === "linkedin.com";
    const isPostPath =
      url.pathname.includes("/posts/") || url.pathname.includes("/feed/update/");
    return isLinkedIn && isPostPath;
  } catch {
    return false;
  }
}

function parseSourceIds(
  value: unknown,
  signalId: string,
  field: string,
  findings: Finding[]
): string[] {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value)) {
    findings.push(
      schemaFinding(signalId, `${field} must be an array of source IDs.`, field)
    );
    return [];
  }

  const sourceIds: string[] = [];
  const seen = new Set<string>();

  value.forEach((entry, index) => {
    const sourceId = asTrimmedString(entry);
    if (!sourceId) {
      findings.push(
        schemaFinding(
          signalId,
          `${field}[${index}] must be a non-empty string.`,
          `${field}[${index}]`
        )
      );
      return;
    }

    if (!SOURCE_ID.test(sourceId)) {
      findings.push(
        schemaFinding(
          signalId,
          `${field}[${index}] must be a stable source ID.`,
          sourceId
        )
      );
      return;
    }

    if (seen.has(sourceId)) {
      findings.push(
        schemaFinding(signalId, `${field} contains duplicate source ID.`, sourceId)
      );
      return;
    }

    seen.add(sourceId);
    sourceIds.push(sourceId);
  });

  return sourceIds;
}

function parseClaims(
  value: unknown,
  signalId: string,
  findings: Finding[]
): ClaimRecord[] {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value)) {
    findings.push(schemaFinding(signalId, "claims must be an array.", "claims"));
    return [];
  }

  return value.flatMap((entry, index) => {
    if (!isRecord(entry)) {
      findings.push(
        schemaFinding(signalId, `claims[${index}] must be an object.`, `claims[${index}]`)
      );
      return [];
    }

    const text = asTrimmedString(entry.text);
    if (!text) {
      findings.push(
        schemaFinding(
          signalId,
          `claims[${index}].text must be a non-empty string.`,
          `claims[${index}].text`
        )
      );
      return [];
    }

    const metric =
      entry.metric === undefined || entry.metric === null
        ? null
        : asTrimmedString(entry.metric);

    if (entry.metric !== undefined && entry.metric !== null && metric === null) {
      findings.push(
        schemaFinding(
          signalId,
          `claims[${index}].metric must be a non-empty string when present.`,
          `claims[${index}].metric`
        )
      );
    }

    const sourceIds = parseSourceIds(
      entry.source_ids,
      signalId,
      `claims[${index}].source_ids`,
      findings
    );

    return [
      {
        text,
        metric,
        source_ids: sourceIds
      }
    ];
  });
}

function parseThemes(
  value: unknown,
  signalId: string,
  findings: Finding[]
): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    findings.push(
      schemaFinding(signalId, "themes must contain at least one theme.", "themes")
    );
    return [];
  }

  const themes: string[] = [];
  value.forEach((theme, index) => {
    const parsed = asTrimmedString(theme);
    if (!parsed) {
      findings.push(
        schemaFinding(
          signalId,
          `themes[${index}] must be a non-empty string.`,
          `themes[${index}]`
        )
      );
      return;
    }
    themes.push(parsed);
  });
  return themes;
}

function parseSignal(
  entry: unknown,
  index: number,
  fallbackPrefix: string
): { signal: SignalRecord; findings: Finding[] } {
  const findings: Finding[] = [];
  const fallbackId = `${fallbackPrefix}-${index}`;

  if (!isRecord(entry)) {
    findings.push(
      schemaFinding(fallbackId, `signals[${index}] must be an object.`, `signals[${index}]`)
    );
    return {
      signal: {
        id: fallbackId,
        expert_id: "",
        author: "",
        canonical_url: "",
        published_at: "",
        captured_at: "",
        format: "",
        themes: [],
        body: "",
        researcher_note: "",
        source_ids: [],
        claims: [],
        index
      },
      findings
    };
  }

  const id = asTrimmedString(entry.id) ?? fallbackId;
  if (!asTrimmedString(entry.id)) {
    findings.push(schemaFinding(id, "id must be a non-empty string.", "id"));
  } else if (!KEBAB_CASE.test(id)) {
    findings.push(schemaFinding(id, "id must use lowercase kebab-case.", id));
  }

  const expertId = asTrimmedString(entry.expert_id) ?? "";
  if (!expertId) {
    findings.push(schemaFinding(id, "expert_id must be a non-empty string.", "expert_id"));
  } else if (!KEBAB_CASE.test(expertId)) {
    findings.push(
      schemaFinding(id, "expert_id must use lowercase kebab-case.", expertId)
    );
  }

  const author = asTrimmedString(entry.author) ?? "";
  if (!author) {
    findings.push(schemaFinding(id, "author must be a non-empty string.", "author"));
  }

  const canonicalUrl = asTrimmedString(entry.canonical_url) ?? "";
  if (!canonicalUrl) {
    findings.push(
      schemaFinding(id, "canonical_url must be a non-empty string.", "canonical_url")
    );
  } else if (!isLinkedInPostUrl(canonicalUrl)) {
    findings.push(
      schemaFinding(
        id,
        "canonical_url must be a LinkedIn post or feed-update URL.",
        canonicalUrl
      )
    );
  }

  const publishedAt = asTrimmedString(entry.published_at) ?? "";
  if (!publishedAt || !DATE_OR_UNKNOWN.test(publishedAt)) {
    findings.push(
      schemaFinding(
        id,
        'published_at must be YYYY-MM-DD or "unknown".',
        publishedAt || "published_at"
      )
    );
  }

  const capturedAt = asTrimmedString(entry.captured_at) ?? "";
  if (!capturedAt || !DATE_ONLY.test(capturedAt)) {
    findings.push(
      schemaFinding(id, "captured_at must use YYYY-MM-DD.", capturedAt || "captured_at")
    );
  }

  const format = asTrimmedString(entry.format) ?? "";
  if (!format || !SUPPORTED_FORMAT_SET.has(format)) {
    findings.push(
      schemaFinding(
        id,
        `format must be one of: ${SUPPORTED_FORMATS.join(", ")}.`,
        format || "format"
      )
    );
  }

  const body = asTrimmedString(entry.body) ?? "";
  if (!body) {
    findings.push(schemaFinding(id, "body must be a non-empty string.", "body"));
  }

  const researcherNote = asTrimmedString(entry.researcher_note) ?? "";
  if (!researcherNote) {
    findings.push(
      schemaFinding(
        id,
        "researcher_note must be a non-empty string.",
        "researcher_note"
      )
    );
  }

  const themes = parseThemes(entry.themes, id, findings);
  const sourceIds = parseSourceIds(entry.source_ids, id, "source_ids", findings);
  const claims = parseClaims(entry.claims, id, findings);

  return {
    signal: {
      id,
      expert_id: expertId,
      author,
      canonical_url: canonicalUrl,
      published_at: publishedAt,
      captured_at: capturedAt,
      format,
      themes,
      body,
      researcher_note: researcherNote,
      source_ids: sourceIds,
      claims,
      index
    },
    findings
  };
}

export function parseBatchJson(rawText: string): ParsedBatch {
  let raw: unknown;
  try {
    raw = JSON.parse(rawText) as unknown;
  } catch (error) {
    throw new InvalidInputError(
      `Input is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  if (!isRecord(raw)) {
    throw new InvalidInputError("Input JSON must contain an object.");
  }

  if (raw.schema_version !== "1.0") {
    throw new InvalidInputError('schema_version must be exactly "1.0".');
  }

  const hasSignals = Array.isArray(raw.signals);
  const hasPosts = Array.isArray(raw.posts);

  if (hasSignals && hasPosts) {
    throw new InvalidInputError("Input must contain either signals or posts, not both.");
  }

  if (!hasSignals && !hasPosts) {
    throw new InvalidInputError("Input must contain a signals or posts array.");
  }

  const sourceKind = hasSignals ? "signal-batch" : "linkedin-capture-queue";
  const entries = (hasSignals ? raw.signals : raw.posts) as unknown[];
  const fallbackPrefix = hasSignals ? "signal" : "post";

  const recordedAtRaw = hasSignals ? raw.recorded_at : raw.updated_at;
  let recordedAt: string | null = null;
  if (recordedAtRaw !== undefined && recordedAtRaw !== null) {
    const parsedRecordedAt = asTrimmedString(recordedAtRaw);
    if (!parsedRecordedAt || !DATE_ONLY.test(parsedRecordedAt)) {
      throw new InvalidInputError(
        hasSignals
          ? "recorded_at must be YYYY-MM-DD or null."
          : "updated_at must be YYYY-MM-DD or null."
      );
    }
    recordedAt = parsedRecordedAt;
  }

  const batchId =
    asTrimmedString(raw.batch_id) ??
    (sourceKind === "signal-batch" ? "unnamed-signal-batch" : "linkedin-capture-queue");

  const schemaFindings: Finding[] = [];
  const signals: SignalRecord[] = [];
  const seenIds = new Set<string>();

  entries.forEach((entry, index) => {
    const parsed = parseSignal(entry, index, fallbackPrefix);
    if (seenIds.has(parsed.signal.id)) {
      parsed.findings.push(
        schemaFinding(
          parsed.signal.id,
          `Duplicate signal id "${parsed.signal.id}".`,
          parsed.signal.id
        )
      );
    }
    seenIds.add(parsed.signal.id);
    schemaFindings.push(...parsed.findings);
    signals.push(parsed.signal);
  });

  return {
    schema_version: "1.0",
    batch_id: batchId,
    recorded_at: recordedAt,
    source_kind: sourceKind,
    signals,
    schema_findings: schemaFindings
  };
}
