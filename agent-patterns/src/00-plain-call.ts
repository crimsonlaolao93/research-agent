/**
 * LEVEL 0 — A plain API call. This is not an agent.
 *
 * One request, one response, done. This is what most "AI features" are, and
 * for a huge number of jobs it is the correct choice: summarise this, classify
 * that, rewrite this paragraph. Reaching for an agent loop when a single call
 * would do is the most common over-engineering mistake in the field.
 *
 * But watch what it cannot do:
 *   1. It cannot look anything up. Every fact comes from frozen weights.
 *   2. It cannot check its own arithmetic.
 *   3. It cannot know the date, your filesystem, or anything after training.
 *   4. It cannot take a second step based on what it learned in the first.
 *
 * The run below asks for the date on purpose, then we diff the answer against
 * the real one. That gap is the entire motivation for everything that follows.
 */
import { callModel, requireApiKey, stats } from "./llm";
import { runTool } from "./tools";
import * as t from "./trace";

export const DEFAULT_TASK =
  "How many times taller is the Burj Khalifa than the Eiffel Tower? " +
  "Also, how many years apart were the two completed? " +
  "Finally, state today's date.";

export async function run(task = DEFAULT_TASK) {
  requireApiKey();
  stats.reset();

  t.banner(
    "LEVEL 0 · Plain API call",
    "No tools. No loop. No memory. A pure function from text to text.",
  );
  console.log(`TASK: ${task}\n`);

  // This is the whole program. Everything else in this project is scaffolding
  // built around exactly this call.
  const { text } = await callModel({
    messages: [{ role: "user", content: task }],
  });

  t.answer(text);
  t.usage(stats.snapshot());

  // Now check the one claim we can verify for free.
  const { output: realDate } = await runTool("today", {});
  const claimed = text.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  t.note(`actual date (from a tool): ${realDate}`);
  if (claimed && claimed !== realDate) {
    t.warn(
      `the model claimed ${claimed} — confidently wrong, with no way to find out`,
    );
  } else if (!claimed) {
    t.warn("the model could not give a date, or hedged — it has no clock");
  }

  t.lesson([
    "A single call is the right tool when the answer is already inside the model.",
    "It has no way to verify, look up, calculate, or act — only to assert.",
    "Worse: it cannot tell the difference between knowing and guessing.",
    "Next: give it a tool, and see what still doesn't work (pattern 01).",
  ]);
}

if (require.main === module) run().catch(console.error);
