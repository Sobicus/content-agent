#!/usr/bin/env node
import { buildProgram } from "./cli/program.js";
import { CliGateway } from "./review/cliGateway.js";

const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

const program = buildProgram({
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  ...(interactive ? { gateway: () => new CliGateway() } : {}),
});

program.parseAsync(process.argv).catch((error: unknown) => {
  process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
