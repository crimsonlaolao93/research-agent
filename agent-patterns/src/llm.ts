/**
 * The ONLY place in this project that talks to a model.
 *
 * The single most important thing to understand about this file: the API is
 * stateless. It is a pure function. You hand it an array of messages, it hands
 * back one more message. It remembers nothing between calls.
 *
 * That means the model cannot "do" anything. It cannot search the web, run
 * code, or take a second step. All it can do is emit text — including text
 * that *asks* for something to be done.
 *
 * Everything we call an "agent" is the code around this function: the loop
 * that calls it repeatedly, the array it appends to, and the dispatcher that
 * honours its requests. The rest of this project is that code, built up one
 * layer at a time.
 */
import OpenAI from "openai";
import "./env"; // side effect: load .env before we read process.env

export const MODEL = process.env.AGENT_MODEL ?? "deepseek-chat";

const client = new OpenAI({
  apiKey: process.env.DEEPSEEK_API_KEY,
  baseURL: "https://api.deepseek.com",
});

export type Message = OpenAI.ChatCompletionMessageParam;
export type Tool = OpenAI.ChatCompletionTool;
/** The SDK's tool-call union also covers custom tools; we only use functions. */
export type ToolCall = OpenAI.ChatCompletionMessageFunctionToolCall;

/** Per-run accounting, so patterns can be compared on cost, not just vibes. */
export const stats = {
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  ms: 0,
  reset() {
    this.calls = 0;
    this.inputTokens = 0;
    this.outputTokens = 0;
    this.ms = 0;
  },
  snapshot() {
    const { calls, inputTokens, outputTokens, ms } = this;
    return { calls, inputTokens, outputTokens, ms };
  },
};

export interface CallOptions {
  messages: Message[];
  tools?: Tool[];
  maxTokens?: number;
  /** Stop sequences — ReAct needs these to hand control back mid-thought. */
  stop?: string[];
  temperature?: number;
}

/** One model call. One. No loop, no memory, no tools executed. */
export async function callModel(opts: CallOptions) {
  const start = Date.now();
  const response = await client.chat.completions.create({
    model: MODEL,
    max_tokens: opts.maxTokens ?? 2048,
    temperature: opts.temperature,
    messages: opts.messages,
    stop: opts.stop,
    // Passing `tools` does NOT give the model the ability to use them. It only
    // teaches it the shape of a request it may emit. Executing is on us.
    ...(opts.tools ? { tools: opts.tools } : {}),
  });

  stats.calls += 1;
  stats.inputTokens += response.usage?.prompt_tokens ?? 0;
  stats.outputTokens += response.usage?.completion_tokens ?? 0;
  stats.ms += Date.now() - start;

  const choice = response.choices[0];
  return {
    message: choice.message,
    text: choice.message.content ?? "",
    toolCalls: (choice.message.tool_calls ?? []).filter(
      (c): c is ToolCall => c.type === "function",
    ),
    finishReason: choice.finish_reason,
  };
}

export function requireApiKey() {
  if (!process.env.DEEPSEEK_API_KEY) {
    console.error(
      "DEEPSEEK_API_KEY is not set. Add it to the repo's .env (same key the server uses).",
    );
    process.exit(1);
  }
}
