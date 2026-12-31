import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { buildCoverage } from "../scripts/coverage.js";

const asOf = "2024-02-29";
const experts = ["one", "two"].map(id => ({
  id, name: `Expert ${id}`, linkedin_url: `https://www.linkedin.com/in/${id}/`, rationale: "Test"
}));

function post(id: string) {
  return {
    id, expert_id: "one", author: "Expert one", canonical_url: `https://www.linkedin.com/posts/${id}`,
    published_at: "2024-01-01", captured_at: asOf, format: "text-post", themes: ["test"],
    body: "Test-only body", researcher_note: "Test-only note"
  };
}

const video = {
  id: "talk", expert_id: "one", expert_name: "Expert one", title: "Test talk",
  url: "https://www.youtube.com/watch?v=AbC123_-456", published_at: "unknown"
};

function corpus(t: TestContext, posts: ReturnType<typeof post>[] = [], videos: typeof video[] = []) {
  const root = mkdtempSync(join(tmpdir(), "research-coverage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(path: string, text: string) {
    const file = join(root, "research", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  }
  function json(path: string, fields: object) {
    write(path, JSON.stringify({ schema_version: "1.0", updated_at: null, ...fields }));
  }
  json("expert-manifest.json", { topic: "Test", experts });
  json("linkedin-capture-queue.json", { posts });
  json("video-queue.json", { videos });
  function run(script: string, ...args: string[]) {
    return spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), resolve(`scripts/${script}.ts`), ...args], {
      cwd: root, encoding: "utf8", timeout: 10000
    });
  }
  return { root, write, json, run, report: () => buildCoverage(root, asOf) };
}

