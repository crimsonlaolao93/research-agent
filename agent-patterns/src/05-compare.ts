/**
 * LEVEL 5 — Run the same task through all three patterns and measure.
 *
 * "Which pattern should I use" is an empirical question, and the honest answer
 * for any specific task is: run it three ways and look at the numbers. This
 * file does that — same task, same tools, same model, three control flows.
 *
 * What to look for in the table:
 *
 *   - MODEL CALLS. Plan-and-execute usually makes the most (planner +
 *     replanner + per-step loops + synthesis), yet often uses fewer INPUT
 *     tokens per call, because each sub-loop carries a small context. On short
 *     tasks that overhead is pure loss; the crossover arrives as tasks grow.
 *   - INPUT TOKENS. This is your bill. It grows with the square of the step
 *     count in patterns 02 and 03, since each turn resends the transcript.
 *   - LATENCY. Sequential-by-construction. Parallelism is the main lever, and
 *     only plan-and-execute exposes independent steps that can be parallelised.
 *   - THE ANSWERS. Check they actually agree. A cheap wrong answer is not a win.
 *
 * Run it a few times. The variance between runs of the SAME pattern is often
 * larger than the gap between patterns — which is itself the lesson. Pick for
 * the properties you need (inspectable plan? adaptivity? simplicity?), not for
 * a token count you measured once.
 */
import { stats, requireApiKey, MODEL } from "./llm";
import { usingOfflineSearch } from "./tools";
import { runAgentLoop } from "./02-agent-loop";
import { run as runReact } from "./03-react";
import { run as runPlanExecute } from "./04-plan-execute";
import * as t from "./trace";

export const DEFAULT_TASK =
  "How many times taller is the Burj Khalifa than the Eiffel Tower, " +
  "and how many years apart were they completed?";

interface Row {
  pattern: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  seconds: string;
  answer: string;
}

export async function run(task = DEFAULT_TASK) {
  requireApiKey();

  t.banner(
    "LEVEL 5 · Same task, three control flows",
    `model: ${MODEL} · search: ${usingOfflineSearch ? "offline fixtures" : "Tavily (live)"}`,
  );
  console.log(`TASK: ${task}\n`);

  const rows: Row[] = [];

  // --- agent loop --------------------------------------------------------
  console.log(t_dim("running: agent loop (02) …"));
  stats.reset();
  const loop = await runAgentLoop({ task, maxSteps: 10, verbose: false });
  rows.push(row("agent loop (02)", loop.answer));

  // --- ReAct -------------------------------------------------------------
  console.log(t_dim("running: ReAct (03) …"));
  const react = await runReact(task, { verbose: false });
  rows.push(row("ReAct (03)", react.answer));

  // --- plan & execute ----------------------------------------------------
  console.log(t_dim("running: plan-and-execute (04) …"));
  const pe = await runPlanExecute(task, { verbose: false });
  rows.push(row("plan+execute (04)", pe.answer));

  // --- table -------------------------------------------------------------
  console.log("");
  const head = ["pattern", "calls", "tok in", "tok out", "secs"];
  const widths = [20, 6, 8, 8, 6];
  console.log(head.map((h, i) => h.padEnd(widths[i])).join(" "));
  console.log(widths.map((w) => "─".repeat(w)).join(" "));
  for (const r of rows) {
    console.log(
      [
        r.pattern.padEnd(widths[0]),
        String(r.calls).padEnd(widths[1]),
        String(r.inputTokens).padEnd(widths[2]),
        String(r.outputTokens).padEnd(widths[3]),
        r.seconds.padEnd(widths[4]),
      ].join(" "),
    );
  }

  console.log("\nanswers:");
  for (const r of rows) {
    console.log(`\n  ${r.pattern}\n  ${t.truncate(r.answer.replace(/\n/g, "\n  "), 500)}`);
  }

  t.lesson([
    "There is no universally best pattern — there are different cost curves.",
    "Single call: cheapest, zero adaptivity. Use it whenever it suffices.",
    "Agent loop: the default. Simple, adaptive, cost grows fast with steps.",
    "ReAct: the loop without a tool-calling API. Same shape, you own the parser.",
    "Plan+execute: overhead on short tasks, wins on long ones; plan is inspectable.",
    "Measure your own task. Run-to-run variance is often bigger than the gap.",
  ]);

  function row(pattern: string, answer: string): Row {
    const s = stats.snapshot();
    stats.reset();
    return {
      pattern,
      calls: s.calls,
      inputTokens: s.inputTokens,
      outputTokens: s.outputTokens,
      seconds: (s.ms / 1000).toFixed(1),
      answer: answer.trim(),
    };
  }
}

function t_dim(s: string) {
  return `\x1b[2m${s}\x1b[0m`;
}

if (require.main === module) run().catch(console.error);
