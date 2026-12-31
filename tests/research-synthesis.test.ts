import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { transcriptHeader, transcriptPath } from "../scripts/collect-transcripts.js";
import { postPath, renderPost } from "../scripts/render-linkedin-posts.js";
import { buildSynthesis } from "../scripts/synthesis.js";

const asOf = "2026-03-01";
const experts = ["one", "two"].map(id => ({
  id, name: `Expert ${id}`, linkedin_url: `https://www.linkedin.com/in/${id}/`, rationale: "Test"
}));
const post = {
  id: "sample", expert_id: "one", author: "Expert one",
  canonical_url: "https://www.linkedin.com/posts/sample-activity-123-abc",
  published_at: "2026-01-01", captured_at: "2026-01-03", format: "text-post",
  themes: ["test", "other"], body: "Opening.\r\nQuoted text. More text.", researcher_note: "Private note."
};
const video = {
  id: "sample", expert_id: "two", expert_name: "Expert two", title: "Private title",
  url: "https://youtu.be/AbC123_-456", published_at: "unknown", themes: ["test"]
};
const observation = {
  id: "first", channel: "linkedin", source_id: post.id, theme: "test", quote: "Quoted text."
};
const clip = {
  id: "second", channel: "youtube", source_id: video.id, theme: "test",
  timestamp: "01:02:03", quote: "Exact clip."
};
const hypothesis = { id: "trial", text: "Test an idea.", observation_ids: ["first", "second"] };

function corpus(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "synthesis-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(path: string, contents: string) {
    const file = join(root, "research", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
    return file;
  }
  function json(path: string, fields: object) {
    return write(path, JSON.stringify({ schema_version: "1.0", ...fields }));
  }
  function evidence(observations: object[], hypotheses: object[] = []) {
    return json("other/evidence.json", { observations, hypotheses });
  }
  function archivePost(item: typeof post) {
    return write(`linkedin-posts/${postPath(item)}`, renderPost(item));
  }
  function archiveVideo(item: typeof video, body: string) {
    const header = transcriptHeader(item, "2026-02-01", "en", "native");
    return write(`youtube-transcripts/${transcriptPath(item)}`, (header + body).replaceAll("\n", "\r\n"));
  }
  function run(...args: string[]) {
    return spawnSync(process.execPath, [
      "--import", import.meta.resolve("tsx"), resolve("scripts/research-synthesis.ts"), "--as-of", asOf, ...args
    ], { cwd: root, encoding: "utf8", timeout: 10000 });
  }
  json("expert-manifest.json", { topic: "Test", experts });
  json("linkedin-capture-queue.json", { updated_at: null, posts: [post] });
  json("video-queue.json", { updated_at: null, videos: [video] });
  const postFile = archivePost(post);
  const videoFile = archiveVideo(video, "[00:00] Intro.\n\n[01:02:03] Exact clip. Other words.\n");
  return { root, json, write, evidence, archivePost, archiveVideo, postFile, videoFile, run,
    report: () => buildSynthesis(root, asOf) };
}

