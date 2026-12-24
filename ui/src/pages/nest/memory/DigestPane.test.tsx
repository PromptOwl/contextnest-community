/**
 * The Forget digest pane (PR #819 review; PO-1877): R4, a digest whose lines
 * are all withdrawn can be closed; R3-ui, a line that could not be applied is
 * named with its reason and never counted as kept.
 *
 * vitest runs in node and the repo ships no DOM library, so the least DOM that
 * react-dom needs to mount, update and click is installed below (the same
 * approach as MentionInviteHost.test.tsx).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dom = vi.hoisted(() => {
  class N {
    parentNode: N | null = null;
    childNodes: N[] = [];
    listeners: Array<{ type: string; fn: (e: any) => void; capture: boolean }> = [];
    attrs = new Map<string, string>();
    style: any = { setProperty() {} };
    namespaceURI = "http://www.w3.org/1999/xhtml";
    data = "";
    constructor(
      public nodeType: number,
      public nodeName: string,
      public ownerDocument: any,
    ) {}
    get tagName() {
      return this.nodeName;
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get lastChild() {
      return this.childNodes[this.childNodes.length - 1] ?? null;
    }
    get nextSibling() {
      const s = this.parentNode?.childNodes ?? [];
      return s[s.indexOf(this) + 1] ?? null;
    }
    get nodeValue() {
      return this.data;
    }
    set nodeValue(v: string) {
      this.data = v;
    }
    get textContent(): string {
      return this.nodeType === 3 ? this.data : this.childNodes.map((c) => c.textContent).join("");
    }
    set textContent(v: string) {
      this.childNodes = [];
      if (v) this.appendChild(this.ownerDocument.createTextNode(v));
    }
    appendChild(c: N) {
      return this.insertBefore(c, null);
    }
    insertBefore(c: N, ref: N | null) {
      c.parentNode?.removeChild(c);
      this.childNodes.splice(ref ? this.childNodes.indexOf(ref) : this.childNodes.length, 0, c);
      c.parentNode = this;
      return c;
    }
    removeChild(c: N) {
      this.childNodes = this.childNodes.filter((x) => x !== c);
      c.parentNode = null;
      return c;
    }
    contains(n: N | null) {
      for (let x = n; x; x = x.parentNode) if (x === this) return true;
      return false;
    }
    setAttribute(k: string, v: unknown) {
      this.attrs.set(k, String(v));
    }
    getAttribute(k: string) {
      return this.attrs.get(k) ?? null;
    }
    hasAttribute(k: string) {
      return this.attrs.has(k);
    }
    removeAttribute(k: string) {
      this.attrs.delete(k);
    }
    addEventListener(type: string, fn: any, opts?: any) {
      this.listeners.push({ type, fn, capture: opts === true || !!opts?.capture });
    }
    removeEventListener(type: string, fn: any) {
      this.listeners = this.listeners.filter((l) => l.type !== type || l.fn !== fn);
    }
    focus() {}
    click() {
      const e: any = { type: "click", target: this, bubbles: true, cancelable: true, button: 0, timeStamp: Date.now(), preventDefault() {}, stopPropagation() {} };
      const path: N[] = [];
      for (let n: N | null = this; n; n = n.parentNode) path.push(n);
      for (const n of [...path].reverse()) for (const l of n.listeners) if (l.type === "click" && l.capture) l.fn(e);
      for (const n of path) for (const l of n.listeners) if (l.type === "click" && !l.capture) l.fn(e);
    }
  }
  const document: any = new N(9, "#document", null);
  document.createElement = (t: string) => new N(1, t.toUpperCase(), document);
  document.createElementNS = (ns: string, t: string) => Object.assign(new N(1, t, document), { namespaceURI: ns });
  document.createTextNode = (t: string) => Object.assign(new N(3, "#text", document), { data: t });
  document.documentElement = document.appendChild(document.createElement("html"));
  document.body = document.documentElement.appendChild(document.createElement("body"));
  document.activeElement = document.body;
  const win: any = { document, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {}, location: { href: "http://localhost/", protocol: "http:", pathname: "/", search: "", hash: "", origin: "http://localhost" } };
  document.defaultView = win.window = win;
  Object.assign(globalThis, { window: win, document, IS_REACT_ACT_ENVIRONMENT: true });
  (globalThis as any).navigator ??= { userAgent: "node" }; // Node 20 (CI) has none, and react-dom reads it
  return { document, N };
});

const api = vi.hoisted(() => ({ getForgetDigest: vi.fn(), decideForgetDigest: vi.fn(), restoreRetiredNote: vi.fn(), markNotificationsRead: vi.fn() }));
vi.mock("../../../lib/api", async (original) => ({ ...(await original<object>()), ...api }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { act } from "react-dom/test-utils";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DigestPane } from "./DigestPane";
import type { MemoryDigest, MemoryDigestLine } from "../../../lib/api";

type El = InstanceType<typeof dom.N>;
let root: Root | null = null;
let page: El;
let qc: QueryClient;

const all = (id: string, from: El = page): El[] => [...(from.attrs.get("data-testid") === id ? [from] : []), ...from.childNodes.flatMap((c) => all(id, c))];
const one = (id: string) => {
  const found = all(id);
  expect(found, `one [data-testid="${id}"] in: ${page.textContent}`).toHaveLength(1);
  return found[0];
};
/** Let pending promises (the query, the decide call) settle and React re-render. */
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

