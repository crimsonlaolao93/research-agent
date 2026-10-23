/**
 * LEVEL 4 — Plan-and-Execute.
 *
 * Patterns 02 and 03 decide what to do next one step at a time. That is
 * flexible, but it has two real costs on long tasks:
 *
 *   - COST: every step resends the whole history, so a 20-step task pays for
 *     its own transcript ~20 times.
 *   - DRIFT: with 15 observations in context, the model starts losing track of
 *     what it was originally asked. It wanders, or declares victory early.
 *
 * Plan-and-execute splits one agent into two roles:
 *
 *   PLANNER  — reads the task once, writes an explicit list of steps. Thinks
 *              hard, uses no tools, produces a plan as data.
 *   EXECUTOR — runs each step in its own small agent loop (pattern 02!), with
 *              only that step plus prior results in context.
 *
 * What you buy: a plan you can inspect, approve, log, or edit before anything
 * runs; cheap focused executions; and independent steps that can go in
 * parallel. What you pay: a plan written before any evidence exists. Step 1
 * may reveal that steps 2-4 were the wrong idea.
 *
 * The fix for that is the REPLAN step, which is the part most tutorials omit
 * and the part that decides whether this pattern survives contact with a real
 * task. After each step we let the model revise the remaining plan. Run with
 * `--static` to switch replanning off and watch the difference.
 *
 * YOUR CODEBASE: ../server/src/routes/research.ts is this pattern with the
 * plan *shape* fixed in code — planResearch() produces sub-questions, the
 * researchers execute them in parallel (each with its own tool loop, exactly
 * like runAgentLoop here), then synthesize + evaluate. You hardcoded the plan
 * to four phases, which is often the right trade: more predictable, cheaper,
 * easier to debug. The version below instead lets the model choose the steps.
 */
import { callModel, requireApiKey, stats } from "./llm";
import { runAgentLoop } from "./02-agent-loop";
import * as t from "./trace";

export const DEFAULT_TASK =
  "Compare the Burj Khalifa and the Eiffel Tower: find the height and " +
  "completion year of each, then work out the height ratio and the gap in " +
  "years between them.";

interface StepResult {
  step: string;
  result: string;
}

/** The PLANNER. No tools — its only output is a plan, as data. */
async function makePlan(task: string): Promise<string[]> {
  const res = await callModel({
    messages: [
      {
        role: "user",
        content: `You are a planner. Break this task into the smallest number of concrete, ordered steps that an agent with web search and a calculator can execute.

Task: ${task}

Rules:
- Each step must be independently executable and state exactly what to find or compute.
- 2 to 5 steps. Fewer is better.
- Do not include a final "report the answer" step; that is handled separately.

Respond with ONLY a JSON array of strings, no markdown fencing.`,
      },
    ],
    temperature: 0,
  });

  // Same defensive JSON parsing your planner.ts does — models fence JSON even
  // when told not to.
  const cleaned = res.text
    .trim()
    .replace(/^```json?\n?/i, "")
    .replace(/\n?```$/, "");
  try {
    const plan = JSON.parse(cleaned);
    if (Array.isArray(plan) && plan.length) return plan.map(String);
  } catch {}
  t.warn("planner did not return valid JSON — falling back to a single step");
  return [task];
}

/**
 * The REPLANNER. Given what we have learned, is the rest of the plan still
 * right? This is what buys back the adaptivity that planning gave away.
 */
async function replan(
  task: string,
  done: StepResult[],
  remaining: string[],
): Promise<{ plan: string[]; changed: boolean; reason: string }> {
  if (!remaining.length) return { plan: [], changed: false, reason: "" };

  const res = await callModel({
    messages: [
      {
        role: "user",
        content: `You are revising a plan mid-execution.

Original task: ${task}

Completed steps and their results:
${done.map((d, i) => `${i + 1}. ${d.step}\n   RESULT: ${d.result}`).join("\n")}

Remaining planned steps:
${remaining.map((s, i) => `${i + 1}. ${s}`).join("\n")}

Are the remaining steps still correct and still necessary? Drop steps already
answered by the results above, fix steps based on wrong assumptions, and add a
step only if something essential is genuinely missing.

Respond with ONLY JSON: {"plan": ["step", ...], "reason": "one short sentence"}`,
      },
    ],
    temperature: 0,
  });

  const cleaned = res.text
    .trim()
    .replace(/^```json?\n?/i, "")
    .replace(/\n?```$/, "");
  try {
    const parsed = JSON.parse(cleaned);
    const plan = Array.isArray(parsed.plan)
      ? parsed.plan.map(String)
      : remaining;
    const changed = JSON.stringify(plan) !== JSON.stringify(remaining);
    return { plan, changed, reason: String(parsed.reason ?? "") };
  } catch {
    return {
      plan: remaining,
      changed: false,
      reason: "replan output unparseable; keeping plan",
    };
  }
}

