/**
 * New → App (PO-1617): the payloads, the three-step create and the starter
 * app's script. The script runs here against a small fake DOM: it must list
 * rows, post a nest-write with the frame token, and say plainly when the data
 * is withheld or when it cannot write.
 */
import { describe, it, expect } from "vitest";
import {
  APP_TABLE_HEADER,
  APP_TAG,
  StarterAppError,
  appStarterOffered,
  appTitles,
  createStarterApp,
  starterAppHtml,
  starterViewPayload,
  viewTypeLabel,
  type NodePayload,
} from "./app-starter";

// ── a fake create endpoint ────────────────────────────────────────────────
function fakeCreate(opts: { taken?: string[]; failOn?: (p: NodePayload) => string | null } = {}) {
  const taken = new Set(opts.taken ?? []);
  const calls: NodePayload[] = [];
  const create = async (p: NodePayload) => {
    calls.push(p);
    const fail = opts.failOn?.(p);
    if (fail) throw Object.assign(new Error(fail), { status: 400 });
    if (taken.has(p.title)) throw Object.assign(new Error("A document already exists"), { status: 409 });
    taken.add(p.title);
    return { node: { id: `nodes/${p.title.toLowerCase().replace(/\s+/g, "-")}` } };
  };
  return { create, calls };
}

describe("EX-1: New → App makes a table, a page and a view, in that order", () => {
  it("the table is empty with a key column; the view binds it with write_to and the view:app tag", async () => {
    const { create, calls } = fakeCreate();
    const out = await createStarterApp(create, "  Leads ", { folder: "sales" });
    expect(calls.map((c) => [c.type, c.title])).toEqual([
      ["table", "Leads data"],
      ["artifact", "Leads page"],
      ["view", "Leads"],
    ]);
    expect(calls[0].content).toBe(APP_TABLE_HEADER);
    expect(APP_TABLE_HEADER.split(",")[0]).toMatch(/:key$/);
    expect(calls.every((c) => c.folder === "sales")).toBe(true);
    expect(calls[2].tags).toEqual([APP_TAG]);
    expect(APP_TAG).toBe("view:app");
    expect(calls[2].view).toEqual({
      blocks: [
        { id: "d", data: { binding: "nodes/leads-data" } },
        { id: "h", html: { ref: "nodes/leads-page", data_from: ["d"], write_to: ["d"] } },
      ],
    });
    expect(out).toEqual({ viewId: "nodes/leads", tableId: "nodes/leads-data", artifactId: "nodes/leads-page", title: "Leads" });
  });

  it("the view's intro names the table and the page by title", () => {
    const p = starterViewPayload("Leads", { tableId: "nodes/a", tableTitle: "Leads data", artifactId: "nodes/b", pageTitle: "Leads page" });
    expect(p.content).toContain('"Leads data"');
    expect(p.content).toContain('"Leads page"');
  });

  it("a blank name makes nothing", async () => {
    const { create, calls } = fakeCreate();
    await expect(createStarterApp(create, "   ")).rejects.toBeInstanceOf(StarterAppError);
    expect(calls).toEqual([]);
  });
});

describe("EX-3: a title in use gets the next number", () => {
  it("Leads is taken: all three become Leads 2", async () => {
    const { create, calls } = fakeCreate({ taken: ["Leads data"] });
    const out = await createStarterApp(create, "Leads");
    expect(calls.filter((c) => c.title !== "Leads data").map((c) => c.title)).toEqual(["Leads 2 data", "Leads 2 page", "Leads 2"]);
    expect(out.title).toBe("Leads 2");
  });

  it("Leads is taken: the Leads 2 page's heading says Leads 2, not Leads (E2E run 2026-12-09)", async () => {
    const { create, calls } = fakeCreate({ taken: ["Leads data"] });
    await createStarterApp(create, "Leads");
    const page = calls.find((c) => c.title === "Leads 2 page");
    expect(page?.content).toContain("<h1>Leads 2</h1>");
    expect(page?.content).toContain("<title>Leads 2</title>");
  });

  it("only the view's title is taken: the table and page keep the plain name", async () => {
    const { create } = fakeCreate({ taken: ["Leads"] });
    const out = await createStarterApp(create, "Leads");
    expect(out).toMatchObject({ tableId: "nodes/leads-data", artifactId: "nodes/leads-page", viewId: "nodes/leads-2", title: "Leads 2" });
  });

  it("appTitles numbers from 2", () => {
    expect(appTitles("Leads")).toEqual({ view: "Leads", table: "Leads data", page: "Leads page" });
    expect(appTitles("Leads", 3)).toEqual({ view: "Leads 3", table: "Leads 3 data", page: "Leads 3 page" });
  });
});