const line = (id: string, title: string, over: Partial<MemoryDigestLine> = {}): MemoryDigestLine => ({
  id,
  node_id: `nodes/pricing/${id}`,
  verdict: "retire",
  title,
  path: "/pricing",
  reason: "Superseded.",
  ticked: true,
  can_tick: true,
  ...over,
});
const digest = (lines: MemoryDigestLine[]): MemoryDigest => ({
  id: "d1",
  nest_id: "n1",
  status: "pending",
  rule_name: "Superseded pricing notes",
  headline: "This rule proposes retiring notes.",
  can_decide: true,
  lines,
});

async function open(d: MemoryDigest) {
  api.getForgetDigest.mockResolvedValue({ request: d });
  await act(async () => {
    root!.render(
      <QueryClientProvider client={qc}>
        <DigestPane summary={d} />
      </QueryClientProvider>,
    );
  });
  await settle();
  expect(all("memory-digest-line")).toHaveLength(d.lines.length);
}

beforeEach(() => {
  vi.clearAllMocks();
  page = dom.document.body.appendChild(dom.document.createElement("div"));
  root = createRoot(page as any);
  qc = new QueryClient();
});
afterEach(async () => {
  await act(async () => root!.unmount());
  qc.clear();
  dom.document.body.removeChild(page);
});

describe("PO-1877 DigestPane", () => {
  it('R4 every line is withdrawn: an enabled "Close digest" button; clicking it approves nothing and closes the digest', async () => {
    const withdrawn = { can_tick: false, withdrawn: true, withdrawn_text: "Withdrawn: Dana edited it on Dec 15, after the verdict. It will be judged again on the next run." };
    await open(digest([line("l1", "Q3 pricing", withdrawn), line("l2", "Q4 pricing", withdrawn)]));

    const button = one("memory-digest-approve");
    expect(button.textContent).toBe("Close digest");
    expect(button.hasAttribute("disabled")).toBe(false);

    api.decideForgetDigest.mockResolvedValue({ outcomes: ["l1", "l2"].map((id) => ({ line_id: id, node_id: `nodes/pricing/${id}`, outcome: "withdrawn" })) });
    act(() => button.click());
    await settle();
    expect(api.decideForgetDigest.mock.calls).toEqual([["n1", "d1", []]]);
    one("memory-digest-done");
    expect(all("memory-digest-approve")).toHaveLength(0);
  });

  it('R3-ui after deciding, a "not_applied" line is shown by title with its text and is not counted as kept', async () => {
    await open(digest([line("l1", "Q1 pricing"), line("l2", "Q2 pricing"), line("l3", "Q3 pricing"), line("l4", "Q4 pricing", { ticked: false })]));
    const text = "Not applied: this note no longer exists.";
    const outcome = (id: string, o: string, extra = {}) => ({ line_id: id, node_id: `nodes/pricing/${id}`, outcome: o, ...extra });
    api.decideForgetDigest.mockResolvedValue({ outcomes: [outcome("l1", "approved"), outcome("l2", "not_applied", { text }), outcome("l3", "approved"), outcome("l4", "unticked")] });
    act(() => one("memory-digest-approve").click());
    await settle();
    expect(api.decideForgetDigest.mock.calls).toEqual([["n1", "d1", ["l1", "l2", "l3"]]]);

    const done = one("memory-digest-done").textContent;
    expect(done).toContain("2 archived");
    expect(done, "only the unticked line is kept").toContain("1 kept");
    expect(done).toContain("Q2 pricing");
    expect(done).toContain(text);
    expect(all("memory-digest-archived").map((x) => x.textContent).join(" ")).not.toContain("Q2 pricing");
  });
});
