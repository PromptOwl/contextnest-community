/**
 * PO-1788: the add-person popup (MentionInviteHost). One popup, right after a
 * save that named people who cannot edit the document; per person the choices
 * open to the writer: Add to this document, Add to the nest, Ask an owner
 * (only when neither add is open), Not now. "Apply to all" when 2+ people.
 *
 * The suite runs in vitest's node environment and the repo ships no DOM
 * library, so a minimal DOM (enough for react-dom to mount, update and
 * dispatch clicks) is installed below before react-dom loads.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dom = vi.hoisted(() => {
  type Listener = { fn: ((e: any) => void) | { handleEvent(e: any): void }; capture: boolean; once: boolean };

  class FakeEvent {
    type: string;
    bubbles: boolean;
    cancelable: boolean;
    defaultPrevented = false;
    target: any = null;
    currentTarget: any = null;
    eventPhase = 0;
    isTrusted = true;
    timeStamp = Date.now();
    button = 0;
    detail: unknown;
    _stop = false;
    _stopNow = false;
    constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean; detail?: unknown } = {}) {
      this.type = type;
      this.bubbles = init.bubbles ?? false;
      this.cancelable = init.cancelable ?? false;
      this.detail = init.detail;
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
    stopPropagation() {
      this._stop = true;
    }
    stopImmediatePropagation() {
      this._stop = true;
      this._stopNow = true;
    }
  }

  class FakeNode {
    nodeType: number;
    nodeName: string;
    ownerDocument: any;
    parentNode: FakeNode | null = null;
    childNodes: FakeNode[] = [];
    _listeners: Record<string, Listener[]> = {};
    constructor(nodeType: number, nodeName: string, doc: any) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = doc;
    }
    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null;
    }
    get lastChild(): FakeNode | null {
      return this.childNodes[this.childNodes.length - 1] ?? null;
    }
    get nextSibling(): FakeNode | null {
      const s = this.parentNode?.childNodes;
      return s ? (s[s.indexOf(this) + 1] ?? null) : null;
    }
    get previousSibling(): FakeNode | null {
      const s = this.parentNode?.childNodes;
      return s ? (s[s.indexOf(this) - 1] ?? null) : null;
    }
    get parentElement(): FakeNode | null {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    get isConnected() {
      let n: FakeNode | null = this;
      while (n.parentNode) n = n.parentNode;
      return n.nodeType === 9;
    }
    appendChild(c: FakeNode) {
      if (c.nodeType === 11) {
        for (const k of [...c.childNodes]) this.appendChild(k);
        return c;
      }
      c.parentNode?.removeChild(c);
      this.childNodes.push(c);
      c.parentNode = this;
      return c;
    }
    insertBefore(c: FakeNode, ref: FakeNode | null) {
      if (!ref) return this.appendChild(c);
      c.parentNode?.removeChild(c);
      this.childNodes.splice(this.childNodes.indexOf(ref), 0, c);
      c.parentNode = this;
      return c;
    }
    removeChild(c: FakeNode) {
      const i = this.childNodes.indexOf(c);
      if (i >= 0) this.childNodes.splice(i, 1);
      c.parentNode = null;
      return c;
    }
    contains(n: FakeNode | null) {
      for (let x = n; x; x = x.parentNode) if (x === this) return true;
      return false;
    }
    get textContent(): string {
      return this.childNodes.map((c) => c.textContent).join("");
    }
    set textContent(v: string) {
      for (const c of this.childNodes) c.parentNode = null;
      this.childNodes = [];
      if (v !== "" && v != null) this.appendChild(this.ownerDocument.createTextNode(String(v)));
    }
    addEventListener(type: string, fn: any, opts?: boolean | { capture?: boolean; once?: boolean }) {
      if (!fn) return;
      const capture = typeof opts === "boolean" ? opts : !!opts?.capture;
      (this._listeners[type] ??= []).push({ fn, capture, once: typeof opts === "object" && !!opts?.once });
    }
    removeEventListener(type: string, fn: any, opts?: boolean | { capture?: boolean }) {
      const capture = typeof opts === "boolean" ? opts : !!opts?.capture;
      this._listeners[type] = (this._listeners[type] ?? []).filter((l) => !(l.fn === fn && l.capture === capture));
    }
    _invoke(ev: FakeEvent, capture: boolean) {
      for (const l of [...(this._listeners[ev.type] ?? [])]) {
        if (l.capture !== capture) continue;
        ev.currentTarget = this;
        if (l.once) this.removeEventListener(ev.type, l.fn, l.capture);
        typeof l.fn === "function" ? l.fn.call(this, ev) : l.fn.handleEvent(ev);
        if (ev._stopNow) break;
      }
    }
    dispatchEvent(ev: FakeEvent) {
      const path: FakeNode[] = [];
      for (let n: FakeNode | null = this; n; n = n.parentNode) path.push(n);
      ev.target = this;
      for (let i = path.length - 1; i >= 0 && !ev._stop; i--) {
        ev.eventPhase = i === 0 ? 2 : 1;
        path[i]._invoke(ev, true);
      }
      for (let i = 0; i < path.length && !ev._stop; i++) {
        if (i > 0 && !ev.bubbles) break;
        ev.eventPhase = i === 0 ? 2 : 3;
        path[i]._invoke(ev, false);
      }
      ev.currentTarget = null;
      return !ev.defaultPrevented;
    }
  }

  class FakeText extends FakeNode {
    data: string;
    constructor(data: string, doc: any, type = 3, name = "#text") {
      super(type, name, doc);
      this.data = data;
    }
    get nodeValue() {
      return this.data;
    }
    set nodeValue(v: string) {
      this.data = v;
    }
    get textContent() {
      return this.nodeType === 3 ? this.data : "";
    }
    set textContent(v: string) {
      this.data = v;
    }
  }

  class FakeElement extends FakeNode {
    tagName: string;
    namespaceURI: string;
    attrs = new Map<string, string>();
    style: Record<string, any> = {
      setProperty(k: string, v: string) {
        this[k] = v;
      },
      removeProperty(k: string) {
        delete this[k];
      },
      getPropertyValue(k: string) {
        return this[k] ?? "";
      },
    };
    constructor(tag: string, doc: any, ns = "http://www.w3.org/1999/xhtml") {
      super(1, ns.endsWith("xhtml") ? tag.toUpperCase() : tag, doc);
      this.tagName = this.nodeName;
      this.namespaceURI = ns;
    }
    setAttribute(k: string, v: unknown) {
      this.attrs.set(k, String(v));
    }
    setAttributeNS(_ns: string | null, k: string, v: unknown) {
      this.attrs.set(k, String(v));
    }
    getAttribute(k: string) {
      return this.attrs.has(k) ? this.attrs.get(k)! : null;
    }
    hasAttribute(k: string) {
      return this.attrs.has(k);
    }
    removeAttribute(k: string) {
      this.attrs.delete(k);
    }
    removeAttributeNS(_ns: string | null, k: string) {
      this.attrs.delete(k);
    }
    get id() {
      return this.getAttribute("id") ?? "";
    }
    get className() {
      return this.getAttribute("class") ?? "";
    }
    set className(v: string) {
      this.setAttribute("class", v);
    }
    get children() {
      return this.childNodes.filter((c) => c.nodeType === 1);
    }
    set innerHTML(_v: string) {
      this.textContent = "";
    }
    get innerHTML() {
      return this.textContent;
    }
    focus() {
      this.ownerDocument.activeElement = this;
    }
    blur() {
      if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body;
    }
    click() {
      this.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
    }
    getBoundingClientRect() {
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} };
    }
    getRootNode() {
      let n: FakeNode = this;
      while (n.parentNode) n = n.parentNode;
      return n;
    }
    querySelector() {
      return null;
    }
    querySelectorAll() {
      return [];
    }
    scrollIntoView() {}
  }

  class FakeDocument extends FakeNode {
    documentElement: FakeElement;
    head: FakeElement;
    body: FakeElement;
    activeElement: any;
    defaultView: any = null;
    constructor() {
      super(9, "#document", null);
      this.ownerDocument = null;
      this.documentElement = new FakeElement("html", this);
      this.head = new FakeElement("head", this);
      this.body = new FakeElement("body", this);
      this.appendChild(this.documentElement);
      this.documentElement.appendChild(this.head);
      this.documentElement.appendChild(this.body);
      this.activeElement = this.body;
    }
    createElement(tag: string) {
      return new FakeElement(tag, this);
    }
    createElementNS(ns: string, tag: string) {
      return new FakeElement(tag, this, ns);
    }
    createTextNode(t: string) {
      return new FakeText(t, this);
    }
    createComment(t: string) {
      return new FakeText(t, this, 8, "#comment");
    }
    createDocumentFragment() {
      return new FakeNode(11, "#document-fragment", this);
    }
    getElementById() {
      return null;
    }
    querySelector() {
      return null;
    }
    querySelectorAll() {
      return [];
    }
  }

  class FakeStorage {
    m = new Map<string, string>();
    get length() {
      return this.m.size;
    }
    key(i: number) {
      return [...this.m.keys()][i] ?? null;
    }
    getItem(k: string) {
      return this.m.has(k) ? this.m.get(k)! : null;
    }
    setItem(k: string, v: string) {
      this.m.set(k, String(v));
    }
    removeItem(k: string) {
      this.m.delete(k);
    }
    clear() {
      this.m.clear();
    }
  }

  const document = new FakeDocument();
  // The window is a real EventTarget, so the popup's window listener gets a real CustomEvent.
  const win: any = new EventTarget();
  Object.assign(win, {
    document,
    sessionStorage: new FakeStorage(),
    localStorage: new FakeStorage(),
    HTMLIFrameElement: class HTMLIFrameElement {},
    HTMLElement: FakeElement,
    Element: FakeElement,
    Node: FakeNode,
    location: { href: "http://localhost/", pathname: "/", search: "", hash: "", origin: "http://localhost" },
    navigator: globalThis.navigator ?? { userAgent: "node" },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    requestAnimationFrame: (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: any) => clearTimeout(id),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    matchMedia: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }),
    scrollTo() {},
    innerWidth: 1280,
    innerHeight: 800,
  });
  win.window = win;
  win.self = win;
  document.defaultView = win;
  const g = globalThis as any;
  g.window = win;
  g.document = document;
  g.sessionStorage = win.sessionStorage;
  g.localStorage = win.localStorage;
  g.HTMLElement = FakeElement;
  g.HTMLIFrameElement = win.HTMLIFrameElement;
  g.Element = FakeElement;
  g.Node = FakeNode;
  g.requestAnimationFrame = win.requestAnimationFrame;
  g.cancelAnimationFrame = win.cancelAnimationFrame;
  g.getComputedStyle = win.getComputedStyle;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  return { document, win, FakeElement, FakeEvent };
});

const api = vi.hoisted(() => ({
  createGrant: vi.fn(),
  addCollaborator: vi.fn(),
  listCollaborators: vi.fn(),
  updateCollaborator: vi.fn(),
  requestInvite: vi.fn(),
  namesOf: vi.fn(),
}));

vi.mock("@/lib/api", () => api);
vi.mock("sonner", () => {
  const toast: any = vi.fn();
  for (const k of ["success", "error", "message", "info", "warning", "loading", "dismiss", "promise"]) toast[k] = vi.fn();
  return { toast, Toaster: () => null };
});
vi.mock("@/components/ui/select", async () => {
  const React = await import("react");
  const pass = ({ children }: { children?: unknown }) => React.createElement("div", null, children as any);
  return {
    Select: pass,
    SelectContent: pass,
    SelectTrigger: pass,
    SelectGroup: pass,
    SelectLabel: pass,
    SelectSeparator: () => null,
    SelectItem: ({ children, value }: { children?: unknown; value: string }) =>
      React.createElement("div", { "data-value": value }, children as any),
    SelectValue: () => null,
  };
});

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { InviteOfferCard, MentionInviteHost, offerRows, type OfferRow } from "./MentionInviteHost";
import { MENTION_INVITE_EVENT, claimInviteOffers } from "@/lib/mention-invite";

type El = InstanceType<typeof dom.FakeElement>;
type Person = { name: string; email: string; display_name: string; in_nest: boolean; can_add: Array<"document" | "nest"> };

const DANA = "dana@fernhill.test";
const SAL = "sal@fernhill.test";
const SAM = "sam@fernhill.test";
const person = (email: string, in_nest: boolean, can_add: Array<"document" | "nest">): Person => ({
  name: email,
  email,
  display_name: email.split("@")[0].replace(/^./, (c) => c.toUpperCase()) + (in_nest ? " Viewer" : " Outsider"),
  in_nest,
  can_add,
});

let root: Root | null = null;
let container: El;
let seq = 0;
/** A node id of its own per test, so one test's Not now never hides another's offer. */
const freshNode = () => `nodes/service-line-${++seq}`;

