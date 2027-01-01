import { afterEach, describe, expect, it, vi } from "vitest";
import { teamCredential } from "../src/shared/team-credential.js";

vi.mock("../src/db/client.js", () => ({
  getDb: () => ({ get: async (_sql: string, [id]: string[]) => ({ email: id + "@example.org" }) }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function setup() {
  vi.stubEnv("SHARED_DEPLOYMENT", "true");
  vi.stubEnv("OFFICIAL_COMMUNITY_SSO_SECRET", "secret");
  const request = vi.fn(async (_url: string, init: RequestInit) => {
    const { email } = JSON.parse(String(init.body));
    return Response.json({ gateway: email === "free@example.org" ? null : {
      apiKey: "key-" + email, baseUrl: "https://gateway.example.org", defaultModel: "default-claude/a",
    } });
  });
  vi.stubGlobal("fetch", request);
  return request;
}

describe("Team credentials", () => {
  it("does not contact PromptOwl on self-hosted deployments", async () => {
    const request = setup();
    vi.stubEnv("SHARED_DEPLOYMENT", "false");
    expect(await teamCredential({ userId: "a" })).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });
  it("isolates concurrent users, checks membership again and preserves free routing", async () => {
    const request = setup();
    const [a, b, free] = await Promise.all(["a", "b", "free"].map(userId => teamCredential({ userId })));
    expect(a).toMatchObject({ apiKey: "key-a@example.org", hostedTeam: true, source: "promptowl" });
    expect(b?.apiKey).toBe("key-b@example.org");
    expect(free).toBeNull();
    request.mockResolvedValueOnce(Response.json({ gateway: null }));
    expect(await teamCredential({ userId: "a" })).toBeNull();
    expect(request).toHaveBeenCalledTimes(4);
  });
  it("never switches payers on a gateway failure", async () => {
    setup().mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(teamCredential({ userId: "a" })).rejects.toMatchObject({ statusCode: 503 });
  });
  it("keeps timeouts and invalid gateway replies distinct from free routing", async () => {
    const request = setup();
    request.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(Response.json({}));
    for (let i = 0; i < 2; i++) {
      await expect(teamCredential({ userId: "a" })).rejects.toMatchObject({ statusCode: 503 });
    }
  });
});
