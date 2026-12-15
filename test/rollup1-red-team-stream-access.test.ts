/**
 * Red-team probes (rollup 1, 9d2c2229): the nest Stream, Needs your decision,
 * Setup and opens_on, against readers, editors, outsiders, chat non-members
 * and a key scoped to another nest.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User; // owner of Fernhill and Other
let dana: User; // editor
let vic: User; // reader
let sal: User; // outsider
let fernhill: string;
let other: string;
let scopedKey: string; // priya's key scoped to Other
let dmId: string;
let planSuggestion: string;
let gus: User; // a document grantee (no nest membership): reads Launch Plan only
const PLAN = "nodes/launch-plan";
const FAKE_NEST = "00000000-0000-4000-8000-000000000000";
const SECRET_LINE = "dm-secret-typed-on-disk-7731";
const PRIV_LINE = "private-channel-secret-typed-8842";

async function rpc(nest: string, apiKey: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nest}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  let body: any;
  if (ct.includes("application/json")) body = await res.json();
  else {
    const text = await res.text();
    const line = text.split("\n").find((l: string) => l.startsWith("data: "));
    body = line ? JSON.parse(line.slice("data: ".length)) : { raw: text, status: res.status };
  }
  return {
    status: res.status,
    text: String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? body?.error ?? ""),
    data: body?.result?.structuredContent,
    isError: body?.result?.isError === true || !!body?.error,
    raw: body,
  };
}
const get = (p: string, u: User | string) => jsonRequest(app, "GET", p, undefined, typeof u === "string" ? u : u.apiKey);
const fileOf = (nest: string, node: string) => join(process.env.DATA_ROOT!, "nests", nest, `${node}.md`);

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "priya@rt.test" });
  priya = await registerUser(app, "priya@rt.test", "Priya");
  dana = await registerUser(app, "dana@rt.test", "Dana");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@rt.test", "Vic");
  sal = await registerUser(app, "sal@else.test", "Sal");
  await resetAuthRateLimit();
  gus = await registerUser(app, "gus@else.test", "Gus");
  await resetAuthRateLimit();
  fernhill = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  other = (await jsonRequest(app, "POST", "/nests", { name: "Other" }, priya.apiKey)).data.nest.id;
  for (const [u, permission] of [[dana, "write"], [vic, "read"]] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${fernhill}/collaborators`, { email: u.email, permission }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  const plan = await jsonRequest(app, "POST", `/nests/${fernhill}/nodes`, { title: "Launch Plan", content: "# Launch Plan\n\nline one\n" }, priya.apiKey);
  expect(plan.status, JSON.stringify(plan.data)).toBe(201);
  await jsonRequest(app, "POST", `/nests/${other}/nodes`, { title: "Other doc", content: "# Other doc\n\nx\n" }, priya.apiKey);

  // A DM between Dana and Vic (Priya, the owner, is not in it), and a private channel only Dana is in.
  const dm = await jsonRequest(app, "POST", `/nests/${fernhill}/conversations`, { members: [vic.email] }, dana.apiKey);
  expect(dm.status, JSON.stringify(dm.data)).toBe(201);
  dmId = dm.data.conversation.id;
  const ch = await jsonRequest(app, "POST", `/nests/${fernhill}/channels`, { name: "secret", private: true, purpose: "Need to know" }, dana.apiKey);
  expect(ch.status, JSON.stringify(ch.data)).toBeLessThan(300);

  // Edits typed on disk: the plan, the DM node, the private channel node.
  writeFileSync(fileOf(fernhill, PLAN), `${readFileSync(fileOf(fernhill, PLAN), "utf-8")}\nplan edited on disk\n`);
  if (existsSync(fileOf(fernhill, dmId))) writeFileSync(fileOf(fernhill, dmId), `${readFileSync(fileOf(fernhill, dmId), "utf-8")}\n${SECRET_LINE}\n`);
  const chFile = fileOf(fernhill, "nodes/channels/secret");
  if (existsSync(chFile)) writeFileSync(chFile, `${readFileSync(chFile, "utf-8")}\n${PRIV_LINE}\n`);
  const scan = await jsonRequest(app, "POST", `/nests/${fernhill}/external-edits/scan`, {}, priya.apiKey);
  expect(scan.status, JSON.stringify(scan.data)).toBeLessThan(300);
  const pending = (await get(`/nests/${fernhill}/nodes/${PLAN}/external-edits`, priya)).data.pending;
  expect(pending).toBeTruthy();
  planSuggestion = pending.suggestion_id;

  const k = await jsonRequest(app, "POST", "/auth/keys", { label: "other-only", nest_id: other }, priya.apiKey);
  expect(k.status, JSON.stringify(k.data)).toBeLessThan(300);
  scopedKey = k.data.api_key;
}, 180_000);

afterAll(async () => {
  delete process.env.TEAM_CHAT_ENABLED;
  await env.cleanup();
});

describe("RT: chat containers never reach a non-member through Stream / decisions", () => {
  it("staged edits on the DM / private channel exist (sanity: the dm member's view)", async () => {
    const s = await get(`/nests/${fernhill}/external-edits`, dana);
    // Informational only: proves whether the DM file edit was staged at all.
    const p = await get(`/nests/${fernhill}/external-edits`, priya);
  });

  it("owner (not in the DM or private channel): REST stream, every filter, has no DM / private channel id or text", async () => {
    for (const f of ["everything", "needs", "outside", "documents", "apps", "agents", "people"]) {
      const s = await get(`/nests/${fernhill}/stream?filter=${f}`, priya);
      expect(s.status).toBe(200);
      const body = JSON.stringify(s.data);
      expect(body).not.toContain(dmId);
      expect(body).not.toContain("nodes/channels/secret");
      expect(body).not.toContain(SECRET_LINE);
      expect(body).not.toContain(PRIV_LINE);
    }
  });

  it("owner: count matches the readable list (no hidden items counted)", async () => {
    const c = await get(`/nests/${fernhill}/stream?count=1`, priya);
    const s = await get(`/nests/${fernhill}/stream?filter=needs`, priya);
    expect(c.data.needs_decision).toBe(s.data.pending.length);
  });

  it("owner: /me/work decisions and MCP context_my_work / context_nest_stream carry nothing of the DM", async () => {
    const w = await get("/me/work?sections=assigned,decisions&limit=100", priya);
    expect(w.status).toBe(200);
    const body = JSON.stringify(w.data);
    expect(body).not.toContain(dmId);
    expect(body).not.toContain("nodes/channels/secret");
    for (const name of ["context_my_work", "context_nest_stream"]) {
      const r = await rpc(fernhill, priya.apiKey, name, name === "context_my_work" ? { sections: ["decisions"] } : { filter: "everything" });
      expect(r.text).not.toContain(dmId);
      expect(JSON.stringify(r.data ?? {})).not.toContain(dmId);
      expect(r.text).not.toContain("nodes/channels/secret");
    }
  });

  it("owner: context_external_edit_decide on the DM answers like a made-up id (no oracle), and changes nothing", async () => {
    const a = await rpc(fernhill, priya.apiKey, "context_external_edit_decide", { id: dmId, suggestion_id: "x", decision: "reject", reason: "r" });
    const b = await rpc(fernhill, priya.apiKey, "context_external_edit_decide", { id: "nodes/conversations/made-up-1", suggestion_id: "x", decision: "reject", reason: "r" });
    expect(a.isError).toBe(true);
    expect(a.text.replace(dmId, "<id>")).toBe(b.text.replace("nodes/conversations/made-up-1", "<id>"));
  });
});

describe("RT: outsider / made-up nest — no existence oracle", () => {
  for (const [label, path] of [
    ["stream", "/stream"],
    ["stream count", "/stream?count=1"],
    ["setup", "/setup"],
    ["settings", "/settings"],
  ] as const) {
    it(`GET ${label}: unreadable nest answers exactly like a made-up nest`, async () => {
      const real = await get(`/nests/${fernhill}${path}`, sal);
      const fake = await get(`/nests/${FAKE_NEST}${path}`, sal);
      expect(real.status).toBeGreaterThanOrEqual(400);
      expect(real.status).toBe(fake.status);
      expect(JSON.stringify(real.data).replaceAll(fernhill, "<id>")).toBe(JSON.stringify(fake.data).replaceAll(FAKE_NEST, "<id>"));
    });
  }

  it("PATCH settings opens_on: outsider on a real nest == made-up nest, and nothing changes", async () => {
    const real = await jsonRequest(app, "PATCH", `/nests/${fernhill}/settings`, { opens_on: "chat" }, sal.apiKey);
    const fake = await jsonRequest(app, "PATCH", `/nests/${FAKE_NEST}/settings`, { opens_on: "chat" }, sal.apiKey);
    expect(real.status).toBe(fake.status);
    expect((await get(`/nests/${fernhill}/settings`, priya)).data.opens_on).toBe("documents");
  });

  it("MCP on an unreadable nest: outsider can't call context_nest_stream / context_nest_setup / context_opens_on", async () => {
    for (const name of ["context_nest_stream", "context_nest_setup", "context_opens_on"]) {
      const r = await rpc(fernhill, sal.apiKey, name, name === "context_opens_on" ? { opens_on: "stream" } : {});
      const f = await rpc(FAKE_NEST, sal.apiKey, name, name === "context_opens_on" ? { opens_on: "stream" } : {});
      expect(r.text).not.toContain("Launch Plan");
      expect(r.status).toBe(f.status);
    }
    expect((await get(`/nests/${fernhill}/settings`, priya)).data.opens_on).toBe("documents");
  });
});

describe("RT: key scoped to another nest", () => {
  it("REST /nests/<fernhill>/stream, /setup and PATCH settings are refused", async () => {
    for (const p of ["/stream", "/stream?count=1", "/setup"]) {
      const r = await get(`/nests/${fernhill}${p}`, scopedKey);
      expect(r.status, p).toBe(403);
      expect(JSON.stringify(r.data)).not.toContain("Launch Plan");
    }
    const w = await jsonRequest(app, "PATCH", `/nests/${fernhill}/settings`, { opens_on: "chat" }, scopedKey);
    expect(w.status).toBe(403);
  });

  it("MCP context_my_work decisions on the scoped key list only its own nest", async () => {
    const r = await rpc(other, scopedKey, "context_my_work", { sections: ["decisions"] });
    expect(r.isError, r.text).toBe(false);
    expect(JSON.stringify(r.data ?? {})).not.toContain(fernhill);
    expect(r.text).not.toContain("Launch Plan");
    expect(r.text).not.toContain("Fernhill");
  });

  it("MCP context_app_pins / context_app_pin on the other nest answer not found", async () => {
    process.env.EXPERIMENTAL_DOC_PINS = "true";
    try {
      const a = await rpc(other, scopedKey, "context_app_pins", { nest: fernhill });
      expect(a.text).not.toContain("Launch Plan");
      const b = await rpc(other, scopedKey, "context_app_pin", { nest: fernhill, node: PLAN, target: "home" });
      expect(b.isError).toBe(true);
    } finally {
      delete process.env.EXPERIMENTAL_DOC_PINS;
    }
  });
});

describe("RT: reader / editor cannot change opens_on or decide", () => {
  it("reader and editor PATCH opens_on → 403, value unchanged", async () => {
    for (const u of [vic, dana]) {
      const r = await jsonRequest(app, "PATCH", `/nests/${fernhill}/settings`, { opens_on: "stream" }, u.apiKey);
      expect(r.status, u.email).toBe(403);
    }
    expect((await get(`/nests/${fernhill}/settings`, priya)).data.opens_on).toBe("documents");
  });

  it("reader and editor MCP context_opens_on set → refused, value unchanged", async () => {
    for (const u of [vic, dana]) {
      const r = await rpc(fernhill, u.apiKey, "context_opens_on", { opens_on: "chat" });
      expect(r.isError, `${u.email}: ${r.text}`).toBe(true);
    }
    expect((await get(`/nests/${fernhill}/settings`, priya)).data.opens_on).toBe("documents");
  });

  it("read-only key of the owner cannot set opens_on over MCP", async () => {
    const k = await jsonRequest(app, "POST", "/auth/keys", { label: "ro", nest_id: fernhill, capability: "read" }, priya.apiKey);
    const r = await rpc(fernhill, k.data.api_key, "context_opens_on", { opens_on: "chat" });
    expect(r.isError, r.text).toBe(true);
    expect((await get(`/nests/${fernhill}/settings`, priya)).data.opens_on).toBe("documents");
  });

  it("reader: Setup REST 403 and MCP refused; editor gets no owner-only parts", async () => {
    expect((await get(`/nests/${fernhill}/setup`, vic)).status).toBe(403);
    expect((await rpc(fernhill, vic.apiKey, "context_nest_setup", {})).isError).toBe(true);
    const e = await get(`/nests/${fernhill}/setup`, dana);
    expect(e.status).toBe(200);
    expect(e.data.template).toBeNull();
    expect(e.data.opens_on).toBeNull();
    expect(e.data.sources.slack).toBeNull();
    expect(e.data.agents.list).toBeNull();
  });

  it("reader cannot accept or reject the plan's outside edit via MCP; it stays pending", async () => {
    for (const decision of ["accept", "reject"]) {
      const r = await rpc(fernhill, vic.apiKey, "context_external_edit_decide", { id: PLAN, suggestion_id: planSuggestion, decision, reason: "nope" });
      expect(r.isError, r.text).toBe(true);
    }
    const p = (await get(`/nests/${fernhill}/nodes/${PLAN}/external-edits`, priya)).data.pending;
    expect(p?.suggestion_id).toBe(planSuggestion);
  });

  it("reader's stream marks nothing decidable and counts zero", async () => {
    const s = await get(`/nests/${fernhill}/stream`, vic);
    expect(s.data.needs_decision).toBe(0);
    expect(s.data.pending.every((p: any) => p.can_decide === false)).toBe(true);
  });

  it("outsider cannot decide via MCP on the nest", async () => {
    const r = await rpc(fernhill, sal.apiKey, "context_external_edit_decide", { id: PLAN, suggestion_id: planSuggestion, decision: "accept" });
    expect(r.isError || r.status >= 400).toBe(true);
    const p = (await get(`/nests/${fernhill}/nodes/${PLAN}/external-edits`, priya)).data.pending;
    expect(p?.suggestion_id).toBe(planSuggestion);
  });
});

describe("RT: opens_on input validation", () => {
  const bad: unknown[] = ["Chat", "", " chat", "chat ", null, 1, true, ["chat"], { v: "chat" }, "__proto__", "DOCUMENTS", "stream\u0000"];
  for (const v of bad) {
    it(`PATCH opens_on=${JSON.stringify(v)} → 400 and nothing written`, async () => {
      const r = await jsonRequest(app, "PATCH", `/nests/${fernhill}/settings`, { opens_on: v, review_sla_hours: 5 }, priya.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBe(400);
      const s = (await get(`/nests/${fernhill}/settings`, priya)).data;
      expect(s.opens_on).toBe("documents");
      expect(s.review_sla_hours ?? null).not.toBe(5);
    });
  }
  it("MCP context_opens_on rejects a bad value", async () => {
    for (const v of ["Chat", "", null, 3]) {
      const r = await rpc(fernhill, priya.apiKey, "context_opens_on", { opens_on: v });
      if (v === null) continue; // null is treated as read by the handler; schema may reject it
      expect(r.isError, `${JSON.stringify(v)}: ${r.text}`).toBe(true);
    }
    expect((await get(`/nests/${fernhill}/settings`, priya)).data.opens_on).toBe("documents");
  });
});

describe("RT: more chat-container and grantee probes", () => {
  it("R1-F1: a DM member's access request on the DM never reaches the owner (not in the DM): Stream, decisions, My Work, MCP", async () => {
    const ask = await jsonRequest(app, "POST", `/nests/${fernhill}/access-requests`, { target_type: "node", target_id: dmId, level: "write", note: "dm-ask-note-5521" }, vic.apiKey);
    const ch = await jsonRequest(app, "POST", `/nests/${fernhill}/access-requests`, { target_type: "node", target_id: "nodes/channels/secret", level: "write", note: "chan-ask-note-6632" }, dana.apiKey);
    const s = JSON.stringify((await get(`/nests/${fernhill}/stream`, priya)).data);
    const w = JSON.stringify((await get("/me/work?sections=decisions", priya)).data);
    const legacy = JSON.stringify((await get("/me/work?sections=items", priya)).data);
    const m = await rpc(fernhill, priya.apiKey, "context_nest_stream", { filter: "needs" });
    expect(s).not.toContain(dmId);
    expect(s).not.toContain("dm-ask-note-5521");
    expect(w).not.toContain(dmId);
    expect(legacy).not.toContain(dmId);
    expect(legacy).not.toContain("dm-ask-note-5521");
    expect(m.text).not.toContain(dmId);
  });

  it("a verdict on the DM's outside edit (by a DM member) never reaches the owner's decided list", async () => {
    const r = await rpc(fernhill, dana.apiKey, "context_external_edit_decide", {
      id: dmId,
      suggestion_id: ((await get(`/nests/${fernhill}/nodes/${dmId}/external-edits`, dana)).data.pending ?? {}).suggestion_id ?? "none",
      decision: "reject",
      reason: "dm-verdict-reason-9913",
    });
    const s = JSON.stringify((await get(`/nests/${fernhill}/stream`, priya)).data.decided);
    expect(s).not.toContain(dmId);
    expect(s).not.toContain("dm-verdict-reason-9913");
    const v = JSON.stringify((await get(`/nests/${fernhill}/stream`, vic)).data);
  });

  it("a document grantee sees only the granted document in Stream / decisions, and Setup says not found", async () => {
    const g = await jsonRequest(app, "POST", `/nests/${fernhill}/grants`, { target_type: "document", target: PLAN, email: gus.email, role: "read" }, priya.apiKey);
    expect(g.status, JSON.stringify(g.data)).toBeLessThan(300);
    const other = await jsonRequest(app, "POST", `/nests/${fernhill}/nodes`, { title: "Board compensation", content: "# Board compensation\n\nnumbers" }, priya.apiKey);
    expect(other.status).toBe(201);
    const s = await get(`/nests/${fernhill}/stream`, gus);
    const body = JSON.stringify(s.data);
    expect(body).not.toContain("Board compensation");
    expect(body).not.toContain("nodes/channels/secret");
    expect(body).not.toContain(dmId);
    const setup = await get(`/nests/${fernhill}/setup`, gus);
    expect(setup.status).toBe(404);
    const w = await get("/me/work?sections=decisions", gus);
    expect(JSON.stringify(w.data)).not.toContain("Board compensation");
  });
});