function walk(n: any, out: El[] = []): El[] {
  for (const c of n.childNodes ?? []) {
    if (c.nodeType === 1) out.push(c);
    walk(c, out);
  }
  return out;
}
const byTestId = (id: string, within: any = dom.document.body) => walk(within).filter((e) => e.getAttribute("data-testid") === id);
const one = (id: string, within?: any) => byTestId(id, within)[0];
const rows = () => byTestId("mention-invite-row");
const row = (email: string) => rows().find((r) => (r.getAttribute("data-email") ?? "").toLowerCase() === email);
const buttonsIn = (r: El) =>
  ["mention-invite-document", "mention-invite-nest", "mention-invite-ask", "mention-invite-skip"].filter((id) => byTestId(id, r).length > 0);

async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

async function offer(people: Person[], nodeId: string, nestLevel: "write" | "read" = "write", nestId = "n1") {
  await act(async () => {
    window.dispatchEvent(new CustomEvent(MENTION_INVITE_EVENT, { detail: { nestId, nodeId, nestLevel, people } }));
    await settle();
  });
}

async function click(el: El | undefined) {
  expect(el, "the button to click is rendered").toBeTruthy();
  await act(async () => {
    el!.dispatchEvent(new dom.FakeEvent("click", { bubbles: true, cancelable: true }) as any);
    await settle();
  });
}

