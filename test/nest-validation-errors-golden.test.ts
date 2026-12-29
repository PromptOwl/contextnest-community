/**
 * PO-1811 EX-9: REST validation errors do not move with the dependency upgrade.
 *
 * zod validates the request bodies and queries here (the email check, the
 * template input, the ledger query) and hono parses them. Given invalid input
 * to /auth/invite, POST /templates/save, the ledger query and PATCH
 * /admin/settings, when the request is sent, the status and the body are the
 * ones recorded before the upgrade
 * (test/characterization/__golden__/po-1811-validation-errors.json).
 *
 * Recording the golden: CAPTURE_GOLDEN=1 npx vitest run test/nest-validation-errors-golden.test.ts
 * on the tree before an upgrade. After an upgrade a difference is a behaviour
 * change to report, never a fixture to refresh.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Golden, makeNormalizer, type Normalizer } from "./characterization/golden.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

const golden = new Golden("po-1811-validation-errors");
const ADMIN = "po1811-validation-admin@example.com";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let adminKey: string;
let nestId: string;
let norm: Normalizer;
let previousPlane: string | undefined;

beforeAll(async () => {
  // The ledger is part of the workflow plane.
  previousPlane = process.env.FEATURE_WORKFLOW_PLANE;
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: ADMIN, superAdmins: [ADMIN] });
  adminKey = (await registerUser(app, ADMIN)).apiKey;
  const nest = await jsonRequest(app, "POST", "/nests", { name: "PO-1811 validation" }, adminKey);
  nestId = nest.data.nest.id;
  norm = makeNormalizer({ NEST_ID: nestId });
});

afterAll(async () => {
  golden.flush();
  if (previousPlane === undefined) delete process.env.FEATURE_WORKFLOW_PLANE;
  else process.env.FEATURE_WORKFLOW_PLANE = previousPlane;
  await env?.cleanup();
});

/**
 * Send a request as the admin; the status and body, with the run-varying ids
 * blanked. A refused settings PATCH also echoes every current setting, which
 * follows the environment and grows with each new setting, so that echo is
 * left out: the error and the field errors are what the request is answered.
 */
async function send(method: string, path: string, body?: unknown, raw?: string) {
  const res = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${adminKey}`, "Content-Type": "application/json", "X-Confirm-Billing": "true" },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* not JSON: keep the text */
  }
  if (parsed && typeof parsed === "object" && "settings" in parsed && "fieldErrors" in parsed) {
    const { settings: _echo, ...rest } = parsed as Record<string, unknown>;
    void _echo;
    parsed = rest;
  }
  return JSON.parse(norm(JSON.stringify({ status: res.status, body: parsed })));
}

describe("PO-1811 REST validation errors", () => {
  it("EX-9 invalid input to /auth/invite, template save, the ledger query (422 invalid_field) and admin settings gets the same status and body", async () => {
    // Given a server admin. When invalid input is sent to each route.
    const cases: Array<[string, () => Promise<any>]> = [
      // The email check (zod's email format) on an invite.
      ["invite: missing email", () => send("POST", "/auth/invite", {})],
      ["invite: not an email", () => send("POST", "/auth/invite", { email: "not-an-email" })],
      ["invite: quoted local part with a semicolon", () => send("POST", "/auth/invite", { email: '"a;b"@example.com' })],
      ["invite: nested comment", () => send("POST", "/auth/invite", { email: "x@victim.test (c (nested) evil@attacker.test)" })],
      ["invite: malformed JSON body", () => send("POST", "/auth/invite", undefined, '{"email":')],
      // The template input schema.
      ["template save: empty body", () => send("POST", "/templates/save", {})],
      [
        "template save: wrong types",
        () => send("POST", "/templates/save", { nest_id: 7, library_nest_id: nestId, template_id: "Not A Slug!", title: "", include_rows: "yes", exclude: "drafts" }),
      ],
      // The ledger query: 422 invalid_field naming the field.
      ["ledger: limit 0", () => send("GET", `/nests/${nestId}/ledger?limit=0`)],
      ["ledger: limit not a number", () => send("GET", `/nests/${nestId}/ledger?limit=many`)],
      ["ledger: limit too big", () => send("GET", `/nests/${nestId}/ledger?limit=500`)],
      ["ledger: search too long", () => send("GET", `/nests/${nestId}/ledger?q=${"q".repeat(201)}`)],
      ["ledger export: unknown format", () => send("GET", `/nests/${nestId}/ledger/export?format=xml`)],
      ["rollups: unknown grain", () => send("GET", `/nests/${nestId}/rollups?grain=hour`)],
      // Server settings field errors.
      ["admin settings: sign-in gate", () => send("PATCH", "/admin/settings", { promptowl_sign_in_gate: "nonsense" })],
      ["admin settings: body cap too small", () => send("PATCH", "/admin/settings", { max_body_bytes: 1024 })],
      ["admin settings: base URL", () => send("PATCH", "/admin/settings", { public_base_url: "not-a-url" })],
      ["admin settings: from address", () => send("PATCH", "/admin/settings", { notify_email_from: "nest at company" })],
      ["admin settings: from address with a nested comment", () => send("PATCH", "/admin/settings", { notify_email_from: "x@victim.test (c (nested) evil@attacker.test)" })],
    ];
    for (const [label, call] of cases) {
      const reply = await call();
      // Then the status and body are the recorded ones, and each is refused.
      golden.check(label, reply);
      expect(reply.status, `${label}: ${JSON.stringify(reply.body).slice(0, 200)}`).toBeGreaterThanOrEqual(400);
      expect(reply.status, label).toBeLessThan(500);
    }
    // And the ledger's refusals name the field, as 422 invalid_field.
    const ledger = await send("GET", `/nests/${nestId}/ledger?limit=0`);
    expect(ledger.status).toBe(422);
    expect(ledger.body).toMatchObject({ code: "invalid_field", field: "limit" });
  });
});
