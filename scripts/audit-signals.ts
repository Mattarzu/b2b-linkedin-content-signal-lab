import { runCli } from "./signal-audit/cli.js";

const exitCode = runCli(process.argv.slice(2));
process.exitCode = exitCode;
