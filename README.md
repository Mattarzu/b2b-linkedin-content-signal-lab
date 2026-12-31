# B2B LinkedIn Content Signal Lab

A reproducible research project on organic LinkedIn strategy for B2B SaaS.

## Research question

> What evidence-backed organic LinkedIn content patterns help a B2B SaaS company earn attention and trust from future buyers before they enter an active buying cycle?

## Why this topic

Organic LinkedIn is a relevant channel for B2B SaaS because it can build familiarity, credibility, and category awareness before a buyer is actively evaluating software.

This project is not a generic “post more often” content guide. It collects high-signal material from experienced B2B SaaS operators and content practitioners, preserving source URLs, publication dates, collection dates, transcripts, and researcher notes.

## Scope

The final corpus will include:

* 10 carefully selected B2B SaaS and content operators.
* Recent LinkedIn posts manually collected from each expert.
* YouTube interviews, talks, or podcasts collected through an API.
* Metadata and validation rules that make the research traceable and reproducible.
* A cross-source synthesis that separates evidence, recurring patterns, and future hypotheses.

## Repository structure

```text
research/
  sources.md                # Expert selection and source index
  expert-manifest.json      # Structured expert metadata
  linkedin-posts/           # Posts grouped by author
  youtube-transcripts/      # API-collected transcripts grouped by video
  other/                    # Methodology, collection log, and synthesis
scripts/
  collect-transcripts.ts    # Transcript API collection pipeline
  validate-research.ts      # Corpus integrity checks
  audit-signals.ts          # Offline B2B content signal auditor CLI
docs/
  data-schema.md            # File and metadata conventions
  signal-auditor.md         # Auditor CLI, exit codes, and report formats
```

## Collection methods

* **LinkedIn:** manual collection only. Every item records a canonical URL, visible publication date, capture date, format, themes, and researcher note.
* **YouTube:** transcript collection through an API. Every transcript records video metadata, timestamps, collection date, language, and source URL.

## Research principles

1. Prefer practitioners with direct B2B SaaS operating experience.
2. Prioritize primary-source material over generic summaries.
3. Preserve provenance for every research artifact.
4. Record uncertainty instead of inventing missing metadata.
5. Separate observed evidence from future strategy hypotheses.

## Local commands

```bash
npm install
npm run typecheck
npm run validate
npm test
npm run check
```

`npm run validate` and `npm run validate:strict` flag repeated LinkedIn profiles in `research/expert-manifest.json`, even under different expert IDs. They compare `/in/<slug>` paths without regard to case, trailing slash, query string, or fragment. Each duplicate points to the first matching entry.

## Offline source coverage

Run `npm run --silent research:coverage` for JSON on stdout. Add `-- --as-of YYYY-MM-DD` to pin the cutoff (default: today in UTC). This reads the manifest, both queues and their expected Markdown files without collecting or writing anything.

The [source targets](research/sources.md#per-expert-completion-requirement) are two LinkedIn posts published in the last 12 calendar months (inclusive) and one YouTube video per expert. `selection_gap` counts missing eligible queue entries; `archive_gap` counts missing matching artifacts **including** that shortfall. Totals sum per-expert gaps, so extra posts cannot cover another expert. These are coverage checks, not verification of profiles, links, notes or the collection log.

`sources` traces each queue ID to its URL, expert, expected path, artifact status and exclusion reasons. URL aliases count once; conflicting ownership or known publication dates exclude the group. Posts must match the current renderer, transcripts the collector's header plus timestamped text. Unqueued files are not counted. Gaps are normal (exit `0`); invalid inputs or unsafe reads exit `2`.

## Offline evidence synthesis

Run `npm run --silent research:synthesis -- --as-of YYYY-MM-DD` to check citations and print a JSON synthesis. The cutoff defaults to today in UTC. Start with [the empty evidence file](research/other/evidence.json) or pass `--input <file>` inside the repository. The command only reads local files.

Use `schema_version` `"1.0"` and two arrays. Give each entry a lowercase kebab-case `id` unique within its array.

* **`observations`** — Set `channel` (`linkedin` or `youtube`), queue `source_id`, one declared `theme` (excluding `unclassified`) and a verbatim `quote`. For YouTube also supply `timestamp` as printed without brackets (`MM:SS` or `HH:MM:SS`). Quotes must occur in the captured post body or within one segment at that time. Matching preserves case and normalizes CRLF.
* **`hypotheses`** — Set `text` and a nonempty array of distinct `observation_ids`. Every reference must resolve to accepted evidence. Hypotheses remain separate from observations and patterns.

Only eligible, matching archives from the coverage check can support citations. Following the [evidence standard](research/other/research-method.md#evidence-standard), `recurring_patterns` groups cited themes across at least two distinct source keys and two experts. This is a proxy for independence. Researchers still assess whether each quote supports the theme. The report includes accepted quotes and lists eligible archives awaiting citations in `uncited_sources`.

Exit `0` means no rejected entries, even for an empty corpus. Exit `1` includes accepted results and rejection reasons in `rejected`. Invalid input or unsafe paths exit `2` with diagnostics on stderr.

## Content signal auditor

The offline auditor checks recorded LinkedIn post/signal batches for schema issues, duplicate fingerprints, ungrounded metric claims, spam/hype patterns, and PII/secret leakage. It does not call LinkedIn or any live API.

```bash
npm run audit:signals -- --input tests/fixtures/signal-audit/clean-batch.json

npm run audit:signals -- \
  --input tests/fixtures/signal-audit/ungrounded-claims.json \
  --format markdown

npm run audit:signals -- \
  --input research/linkedin-capture-queue.json \
  --format html
```

Compare a later run against a saved JSON report:

```bash
npm run audit:signals -- \
  --input tests/fixtures/signal-audit/clean-batch.json \
  --baseline reports/baseline.json \
  --fail-on-regression
```

Exit codes: `0` clean/pass, `1` violation or regression, `2` invalid input. See [docs/signal-auditor.md](docs/signal-auditor.md).

## Status

Project initialized. Expert selection and corpus collection are in progress.

## Disclaimer

This is an independent research project created for a technical hiring exercise. It is not an official 100Hires resource or marketing strategy.

## Transcript collection pipeline

The transcript pipeline is intentionally separated from source selection.

~~~bash
npm run collect:transcripts:dry
~~~

Dry-run validates the queue shape and prints the planned output paths without requiring an API key.

~~~bash
cp .env.example .env
# Add SUPADATA_API_KEY to .env
set -a
source .env
set +a

npm run collect:transcripts
~~~

The default collection mode is `native`: it requests existing video transcripts only. To allow API-generated transcripts when no native captions exist:

~~~bash
npm run collect:transcripts -- --allow-generated
~~~

Existing transcript files are not overwritten unless `--force` is passed.

## Licencia

Este proyecto se distribuye bajo la [Apache License 2.0](LICENSE). Los nombres y logotipos no están incluidos en esa licencia; ver [marcas](TRADEMARKS.md).
