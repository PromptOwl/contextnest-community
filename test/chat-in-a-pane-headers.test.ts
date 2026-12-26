/**
 * Chat inside another program's window, the server's side: `frame=none` is a
 * look, not a permission. These guard what holds today: they are green before
 * the change and must stay green.
 *
 * EX-7 another site that puts the page in an iframe is refused, whatever the
 * address asks for; and `/signed-out` is no way around it, nor a way to
 * another site.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { createTestApp, registerUser, setupTestEnv } from "./helpers";

const NAVIGATION = { Accept: "text/html,application/xhtml+xml", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" };
const IN_AN_IFRAME = { ...NAVIGATION, "Sec-Fetch-Dest": "iframe", "Sec-Fetch-Site": "cross-site" };

/** Every header but the ones that name the moment. */
const headersOf = (res: Response) => Object.fromEntries([...res.headers].filter(([k]) => k !== "date"));

describe("chat in a pane: the headers", () => {
  // The app shell, as in spa-fallback-404.test.ts: a checkout without a built
  // UI has none to serve.
  const uiDir = join(process.cwd(), "dist", "web3");
  const shell = join(uiDir, "index.html");
  let shellIsOurs = false;
  let dirIsOurs = false;
  beforeAll(() => {
    if (existsSync(shell)) return;
    dirIsOurs = !existsSync(uiDir);
    mkdirSync(uiDir, { recursive: true });
    writeFileSync(shell, "<!DOCTYPE html><title>ContextNest</title>");
    shellIsOurs = true;
  });
  afterAll(() => {
    if (shellIsOurs) rmSync(shell, { force: true });
    if (dirIsOurs) rmSync(uiDir, { recursive: true, force: true });
  });
  beforeEach(() => setupTestEnv());

  const PANES = [
    "/chat?frame=none",
    "/chat?frame=none&analytics=off",
    "/nest/00000000-0000-4000-8000-000000000000/chat?channel=general&frame=none",
    "/signed-out",
  ];

  it.each(PANES)("EX-7 %s may be framed by this server only", async (path) => {
    const app = await createTestApp("key");
    for (const headers of [NAVIGATION, IN_AN_IFRAME]) {
      const res = await app.request(`http://localhost${path}`, { headers });
      expect(res.headers.get("content-security-policy")).toMatch(/(^|;\s*)frame-ancestors 'self'(;|$)/);
    }
  });

  it("frame=none loosens no header: a signed-in person gets the same ones with it and without", async () => {
    const app = await createTestApp("key");
    const user = await registerUser(app, "olivia@fernhill.test");
    const get = (path: string) => app.request(`http://localhost${path}`, { headers: { ...NAVIGATION, Authorization: `Bearer ${user.apiKey}` } });
    const today = await get("/chat");
    expect(today.status).toBe(200);
    for (const path of ["/chat?frame=none", "/chat?frame=none&analytics=off"]) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(headersOf(res), path).toEqual(headersOf(today));
    }
  });

  it("/signed-out sets no cookie, is not cached, and answers no address with a redirect elsewhere", async () => {
    const app = await createTestApp("key");
    for (const q of ["", "?next=https://elsewhere.test/", "?next=//elsewhere.test", "?return_to=https://elsewhere.test", "?url=javascript:alert(1)"]) {
      const res = await app.request(`http://localhost/signed-out${q}`, { headers: NAVIGATION });
      expect(res.status, q).toBe(200);
      expect(res.headers.get("location"), q).toBeNull();
      expect(res.headers.get("set-cookie"), q).toBeNull();
      expect(res.headers.get("cache-control") ?? "", q).toMatch(/no-cache|no-store/);
      expect(await res.text(), q).not.toContain("elsewhere.test");
    }
  });
});
