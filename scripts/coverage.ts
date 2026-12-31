import { parseQueue as parseVideos, transcriptHeader, transcriptPath } from "./collect-transcripts.js";
import { parseQueue as parsePosts, postPath, renderPost } from "./render-linkedin-posts.js";
import { readOptionalSafeUtf8File, readSafeUtf8File } from "./signal-audit/path-safety.js";
import { validateManifest } from "./validate-research.js";

type Post = ReturnType<typeof parsePosts>["posts"][number];
type Video = ReturnType<typeof parseVideos>["videos"][number];
type Channel = "linkedin" | "youtube";
export type Source = {
  channel: Channel;
  source_id: string;
  expert_id: string;
  url: string;
  source_key: string | null;
  published_at: string;
  path: string;
  artifact: "missing" | "mismatch" | "matched";
  excluded: string[];
  duplicate_of?: string;
};

const targets = { linkedin: 2, youtube: 1 };

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

function yearBefore(asOf: string): string {
  if (!isDate(asOf) || asOf.startsWith("0000")) {
    throw new Error("--as-of must be a valid calendar date (YYYY-MM-DD).");
  }
  const date = new Date(asOf);
  date.setUTCFullYear(date.getUTCFullYear() - 1);
  // Clamp a leap-day anniversary to February 28 rather than March 1.
  if (asOf.endsWith("02-29")) date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
}

function sourceKey(channel: Channel, raw: string): string | undefined {
  // Hostnames have already been checked by the respective queue parser.
  const url = new URL(raw);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return;
  const path = url.pathname.replace(/\/$/, "");
  if (channel === "youtube") {
    const ids = url.searchParams.getAll("v");
    const id = url.hostname.replace(/^www\./, "") === "youtu.be"
      ? path.slice(1)
      : path === "/watch" && ids.length === 1
        ? ids[0]
        : path.match(/^\/(?:live|shorts|embed)\/([^/]+)$/)?.[1];
    return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? `video:${id}` : undefined;
  }
  const urn = path.match(/^\/feed\/update\/urn:li:(activity|share|ugcPost):(\d+)$/);
  if (urn) return `${urn[1]}:${urn[2]}`;
  const slug = path.match(/^\/posts\/([^/]+)$/)?.[1];
  if (!slug) return;
  const activity = slug.match(/(?:^|-)activity-(\d+)(?:-|$)/)?.[1];
  return activity ? `activity:${activity}` : `post:${slug}`;
}

type Artifact = {
  body: string;
  themes: string[];
  collected_at: string;
};

function transcriptContent(text: string, video: Video, asOf: string): Artifact | undefined {
  // Rebuild the collector's header using only the fields unknown at selection time.
  const collected = text.match(/^collected_at: "(\d{4}-\d{2}-\d{2})"$/m)?.[1];
  const mode = text.match(/^request_mode: "(native|auto)"$/m)?.[1];
  const language = text.match(/^language: "([^"\n]+)"$/m)?.[1];
  if (!collected || !isDate(collected) || collected > asOf || !language?.trim()) return;
  if (video.published_at !== "unknown" && collected < video.published_at) return;
  if (mode !== "native" && mode !== "auto") return;
  const header = transcriptHeader(video, collected, language, mode);
  if (!text.startsWith(header)) return;
  const body = text.slice(header.length);
  if (/^\[(?:\d{2,}:)?[0-5]\d:[0-5]\d\][ \t]+\S/.test(body)) {
    return { body, themes: video.themes, collected_at: collected };
  }
}

function inspectArtifact(root: string, path: string, item: Post | Video, asOf: string) {
  const file = readOptionalSafeUtf8File(path, root);
  if (!file) return "missing";
  const text = file.text.replace(/\r\n/g, "\n");
  if (!("body" in item)) return transcriptContent(text, item, asOf) ?? "mismatch";
  if (text !== renderPost(item).replace(/\r\n/g, "\n")) return "mismatch";
  // The archived post matches the renderer. Never search front matter or researcher notes.
  return { body: item.body.replace(/\r\n/g, "\n"), themes: item.themes, collected_at: item.captured_at };
}

function reconcile(group: Source[]): void {
  if (group.length < 2) return;
  const owners = new Set(group.map(source => source.expert_id));
  const dates = new Set(group.map(source => source.published_at).filter(date => date !== "unknown"));
  if (owners.size > 1 || dates.size > 1) {
    for (const source of group) {
      if (owners.size > 1) source.excluded.push("conflicting-experts");
      if (dates.size > 1) source.excluded.push("conflicting-dates");
    }
    return;
  }
  // Prefer an eligible archived copy even if it comes later in the queue.
  const eligible = group.filter(source => !source.excluded.length);
  const first = eligible.find(source => source.artifact === "matched") ?? eligible[0];
  if (!first) return;
  for (const source of group) {
    if (source === first) continue;
    source.excluded.push("duplicate");
    source.duplicate_of = first.source_id;
  }
}

