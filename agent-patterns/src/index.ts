/**
 * CLI entry point.
 *
 *   npx tsx agent-patterns/src/index.ts            # list the patterns
 *   npx tsx agent-patterns/src/index.ts 02         # run one, with its default task
 *   npx tsx agent-patterns/src/index.ts 02 "..."   # run one with your own task
 *   npx tsx agent-patterns/src/index.ts all        # walk the whole ladder
 *
 * Read the files in order — each one is written to be read top to bottom, and
 * each explains what the previous one could not do.
 */
import { MODEL } from "./llm";
import { usingOfflineSearch } from "./tools";

const PATTERNS: Record<
  string,
  { title: string; file: string; blurb: string; load: () => Promise<{ run: (task?: string) => Promise<unknown> }> }
> = {
  "00": {
    title: "plain API call",
    file: "00-plain-call.ts",
    blurb: "not an agent: one request, one response, no tools",
    load: () => import("./00-plain-call"),
  },
  "01": {
    title: "one tool call",
    file: "01-one-tool-call.ts",
    blurb: "tools without a loop — shows who actually runs the function",
    load: () => import("./01-one-tool-call"),
  },
  "02": {
    title: "the agent loop",
    file: "02-agent-loop.ts",
    blurb: "state + action + termination. THE pattern. Start here.",
    load: () => import("./02-agent-loop"),
  },
  "03": {
    title: "ReAct",
    file: "03-react.ts",
    blurb: "Thought/Action/Observation parsed from text — the loop pre-API",
    load: () => import("./03-react"),
  },
  "04": {
    title: "plan & execute",
    file: "04-plan-execute.ts",
    blurb: "plan as data, execute each step in its own loop, replan as you learn",
    load: () => import("./04-plan-execute"),
  },
  "05": {
    title: "compare",
    file: "05-compare.ts",
    blurb: "same task through 02/03/04, with calls, tokens and latency",
    load: () => import("./05-compare"),
  },
};

async function main() {
  const [key, task] = process.argv.slice(2);

  if (!key || key === "list" || key === "--help" || key === "-h") {
    console.log("\n  Agent patterns, from a bare API call up to plan-and-execute.\n");
    for (const [k, p] of Object.entries(PATTERNS)) {
      console.log(`  ${k}  ${p.title.padEnd(16)} ${p.blurb}`);
      console.log(`      ${"".padEnd(16)} \x1b[2msrc/${p.file}\x1b[0m`);
    }
    console.log(`\n  usage: npx tsx agent-patterns/src/index.ts <00|01|02|03|04|05|all> ["your task"]`);
    console.log(`  model: ${MODEL} · search: ${usingOfflineSearch ? "offline fixtures (set TAVILY_API_KEY for live)" : "Tavily (live)"}\n`);
    return;
  }

  if (key === "all") {
    for (const [k, p] of Object.entries(PATTERNS)) {
      if (k === "05") continue; // the comparison re-runs everything; opt in separately
      const mod = await p.load();
      await mod.run(task);
    }
    return;
  }

  const pattern = PATTERNS[key];
  if (!pattern) {
    console.error(`unknown pattern "${key}". Run with no arguments to list them.`);
    process.exit(1);
  }

  const mod = await pattern.load();
  await mod.run(task);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
