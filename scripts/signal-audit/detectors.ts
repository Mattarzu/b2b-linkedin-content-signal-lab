import { sha256Hex } from "./canonical.js";
import type { Finding, SignalRecord } from "./types.js";

const URL_PATTERN = /https?:\/\/\S+/gi;

const METRIC_PATTERNS: RegExp[] = [
  /\b\d+(?:\.\d+)?\s*%/g,
  /\b\d+(?:\.\d+)?\s*x\b/gi,
  /\$\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:k|m|b|million|billion))?/gi,
  /\b\d+(?:\.\d+)?\s*(?:percent|percentage points?)\b/gi,
  /\b\d+(?:\.\d+)?\s*(?:k|m|bn)?\s*(?:arr|mrr|pipeline|leads|meetings|demos|sqls?|mqls?|revenue|customers|users)\b/gi,
  /\b(?:increased|decreased|grew|dropped|lifted|improved|reduced)\s+(?:by\s+)?\d+(?:\.\d+)?%?/gi
];

const SPAM_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bguaranteed\s+(?:results?|roi|leads?|pipeline)\b/i, label: "guaranteed outcome" },
  { pattern: /\b(?:secret|hidden)\s+(?:hack|formula|method|trick)s?\b/i, label: "secret hack" },
  { pattern: /\bcomment\s+["']?(?:yes|interested|info|me)\b/i, label: "comment bait" },
  { pattern: /\bdm me\b/i, label: "dm bait" },
  { pattern: /\blimited\s+(?:spots?|time|offer)\b/i, label: "false scarcity" },
  { pattern: /\bact now\b/i, label: "urgency bait" },
  { pattern: /\bclick here\b/i, label: "click bait" },
  { pattern: /\bmake\s+\$\d+/i, label: "income hype" },
  { pattern: /\bovernight\s+(?:success|riches|growth)\b/i, label: "overnight hype" },
  { pattern: /!{3,}/, label: "exclamation spam" },
  { pattern: /(?:🔥){2,}/, label: "emoji spam" },
  { pattern: /\b(?:10|100)x\s+(?:your|growth|revenue|pipeline)\b/i, label: "multiplier hype" }
];

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_PATTERN =
  /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]?\d{4}\b/g;
const SSN_PATTERN = /\b\d{3}-\d{2}-\d{4}\b/g;

const SECRET_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g, label: "aws access key" },
  { pattern: /\bghp_[A-Za-z0-9]{20,}\b/g, label: "github personal access token" },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, label: "github fine-grained token" },
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, label: "slack token" },
  { pattern: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/g, label: "stripe secret key" },
  { pattern: /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----/g, label: "private key" },
  {
    pattern: /\b(?:api[_-]?key|secret|token)\s*[:=]\s*['"]?[A-Za-z0-9_\-]{16,}/gi,
    label: "inline credential"
  },
  { pattern: /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/g, label: "bearer token" }
];

