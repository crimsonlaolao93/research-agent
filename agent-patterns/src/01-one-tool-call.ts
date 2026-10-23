/**
 * LEVEL 1 — Tools, but still no loop. The step most people skip.
 *
 * This is worth writing by hand once, because it shows exactly where the
 * magic isn't. "Function calling" does not let the model call functions.
 * What actually happens is a four-beat exchange:
 *
 *   1. We send the task + a description of the available tools.
 *   2. The model replies "I would like calculator({expression: ...})".
 *      That reply is just structured text. Nothing has run.
 *   3. OUR code runs the function and sends the result back as a `tool` message.
 *   4. The model answers using that result.
 *
 * Step 3 is the whole trick, and it is ours, not the model's. The API is still
 * stateless — we resend the entire conversation each time.
 *
 * The limit: this file handles exactly one round of tool use because it is
 * written as a straight line. Our default task needs three facts (two lookups
 * and a calculation), so the model will ask for more and there will be nobody
 * home. Watch for the warning at the bottom.
 */
import { callModel, requireApiKey, stats, type Message } from "./llm";
import { runTool, toolSchemas } from "./tools";
import * as t from "./trace";

export const DEFAULT_TASK =
  "How many times taller is the Burj Khalifa than the Eiffel Tower? " +
  "Answer with one number to two decimal places.";

export async function run(task = DEFAULT_TASK) {
  requireApiKey();
  stats.reset();

  t.banner(
    "LEVEL 1 · One tool call, hand-rolled",
    "Tools are offered, one round is served, then the straight line ends.",
  );
  console.log(`TASK: ${task}\n`);

  // The conversation is a plain array. WE own it. This array is the agent's
  // entire memory — there is no server-side session.
  const messages: Message[] = [{ role: "user", content: task }];

  // --- Beat 1: ask, with tools on the table ------------------------------
  t.step(1, "model decides what it needs");
  const first = await callModel({ messages, tools: toolSchemas() });
  messages.push(first.message as Message);

  t.thought(first.text);
  t.note(`finish_reason: ${first.finishReason}`);

  if (!first.toolCalls.length) {
    t.warn("model answered without using a tool");
    t.answer(first.text);
    return;
  }

  // --- Beat 2: WE execute. This is the part people think is automatic. ---
  t.step(2, "our code executes the requested tool(s)");
  for (const call of first.toolCalls) {
    t.action(call.function.name, JSON.parse(call.function.arguments || "{}"));
    const { output } = await runTool(
      call.function.name,
      call.function.arguments,
    );
    t.observation(output);

    // The result goes back as a message tagged with the id the model used.
    // Pairing tool_call_id correctly is mandatory: every tool_call in the
    // assistant message needs exactly one matching `tool` message, or the
    // next request is rejected.
    messages.push({
      role: "tool",
      tool_call_id: call.id,
      content: output,
    });
  }

  // --- Beat 3: send everything back and get the answer -------------------
  t.step(3, "model answers with the tool result in context");
  const second = await callModel({ messages, tools: toolSchemas() });

  t.usage(stats.snapshot());

  // --- The limit, made visible ------------------------------------------
  if (second.toolCalls.length) {
    t.warn(
      `the model asked for ${second.toolCalls.length} MORE tool call(s): ` +
        second.toolCalls.map((c) => c.function.name).join(", "),
    );
    t.warn(
      "there is no loop here, so that request is dropped and the task is left unfinished",
    );
    console.log(
      `\npartial text: ${second.text || "(none — it only asked for tools)"}\n`,
    );
  } else {
    t.answer(second.text);
  }

  t.lesson([
    "'Function calling' = the model emits a structured request; your code runs it.",
    "The message array is the agent's only memory, and you own it.",
    "Each tool_call needs a matching `tool` message with the same tool_call_id.",
    "One hardcoded round only solves one-step tasks. Real tasks need N steps,",
    "and N is not known in advance — which is precisely why you need a loop.",
  ]);
}

if (require.main === module) run().catch(console.error);
