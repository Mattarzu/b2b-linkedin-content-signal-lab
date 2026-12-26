import { createHash } from "node:crypto";

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function canonicalDigest(value: string): string {
  return `sha256:${sha256Hex(value)}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => canonicalize(entry));
  }

  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const nested = value[key];
      if (nested !== undefined) {
        sorted[key] = canonicalize(nested);
      }
    }
    return sorted;
  }

  return value;
}

export function canonicalStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function prettyCanonicalStringify(value: unknown): string {
  return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

export function digestWithoutField<T extends Record<string, unknown>>(
  value: T,
  field: string
): string {
  const clone: Record<string, unknown> = { ...value };
  delete clone[field];
  return canonicalDigest(canonicalStringify(clone));
}
