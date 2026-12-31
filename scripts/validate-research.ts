import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

type Expert = {
  id?: unknown;
  name?: unknown;
  linkedin_url?: unknown;
  rationale?: unknown;
};

type Manifest = {
  schema_version?: unknown;
  topic?: unknown;
  updated_at?: unknown;
  experts?: unknown;
};

const strict = process.argv.includes("--strict");
const manifestPath = resolve(process.cwd(), "research/expert-manifest.json");

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function validateManifest(raw: unknown, strict = false) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const registered: { id: string; name: string }[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    errors.push("expert-manifest.json must contain an object.");
    return { errors, warnings, registered, count: 0 };
  }
  const manifest = raw as Manifest;

  if (manifest.schema_version !== "1.0") {
    errors.push('schema_version must be exactly "1.0".');
  }

  if (!isNonEmptyString(manifest.topic)) {
    errors.push("topic must be a non-empty string.");
  }

  if (!Array.isArray(manifest.experts)) {
    errors.push("experts must be an array.");
  }

  const experts = Array.isArray(manifest.experts)
    ? (manifest.experts as Expert[])
    : [];

  if (experts.length === 0) {
    warnings.push(
      "No experts are registered yet. This is expected until the source-selection phase."
    );
  }

  if (strict && experts.length !== 10) {
    errors.push(
      `Strict mode requires exactly 10 experts; found ${experts.length}.`
    );
  }

  const usedIds = new Set<string>();
  const firstExpertByProfile = new Map<string, string>();

  experts.forEach((expert, index) => {
    const label = `experts[${index}]`;
    if (!expert || typeof expert !== "object") {
      errors.push(`${label} must be an object.`);
      return;
    }

    if (!isNonEmptyString(expert.id)) {
      errors.push(`${label}.id must be a non-empty string.`);
    } else {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(expert.id)) {
        errors.push(`${label}.id must use lowercase kebab-case.`);
      }

      if (usedIds.has(expert.id)) {
        errors.push(`${label}.id duplicates "${expert.id}".`);
      }

      usedIds.add(expert.id);
    }

    if (!isNonEmptyString(expert.name)) {
      errors.push(`${label}.name must be a non-empty string.`);
    } else if (isNonEmptyString(expert.id)) {
      registered.push({ id: expert.id, name: expert.name.trim() });
    }

    if (!isNonEmptyString(expert.linkedin_url)) {
      errors.push(`${label}.linkedin_url must be a non-empty string.`);
    } else if (!expert.linkedin_url.startsWith("https://www.linkedin.com/")) {
      errors.push(`${label}.linkedin_url must be a canonical LinkedIn URL.`);
    } else {
      const { pathname } = new URL(expert.linkedin_url);
      const profile = pathname.match(/^\/in\/([^/]+)\/?$/i)?.[1].toLowerCase();
      if (profile) {
        const first = firstExpertByProfile.get(profile);
        if (first) {
          errors.push(`${label}.linkedin_url duplicates ${first}.linkedin_url.`);
        } else {
          firstExpertByProfile.set(profile, label);
        }
      }
    }

    if (!isNonEmptyString(expert.rationale)) {
      errors.push(`${label}.rationale must explain why the expert was selected.`);
    }
  });

  return { errors, warnings, registered, count: experts.length };
}

async function main(): Promise<void> {
  let manifest: unknown;

  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    console.error(`Unable to read ${manifestPath}.`);
    console.error(error);
    process.exitCode = 1;
    return;
  }

  const { errors, warnings, count } = validateManifest(manifest, strict);
  console.log(`Research manifest: ${count} expert(s) registered.`);

  for (const warning of warnings) {
    console.warn(`Warning: ${warning}`);
  }

  if (errors.length > 0) {
    console.error("\nValidation failed:");
    for (const error of errors) {
      console.error(`- ${error}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log("Validation passed.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
