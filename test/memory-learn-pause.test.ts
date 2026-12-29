/**
 * Setup › Memory: a Learn row pauses in place, whether it is a distill or a
 * keep-current agent. An agent's pause is the agent's own `enabled` switch
 * (the metacognition settings save with a body of only `enabled`), so its
 * settings read the same afterwards. Uses the locked Memory world, read only.
 */
import { describe, it, expect } from "vitest";
import { useWorld, learnRow, memoryPath, L1_NAME, L2_NAME } from "./memory/fixture.js";
import { jsonRequest } from "./helpers.js";

describe("Learn rows pause in place", () => {
  const W = useWorld();

  it("Dana pauses the keep-current agent L1 from its row, then resumes it; the agent's own enabled flag follows", async () => {
    const w = W();
    const row = await learnRow(w, L1_NAME);
    expect(row?.id).toMatch(/^lrn_/);
    expect(row.state).toBe("active");

    const paused = await jsonRequest(w.app, "POST", memoryPath(w.nw, `/learn/${encodeURIComponent(row.id)}/pause`), {}, w.p.dana.apiKey);
    expect(paused.status, JSON.stringify(paused.data)).toBe(200);
    expect((await learnRow(w, L1_NAME)).state).toBe("paused");
    const agent = await jsonRequest(w.app, "GET", `/nests/${w.nw}/metacognition/${row.node_id}`, undefined, w.p.dana.apiKey);
    expect(agent.status).toBe(200);
    expect(JSON.stringify(agent.data)).toMatch(/"enabled":false/);

    const resumed = await jsonRequest(w.app, "POST", memoryPath(w.nw, `/learn/${encodeURIComponent(row.id)}/resume`), {}, w.p.dana.apiKey);
    expect(resumed.status, JSON.stringify(resumed.data)).toBe(200);
    expect((await learnRow(w, L1_NAME)).state).toBe("active");
  });

  it("the distill L2 pauses by its own id (dsch_…), as the screen sends it", async () => {
    const w = W();
    const row = await learnRow(w, L2_NAME);
    expect(row?.id).toMatch(/^dsch_/);
    const paused = await jsonRequest(w.app, "POST", memoryPath(w.nw, `/learn/${encodeURIComponent(row.id)}/pause`), {}, w.p.dana.apiKey);
    expect(paused.status, JSON.stringify(paused.data)).toBe(200);
    expect((await learnRow(w, L2_NAME)).state).toBe("paused");
    await jsonRequest(w.app, "POST", memoryPath(w.nw, `/learn/${encodeURIComponent(row.id)}/resume`), {}, w.p.dana.apiKey);
  });

  it("an id that is no Learn row answers 404", async () => {
    const w = W();
    const r = await jsonRequest(w.app, "POST", memoryPath(w.nw, `/learn/${encodeURIComponent("lrn_" + Buffer.from("nodes/agents/nope").toString("base64url"))}/pause`), {}, w.p.dana.apiKey);
    expect(r.status).toBe(404);
  });
});
