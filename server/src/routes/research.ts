import { Router, Request, Response } from "express";
import { planResearch } from "../agents/planner";
import { researchSubQuestion } from "../agents/researcher";
import { synthesizeReport } from "../agents/synthesizer";
import { evaluateReport } from "../agents/evaluator";
import { EmitFn, Finding, RefinementRound, Source } from "../types";
import { vectorStore } from "../lib/vectorStore";
import { embedText, embeddingsAvailable } from "../lib/embeddings";

const router = Router();

/**
 * Quality gate for the refinement loop. A report scoring below this is sent
 * back for another round targeting the evaluator's gaps.
 *
 * 80 is a placeholder, not a calibrated number — it was chosen to match the
 * "below 80" instruction in the evaluator prompt. Calibrating it needs an
 * eval set with known-good answers; until then, treat it as a knob, not a
 * measurement.
 */
const QUALITY_THRESHOLD = Number(process.env.QUALITY_THRESHOLD ?? 80);

/**
 * Hard ceiling on refinement rounds. Each round costs a planner call, N
 * researcher loops, a synthesis and an evaluation — easily more than the
 * original run. Without a ceiling, a harsh judge could spin indefinitely.
 */
const MAX_REFINEMENT_ROUNDS = Number(process.env.MAX_REFINEMENT_ROUNDS ?? 1);

/**
 * Run sub-questions in parallel, tolerating individual failures.
 *
 * allSettled, not all: one failed researcher should cost us one sub-question,
 * not the whole report. Partial degradation beats total failure, provided the
 * user is told what was dropped.
 */
async function researchAll(
  subQuestions: string[],
  emit: EmitFn,
): Promise<Finding[]> {
  const settled = await Promise.allSettled(
    subQuestions.map((subQuestion) => researchSubQuestion(subQuestion, emit)),
  );

  const findings: Finding[] = [];
  settled.forEach((outcome, i) => {
    if (outcome.status === "fulfilled") {
      findings.push(outcome.value);
      return;
    }
    console.error(
      `[research] sub-question failed: "${subQuestions[i]}"`,
      outcome.reason,
    );
    emit("step", {
      phase: "researching",
      message: `Could not research "${subQuestions[i]}" — continuing without it`,
    });
  });

  return findings;
}

function mergeSources(existing: Source[], incoming: Source[]): Source[] {
  return Array.from(
    new Map([...existing, ...incoming].map((s) => [s.url, s])).values(),
  );
}

