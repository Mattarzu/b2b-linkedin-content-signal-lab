import { readEvidenceSources, readJson, type Source } from "./coverage.js";

type Observation = {
  id: string;
  source_id: string;
  theme: string;
  quote: string;
} & (
  | { channel: "linkedin"; timestamp?: never }
  | { channel: "youtube"; timestamp: string }
);

type Citation = Observation & Pick<Source, "expert_id" | "url" | "path" | "published_at"> & {
  source_key: string;
  collected_at: string;
};

type Hypothesis = { id: string; text: string; observation_ids: string[] };

type Rejection =
  | { kind: "observation"; id: string; reason: string }
  | { kind: "hypothesis"; id: string; reason: "unresolved-observations"; unresolved: string[] };

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return value;
}

function identifier(value: unknown, label: string): string {
  const id = text(value, label);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error(`${label} must use lowercase kebab-case.`);
  return id;
}

function entries(value: unknown, field: string) {
  if (!Array.isArray(value)) throw new Error(`${field} must be an array.`);
  const seen = new Set<string>();
  return value.map((item, index) => {
    const label = `${field}[${index}]`;
    const row = record(item, label);
    const id = identifier(row.id, `${label}.id`);
    if (seen.has(id)) throw new Error(`${label}.id duplicates "${id}".`);
    seen.add(id);
    return { row, id, label };
  });
}

function parseEvidence(raw: unknown) {
  const input = record(raw, "Evidence");
  if (input.schema_version !== "1.0") throw new Error('Evidence schema_version must be "1.0".');
  const observations = entries(input.observations, "observations").map(({ row, id, label }): Observation => {
    const { channel } = row;
    if (channel !== "linkedin" && channel !== "youtube") {
      throw new Error(`${label}.channel must be linkedin or youtube.`);
    }
    const observation = {
      id,
      source_id: identifier(row.source_id, `${label}.source_id`),
      theme: text(row.theme, `${label}.theme`),
      quote: text(row.quote, `${label}.quote`).replace(/\r\n/g, "\n")
    };
    if (channel === "youtube") {
      const timestamp = text(row.timestamp, `${label}.timestamp`);
      if (!/^(?:\d{2,}:)?[0-5]\d:[0-5]\d$/.test(timestamp)) {
        throw new Error(`${label}.timestamp must be MM:SS or HH:MM:SS.`);
      }
      return { ...observation, channel, timestamp };
    }
    if ("timestamp" in row) {
      throw new Error(`${label}.timestamp is only valid for youtube.`);
    }
    return { ...observation, channel };
  });
  const hypotheses = entries(input.hypotheses, "hypotheses").map(({ row, id, label }): Hypothesis => {
    const refs = row.observation_ids;
    if (!Array.isArray(refs) || !refs.length || new Set(refs).size !== refs.length) {
      throw new Error(`${label}.observation_ids must be a non-empty array of distinct IDs.`);
    }
    return {
      id, text: text(row.text, `${label}.text`),
      observation_ids: refs.map((ref, index) => identifier(ref, `${label}.observation_ids[${index}]`))
    };
  });
  return { observations, hypotheses };
}

// The collector separates segments with blank lines. Preserve line breaks
// inside a segment, but stop at a new Markdown section or an unmarked paragraph.
function indexTranscript(body: string) {
  const segments = new Map<string, string[]>();
  for (const block of body.split(/\n{2,}|\n(?=\[|#)/)) {
    const match = block.match(/^\[((?:\d{2,}:)?[0-5]\d:[0-5]\d)\][ \t]+([\s\S]+)/);
    if (!match) break;
    const [, timestamp, content] = match;
    const bucket = segments.get(timestamp) ?? [];
    bucket.push(content);
    segments.set(timestamp, bucket);
  }
  return segments;
}

function quoteMatcher(body: string) {
  // Index a cited video once, keeping segments with equal timestamps separate.
  let segments: ReturnType<typeof indexTranscript> | undefined;
  return (observation: Observation): boolean => {
    if (observation.channel === "linkedin") return body.includes(observation.quote);
    segments ??= indexTranscript(body);
    return segments.get(observation.timestamp)?.some(text => text.includes(observation.quote)) ?? false;
  };
}

function recurringPatterns(observations: Citation[]) {
  const themes = new Map<string, Citation[]>();
  for (const observation of observations) {
    const group = themes.get(observation.theme) ?? [];
    group.push(observation);
    themes.set(observation.theme, group);
  }
  return Array.from(themes, ([theme, group]) => ({
    theme,
    expert_ids: [...new Set(group.map(row => row.expert_id))].sort(),
    source_keys: [...new Set(group.map(row => row.source_key))].sort(),
    observation_ids: group.map(row => row.id)
  })).filter(group => group.expert_ids.length >= 2 && group.source_keys.length >= 2);
}

function sourceRef(row: Pick<Observation, "channel" | "source_id">) {
  return `${row.channel}:${row.source_id}`;
}

export function buildSynthesis(root: string, asOf: string, input = "research/other/evidence.json") {
  const evidence = parseEvidence(readJson(root, input));
  const sources = readEvidenceSources(root, asOf);
  const byRef = new Map(sources.map(({ source, artifact }) => [
    sourceRef(source), { source, artifact, matches: artifact && quoteMatcher(artifact.body) }
  ]));
  const observations: Citation[] = [];
  const rejected: Rejection[] = [];

  for (const observation of evidence.observations) {
    const entry = byRef.get(sourceRef(observation));
    const reject = (reason: string) => rejected.push({ kind: "observation", id: observation.id, reason });
    if (!entry) {
      reject("unknown-source");
      continue;
    }
    const { source, artifact } = entry;
    if (source.excluded.length || !source.source_key) {
      reject(source.excluded[0] ?? "unsupported-source-url");
    } else if (!artifact) {
      reject(`artifact-${source.artifact}`);
    } else if (!artifact.themes.includes(observation.theme) || observation.theme === "unclassified") {
      reject("theme-not-declared");
    } else if (!entry.matches?.(observation)) {
      reject("quote-not-found");
    } else {
      observations.push({
        ...observation, source_key: source.source_key, expert_id: source.expert_id,
        url: source.url, path: source.path, published_at: source.published_at, collected_at: artifact.collected_at
      });
    }
  }

  const accepted = new Set(observations.map(row => row.id));
  const hypotheses = evidence.hypotheses.filter(({ id, observation_ids }) => {
    const unresolved = observation_ids.filter(ref => !accepted.has(ref));
    if (!unresolved.length) return true;
    rejected.push({ kind: "hypothesis", id, reason: "unresolved-observations", unresolved });
    return false;
  });
  const cited = new Set(observations.map(sourceRef));
  const uncited = sources.flatMap(({ source, artifact }) => {
    if (source.excluded.length || !artifact || cited.has(sourceRef(source))) return [];
    const { channel, source_id, expert_id, path } = source;
    return [{ channel, source_id, expert_id, path, themes: artifact.themes }];
  });
  return {
    schema_version: "1.0", as_of: asOf,
    observations, recurring_patterns: recurringPatterns(observations), hypotheses,
    uncited_sources: uncited, rejected
  };
}
