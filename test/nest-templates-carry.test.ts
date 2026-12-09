/**
 * PO-1618: templates carry tables, views (dashboards and apps) and artifacts.
 *
 * A template is a seed. The fixture template (test/fixtures/templates/
 * team-tracker) carries a requests table with two sample rows, an HTML app and
 * a dashboard view whose blocks name the template's own table and app. It is
 * published into a governed seed-library nest the way a person would, and
 * applied through create-nest, POST /surfaces/seeds/apply and MCP. Each `it`
 * names the ticket example (EX-n) it covers.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";
import { readFixture, publishFixture, withId, type Fixture } from "./template-fixture.js";
import { parseManifest, rewireView, SeedInvalidError } from "../src/surfaces/services/seed-format.js";

type User = { apiKey: string; userId: string; email: string; cookie: string };
let app: any;
let env: { cleanup: () => Promise<void> } | undefined;
let root: User; // server admin, owns the library
let olivia: User; // nest owner, reads the library
let carol: User; // nest admin who cannot read the library
let ed: User; // editor (not admin) of olivia's nest
let L: string;
let base: Fixture;

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
async function mcpCall(nestId: string, name: string, args: Record<string, unknown>, apiKey: string) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json") ? await res.json() : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  return { text: String(body?.result?.content?.[0]?.text ?? ""), data: body?.result?.structuredContent, isError: !!body?.result?.isError };
}
async function newNest(owner: User, name = `Nest ${randomUUID().slice(0, 6)}`, recipe?: string) {
  const r = await jsonRequest(app, "POST", "/nests", { name, ...(recipe ? { recipe } : {}) }, owner.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return { id: r.data.nest.id as string, recipe: r.data.recipe };
}
const apply = (nestId: string, body: Record<string, unknown>, who: User) => jsonRequest(app, "POST", "/surfaces/seeds/apply", { nest_id: nestId, library_nest_id: L, ...body }, who.apiKey);
async function readDoc(nestId: string, id: string): Promise<{ body: string; type: string; view: any } | null> {
  const { engineCache } = await import("../src/nodes/engine.js");
  try {
    const { storage } = await engineCache.get(nestId);
    const d = await storage.readDocument(id);
    return { body: String(d.body ?? ""), type: String(d.frontmatter.type ?? "document"), view: (d.frontmatter as any).view };
  } catch {
    return null;
  }
}
const carriedItems = (items: any[]) => items.filter((i) => ["table", "view", "artifact"].includes(i.kind));
/** Publish a variant of the fixture under a new id, with `edit` applied to its files. */
async function variant(id: string, edit: (f: Fixture) => void = () => {}, opts: { draft?: string[] } = {}) {
  const f = withId(base, id);
  edit(f);
  await publishFixture(L, f, root.email, opts);
  await settleSeals();
  return f;
}

beforeAll(async () => {
  process.env.FEATURE_SURFACES = "true";
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  env = setupTestEnv() as any;
  app = await createTestApp("key", { superAdmins: ["root@tpl.test"] });
  root = await registerUser(app, "root@tpl.test", "Root");
  olivia = await registerUser(app, "olivia@tpl.test", "Olivia");
  await resetAuthRateLimit();
  carol = await registerUser(app, "carol@tpl.test", "Carol");
  await resetAuthRateLimit();
  ed = await registerUser(app, "ed@tpl.test", "Ed");
  await resetAuthRateLimit();
  L = (await newNest(root, "Template library")).id;
  await jsonRequest(app, "POST", `/nests/${L}/collaborators`, { email: olivia.email, permission: "read" }, root.apiKey);
  await jsonRequest(app, "PATCH", `/nests/${L}/settings`, { stewardship_enabled: true, allow_self_approve: true }, root.apiKey);
  const s = await jsonRequest(app, "PATCH", "/surfaces/settings", { seed_library_nests: [L] }, root.apiKey);
  expect(s.status, JSON.stringify(s.data)).toBe(200);
  base = readFixture("team-tracker");
  await publishFixture(L, base, root.email);
  await settleSeals();
}, 120_000);
afterAll(async () => {
  for (const k of ["FEATURE_SURFACES", "FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION"]) delete process.env[k];
  delete process.env.TYPE_ARTIFACT_ENABLED;
  await env?.cleanup?.();
});

// ─── the manifest and the rewiring, pure ─────────────────────────────────────

