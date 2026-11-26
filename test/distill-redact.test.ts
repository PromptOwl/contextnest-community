/** Regression checks for the redaction of the repository read. */
import { describe, it, expect } from "vitest";
import { redactSecrets } from "../src/distill/redact.js";
import { fetchSource } from "../src/distill/sources/index.js";

describe("redactSecrets", () => {
  it.each([
    ['"password": "correct horse!"', /horse/],
    ['"client_secret": "a1b2c3d4e5"', /a1b2c3/],
    ["AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG", /wJalr/],
    ['SECRET_KEY = "django-insecure-x!y"', /django/],
    ["Authorization: Bearer abcdefghijklmnopqrstuvwx", /abcdefgh/],
    [`npm_${"a".repeat(36)}`, /npm_a/],
    [`glpat-${"a".repeat(20)}`, /glpat-a/],
    ["https://hooks.slack.com/services/T000/B000/XXXX", /T000/],
    [`ghu_${"a".repeat(36)}`, /ghu_a/],
    ["-----BEGIN RSA PRIVATE KEY-----\nMIIEcut", /MIIE/],
  ])("removes %s", (text, leak) => {
    expect(redactSecrets(`before ${text} after`)).not.toMatch(leak);
  });

  it("keeps ordinary text", () => {
    const text = "The password policy needs 12 characters. A secret is a value in the vault. See docs/api-keys.md.";
    expect(redactSecrets(text)).toBe(text);
  });
});

describe("the cut of a long file", () => {
  it("does not let part of a split key into the text, also when a redaction before it makes the text shorter", async () => {
    const sha = "a".repeat(40);
    const key = `ghp_${"Z".repeat(36)}`;
    const pem = `-----BEGIN RSA PRIVATE KEY-----\n${"M".repeat(9_000)}\n-----END RSA PRIVATE KEY-----\n`;
    for (const cut of [14_000, 24_000]) {
      const readme = `${pem}${"x ".repeat(20_000)}`.slice(0, cut - 21) + "\n" + key + " tail".repeat(5_000);
      const fake = async (u: string | URL) => {
        const url = String(u);
        if (url.endsWith("/repos/acme/widgets")) return new Response(JSON.stringify({ full_name: "acme/widgets", default_branch: "main" }));
        if (url.endsWith("/commits/main")) return new Response(sha);
        if (url.includes("/git/trees/")) return new Response(JSON.stringify({ tree: [{ path: "README.md", type: "blob", sha, size: readme.length }] }));
        if (url.startsWith("https://raw.githubusercontent.com/")) return new Response(readme);
        return new Response("", { status: 404 });
      };
      const doc = await fetchSource(new URL("https://github.com/acme/widgets"), fake);
      expect(doc.sections.map((s) => s.text).join("\n")).not.toMatch(/ghp_|MMMM/);
    }
  });
});
