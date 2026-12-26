import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";

import { digestWithoutField } from "../scripts/signal-audit/canonical.js";
import { escapeHtml } from "../scripts/signal-audit/report.js";
import type { AuditReport } from "../scripts/signal-audit/types.js";

const repoRoot = process.cwd();
const cliPath = resolve(repoRoot, "scripts/audit-signals.ts");
const fixtureDir = "tests/fixtures/signal-audit";

type CliResult = {
  status: number | null;
  stdout: string;
  stderr: string;
};

function runCli(args: string[], cwd = repoRoot, timeoutMs?: number): CliResult {
  const result = spawnSync(process.execPath, ["--import", "tsx", cliPath, ...args], {
    cwd,
    encoding: "utf8",
    env: process.env,
    timeout: timeoutMs
  });

  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? ""
  };
}

function makeFifo(path: string): void {
  const result = spawnSync("mkfifo", [path], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr ?? "mkfifo failed");
}

function parseReport(stdout: string): AuditReport {
  return JSON.parse(stdout) as AuditReport;
}

function fixture(name: string): string {
  return `${fixtureDir}/${name}`;
}

describe("B2B content signal auditor", () => {
  const tempDirs: string[] = [];

  after(() => {
    for (const directory of tempDirs) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  function makeTempDir(): string {
    const directory = mkdtempSync(join(tmpdir(), "signal-audit-"));
    tempDirs.push(directory);
    return directory;
  }

  it("passes a clean recorded signal batch with exit code 0", () => {
    const result = runCli(["--input", fixture("clean-batch.json")]);
    assert.equal(result.status, 0, result.stderr);
    const report = parseReport(result.stdout);
    assert.equal(report.status, "pass");
    assert.equal(report.quality_score, 100);
    assert.equal(report.signal_count, 2);
    assert.equal(report.findings.length, 0);
    assert.match(report.digest, /^sha256:[a-f0-9]{64}$/);
  });

  it("accepts a LinkedIn capture-queue shaped batch", () => {
    const result = runCli(["--input", fixture("capture-queue.json")]);
    assert.equal(result.status, 0, result.stderr);
    const report = parseReport(result.stdout);
    assert.equal(report.source_kind, "linkedin-capture-queue");
    assert.equal(report.status, "pass");
  });

  it("flags ungrounded numeric claims and exits 1", () => {
    const result = runCli(["--input", fixture("ungrounded-claims.json")]);
    assert.equal(result.status, 1, result.stderr);
    const report = parseReport(result.stdout);
    assert.equal(report.status, "fail");
    assert.ok(report.findings.some((finding) => finding.code === "UNGROUNDED_CLAIM"));
    assert.ok(report.quality_score < 100);
  });

  it("detects exact and near-duplicate content fingerprints", () => {
    const result = runCli(["--input", fixture("duplicates.json")]);
    assert.equal(result.status, 1, result.stderr);
    const report = parseReport(result.stdout);
    const codes = report.findings.map((finding) => finding.code);
    assert.ok(codes.includes("DUPLICATE_EXACT"));
    assert.ok(codes.includes("DUPLICATE_NEAR"));
  });

  it("flags PII and secret leakage", () => {
    const result = runCli(["--input", fixture("pii-secrets.json")]);
    assert.equal(result.status, 1, result.stderr);
    const report = parseReport(result.stdout);
    const codes = new Set(report.findings.map((finding) => finding.code));
    assert.ok(codes.has("PII_LEAK"));
    assert.ok(codes.has("SECRET_LEAK"));
  });

  it("flags spam and hype patterns", () => {
    const result = runCli(["--input", fixture("spam-hype.json")]);
    assert.equal(result.status, 1, result.stderr);
    const report = parseReport(result.stdout);
    assert.ok(report.findings.some((finding) => finding.code === "SPAM_HYPE"));
  });

  it("treats schema-invalid signals as violations with exit code 1", () => {
    const result = runCli(["--input", fixture("schema-invalid.json")]);
    assert.equal(result.status, 1, result.stderr);
    const report = parseReport(result.stdout);
    assert.ok(report.findings.some((finding) => finding.code === "SCHEMA_VIOLATION"));
  });

  it("returns exit code 2 for invalid JSON input", () => {
    const result = runCli(["--input", fixture("invalid.json")]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /not valid JSON/i);
  });

  it("returns exit code 2 when --input is missing", () => {
    const result = runCli([]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--input/);
  });

  it("rejects path traversal inputs with exit code 2", () => {
    const result = runCli([
      "--input",
      "tests/fixtures/signal-audit/../../../etc/passwd"
    ]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /traversal/i);
  });

  it("rejects absolute paths outside the allowed root", () => {
    const result = runCli(["--input", "/etc/passwd"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /escapes the allowed root/i);
  });

  it("rejects symbolic-link inputs using O_NOFOLLOW and path checks", () => {
    const directory = makeTempDir();
    const batchPath = join(directory, "clean-batch.json");
    const linkPath = join(directory, "clean-batch.link.json");
    writeFileSync(batchPath, readFileSync(resolve(repoRoot, fixture("clean-batch.json"))));
    symlinkSync(batchPath, linkPath);

    const result = runCli(["--root", directory, "--input", "clean-batch.link.json"]);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /symbolic link/i);
  });

  it("detects baseline score drops and new violations", () => {
    const localDir = mkdtempSync(join(repoRoot, "tests/tmp-audit-"));
    tempDirs.push(localDir);

    const baselineRun = runCli(["--input", fixture("clean-batch.json")]);
    assert.equal(baselineRun.status, 0, baselineRun.stderr);
    const localBaseline = join(localDir, "baseline.json");
    writeFileSync(localBaseline, baselineRun.stdout);

    const compared = runCli([
      "--input",
      fixture("ungrounded-claims.json"),
      "--baseline",
      localBaseline,
      "--fail-on-regression"
    ]);
    assert.equal(compared.status, 1, compared.stderr);
    const report = parseReport(compared.stdout);
    assert.ok(report.baseline);
    assert.equal(report.baseline?.regressed, true);
    assert.equal(report.baseline?.score_regressed, true);
    assert.ok((report.baseline?.new_finding_keys.length ?? 0) > 0);
  });

  it("passes a clean batch against an identical baseline", () => {
    const localDir = mkdtempSync(join(repoRoot, "tests/tmp-audit-"));
    tempDirs.push(localDir);
    const baselineRun = runCli(["--input", fixture("clean-batch.json")]);
    assert.equal(baselineRun.status, 0, baselineRun.stderr);
    const localBaseline = join(localDir, "baseline.json");
    writeFileSync(localBaseline, baselineRun.stdout);

    const compared = runCli([
      "--input",
      fixture("clean-batch.json"),
      "--baseline",
      localBaseline,
      "--fail-on-regression"
    ]);
    assert.equal(compared.status, 0, compared.stderr);
    const report = parseReport(compared.stdout);
    assert.equal(report.baseline?.regressed, false);
  });

  it("escapes HTML and emits a self-contained report with no scripts", () => {
    const result = runCli([
      "--input",
      fixture("xss-batch.json"),
      "--format",
      "html"
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /<!DOCTYPE html>/);
    assert.match(result.stdout, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
    assert.match(result.stdout, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.doesNotMatch(result.stdout, /<script/i);
    assert.doesNotMatch(result.stdout, /<img /i);
    assert.doesNotMatch(result.stdout, /<link/i);
    assert.doesNotMatch(result.stdout, /\ssrc=["']https?:/i);
    assert.equal(escapeHtml(`<img src=x onerror=alert(1)>`), "&lt;img src=x onerror=alert(1)&gt;");
  });

  it("writes markdown reports and keeps digests deterministic", () => {
    const first = runCli(["--input", fixture("clean-batch.json")]);
    const second = runCli(["--input", fixture("clean-batch.json")]);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(second.status, 0, second.stderr);

    const firstReport = parseReport(first.stdout);
    const secondReport = parseReport(second.stdout);
    assert.equal(firstReport.digest, secondReport.digest);
    assert.equal(
      firstReport.digest,
      digestWithoutField({ ...firstReport }, "digest")
    );

    const markdown = runCli([
      "--input",
      fixture("clean-batch.json"),
      "--format",
      "markdown"
    ]);
    assert.equal(markdown.status, 0, markdown.stderr);
    assert.match(markdown.stdout, /# B2B Content Signal Audit Report/);
    assert.match(markdown.stdout, new RegExp(firstReport.digest));
  });

  it("writes reports through --output and keeps JSON digest stable", () => {
    const localDir = mkdtempSync(join(repoRoot, "tests/tmp-audit-"));
    tempDirs.push(localDir);
    const outputPath = join(localDir, "report.json");

    const result = runCli([
      "--input",
      fixture("clean-batch.json"),
      "--output",
      outputPath
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "");

    const written = parseReport(readFileSync(outputPath, "utf8"));
    const stdoutReport = parseReport(runCli(["--input", fixture("clean-batch.json")]).stdout);
    assert.equal(written.digest, stdoutReport.digest);
  });

  it("audits the repository capture queue offline", () => {
    const result = runCli(["--input", "research/linkedin-capture-queue.json"]);
    assert.equal(result.status, 0, result.stderr);
    const report = parseReport(result.stdout);
    assert.equal(report.signal_count, 0);
    assert.equal(report.status, "pass");
  });

  it("rejects a FIFO --input quickly with exit code 2", () => {
    const directory = makeTempDir();
    const fifoPath = join(directory, "input.fifo");
    makeFifo(fifoPath);

    const started = Date.now();
    const result = runCli(["--root", directory, "--input", "input.fifo"], repoRoot, 2500);
    const elapsedMs = Date.now() - started;

    assert.equal(result.status, 2, result.stderr);
    assert.ok(elapsedMs < 2000, `FIFO --input hung for ${elapsedMs}ms`);
    assert.match(result.stderr, /regular file|FIFO|named pipe/i);
  });

  it("rejects a FIFO --output quickly with exit code 2", () => {
    const directory = makeTempDir();
    writeFileSync(
      join(directory, "clean-batch.json"),
      readFileSync(resolve(repoRoot, fixture("clean-batch.json")))
    );
    makeFifo(join(directory, "output.fifo"));

    const started = Date.now();
    const result = runCli(
      [
        "--root",
        directory,
        "--input",
        "clean-batch.json",
        "--output",
        "output.fifo"
      ],
      repoRoot,
      2500
    );
    const elapsedMs = Date.now() - started;

    assert.equal(result.status, 2, result.stderr);
    assert.ok(elapsedMs < 2000, `FIFO --output hung for ${elapsedMs}ms`);
    assert.match(result.stderr, /regular file|FIFO|named pipe/i);
  });

  it("rejects a hard-linked --output with exit code 2", () => {
    const directory = makeTempDir();
    writeFileSync(
      join(directory, "clean-batch.json"),
      readFileSync(resolve(repoRoot, fixture("clean-batch.json")))
    );
    const originalPath = join(directory, "report.json");
    const hardLinkPath = join(directory, "report.link.json");
    writeFileSync(originalPath, "preserve-me\n");
    linkSync(originalPath, hardLinkPath);

    const result = runCli(
      [
        "--root",
        directory,
        "--input",
        "clean-batch.json",
        "--output",
        "report.link.json"
      ],
      repoRoot,
      2500
    );

    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /hard link|nlink|link count/i);
    assert.equal(readFileSync(originalPath, "utf8"), "preserve-me\n");
  });
});