describe("only a title clash moves to the next number (#683 review)", () => {
  it("a 409 for any other reason is not retried: it stops at once and says why", async () => {
    const calls: NodePayload[] = [];
    const create = async (p: NodePayload) => {
      calls.push(p);
      throw Object.assign(new Error("This nest is being moved. Try again in a minute."), { status: 409 });
    };
    const err = await createStarterApp(create, "Leads").catch((e) => e);
    expect(err).toBeInstanceOf(StarterAppError);
    expect(String(err.message)).toMatch(/being moved/);
    expect(calls).toHaveLength(1);
  });
});

describe("EX-6: App needs tables, artifacts and views on the server", () => {
  it("offered only when all three are on", () => {
    const on = { typeTableEnabled: true, typeArtifactEnabled: true, typeViewEnabled: true };
    expect(appStarterOffered(on)).toBe(true);
    expect(appStarterOffered({ ...on, typeTableEnabled: false })).toBe(false);
    expect(appStarterOffered({ ...on, typeArtifactEnabled: false })).toBe(false);
    expect(appStarterOffered({ ...on, typeViewEnabled: false })).toBe(false);
  });
});

describe("EX-7: a view with an html block is labelled App", () => {
  it("App with an html block, View without", () => {
    expect(viewTypeLabel(true)).toBe("App");
    expect(viewTypeLabel(false)).toBe("View");
  });
});

describe("EX-8: a failed step says what was made and opens nothing", () => {
  it("the page create fails after the table was made", async () => {
    const { create } = fakeCreate({ failOn: (p) => (p.type === "artifact" ? "Artifact nodes are turned off." : null) });
    const err = await createStarterApp(create, "Leads").catch((e) => e);
    expect(err).toBeInstanceOf(StarterAppError);
    expect(err.made).toEqual(["Leads data"]);
    expect(err.message).toContain("Artifact nodes are turned off.");
    expect(err.message).toContain("Leads data");
  });
});

// ── the starter app's script, run against a fake DOM ─────────────────────
type El = {
  id?: string;
  tag: string;
  textContent: string;
  value: string;
  disabled: boolean;
  style: Record<string, string>;
  children: El[];
  listeners: Record<string, (ev: any) => void>;
  appendChild: (c: El) => El;
  addEventListener: (t: string, f: (ev: any) => void) => void;
  reset: () => void;
};
function el(tag: string, id?: string): El {
  const e: El = {
    id,
    tag,
    textContent: "",
    value: "",
    disabled: false,
    style: {},
    children: [],
    listeners: {},
    appendChild: (c) => (e.children.push(c), c),
    addEventListener: (t, f) => void (e.listeners[t] = f),
    reset: () => undefined,
  };
  return e;
}

