# Agent patterns, from a bare API call upward

A runnable ladder of five implementations, each one doing the same kind of task
with progressively more machinery. Read them in order; each file explains what
the previous one could not do.

Everything runs against the `.env` already in this repo (DeepSeek + Tavily) and
reuses the hoisted `node_modules`, so there is **nothing to install**.

```bash
# from the repo root
npx tsx agent-patterns/src/index.ts            # list the patterns
npx tsx agent-patterns/src/index.ts 02         # run one
npx tsx agent-patterns/src/index.ts 02 "your own task here"
npx tsx agent-patterns/src/index.ts 05         # measured comparison
npx tsx agent-patterns/src/index.ts all        # walk the whole ladder

OFFLINE=1 npx tsx agent-patterns/src/index.ts 02   # fixture search, no Tavily calls
```

|     | pattern            | file                                                 | the idea                                                 |
| --- | ------------------ | ---------------------------------------------------- | -------------------------------------------------------- |
| 00  | plain API call     | [`src/00-plain-call.ts`](src/00-plain-call.ts)       | not an agent — one request, one response                 |
| 01  | one tool call      | [`src/01-one-tool-call.ts`](src/01-one-tool-call.ts) | tools without a loop; shows who really runs the function |
| 02  | **the agent loop** | [`src/02-agent-loop.ts`](src/02-agent-loop.ts)       | **state + action + termination. The pattern.**           |
| 03  | ReAct              | [`src/03-react.ts`](src/03-react.ts)                 | Thought/Action/Observation parsed from text              |
| 04  | plan & execute     | [`src/04-plan-execute.ts`](src/04-plan-execute.ts)   | plan as data, execute each step, replan as you learn     |
| 05  | comparison         | [`src/05-compare.ts`](src/05-compare.ts)             | same task, three control flows, measured                 |

Supporting files: [`src/llm.ts`](src/llm.ts) (the only place a model is called),
[`src/tools.ts`](src/tools.ts) (one tool registry, exposed two ways),
[`src/trace.ts`](src/trace.ts), [`src/env.ts`](src/env.ts).

---

## The one idea everything rests on

**The API is stateless. It is a pure function from an array of messages to one
more message.** It has no memory, no ability to act, and no way to take a
second step. Call it twice with the same input and it knows nothing about the
first call.

So a model cannot search the web. It cannot run code. It cannot even know what
time it is. What it _can_ do is emit text that **asks** for one of those things
in a format your code recognises.

That is the whole mechanism. "Function calling" is not the model calling your
function — it is the model emitting a structured request, and **your** code
deciding to honour it. Pattern 01 exists purely to make you feel that: the
model asks for `calculator`, there is no loop to serve it, and the task dies
half-finished.

An agent, then, is not a smarter model. It is:

```
a model + tools + a loop + the array you keep appending to
```

## Anatomy of the loop

Pattern 02 is the real thing, but stripped of comments and guards it is this
short:

```ts
const messages = [{ role: "user", content: task }];

while (true) {
  const res = await callModel({ messages, tools }); // ask
  messages.push(res.message); // remember

  if (!res.toolCalls.length) return res.text; // the model decides it's done

  for (const call of res.toolCalls) {
    // act
    const output = await runTool(call.function.name, call.function.arguments);
    messages.push({ role: "tool", tool_call_id: call.id, content: output });
  }
}
```

Three moving parts, and it is worth naming them separately because every other
pattern is a rearrangement of these:

1. **State** — the `messages` array. The API is stateless, so the agent's
   entire memory is a local variable you own.
2. **Action** — the model emits a request; your dispatcher runs it and appends
   the result as a new message.
3. **Termination** — the loop ends when the model stops asking for tools. _The
   model decides when it is finished._ That is what makes this agentic rather
   than a pipeline, and it is also the dangerous part.

### The guards are not optional

A model that decides when to stop can also decide not to. Pattern 02 ships four
guards, all marked `GUARD` in the source, because each one corresponds to a
failure you will actually hit:

