# Research Agent

An AI-powered research tool that takes a question and produces a comprehensive, cited report. A multi-agent pipeline breaks the question into sub-topics, searches the web for each one, synthesizes the findings, and evaluates the result — all streamed live to the browser.

## How it works

```
User query
    │
    ▼
┌─────────────┐
│   Planner   │  Breaks the query into 3–5 focused sub-questions
└──────┬──────┘
       │
       ├──────────────────────┐ (parallel)
       ▼                      ▼
┌────────────┐          ┌────────────┐
│ Researcher │  . . .   │ Researcher │  Each calls DeepSeek with web_search
│ sub-Q #1  │          │ sub-Q #N  │  tool until it has enough information
└─────┬──────┘          └─────┬──────┘
      └──────────┬────────────┘
                 ▼
        ┌─────────────┐
        │ Synthesizer │  Streams the report token-by-token to the browser
        └──────┬──────┘
               ▼
        ┌─────────────┐
        │  Evaluator  │  Scores the report and identifies strengths / gaps
        └──────┬──────┘
               │
               │  score < QUALITY_THRESHOLD?
               │  feed the named gaps back to the Planner
               └───────────────┐
                               │ (at most MAX_REFINEMENT_ROUNDS times)
                               ▼
                        back to Planner
```

Sub-questions are researched in parallel with `Promise.allSettled`, so total research time scales with the slowest sub-question rather than the sum of all of them — and a single failed sub-question costs one finding rather than the whole report. Progress is streamed to the browser in real time via **Server-Sent Events (SSE)** — agent steps, web searches, and report tokens all arrive as they happen.

### Refinement loop

The evaluator is a control signal, not just a dashboard number. When a report
scores below `QUALITY_THRESHOLD`, the gaps it named are fed back into the
planner, which turns each one into a targeted sub-question. Those are
researched, the report is re-synthesized from the original plus the new
findings, and the result is re-evaluated.

Three things keep the loop honest:

- **A round ceiling** (`MAX_REFINEMENT_ROUNDS`, default 1). Each round costs a
  planner call, N researcher loops, a synthesis and an evaluation — easily more
  than the original run.
- **A regression guard.** A revision is kept only if it scores *higher* than the
  report it replaced. Rewrites can lose information, and longer is not better.
  A discarded revision is still recorded in `refinements` with its score.
- **No gating on an untrusted score.** If the evaluator fails or returns
  unparseable output, it reports `available: false` rather than a plausible
  default, and the loop is skipped instead of running against a made-up number.

Each run returns a `refinements` array describing every round attempted — the
gaps targeted, the sub-questions generated, the before/after scores, and whether
the revision was kept.

## Features

### Streaming report rendering

The synthesizer streams its output token-by-token. The report appears word-by-word in the browser as DeepSeek writes it — no waiting for the full generation to complete before seeing anything. A pulsing **Writing...** indicator shows while the stream is active, then the full report view (with sources, quality score, and export buttons) takes over once generation finishes.

### Knowledge base (RAG)

Upload `.txt`, `.md`, or `.pdf` files (up to 10 MB each) to a collapsible **Knowledge Base** panel. Documents are chunked, embedded using `sentence-transformers/all-MiniLM-L6-v2` via the HuggingFace Inference API, and stored in a vector store. On the next research query the top-5 most relevant passages — those scoring at or above a cosine similarity of 0.25, so an unrelated query retrieves nothing rather than noise — are retrieved and injected into the synthesizer prompt as primary sources. Requires a `HF_TOKEN` environment variable (free HuggingFace account).

### Session history

Completed research sessions are saved to browser `localStorage` automatically. The **History** button in the header opens a panel listing the 10 most recent sessions (older ones are dropped as new runs complete). Clicking any session restores its report and traces instantly without re-running the pipeline. Individual sessions can be deleted, or the whole history cleared, from the same panel.

### Follow-up queries

A follow-up input below each report lets you ask a related question. The agent receives the existing report as context and focuses its new research on aspects not already covered, then merges the new findings into an updated report.

### Report export

Three download options appear above every completed report:

- **Markdown** — the full report, sources, and quality evaluation as a `.md` file
- **JSON** — the raw `ResearchResult` object as prettified `.json`
- **Print / PDF** — triggers the browser's native print dialog (save as PDF)

Filenames are derived from the query (e.g. `what-is-quantum-computing.md`).

### Trace inspector

Each agent call emits a structured `trace` event containing the raw prompt messages sent to the LLM, the raw response, token counts (input/output), and wall-clock latency. A **Traces** button appears in the activity feed once the first trace arrives. Clicking it opens a modal showing every agent call with:

- Collapsible prompt section (full conversation history, including tool calls and search results for the researcher)
- Raw LLM response
- Token counts and latency per call

This makes it straightforward to debug prompt failures and iterate on agent behaviour without touching backend logs.

### Run metrics

After a run completes, a **Run Metrics** panel appears at the bottom of the activity feed showing a per-phase breakdown of:

- **Latency** — wall-clock time per phase. For the researcher (parallel sub-questions) this is the max across sub-question traces, not the sum
- **Proportional bar** — instantly shows which agent is the bottleneck
- **Token counts** — input/output per phase in compact notation (e.g. `2.1k`)
- **Total tokens** — combined across the whole run

### Randomised example prompts

The query input shows 3 example prompts picked at random on each page load from a pool of 12 covering AI, biotech, energy, cryptography, economics, and more.

## Tech stack

| Layer      | Technology                                                           |
| ---------- | -------------------------------------------------------------------- |
| Frontend   | React 18, TypeScript, Vite, Tailwind CSS                             |
| Backend    | Node.js, Express, TypeScript, tsx                                    |
| LLM        | DeepSeek (`deepseek-chat`) via OpenAI-compatible API                 |
| Embeddings | HuggingFace Inference API (`sentence-transformers/all-MiniLM-L6-v2`) |
| Vector DB  | pgvector (PostgreSQL) with in-memory fallback                        |
| Search     | Tavily Web Search API                                                |
| Streaming  | Server-Sent Events (SSE)                                             |

## Getting started

### Prerequisites

