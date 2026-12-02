/**
 * po-1599: per-workspace Slack read budget in slackCall. Callers in one workspace share one
 * budget per method; a short Retry-After is waited out and retried once.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { slackCall, MAX_BUDGET_WAIT_MS } from "../src/surfaces/adapters/slack/api.js";
import { SurfaceRateLimited } from "../src/surfaces/contract.js";

let answers: Array<() => Response> = [];
const calls: Array<{ method: string; auth: string | null }> = [];
const ok = () => new Response(JSON.stringify({ ok: true }), { status: 200 });
const limited = (sec: number) => new Response("", { status: 429, headers: { "retry-after": String(sec) } });

beforeAll(() => {
  process.env.SLACK_CALL_BUDGET = "true";
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ method: url.split("/api/")[1], auth: new Headers(init.headers).get("authorization") });
    return (answers.shift() ?? ok)();
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  delete process.env.SLACK_CALL_BUDGET;
});
beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  answers = [];
});
afterEach(() => vi.useRealTimers());

const call = (method: string, token: string) => slackCall(method, {}, { token });

describe("Slack call budget", () => {
  it("callers in one workspace share one budget per method; past it a long wait fails without calling Slack", async () => {
    for (let i = 0; i < 20; i++) await call("users.list", "xoxb-A");
    await expect(call("users.list", "xoxb-A")).rejects.toBeInstanceOf(SurfaceRateLimited);
    expect(calls.length).toBe(20);
    // Another workspace and another method each have their own budget.
    await call("users.list", "xoxb-B");
    await call("users.info", "xoxb-A");
    expect(calls.length).toBe(22);
  });

  it("a call waits for a slot that frees within the wait limit", async () => {
    for (let i = 0; i < 50; i++) await call("conversations.info", "xoxb-C");
    vi.advanceTimersByTime(60_000 - MAX_BUDGET_WAIT_MS + 1_000); // the oldest call leaves the window in 7 s
    const p = call("conversations.info", "xoxb-C");
    await vi.advanceTimersByTimeAsync(6_000);
    expect(calls.length).toBe(50);
    await vi.advanceTimersByTimeAsync(1_000);
    await p;
    expect(calls.length).toBe(51);
  });

  it("a 429 with a short Retry-After is waited out and retried once", async () => {
    answers = [() => limited(2)];
    const p = call("conversations.info", "xoxb-D");
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(p).resolves.toMatchObject({ ok: true });
    expect(calls.length).toBe(2);
  });

  it("a 429 with a long Retry-After, or a second 429, fails as rate-limited", async () => {
    answers = [() => limited(30)];
    await expect(call("conversations.info", "xoxb-E")).rejects.toMatchObject({ retryAfterSec: 30 });
    expect(calls.length).toBe(1);
    answers = [() => limited(1), () => limited(1)];
    const p = call("conversations.info", "xoxb-E").catch((e) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await p).toBeInstanceOf(SurfaceRateLimited);
    expect(calls.length).toBe(3);
  });

  it("methods without a budget, and calls with the budget off, never wait or retry", async () => {
    answers = [() => limited(1)];
    await expect(call("chat.postMessage", "xoxb-F")).rejects.toBeInstanceOf(SurfaceRateLimited);
    expect(calls.length).toBe(1);
    process.env.SLACK_CALL_BUDGET = "false";
    try {
      for (let i = 0; i < 25; i++) await call("users.list", "xoxb-F");
      expect(calls.length).toBe(26);
    } finally {
      process.env.SLACK_CALL_BUDGET = "true";
    }
  });
});