describe("the manifest lists tables, artifacts and views (pure)", () => {
  const head = (lists: string) => `---\nid: t1\nversion: 1\ntitle: T\nfolders:\n  - { path: work/, purpose: x }\n${lists}---\n`;
  it("parses the three lists with the nodes' id and target rules", () => {
    const m = parseManifest(head("tables: [seeds/t1/work/a]\nartifacts: [{ id: seeds/t1/work/b, target: work/page }]\nviews: [seeds/t1/work/c]\n"));
    expect(m.tables).toEqual([{ id: "seeds/t1/work/a", target: "work/a" }]);
    expect(m.artifacts).toEqual([{ id: "seeds/t1/work/b", target: "work/page" }]);
    expect(m.views).toEqual([{ id: "seeds/t1/work/c", target: "work/c" }]);
    expect(m.nodes).toEqual([]);
  });
  it("refuses an undeclared folder, a target used twice across lists, and CONTEXT.md as a table", () => {
    const refuse = (text: string, re: RegExp) => expect(() => parseManifest(text)).toThrow(re);
    refuse(head("tables: [seeds/t1/other/a]\n"), /doesn't declare/);
    refuse(head("tables: [seeds/t1/work/a]\nviews: [{ id: seeds/t1/work/c, target: work/a }]\n"), /two nodes target/);
    refuse(head("tables: [{ id: seeds/t1/work/a, target: context }]\n"), /can't be the nest instructions/);
  });
  it("rewires refs, contextnest:// refs and selector atoms that name the template; leaves the nest's own ids", () => {
    const targets = new Map([
      ["work/a", "work/a"],
      ["work/b", "pages/b"],
    ]);
    const out = rewireView(
      {
        blocks: [
          { id: "d", data: { binding: "nodes/seeds/t1/work/a" } },
          { html: { ref: "contextnest://nodes/seeds/t1/work/b", data_from: ["d"] } },
          { md: { ref: "nodes/handbook" } },
          { list: { select: "#request nodes/seeds/t1/work/a" } },
        ],
      },
      "t1",
      targets,
      "v",
    ) as any;
    expect(out.blocks[0].data.binding).toBe("nodes/work/a");
    expect(out.blocks[1].html.ref).toBe("contextnest://nodes/pages/b");
    expect(out.blocks[2].md.ref).toBe("nodes/handbook");
    expect(out.blocks[3].list.select).toBe("#request nodes/work/a");
  });
  it("refuses a ref to nothing the template carries, or into another template", () => {
    const t = new Map([["work/a", "work/a"]]);
    expect(() => rewireView({ blocks: [{ md: { ref: "nodes/seeds/t1/work/zzz" } }] }, "t1", t, "v")).toThrow(SeedInvalidError);
    expect(() => rewireView({ blocks: [{ md: { ref: "nodes/seeds/other/work/a" } }] }, "t1", t, "v")).toThrow(/another template/);
  });
  it("maps a folder selector path for path; refuses one whose items move or that holds nothing carried", () => {
    const sel = (s: string, t: Map<string, string>) => (rewireView({ blocks: [{ list: { select: s } }] }, "t1", t, "v") as any).blocks[0].list.select;
    expect(sel("nodes/seeds/t1/work/*", new Map([["work/a", "work/a"]]))).toBe("nodes/work/*");
    expect(() => sel("nodes/seeds/t1/work/*", new Map([["work/a", "pages/a"]]))).toThrow(/keep their paths/);
    expect(() => sel("nodes/seeds/t1/typo/*", new Map([["work/a", "work/a"]]))).toThrow(/keep their paths/);
  });
});

// ─── apply ───────────────────────────────────────────────────────────────────

describe("a nest created from the template gets its table, dashboard and app", () => {
  let N: string;
  let created: any;
  beforeAll(async () => {
    const n = await newNest(olivia, "Acme Ops", `${L}:team-tracker`);
    N = n.id;
    created = n.recipe;
  });

  it("EX-1: the table (2 rows), the artifact and the view exist, the view rewired to the new nest's ids", async () => {
    expect(created.status, JSON.stringify(created)).toBe("applied");
    expect(carriedItems(created.items).map((i: any) => [i.kind, i.target, i.action])).toEqual([
      ["table", "nodes/work/requests", "created"],
      ["artifact", "nodes/work/requests-app", "created"],
      ["view", "nodes/work/dashboard", "created"],
    ]);
    const table = await readDoc(N, "nodes/work/requests");
    expect(table?.type).toBe("table");
    expect(table?.body.trim().split("\n")).toHaveLength(3);
    expect((await readDoc(N, "nodes/work/requests-app"))?.type).toBe("artifact");
    const view = await readDoc(N, "nodes/work/dashboard");
    expect(view?.type).toBe("view");
    expect(view?.view.blocks[0].data.binding).toBe("nodes/work/requests");
    expect(view?.view.blocks[1].html.ref).toBe("contextnest://nodes/work/requests-app");
    expect(view?.view.blocks[1].html.write_to).toEqual(["d"]);
    expect(view?.view.blocks[2].list.select).toBe("#request");
    expect(JSON.stringify(view?.view)).not.toContain("seeds/");
  });

  it("EX-2: the dashboard shows the new nest's table rows", async () => {
    const res = await app.request(`/nests/${N}/nodes/nodes/work/dashboard/view/hosted`, { headers: { Authorization: `Bearer ${olivia.apiKey}` } });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Laptop");
    expect(html).toContain("Badge");
  });

  it("EX-3: applying again changes nothing (already_applied)", async () => {
    const r = await apply(N, { seed_id: "team-tracker" }, olivia);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.status).toBe("already_applied");
    expect(carriedItems(r.data.items).every((i: any) => i.action === "unchanged")).toBe(true);
  });

  it("EX-4, EX-5: a person's table and view edits are kept; an untouched artifact waits for upgrade, then updates", async () => {
    const NODES = await import("../src/nodes/service.js");
    await NODES.updateNode(N, "nodes/work/requests", { content: "id:key,title,status\nR-1,Laptop,closed\nR-2,Badge,done" }, olivia.email);
    const v = (await readDoc(N, "nodes/work/dashboard"))!.view;
    await NODES.updateNode(N, "nodes/work/dashboard", { view: { ...v, blocks: v.blocks.slice(0, 2) } }, olivia.email);
    // v2 of the template: every item changes.
    base.yaml = base.yaml.replace("version: 1", "version: 2");
    for (const it of base.items) it.body = it.type === "table" ? `${it.body}\nR-3,Desk,open` : it.type === "artifact" ? it.body.replace("<h1>Requests</h1>", "<h1>All requests</h1>") : `${it.body}\n\nVersion 2.`;
    await publishFixture(L, base, root.email);
    await settleSeals();
    const r1 = await apply(N, { seed_id: "team-tracker" }, olivia);
    const byKind = (items: any[]) => Object.fromEntries(carriedItems(items).map((i: any) => [i.kind, i.action]));
    expect(byKind(r1.data.items)).toEqual({ table: "kept_human_edit", artifact: "upgrade_available", view: "kept_human_edit" });
    expect((await readDoc(N, "nodes/work/requests-app"))!.body).not.toContain("All requests");
    const r2 = await apply(N, { seed_id: "team-tracker", upgrade: true }, olivia);
    expect(byKind(r2.data.items)).toEqual({ table: "kept_human_edit", artifact: "updated", view: "kept_human_edit" });
    expect((await readDoc(N, "nodes/work/requests-app"))!.body).toContain("All requests");
    expect((await readDoc(N, "nodes/work/requests"))!.body).toContain("closed");
    expect((await readDoc(N, "nodes/work/dashboard"))!.view.blocks).toHaveLength(2);
  });
});

describe("validation is all-or-nothing before any write", () => {
  it("EX-6: a view block that names nothing the template carries → 422, nothing written", async () => {
    await variant("bad-ref", (f) => {
      const v = f.items.find((i) => i.type === "view")!;
      (v.view as any).blocks.push({ md: { ref: "nodes/seeds/bad-ref/work/missing" } });
    });
    const { id: N } = await newNest(olivia);
    const r = await apply(N, { seed_id: "bad-ref" }, olivia);
    expect(r.status).toBe(422);
    expect(r.data.error).toMatch(/block 4.*names nothing the template carries/);
    expect(await readDoc(N, "nodes/work/requests")).toBeNull();
    const { vaultFolderExists } = await import("../src/nodes/service.js");
    expect(await vaultFolderExists(N, "work")).toBe(false);
  });

  it("EX-7: a table header with an unknown column type → 422 naming it, nothing written", async () => {
    await variant("bad-table", (f) => {
      const t = f.items.find((i) => i.type === "table")!;
      t.body = "id:key,cost:money\nR-1,4";
    });
    const { id: N } = await newNest(olivia);
    const r = await apply(N, { seed_id: "bad-table" }, olivia);
    expect(r.status).toBe(422);
    expect(r.data.error).toMatch(/money/);
    expect(await readDoc(N, "nodes/work/requests")).toBeNull();
  });

  it("EX-13: a template whose view is still a draft in the library is not offered and does not apply", async () => {
    await variant("half-done", () => {}, { draft: ["work/dashboard"] });
    const recipes = await jsonRequest(app, "GET", "/recipes", undefined, olivia.apiKey);
    expect(recipes.data.recipes.map((r: any) => r.id)).not.toContain(`${L}:half-done`);
    const { id: N } = await newNest(olivia);
    const r = await apply(N, { seed_id: "half-done" }, olivia);
    expect(r.status).toBe(422);
    expect(r.data.error).toMatch(/missing/);
  });
});

describe("governance, dry run, server flags", () => {
  it("EX-8: on a governed nest the table, view and artifact land as drafts, each said so", async () => {
    const { id: N } = await newNest(olivia);
    await jsonRequest(app, "PATCH", `/nests/${N}/settings`, { stewardship_enabled: true, allow_self_approve: false }, olivia.apiKey);
    const r = await apply(N, { seed_id: "team-tracker" }, olivia);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const carried = carriedItems(r.data.items);
    expect(carried).toHaveLength(3);
    expect(carried.every((i: any) => i.draft === true)).toBe(true);
    expect(r.data.drafts).toBeGreaterThanOrEqual(3);
  });

  it("EX-9: dry run lists the three items as create with an excerpt, and writes nothing", async () => {
    const { id: N } = await newNest(olivia);
    const r = await apply(N, { seed_id: "team-tracker", dry_run: true }, olivia);
    expect(r.data.status).toBe("dry_run");
    const carried = carriedItems(r.data.items);
    expect(carried.map((i: any) => i.action)).toEqual(["create", "create", "create"]);
    expect(carried.every((i: any) => typeof i.excerpt === "string" && i.excerpt.length > 0)).toBe(true);
    expect(await readDoc(N, "nodes/work/requests")).toBeNull();
  });

  it("EX-10: with artifacts off the artifact is skipped with a note; the rest is created", async () => {
    process.env.TYPE_ARTIFACT_ENABLED = "false";
    try {
      const { id: N } = await newNest(olivia);
      const r = await apply(N, { seed_id: "team-tracker" }, olivia);
      const a = r.data.items.find((i: any) => i.kind === "artifact");
      expect(a.action).toBe("skipped");
      expect(a.note).toMatch(/TYPE_ARTIFACT_ENABLED/);
      expect((await readDoc(N, "nodes/work/requests"))?.type).toBe("table");
      expect(await readDoc(N, "nodes/work/requests-app")).toBeNull();
    } finally {
      delete process.env.TYPE_ARTIFACT_ENABLED;
    }
  });

  it("with tables off the table is skipped and the dashboard says it misses it", async () => {
    process.env.TYPE_TABLE_ENABLED = "false";
    try {
      const { id: N } = await newNest(olivia);
      const r = await apply(N, { seed_id: "team-tracker" }, olivia);
      const t = r.data.items.find((i: any) => i.kind === "table");
      const v = r.data.items.find((i: any) => i.kind === "view");
      expect(t.action).toBe("skipped");
      expect(v.action).toBe("created");
      expect(v.note).toMatch(/nodes\/work\/requests\b.*not created/);
      expect(await readDoc(N, "nodes/work/requests")).toBeNull();
    } finally {
      delete process.env.TYPE_TABLE_ENABLED;
    }
  });
});

describe("access", () => {
  it("EX-11: an admin of her own nest who cannot read the library gets 404, nothing written", async () => {
    const { id: N } = await newNest(carol);
    const r = await apply(N, { seed_id: "team-tracker" }, carol);
    expect(r.status).toBe(404);
    expect(await readDoc(N, "nodes/work/requests")).toBeNull();
  });

  it("EX-12: an editor (not admin) of the nest gets 403, nothing written", async () => {
    const { id: N } = await newNest(olivia);
    await jsonRequest(app, "POST", `/nests/${N}/collaborators`, { email: ed.email, permission: "write" }, olivia.apiKey);
    await jsonRequest(app, "POST", `/nests/${L}/collaborators`, { email: ed.email, permission: "read" }, root.apiKey);
    const r = await apply(N, { seed_id: "team-tracker" }, ed);
    expect(r.status).toBe(403);
    expect(await readDoc(N, "nodes/work/requests")).toBeNull();
  });
});

describe("the picker and MCP", () => {
  it("EX-14: the recipe card says what the template gives: 1 table, 1 app, and its page", async () => {
    const r = await jsonRequest(app, "GET", "/recipes", undefined, olivia.apiKey);
    const t = r.data.recipes.find((x: any) => x.id === `${L}:team-tracker`);
    expect(t.gets.tables).toEqual(["Requests"]);
    expect(t.gets.views).toEqual([{ title: "Dashboard", app: true }]);
    expect(t.gets.artifacts).toEqual(["Requests app"]);
    expect(t.source).toBe("library");
  });

  it("EX-15: MCP context_surfaces_seed_apply dry run gives the same items as REST", async () => {
    const { id: N } = await newNest(olivia);
    const rest = await apply(N, { seed_id: "team-tracker", dry_run: true }, olivia);
    const mcp = await mcpCall(N, "context_surfaces_seed_apply", { seed_id: "team-tracker", library_nest_id: L, dry_run: true }, olivia.apiKey);
    expect(mcp.isError, mcp.text).toBe(false);
    expect(mcp.data.items).toEqual(rest.data.items);
  });
});
