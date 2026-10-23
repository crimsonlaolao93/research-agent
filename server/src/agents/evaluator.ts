import OpenAI from "openai";
import { EmitFn, Evaluation, TraceEntry } from "../types";

const client = new OpenAI({
  apiKey: process.env.DEEPSEEK_API_KEY,
  baseURL: "https://api.deepseek.com",
});

/**
 * An unavailable evaluation. Used whenever the judge cannot be trusted —
 * never a plausible-looking default. The pipeline treats an unavailable
 * score as "do not gate on this", and the UI says so explicitly.
 */
function unavailable(reason: string): Evaluation {
  return {
    available: false,
    score: null,
    completeness: "Quality evaluation unavailable for this report.",
    strengths: [],
    gaps: [],
    reason,
  };
}

export async function evaluateReport(
  originalQuery: string,
  report: string,
  emit: EmitFn,
): Promise<Evaluation> {
  emit("step", {
    phase: "evaluating",
    message: "Evaluating report quality and completeness...",
  });

  const evalMessages: OpenAI.ChatCompletionMessageParam[] = [
    {
      role: "user",
      content: `Evaluate the following research report against the original question.

Original question: "${originalQuery}"

Report:
${report}

Score strictly. A report scores below 80 if it leaves any part of the question unanswered, lacks citations, or relies on vague claims.

List gaps as specific, researchable questions — they are fed back into a research planner verbatim, so "no data on 2026 pricing" is useful and "could be more detailed" is not.

Return a JSON object with this exact structure (no markdown, no explanation):
{
  "score": <integer 0-100>,
  "completeness": "<one sentence describing how completely the report answers the question>",
  "strengths": ["<strength 1>", "<strength 2>", "<strength 3>"],
  "gaps": ["<gap 1>", "<gap 2>"]
}`,
    },
  ];

  const start = Date.now();
  let text: string;

  try {
    const response = await client.chat.completions.create({
      model: "deepseek-chat",
      max_tokens: 1024,
      messages: evalMessages,
    });

    text = response.choices[0].message.content ?? "";

    emit("trace", {
      phase: "evaluating",
      label: "Evaluator",
      messages: evalMessages.map((m) => ({
        role: m.role,
        content:
          typeof m.content === "string" ? m.content : JSON.stringify(m.content),
      })),
      response: text,
      inputTokens: response.usage?.prompt_tokens ?? 0,
      outputTokens: response.usage?.completion_tokens ?? 0,
      latencyMs: Date.now() - start,
    } as TraceEntry);
  } catch (err) {
    // The judge failing must not fail the run — but it must not be faked either.
    const message = err instanceof Error ? err.message : String(err);
    console.error("[evaluator] request failed:", err);
    emit("step", {
      phase: "evaluating",
      message: "Quality evaluation could not be completed.",
    });
    return unavailable(`evaluator request failed: ${message}`);
  }

  const cleaned = text
    .trim()
    .replace(/^```json?\n?/, "")
    .replace(/\n?```$/, "");

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    console.warn("[evaluator] non-JSON response:", cleaned.slice(0, 200));
    emit("step", {
      phase: "evaluating",
      message: "Quality evaluation returned an unreadable response.",
    });
    return unavailable("evaluator did not return valid JSON");
  }

  // Validate rather than trust: a judge that returns score "high" or 150
  // would otherwise poison the refinement threshold downstream.
  const raw = parsed as Partial<Evaluation> & { score?: unknown };
  const score = typeof raw.score === "number" ? Math.round(raw.score) : NaN;

  if (!Number.isFinite(score) || score < 0 || score > 100) {
    emit("step", {
      phase: "evaluating",
      message: "Quality evaluation returned an out-of-range score.",
    });
    return unavailable(`evaluator returned an invalid score: ${String(raw.score)}`);
  }

  return {
    available: true,
    score,
    completeness:
      typeof raw.completeness === "string"
        ? raw.completeness
        : "No completeness summary provided.",
    strengths: Array.isArray(raw.strengths) ? raw.strengths.map(String) : [],
    gaps: Array.isArray(raw.gaps) ? raw.gaps.map(String) : [],
  };
}
