/**
 * LEVEL 2 — THE AGENT LOOP. This is the thing.
 *
 * If you only read one file in this project, read this one. The difference
 * between "calling an LLM" and "building an agent" is the `while` loop below.
 * That is genuinely it. Everything else — ReAct, plan-and-execute, multi-agent
 * swarms, the whole vocabulary — is a variation on how you structure what
 * happens inside or around this loop.
 *
 * The loop has exactly three moving parts:
 *
 *   1. STATE       — the `messages` array we keep appending to. The API is
 *                    stateless, so the loop's memory is a local variable.
 *   2. ACTION      — the model emits tool calls; our code runs them and feeds
 *                    the results back in as new messages.
 *   3. TERMINATION — we stop when the model stops asking for tools. The model
 *                    decides when it is done, which is what makes this
 *                    "agentic" rather than a fixed pipeline.
 *
 * Part 3 is the one that bites. A model that decides when to stop can also
 * decide *not* to, so a production loop needs guards it cannot talk its way
 * past: a step ceiling, a token budget, and a way out of repeated calls.
 * Those guards are marked GUARD below — they are not optional garnish, they
 * are the difference between a demo and something you can leave running.
 */
import {
  callModel,
  requireApiKey,
  stats,
  type Message,
  type Tool,
} from "./llm";
import { runTool, toolSchemas } from "./tools";
import * as t from "./trace";

export const DEFAULT_TASK =
  "How many times taller is the Burj Khalifa than the Eiffel Tower, " +
  "and how many years apart were they completed? Show the numbers you used.";

export interface LoopOptions {
  task: string;
  system?: string;
  tools?: Tool[];
  /** GUARD: hard ceiling on iterations. Never run an unbounded loop. */
  maxSteps?: number;
  /** GUARD: stop if the conversation grows past this many input tokens. */
  maxInputTokens?: number;
  /** Narrate to the console. Pattern 04 turns this off for sub-agents. */
  verbose?: boolean;
  /** Seeded conversation, for callers that want to supply their own context. */
  messages?: Message[];
  /** Prefix for traced step labels, so nested loops (pattern 04) stay legible. */
  stepPrefix?: string;
}

export interface LoopResult {
  answer: string;
  steps: number;
  toolCalls: number;
  messages: Message[];
  stoppedBecause: "model_finished" | "step_limit" | "token_limit";
}

/**
 * Run a task to completion. The model drives; we adjudicate.
 */
