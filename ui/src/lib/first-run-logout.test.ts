import { describe, it, expect, vi, afterEach } from "vitest";
import { logout } from "./api";
import { FIRST_RUN_PROGRESS_KEY, readFirstRunProgress, writeFirstRunProgress, type FirstRunProgress } from "./first-run";

// PO-1977 EX-16 (other person): a person who signs out in this tab leaves none
// of their first-run progress for the next person who signs in here.

const PIA = "pia@firstrun.test";

const kept: FirstRunProgress = {
  who: PIA,
  nest: "n1",
  step: "ask",
  reached: ["website", "learn", "check", "ask"],
  done: ["website", "learn"],
  site: "acme.com",
  role: "Marketer",
  jobId: null,
  agentPrompt: { reason: "This server has no model key.", prompt: "Read https://acme.com/ into the nest." },
  verdicts: {},
  asked: true,
  pickedRecipe: null,
  uploaded: 0,
  invited: null,
  connectSince: "2026-12-21T10:00:00.000Z",
};

/** This tab's sessionStorage, in memory. */
function tab() {
  const map = new Map<string, string>();
  const store = {
    getItem: vi.fn((k: string) => map.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => void map.set(k, String(v))),
    removeItem: vi.fn((k: string) => void map.delete(k)),
  };
  vi.stubGlobal("sessionStorage", store);
  return { map, store };
}

const signOutAnswers = () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

describe("PO-1977 sign-out clears this tab's first-run progress", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("EX-16 (sign-out) signing out leaves no kept progress in this tab, so the next person sees none of it", async () => {
    // Given Pia's progress is kept in this tab, next to a key of another feature.
    const t = tab();
    t.map.set("other.feature", "keep me");
    writeFirstRunProgress(t.store, kept);
    expect(readFirstRunProgress(t.store, PIA, "n1")?.step).toBe("ask");
    const fetchMock = signOutAnswers();
    // When she signs out.
    await expect(logout()).resolves.toEqual({ ok: true });
    // Then the server was asked to sign her out.
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/auth/logout");
    expect(init.method).toBe("POST");
    // And the tab keeps none of her progress; the other key stays.
    expect(t.map.has(FIRST_RUN_PROGRESS_KEY)).toBe(false);
    expect(readFirstRunProgress(t.store, PIA, "n1")).toBeNull();
    expect(t.map.get("other.feature")).toBe("keep me");
  });

  it("EX-16 (sign-out, bad storage) sign-out still works when this tab's storage is blocked or throws", async () => {
    // Given storage whose removeItem throws.
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    signOutAnswers();
    // When the person signs out, Then sign-out still answers.
    await expect(logout()).resolves.toEqual({ ok: true });
    vi.unstubAllGlobals();

    // Given a browser where reading sessionStorage itself throws.
    const had = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      get() {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
    try {
      const fetchMock = signOutAnswers();
      await expect(logout()).resolves.toEqual({ ok: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      if (had) Object.defineProperty(globalThis, "sessionStorage", had);
      else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    }
  });
});
