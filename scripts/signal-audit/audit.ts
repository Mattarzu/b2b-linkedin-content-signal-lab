import { digestWithoutField } from "./canonical.js";
import {
  detectDuplicateFindings,
  detectPiiAndSecrets,
  detectSpamHype,
  detectUngroundedClaims
} from "./detectors.js";
import { countFindings, scoreBatch } from "./score.js";
import {
  AUDITOR_SCHEMA_VERSION,
  AUDITOR_TOOL_NAME,
  type AuditReport,
  type Finding,
  type ParsedBatch
} from "./types.js";

function compareFindings(left: Finding, right: Finding): number {
  const code = left.code.localeCompare(right.code);
  if (code !== 0) {
    return code;
  }
  const signal = left.signal_id.localeCompare(right.signal_id);
  if (signal !== 0) {
    return signal;
  }
  const message = left.message.localeCompare(right.message);
  if (message !== 0) {
    return message;
  }
  return left.evidence.localeCompare(right.evidence);
}

export function collectFindings(batch: ParsedBatch): Finding[] {
  const findings: Finding[] = [...batch.schema_findings];

  for (const signal of batch.signals) {
    findings.push(...detectUngroundedClaims(signal));
    findings.push(...detectSpamHype(signal));
    findings.push(...detectPiiAndSecrets(signal));
  }

  findings.push(...detectDuplicateFindings(batch.signals));
  return findings.sort(compareFindings);
}

export function buildAuditReport(batch: ParsedBatch): AuditReport {
  const findings = collectFindings(batch);
  const scored = scoreBatch(batch.signals, findings);
  const status = findings.length === 0 ? "pass" : "fail";

  const recordedSignals = [...batch.signals]
    .sort((left, right) => left.id.localeCompare(right.id) || left.index - right.index)
    .map((signal) => ({
      signal_id: signal.id,
      author: signal.author,
      body: signal.body
    }));

  const reportWithoutDigest: Omit<AuditReport, "digest"> = {
    schema_version: AUDITOR_SCHEMA_VERSION,
    tool: AUDITOR_TOOL_NAME,
    batch_id: batch.batch_id,
    source_kind: batch.source_kind,
    signal_count: batch.signals.length,
    quality_score: scored.quality_score,
    status,
    finding_counts: countFindings(findings),
    signals: scored.signals,
    recorded_signals: recordedSignals,
    findings,
    baseline: null
  };

  return {
    ...reportWithoutDigest,
    digest: digestWithoutField(reportWithoutDigest, "digest")
  };
}

export function refreshReportDigest(report: Omit<AuditReport, "digest">): AuditReport {
  return {
    ...report,
    digest: digestWithoutField(report, "digest")
  };
}
