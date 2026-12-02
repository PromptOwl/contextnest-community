/**
 * Prometheus metrics, behind METRICS_ENABLED (off by default; importers load
 * this module only when it is on). Labels use the
 * route PATTERN (`/nests/:nestId/nodes`), never the raw path, so the series
 * count stays bounded however many nests and documents there are.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { Context, Next } from "hono";
import { routePath } from "hono/route";
import client from "prom-client";
import { config } from "../config.js";
import { getDb } from "../db/client.js";
import type { PostgresAdapter } from "../db/adapter.postgres.js";

export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry, prefix: "contextnest_" });

const httpDuration = new client.Histogram({
  name: "contextnest_http_request_duration_seconds",
  help: "HTTP request latency by method, route pattern and status.",
  labelNames: ["method", "route", "status"],
  registers: [registry],
});

// Status 503 here is a vault write-lock timeout (VAULT_BUSY).
const mcpDuration = new client.Histogram({
  name: "contextnest_mcp_tool_duration_seconds",
  help: "MCP tool call latency by tool and status (count = calls).",
  labelNames: ["tool", "status"],
  registers: [registry],
});

for (const [key, help] of [
  ["totalCount", "Postgres pool connections open."],
  ["idleCount", "Postgres pool connections idle."],
  ["waitingCount", "Requests waiting for a Postgres pool connection."],
] as const) {
  new client.Gauge({
    name: `contextnest_db_pool_${key.replace("Count", "")}`,
    help,
    registers: [registry],
    collect() {
      const db = getDb();
      if (db.dialect === "postgres") this.set((db as PostgresAdapter).pool[key]);
    },
  });
}

// Slack surfaces (scaling approach §7): work waiting, judge wait and time, Slack rate limits, guard round time.
const LONG_BUCKETS = [0.1, 0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300];
const judgeWait = new client.Histogram({
  name: "contextnest_surfaces_judge_wait_seconds",
  help: "Time from a conversation window closing to its judge starting.",
  buckets: LONG_BUCKETS,
  registers: [registry],
});
const judgeDuration = new client.Histogram({
  name: "contextnest_surfaces_judge_duration_seconds",
  help: "Judge run time by result (judged, failed).",
  labelNames: ["result"],
  buckets: LONG_BUCKETS,
  registers: [registry],
});
const guardRound = new client.Histogram({
  name: "contextnest_surfaces_guard_round_seconds",
  help: "One guard round: every due binding re-check.",
  buckets: LONG_BUCKETS,
  registers: [registry],
});
const slackRateLimited = new client.Counter({
  name: "contextnest_slack_ratelimited_total",
  help: "Slack Web API 429 answers by method.",
  labelNames: ["method"],
  registers: [registry],
});
const WINDOW_STATUSES = ["open", "closing", "judging"] as const;
new client.Gauge({
  name: "contextnest_surfaces_windows",
  help: "Conversation windows by status: open, closing (waiting for a judge), judging.",
  labelNames: ["status"],
  registers: [registry],
  async collect() {
    try {
      const rows = (await getDb().all(
        "SELECT status, COUNT(*) AS n FROM surface_windows WHERE status IN ('open', 'closing', 'judging') GROUP BY status",
      )) as Array<{ status: string; n: number | string }>;
      for (const s of WINDOW_STATUSES) this.set({ status: s }, Number(rows.find((r) => r.status === s)?.n ?? 0));
    } catch {
      // No Surfaces tables: leave the gauge empty.
    }
  },
});

export function recordJudge(result: "judged" | "failed", ms: number, waitMs: number | null): void {
  judgeDuration.observe({ result }, ms / 1000);
  if (waitMs !== null && waitMs >= 0) judgeWait.observe(waitMs / 1000);
}
export const recordGuardRound = (ms: number): void => guardRound.observe(ms / 1000);
export const recordSlackRateLimit = (method: string): void => slackRateLimited.inc({ method });

export async function httpMetrics(c: Context, next: Next): Promise<void> {
  const start = performance.now();
  try {
    await next();
  } finally {
    // After next(), routeIndex points at the handler that answered.
    httpDuration.observe(
      { method: c.req.method, route: routePath(c) || "unmatched", status: String(c.res.status) },
      (performance.now() - start) / 1000,
    );
  }
}

export function recordToolCall(tool: string, status: number, ms: number): void {
  mcpDuration.observe({ tool, status: String(status) }, ms / 1000);
}

const digest = (s: string) => createHash("sha256").update(s).digest();

/** GET /metrics. With METRICS_TOKEN set, the scraper must send it as a bearer token. */
export async function metricsHandler(c: Context): Promise<Response> {
  const token = config.METRICS_TOKEN;
  if (token) {
    const sent = (c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!timingSafeEqual(digest(sent), digest(token))) return c.text("Unauthorized", 401);
  }
  return c.body(await registry.metrics(), 200, { "Content-Type": registry.contentType });
}