describe("Offline research coverage", () => {
  it("keeps experts with empty queues and emits only deterministic JSON without creating artifacts", t => {
    const { run, root } = corpus(t);
    const before = readdirSync(join(root, "research"));
    const first = run("research-coverage", "--as-of", asOf);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout, run("research-coverage", "--as-of", asOf).stdout);
    const report = JSON.parse(first.stdout);
    assert.deepEqual(report.totals, {
      experts: 2,
      linkedin: { selected: 0, archived: 0, selection_gap: 4, archive_gap: 4 },
      youtube: { selected: 0, archived: 0, selection_gap: 2, archive_gap: 2 }
    });
    assert.deepEqual(report.sources, []);
    assert.deepEqual(readdirSync(join(root, "research")), before);
  });

  it("compares the real renderer output to queued captures and detects stale notes without overwriting them", t => {
    const posts = [post("a"), post("b"), post("c")];
    const { root, report, run, json } = corpus(t, posts);
    assert.deepEqual(report().experts[0].linkedin, { selected: 3, archived: 0, selection_gap: 0, archive_gap: 2 });
    const rendered = run("render-linkedin-posts");
    assert.equal(rendered.status, 0, rendered.stderr);
    assert.equal(report().experts[0].linkedin.archived, 3);
    assert.deepEqual(report().totals.linkedin, { selected: 3, archived: 3, selection_gap: 2, archive_gap: 2 });
    posts[0].researcher_note = "Different note";
    json("linkedin-capture-queue.json", { posts });
    const changed = report();
    assert.equal(changed.sources[0].artifact, "mismatch");
    assert.equal(changed.sources[0].url, posts[0].canonical_url);
    assert.equal(changed.experts[0].linkedin.archived, 2);
    assert.match(readFileSync(join(root, changed.sources[0].path), "utf8"), /Test-only note/);
    assert.doesNotMatch(JSON.stringify(changed), /Test-only body|Different note/);
  });

  it("uses a calendar year inclusive of leap-day boundaries and rejects impossible or out-of-order dates", t => {
    const { report } = corpus(t, [
      { ...post("boundary"), published_at: "2023-02-28" },
      { ...post("old"), published_at: "2023-02-27" },
      { ...post("impossible"), published_at: "2024-01-32" },
      { ...post("early"), captured_at: "2023-12-31" },
      { ...post("future"), captured_at: "2024-03-01" },
      { ...post("today"), published_at: asOf }
    ]);
    const result = report();
    assert.equal(result.recent_since, "2023-02-28");
    assert.equal(result.experts[0].linkedin.selected, 2);
    assert.deepEqual(result.sources.map(row => row.excluded), [
      [], ["not-recent"], ["invalid-publication-date"], ["invalid-capture-date"], ["invalid-capture-date"], []
    ]);
  });

  it("counts an activity only once across LinkedIn URL forms, preferring the archived copy", t => {
    const feed = { ...post("feed"), canonical_url: "https://linkedin.com/feed/update/urn:li:activity:123/" };
    const { report, json, run } = corpus(t, [feed]);
    assert.equal(run("render-linkedin-posts").status, 0);
    const alias = { ...post("alias"), canonical_url: "https://www.linkedin.com/posts/test-activity-123-xyz?trk=a#b" };
    json("linkedin-capture-queue.json", { posts: [alias, feed] });
    const result = report();
    assert.deepEqual(result.experts[0].linkedin, { selected: 1, archived: 1, selection_gap: 1, archive_gap: 1 });
    assert.equal(result.sources[0].duplicate_of, "feed");
    assert.deepEqual(result.sources[0].excluded, ["duplicate"]);
  });

  it("does not arbitrarily credit conflicting dates or expert assignments, including shortened video links", t => {
    const { report } = corpus(t, [
      post("original"),
      { ...post("copy"), canonical_url: post("original").canonical_url + "/?trk=test", published_at: "2024-01-02" }
    ], [video, { ...video, id: "other", url: "https://youtu.be/AbC123_-456?t=1", expert_id: "two", expert_name: "Expert two" }]);
    const result = report();
    assert.deepEqual(result.sources.map(row => row.excluded), [
      ["conflicting-dates"], ["conflicting-dates"], ["conflicting-experts"], ["conflicting-experts"]
    ]);
    assert.equal(result.totals.youtube.selection_gap, 2);
    assert.equal(result.totals.linkedin.selection_gap, 4);
    assert.equal(result.sources[2].source_key, result.sources[3].source_key);
  });

  it("keeps case-sensitive video IDs distinct and does not start the collector for non-empty queues", t => {
    const { root, run } = corpus(t, [], [
      video,
      { ...video, id: "short", url: "https://youtube.com/shorts/AbC123_-456" },
      { ...video, id: "live", url: "https://youtube.com/live/abc123_-456" }
    ]);
    const result = run("research-coverage", "--as-of", asOf);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.sources[1].duplicate_of, video.id);
    assert.equal(report.totals.youtube.selected, 2);
    assert.equal(report.totals.youtube.archived, 0);
    assert.ok(!readdirSync(join(root, "research")).includes("youtube-transcripts"));
  });

  it("traces unregistered experts, wrong names and non-video URLs without counting them", t => {
    const { report } = corpus(t, [
      { ...post("orphan"), expert_id: "missing" }, { ...post("wrong"), author: "Expert two" }
    ], [{ ...video, url: "https://www.youtube.com/@channel" }]);
    assert.deepEqual(report().sources.map(row => row.excluded), [
      ["unknown-expert"], ["name-mismatch"], ["unsupported-source-url"]
    ]);
    assert.equal(report().experts.length, 2);
    assert.equal(report().experts[0].linkedin.selected, 0);
  });

  it("requires matching transcript provenance and timestamped text, not just a video queue entry or file", t => {
    const { report, write } = corpus(t, [], [video]);
    assert.deepEqual(report().experts[0].youtube, { selected: 1, archived: 0, selection_gap: 0, archive_gap: 1 });
    const path = "youtube-transcripts/one--talk.md";
    const header = `---
expert: "Expert one"
expert_id: "one"
source_id: "talk"
video_title: "Test talk"
video_url: "${video.url}"
published_at: "unknown"
collected_at: "${asOf}"
collection_method: "Supadata Transcript API"
provider: "Supadata"
request_mode: "auto"
language: "en"
themes:
  - "unclassified"
---

# Test talk

## Provenance

- Expert: Expert one
- Video: ${video.url}
- Collection mode: auto
- Transcript provider: Supadata

## Transcript

`;
    const valid = header + "[01:00:03] Test segment\n";
    for (const invalid of [header, header + "[00:00]   ", valid.replace(asOf, "2024-03-01"),
      valid.replace("AbC123", "xyz123"), valid.replace('"talk"', '"other"')]) {
      write(path, invalid);
      assert.equal(report().sources[0].artifact, "mismatch");
      assert.equal(report().experts[0].youtube.archived, 0);
    }
    write(path, valid.replaceAll("\n", "\r\n"));
    assert.equal(report().sources[0].artifact, "matched");
    assert.equal(report().experts[0].youtube.archive_gap, 0);
  });

  it("fails explicitly on unsafe files, malformed inputs and invalid dates instead of reporting zero coverage", t => {
    const { report, root, run, json, write } = corpus(t, [], [video]);
    const file = write("test.md", "Test");
    mkdirSync(join(root, "research/youtube-transcripts"));
    symlinkSync(file, join(root, report().sources[0].path));
    assert.throws(report, /symbolic link/);
    json("video-queue.json", { videos: [video, video] });
    assert.throws(report, /Duplicate video id/);
    json("expert-manifest.json", { topic: "Test", experts: [experts[0], experts[0]] });
    assert.throws(report, /duplicates/);
    write("expert-manifest.json", "{");
    const bad = run("research-coverage");
    assert.equal(bad.status, 2);
    assert.equal(bad.stdout, "");
    assert.match(bad.stderr, /Invalid JSON in research\/expert-manifest.json/);
    const invalidDate = run("research-coverage", "--as-of", "2023-02-29");
    assert.equal(invalidDate.status, 2);
    assert.match(invalidDate.stderr, /--as-of/);
  });
});
