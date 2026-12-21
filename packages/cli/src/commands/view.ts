import { readFileSync, writeFileSync } from "node:fs";
import { parseTrace } from "@arinbalyan/groundhog-protocol";
import { renderTraceHtml, summarizeTrace } from "@arinbalyan/groundhog-viewer";
import { parseArgs, stringFlag, UsageError } from "../util";

export function viewCommand(args: string[]): number {
  const parsed = parseArgs(args);
  const file = parsed.positional[0];
  if (!file) throw new UsageError("view requires a trace file");
  const trace = parseTrace(readFileSync(file, "utf8"));
  for (const line of summarizeTrace(trace)) console.log(line);
  const out = stringFlag(parsed.flags, "out") ?? `${file.replace(/\.jsonl$/, "")}.html`;
  writeFileSync(out, renderTraceHtml(trace), "utf8");
  console.log(`viewer: ${out}`);
  return 0;
}
