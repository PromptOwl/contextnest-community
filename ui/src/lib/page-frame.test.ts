/**
 * Chat inside another program's window: the rules of `frame=none` and
 * `analytics=off` (ui/src/lib/page-frame.ts), as plain functions on an address.
 * (`theme=` is the dark theme's, with tests of its own.) What the
 * page looks like with them is the e2e suite's (tests/features/chat-in-a-pane/);
 * that no security header changes is the server's
 * (test/chat-in-a-pane-headers.test.ts).
 *
 * The contract:
 *   readPageFrame(search)        → { frameless, analyticsOff }
 *   keepPageFrame(to, search)    → the in-app address `to`, still in the pane
 *   outsideAddress(to, search)   → the in-app address `to`, for a new window
 *   signedOutAddress(state)      → "/signed-out", or null to stay
 */
import { describe, expect, it } from "vitest";

interface PageFrame {
  frameless: boolean;
  analyticsOff: boolean;
}
interface PageFrameRules {
  readPageFrame(search: string): PageFrame;
  keepPageFrame(to: string, search: string): string;
  outsideAddress(to: string, search: string): string;
  signedOutAddress(state: { frameless: boolean; authMode: "open" | "key" | null; sessionKnown: boolean; signedIn: boolean }): string | null;
}

// Read this way, a missing module fails each rule by name and not the whole file.
const found = import.meta.glob("./page-frame.ts");
async function rules(): Promise<PageFrameRules> {
  const load = found["./page-frame.ts"];
  if (!load) throw new Error("ui/src/lib/page-frame.ts does not exist yet: nothing reads frame=none or analytics=off");
  return (await load()) as PageFrameRules;
}

const NORMAL: PageFrame = { frameless: false, analyticsOff: false };
const PANE = "?frame=none&analytics=off";
const params = (address: string) => Object.fromEntries(new URL(address, "https://nest.test").searchParams);
const pathOf = (address: string) => new URL(address, "https://nest.test").pathname;

describe("readPageFrame: what the address asks for", () => {
  it("each of the two stands alone", async () => {
    const { readPageFrame } = await rules();
    expect(readPageFrame("?frame=none")).toMatchObject({ ...NORMAL, frameless: true });
    expect(readPageFrame("?analytics=off")).toMatchObject({ ...NORMAL, analyticsOff: true });
    expect(readPageFrame(PANE)).toMatchObject({ frameless: true, analyticsOff: true });
  });

  it("an address without them is the web app as it is today", async () => {
    const { readPageFrame } = await rules();
    for (const search of ["", "?", "?channel=general&thread=t1", "?tab=chat", "?doc=nodes%2Fframe"]) {
      expect(readPageFrame(search), search).toMatchObject(NORMAL);
    }
  });

  it("any other value changes nothing", async () => {
    const { readPageFrame } = await rules();
    for (const search of ["?frame=", "?frame=all", "?frame=nonesuch", "?analytics=on", "?analytics=", "?noframe=none"]) {
      expect(readPageFrame(search), search).toMatchObject(NORMAL);
    }
  });
});

describe("EX-2 keepPageFrame: the pane's next address is still the pane's", () => {
  it("carries both, and keeps what the address already names", async () => {
    const { keepPageFrame } = await rules();
    const to = keepPageFrame("/nest/n1/channels?channel=general&thread=t1&message=m1", PANE);
    expect(pathOf(to)).toBe("/nest/n1/channels");
    expect(params(to)).toEqual({ channel: "general", thread: "t1", message: "m1", frame: "none", analytics: "off" });
  });

  it("carries only what was asked for, and nothing else of the old address", async () => {
    const { keepPageFrame } = await rules();
    expect(params(keepPageFrame("/chat", "?frame=none&channel=leads&thread=t9"))).toEqual({ frame: "none" });
  });

  it("without them the address is returned as it is", async () => {
    const { keepPageFrame } = await rules();
    for (const to of ["/", "/chat", "/nest/n1/chat?channel=a%20b", "/nest/n1?doc=nodes%2Fx#part"]) {
      expect(keepPageFrame(to, "?channel=general"), to).toBe(to);
    }
  });
});

describe("EX-4 outsideAddress: a document opens as the web app, not as a second pane", () => {
  it("leaves the pane's own look behind", async () => {
    const { outsideAddress } = await rules();
    const to = outsideAddress("/nest/n1?doc=nodes%2Flaunch-plan&thread=t1", "?frame=none&channel=general");
    expect(pathOf(to)).toBe("/nest/n1");
    expect(params(to)).toEqual({ doc: "nodes/launch-plan", thread: "t1" });
  });

  it("EX-5 a no to analytics goes along", async () => {
    const { outsideAddress } = await rules();
    expect(params(outsideAddress("/nest/n1?doc=nodes%2Flaunch-plan", PANE))).toEqual({ doc: "nodes/launch-plan", analytics: "off" });
  });
});

describe("EX-3 signedOutAddress: when the pane says that nobody is signed in", () => {
  const pane = { frameless: true, authMode: "key" as const, sessionKnown: true, signedIn: false };

  it("is one fixed address", async () => {
    const { signedOutAddress } = await rules();
    expect(signedOutAddress(pane)).toBe("/signed-out");
  });

  it("the web app keeps its own login form", async () => {
    const { signedOutAddress } = await rules();
    expect(signedOutAddress({ ...pane, frameless: false })).toBeNull();
  });

  it("not while the session is still being read, not when signed in, not where nobody signs in", async () => {
    const { signedOutAddress } = await rules();
    expect(signedOutAddress({ ...pane, sessionKnown: false })).toBeNull();
    expect(signedOutAddress({ ...pane, authMode: null })).toBeNull();
    expect(signedOutAddress({ ...pane, signedIn: true })).toBeNull();
    expect(signedOutAddress({ ...pane, authMode: "open" })).toBeNull();
  });
});