export function normalizeContent(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function contentFingerprint(value: string): string {
  return sha256Hex(normalizeContent(value));
}

function tokenize(value: string): string[] {
  const normalized = normalizeContent(value);
  return normalized.length === 0 ? [] : normalized.split(" ");
}

function charNgrams(value: string, size: number): Set<string> {
  const normalized = normalizeContent(value).replace(/\s+/g, "");
  const grams = new Set<string>();
  if (normalized.length < size) {
    if (normalized.length > 0) {
      grams.add(normalized);
    }
    return grams;
  }

  for (let index = 0; index <= normalized.length - size; index += 1) {
    grams.add(normalized.slice(index, index + size));
  }
  return grams;
}

function jaccard(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 && right.size === 0) {
    return 1;
  }

  let intersection = 0;
  for (const value of left) {
    if (right.has(value)) {
      intersection += 1;
    }
  }

  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function tokenJaccard(left: string, right: string): number {
  return jaccard(new Set(tokenize(left)), new Set(tokenize(right)));
}

export function shingleJaccard(left: string, right: string): number {
  return jaccard(charNgrams(left, 4), charNgrams(right, 4));
}

function stripUrls(value: string): string {
  return value.replace(URL_PATTERN, " ");
}

export function extractMetrics(value: string): string[] {
  const haystack = stripUrls(value);
  const found = new Set<string>();

  for (const pattern of METRIC_PATTERNS) {
    pattern.lastIndex = 0;
    const matches = haystack.match(pattern) ?? [];
    for (const match of matches) {
      found.add(match.trim());
    }
  }

  return [...found].sort();
}

function collectMatches(value: string, pattern: RegExp): string[] {
  pattern.lastIndex = 0;
  return [...value.matchAll(pattern)].map((match) => match[0]);
}

export function detectDuplicateFindings(signals: SignalRecord[]): Finding[] {
  const findings: Finding[] = [];
  const ordered = [...signals].sort((left, right) => {
    if (left.id === right.id) {
      return left.index - right.index;
    }
    return left.id.localeCompare(right.id);
  });

  for (let i = 0; i < ordered.length; i += 1) {
    const current = ordered[i];
    if (!current || current.body.trim().length === 0) {
      continue;
    }

    const currentFingerprint = contentFingerprint(current.body);

    for (let j = 0; j < i; j += 1) {
      const prior = ordered[j];
      if (!prior || prior.body.trim().length === 0) {
        continue;
      }

      if (contentFingerprint(prior.body) === currentFingerprint) {
        findings.push({
          code: "DUPLICATE_EXACT",
          severity: "error",
          signal_id: current.id,
          message: `Exact duplicate content fingerprint shared with ${prior.id}.`,
          evidence: currentFingerprint
        });
        break;
      }

      const tokenScore = tokenJaccard(prior.body, current.body);
      const shingleScore = shingleJaccard(prior.body, current.body);
      if (tokenScore >= 0.82 || shingleScore >= 0.88) {
        findings.push({
          code: "DUPLICATE_NEAR",
          severity: "error",
          signal_id: current.id,
          message: `Near-duplicate content detected against ${prior.id}.`,
          evidence: `token=${tokenScore.toFixed(3)};shingle=${shingleScore.toFixed(3)}`
        });
        break;
      }
    }
  }

  return findings;
}

function groundedSourceIds(signal: SignalRecord, claimSourceIds: string[]): string[] {
  if (claimSourceIds.length > 0) {
    return claimSourceIds;
  }
  return signal.source_ids;
}

export function detectUngroundedClaims(signal: SignalRecord): Finding[] {
  const findings: Finding[] = [];
  const bodyMetrics = extractMetrics(signal.body);

  if (bodyMetrics.length > 0 && signal.source_ids.length === 0) {
    findings.push({
      code: "UNGROUNDED_CLAIM",
      severity: "error",
      signal_id: signal.id,
      message: "Numeric or metric claims in the post body lack cited source IDs.",
      evidence: bodyMetrics.join(", ")
    });
  }

  for (const claim of signal.claims) {
    const metrics = claim.metric ? [claim.metric, ...extractMetrics(claim.text)] : extractMetrics(claim.text);
    const uniqueMetrics = [...new Set(metrics.filter((metric) => metric.trim().length > 0))];
    if (uniqueMetrics.length === 0) {
      continue;
    }

    if (groundedSourceIds(signal, claim.source_ids).length === 0) {
      findings.push({
        code: "UNGROUNDED_CLAIM",
        severity: "error",
        signal_id: signal.id,
        message: "Structured metric claim lacks cited source IDs.",
        evidence: uniqueMetrics.join(", ")
      });
    }
  }

  return findings;
}

export function detectSpamHype(signal: SignalRecord): Finding[] {
  const haystack = `${signal.body}\n${signal.researcher_note}`;
  const findings: Finding[] = [];

  for (const rule of SPAM_PATTERNS) {
    if (rule.pattern.test(haystack)) {
      findings.push({
        code: "SPAM_HYPE",
        severity: "error",
        signal_id: signal.id,
        message: `Spam or hype pattern detected: ${rule.label}.`,
        evidence: rule.label
      });
    }
  }

  return findings;
}

export function detectPiiAndSecrets(signal: SignalRecord): Finding[] {
  const haystack = `${signal.body}\n${signal.researcher_note}\n${signal.author}`;
  const findings: Finding[] = [];

  const emails = collectMatches(haystack, EMAIL_PATTERN);
  const phones = collectMatches(haystack, PHONE_PATTERN);
  const ssns = collectMatches(haystack, SSN_PATTERN);

  if (emails.length > 0 || phones.length > 0 || ssns.length > 0) {
    const evidence = [...emails, ...phones, ...ssns].sort().join(", ");
    findings.push({
      code: "PII_LEAK",
      severity: "error",
      signal_id: signal.id,
      message: "PII leakage detected in recorded signal content.",
      evidence
    });
  }

  for (const rule of SECRET_PATTERNS) {
    const matches = collectMatches(haystack, rule.pattern);
    if (matches.length > 0) {
      findings.push({
        code: "SECRET_LEAK",
        severity: "error",
        signal_id: signal.id,
        message: `Secret leakage detected: ${rule.label}.`,
        evidence: rule.label
      });
    }
  }

  return findings;
}