function runStarter(nestData: unknown, token: string | null) {
  const html = starterAppHtml("Leads");
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
  const ids: Record<string, El> = {};
  for (const id of ["note", "rows", "add", "save", "title", "notes"]) ids[id] = el(id === "rows" ? "ul" : "x", id);
  if (nestData !== undefined) ids["nest-data"] = Object.assign(el("script"), { textContent: JSON.stringify(nestData) });
  if (token !== null) ids["nest-write-token"] = Object.assign(el("script"), { textContent: JSON.stringify(token) });
  const posted: any[] = [];
  const parent = { postMessage: (m: any, t: string) => posted.push({ m, t }) };
  const winListeners: Record<string, (ev: any) => void> = {};
  const document = { getElementById: (id: string) => ids[id] ?? null, createElement: (t: string) => el(t) };
  const window = { parent, addEventListener: (t: string, f: (ev: any) => void) => void (winListeners[t] = f) };
  new Function("document", "window", script)(document, window);
  const submit = (title: string, notes = "") => {
    ids.title.value = title;
    ids.notes.value = notes;
    ids.save.listeners.click({});
  };
  const reply = (m: any) => winListeners.message({ source: parent, data: { type: "nest-write-result", ...m } });
  return { ids, posted, submit, reply, rows: () => ids.rows.children.map((c) => c.textContent) };
}

const DATA = { d: { ok: true, kind: "data", columns: ["id", "title", "notes"], rows: [{ id: "r1", title: "Acme", notes: "" }] } };

describe("the starter app (EX-2, EX-4)", () => {
  it("loads nothing from the network, has no <form> (the frame has no allow-forms), and reads nest-data and the write token", () => {
    const html = starterAppHtml("Leads <b>");
    expect(html).not.toMatch(/<form/i);
    expect(html).not.toMatch(/\s(src|href)=/i);
    expect(html).toContain('getElementById("nest-data")');
    expect(html).toContain("nest-write-token");
    expect(html).toContain("<title>Leads &lt;b&gt;</title>");
  });

  it("EX-2: lists the rows and posts an append with the token to its parent", () => {
    const s = runStarter(DATA, "t".repeat(24));
    expect(s.rows()).toEqual(["Acme"]);
    s.submit("Globex", "warm");
    expect(s.posted).toHaveLength(1);
    const { m, t } = s.posted[0];
    expect(t).toBe("*");
    expect(m).toMatchObject({ type: "nest-write", block: "d", token: "t".repeat(24) });
    expect(m.ops).toHaveLength(1);
    expect(m.ops[0]).toMatchObject({ op: "append", row: { title: "Globex", notes: "warm" } });
    expect(m.ops[0].row.id).toBe(m.id);
    s.reply({ ok: true, block: "d", status: 200, state: "published" });
    expect(s.rows()).toEqual(["Acme", "Globex"]);
  });

  it("a write that lands as a draft says it was sent for review and adds nothing", () => {
    const s = runStarter(DATA, "t".repeat(24));
    s.submit("Globex");
    s.reply({ ok: true, state: "draft", review_id: "x" });
    expect(s.rows()).toEqual(["Acme"]);
    expect(s.ids.note.textContent).toMatch(/Sent for review/);
  });

  it("a refused write says so", () => {
    const s = runStarter(DATA, "t".repeat(24));
    s.submit("Globex");
    s.reply({ ok: false, status: 403, error: "forbidden" });
    expect(s.ids.note.textContent).toMatch(/Could not add it/);
  });

  it("EX-4: withheld data (a draft not yet approved) says so and hides the form", () => {
    const s = runStarter({ d: { ok: false, kind: "data", error: "withheld" } }, null);
    expect(s.ids.note.textContent).toMatch(/once the view and this page are published/);
    expect(s.ids.add.style.display).toBe("none");
    expect(s.rows()).toEqual([]);
  });

  it("no write token (a reader): rows show, the form is hidden", () => {
    const s = runStarter(DATA, null);
    expect(s.rows()).toEqual(["Acme"]);
    expect(s.ids.add.style.display).toBe("none");
    expect(s.ids.note.textContent).toMatch(/not add to it/);
  });

  it("opened on its own (no nest-data) it points to the view", () => {
    const s = runStarter(undefined, null);
    expect(s.ids.note.textContent).toMatch(/through its view/);
  });
});
