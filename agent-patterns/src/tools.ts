/**
 * One tool registry, exposed two different ways.
 *
 * A "tool" is nothing exotic — it is a normal function plus a description of
 * itself that is good enough for a model to pick it and fill in its arguments.
 *
 * The two exports at the bottom are the whole point of this file:
 *
 *   toolSchemas()  → JSON Schema, for the model's native tool-calling API.
 *                    The model emits a structured, parsed tool_call. (patterns 01, 02, 04)
 *   toolDocs()     → plain English, pasted into the prompt.
 *                    The model emits text we have to parse ourselves. (pattern 03, ReAct)
 *
 * Same functions, same descriptions. Only the channel differs — and that
 * difference is most of what separates "ReAct" from a modern tool-use loop.
 */
import "./env"; // side effect: load .env before OFFLINE is computed below
import type { Tool } from "./llm";

export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  parameters: Record<string, unknown>;
  /** A worked example, used only by the text-prompted ReAct variant. */
  example: string;
  run(args: any): Promise<string>;
}

/* ------------------------------------------------------------------ */
/* calculator                                                          */
/* ------------------------------------------------------------------ */

const calculator: ToolDef = {
  name: "calculator",
  description:
    "Evaluate a arithmetic expression and return the numeric result. " +
    "Supports + - * / ** ( ) and decimals. Use this for ALL arithmetic — " +
    "never do multi-digit maths in your head.",
  parameters: {
    type: "object",
    properties: {
      expression: {
        type: "string",
        description: "An arithmetic expression, e.g. '(2026 - 1889) * 365.25'",
      },
    },
    required: ["expression"],
  },
  example: `{"expression": "330 / 1.6093"}`,
  async run({ expression }: { expression: string }) {
    if (typeof expression !== "string" || !expression.trim()) {
      throw new Error("expression must be a non-empty string");
    }
    // Character allowlist. Enough for a demo; not a sandbox. Never hand an
    // untrusted string to Function() in anything you ship.
    if (!/^[0-9+\-*/().,eE%\s]+$/.test(expression)) {
      throw new Error(
        `expression contains unsupported characters: ${expression}`,
      );
    }
    const value = Function(`"use strict"; return (${expression})`)();
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`expression did not evaluate to a finite number`);
    }
    return String(value);
  },
};

/* ------------------------------------------------------------------ */
/* today                                                               */
/* ------------------------------------------------------------------ */

const today: ToolDef = {
  name: "today",
  description:
    "Return today's date in ISO format. The model's training data has a " +
    "cutoff, so it cannot know the current date without asking.",
  parameters: { type: "object", properties: {} },
  example: `{}`,
  async run() {
    return new Date().toISOString().slice(0, 10);
  },
};

/* ------------------------------------------------------------------ */
/* web_search — real (Tavily) when a key is present, fixtures otherwise */
/* ------------------------------------------------------------------ */

/** A tiny offline corpus so every demo runs with no network and no keys. */
const FIXTURES: { match: RegExp; text: string }[] = [
  {
    match: /eiffel/i,
    text:
      "The Eiffel Tower is a wrought-iron lattice tower in Paris, France. " +
      "It stands 330 metres (1,083 ft) tall including antennas, and was " +
      "completed in 1889 for the World's Fair. It was the tallest man-made " +
      "structure in the world until 1930.",
  },
  {
    match: /burj|khalifa/i,
    text:
      "The Burj Khalifa in Dubai is 828 metres (2,717 ft) tall and opened in " +
      "2010. It is the tallest structure in the world.",
  },
  {
    match: /speed of light/i,
    text:
      "The speed of light in vacuum is exactly 299,792,458 metres per second.",
  },
  {
    match: /mariana|deepest/i,
    text:
      "The Mariana Trench reaches a maximum known depth of about 10,935 " +
      "metres (35,876 ft) at the Challenger Deep.",
  },
  {
    match: /everest/i,
    text:
      "Mount Everest's summit is 8,849 metres (29,032 ft) above sea level, " +
      "per the 2020 joint China-Nepal survey.",
  },
];

const OFFLINE = process.env.OFFLINE === "1" || !process.env.TAVILY_API_KEY;

const webSearch: ToolDef = {
  name: "web_search",
  description:
    "Search the web for current or factual information. Returns short text " +
    "snippets from the top results. Prefer one focused query per call.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "The search query" },
    },
    required: ["query"],
  },
  example: `{"query": "height of the Eiffel Tower in metres"}`,
  async run({ query }: { query: string }) {
    if (typeof query !== "string" || !query.trim()) {
      throw new Error("query must be a non-empty string");
    }

    if (OFFLINE) {
      const hits = FIXTURES.filter((f) => f.match.test(query));
      if (!hits.length) {
        return `No results found for "${query}". (Offline fixture corpus — set TAVILY_API_KEY for real search.)`;
      }
      return hits.map((h) => h.text).join("\n\n");
    }

    const { tavily } = await import("@tavily/core");
    const res = await tavily({ apiKey: process.env.TAVILY_API_KEY! }).search(
      query,
      { maxResults: 3, searchDepth: "basic", includeAnswer: true },
    );
    return [
      res.answer ? `Summary: ${res.answer}` : "",
      ...res.results.map((r: any) => `[${r.title}] ${r.content}`),
    ]
      .filter(Boolean)
      .join("\n\n");
  },
};

/* ------------------------------------------------------------------ */
/* registry                                                            */
/* ------------------------------------------------------------------ */

export const TOOLS: ToolDef[] = [calculator, today, webSearch];

export const usingOfflineSearch = OFFLINE;

/** For the native tool-calling API: machine-readable schemas. */
export function toolSchemas(): Tool[] {
  return TOOLS.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

/** For prompted ReAct: the same registry, rendered as prose for a prompt. */
export function toolDocs(): string {
  return TOOLS.map(
    (t) =>
      `- ${t.name}: ${t.description}\n  Action Input example: ${t.example}`,
  ).join("\n");
}

/**
 * Execute a tool by name.
 *
 * Note what this never does: throw. A tool that blows up is not a program
 * error, it is *information* — the model asked for something impossible and
 * needs to be told so it can try something else. Turning the exception into a
 * returned string is what lets an agent recover instead of crashing. This one
 * decision separates an agent that survives a typo from one that dies on it.
 */
export async function runTool(
  name: string,
  rawArgs: string | object,
): Promise<{ ok: boolean; output: string }> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) {
    return {
      ok: false,
      output: `Error: no tool named "${name}". Available tools: ${TOOLS.map((t) => t.name).join(", ")}.`,
    };
  }

  let args: any;
  try {
    args = typeof rawArgs === "string" ? JSON.parse(rawArgs || "{}") : rawArgs;
  } catch {
    return {
      ok: false,
      output: `Error: arguments were not valid JSON: ${String(rawArgs)}`,
    };
  }

  try {
    return { ok: true, output: await tool.run(args) };
  } catch (err) {
    return {
      ok: false,
      output: `Error from ${name}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
