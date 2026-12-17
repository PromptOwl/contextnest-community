/**
 * The GitHub source of the distill: the file selection, the repository scan,
 * the tree walk, the redaction, and the two readers (with a fake GitHub).
 * The plan is docs/plans/distill-page-github-connect.md, section 7.
 *
 * Each secret in this file is built from parts, so no scanner reads it as real.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync } from "crypto";
import { createTestApp, setupTestEnv } from "./helpers";
import { redactSecrets } from "../src/distill/redact.js";
import { manifestEntries, readmeEntry, selectFilesForCorpus, skipReason, walkTree, type TreeEntry } from "../src/distill/sources/github-select.js";
import { repoScan } from "../src/distill/sources/repo-scan.js";
import { GithubError } from "../src/connections/github/api.js";

const GH_KEY = `gh${"p_"}${"A1b2C3d4".repeat(4)}abcd`;
const MB = 1_000_000;
const fill = (unit: string, size = MB) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
const millis = (fn: () => unknown) => {
  const t = performance.now();
  fn();
  return performance.now() - t;
};

// ─── redactSecrets ──────────────────────────────────────────────────────────

describe("redactSecrets", () => {
  const pem = (kind: string) => `-----BEGIN ${kind}PRIVATE KEY-----\n${"MIIEabc123+/".repeat(20)}\n-----END ${kind}PRIVATE KEY-----`;
  const SECRETS: Array<[name: string, secret: string]> = [
    ["a private key", pem("")],
    ["an RSA private key", pem("RSA ")],
    ["an OPENSSH private key", pem("OPENSSH ")],
    ["an sk- key", `sk${"-"}${"a1B2".repeat(8)}`],
    ["an sk-ant- key", `sk${"-ant-"}api03-${"a1B2_-".repeat(6)}`],
    ["an sk-proj- key", `sk${"-proj-"}${"a1B2_-".repeat(6)}`],
    ["a Stripe live key", `sk${"_live_"}${"a1B2".repeat(6)}`],
    ["a Stripe test key", `sk${"_test_"}${"a1B2".repeat(6)}`],
    ["a Stripe restricted key", `rk${"_live_"}${"a1B2".repeat(6)}`],
    ["an AWS key id", `AK${"IA"}${"Q1W2E3R4T5Y6U7I8"}`],
    ["a Google key", `AI${"za"}${"a1B2_".repeat(7)}`],
    ...(["ghp", "gho", "ghu", "ghs", "ghr", "github_pat"] as const).map((p): [string, string] => [`a ${p} token`, `${p}${"_"}${"A1b2C3d4".repeat(4)}`]),
    ["a Slack token", `xo${"xb-"}123456789012-${"a1B2".repeat(6)}`],
    ["a JWT", `ey${"J"}hbGciOiJIUzI1NiJ9.ey${"J"}zdWIiOiIxMjM0In0.${"a1B2".repeat(8)}`],
    ["a social security number", "123-45-6789"],
    ["an email address", "jane.doe+x@corp.example.com"],
  ];

  it.each(SECRETS)("removes %s", (_name, secret) => {
    const out = redactSecrets(`Before ${secret} after`);
    expect(out).not.toContain(secret);
    expect(out).toMatch(/^Before \[[A-Za-z_-]+\] after$/);
  });

  it.each(["password", "passwd", "secret", "api_key", "api-key", "apikey", "access_token", "bearer", "client_secret", "DB_PASSWORD"])("removes the value of %s", (name) => {
    for (const line of [`${name}=hunter2hunter2`, `${name}: 'hunter2hunter2'`, `${name} = "hunter2hunter2"`]) {
      expect(redactSecrets(line), line).not.toContain("hunter2");
    }
  });

  it("removes each secret of a text, not only the first one", () => {
    const text = SECRETS.map(([, s]) => s).join("\n");
    const out = redactSecrets(`${text}\n${text}`);
    for (const [name, s] of SECRETS) expect(out, name).not.toContain(s);
  });

  it("removes a private key that has no end line, to the end of the text", () => {
    const cut = pem("RSA ").slice(0, 120);
    expect(redactSecrets(`Keep this. ${cut}`)).toBe("Keep this. [REDACTED_PRIVATE_KEY]");
  });

  it("keeps text that is not a secret", () => {
    const text = [
      "Use scikit-learn and sk-learn with ghp_short.",
      "The password is in the vault. The secret of good bread is time.",
      "Call 555-1234 on 2026-11-24. AKIA is a prefix. eyJ is a prefix.",
      "git@github.com is not here; see @scope/package and a@b.",
    ].join("\n").replace("git@github.com", "the remote");
    expect(redactSecrets(text)).toBe(text);
  });

  // One hostile 1 MB input for each pattern: near matches that fail late.
  const jwtBlock = `${"-eyJaaaaa".repeat(220)}.${"a".repeat(4000)} `;
  const emailBlock = `${"a.".repeat(32)}@${"1.".repeat(127)} `;
  it.each([
    ["private key starts", "-----BEGIN PRIVATE KEY-----"],
    ["private key starts that never close", "-----BEGIN A A A A "],
    ["private key ends that never close", "-----BEGIN PRIVATE KEY----------END "],
    ["sk- prefixes", "sk-"],
    ["sk-ant- prefixes", "sk-ant-aaaa"],
    ["Stripe prefixes", "sk_live_"],
    ["AWS prefixes", "AKIA"],
    ["Google prefixes", "AIza"],
    ["GitHub prefixes", "ghp_"],
    ["GitHub fine-grained prefixes", "github_pat_aaaaaaa-"],
    ["Slack prefixes", "xoxb-"],
    ["JWT heads", "-eyJaaaaaaaaa"],
    ["JWT heads with one dot", jwtBlock],
    ["number groups", "123-45-"],
    ["password names and spaces", "password                    "],
    ["secret assignments", "secret = "],
    ["email local parts", "a."],
    ["email local parts with a dash", "a-a-a-a@"],
    ["email domains with no end", emailBlock],
  ])("stays fast on 1 MB of %s", (_name, unit) => {
    expect(millis(() => redactSecrets(fill(unit)))).toBeLessThan(3_000);
  });
});

// ─── selection ──────────────────────────────────────────────────────────────

describe("skipReason", () => {
  it.each([
    ["node_modules/a/index.js", /noise/],
    ["packages/x/dist/index.js", /noise/],
    ["src/a.test.ts", /test/],
    ["tests/helper.py", /test/],
    ["e2e/login.ts", /test/],
    ["package-lock.json", /lockfile/],
    ["src/__generated__/schema.ts", /generated/],
    ["adr.png", /asset/],
    ["public/app.min.js", /asset/],
    [".env", /not source/],
    ["id_rsa.pem", /not source/],
    ["data.csv", /not source/],
    ["LICENSE.md", /license/],
    ["CHANGELOG.md", /changelog/],
    ["requirements-dev.txt", /package list/],
  ])("leaves out %s", (path, reason) => {
    expect(skipReason(path)).toMatch(reason);
  });
  it.each(["src/index.ts", "main.go", "README.md", "docs/ARCHITECTURE.md", "adr-001.md", "notes.txt", "road-cars.txt", "docs/guide.md", "docs/setup.rst", "pages/intro.mdx", "manual.adoc"])("keeps %s", (path) => {
    expect(skipReason(path)).toBeNull();
  });
});

describe("selectFilesForCorpus", () => {
  const tree = (paths: string[]): TreeEntry[] => paths.map((path) => ({ path }));
  const pick = (paths: string[], max: number, manifest?: object) =>
    selectFilesForCorpus(
      tree(paths),
      repoScan({ files: tree(paths), manifests: manifest ? [{ path: "package.json", content: JSON.stringify(manifest) }] : [] }),
      max,
    ).map((e) => e.path);

  it("stops at the maximum, and gives the same answer for a different order of the tree", () => {
    const paths = Array.from({ length: 200 }, (_, i) => `src/m${String(i).padStart(3, "0")}.ts`);
    const got = pick(paths, 30);
    expect(got).toHaveLength(30);
    expect(pick([...paths].reverse(), 30)).toEqual(got);
  });

  it("ranks the routes of a web app above its components, and an example below the same kind of file", () => {
    const got = pick(["components/button.tsx", "app/api/users/route.ts", "examples/lib/a.ts", "lib/a.ts"], 10, { dependencies: { next: "1" } });
    expect(got[0]).toBe("app/api/users/route.ts");
    expect(got.indexOf("components/button.tsx")).toBeGreaterThan(0);
    expect(got.indexOf("examples/lib/a.ts")).toBe(3);
  });

  it("ranks the commands of a CLI first", () => {
    expect(pick(["src/util/strings.ts", "src/commands/add.ts"], 1, { dependencies: { commander: "1" }, bin: "x" })).toEqual(["src/commands/add.ts"]);
  });

  it("stays fast on a hostile 1 MB tree", () => {
    const deep = Array.from({ length: 250 }, (_, i) => `${"app/".repeat(1_000)}x${i}.ts`);
    expect(millis(() => pick(deep, 30))).toBeLessThan(4_000);
    const bins = Array.from({ length: 30_000 }, (_, i) => `bin/aaaaaaaa${i}.ts`);
    expect(millis(() => pick(bins, 30))).toBeLessThan(4_000);
  });
});

describe("manifestEntries and readmeEntry", () => {
  it("gives the root manifests first, at most 12, with no vendored manifest", () => {
    const nested = Array.from({ length: 40 }, (_, i) => ({ path: `examples/e${i}/package.json` }));
    const got = manifestEntries([...nested, { path: "node_modules/x/package.json" }, { path: "package.json" }, { path: "go.mod" }]).map((e) => e.path);
    expect(got).toHaveLength(12);
    expect(got.slice(0, 2)).toEqual(["go.mod", "package.json"]);
    expect(got).not.toContain("node_modules/x/package.json");
  });
  it("finds the README that GitHub shows, and no README of a subfolder", () => {
    expect(readmeEntry([{ path: "docs/README.md" }, { path: "readme.md" }])?.path).toBe("readme.md");
    expect(readmeEntry([{ path: ".github/README.md" }])?.path).toBe(".github/README.md");
    expect(readmeEntry([{ path: "packages/a/README.md" }])).toBeNull();
  });
});

// ─── repoScan ───────────────────────────────────────────────────────────────

describe("repoScan", () => {
  const scan = (paths: string[], pkg?: unknown) =>
    repoScan({ files: paths.map((path) => ({ path })), manifests: pkg === undefined ? [] : [{ path: "package.json", content: typeof pkg === "string" ? pkg : JSON.stringify(pkg) }] });

  it.each([
    ["webapp", ["app/page.tsx"], { dependencies: { next: "1" } }],
    ["cli", ["bin/run.js"], { dependencies: { commander: "1" } }],
    ["library", ["src/index.ts"], { exports: "./dist/index.js" }],
    ["data-pipeline", ["models/a.sql"], { dependencies: { "dbt-core": "1" } }],
    ["unknown", ["notes/a.txt"], undefined],
  ])("reads the archetype %s", (archetype, paths, pkg) => {
    expect(scan(paths, pkg).archetype).toBe(archetype);
  });

  it("does not read a framework of devDependencies as the archetype", () => {
    expect(scan(["src/index.ts"], { main: "index.js", devDependencies: { express: "1" } }).archetype).toBe("library");
  });

  it("lists the packages of a monorepo", () => {
    const fp = scan(["packages/a/package.json", "packages/b/package.json", "other/package.json"], { workspaces: ["packages/*"] });
    expect(fp.isMonorepo).toBe(true);
    expect(fp.packages).toEqual(["packages/a", "packages/b"]);
  });

  it("counts languages with no noise folder", () => {
    expect(scan(["a.ts", "b.ts", "c.py", "node_modules/x.rb"]).languages.map((l) => [l.language, l.files])).toEqual([["TypeScript", 2], ["Python", 1]]);
  });

  it.each([
    ["not JSON", "{"],
    ["null", "null"],
    ["a list", "[]"],
    ["wrong types", { dependencies: "x", workspaces: [1, null, { a: 1 }], bin: 0 }],
    ["a prototype key", '{"dependencies":{"__proto__":"1","constructor":"1"},"workspaces":{"packages":"x"}}'],
  ])("reads a hostile manifest (%s) with no error", (_name, pkg) => {
    expect(() => scan(["src/index.ts"], pkg)).not.toThrow();
  });

  it("stays fast on a 1 MB manifest with many workspaces and a tree with many packages", () => {
    // The person chooses the repository, so the manifest and the tree are hostile input.
    const content = `{"workspaces":[${Array.from({ length: 80_000 }, (_, i) => `"w${i}/*"`).join(",")}]}`;
    expect(content.length).toBeLessThan(MB);
    const files = Array.from({ length: 2_000 }, (_, i) => ({ path: `p${i}/package.json` }));
    expect(millis(() => repoScan({ files, manifests: [{ path: "package.json", content }] }))).toBeLessThan(2_000);
  }, 120_000);
});

// ─── walkTree ───────────────────────────────────────────────────────────────

describe("walkTree", () => {
  type Answer = Awaited<ReturnType<Parameters<typeof walkTree>[0]>>;
  /** `answers` has one entry for each "sha" (one level) and "sha:r" (recursive). */
  function trees(answers: Record<string, Answer | Error>) {
    const calls: string[] = [];
    return {
      calls,
      get: async (sha: string, recursive: boolean) => {
        const key = recursive ? `${sha}:r` : sha;
        calls.push(key);
        const a = answers[key];
        if (!a) throw new Error("too large");
        if (a instanceof Error) throw a;
        return a;
      },
    };
  }
  const blob = (path: string) => ({ path, type: "blob", sha: "a".repeat(40), size: 1 });
  const dir = (path: string, sha: string) => ({ path, type: "tree", sha });

  it("reads a normal tree with one call, files only", async () => {
    const t = trees({ "root:r": { tree: [blob("a.ts"), dir("src", "s"), blob("src/b.ts"), { path: "sub", type: "commit", sha: "x" }] } });
    const got = await walkTree(t.get, "root", 20);
    expect(t.calls).toEqual(["root:r"]);
    expect(got).toEqual({ incomplete: false, tree: ["a.ts", "src/b.ts"].map((path) => ({ path, size: 1, sha: "a".repeat(40) })) });
  });

  it("reads each folder of a truncated tree, and splits only the folder that is too large", async () => {
    const t = trees({
      "root:r": { truncated: true, tree: [blob("partial.ts")] },
      root: { tree: [blob("a.ts"), dir("src", "s"), dir("big", "b"), dir("node_modules", "n")] },
      "s:r": { tree: [blob("x/y.ts")] },
      "b:r": { truncated: true, tree: [] },
      b: { tree: [blob("c.ts"), dir("d", "d")] },
      "d:r": { tree: [blob("e.ts")] },
    });
    const got = await walkTree(t.get, "root", 20);
    expect(got.tree.map((e) => e.path).sort()).toEqual(["a.ts", "big/c.ts", "big/d/e.ts", "src/x/y.ts"]);
    expect(got.incomplete).toBe(false);
    expect(t.calls).not.toContain("n:r");
  });

  it("reads each folder of a tree that is too large for the cap", async () => {
    const t = trees({ root: { tree: [dir("src", "s")] }, "s:r": { tree: [blob("b.ts")] } });
    const got = await walkTree(t.get, "root", 20);
    expect(got).toMatchObject({ incomplete: false, tree: [{ path: "src/b.ts" }] });
  });

  it("reads a folder of 200,000 files that GitHub gives in parts", async () => {
    // Plan section 7: "walkTree handles a cut tree." Each part is below the cap of one answer.
    const answers: Record<string, Answer> = { "root:r": { truncated: true }, root: { tree: [dir("src", "s")] }, "s:r": { truncated: true }, s: { tree: Array.from({ length: 10 }, (_, i) => dir(`d${i}`, `d${i}`)) } };
    for (let i = 0; i < 10; i++) answers[`d${i}:r`] = { tree: Array.from({ length: 20_000 }, (_, n) => blob(`f${n}.ts`)) };
    expect((await walkTree(trees(answers).get, "root", 20)).tree).toHaveLength(200_000);
  });

  it("stops at the call limit and reports that the tree is not complete", async () => {
    const answers: Record<string, Answer> = { "root:r": { truncated: true }, root: { tree: Array.from({ length: 50 }, (_, i) => dir(`d${i}`, `d${i}`)) } };
    for (let i = 0; i < 50; i++) answers[`d${i}:r`] = { tree: [blob("f.ts")] };
    const t = trees(answers);
    const got = await walkTree(t.get, "root", 10);
    expect(t.calls).toHaveLength(10);
    expect(got.incomplete).toBe(true);
    expect(got.tree).toHaveLength(8);
  });

  it("stops at the call limit on a tree that has no end", async () => {
    let calls = 0;
    const got = await walkTree(
      async (_sha, recursive) => {
        calls++;
        return recursive ? { truncated: true, tree: [] } : { tree: Array.from({ length: 10 }, (_, i) => dir(`d${i}`, `s${calls}-${i}`)) };
      },
      "root",
      25,
    );
    expect(calls).toBe(25);
    expect(got.incomplete).toBe(true);
  });

  it("stops at once when GitHub refuses", async () => {
    const t = trees({ "root:r": new GithubError("GitHub limits the number of requests.", 403, true) });
    await expect(walkTree(t.get, "root", 20)).rejects.toThrow(/limits the number/);
    expect(t.calls).toEqual(["root:r"]);
  });

  it.each(["../x.ts", "a/../../x.ts", "a/..", "..", ".", "./x.ts", "/etc/passwd", "a//b.ts", "a/", ""])("drops the hostile path %j", async (path) => {
    const t = trees({ "root:r": { truncated: true }, root: { tree: [blob(path), dir(path, "evil"), blob("ok.ts")] }, "evil:r": { tree: [blob("x.ts")] } });
    const got = await walkTree(t.get, "root", 20);
    expect(got.tree.map((e) => e.path)).toEqual(["ok.ts"]);
    expect(t.calls).not.toContain("evil:r");
  });

  it("reads an answer with wrong types as no files", async () => {
    const t = trees({ "root:r": { tree: [{ type: "blob" }, { path: 5, type: "blob" }, {}] as any } });
    expect((await walkTree(t.get, "root", 20)).tree).toEqual([]);
  });
});

