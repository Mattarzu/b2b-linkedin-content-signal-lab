import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

function validateProfiles(profiles: string[], ...args: string[]) {
  const experts = profiles.map((profile, index) => ({
    id: `expert-${index}`,
    name: `Expert ${index}`,
    linkedin_url: `https://www.linkedin.com/in/${profile}`,
    rationale: "Test profile"
  }));
  const cwd = mkdtempSync(join(tmpdir(), "validate-research-"));
  try {
    mkdirSync(join(cwd, "research"));
    writeFileSync(
      join(cwd, "research/expert-manifest.json"),
      JSON.stringify({ schema_version: "1.0", topic: "Test", experts })
    );
    const cli = resolve("scripts/validate-research.ts");
    return spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, ...args], {
      cwd,
      encoding: "utf8"
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

describe("Expert manifest LinkedIn profiles", () => {
  it("accepts distinct profiles with a shared prefix", () => {
    const result = validateProfiles(["example/", "example-two/"]);
    assert.equal(result.status, 0, result.stderr);
  });

  it("points each duplicate to the first entry even when expert IDs differ", () => {
    const result = validateProfiles(["example/", "example/", "Example?trk=test#about"]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /experts\[1\]\.linkedin_url duplicates experts\[0\]\.linkedin_url/);
    assert.match(result.stderr, /experts\[2\]\.linkedin_url duplicates experts\[0\]\.linkedin_url/);
  });

  it("rejects a repeated profile in a ten-entry strict manifest", () => {
    const profiles = Array.from({ length: 9 }, (_, index) => `example-${index}`);
    const result = validateProfiles([...profiles, "example-3/"], "--strict");
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /experts\[9\]\.linkedin_url duplicates experts\[3\]\.linkedin_url/);
  });
});
