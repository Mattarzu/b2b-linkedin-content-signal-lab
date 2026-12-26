# B2B Content Signal Auditor

Offline CLI for recorded B2B LinkedIn post and signal batches. The auditor never calls LinkedIn or any other network API.

## What it checks

- Schema conformance for signal batches and LinkedIn capture queues
- Exact and near-duplicate content fingerprints
- Ungrounded numeric or metric claims that lack cited source IDs
- Spam and hype-pattern flags
- PII and secret leakage
- Unsafe symlink and path-traversal inputs (`O_NOFOLLOW` plus canonical root checks)

## CLI

```bash
npm run audit:signals -- --input tests/fixtures/signal-audit/clean-batch.json
```

```bash
npm run audit:signals -- \
  --input tests/fixtures/signal-audit/ungrounded-claims.json \
  --format markdown
```

```bash
npm run audit:signals -- \
  --input tests/fixtures/signal-audit/clean-batch.json \
  --format html
```

`--output <file>` writes the report to disk. The output path must stay inside `--root` (the current working directory by default) and the parent directory must already exist.

Baseline regression:

```bash
npm run audit:signals -- --input tests/fixtures/signal-audit/clean-batch.json --output reports/baseline.json

npm run audit:signals -- \
  --input tests/fixtures/signal-audit/ungrounded-claims.json \
  --baseline reports/baseline.json \
  --fail-on-regression
```

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Clean batch, or baseline comparison with no regression when `--fail-on-regression` is set |
| `1` | Compliance, grounding, schema, or quality violation; or a baseline regression with `--fail-on-regression` |
| `2` | Invalid input, unreadable file, symlink, or path traversal |

## Reports

`--format` accepts `json`, `markdown`, and `html`. JSON reports include a canonical SHA-256 digest. HTML reports are self-contained, use inline CSS only, and escape recorded content.

## Tests

```bash
npm test
```