// ─── the readers ────────────────────────────────────────────────────────────

const COMMIT = "c".repeat(40);
const shaOf = (path: string) => createHash("sha1").update(path).digest("hex");
interface Call {
  method: string;
  url: string;
  auth: string | null;
  body: any;
}

/** A fake GitHub with one repository, acme/widgets. The default answer is 404. */
function fakeRepo(files: Record<string, string | Uint8Array>, opts: { record?: object; tree?: Array<Record<string, unknown>>; overrides?: Record<string, () => Response> } = {}) {
  const calls: Call[] = [];
  const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  const api = "https://api.github.com/repos/acme/widgets";
  const tree = opts.tree ?? Object.entries(files).map(([path, text]) => ({ path, type: "blob", sha: shaOf(path), size: text.length }));
  const fetchImpl = async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const headers = new Headers(init.headers);
    calls.push({ method: init.method ?? "GET", url, auth: headers.get("authorization"), body: init.body ? JSON.parse(String(init.body)) : null });
    const override = opts.overrides?.[url];
    if (override) return override();
    if (/\/app\/installations\/\d+\/access_tokens$/.test(url)) return json({ token: "ghs_installation" });
    if (url === api) return json({ full_name: "acme/widgets", default_branch: "main", private: false, description: "Widgets for bakeries.", ...opts.record });
    if (url === `${api}/commits/main`) return new Response(COMMIT);
    if (url === `${api}/git/trees/${COMMIT}?recursive=1`) return json({ tree });
    const rawFile = /^https:\/\/raw\.githubusercontent\.com\/acme\/widgets\/[^/]+\/(.+)$/.exec(url);
    const blobSha = new RegExp(`^${api}/git/blobs/([0-9a-f]+)$`).exec(url);
    const path = rawFile ? decodeURIComponent(rawFile[1]!) : blobSha ? Object.keys(files).find((p) => shaOf(p) === blobSha[1]) : undefined;
    const text = path === undefined ? undefined : files[path];
    return text === undefined ? new Response("{}", { status: 404 }) : new Response(text as BodyInit);
  };
  return { calls, fetchImpl: fetchImpl as any, urls: () => calls.map((x) => x.url), hosts: () => [...new Set(calls.map((x) => new URL(x.url).host))] };
}

