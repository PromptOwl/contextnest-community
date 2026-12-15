// PO-1652: a skill or agent page showed an "Orchestrator fetch" box printing
// `GET ${window.location.origin}/nests/<id>/runnables` to every reader. That
// is API plumbing, not product: the endpoint is documented in API.md §9 and
// stays, but no screen prints it. The box had no role or flag gate, so the
// guard is on the source: there is no render path for anyone (EX-1 owner,
// EX-2 viewer, EX-3 agent nodes).
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const uiSrc = fileURLToPath(new URL("..", import.meta.url));
const editor = readFileSync(new URL("./DocumentEditor.tsx", import.meta.url), "utf8");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

describe("skill and agent pages show no orchestrator debug URL (PO-1652)", () => {
  it("EX-1/EX-2/EX-3 DocumentEditor has no Orchestrator fetch box", () => {
    expect(editor).not.toMatch(/Orchestrator fetch/);
    expect(editor).not.toMatch(/runnablesUrl/);
    expect(editor).not.toMatch(/GET \{/);
  });

  it("no UI screen builds a /runnables URL", () => {
    const offenders = sources(uiSrc).filter((f) =>
      /\/runnables\b/.test(readFileSync(f, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