describe("Offline research synthesis", () => {
  it("grounds quotes across channels with overlapping IDs and separates hypotheses from recurrence", t => {
    const { report, evidence } = corpus(t);
    evidence([observation, clip], [hypothesis]);
    const result = report();
    assert.deepEqual(result.observations.map(row => [row.id, row.expert_id, row.source_key, row.collected_at]), [
      ["first", "one", "activity:123", post.captured_at], ["second", "two", "video:AbC123_-456", "2026-02-01"]
    ]);
    assert.equal(result.observations[1].timestamp, clip.timestamp);
    assert.equal(result.observations[1].url, video.url);
    assert.equal(result.observations[0].path, `research/linkedin-posts/${postPath(post)}`);
    assert.deepEqual(result.recurring_patterns, [{
      theme: "test", expert_ids: ["one", "two"], source_keys: ["activity:123", "video:AbC123_-456"],
      observation_ids: ["first", "second"]
    }]);
    assert.deepEqual(result.hypotheses, [hypothesis]);
    assert.deepEqual(result.rejected, []);
    assert.deepEqual(result.uncited_sources, []);
    assert.doesNotMatch(JSON.stringify(result), /Private|Other words|Opening/);
  });

  it("does not infer evidence from tags alone or amplify one expert across posts, clips or repeated quotes", t => {
    const { report, evidence, json, archiveVideo } = corpus(t);
    evidence([]);
    assert.equal(report().uncited_sources.length, 2);
    assert.deepEqual(report().recurring_patterns, []);
    const own = { ...video, expert_id: "one", expert_name: "Expert one" };
    json("video-queue.json", { updated_at: null, videos: [own] });
    archiveVideo(own, "[01:02:03] Exact clip.\n");
    evidence([observation, clip, { ...observation, id: "again", quote: "More text." }]);
    assert.equal(report().observations.length, 3);
    assert.deepEqual(report().recurring_patterns, []);
  });

  it("excludes metadata, notes, wrong timestamps, cross-segment quotes and undeclared themes", t => {
    const { report, evidence } = corpus(t);
    evidence([
      { ...observation, quote: post.researcher_note },
      { ...clip, quote: video.title },
      { ...clip, id: "wrong", timestamp: "00:00" },
      { ...clip, id: "across", timestamp: "00:00", quote: "Intro.\n\n[01:02:03] Exact clip." },
      { ...clip, id: "tag", theme: "other" }
    ], [hypothesis]);
    const result = report();
    assert.deepEqual(result.rejected.map(row => row.reason), [
      "quote-not-found", "quote-not-found", "quote-not-found", "quote-not-found",
      "theme-not-declared", "unresolved-observations"
    ]);
    assert.deepEqual(result.observations, []);
    assert.deepEqual(result.hypotheses, []);
    assert.doesNotMatch(JSON.stringify(result), /Private|Test an idea/);
  });

  it("only accepts the cited segment and handles several segments in the same second", t => {
    const { archiveVideo, evidence, report } = corpus(t);
    archiveVideo(video, "[00:03] Intro.\n\n[00:03] Exact clip.\nMore details.\n\n## Notes\n[00:03] Extra.\n");
    evidence([
      { ...clip, timestamp: "00:03" },
      { ...clip, timestamp: "00:03", id: "multi", quote: "clip.\nMore details." },
      { ...clip, timestamp: "00:03", id: "note", quote: "Extra." },
      { ...observation, quote: "Opening.\nQuoted text." }
    ]);
    assert.deepEqual(report().observations.map(row => row.id), ["second", "multi", "first"]);
    assert.deepEqual(report().rejected.map(row => row.id), ["note"]);
  });

  it("propagates stale, missing and unknown citations to dependent hypotheses only", t => {
    const { report, evidence, postFile, write } = corpus(t);
    evidence([observation, clip, { ...clip, id: "absent", source_id: "absent" }], [
      hypothesis, { ...hypothesis, id: "valid", observation_ids: ["second"] },
      { ...hypothesis, id: "dangling", observation_ids: ["never"] }
    ]);
    write(`linkedin-posts/${postPath(post)}`, renderPost({ ...post, researcher_note: "Changed" }));
    const result = report();
    assert.deepEqual(result.rejected.map(row => row.reason), [
      "artifact-mismatch", "unknown-source", "unresolved-observations", "unresolved-observations"
    ]);
    assert.deepEqual(result.rejected[2], {
      kind: "hypothesis", id: "trial", reason: "unresolved-observations", unresolved: ["first"]
    });
    assert.deepEqual(result.hypotheses.map(row => row.id), ["valid"]);
    assert.deepEqual(result.recurring_patterns, []);
    rmSync(postFile);
    assert.equal(report().rejected[0].reason, "artifact-missing");
  });

  it("inherits coverage exclusions for aliases, ownership conflicts and the date cutoff", t => {
    const { report, json, evidence, archivePost, root } = corpus(t);
    const alias = { ...post, id: "copy", canonical_url: "https://linkedin.com/feed/update/urn:li:activity:123" };
    archivePost(alias);
    json("linkedin-capture-queue.json", { updated_at: null, posts: [post, alias] });
    evidence([observation, { ...observation, id: "copy", source_id: alias.id }]);
    assert.deepEqual(report().rejected.map(row => row.reason), ["duplicate"]);
    assert.equal(buildSynthesis(root, "2027-01-02").rejected[0].reason, "not-recent");
    const conflict = { ...alias, expert_id: "two", author: "Expert two" };
    archivePost(conflict);
    json("linkedin-capture-queue.json", { updated_at: null, posts: [post, conflict] });
    assert.deepEqual(report().rejected.map(row => row.reason), ["conflicting-experts", "conflicting-experts"]);
    assert.deepEqual(report().recurring_patterns, []);
  });

  it("rejects invalid IDs, ambiguous channel anchors and malformed hypotheses before reporting", t => {
    const { evidence, report, json } = corpus(t);
    for (const item of [
      { ...clip, timestamp: "60:99" }, { ...clip, timestamp: undefined },
      { ...observation, timestamp: "00:00" }, { ...observation, quote: " " },
      { ...observation, id: "../escape" }, { ...observation, channel: "other" }
    ]) {
      evidence([item]);
      assert.throws(report, /observations\[0\]/);
    }
    evidence([observation, observation]);
    assert.throws(report, /duplicate/i);
    for (const ids of [[], ["first", "first"], [42]]) {
      evidence([observation], [{ ...hypothesis, observation_ids: ids }]);
      assert.throws(report, /hypotheses\[0\]/);
    }
    json("other/evidence.json", { schema_version: "2.0", observations: [], hypotheses: [] });
    assert.throws(report, /schema_version/);
  });

  it("returns deterministic JSON, distinguishes rejected evidence from invalid input and never writes", t => {
    const { root, evidence, run, write } = corpus(t);
    evidence([observation, clip], [hypothesis]);
    const before = readdirSync(root, { recursive: true });
    const first = run();
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout, run().stdout);
    assert.equal(JSON.parse(first.stdout).as_of, asOf);
    evidence([{ ...observation, quote: "Missing" }]);
    const rejected = run();
    assert.equal(rejected.status, 1);
    assert.equal(JSON.parse(rejected.stdout).rejected[0].reason, "quote-not-found");
    for (const args of [["--as-of", "2026-02-30"], ["--input", "../outside.json"], ["--bad"]]) {
      const invalid = run(...args);
      assert.equal(invalid.status, 2);
      assert.equal(invalid.stdout, "");
      assert.ok(invalid.stderr);
    }
    write("other/evidence.json", "{");
    const malformed = run();
    assert.equal(malformed.status, 2);
    assert.equal(malformed.stdout, "");
    assert.match(malformed.stderr, /Invalid JSON/);
    assert.deepEqual(readdirSync(root, { recursive: true }), before);
  });

  it("reads a separate review file without relying on the default or trusting supplied provenance", t => {
    const { json, run } = corpus(t);
    json("review.json", {
      observations: [{ ...observation, expert_id: "wrong", url: "invented", extra: "unexpected" }],
      hypotheses: []
    });
    const result = run("--input", "research/review.json");
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /wrong|invented|unexpected/);
    assert.equal(JSON.parse(result.stdout).observations[0].expert_id, "one");
  });

  it("rejects symbolic links in the evidence path and in parent directories of missing archives", t => {
    const { root, report, evidence, videoFile } = corpus(t);
    const input = evidence([clip]);
    rmSync(input);
    symlinkSync(videoFile, input);
    assert.throws(report, /symbolic link/);
    rmSync(input);
    evidence([clip]);
    rmSync(dirname(videoFile), { recursive: true });
    symlinkSync(join(root, "absent"), dirname(videoFile));
    assert.throws(report, /symbolic link/);
  });
});
