import { prettyCanonicalStringify } from "./canonical.js";
import type { AuditReport, Finding, ReportFormat } from "./types.js";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeMarkdown(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function renderFindingRows(findings: Finding[]): string {
  if (findings.length === 0) {
    return "| none | none | none | No findings. | none |\n";
  }

  return findings
    .map(
      (finding) =>
        `| ${escapeMarkdown(finding.code)} | ${escapeMarkdown(finding.severity)} | ${escapeMarkdown(
          finding.signal_id
        )} | ${escapeMarkdown(finding.message)} | ${escapeMarkdown(finding.evidence)} |`
    )
    .join("\n")
    .concat("\n");
}

export function renderJsonReport(report: AuditReport): string {
  return prettyCanonicalStringify(report);
}

export function renderMarkdownReport(report: AuditReport): string {
  const baselineSection =
    report.baseline === null
      ? "No baseline comparison was requested.\n"
      : [
          `- Baseline quality score: ${report.baseline.baseline_quality_score}`,
          `- Current quality score: ${report.baseline.current_quality_score}`,
          `- Score delta: ${report.baseline.score_delta}`,
          `- Score regressed: ${report.baseline.score_regressed ? "yes" : "no"}`,
          `- Regression detected: ${report.baseline.regressed ? "yes" : "no"}`,
          `- New findings: ${
            report.baseline.new_finding_keys.length === 0
              ? "none"
              : report.baseline.new_finding_keys.join(", ")
          }`,
          ""
        ].join("\n");

  const signalLines =
    report.signals.length === 0
      ? "- none\n"
      : report.signals
          .map(
            (signal) =>
              `- ${signal.signal_id}: ${signal.quality_score} (${
                signal.finding_codes.length === 0
                  ? "clean"
                  : signal.finding_codes.join(", ")
              })`
          )
          .join("\n")
          .concat("\n");

  const recordedLines =
    report.recorded_signals.length === 0
      ? "- none\n"
      : report.recorded_signals
          .map(
            (signal) =>
              `- ${escapeMarkdown(signal.signal_id)} (${escapeMarkdown(signal.author)}): ${escapeMarkdown(signal.body)}`
          )
          .join("\n")
          .concat("\n");

  return [
    "# B2B Content Signal Audit Report",
    "",
    `- Tool: ${report.tool}`,
    `- Batch: ${report.batch_id}`,
    `- Source kind: ${report.source_kind}`,
    `- Signals: ${report.signal_count}`,
    `- Quality score: ${report.quality_score}`,
    `- Status: ${report.status}`,
    `- Digest: ${report.digest}`,
    "",
    "## Signal scores",
    "",
    signalLines,
    "## Recorded signals",
    "",
    recordedLines,
    "## Findings",
    "",
    "| Code | Severity | Signal | Message | Evidence |",
    "| --- | --- | --- | --- | --- |",
    renderFindingRows(report.findings),
    "## Baseline",
    "",
    baselineSection
  ].join("\n");
}

export function renderHtmlReport(report: AuditReport): string {
  const findingRows =
    report.findings.length === 0
      ? "<tr><td colspan=\"5\">No findings.</td></tr>"
      : report.findings
          .map(
            (finding) => `<tr>
<td>${escapeHtml(finding.code)}</td>
<td>${escapeHtml(finding.severity)}</td>
<td>${escapeHtml(finding.signal_id)}</td>
<td>${escapeHtml(finding.message)}</td>
<td>${escapeHtml(finding.evidence)}</td>
</tr>`
          )
          .join("\n");

  const signalItems =
    report.signals.length === 0
      ? "<li>none</li>"
      : report.signals
          .map(
            (signal) =>
              `<li>${escapeHtml(signal.signal_id)}: ${escapeHtml(
                String(signal.quality_score)
              )} (${escapeHtml(
                signal.finding_codes.length === 0
                  ? "clean"
                  : signal.finding_codes.join(", ")
              )})</li>`
          )
          .join("\n");

  const recordedItems =
    report.recorded_signals.length === 0
      ? "<li>none</li>"
      : report.recorded_signals
          .map(
            (signal) =>
              `<li><strong>${escapeHtml(signal.signal_id)}</strong> (${escapeHtml(
                signal.author
              )}): ${escapeHtml(signal.body)}</li>`
          )
          .join("\n");

  const baselineBlock =
    report.baseline === null
      ? "<p>No baseline comparison was requested.</p>"
      : `<ul>
<li>Baseline quality score: ${escapeHtml(String(report.baseline.baseline_quality_score))}</li>
<li>Current quality score: ${escapeHtml(String(report.baseline.current_quality_score))}</li>
<li>Score delta: ${escapeHtml(String(report.baseline.score_delta))}</li>
<li>Score regressed: ${report.baseline.score_regressed ? "yes" : "no"}</li>
<li>Regression detected: ${report.baseline.regressed ? "yes" : "no"}</li>
<li>New findings: ${escapeHtml(
          report.baseline.new_finding_keys.length === 0
            ? "none"
            : report.baseline.new_finding_keys.join(", ")
        )}</li>
</ul>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>B2B Content Signal Audit Report</title>
<style>
body { font-family: Georgia, serif; margin: 2rem; color: #1b1b1b; background: #fff; }
h1, h2 { font-family: Arial, sans-serif; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid #ccc; padding: 0.4rem 0.6rem; text-align: left; vertical-align: top; }
code { font-family: Consolas, monospace; }
</style>
</head>
<body>
<h1>B2B Content Signal Audit Report</h1>
<ul>
<li>Tool: ${escapeHtml(report.tool)}</li>
<li>Batch: ${escapeHtml(report.batch_id)}</li>
<li>Source kind: ${escapeHtml(report.source_kind)}</li>
<li>Signals: ${escapeHtml(String(report.signal_count))}</li>
<li>Quality score: ${escapeHtml(String(report.quality_score))}</li>
<li>Status: ${escapeHtml(report.status)}</li>
<li>Digest: <code>${escapeHtml(report.digest)}</code></li>
</ul>
<h2>Signal scores</h2>
<ul>
${signalItems}
</ul>
<h2>Recorded signals</h2>
<ul>
${recordedItems}
</ul>
<h2>Findings</h2>
<table>
<thead>
<tr><th>Code</th><th>Severity</th><th>Signal</th><th>Message</th><th>Evidence</th></tr>
</thead>
<tbody>
${findingRows}
</tbody>
</table>
<h2>Baseline</h2>
${baselineBlock}
</body>
</html>
`;
}

export function renderReport(report: AuditReport, format: ReportFormat): string {
  switch (format) {
    case "json":
      return renderJsonReport(report);
    case "markdown":
      return renderMarkdownReport(report);
    case "html":
      return renderHtmlReport(report);
    default: {
      const exhaustive: never = format;
      throw new Error(`Unsupported report format: ${String(exhaustive)}`);
    }
  }
}