- Node.js 18+
- A [DeepSeek API key](https://platform.deepseek.com/) — used for planning, research, synthesis, and evaluation
- A [Tavily API key](https://tavily.com/)
- A [HuggingFace token](https://huggingface.co/settings/tokens) — required for document upload and RAG (free account)
- (Optional) A PostgreSQL database with the [pgvector extension](https://github.com/pgvector/pgvector) — for persistent document storage across restarts

### Installation

```bash
git clone <your-repo-url>
cd research-agent
npm install
```

### Configuration

```bash
cp .env.example .env
```

Then fill in the three required keys. `.env.example` lists every variable the
server reads:

```env
DEEPSEEK_API_KEY=your-deepseek-api-key
TAVILY_API_KEY=your-tavily-api-key
HF_TOKEN=your-huggingface-token

PORT=3001

# Optional — enables persistent vector storage via pgvector.
# Without this, an in-memory store is used (documents lost on restart).
# DATABASE_URL=postgresql://user:password@localhost:5432/research_agent

# Optional — refinement loop tuning.
# A report scoring below QUALITY_THRESHOLD is sent back for another round
# targeting the evaluator's gaps. 80 is a placeholder, not a calibrated
# number: calibrating it needs an eval set with known-good answers.
# QUALITY_THRESHOLD=80
# MAX_REFINEMENT_ROUNDS=1

# Optional — override the allowed CORS origin. Defaults to the Vite dev
# server (http://localhost:5173) in development, and to same-origin — no
# CORS at all — when NODE_ENV=production.
# CORS_ORIGIN=http://localhost:5173
```

Without `HF_TOKEN` the app still runs: the Knowledge Base panel reports itself
unavailable, uploads return `503`, and research proceeds without RAG.

### Running locally

```bash
npm run dev
```

Starts both servers concurrently:

- **Frontend** → http://localhost:5173
- **Backend API** → http://localhost:3001

## Project structure

```
research-agent/
├── railway.toml             # Railway deployment config
├── sample-document.md       # Sample file for trying out the Knowledge Base
├── client/                  # React frontend
│   ├── index.html
│   └── src/
│       ├── main.tsx         # React entry point
│       ├── App.tsx          # SSE connection, state management, streaming report
│       ├── index.css        # Tailwind entry + print styles
│       ├── components/
│       │   ├── ResearchInput.tsx     # Query input + randomised example prompts
│       │   ├── AgentActivityFeed.tsx # Live activity log + run metrics panel
│       │   ├── ResearchReport.tsx    # Markdown report + sources + export buttons
│       │   ├── DocumentPanel.tsx     # Knowledge base upload and management
│       │   ├── SessionHistory.tsx    # Past sessions sidebar
│       │   └── TraceInspector.tsx    # Modal showing raw prompts/responses per agent
│       ├── hooks/
│       │   └── useSessionHistory.ts  # localStorage persistence for sessions
│       └── types/
│           └── index.ts     # Shared client types (mirrors the server's)
├── server/                  # Express backend
│   └── src/
│       ├── index.ts         # Server entry point, static file serving in production
│       ├── env.ts           # Loads ../.env before anything reads process.env
│       ├── routes/
│       │   ├── research.ts  # SSE endpoint — orchestrates the pipeline and refinement loop
│       │   └── documents.ts # Document upload, listing, and deletion endpoints
│       ├── agents/
│       │   ├── planner.ts      # Decomposes query into sub-questions; also turns gaps into follow-ups
│       │   ├── researcher.ts   # Web search tool-use loop per sub-question (max 5 iterations)
│       │   ├── synthesizer.ts  # Streams report tokens, merges findings
│       │   └── evaluator.ts    # Scores and critiques the report
│       ├── lib/
│       │   ├── db.ts           # pg Pool + initDb() — schema creation for pgvector
│       │   ├── vectorStore.ts  # Dual-backend: pgvector (DATABASE_URL) or in-memory fallback
│       │   ├── embeddings.ts   # HuggingFace Inference API embeddings
│       │   └── chunker.ts      # Document text chunking for ingestion
│       ├── tools/
│       │   └── search.ts    # Tavily web search wrapper
│       └── types/
│           └── index.ts     # Shared server types
└── agent-patterns/          # Standalone teaching ladder — see its own README
    └── src/                 # 00-plain-call → 05-compare, runnable with npx tsx
```

## Agent patterns

[`agent-patterns/`](agent-patterns/) is a standalone, runnable ladder of five
implementations — a plain API call, a single tool call, the agent loop, ReAct,
and plan-and-execute — that builds up to the architecture this project uses, and
closes by mapping each pattern onto the pipeline above. It has
[its own README](agent-patterns/README.md).

It shares this repo's `.env` and hoisted `node_modules`, so there is nothing
extra to install:

```bash
npx tsx agent-patterns/src/index.ts            # list the patterns
npx tsx agent-patterns/src/index.ts 02         # run one
npx tsx agent-patterns/src/index.ts all        # walk the whole ladder

OFFLINE=1 npx tsx agent-patterns/src/index.ts 02   # fixture search, no Tavily calls
```

Nothing in `server/` or `client/` imports it, and it is not part of the
production build.

## API

### `POST /api/research`

Body: `{ "query": string, "previousReport"?: string }`

`previousReport` is what makes a query a follow-up: the planner targets aspects
it does not already cover, and the synthesizer extends it rather than starting
over.

Returns an SSE stream. Events:

| Event            | Payload                                                                      | Description                                             |
| ---------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------- |
| `step`           | `{ phase, message }`                                                         | Agent phase update                                      |
| `search`         | `{ query, subQuestion }`                                                     | A web search was issued                                 |
| `report_chunk`   | `{ text }`                                                                   | A token chunk from the streaming synthesizer            |
| `report_restart` | `{ round, restored? }`                                                       | Discard buffered chunks — a new report is about to stream |
| `trace`          | `{ phase, label, messages, response, inputTokens, outputTokens, latencyMs }` | Raw LLM call data                                       |
| `result`         | `{ query, report, sources, evaluation, refinements }`                        | Final assembled report                                  |
| `error`          | `{ message }`                                                                | Pipeline error                                          |

`phase` is one of `planning`, `researching`, `synthesizing`, `evaluating`, or
`refining`.

**`report_restart` matters for any client that accumulates `report_chunk`
deltas.** A refinement round re-synthesizes the whole report, so without
clearing the buffer first the two versions concatenate. It is emitted with
`restored: true` when a revision was discarded by the regression guard and the
previous report is being re-streamed so the view matches the final `result`.

### `GET /api/research?q=<query>`

The same pipeline and the same SSE stream, for direct URL access and
`EventSource` clients. No follow-up support — use `POST` to pass
`previousReport`. Returns `400` if `q` is missing.

### `GET /api/documents`

Returns `{ available: boolean, documents: DocumentMeta[] }`. `available` is `true` when `HF_TOKEN` is set.

### `POST /api/documents/upload`

Multipart form upload (`file` field). Accepts `.txt`, `.md`, `.pdf` up to 10 MB. Returns `{ docId, name, chunkCount }`.

### `DELETE /api/documents/:id`

Removes a document and all its chunks from the vector store.

### `GET /health`

Returns `{ "status": "ok" }`. Used as the Railway healthcheck path (see
`railway.toml`) — if you change this route, change that too.

## Deployment

The project is configured for deployment as a single service on [Railway](https://railway.app). The Express server serves the built React app in production, so there is no need for a separate frontend host or CORS configuration.

### Deploy to Railway

**1. Push to GitHub**

```bash
git add .
git commit -m "initial commit"
git push
```

**2. Create a Railway project**

Go to [railway.app](https://railway.app) → **New Project → Deploy from GitHub repo**, then select this repository. Railway will detect `railway.toml` automatically.

**3. Set environment variables**

In Railway → your service → **Variables**:

```
DEEPSEEK_API_KEY   = your-key-here
TAVILY_API_KEY     = your-key-here
HF_TOKEN           = your-key-here
NODE_ENV           = production
```

> `PORT` is set automatically by Railway — do not add it manually.

**4. (Recommended) Add a Postgres database for persistent document storage**

In your Railway project dashboard click **+ New** → **Database** → **Add PostgreSQL**. Railway automatically sets `DATABASE_URL` in your service's environment. The server will detect it and:

- Enable the `vector` extension on first startup
- Create the `documents` and `document_chunks` tables with an HNSW index
- Use pgvector for all document storage and similarity search

Without this step, uploaded documents are stored in memory and lost on each redeploy. No code changes are needed — the app switches backends automatically based on whether `DATABASE_URL` is present.

**5. Deploy**

Railway builds and deploys on every push to `main`. The build runs `npm install && npm run build` (compiles TypeScript and bundles React), then starts the server with `npm start`. Your app will be live at a `*.railway.app` URL.

### How the production build works

```
npm run build
  ├── server: tsc → server/dist/
  └── client: vite build → client/dist/

npm start
  └── node server/dist/index.js
        ├── serves /api/* routes (SSE pipeline + document endpoints)
        ├── serves client/dist/ as static files
        └── catch-all → client/dist/index.html
```

## Known limitations

- **Document persistence** — without `DATABASE_URL`, the in-memory vector store loses all uploaded documents on server restart. Add a Railway Postgres database (see deployment instructions) to persist documents across redeploys.
- **Session history** — stored in browser `localStorage` only; not synced across devices or users.
- **Self-evaluated quality score** — the evaluator uses the same model that wrote the report, with no reference answers and no calibration against a labelled set. In testing it returned 100/100 for straightforward queries, so it is optimistic to the point of being unable to distinguish a good report from an excellent one. Because the refinement loop gates on this score, an uncalibrated judge means refinement rarely triggers. Treat the score as a rough guide, and treat `QUALITY_THRESHOLD` as a knob rather than a measurement until there is an eval set behind it.
- **No authentication** — anyone with the URL can use your API keys. Add an auth layer before sharing the deployment publicly.
