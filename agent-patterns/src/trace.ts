/**
 * Console tracing. An agent's behaviour is invisible unless you print the loop
 * as it turns, so every pattern in this project narrates itself the same way.
 */
const c = {
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  magenta: (s: string) => `\x1b[35m${s}\x1b[0m`,
};

export function banner(title: string, subtitle?: string) {
  const line = "─".repeat(Math.max(title.length + 4, 60));
  console.log(`\n${c.dim(line)}`);
  console.log(c.bold(`  ${title}`));
  if (subtitle) console.log(c.dim(`  ${subtitle}`));
  console.log(`${c.dim(line)}\n`);
}

export function step(n: number, label: string) {
  console.log(c.bold(c.cyan(`\n[step ${n}] ${label}`)));
}

export function thought(text: string) {
  if (text.trim()) console.log(`${c.magenta("  thought  ")} ${indent(text)}`);
}

export function action(name: string, args: unknown) {
  console.log(
    `${c.yellow("  action   ")} ${c.bold(name)}(${JSON.stringify(args)})`,
  );
}

export function observation(text: string) {
  console.log(`${c.green("  observed ")} ${indent(truncate(text, 400))}`);
}

export function answer(text: string) {
  console.log(`\n${c.bold(c.green("ANSWER"))}\n${text}\n`);
}

export function note(text: string) {
  console.log(c.dim(`  · ${text}`));
}

export function warn(text: string) {
  console.log(c.red(`  ! ${text}`));
}

export function lesson(lines: string[]) {
  console.log(c.dim("\n" + "─".repeat(60)));
  console.log(c.bold("  WHAT TO TAKE AWAY"));
  for (const l of lines) console.log(c.dim(`  • ${l}`));
  console.log(c.dim("─".repeat(60) + "\n"));
}

export function usage(s: {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  ms: number;
}) {
  console.log(
    c.dim(
      `  [${s.calls} model call${s.calls === 1 ? "" : "s"} · ` +
        `${s.inputTokens} in / ${s.outputTokens} out tokens · ${s.ms}ms]`,
    ),
  );
}

function indent(text: string) {
  return text.trim().replace(/\n/g, "\n             ");
}

export function truncate(text: string, n: number) {
  return text.length <= n ? text : `${text.slice(0, n)}… [+${text.length - n} chars]`;
}

/**
 * A no-op tracer with the same surface as this module, so a pattern can be run
 * silently (pattern 05 runs all three and only reports the comparison).
 */
export const quiet = {
  banner: (_t: string, _s?: string) => {},
  step: (_n: number, _l: string) => {},
  thought: (_t: string) => {},
  action: (_n: string, _a: unknown) => {},
  observation: (_t: string) => {},
  answer: (_t: string) => {},
  note: (_t: string) => {},
  warn: (_t: string) => {},
  lesson: (_l: string[]) => {},
  usage: (_s: { calls: number; inputTokens: number; outputTokens: number; ms: number }) => {},
  truncate,
};
