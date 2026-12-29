/**
 * PO-1811 EX-1: the security floor of the dependency tree.
 *
 * Given the lockfile, no installed copy of a package PO-1811 upgrades may sit
 * inside an advisory range that the upgrade fixes. It reads package-lock.json
 * and package.json only, so it needs no network and runs offline in CI; the
 * live `npm audit` check is the manual half of EX-1 (see the ticket).
 *
 * Each row names the GitHub advisories (GHSA ids, from `npm audit --json` on
 * the tree before the upgrade, and on the upgraded tree for semver) whose fixed
 * version is the row's floor. Rows list only advisories PO-1811 closes. Left
 * out on purpose, as out of scope (each is a follow-up ticket): nodemailer's
 * ten advisories fixed only in 10.x, @hono/node-server GHSA-rmxm-3fg6-px4f
 * (fixed in 2.x), esbuild, the vitest, katex and typography chains, and express
 * (flagged only through qs).
 *
 * Versions are compared with a small x.y.z comparator: `semver` is not a
 * direct dependency, and adding one would change package.json (EX-2).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Version = [number, number, number];
/** One vulnerable interval: `gte` inclusive (absent: from 0.0.0), `lt` exclusive. */
type Interval = { gte?: string; lt: string };
type Row = { name: string; vulnerable: Interval[]; advisories: string[] };