export async function runAgentLoop(opts: LoopOptions): Promise<LoopResult> {
  const {
    task,
    system,
    tools = toolSchemas(),
    maxSteps = 10,
    maxInputTokens = 100_000,
    verbose = true,
    stepPrefix = "",
  } = opts;

  // STATE. The agent's whole mind is this array.
  const messages: Message[] = opts.messages ?? [
    ...(system ? [{ role: "system" as const, content: system }] : []),
    { role: "user" as const, content: task },
  ];

  let steps = 0;
  let toolCalls = 0;
  const seen = new Map<string, number>(); // GUARD: loop-trap detection
  let stoppedBecause: LoopResult["stoppedBecause"] = "model_finished";

  while (true) {
    // GUARD: step ceiling. Without this, a confused model bills you forever.
    if (steps >= maxSteps) {
      stoppedBecause = "step_limit";
      if (verbose)
        t.warn(`hit step limit (${maxSteps}) — forcing a final answer`);
      break;
    }
    // GUARD: context budget. Each turn resends everything, so cost grows
    // quadratically with step count. This is the #1 surprise on the first bill.
    if (stats.inputTokens > maxInputTokens) {
      stoppedBecause = "token_limit";
      if (verbose)
        t.warn(`hit token budget (${maxInputTokens}) — forcing a final answer`);
      break;
    }

    steps += 1;
    if (verbose)
      t.step(steps, `${stepPrefix}calling model with full history + tools`);

    const res = await callModel({ messages, tools });

    // Push the model's turn verbatim, tool_calls included. If you drop or
    // reshape this message, the tool results you send next will not line up
    // with anything and the API will reject the request.
    messages.push(res.message as Message);

    // TERMINATION: no tool calls means the model considers itself done.
    if (!res.toolCalls.length) {
      if (verbose) {
        t.note("no tool calls — model is finished");
        t.usage(stats.snapshot());
      }
      return {
        answer: res.text,
        steps,
        toolCalls,
        messages,
        stoppedBecause: "model_finished",
      };
    }

    // The model's prose alongside a tool call is its reasoning. In this
    // pattern the "thought" of ReAct still exists — it just rides along as
    // ordinary content instead of being a format we have to parse.
    if (verbose) t.thought(res.text);

    // ACTION. Note the loop over toolCalls: modern models batch independent
    // calls into one turn. Running them concurrently is free latency savings,
    // and the API requires a reply for every single one.
    const results = await Promise.all(
      res.toolCalls.map(async (call) => {
        const name = call.function.name;
        const args = call.function.arguments;
        toolCalls += 1;

        if (verbose) {
          let parsed: unknown = args;
          try {
            parsed = JSON.parse(args || "{}");
          } catch {}
          t.action(name, parsed);
        }

        // GUARD: loop-trap detection. Identical call, identical args, over and
        // over, is the classic failure. Telling the model plainly beats
        // silently letting it spin.
        const key = `${name}:${args}`;
        const count = (seen.get(key) ?? 0) + 1;
        seen.set(key, count);
        if (count > 2) {
          const warning =
            `You have already called ${name} with these exact arguments ${count - 1} times ` +
            `and received the same result. Do not call it again — either use a different ` +
            `approach, or answer with what you have and state what is missing.`;
          if (verbose) t.warn(`repeat call #${count} to ${name} — intervening`);
          return { call, output: warning };
        }

        // Errors come back as text, not exceptions (see tools.ts). The model
        // reads the error and adapts, which is what recovery actually looks like.
        const { ok, output } = await runTool(name, args);
        if (verbose) (ok ? t.observation : t.warn)(output);
        return { call, output };
      }),
    );

    for (const { call, output } of results) {
      messages.push({ role: "tool", tool_call_id: call.id, content: output });
    }
  }

  // We broke out on a guard, so the model never got to answer. Ask once more
  // with tools withheld: it must produce prose because it has no other option.
  // A budget-exhausted agent should still hand back its best partial answer.
  const final = await callModel({
    messages: [
      ...messages,
      {
        role: "user",
        content:
          "You are out of budget for tool calls. Answer now using only what " +
          "you have already gathered, and state clearly what you could not determine.",
      },
    ],
  });

  if (verbose) t.usage(stats.snapshot());
  return { answer: final.text, steps, toolCalls, messages, stoppedBecause };
}

export async function run(task = DEFAULT_TASK) {
  requireApiKey();
  stats.reset();

  t.banner(
    "LEVEL 2 · The agent loop",
    "while (model wants a tool) { run it; append result } — this is an agent.",
  );
  console.log(`TASK: ${task}\n`);

  const result = await runAgentLoop({ task, maxSteps: 10 });

  t.answer(result.answer);
  t.note(
    `${result.steps} loop iterations · ${result.toolCalls} tool calls · stopped: ${result.stoppedBecause}`,
  );

  t.lesson([
    "The loop is the agent. State + action + termination, ~40 lines of real code.",
    "The model chose how many steps to take — you did not hardcode the path.",
    "Guards are load-bearing: step ceiling, token budget, repeat-call breaker.",
    "Tool errors are returned as observations so the model can recover, not crash.",
    "Cost grows faster than step count: every turn resends the whole history.",
    "Next: pattern 03 shows how this was done BEFORE tool-calling APIs existed.",
  ]);
}

if (require.main === module) run().catch(console.error);
