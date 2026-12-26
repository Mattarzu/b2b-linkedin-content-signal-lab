import type { Finding, FindingCode, SignalRecord, SignalScore } from "./types.js";

const PENALTIES: Record<FindingCode, number> = {
  SCHEMA_VIOLATION: 20,
  DUPLICATE_EXACT: 25,
  DUPLICATE_NEAR: 12,
  UNGROUNDED_CLAIM: 15,
  SPAM_HYPE: 10,
  PII_LEAK: 30,
  SECRET_LEAK: 35
};

export function emptyFindingCounts(): Record<FindingCode, number> {
  return {
    SCHEMA_VIOLATION: 0,
    DUPLICATE_EXACT: 0,
    DUPLICATE_NEAR: 0,
    UNGROUNDED_CLAIM: 0,
    SPAM_HYPE: 0,
    PII_LEAK: 0,
    SECRET_LEAK: 0
  };
}

export function countFindings(findings: Finding[]): Record<FindingCode, number> {
  const counts = emptyFindingCounts();
  for (const finding of findings) {
    counts[finding.code] += 1;
  }
  return counts;
}

export function scoreSignal(signalId: string, findings: Finding[]): SignalScore {
  const relevant = findings.filter((finding) => finding.signal_id === signalId);
  const uniqueCodes = [...new Set(relevant.map((finding) => finding.code))].sort() as FindingCode[];
  const penalty = uniqueCodes.reduce((total, code) => total + PENALTIES[code], 0);

  return {
    signal_id: signalId,
    quality_score: Math.max(0, 100 - penalty),
    finding_codes: uniqueCodes
  };
}

export function scoreBatch(signals: SignalRecord[], findings: Finding[]): {
  quality_score: number;
  signals: SignalScore[];
} {
  if (signals.length === 0) {
    return { quality_score: 100, signals: [] };
  }

  const scored = signals
    .map((signal) => scoreSignal(signal.id, findings))
    .sort((left, right) => left.signal_id.localeCompare(right.signal_id));

  const average =
    scored.reduce((total, signal) => total + signal.quality_score, 0) / scored.length;

  return {
    quality_score: Math.round(average * 100) / 100,
    signals: scored
  };
}

export function findingKey(finding: Finding): string {
  return `${finding.code}:${finding.signal_id}:${finding.evidence}`;
}
