import { parseArgs } from "node:util";
import { buildSynthesis } from "./synthesis.js";

try {
  const { values } = parseArgs({
    options: { "as-of": { type: "string" }, input: { type: "string" } }
  });
  const asOf = values["as-of"] ?? new Date().toISOString().slice(0, 10);
  const report = buildSynthesis(process.cwd(), asOf, values.input);
  console.log(JSON.stringify(report, null, 2));
  if (report.rejected.length) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
