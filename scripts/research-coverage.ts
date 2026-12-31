import { parseArgs } from "node:util";
import { buildCoverage } from "./coverage.js";

try {
  const { values } = parseArgs({ options: { "as-of": { type: "string" } } });
  const asOf = values["as-of"] ?? new Date().toISOString().slice(0, 10);
  console.log(JSON.stringify(buildCoverage(process.cwd(), asOf), null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