- **Step ceiling** — a confused model will happily bill you forever.
- **Token budget** — every turn resends the whole transcript, so cost grows
  with roughly the _square_ of the step count. This is the classic first-bill
  surprise.
- **Repeat-call breaker** — identical tool, identical args, over and over, is
  the single most common loop failure. Detect it and say so in the transcript;
  the model can act on being told.
- **Forced final answer** — when a budget guard fires, the model never got to
  answer. Ask once more with the tools withheld so you still get its best
  partial result. (Try it: `maxSteps: 2` on a four-lookup task still produces a
  usable answer plus an honest "here is what I could not determine".)

And one that is not a guard but belongs in the same breath: **tool errors are
returned to the model as text, never thrown**. See `runTool` in
[`src/tools.ts`](src/tools.ts). A tool that blows up is not a program error, it
is information — the model asked for something impossible and can recover if
you tell it. This one decision separates an agent that survives a typo from one
that dies on it.

## ReAct vs. native tool calling

ReAct (Yao et al., 2022) came _before_ tool-calling APIs existed. There was no
`tools` parameter, so the protocol was invented in the prompt and parsed out of
the text:

```
Thought: I need the Eiffel Tower's height.
Action: web_search
Action Input: {"query": "Eiffel Tower height metres"}
Observation: <your code pastes the real result here>
```

Run pattern 03 and compare the trace to pattern 02. **The loop is identical.**
Same three parts. The only change is the channel: prose you regex, instead of
JSON the API hands you typed.

Two details carry the pattern:

- **`stop: ["Observation:"]` is mandatory.** Without it the model writes the
  observation _itself_ — inventing the tool's output and reasoning onward from
  fiction. It is the most important line in the file.
- The transcript is state, same as the message array, with the same quadratic
  cost.

Use it when: the model has no tool-calling API (small local models, plain
completion endpoints), or you want the reasoning trace as a first-class
inspectable artifact. Otherwise prefer native tool calling — it is this pattern
absorbed into the API, with the parser and the format discipline handled for
you. In pattern 02 the "Thought" still exists; it just rides along as ordinary
message content.

## Plan-and-execute

One-step-at-a-time reasoning has two real costs on long tasks: it re-pays for
its own transcript every turn, and with fifteen observations in context the
model starts losing the thread of the original question.

Plan-and-execute splits the agent in two:

- **Planner** — reads the task once, uses no tools, emits an explicit list of
  steps _as data_.
- **Executor** — runs each step in its own small agent loop (literally
  `runAgentLoop` from pattern 02), seeing only that step plus prior results.

What you buy: a plan you can log, inspect, diff, or route through human
approval before anything executes; cheap focused sub-executions; and
independent steps you can run in parallel. What you pay: the plan was written
before any evidence existed. Step 1 may reveal that steps 2–4 were the wrong
idea.

**The replan step is what fixes that, and it is the part most tutorials omit.**
After each step, let the model revise what remains — drop steps already
answered, correct ones resting on bad assumptions. Run
`npx tsx agent-patterns/src/04-plan-execute.ts --static` to turn replanning off
and watch a plan commit to its own early mistakes.

## Choosing

Measured on the same task (two lookups and two calculations) with
`deepseek-chat`:

| pattern           | model calls | input tokens | wall clock |
| ----------------- | ----------- | ------------ | ---------- |
| agent loop (02)   | 3           | 1,909        | 2.8s       |
| ReAct (03)        | 5           | 2,545        | 3.6s       |
| plan+execute (04) | 10          | 4,890        | 9.7s       |

Plan-and-execute is **3× the cost here** — on a four-step task its planner and
replanner overhead is pure loss. The crossover arrives as tasks get longer and
contexts get bigger. Run pattern 05 on _your_ task; run-to-run variance between
two runs of the same pattern is often larger than the gap between patterns,
which is itself the lesson.

A usable decision rule:

- **Is one call enough?** Use one call. Reaching for a loop when a single call
  would do is the most common over-engineering mistake in this space.
- **Bounded, known steps?** Write a plain pipeline. A fixed sequence of calls
  that you control beats an agent deciding its own path, every time you can get
  away with it.
