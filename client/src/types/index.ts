export type AgentPhase =
  | "planning"
  | "researching"
  | "synthesizing"
  | "evaluating"
  | "refining";

export interface StepEvent {
  phase: AgentPhase;
  message: string;
}

export interface SearchEvent {
  query: string;
  subQuestion: string;
}

export interface Source {
  title: string;
  url: string;
  snippet: string;
}

export interface Evaluation {
  /** False when the judge failed. Never render `score` without checking. */
  available: boolean;
  score: number | null;
  completeness: string;
  strengths: string[];
  gaps: string[];
  reason?: string;
}

export interface RefinementRound {
  round: number;
  scoreBefore: number;
  scoreAfter: number | null;
  gapsTargeted: string[];
  subQuestions: string[];
  accepted: boolean;
  note: string;
}

export interface ResearchResult {
  query: string;
  report: string;
  sources: Source[];
  evaluation: Evaluation;
  /** Optional: sessions saved before the refinement loop existed lack it. */
  refinements?: RefinementRound[];
}

export interface ActivityItem {
  id: string;
  type: "step" | "search";
  data: StepEvent | SearchEvent;
  timestamp: Date;
}

export interface Session {
  id: string;
  query: string;
  timestamp: string; // ISO string
  result: ResearchResult;
  traces: TraceEntry[];
}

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
