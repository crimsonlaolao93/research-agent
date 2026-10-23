/**
 * LEVEL 3 — ReAct (Reason + Act), the original 2022 formulation.
 *
 * ReAct (Yao et al., "ReAct: Synergizing Reasoning and Acting in Language
 * Models") predates tool-calling APIs. There was no `tools` parameter, no
 * structured tool_call object — only text in, text out. So the trick was to
 * invent a format, describe it in the prompt, and parse the model's output:
 *
 *     Thought: I need the Eiffel Tower's height.
 *     Action: web_search
 *     Action Input: {"query": "Eiffel Tower height metres"}
 *     Observation: <we paste the tool result here>
 *     Thought: Now I need ...
 *     ...
 *     Final Answer: ...
 *
 * The loop is IDENTICAL to pattern 02. Same three parts: state, action,
 * termination. Only the channel changed — prose we regex instead of JSON the
 * API parses for us. Two details are what make it work at all:
 *
 *   - `stop: ["Observation:"]` — we cut generation off the moment the model
 *     tries to write the observation itself. Without this it cheerfully
 *     hallucinates the tool's output and reasons onward from fiction. This is
 *     the single most important line in the file.
 *   - A text scratchpad as state, instead of a structured message array.
 *
 * Why learn it when native tool calling exists?
 *   - It still works on any model that only emits text (small local models,
 *     older endpoints, anything behind a plain completion API).
 *   - It makes the reasoning a first-class, inspectable artifact.
 *   - The named failure modes you will hit in production — the model inventing
 *     observations, drifting out of format, looping — are all visible here in
 *     a way the tidy native API hides from you.
 *
 * Why not use it by default: you are now a parser author, and the model's
 * formatting discipline is your uptime.
 */
import { callModel, requireApiKey, stats } from "./llm";
import { runTool, toolDocs } from "./tools";
import * as t from "./trace";

export const DEFAULT_TASK =
  "How many times taller is the Burj Khalifa than the Eiffel Tower, " +
  "and how many years apart were they completed?";

const SYSTEM = `You are a reasoning agent that solves tasks by thinking step by step and using tools.

You have access to these tools:
${toolDocs()}

Always respond in EXACTLY this format, one cycle at a time:

Thought: <your reasoning about what to do next>
Action: <the tool name, exactly as listed above>
Action Input: <a single-line JSON object of arguments>

Then STOP and wait. The user will reply with a line starting "Observation:".
Never write an Observation yourself — you cannot know a tool's result before it runs.

When you have everything you need, respond with exactly:

Thought: <why you are now done>
Final Answer: <your complete answer>

Rules:
- One Action per response. Never more.
- Action Input must be valid JSON on a single line.
- Use the calculator for every arithmetic step, however simple.`;

interface Parsed {
  thought: string;
  action?: string;
  actionInput?: string;
  finalAnswer?: string;
}

/**
 * The parser. In a tool-calling API this entire function is replaced by the
 * provider returning an object. Everything here is a liability you are taking
 * on — and in 2022 there was no alternative.
 */
function parse(text: string): Parsed {
  const thought =
    text
      .match(/Thought:\s*([\s\S]*?)(?=\n\s*(?:Action|Final Answer):|$)/i)?.[1]
      ?.trim() ?? "";

  const finalAnswer = text.match(/Final Answer:\s*([\s\S]*)/i)?.[1]?.trim();
  if (finalAnswer) return { thought, finalAnswer };

  const action = text.match(/Action:\s*([a-zA-Z0-9_]+)/)?.[1]?.trim();
  // Tolerate ```json fences and trailing prose — models produce both.
  const rawInput = text
    .match(
      /Action Input:\s*([\s\S]*?)(?=\n\s*(?:Thought|Action|Observation):|$)/i,
    )?.[1]
    ?.trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");

  return { thought, action, actionInput: rawInput };
}

export interface ReactResult {
  answer: string;
  steps: number;
}

export async function run(
  task = DEFAULT_TASK,
  opts: { verbose?: boolean } = {},
): Promise<ReactResult> {
  const v = opts.verbose !== false;
  requireApiKey();
  stats.reset();

  if (v) {
    t.banner(
      "LEVEL 3 \u00b7 ReAct (prompted Thought/Action/Observation)",
      "The same loop as pattern 02, but the protocol lives in the prompt.",
    );
    console.log(`TASK: ${task}\n`);
  }

  // STATE \u2014 here it is a transcript we keep appending to as a string, which
  // is how the original paper did it.
  let scratchpad = "";
  const maxSteps = 10;
  let parseFailures = 0;

  for (let step = 1; step <= maxSteps; step++) {
    if (v) t.step(step, "model writes one Thought/Action cycle");

    const res = await callModel({
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: `Task: ${task}\n\n${scratchpad}` },
      ],
      // THE critical parameter: hand control back before it invents a result.
      stop: ["Observation:"],
      temperature: 0,
    });

    const parsed = parse(res.text);
    if (v) t.thought(parsed.thought);

    // TERMINATION \u2014 a magic string. If the model phrases it differently, the
    // loop does not notice it is done. Fragility, by construction.
    if (parsed.finalAnswer) {
      if (v) {
        t.answer(parsed.finalAnswer);
        t.usage(stats.snapshot());
        t.lesson([
          "ReAct = the same loop, with the tool protocol expressed in the prompt.",
          "`stop: ['Observation:']` is mandatory \u2014 otherwise it hallucinates results.",
          "You own the parser, the format discipline, and the termination string.",
          "Native tool calling is this pattern, absorbed into the API and made typed.",
          "Reach for ReAct when a model has no tool-calling API, or when you want",
          "the reasoning trace itself to be a visible, loggable artifact.",
        ]);
      }
      return { answer: parsed.finalAnswer, steps: step };
    }

    if (!parsed.action) {
      // Format drift. A real ReAct agent spends real tokens on this.
      parseFailures += 1;
      if (v) {
        t.warn(`could not parse an Action (failure ${parseFailures}/3)`);
        t.note(`raw output: ${t.truncate(res.text, 200)}`);
      }
      if (parseFailures >= 3) {
        if (v) t.warn("giving up \u2014 the model never recovered the format");
        return {
          answer: "(failed: the model never produced a parseable Action)",
          steps: step,
        };
      }
      scratchpad +=
        `${res.text}\nObservation: Your last response did not follow the required format. ` +
        `Reply with exactly "Action:" and "Action Input:" lines, or "Final Answer:".\n`;
      continue;
    }

    if (v) {
      // Display-only: show the parsed object rather than the escaped string.
      let shown: unknown = parsed.actionInput ?? "{}";
      try {
        shown = JSON.parse(parsed.actionInput ?? "{}");
      } catch {}
      t.action(parsed.action, shown);
    }
    const { ok, output } = await runTool(
      parsed.action,
      parsed.actionInput ?? "{}",
    );
    if (v) (ok ? t.observation : t.warn)(output);

    // Append this full cycle to the transcript. Next turn the model re-reads
    // all of it \u2014 same quadratic cost as pattern 02, just as a string.
    scratchpad += `Thought: ${parsed.thought}\nAction: ${parsed.action}\nAction Input: ${parsed.actionInput}\nObservation: ${output}\n\n`;
  }

  if (v) {
    t.warn(`no Final Answer within ${maxSteps} steps`);
    t.usage(stats.snapshot());
  }
  return {
    answer: "(failed: no Final Answer within the step limit)",
    steps: maxSteps,
  };
}

if (require.main === module) run().catch(console.error);
