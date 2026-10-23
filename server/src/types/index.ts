export interface Source {
  title: string;
  url: string;
  snippet: string;
}

export interface Finding {
  question: string;
  answer: string;
  sources: Source[];
}

export interface Evaluation {
  /**
   * False when the judge itself failed (bad JSON, API error). A fabricated
   * score is worse than no score: it looks authoritative and silently
   * misleads. Consumers must check this before showing `score`.
   */
  available: boolean;
  score: number | null;
  completeness: string;
  strengths: string[];
  gaps: string[];
  /** Why the evaluation is unavailable, when it is. */
  reason?: string;
}

/** One pass of the evaluator -> planner -> research -> synthesis loop. */
export interface RefinementRound {
  round: number;
  scoreBefore: number;
  scoreAfter: number | null;
  /** The evaluator's gaps that this round tried to close. */
  gapsTargeted: string[];
  subQuestions: string[];
  /** False when the revision did not beat the previous report and was discarded. */
  accepted: boolean;
  note: string;
}

export interface ResearchResult {
  query: string;
  report: string;
  sources: Source[];
  evaluation: Evaluation;
  refinements: RefinementRound[];
}

export type EmitFn = (event: string, data: unknown) => void;

export interface TraceMessage {
  role: string;
  content: string;
}

export interface TraceEntry {
  phase: string;
  label: string;
  messages: TraceMessage[];
  response: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}
