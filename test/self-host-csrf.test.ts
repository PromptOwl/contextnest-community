/**
 * PO-1811 EX-7: a form on another site cannot write as a signed-in person.
 *
 * Browser sign-in lives in the session cookie. The server reads a text/plain
 * body as JSON, so the cookie's SameSite=Lax is what keeps a cross-site form
 * post from carrying it: the browser leaves the cookie off, and the post
 * arrives as nobody. Given a person signed in with that cookie, when another
 * site posts a form (urlencoded, multipart or text/plain) to a write route,
 * the write does not happen, as before the upgrade.
 *
 * The cross-site post is sent as a browser sends it under SameSite=Lax: with
 * the other site's Origin and Sec-Fetch-Site, and without the cookie. The
 * browser half (that the cookie really is left off) is the e2e test CN-SELFHOST-002.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupTestEnv, createTestApp, registerUser } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
beforeEach(() => {
  env = setupTestEnv();
});
afterEach(async () => {
  await env.cleanup();
});

const CROSS_SITE = {
  Origin: "https://attacker.example",
  Referer: "https://attacker.example/form.html",
  "Sec-Fetch-Site": "cross-site",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Dest": "document",
};

describe("PO-1811 session cookie and cross-site form posts", () => {
  it("EX-7 the session cookie is HttpOnly and SameSite=Lax, and a form or text/plain post without the cookie is refused and writes nothing", async () => {
    // Given a person who signs in with a password and gets the session cookie.
    const app = await createTestApp("key");
    await registerUser(app, "po1811-csrf@example.com");
    const login = await app.request("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "po1811-csrf@example.com", password: "testpass" }),
    });
    expect(login.status).toBe(200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    const session = setCookie.split(",").map((c) => c.trim()).find((c) => /^cnst_session=/.test(c)) ?? "";
    expect(session, `set-cookie: ${setCookie}`).not.toBe("");
    // Then the cookie is out of scripts' reach and left off cross-site posts.
    expect(session).toMatch(/;\s*HttpOnly/i);
    expect(session).toMatch(/;\s*SameSite=Lax/i);
    const cookie = session.split(";")[0];
    const before = await app.request("/nests", { headers: { Cookie: cookie } });
    expect(before.status).toBe(200);
    const nestsBefore = ((await before.json()) as { nests: Array<{ name: string }> }).nests.length;

    // When another site posts forms to POST /nests (the browser sends no cookie).
    const name = "PO-1811 forged nest";
    const multipart = new FormData();
    multipart.set("name", name);
    const posts: Array<[string, RequestInit]> = [
      ["urlencoded", { body: new URLSearchParams({ name }).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded" } }],
      ["multipart", { body: multipart }],
      ["text/plain", { body: JSON.stringify({ name }), headers: { "Content-Type": "text/plain" } }],
      ["text/plain form", { body: `{"name":"${name}","x":"=1"}`, headers: { "Content-Type": "text/plain;charset=UTF-8" } }],
    ];
    for (const [kind, init] of posts) {
      const res = await app.request("/nests", {
        method: "POST",
        ...init,
        headers: { ...CROSS_SITE, ...(init.headers as Record<string, string> | undefined) },
      });
      // Then each is refused as unauthenticated.
      expect(res.status, `${kind} post answered ${res.status}`).toBe(401);
    }

    // And nothing was written: the person's nests are as before.
    const after = await app.request("/nests", { headers: { Cookie: cookie } });
    const nests = ((await after.json()) as { nests: Array<{ name: string }> }).nests;
    expect(nests.map((n) => n.name)).not.toContain(name);
    expect(nests.length).toBe(nestsBefore);

    // And the missing cookie is why: the person's own text/plain post, with it, writes.
    const own = await app.request("/nests", {
      method: "POST",
      body: JSON.stringify({ name: "PO-1811 own nest" }),
      headers: { "Content-Type": "text/plain", Cookie: cookie },
    });
    expect(own.status, await own.text()).toBe(201);
  });
});
