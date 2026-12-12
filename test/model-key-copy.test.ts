/**
 * PO-1633: one true sentence about the model key, everywhere. The server
 * builds it once (model-key-copy.ts); /health and /settings carry it; agent
 * runs, the hire catalog and Hootie's 503 refuse with it; the UI's lines
 * (ui/src/lib/model-key-copy.ts) are built from what the server sends.
 */
import { describe, expect, it } from "vitest";
import { NO_MODEL_KEY, noModelKeyReason } from "../src/shared/model-key-copy.js";
import { hootieNoKeyCopy, modelSourceLine } from "../ui/src/lib/model-key-copy.js";
import { setupTestEnv, createTestApp, jsonRequest, registerUser } from "./helpers.js";

const BYOK = noModelKeyReason(true);

describe("PO-1633: the model-key sentence", () => {
  it("says the true thing, once, with no doubled word", () => {
    for (const s of [noModelKeyReason(true), noModelKeyReason(false)]) {
      expect(s.startsWith(NO_MODEL_KEY)).toBe(true);
      expect(s).not.toMatch(/\b(\w+) \1\b/i);
      expect(s).not.toMatch(/Anthropic API key/);
    }
  });

  it("EX-1 / W-4 an admin's Hootie panel names the key state once, with the server's sentence and a button to Server settings", () => {
    const c = hootieNoKeyCopy("Hootie", true, BYOK);
    expect(c.title).toBe("Hootie isn't set up yet");
    expect(c.body).toBe(BYOK);
    expect(`${c.title} ${c.body}`.match(/model key/gi)).toHaveLength(1);
    expect(c.body).toContain("Server settings → Hootie → Model gateway");
    expect(`${c.title} ${c.body}`).not.toMatch(/Hootie and Hootie/);
    expect(c.showSettings).toBe(true);
    expect(c.settingsLabel).toBe("Open Server settings");
  });

  it("EX-6 / W-3 (denied) someone else gets one line saying who can fix it, with no Settings button", () => {
    const c = hootieNoKeyCopy("Hootie", false, BYOK);
    expect(c.title).toBe("");
    expect(c.body).toBe("Hootie isn't set up yet; ask a server admin.");
    expect(c.showSettings).toBe(false);
  });

  it("EX-2 / W-5 Settings with no credential says what is true and where on that page to fix it", () => {
    expect(modelSourceLine(null, BYOK)).toBe(BYOK);
    const here = modelSourceLine(null, BYOK, true);
    expect(here.startsWith(NO_MODEL_KEY)).toBe(true);
    expect(here).toContain("Model gateway on this page");
    expect(here).not.toMatch(/A server admin|virtual key/);
    expect(modelSourceLine(null, BYOK, false)).not.toMatch(/server admin/i);
  });

  it("EX-4 Settings on PromptOwl's gateway says it uses the virtual key on credits", () => {
    expect(modelSourceLine("promptowl", null)).toBe("Hootie and agent runs use PromptOwl's virtual key on your plan's credits.");
  });

  it("EX-5 Settings on the server's own gateway says so", () => {
    expect(modelSourceLine("own", null)).toBe("Hootie and agent runs use this server's own model gateway.");
  });
});

describe("PO-1633: the server reports the sentence where the UI reads it (/health, /admin/settings)", () => {
  it("EX-1, EX-2, EX-3 /health and /settings carry it when no credential resolves, and the hire catalog refuses with it", async () => {
    setupTestEnv();
    delete process.env.ANTHROPIC_API_KEY;
    process.env.HOOTIE_ENABLED = "true";
    try {
      const app = await createTestApp("key", { ownerEmail: "admin@keyless.test" });
      const admin = await registerUser(app, "admin@keyless.test", "Admin");
      const health = await (await app.request("/health")).json();
      expect(health.runner_key_configured).toBe(false);
      expect(health.model_key_reason).toMatch(new RegExp(`^${NO_MODEL_KEY.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      const settings = await jsonRequest(app, "GET", "/admin/settings", undefined, admin.apiKey);
      expect(settings.status).toBe(200);
      expect(settings.data.model_source).toBeNull();
      expect(settings.data.model_key_reason).toBe(health.model_key_reason);
      const { serverUnavailableReason } = await import("../src/hire/catalog.js");
      expect(serverUnavailableReason("hootie")).toBe(health.model_key_reason);
    } finally {
      delete process.env.HOOTIE_ENABLED;
    }
  });
});