beforeEach(async () => {
  for (const f of Object.values(api)) f.mockReset();
  // The real helper: the billing confirm names people as the popup does (walk-through W-7).
  api.namesOf.mockImplementation((people: Array<{ email: string; name?: string | null }>) =>
    Object.fromEntries(people.filter((p) => p.name?.trim()).map((p) => [p.email.toLowerCase(), p.name!.trim()])),
  );
  api.createGrant.mockResolvedValue({ grant: { id: "g1" } });
  api.addCollaborator.mockResolvedValue({ collaborator: { id: "c-new" } });
  api.updateCollaborator.mockResolvedValue({ updated: true });
  api.listCollaborators.mockResolvedValue({ collaborators: [] });
  api.requestInvite.mockResolvedValue({ request: { status: "pending" } });
  (window as any).sessionStorage.clear();
  container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  await act(async () => {
    root = createRoot(container as any);
    root.render(createElement(MentionInviteHost));
    await settle();
  });
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  dom.document.body.removeChild(container);
  // A portal may have left nodes on the body.
  for (const c of [...dom.document.body.childNodes]) dom.document.body.removeChild(c);
});

describe("PO-1788 MentionInviteHost: the add-person popup", () => {
  it("denied: with no offer event nothing is rendered", () => {
    expect(byTestId("mention-invite-prompt")).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  it("denied: an offer with nobody in it renders nothing", async () => {
    await offer([], freshNode());
    expect(byTestId("mention-invite-prompt")).toHaveLength(0);
  });

  it("EX-1 a reader named by an owner: Add to this document, Add to the nest, Not now; no Ask", async () => {
    await offer([person(DANA, true, ["document", "nest"])], freshNode());
    expect(byTestId("mention-invite-prompt")).toHaveLength(1);
    expect(rows()).toHaveLength(1);
    const r = row(DANA)!;
    expect(r, "Dana's row").toBeTruthy();
    expect(buttonsIn(r)).toEqual(["mention-invite-document", "mention-invite-nest", "mention-invite-skip"]);
    expect(r.textContent).toContain("Dana");
    // One person: no Apply to all.
    expect(byTestId("mention-invite-all-document")).toHaveLength(0);
    expect(byTestId("mention-invite-all-nest")).toHaveLength(0);
    // Showing the popup grants nothing.
    for (const f of Object.values(api)) expect(f).not.toHaveBeenCalled();
  });

  it("EX-2 Add to this document makes a write grant on that document, and the row goes", async () => {
    const node = freshNode();
    await offer([person(DANA, true, ["document", "nest"])], node);
    await click(one("mention-invite-document", row(DANA)));
    expect(api.createGrant).toHaveBeenCalledTimes(1);
    expect(api.createGrant).toHaveBeenCalledWith("n1", { target_type: "document", target: node, email: DANA, role: "write" }, expect.any(Object));
    // The billing confirm names her as the popup did (walk-through W-7).
    expect(api.createGrant.mock.calls[0][2]).toEqual({ [DANA.toLowerCase()]: person(DANA, true, []).display_name });
    expect(api.addCollaborator).not.toHaveBeenCalled();
    expect(api.updateCollaborator).not.toHaveBeenCalled();
    expect(row(DANA)).toBeUndefined();
  });

  it("EX-3 Add to the nest for someone outside it adds a write collaborator", async () => {
    await offer([person(SAL, false, ["document", "nest"])], freshNode());
    await click(one("mention-invite-nest", row(SAL)));
    expect(api.addCollaborator).toHaveBeenCalledTimes(1);
    expect(api.addCollaborator).toHaveBeenCalledWith("n1", { email: SAL, permission: "write" }, expect.any(Object));
    expect(api.createGrant).not.toHaveBeenCalled();
    expect(row(SAL)).toBeUndefined();
  });

  it("EX-1 Add to the nest for a reader is the level change on her collaborator row", async () => {
    api.listCollaborators.mockResolvedValue({
      collaborators: [
        { id: "c-vic", email: "vic@fernhill.test", permission: "read" },
        { id: "c-dana", email: DANA, permission: "read" },
      ],
    });
    await offer([person(DANA, true, ["document", "nest"])], freshNode());
    await click(one("mention-invite-nest", row(DANA)));
    expect(api.listCollaborators).toHaveBeenCalledWith("n1");
    expect(api.updateCollaborator).toHaveBeenCalledWith("n1", "c-dana", "write", expect.any(Object));
    expect(api.addCollaborator).not.toHaveBeenCalled();
    expect(row(DANA)).toBeUndefined();
  });

  it("Add to the nest for someone in the nest with no collaborator row falls back to adding one", async () => {
    api.listCollaborators.mockResolvedValue({ collaborators: [{ id: "c-vic", email: "vic@fernhill.test", permission: "read" }] });
    await offer([person(DANA, true, ["nest"])], freshNode());
    await click(one("mention-invite-nest", row(DANA)));
    expect(api.updateCollaborator).not.toHaveBeenCalled();
    expect(api.addCollaborator).toHaveBeenCalledWith("n1", { email: DANA, permission: "write" }, expect.any(Object));
  });

  it("EX-4 Not now calls nothing; the same person on the same document does not come back; another document does", async () => {
    const node = freshNode();
    await offer([person(SAM, false, ["document", "nest"])], node);
    await click(one("mention-invite-skip", row(SAM)));
    for (const f of Object.values(api)) expect(f).not.toHaveBeenCalled();
    expect(row(SAM)).toBeUndefined();
    expect(byTestId("mention-invite-prompt")).toHaveLength(0);

    await offer([person(SAM, false, ["document", "nest"])], node);
    expect(row(SAM)).toBeUndefined();
    expect(byTestId("mention-invite-prompt")).toHaveLength(0);

    await offer([person(SAM, false, ["document", "nest"])], freshNode());
    expect(row(SAM)).toBeTruthy();
  });

  it("EX-5 an editor's offer: Sal may be added to the nest only; Dana shows only Ask an owner and Not now", async () => {
    await offer([person(SAL, false, ["nest"]), person(DANA, true, [])], freshNode());
    expect(buttonsIn(row(SAL)!)).toEqual(["mention-invite-nest", "mention-invite-skip"]);
    expect(buttonsIn(row(DANA)!)).toEqual(["mention-invite-ask", "mention-invite-skip"]);
  });

  it("EX-5 Ask an owner for someone in the nest asks for this document", async () => {
    const node = freshNode();
    await offer([person(DANA, true, [])], node);
    await click(one("mention-invite-ask", row(DANA)));
    expect(api.requestInvite).toHaveBeenCalledTimes(1);
    expect(api.requestInvite).toHaveBeenCalledWith("n1", DANA, undefined, node);
    expect(api.createGrant).not.toHaveBeenCalled();
    expect(api.addCollaborator).not.toHaveBeenCalled();
    expect(row(DANA)).toBeUndefined();
  });

  it("EX-6 a viewer's offer for Sal shows only Ask an owner and Not now; the ask is the nest invite ask", async () => {
    await offer([person(SAL, false, [])], freshNode());
    const r = row(SAL)!;
    expect(r, "Sal's row").toBeTruthy();
    expect(buttonsIn(r)).toEqual(["mention-invite-ask", "mention-invite-skip"]);
    expect(byTestId("mention-invite-document")).toHaveLength(0);
    expect(byTestId("mention-invite-nest")).toHaveLength(0);
    await click(one("mention-invite-ask", r));
    expect(api.requestInvite).toHaveBeenCalledTimes(1);
    const args = api.requestInvite.mock.calls[0];
    expect(args.slice(0, 2)).toEqual(["n1", SAL]);
    expect(args[3]).toBeUndefined();
  });

  it("EX-7 two people: two rows and Apply to all; all = Add to this document grants each of them on the document", async () => {
    const node = freshNode();
    await offer([person(DANA, true, ["document", "nest"]), person(SAL, false, ["document", "nest"])], node);
    expect(byTestId("mention-invite-prompt")).toHaveLength(1);
    expect(rows().map((r) => r.getAttribute("data-email"))).toEqual([DANA, SAL]);
    expect(byTestId("mention-invite-all-document")).toHaveLength(1);
    expect(byTestId("mention-invite-all-nest")).toHaveLength(1);
    await click(one("mention-invite-all-document"));
    expect(api.createGrant).toHaveBeenCalledTimes(2);
    expect(api.createGrant).toHaveBeenCalledWith("n1", { target_type: "document", target: node, email: DANA, role: "write" }, expect.any(Object));
    expect(api.createGrant).toHaveBeenCalledWith("n1", { target_type: "document", target: node, email: SAL, role: "write" }, expect.any(Object));
    expect(api.addCollaborator).not.toHaveBeenCalled();
    expect(api.updateCollaborator).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(0);
  });

  it("EX-7 Apply to all runs a choice only where it is open; other rows stay", async () => {
    const node = freshNode();
    await offer([person(DANA, true, ["document", "nest"]), person(SAL, false, ["nest"])], node);
    expect(byTestId("mention-invite-all-document")).toHaveLength(1);
    await click(one("mention-invite-all-document"));
    expect(api.createGrant).toHaveBeenCalledTimes(1);
    expect(api.createGrant).toHaveBeenCalledWith("n1", { target_type: "document", target: node, email: DANA, role: "write" }, expect.any(Object));
    expect(row(DANA)).toBeUndefined();
    expect(row(SAL)).toBeTruthy();
  });

  it("EX-7 no Apply to all choice that no row has open", async () => {
    await offer([person(DANA, true, []), person(SAL, false, [])], freshNode());
    expect(rows()).toHaveLength(2);
    expect(byTestId("mention-invite-all-document")).toHaveLength(0);
    expect(byTestId("mention-invite-all-nest")).toHaveLength(0);
  });

  it("EX-4 dismiss closes the popup for everyone with no call, and they do not come back on that document", async () => {
    const node = freshNode();
    const people = [person(DANA, true, ["document", "nest"]), person(SAL, false, ["nest"])];
    await offer(people, node);
    expect(rows()).toHaveLength(2);
    await click(one("mention-invite-dismiss"));
    expect(byTestId("mention-invite-prompt")).toHaveLength(0);
    for (const f of Object.values(api)) expect(f).not.toHaveBeenCalled();
    await offer(people, node);
    expect(rows()).toHaveLength(0);
  });

  it("EX-16 a channel offer is at read level: no document choice, Add to the nest adds a reader", async () => {
    await offer([person(SAL, false, ["nest"])], "nodes/channels/builds", "read");
    const r = row(SAL)!;
    expect(r, "Sal's row").toBeTruthy();
    expect(buttonsIn(r)).toEqual(["mention-invite-nest", "mention-invite-skip"]);
    expect(byTestId("mention-invite-document")).toHaveLength(0);
    await click(one("mention-invite-nest", r));
    expect(api.addCollaborator).toHaveBeenCalledWith("n1", { email: SAL, permission: "read" }, expect.any(Object));
    expect(api.createGrant).not.toHaveBeenCalled();
  });
});

describe("W-1: the offer from channel Members opens in the sheet, not behind it", () => {
  it("W-1: an offer for a node a surface has claimed is not shown at page level; released, it is again", async () => {
    const release = claimInviteOffers("n1", "nodes/channels/general");
    await offer([person(SAL, false, ["nest"])], "nodes/channels/general", "read");
    expect(byTestId("mention-invite-prompt")).toHaveLength(0);
    release();
    await offer([person(SAL, false, ["nest"])], "nodes/channels/general", "read");
    expect(byTestId("mention-invite-prompt")).toHaveLength(1);
  });

  it("review (rollup 13): two surfaces on one node each hold a claim; closing one keeps the other's", async () => {
    const { isClaimed } = await import("@/lib/mention-invite");
    const a = claimInviteOffers("n1", "nodes/channels/general");
    const b = claimInviteOffers("n1", "nodes/channels/general");
    a();
    a();
    expect(isClaimed({ nestId: "n1", nodeId: "nodes/channels/general" })).toBe(true);
    b();
    expect(isClaimed({ nestId: "n1", nodeId: "nodes/channels/general" })).toBe(false);
  });

  async function inPlace(rows: OfferRow[]) {
    const done = vi.fn();
    const notNow = vi.fn();
    const box = dom.document.createElement("div");
    dom.document.body.appendChild(box);
    let r: Root | null = null;
    await act(async () => {
      r = createRoot(box as any);
      r.render(createElement(InviteOfferCard, { rows, onDone: done, onNotNow: notNow }));
      await settle();
    });
    return { box, done, notNow, unmount: () => act(async () => r?.unmount()) };
  }

  it("W-1: in place, Add to the nest is one click: the one add-to-the-nest step at read level, then done", async () => {
    const rows = offerRows({ nestId: "n1", nodeId: "nodes/channels/general", nestLevel: "read", people: [person(SAL, false, ["nest"])] });
    const card = await inPlace(rows);
    await click(one("mention-invite-nest", card.box));
    expect(api.addCollaborator).toHaveBeenCalledWith("n1", { email: SAL, permission: "read" }, expect.any(Object));
    expect(card.done).toHaveBeenCalledWith(rows);
    await card.unmount();
  });

  it("W-1: in place, Escape is Not now for everyone in the card (the sheet shows that it was cancelled)", async () => {
    const rows = offerRows({ nestId: "n1", nodeId: "nodes/channels/general", nestLevel: "read", people: [person(SAL, false, ["nest"])] });
    const card = await inPlace(rows);
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
      await settle();
    });
    expect(card.notNow).toHaveBeenCalledWith(rows);
    expect(api.addCollaborator).not.toHaveBeenCalled();
    await card.unmount();
  });
});
