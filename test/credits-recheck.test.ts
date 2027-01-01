/**
 * PromptOwl gives the licence key a part of the owner's balance at each
 * licence check. When LiteLLM refuses the key (429 budget_exceeded), the
 * model route runs one fresh licence check and tries the call once more.
 * A second refusal is out of credits, with no third call. The check is
 * shared by a burst and runs at most once in 10 s.
 */
import { describe, it, expect, vi } from "vitest";

const { validateLicense } = vi.hoisted(() => ({ validateLicense: vi.fn(async () => ({ valid: true })) }));
vi.mock("../src/auth/license.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/auth/license.js")>()),
  validateLicense,
}));

const { ModelRoute } = await import("../src/shared/model-route.js");
const { OutOfCreditsError, outOfCreditsBody } = await import("../src/shared/out-of-credits.js");

/** LiteLLM's answer for a key past its max_budget, as the Anthropic SDK throws it. */
const budget = () => Object.assign(new Error("429 Budget has been exceeded!"), { status: 429, error: { error: { type: "budget_exceeded", message: "Budget has been exceeded!" } } });
const gateway = { apiKey: "sk-po-licence", baseUrl: "http://127.0.0.1:1", source: "promptowl" as const, defaultModel: null };

it("returns Team exhaustion without server licence links", async () => {
  const err = new OutOfCreditsError(undefined, true);
  expect(await outOfCreditsBody("member", err)).toEqual({ code: "out_of_credits", error: err.message });
  expect(err.message).toContain("Team");
});

it("does not retry a spent Team key on the server licence", async () => {
  const call = vi.fn(async () => { throw budget(); });
  await expect(new ModelRoute({ ...gateway, hostedTeam: true }, "m").call(call)).rejects.toMatchObject({
    code: "out_of_credits", hostedTeam: true,
  });
  expect(call).toHaveBeenCalledTimes(1);
  expect(validateLicense).not.toHaveBeenCalled();
});

describe("a refused licence key gets one fresh licence check", () => {
  it("budget_exceeded, one check, then the retry answers; a burst shares the check", async () => {
    const runs = [0, 0];
    const call = (i: number) =>
      new ModelRoute(gateway, "m").call(async () => {
        if (runs[i]++ === 0) throw budget();
        return "ok";
      });
    expect(await Promise.all([call(0), call(1)])).toEqual(["ok", "ok"]);
    expect(runs).toEqual([2, 2]);
    expect(validateLicense).toHaveBeenCalledTimes(1);
    expect(validateLicense).toHaveBeenCalledWith({ forceFresh: true });
  });

  it("a second budget_exceeded is out of credits, with no third call and no new check inside 10 s", async () => {
    let runs = 0;
    const route = new ModelRoute(gateway, "m");
    await expect(
      route.call(async () => {
        runs++;
        throw budget();
      }),
    ).rejects.toBeInstanceOf(OutOfCreditsError);
    expect(runs).toBe(2);
    expect(validateLicense).toHaveBeenCalledTimes(1);
  });

  it("an own key's budget error is not ours: no check, no retry", async () => {
    let runs = 0;
    const own = { ...gateway, source: "own" as const };
    await expect(
      new ModelRoute(own, "m").call(async () => {
        runs++;
        throw budget();
      }),
    ).rejects.not.toBeInstanceOf(OutOfCreditsError);
    expect(runs).toBe(1);
    expect(validateLicense).toHaveBeenCalledTimes(1);
  });
});
