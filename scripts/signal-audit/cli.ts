import { resolve } from "node:path";

import { refreshReportDigest, buildAuditReport } from "./audit.js";
import { diffAgainstBaseline, parseBaselineReport } from "./baseline.js";
import { InvalidInputError } from "./errors.js";
import { readSafeUtf8File, writeSafeUtf8File } from "./path-safety.js";
import { renderReport } from "./report.js";
import { parseBatchJson } from "./schema.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_OK,
  EXIT_VIOLATION,
  REPORT_FORMATS,
  type CliOptions,
  type ReportFormat
} from "./types.js";

const HELP_TEXT = `B2B Content Signal Auditor

Usage:
  tsx scripts/audit-signals.ts --input <file> [options]

Options:
  --input <file>            Recorded signal batch or LinkedIn capture queue JSON
  --format json|markdown|html
                            Offline report format (default: json)
  --output <file>           Write the report to a file instead of stdout
  --baseline <file>         Compare against a previous JSON audit report
  --fail-on-regression      Exit 1 when the baseline diff detects a regression
  --root <dir>              Allowed filesystem root (default: current directory)
  --help                    Show this help text

Exit codes:
  0  clean / pass
  1  violation or regression
  2  invalid input
`;

function isReportFormat(value: string): value is ReportFormat {
  return (REPORT_FORMATS as readonly string[]).includes(value);
}

function readFlagValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new InvalidInputError(`${flag} requires a value.`);
  }
  return value;
}

export function parseCliArgs(argv: string[], cwd = process.cwd()): CliOptions {
  const options: CliOptions = {
    inputPath: "",
    format: "json",
    outputPath: null,
    baselinePath: null,
    failOnRegression: false,
    rootDir: cwd,
    help: false
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--help":
      case "-h":
        options.help = true;
        break;
      case "--input":
        options.inputPath = readFlagValue(argv, index, "--input");
        index += 1;
        break;
      case "--format": {
        const format = readFlagValue(argv, index, "--format");
        if (!isReportFormat(format)) {
          throw new InvalidInputError(
            `--format must be one of: ${REPORT_FORMATS.join(", ")}.`
          );
        }
        options.format = format;
        index += 1;
        break;
      }
      case "--output":
        options.outputPath = readFlagValue(argv, index, "--output");
        index += 1;
        break;
      case "--baseline":
        options.baselinePath = readFlagValue(argv, index, "--baseline");
        index += 1;
        break;
      case "--fail-on-regression":
        options.failOnRegression = true;
        break;
      case "--root":
        options.rootDir = resolve(cwd, readFlagValue(argv, index, "--root"));
        index += 1;
        break;
      default:
        throw new InvalidInputError(`Unknown argument: ${arg}`);
    }
  }

  if (!options.help && options.inputPath.length === 0) {
    throw new InvalidInputError("--input <file> is required.");
  }

  if (options.failOnRegression && options.baselinePath === null) {
    throw new InvalidInputError("--fail-on-regression requires --baseline <file>.");
  }

  return options;
}

export function runCli(argv: string[], cwd = process.cwd()): number {
  try {
    const options = parseCliArgs(argv, cwd);

    if (options.help) {
      process.stdout.write(HELP_TEXT);
      return EXIT_OK;
    }

    const inputRead = readSafeUtf8File(options.inputPath, options.rootDir, "Input");
    const protectedIdentities = [inputRead.identity];
    const batch = parseBatchJson(inputRead.text);
    let report = buildAuditReport(batch);

    if (options.baselinePath !== null) {
      const baselineRead = readSafeUtf8File(
        options.baselinePath,
        options.rootDir,
        "Baseline"
      );
      protectedIdentities.push(baselineRead.identity);
      const baseline = parseBaselineReport(baselineRead.text);
      const baselineDiff = diffAgainstBaseline(report, baseline);
      report = refreshReportDigest({
        schema_version: report.schema_version,
        tool: report.tool,
        batch_id: report.batch_id,
        source_kind: report.source_kind,
        signal_count: report.signal_count,
        quality_score: report.quality_score,
        status: report.status,
        finding_counts: report.finding_counts,
        signals: report.signals,
        recorded_signals: report.recorded_signals,
        findings: report.findings,
        baseline: baselineDiff
      });
    }

    const rendered = renderReport(report, options.format);

    if (options.outputPath !== null) {
      writeSafeUtf8File(
        options.outputPath,
        rendered,
        options.rootDir,
        "Output",
        protectedIdentities
      );
    } else {
      process.stdout.write(rendered);
    }

    if (report.status === "fail") {
      return EXIT_VIOLATION;
    }

    if (options.failOnRegression && report.baseline?.regressed) {
      return EXIT_VIOLATION;
    }

    return EXIT_OK;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    if (error instanceof InvalidInputError) {
      return EXIT_INVALID_INPUT;
    }
    return EXIT_INVALID_INPUT;
  }
}

export { HELP_TEXT };