export interface PlanExecuteResult {
  answer: string;
  steps: number;
  plan: string[];
}

export async function run(
  task = DEFAULT_TASK,
  opts: { static?: boolean; verbose?: boolean } = {},
): Promise<PlanExecuteResult> {
  requireApiKey();
  stats.reset();

  // Swap in a no-op tracer when a caller (pattern 05) wants this run silent.
  const tr = opts.verbose === false ? t.quiet : t;
  const replanning = !opts.static;
  tr.banner(
    `LEVEL 4 · Plan-and-Execute${replanning ? " (with replanning)" : " (static plan)"}`,
    "Plan once as data, then execute each step in its own small loop.",
  );
  if (opts.verbose !== false) console.log(`TASK: ${task}\n`);

  // --- Phase 1: PLAN -----------------------------------------------------
  tr.step(0, "planner writes the plan (no tools, just thinking)");
  const plan = await makePlan(task);
  let remaining = [...plan];
  plan.forEach((s, i) => tr.note(`${i + 1}. ${s}`));

  // --- Phase 2: EXECUTE --------------------------------------------------
  const done: StepResult[] = [];
  let n = 0;

  while (remaining.length && n < 8) {
    const current = remaining.shift()!;
    n += 1;
    tr.step(n, `executing: ${current}`);

    // Each step gets a FRESH agent loop. Note what is in its context: this
    // step, and prior results — not the full transcript of every tool call
    // that produced them. That compression is where the savings come from.
    const context = done.length
      ? `Results of earlier steps:\n${done.map((d, i) => `${i + 1}. ${d.step}\n   ${d.result}`).join("\n")}\n\n`
      : "";

    const res = await runAgentLoop({
      task: `${context}Your current step: ${current}\n\nComplete this step and report only its result, concisely.`,
      system:
        "You execute one step of a larger plan. Do exactly this step — do not " +
        "attempt the whole task. Use tools for every lookup and calculation. " +
        "Report the result in one or two sentences.",
      maxSteps: 4,
      verbose: opts.verbose !== false,
      stepPrefix: "  \u21b3 sub-agent: ",
    });

    done.push({ step: current, result: res.answer });
    tr.observation(res.answer);

    // --- Phase 3: REPLAN ------------------------------------------------
    if (replanning && remaining.length) {
      const r = await replan(task, done, remaining);
      if (r.changed) {
        tr.warn(`plan rewritten: ${r.reason}`);
        r.plan.forEach((s, i) => tr.note(`${i + 1}. ${s}`));
        remaining = r.plan;
      } else {
        tr.note(`plan unchanged${r.reason ? ` (${r.reason})` : ""}`);
      }
    }
  }

  // --- Phase 4: SYNTHESISE ----------------------------------------------
  tr.step(n + 1, "synthesising the step results into one answer");
  const final = await callModel({
    messages: [
      {
        role: "user",
        content: `Task: ${task}

Step results:
${done.map((d, i) => `${i + 1}. ${d.step}\n   ${d.result}`).join("\n")}

Write the final answer to the task using only these results. Be specific and include the numbers.`,
      },
    ],
  });

  tr.answer(final.text);
  tr.usage(stats.snapshot());

  tr.lesson([
    "The plan is data: inspect it, log it, or require human approval before it runs.",
    "Each step runs in a fresh, small context — the cost saving on long tasks.",
    "Independent steps can be run in parallel (your researcher.ts already does this).",
    "The weakness: the plan is written before any evidence exists.",
    "Replanning after each step is what fixes that — do not skip it (try --static).",
    "Fixed-shape pipelines (plan→research→synthesise) are the pragmatic middle ground.",
  ]);

  return { answer: final.text, steps: n, plan };
}

if (require.main === module) {
  run(undefined, { static: process.argv.includes("--static") }).catch(
    console.error,
  );
}