- **Unknown number of steps, model should decide?** Agent loop (02). This is
  the default, and most "agents" should be this.
- **Long task, want the plan reviewable or steps parallelised?** Plan-and-execute
  (04) — with replanning.
- **No tool-calling API?** ReAct (03).

What is _not_ on that list: more agents. Multi-agent architectures mostly
multiply the failure modes above. Exhaust single-loop options first.

## How this maps onto your research-agent

The pipeline in [`../server/src/routes/research.ts`](../server/src/routes/research.ts)
is **plan-and-execute with the plan shape fixed in code, plus a replan step**:

| your code                                            | pattern here                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------------ |
| `planResearch()` → sub-questions                     | the planner in 04, but the step _count_ is free while the step _kind_ is fixed |
| `researchSubQuestion()` × N in `Promise.allSettled`  | parallel executors, each with its own tool loop                                |
| its `for (let i = 0; i < 5; i++)` search loop        | **exactly** `runAgentLoop` — the step ceiling is your `i < 5`                  |
| `synthesizeReport()`                                 | the synthesis call in 04                                                       |
| `evaluateReport()`                                   | a reflection step — and, since it feeds the planner, the grader half of a replan |
| the `MAX_REFINEMENT_ROUNDS` loop around all four     | **the replan step from 04**, gated on the evaluator's score                    |

Hardcoding the plan to four phases is often the right trade: predictable cost,
predictable latency, and you can debug one phase at a time. What a fixed plan
normally gives up is adaptivity — if the planner's sub-questions turn out to be
wrong, nothing revises them. **This project now closes that loop**: when the
evaluator scores a report below `QUALITY_THRESHOLD`, the gaps it named go back
to `planResearch()` as targeted sub-questions, those are researched, and the
report is re-synthesized and re-scored. That is pattern 04's replan step, with
the evaluator as the signal.

It is worth reading [`research.ts`](../server/src/routes/research.ts) for the
three guards on that loop, because they are the same _class_ of guard as
pattern 02's and show what the ideas look like one level up:

- **A round ceiling** (`MAX_REFINEMENT_ROUNDS`) — the step ceiling again, but
  each "step" is now a whole planner/research/synthesis/evaluation pass, so it
  defaults to 1.
- **A regression guard** — a revision is kept only if it _scores higher_ than
  the report it replaced. A loop driven by a grader needs protection against
  the grader's own noise; a rewrite that loses information is the failure mode
  pattern 04 cannot see.
- **No gating on an untrusted score** — if the judge errors or returns
  unparseable output it reports `available: false`, and the loop is skipped
  rather than run against a fabricated number. Compare `runTool` returning tool
  errors as text: both refuse to invent data the model will then reason from.

The honest caveat, documented in the main README: the judge is the same model
that wrote the report, uncalibrated, and optimistic enough that in practice the
loop rarely fires. The wiring is right; the signal is the weak part.

Two gaps in the inner loop are still worth knowing about, both visible in
pattern 02:

- Your researcher loop breaks on `finish_reason !== "tool_calls"` and otherwise
  runs out of iterations silently. Pattern 02's forced-final-answer branch
  shows how to still get a usable partial answer when the budget runs out.
- There is no repeat-call breaker, so a researcher can spend all five
  iterations issuing the same query.

## Things this project deliberately leaves out

Worth knowing they exist, in rough order of how soon you will want them:

- **Streaming** — these loops block until each step finishes. Your SSE `emit()`
  is the right shape for this already.
- **Reflection / self-critique** — a step that grades the output and loops
  back. Your `evaluateReport` plus the `MAX_REFINEMENT_ROUNDS` loop is one; the
  patterns here stop at a single pass.
- **Memory beyond the message array** — summarising old turns, or retrieving
  them from a vector store. You already have the pgvector half of this.
- **Human-in-the-loop approval** — the real reason to want a plan as data.
- **Idempotency and retries** — a tool that charges a card must not run twice
  because the loop retried.
- **Observability** — your `TraceInspector.tsx` is further along here than most
  production agents; token-per-step and tool-latency breakdowns are the usual
  next additions.