function parse(v: string): Version {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v);
  if (!m) throw new Error(`not an x.y.z version: ${v}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compare(a: string, b: string): number {
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

const inInterval = (v: string, r: Interval) => (r.gte === undefined || compare(v, r.gte) >= 0) && compare(v, r.lt) < 0;

const ROWS: Row[] = [
  // Server runtime.
  {
    name: "hono",
    vulnerable: [{ lt: "4.13.16" }],
    advisories: ["GHSA-4m76-xfj5-7975", "GHSA-h7mg-cq63-vhpq", "GHSA-46wx-v44x-9hh2", "GHSA-4h7h-rv7c-7m2v", "GHSA-3gg2-335m-rxc6"],
  },
  { name: "@hono/node-server", vulnerable: [{ lt: "1.19.18" }], advisories: ["GHSA-jpvv-r467-5p4w"] },
  {
    name: "nodemailer",
    vulnerable: [{ lt: "9.1.1" }],
    advisories: ["GHSA-8m3c-c648-2xjj", "GHSA-wmmp-3585-3rmp", "GHSA-2x7j-588g-ccc2", "GHSA-cc9r-2j5m-2m83"],
  },
  {
    name: "markdown-it",
    vulnerable: [{ lt: "14.3.3" }],
    advisories: ["GHSA-r7fv-28h4-cvq7", "GHSA-vfgh-jcmw-g37q", "GHSA-gfr2-rv44-r23c", "GHSA-253c-mchw-3w2r"],
  },
  { name: "linkify-it", vulnerable: [{ lt: "5.0.2" }], advisories: ["GHSA-v245-v573-v5vm"] },
  // The engine's own nested zod 3.x is excepted (ENGINE_ZOD below).
  { name: "zod", vulnerable: [{ lt: "4.6.6" }], advisories: ["GHSA-mrhx-c7xc-m3w5"] },
  {
    name: "fast-uri",
    vulnerable: [{ gte: "3.0.0", lt: "3.1.9" }],
    advisories: [
      "GHSA-v2hh-gcrm-f6hx", "GHSA-7p8r-x3mc-p8w7", "GHSA-f65p-4m7j-42xc", "GHSA-fph4-wmhf-6fwf",
      "GHSA-jqff-g426-hqxp", "GHSA-4c8g-83qw-93j6", "GHSA-qw65-cvwx-89v3", "GHSA-hrr3-gc8f-f4qj",
      "GHSA-w74x-v6f9-j3xg", "GHSA-xhq7-xmqj-769h", "GHSA-333x-w4r6-6crp",
    ],
  },
  { name: "fast-xml-parser", vulnerable: [{ lt: "5.12.1" }], advisories: ["GHSA-474x-hrwr-fgx4", "GHSA-7cfw-w2rf-f3jc"] },
  // Installed with the MCP SDK's express helpers (shipped, never loaded).
  { name: "proxy-addr", vulnerable: [{ gte: "1.1.0", lt: "2.0.8" }], advisories: ["GHSA-jqcg-44mw-7w3h"] },
  { name: "body-parser", vulnerable: [{ gte: "2.0.0", lt: "2.4.0" }], advisories: ["GHSA-v422-hmwv-36x6", "GHSA-27r3-jxmh-p828"] },
  { name: "qs", vulnerable: [{ gte: "2.2.5", lt: "6.16.1" }], advisories: ["GHSA-x5fp-wj9c-mxmx", "GHSA-4mjr-xmp4-gh2g", "GHSA-6pq8-jhm2-2vcw"] },
  {
    name: "ip-address",
    vulnerable: [{ lt: "10.7.4" }],
    advisories: [
      "GHSA-mwp4-54f8-5fhr", "GHSA-4xrf-jv44-h6hh", "GHSA-22jq-vg5j-6vgg", "GHSA-rpw4-54j3-4h4q",
      "GHSA-2vr4-cq9g-pvrc", "GHSA-j6r3-76f7-8jcv", "GHSA-h3mg-xc3c-68pw", "GHSA-rxp7-6hxx-x8q5",
    ],
  },
  {
    name: "dompurify",
    vulnerable: [{ lt: "3.5.0" }],
    advisories: [
      "GHSA-p98j-92pf-mc4p", "GHSA-6688-9rhm-gjv2", "GHSA-c6gr-qvv4-5v3f", "GHSA-cg2g-xh64-v4q7",
      "GHSA-mrv2-3pqr-j5jr", "GHSA-qm7q-q8h9-jg8q", "GHSA-hrxw-jjj6-2g2j",
    ],
  },
  // Build, dev and release tooling.
  // GHSA-p4f5-76q4-ffq7 (critical, >=4.0.0 <6.4.6) sets the floor.
  {
    name: "vite",
    vulnerable: [{ lt: "6.4.6" }],
    advisories: [
      "GHSA-698v-4r3x-3vcv", "GHSA-r825-w8mm-5pxw", "GHSA-587h-7wmj-h5pm", "GHSA-9jrq-w75r-8gcw", "GHSA-rq7h-c2jc-7f22",
      "GHSA-p4f5-76q4-ffq7",
    ],
  },
  { name: "postcss", vulnerable: [{ lt: "8.5.23" }], advisories: ["GHSA-fxqj-rqcc-2cmp", "GHSA-r28c-9q8g-f849"] },
  // concurrently has no advisory of its own: npm audit flags 9.2.1-9.2.3 and
  // 10.0.0-10.0.3 for the shell-quote they pin (the two shell-quote advisories).
  {
    name: "concurrently",
    vulnerable: [
      { gte: "9.2.1", lt: "9.2.4" },
      { gte: "10.0.0", lt: "10.0.4" },
    ],
    advisories: ["GHSA-395f-4hp3-45gv", "GHSA-pqg4-j6r4-53mv"],
  },
  { name: "shell-quote", vulnerable: [{ lt: "1.11.0" }], advisories: ["GHSA-395f-4hp3-45gv", "GHSA-pqg4-j6r4-53mv"] },
  {
    name: "brace-expansion",
    vulnerable: [{ gte: "3.0.0", lt: "5.0.12" }],
    advisories: ["GHSA-3jxr-9vmj-r5cp", "GHSA-mh99-v99m-4gvg", "GHSA-rgw5-rvv9-x895", "GHSA-q2hr-2g5m-vwhr", "GHSA-qhr7-859c-m2p7", "GHSA-6j4f-fj2g-mc7p"],
  },
  { name: "cross-spawn", vulnerable: [{ gte: "7.0.0", lt: "7.1.1" }], advisories: ["GHSA-ghv9-86vm-4v8m", "GHSA-m6qr-m48x-3xhh", "GHSA-w3gc-668g-rf8f"] },
  { name: "browserslist", vulnerable: [{ lt: "4.28.7" }], advisories: ["GHSA-c83g-rgw3-j3cx", "GHSA-73wf-gq98-2v4g"] },
  { name: "baseline-browser-mapping", vulnerable: [{ gte: "2.0.0", lt: "2.11.0" }], advisories: ["GHSA-w5vr-8v7q-w6rv"] },
  { name: "nanoid", vulnerable: [{ lt: "3.3.18" }], advisories: ["GHSA-28wg-ghj8-5hjv", "GHSA-2v37-7h3g-55p8"] },
  { name: "source-map-js", vulnerable: [{ gte: "1.0.0", lt: "1.2.2" }], advisories: ["GHSA-68fv-2mgg-jv7q"] },
  // Only the 3.x copy under read-yaml-file (changesets) is in range; the
  // top-level js-yaml 4.x is not.
  {
    name: "js-yaml",
    vulnerable: [{ lt: "3.15.2" }],
    advisories: ["GHSA-h67p-54hq-rp68", "GHSA-52cp-r559-cp3m", "GHSA-5p4m-2wfm-xmqj", "GHSA-2883-xcg3-v3hh"],
  },
  // Published after the 2026-12-15 audit. Both the 6.x copy (under @babel) and
  // the 7.x copies (changesets, make-dir, node-abi) have an in-range fix.
  {
    name: "semver",
    vulnerable: [
      { gte: "6.0.0", lt: "6.3.2" },
      { gte: "7.0.0", lt: "7.8.6" },
    ],
    advisories: ["GHSA-rfgr-cjwv-66j6"],
  },
];

/** The one allowed exception: zod 3.x inside the engine needs an engine release upstream. */
const ENGINE_ZOD = "node_modules/@promptowl/contextnest-engine/node_modules/zod";

/** Overrides PO-1811 moves, at or above the version that closes their advisories. */
const OVERRIDE_FLOORS: Record<string, string> = {
  "shell-quote": "1.11.0",
  qs: "6.16.1",
  "brace-expansion": "5.0.12",
};

const root = process.cwd();
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")) as {
  packages: Record<string, { version?: string; link?: boolean }>;
};
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { overrides?: Record<string, unknown> };

/** Every lockfile copy of `name`: `{ path, version }`, nested copies included. */
function copiesOf(name: string): Array<{ path: string; version: string }> {
  const suffix = `node_modules/${name}`;
  return Object.entries(lock.packages)
    .filter(([path, entry]) => (path === suffix || path.endsWith(`/${suffix}`)) && !entry.link && entry.version)
    .map(([path, entry]) => ({ path, version: entry.version! }));
}

describe("PO-1811 dependency security floor", () => {
  it("EX-1 no lockfile copy of an in-scope package is inside an advisory range PO-1811 fixes (the engine's nested zod excepted)", () => {
    // Given the lockfile. When every copy of every in-scope package is checked.
    const missing: string[] = [];
    const inside: string[] = [];
    for (const row of ROWS) {
      const copies = copiesOf(row.name);
      // A row that matches nothing is a typo, not a pass.
      if (copies.length === 0) missing.push(row.name);
      for (const copy of copies) {
        if (row.name === "zod" && copy.path === ENGINE_ZOD) continue;
        const hit = row.vulnerable.find((r) => inInterval(copy.version, r));
        if (hit) {
          const range = `${hit.gte ? `>=${hit.gte} ` : ""}<${hit.lt}`;
          inside.push(`${copy.path}@${copy.version} is inside ${range} (${row.advisories.join(", ")})`);
        }
      }
    }
    // Then none is inside a range the upgrade fixes.
    expect(missing, "every row names a package that is in the lockfile").toEqual([]);
    expect(inside, "lockfile copies still inside an advisory range PO-1811 fixes").toEqual([]);
  });

  it("EX-1 the shell-quote, qs and brace-expansion overrides are at fixed versions and match every lockfile copy", () => {
    // Given package.json's overrides and the lockfile.
    const overrides = pkg.overrides ?? {};
    const low: string[] = [];
    const drift: string[] = [];
    // When each override PO-1811 moves is read.
    for (const [name, floor] of Object.entries(OVERRIDE_FLOORS)) {
      const value = overrides[name];
      expect(typeof value, `package.json overrides "${name}" with a version string`).toBe("string");
      if (compare(value as string, floor) < 0) low.push(`overrides.${name} is ${value as string}, below the fixed ${floor}`);
    }
    // And every package forced by a plain version-string override.
    for (const [name, value] of Object.entries(overrides)) {
      if (typeof value !== "string") continue;
      const copies = copiesOf(name);
      expect(copies.length, `the lockfile has a copy of the overridden "${name}"`).toBeGreaterThan(0);
      for (const copy of copies) {
        if (copy.version !== value) drift.push(`${copy.path}@${copy.version} does not match overrides.${name} ${value}`);
      }
    }
    // Then each is at or above its fix, and the lockfile agrees with it.
    expect(low, "overrides below the version that closes their advisories").toEqual([]);
    expect(drift, "lockfile copies that disagree with their override").toEqual([]);
  });
});
