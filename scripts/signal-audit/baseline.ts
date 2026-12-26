import { InvalidInputError } from "./errors.js";
import { findingKey } from "./score.js";
import type { AuditReport, BaselineDiff, Finding } from "./types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFinding(value: unknown): value is Finding {
  if (!isRecord(value)) {
    return false;
  }

  return (
    typeof value.code === "string" &&
    typeof value.severity === "string" &&
    typeof value.signal_id === "string" &&
    typeof value.message === "string" &&
    typeof value.evidence === "string"
  );
}

export function parseBaselineReport(rawText: string): AuditReport {
  let raw: unknown;
  try {
    raw = JSON.parse(rawText) as unknown;
  } catch (error) {
    throw new InvalidInputError(
      `Baseline is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  if (!isRecord(raw)) {
    throw new InvalidInputError("Baseline JSON must contain an object.");
  }

  if (raw.tool !== "b2b-content-signal-auditor") {
    throw new InvalidInputError("Baseline file is not a signal auditor report.");
  }

  if (typeof raw.quality_score !== "number" || !Number.isFinite(raw.quality_score)) {
    throw new InvalidInputError("Baseline report is missing a numeric quality_score.");
  }

  if (!Array.isArray(raw.findings) || !raw.findings.every(isFinding)) {
    throw new InvalidInputError("Baseline report findings are missing or malformed.");
  }

  if (!Array.isArray(raw.signals)) {
    throw new InvalidInputError("Baseline report signals are missing or malformed.");
  }

  return raw as unknown as AuditReport;
}

export function diffAgainstBaseline(
  current: AuditReport,
  baseline: AuditReport
): BaselineDiff {
  const baselineKeys = new Set(baseline.findings.map(findingKey));
  const currentKeys = new Set(current.findings.map(findingKey));

  const newFindingKeys = [...currentKeys]
    .filter((key) => !baselineKeys.has(key))
    .sort();
  const resolvedFindingKeys = [...baselineKeys]
    .filter((key) => !currentKeys.has(key))
    .sort();

  const baselineScores = new Map(
    baseline.signals.map((signal) => [signal.signal_id, signal.quality_score])
  );

  const signalScoreDrops = current.signals
    .flatMap((signal) => {
      const baselineScore = baselineScores.get(signal.signal_id);
      if (baselineScore === undefined || signal.quality_score >= baselineScore) {
        return [];
      }
      return [
        {
          signal_id: signal.signal_id,
          baseline_score: baselineScore,
          current_score: signal.quality_score
        }
      ];
    })
    .sort((left, right) => left.signal_id.localeCompare(right.signal_id));

  const scoreDelta =
    Math.round((current.quality_score - baseline.quality_score) * 100) / 100;
  const scoreRegressed = current.quality_score < baseline.quality_score;
  const regressed =
    scoreRegressed || newFindingKeys.length > 0 || signalScoreDrops.length > 0;

  return {
    baseline_digest: typeof baseline.digest === "string" ? baseline.digest : null,
    baseline_quality_score: baseline.quality_score,
    current_quality_score: current.quality_score,
    score_delta: scoreDelta,
    score_regressed: scoreRegressed,
    new_finding_keys: newFindingKeys,
    resolved_finding_keys: resolvedFindingKeys,
    signal_score_drops: signalScoreDrops,
    regressed
  };
}