function measure(sources: Source[], channel: Channel) {
  const selected = sources.filter(source => source.channel === channel && !source.excluded.length);
  const archived = selected.filter(source => source.artifact === "matched").length;
  return {
    selected: selected.length,
    archived,
    selection_gap: Math.max(0, targets[channel] - selected.length),
    archive_gap: Math.max(0, targets[channel] - archived)
  };
}

export function readJson(root: string, path: string): unknown {
  const { text } = readSafeUtf8File(path, root);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON in ${path}.`);
  }
}

function scanCorpus(root: string, asOf: string, artifacts?: Map<Source, Artifact>) {
  const recentSince = yearBefore(asOf);
  const manifest = validateManifest(readJson(root, "research/expert-manifest.json"));
  if (manifest.errors.length) throw new Error(manifest.errors.join("\n"));
  const { posts } = parsePosts(readJson(root, "research/linkedin-capture-queue.json"));
  const { videos } = parseVideos(readJson(root, "research/video-queue.json"));
  const experts = new Map(manifest.registered.map(expert => [expert.id, {
    name: expert.name, sources: [] as Source[]
  }]));
  const groups = new Map<string, Source[]>();
  const sources = [...posts, ...videos].map((item): Source => {
    const post = "canonical_url" in item;
    const channel = post ? "linkedin" : "youtube";
    const url = post ? item.canonical_url : item.url;
    const path = post ? `research/linkedin-posts/${postPath(item)}`
      : `research/youtube-transcripts/${transcriptPath(item)}`;
    const excluded: string[] = [];
    const owner = experts.get(item.expert_id);
    if (!owner) excluded.push("unknown-expert");
    else if (owner.name !== (post ? item.author : item.expert_name)) excluded.push("name-mismatch");
    const published = item.published_at;
    if (published !== "unknown" && (!isDate(published) || published > asOf)) {
      excluded.push("invalid-publication-date");
    } else if (post && published < recentSince) {
      excluded.push("not-recent");
    }
    if (post && (!isDate(item.captured_at) || item.captured_at < published || item.captured_at > asOf)) {
      excluded.push("invalid-capture-date");
    }
    const key = sourceKey(channel, url);
    const artifact = inspectArtifact(root, path, item, asOf);
    const source: Source = {
      channel, source_id: item.id, expert_id: item.expert_id, url, source_key: key ?? null,
      published_at: published, path, artifact: typeof artifact === "string" ? artifact : "matched", excluded
    };
    if (typeof artifact !== "string") artifacts?.set(source, artifact);
    owner?.sources.push(source);
    if (!key) excluded.push("unsupported-source-url");
    else {
      const group = groups.get(key) ?? [];
      group.push(source);
      groups.set(key, group);
    }
    return source;
  });
  for (const group of groups.values()) reconcile(group);

  return { recentSince, experts, sources };
}

// Use the same snapshot for provenance checks and quotation matching. Keep bodies
// out of the public coverage report and out of memory for coverage-only runs.
export function readEvidenceSources(root: string, asOf: string) {
  const artifacts = new Map<Source, Artifact>();
  const { sources } = scanCorpus(root, asOf, artifacts);
  return sources.map(source => ({ source, artifact: artifacts.get(source) }));
}

export function buildCoverage(root: string, asOf: string) {
  const { recentSince, experts, sources } = scanCorpus(root, asOf);
  const rows = Array.from(experts, ([id, { name, sources }]) => ({
    id, name, linkedin: measure(sources, "linkedin"), youtube: measure(sources, "youtube")
  }));
  function totals(channel: Channel) {
    return {
      selected: rows.reduce((sum, row) => sum + row[channel].selected, 0),
      archived: rows.reduce((sum, row) => sum + row[channel].archived, 0),
      selection_gap: rows.reduce((sum, row) => sum + row[channel].selection_gap, 0),
      archive_gap: rows.reduce((sum, row) => sum + row[channel].archive_gap, 0)
    };
  }
  return {
    as_of: asOf, recent_since: recentSince, targets,
    totals: { experts: rows.length, linkedin: totals("linkedin"), youtube: totals("youtube") },
    experts: rows, sources
  };
}
