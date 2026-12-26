/**
 * Shared by the PO-2082, PO-2133, PO-2135 and PO-2136 suites: run one suite on
 * each database the repo supports, count what a request asks of the database,
 * and call an MCP tool.
 *
 * SQLite always runs. Postgres runs when TEST_DATABASE_URL points at one (the
 * CI "Unit tests (Postgres)" job, which only runs test files that name that
 * variable, so each suite's header does), each suite in its own schema.
 */
import { afterAll, beforeAll, describe, expect, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

export type User = Awaited<ReturnType<typeof registerUser>>;
export type Driver = "sqlite" | "postgres";

const PG_URL = process.env.TEST_DATABASE_URL;

/** The app on one database. `env` is set for the suite and put back after it. */
export class Suite {
  app: any;
  dataDir = "";
  constructor(readonly driver: Driver) {}

  async register(email: string, name = email.split("@")[0]): Promise<User> {
    await resetAuthRateLimit();
    return registerUser(this.app, email, name);
  }

  /** One request; the answer must be a success. */
  async ok(method: string, path: string, body?: unknown, who?: User): Promise<any> {
    const r = await jsonRequest(this.app, method, path, body, who?.apiKey);
    expect(r.status, `${method} ${path}: ${JSON.stringify(r.data)}`).toBeLessThan(300);
    return r.data;
  }

  async nest(owner: User, name: string): Promise<string> {
    return (await this.ok("POST", "/nests", { name }, owner)).nest.id;
  }

  async note(owner: User, nestId: string, title: string, extra: Record<string, unknown> = {}): Promise<string> {
    return (await this.ok("POST", `/nests/${nestId}/nodes`, { title, content: `# ${title}\n`, ...extra }, owner)).node.id;
  }

  member(owner: User, nestId: string, who: User, permission: "read" | "write"): Promise<any> {
    return this.ok("POST", `/nests/${nestId}/collaborators`, { email: who.email, permission }, owner);
  }

  async db() {
    return (await import("../src/db/client.js")).getDb();
  }

  /** The statements `work` sends to the database, transactions included. */
  private async countOnce(work: () => Promise<unknown>): Promise<number> {
    let n = 0;
    const spies: Array<{ mockRestore(): void }> = [];
    if (this.driver === "postgres") {
      const { default: pg } = await import("pg");
      const real = pg.Client.prototype.query as (...a: any[]) => any;
      spies.push(
        vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: any, ...a: any[]) {
          n++;
          return real.apply(this, a);
        } as any),
      );
    } else {
      const db: any = await this.db();
      for (const m of ["get", "all", "run", "exec"]) {
        const real = db[m].bind(db);
        spies.push(
          vi.spyOn(db, m).mockImplementation((...a: any[]) => {
            n++;
            return real(...a);
          }),
        );
      }
    }
    try {
      await work();
    } finally {
      for (const s of spies) s.mockRestore();
    }
    return n;
  }

  /** The least of three runs, after one that warms the caches: work left over
   *  from an earlier request can only add to a run, never take away. */
  async statements(work: () => Promise<unknown>): Promise<number> {
    await work();
    let least = Infinity;
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 60));
      least = Math.min(least, await this.countOnce(work));
    }
    return least;
  }

  async tool(who: { apiKey: string }, path: string, name: string, args: Record<string, unknown>) {
    const res = await this.app.request(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${who.apiKey}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    expect(res.status).toBe(200);
    const body = (res.headers.get("content-type") || "").includes("application/json")
      ? await res.json()
      : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice("data: ".length));
    return {
      text: (body.result?.content ?? []).map((c: any) => c.text ?? "").join("\n") as string,
      data: body.result?.structuredContent as any,
      isError: body.result?.isError === true,
    };
  }
}

/** Stop the server that createTestApp made last: its background work, then its database. */
export async function stopServer(): Promise<void> {
  await (await import("../src/nodes/seal-queue.js")).stopSeals();
  await (await import("../src/db/client.js")).resetDb();
}

/** `define` once per database, each with its own app and data. */
export function onEachDatabase(
  title: string,
  define: (s: Suite) => void,
  opts: {
    env?: Record<string, string>;
    /** Module mocks (vi.doMock) for this suite's app: registered again for each
     *  database, because a mock keeps the modules it was first made with. */
    mocks?: () => void;
  } = {},
): void {
  const drivers: Driver[] = PG_URL ? ["sqlite", "postgres"] : ["sqlite"];
  describe.each(drivers)(`${title} (%s)`, (driver) => {
    const s = new Suite(driver);
    let env: ReturnType<typeof setupTestEnv>;
    const before = new Map<string, string | undefined>();

    beforeAll(async () => {
      if (driver === "postgres") process.env.TEST_SUITE_PG_URL = PG_URL;
      else delete process.env.TEST_SUITE_PG_URL;
      env = setupTestEnv();
      s.dataDir = env.dataDir;
      for (const [k, v] of Object.entries(opts.env ?? {})) {
        before.set(k, process.env[k]);
        process.env[k] = v;
      }
      opts.mocks?.();
      s.app = await createTestApp("key");
    }, 120_000);

    afterAll(async () => {
      vi.restoreAllMocks();
      vi.useRealTimers();
      // Index work still queued would run after its database is gone.
      await stopServer();
      await env.cleanup();
      for (const [k, v] of before) v === undefined ? delete process.env[k] : (process.env[k] = v);
      delete process.env.TEST_SUITE_PG_URL;
    });

    define(s);
  });
}