async function runPipeline(
  query: string,
  previousReport: string | undefined,
  res: Response,
) {
  // SSE headers
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.flushHeaders();

  const emit: EmitFn = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    // Retrieve relevant document chunks from the vector store (RAG)
    let documentContext: string | undefined;
    if (embeddingsAvailable && (await vectorStore.getChunkCount()) > 0) {
      try {
        const queryEmbedding = await embedText(query);
        const chunks = await vectorStore.search(queryEmbedding, 5);
        if (chunks.length > 0) {
          emit("step", {
            phase: "planning",
            message: `Found ${chunks.length} relevant passage${chunks.length > 1 ? "s" : ""} from uploaded documents`,
          });
          documentContext = chunks
            .map((c) => `[Source: ${c.docName}]\n${c.text}`)
            .join("\n\n---\n\n");
        }
      } catch (err) {
        // RAG failure must not break the main pipeline
        console.warn(
          "[research] RAG retrieval failed, continuing without:",
          err,
        );
      }
    }

    const subQuestions = await planResearch(query, emit, previousReport);
    const findings = await researchAll(subQuestions, emit);

    if (findings.length === 0) {
      throw new Error(
        "Every sub-question failed to research. Check the search tool and model credentials.",
      );
    }

    const synthesis = await synthesizeReport(
      query,
      findings,
      emit,
      previousReport,
      documentContext,
    );

    // Current best report. The refinement loop below only replaces these if a
    // revision measurably beats them.
    let report = synthesis.report;
    let sources = synthesis.sources;
    let evaluation = await evaluateReport(query, report, emit);
    const refinements: RefinementRound[] = [];

    // --- Evaluator -> planner refinement loop ---------------------------
    //
    // The evaluator already names specific gaps; the planner already knows how
    // to turn a report plus gaps into sub-questions. This loop is the wire
    // between them, which is what makes the evaluation a control signal rather
    // than a number on a dashboard.
    for (let round = 1; round <= MAX_REFINEMENT_ROUNDS; round++) {
      // Never gate on a score we do not trust.
      if (!evaluation.available || evaluation.score === null) {
        emit("step", {
          phase: "refining",
          message: "Quality score unavailable — skipping refinement.",
        });
        break;
      }

      if (evaluation.score >= QUALITY_THRESHOLD) {
        if (round === 1) {
          emit("step", {
            phase: "refining",
            message: `Report scored ${evaluation.score}/100 (threshold ${QUALITY_THRESHOLD}) — no refinement needed.`,
          });
        }
        break;
      }

      if (evaluation.gaps.length === 0) {
        emit("step", {
          phase: "refining",
          message: `Report scored ${evaluation.score}/100 but the evaluator named no researchable gaps — stopping.`,
        });
        break;
      }

      emit("step", {
        phase: "refining",
        message: `Score ${evaluation.score}/100 is below ${QUALITY_THRESHOLD} — starting refinement round ${round} of ${MAX_REFINEMENT_ROUNDS} on ${evaluation.gaps.length} gap(s).`,
      });

      const gapQuestions = await planResearch(
        query,
        emit,
        report,
        evaluation.gaps,
      );
      const gapFindings = await researchAll(gapQuestions, emit);

      if (gapFindings.length === 0) {
        emit("step", {
          phase: "refining",
          message: "Gap research returned nothing — keeping the current report.",
        });
        refinements.push({
          round,
          scoreBefore: evaluation.score,
          scoreAfter: null,
          gapsTargeted: evaluation.gaps,
          subQuestions: gapQuestions,
          accepted: false,
          note: "Gap research produced no findings.",
        });
        break;
      }

      // The client appends report_chunk deltas, so tell it to clear the
      // previous stream before a second report starts arriving.
      emit("report_restart", { round });

      const revised = await synthesizeReport(
        query,
        gapFindings,
        emit,
        report, // the current best report becomes the base to extend
        documentContext,
      );
      const revisedEvaluation = await evaluateReport(
        query,
        revised.report,
        emit,
      );

      // Regression guard: a revision is only an improvement if the judge says
      // so. Rewrites can lose information, and "longer" is not "better".
      const improved =
        revisedEvaluation.available &&
        revisedEvaluation.score !== null &&
        revisedEvaluation.score > evaluation.score;

      refinements.push({
        round,
        scoreBefore: evaluation.score,
        scoreAfter: revisedEvaluation.score,
        gapsTargeted: evaluation.gaps,
        subQuestions: gapQuestions,
        accepted: improved,
        note: improved
          ? `Score improved ${evaluation.score} -> ${revisedEvaluation.score}; revision kept.`
          : `Score did not improve (${evaluation.score} -> ${revisedEvaluation.score ?? "unavailable"}); revision discarded.`,
      });

      if (!improved) {
        emit("step", {
          phase: "refining",
          message: `Revision scored ${revisedEvaluation.score ?? "unavailable"} — not an improvement, keeping the previous report.`,
        });
        // Re-stream the kept report so the client's view matches the result.
        emit("report_restart", { round, restored: true });
        emit("report_chunk", { text: report });
        break;
      }

      emit("step", {
        phase: "refining",
        message: `Revision improved the score ${evaluation.score} -> ${revisedEvaluation.score}. Keeping it.`,
      });

      report = revised.report;
      sources = mergeSources(sources, revised.sources);
      evaluation = revisedEvaluation;
    }

    emit("result", { query, report, sources, evaluation, refinements });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "An unexpected error occurred";
    console.error("[research] Error:", error);
    emit("error", { message });
  } finally {
    res.end();
  }
}

// GET — new queries (keeps backward-compat, e.g. direct URL access)
router.get("/research", async (req: Request, res: Response) => {
  const query = (req.query.q as string)?.trim();
  if (!query) {
    res.status(400).json({ error: 'Query parameter "q" is required' });
    return;
  }
  await runPipeline(query, undefined, res);
});

// POST — supports previousReport for follow-up queries
router.post("/research", async (req: Request, res: Response) => {
  const { query, previousReport } = req.body as {
    query?: string;
    previousReport?: string;
  };
  if (!query?.trim()) {
    res.status(400).json({ error: '"query" is required' });
    return;
  }
  await runPipeline(query.trim(), previousReport, res);
});

export default router;