const SETTINGS = {
  GITHUB_APP_ID: "4242",
  GITHUB_APP_SLUG: "nest-distill",
  GITHUB_APP_CLIENT_ID: "Iv1.client",
  GITHUB_APP_CLIENT_SECRET: "app-client-secret",
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};

describe("the GitHub source", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let mod: {
    source: typeof import("../src/distill/sources/github.js");
    index: typeof import("../src/distill/sources/index.js");
    site: typeof import("../src/distill/sources/site.js");
    service: typeof import("../src/distill/service.js");
    store: typeof import("../src/connections/store.js");
  };

  beforeAll(async () => {
    vi.doMock("../src/metacognition/net.js", async () => ({
      ...(await vi.importActual<typeof import("../src/metacognition/net.js")>("../src/metacognition/net.js")),
      guardedFetch: () => async (u: string) => {
        throw new Error(`The reader did not use the fetch of its context: ${u}`);
      },
    }));
    env = setupTestEnv();
    Object.assign(process.env, SETTINGS);
    await createTestApp("key");
    mod = {
      source: await import("../src/distill/sources/github.js"),
      index: await import("../src/distill/sources/index.js"),
      site: await import("../src/distill/sources/site.js"),
      service: await import("../src/distill/service.js"),
      store: await import("../src/connections/store.js"),
    };
  });
  afterAll(async () => {
    vi.doUnmock("../src/metacognition/net.js");
    for (const k of Object.keys(SETTINGS)) delete process.env[k];
    await env.cleanup();
  });

  const read = (gh: ReturnType<typeof fakeRepo>, repo = "acme/widgets", userId = "") =>
    mod.index.readSource(mod.index.parseSource({ kind: "github", repo }), { userId, fetchImpl: gh.fetchImpl });
  const connect = (userId: string, repo: object = {}) =>
    mod.store.saveConnection(userId, "github", {
      accountId: "1",
      accountLabel: "octo",
      data: { installations: [{ id: 77, account: "acme", repos: [{ id: 555, owner: "acme", name: "widgets", private: true, default_branch: "main", ...repo }] }], truncated: false },
    });

  const FILES = { "README.md": "# Widgets\nBlue widgets.", "package.json": '{"name":"widgets","dependencies":{"next":"1"}}', "app/api/users/route.ts": "export const GET = 1;", "src/a b.ts": "export const a = 1;" };

  describe("parse", () => {
    it.each([
      ["acme/widgets", "https://github.com/acme/widgets"],
      ["github.com/acme/widgets", "https://github.com/acme/widgets"],
      ["http://github.com/acme/widgets", "https://github.com/acme/widgets"],
      ["https://www.github.com/acme/widgets/", "https://www.github.com/acme/widgets/"],
      ["git@github.com:acme/widgets.git", "https://github.com/acme/widgets.git"],
    ])("accepts %s", (repo, url) => {
      const ref = mod.source.githubSource.parse({ repo });
      expect(ref).toMatchObject({ owner: "acme", repo: "widgets", ref: null });
      expect(mod.source.githubSource.locator(ref)).toBe(url);
    });

    it("puts an explicit branch in the place of the branch of the URL", () => {
      expect(mod.source.githubSource.parse({ repo: "https://github.com/acme/widgets/tree/old", ref: "feature/x" })).toMatchObject({ ref: "feature/x" });
    });

    it.each([
      "",
      "acme",
      "../..",
      "acme/..",
      "https://github.com.evil.test/acme/widgets",
      "https://evil.test/acme/widgets",
      "https://user:pw@github.com/acme/widgets",
      "https://github.com:8443/acme/widgets",
      "acme/widgets extra",
    ])("refuses %j", (repo) => {
      expect(() => mod.source.githubSource.parse({ repo })).toThrow();
    });

    it.each(["../x", "a..b", ".hidden", "main.lock", "a b", "a?b", "a#b", "%2e%2e", 5, {}])("refuses the branch %j", (ref) => {
      expect(() => mod.source.githubSource.parse({ repo: "acme/widgets", ref })).toThrow(/branch or tag/);
    });
  });

  describe("the anonymous reader", () => {
    it("sends no Authorization, reads each file from the CDN first, and does not use the blob API when the CDN answers", async () => {
      const gh = fakeRepo(FILES);
      await read(gh);
      expect(gh.calls.every((x) => x.auth === null)).toBe(true);
      expect(gh.hosts().sort()).toEqual(["api.github.com", "raw.githubusercontent.com"]);
      expect(gh.urls().filter((u) => u.includes("/git/blobs/"))).toEqual([]);
      expect(gh.urls()).toContain(`https://raw.githubusercontent.com/acme/widgets/${COMMIT}/src/a%20b.ts`);
    });

    it("reads a file from the blob API when the CDN does not have it, and when the CDN does not answer", async () => {
      for (const cdn of [() => new Response("", { status: 503 }), () => { throw new Error("socket closed"); }]) {
        const path = "app/api/users/route.ts";
        const raw = `https://raw.githubusercontent.com/acme/widgets/${COMMIT}/${path}`;
        const gh = fakeRepo(FILES, { overrides: { [raw]: cdn } });
        const doc = await read(gh);
        const blobUrl = `https://api.github.com/repos/acme/widgets/git/blobs/${shaOf(path)}`;
        expect(gh.urls().indexOf(blobUrl)).toBeGreaterThan(gh.urls().indexOf(raw));
        expect(doc.sections.find((s) => s.locator.endsWith(`:${path}`))?.text).toBe("export const GET = 1;");
      }
    });

    it("pins each read of the tree and of a file to one commit", async () => {
      const gh = fakeRepo(FILES);
      await read(gh);
      const reads = gh.urls().filter((u) => u !== "https://api.github.com/repos/acme/widgets" && !u.endsWith("/commits/main"));
      expect(reads.length).toBeGreaterThan(3);
      for (const u of reads) expect(u).toContain(COMMIT);
    });

    it("pins the README to the same commit when the tree has no README at a usual place", async () => {
      // Plan section 7: "Pin all reads to the commit id."
      const gh = fakeRepo({ "package.json": '{"name":"widgets"}' });
      await read(gh);
      const readme = gh.urls().filter((u) => u.includes("/readme"));
      expect(readme).toHaveLength(1);
      expect(readme[0]).toContain(COMMIT);
    });

    it("resolves a branch before the reads and uses its commit", async () => {
      const other = "d".repeat(40);
      const api = "https://api.github.com/repos/acme/widgets";
      const gh = fakeRepo(FILES, {
        overrides: {
          [`${api}/git/matching-refs/heads/feature`]: () => new Response(JSON.stringify([{ ref: "refs/heads/feature/x", object: { sha: other, type: "commit" } }])),
          [`${api}/git/trees/${other}?recursive=1`]: () => new Response(JSON.stringify({ tree: [{ path: "src/b.ts", type: "blob", sha: shaOf("src/b.ts"), size: 9 }] })),
          [`https://raw.githubusercontent.com/acme/widgets/${other}/src/b.ts`]: () => new Response("export {};"),
        },
      });
      const doc = await read(gh, "https://github.com/acme/widgets/tree/feature/x");
      expect(doc.sections.map((s) => s.locator)).toContain(`acme/widgets@${other}:src/b.ts`);
      expect(gh.urls().some((u) => u.includes(COMMIT))).toBe(false);
    });

    it("builds the sections in the order of the plan, with the locator owner/repo@sha:path", async () => {
      const doc = await read(fakeRepo(FILES));
      const at = (p: string) => `acme/widgets@${COMMIT}:${p}`;
      const locators = doc.sections.map((s) => s.locator);
      expect(locators.slice(0, 4)).toEqual(["https://github.com/acme/widgets", at("README.md"), at("tree"), at("scan")]);
      expect(locators).toEqual(expect.arrayContaining([at("app/api/users/route.ts"), at("src/a b.ts")]));
      expect(locators.filter((l) => l === at("README.md"))).toHaveLength(1);
      expect(doc.sections[3]!.text).toMatch(/Kind: webapp/);
    });

    it("lists the first 400 paths of the tree only", async () => {
      const files = Object.fromEntries(Array.from({ length: 450 }, (_, i) => [`data/d${String(i).padStart(3, "0")}.txt`, "x"]));
      const doc = await read(fakeRepo(files));
      const tree = doc.sections.find((s) => s.locator.endsWith(":tree"))!.text;
      expect(tree.split("\n").filter((l) => l.startsWith("data/"))).toHaveLength(400);
    });

    it("reads at most 30 selected files, and the README one time", async () => {
      const files = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`src/m${i}.ts`, `export const m${i} = 1;`]));
      const gh = fakeRepo({ "README.md": "# W", ...files });
      const doc = await read(gh);
      const selected = gh.urls().filter((u) => u.includes("/src/m"));
      expect(selected.length).toBeGreaterThan(20);
      expect(selected.length).toBeLessThanOrEqual(30);
      expect(doc.sections.filter((s) => s.locator.includes(":src/m"))).toHaveLength(selected.length);
      expect(gh.urls().filter((u) => u.endsWith("/README.md"))).toHaveLength(1);
      // With no README in the tree, the limit is exact.
      const bare = fakeRepo(files);
      await read(bare);
      expect(bare.urls().filter((u) => u.includes("/src/m"))).toHaveLength(30);
    });

    it("cuts each file at 12,000 characters", async () => {
      const doc = await read(fakeRepo({ "README.md": "r".repeat(20_000), "src/a.ts": "a".repeat(20_000) }));
      for (const p of ["README.md", "src/a.ts"]) expect(doc.sections.find((s) => s.locator.endsWith(`:${p}`))!.text).toHaveLength(12_000);
    });

    it("leaves out a binary file and a file of more than 1 MB", async () => {
      const gh = fakeRepo({ "src/bin.ts": "a\u0000b", "src/big.ts": "x", "src/ok.ts": "export {};" }, {
        tree: [["src/bin.ts", 3], ["src/big.ts", 5 * MB], ["src/ok.ts", 10]].map(([path, size]) => ({ path, type: "blob", sha: shaOf(String(path)), size })),
      });
      const doc = await read(gh);
      const locators = doc.sections.map((s) => s.locator.split(":").pop());
      expect(locators).toContain("src/ok.ts");
      expect(locators).not.toContain("src/bin.ts");
      expect(gh.urls().some((u) => u.includes("big.ts") || u.endsWith(shaOf("src/big.ts")))).toBe(false);
    });

    it("does not read a hostile path of the tree, and puts no hostile path in a URL", async () => {
      const gh = fakeRepo({ "src/ok.ts": "export {};" }, {
        tree: ["../../evil/repo/main/x.ts", "a/../../x.ts", "src/ok.ts", "src/q?x=1#y.ts", "src/%2e%2e%2fz.ts"].map((path) => ({ path, type: "blob", sha: shaOf(path), size: 5 })),
      });
      await read(gh);
      for (const u of gh.urls()) {
        expect(new URL(u).pathname, u).not.toMatch(/evil/);
        if (u.startsWith("https://raw.")) expect(u, u).toMatch(new RegExp(`^https://raw\\.githubusercontent\\.com/acme/widgets/${COMMIT}/src/`));
      }
      expect(gh.urls()).toContain(`https://raw.githubusercontent.com/acme/widgets/${COMMIT}/src/q%3Fx%3D1%23y.ts`);
      expect(gh.urls()).toContain(`https://raw.githubusercontent.com/acme/widgets/${COMMIT}/src/%252e%252e%252fz.ts`);
    });

    it("reads a tree answer that is larger than a page, and walks the folders of one past 8 MB", async () => {
      const pad = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `docs/${"p".repeat(200)}${i}.dat`, type: "blob", sha: "a".repeat(40), size: 1 }));
      const ok = { path: "src/ok.ts", type: "blob", sha: shaOf("src/ok.ts"), size: 10 };
      const mid = fakeRepo({ "src/ok.ts": "export {};" }, { tree: [...pad(12_000), ok] }); // about 3.4 MB
      expect((await read(mid)).sections.some((s) => s.locator.endsWith(":src/ok.ts"))).toBe(true);
      expect(mid.urls().filter((u) => u.includes("/git/trees/"))).toHaveLength(1);

      const api = "https://api.github.com/repos/acme/widgets";
      const sub = "e".repeat(40);
      const large = fakeRepo({ "src/ok.ts": "export {};" }, {
        tree: pad(35_000), // about 10 MB
        overrides: {
          [`${api}/git/trees/${COMMIT}`]: () => new Response(JSON.stringify({ tree: [{ path: "src", type: "tree", sha: sub }] })),
          [`${api}/git/trees/${sub}?recursive=1`]: () => new Response(JSON.stringify({ tree: [{ ...ok, path: "ok.ts" }] })),
        },
      });
      expect((await read(large)).sections.some((s) => s.locator.endsWith(":src/ok.ts"))).toBe(true);
    });

    it("says in plain words that the GitHub quota is used up", async () => {
      const limited = () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
      const gh = fakeRepo(FILES, { overrides: { "https://api.github.com/repos/acme/widgets": limited } });
      await expect(read(gh)).rejects.toThrow(/limits the number of requests/);
    });

    it("gives the code github_repo_not_found for a 404", async () => {
      await expect(read(fakeRepo({}), "acme/nothing")).rejects.toMatchObject({ code: "github_repo_not_found" });
    });
  });

  describe("the redaction of the sections", () => {
    it("removes a key from the description, the README, a manifest, the tree and a file", async () => {
      const doc = await read(
        fakeRepo(
          { "README.md": `Token ${GH_KEY}`, "package.json": `{"name":"w","x":"${GH_KEY}"}`, "src/a.ts": `const k = "${GH_KEY}";`, [`notes/${GH_KEY}.txt`]: "x" },
          { record: { description: `Use ${GH_KEY}` } },
        ),
      );
      expect(doc.sections.length).toBeGreaterThanOrEqual(6);
      for (const s of doc.sections) expect(s.text, s.locator).not.toContain(GH_KEY);
    });

    it("leaves no part of a key that the cut at 12,000 characters divides", async () => {
      for (const start of [11_970, 11_985, 11_998]) {
        const doc = await read(fakeRepo({ "src/a.ts": `${" ".repeat(start)}${GH_KEY}${" x".repeat(3_000)}` }));
        const text = doc.sections.find((s) => s.locator.endsWith(":src/a.ts"))!.text;
        expect(text, String(start)).not.toMatch(/ghp_[A-Za-z0-9]/);
      }
    });

    it("removes a key that is the name of a selected file, also from the locator that the model reads", async () => {
      // Plan section 7: "Run redactSecrets on each section." A section is a locator and a text.
      const doc = await read(fakeRepo({ "README.md": "# W", [`src/${GH_KEY}.ts`]: "export {};" }));
      const input = mod.service.chunkSource(doc, 10).join("\n");
      expect(input).toContain("export {};");
      expect(input).not.toContain(GH_KEY);
    });
  });

  describe("the connected reader", () => {
    it("leaves out a file that does not answer, and fails when GitHub refuses a file", async () => {
      await connect("flaky");
      const path = "app/api/users/route.ts";
      const blobUrl = `https://api.github.com/repos/acme/widgets/git/blobs/${shaOf(path)}`;
      const slow = fakeRepo(FILES, { overrides: { [blobUrl]: () => { throw new Error("request timed out after 10000ms"); } } });
      const locators = (await read(slow, "acme/widgets", "flaky")).sections.map((s) => s.locator);
      expect(locators.some((l) => l.endsWith(`:${path}`))).toBe(false);
      expect(locators.some((l) => l.endsWith(":src/a b.ts"))).toBe(true);
      const limited = fakeRepo(FILES, { overrides: { [blobUrl]: () => new Response("", { status: 403, headers: { "x-ratelimit-remaining": "0" } }) } });
      await expect(read(limited, "acme/widgets", "flaky")).rejects.toThrow(/limits the number of requests/);
    });

    it("calls no host other than api.github.com, and mints one token for one repository, read-only", async () => {
      await connect("u-host");
      const gh = fakeRepo(FILES, { record: { private: true } });
      const doc = await read(gh, "acme/widgets", "u-host");
      expect(gh.hosts()).toEqual(["api.github.com"]);
      const mint = gh.calls.filter((x) => x.method === "POST");
      expect(mint).toHaveLength(1);
      expect(mint[0]).toMatchObject({ url: "https://api.github.com/app/installations/77/access_tokens", body: { repository_ids: [555], permissions: { contents: "read", metadata: "read" } } });
      expect(Object.keys(mint[0]!.body).sort()).toEqual(["permissions", "repository_ids"]);
      for (const x of gh.calls.filter((y) => y.method === "GET")) expect(x.auth, x.url).toBe("Bearer ghs_installation");
      expect(gh.urls()).toContain(`https://api.github.com/repos/acme/widgets/git/blobs/${shaOf("src/a b.ts")}`);
      expect(doc.sections.map((s) => s.locator)).toContain(`acme/widgets@${COMMIT}:src/a b.ts`);
    });

    it("takes the owner and the name from the snapshot, not from the request", async () => {
      await connect("u-case");
      const gh = fakeRepo(FILES, { record: { private: true } });
      await read(gh, "ACME/WiDgEtS", "u-case");
      expect(gh.urls().every((u) => !/ACME|WiDgEtS/.test(u))).toBe(true);
    });

    it.each([
      ["owner", { owner: "../user" }, "../user/widgets"],
      ["name", { name: ".." }, "acme/.."],
    ])("makes no call when the %s of the snapshot is not valid", async (_what, repo, _ref) => {
      await connect("u-bad", repo);
      const gh = fakeRepo(FILES);
      const parsed = { source: mod.source.githubSource, ref: { url: new URL("https://github.com/acme/widgets"), owner: "acme", repo: "widgets", ref: null, ...("owner" in repo ? { owner: repo.owner } : { repo: repo.name }) } };
      await expect(mod.index.readSource(parsed, { userId: "u-bad", fetchImpl: gh.fetchImpl })).rejects.toThrow(/not a GitHub repository/);
      expect(gh.calls).toEqual([]);
    });

    it("follows a redirect on api.github.com with the token", async () => {
      await connect("u-move");
      const moved = "https://api.github.com/repositories/555";
      const gh = fakeRepo(FILES, {
        overrides: {
          "https://api.github.com/repos/acme/widgets": () => new Response(null, { status: 301, headers: { location: moved } }),
          [moved]: () => new Response(JSON.stringify({ full_name: "acme/widgets", default_branch: "main", private: true })),
        },
      });
      await read(gh, "acme/widgets", "u-move");
      expect(gh.calls.find((x) => x.url === moved)?.auth).toBe("Bearer ghs_installation");
    });

    it.each([
      "https://evil.test/x",
      "//evil.test/x",
      "http://api.github.com/x",
      "https://api.github.com:8443/x",
      "https://api.github.com.evil.test/x",
      "https://api.github.com@evil.test/x",
      "https://raw.githubusercontent.com/acme/widgets/main/a.ts",
      "file:///etc/passwd",
    ])("stops at a redirect to %s and sends nothing to it", async (location) => {
      await connect("u-redirect");
      const gh = fakeRepo(FILES, { overrides: { "https://api.github.com/repos/acme/widgets": () => new Response(null, { status: 302, headers: { location } }) } });
      await expect(read(gh, "acme/widgets", "u-redirect")).rejects.toThrow(/different host/);
      expect(gh.hosts()).toEqual(["api.github.com"]);
      expect(gh.urls().every((u) => new URL(u).origin === "https://api.github.com")).toBe(true);
    });

    it("does not follow a redirect of the token request", async () => {
      await connect("u-mint");
      const mint = "https://api.github.com/app/installations/77/access_tokens";
      const gh = fakeRepo(FILES, { overrides: { [mint]: () => new Response(null, { status: 307, headers: { location: "https://api.github.com/other" } }) } });
      await expect(read(gh, "acme/widgets", "u-mint")).rejects.toThrow(/redirect/);
      expect(gh.urls()).toEqual([mint]);
    });

    it("does not use the connection of a different person", async () => {
      await connect("u-owner");
      const gh = fakeRepo(FILES);
      await read(gh, "acme/widgets", "u-other");
      expect(gh.calls.every((x) => x.auth === null && x.method === "GET")).toBe(true);
    });

    it("reads a public repository with no token when the check is too old", async () => {
      await connect("u-old", { private: false });
      const { getDb } = await import("../src/db/client.js");
      await getDb().run("UPDATE source_connections SET verified_at = ? WHERE user_id = 'u-old'", [new Date(Date.now() - 25 * 3_600_000).toISOString()]);
      const gh = fakeRepo(FILES);
      await read(gh, "acme/widgets", "u-old");
      expect(gh.calls.every((x) => x.auth === null)).toBe(true);
    });
  });

  describe("the chunk limits", () => {
    it("is 10 chunks for GitHub and 6 for a site", () => {
      const sections = Array.from({ length: 30 }, (_, i) => ({ locator: `f${i}`, text: "x".repeat(12_000) }));
      const doc = { title: "t", kind: "k", url: "https://x.test/", sections };
      expect(mod.service.chunkSource(doc, mod.source.githubSource.limits?.maxChunks)).toHaveLength(10);
      expect(mod.service.chunkSource(doc, mod.site.siteSource.limits?.maxChunks)).toHaveLength(6);
    });
  });
});
