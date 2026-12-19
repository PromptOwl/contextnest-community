/**
 * The durable daily ask caps (PRD §5.4), counted in `hootie_asks` so a
 * restart doesn't reset them. One row per counted ask: a placeless
 * context_ask_nest or REST ask, and the welcome email's summary round. No
 * text, ever: ids, surface, model, token counts, status.
 *
 * - Per person per UTC day, all nests and surfaces (ASK_PER_PERSON_DAY). A
 *   hired agent counts against the person who hired it.
 * - Per nest per day (ASK_PER_NEST_DAY), per server per day (ASK_PER_SERVER_DAY).
 * - Atomic: a `pending` row is written before the turn and counted with the
 *   day (reserveAsk), then settled (finishAsk). Panel turns are not counted;
 *   summary rounds have their own limit (reserveSummaryRound).
 */
import { randomUUID } from "node:crypto";
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { agentPrincipalOf } from "./principals.js";
import { effectiveHootieBrand } from "../hootie/brand.js";
import { utcDayStart } from "../email-nest/schema-ddl.js";

export type AskSurface = "mcp" | "rest" | "email" | "summary";

/** Whose daily cap an ask counts against: the hirer for a hired agent, else the asker. */
export async function countedUserOf(userId: string): Promise<string> {
  const agent = await agentPrincipalOf(userId);
  if (!agent) return userId;
  const row = (await getDb().get(
    "SELECT hired_by_user_id FROM hired_agents WHERE nest_id = ? AND handle = ? AND hired_by_user_id IS NOT NULL LIMIT 1",
    [agent.nestId, agent.handle],
  )) as { hired_by_user_id?: string } | undefined;
  return row?.hired_by_user_id || userId;
}

/** The email sub-cap refusals (PRD §5.4). */
export const EMAIL_NEST_CAPPED = "This nest has answered all the email questions it can today. Try tomorrow, or open the nest.";
export const emailPersonCapped = (n: number) => `You've asked ${n} questions by email today. Ask again tomorrow, or open the nest.`;

/**
 * The refusal for the first cap this ask is over (its own row counted), or
 * null. An emailed question also meets the email sub-caps first: per person
 * per nest, per nest, per server.
 */
async function overCap(countedUserId: string, nestId: string, surface: AskSurface): Promise<string | null> {
  const db = getDb();
  const day = utcDayStart();
  const count = async (sql: string, params: string[]) => Number(((await db.get(sql, params)) as { n?: number } | undefined)?.n ?? 0);
  if (surface === "email") {
    const mine = config.EMAIL_ASK_PER_PERSON_DAY;
    if ((await count("SELECT COUNT(*) AS n FROM hootie_asks WHERE surface = 'email' AND counted_user_id = ? AND nest_id = ? AND created_at >= ?", [countedUserId, nestId, day])) > mine) {
      return emailPersonCapped(mine);
    }
    if ((await count("SELECT COUNT(*) AS n FROM hootie_asks WHERE surface = 'email' AND nest_id = ? AND created_at >= ?", [nestId, day])) > config.EMAIL_ASK_PER_NEST_DAY) return EMAIL_NEST_CAPPED;
    if ((await count("SELECT COUNT(*) AS n FROM hootie_asks WHERE surface = 'email' AND created_at >= ?", [day])) > config.EMAIL_ASK_PER_SERVER_DAY) return EMAIL_NEST_CAPPED;
  }
  const name = effectiveHootieBrand().name;
  const person = config.ASK_PER_PERSON_DAY;
  if ((await count("SELECT COUNT(*) AS n FROM hootie_asks WHERE counted_user_id = ? AND created_at >= ? AND surface <> 'summary'", [countedUserId, day])) > person) {
    return `You've reached today's ${name} limit (${person} questions). It resets at 00:00 UTC.`;
  }
  if ((await count("SELECT COUNT(*) AS n FROM hootie_asks WHERE nest_id = ? AND created_at >= ? AND surface <> 'summary'", [nestId, day])) > config.ASK_PER_NEST_DAY) {
    return `This nest has reached today's ${name} limit. It resets at 00:00 UTC.`;
  }
  if ((await count("SELECT COUNT(*) AS n FROM hootie_asks WHERE created_at >= ? AND surface <> 'summary'", [day])) > config.ASK_PER_SERVER_DAY) {
    return `${name} has reached today's limit on this server. It resets at 00:00 UTC.`;
  }
  return null;
}

async function insertAsk(a: { surface: AskSurface; userId: string | null; countedUserId: string | null; nestId: string | null; model?: string | null; status: string }): Promise<string> {
  const id = randomUUID();
  await getDb().run(
    `INSERT INTO hootie_asks (id, surface, user_id, counted_user_id, nest_id, model, input_tokens, output_tokens, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
    [id, a.surface, a.userId, a.countedUserId, a.nestId, a.model ?? null, a.status, new Date().toISOString()],
  );
  return id;
}

/**
 * Reserve one counted ask, atomically against the caps: the `pending` row
 * is written first, then the day is counted with it included. Over a cap,
 * the row is dropped and the refusal returned. Two racers at the edge can
 * both be refused, never both let through.
 */
export async function reserveAsk(a: { surface: AskSurface; userId: string; countedUserId: string; nestId: string }): Promise<{ id: string } | { refusal: string }> {
  const id = await insertAsk({ ...a, status: "pending" });
  const refusal = await overCap(a.countedUserId, a.nestId, a.surface);
  if (refusal) {
    await dropAsk(id);
    return { refusal };
  }
  return { id };
}

/**
 * Reserve one summary round against its own daily limit, the same way.
 * Null when the day's rounds are spent.
 */
export async function reserveSummaryRound(a: { userId: string; nestId: string; limit: number }): Promise<string | null> {
  const id = await insertAsk({ surface: "summary", userId: a.userId, countedUserId: null, nestId: a.nestId, status: "pending" });
  const n = Number(
    ((await getDb().get("SELECT COUNT(*) AS n FROM hootie_asks WHERE surface = 'summary' AND created_at >= ?", [utcDayStart()])) as { n?: number } | undefined)?.n ?? 0,
  );
  if (n > a.limit) {
    await dropAsk(id);
    return null;
  }
  return id;
}

/** Settle a reserved ask: its final status (answered, failed, timeout) and model. Best-effort. */
export async function finishAsk(id: string, status: string, model: string | null = null): Promise<void> {
  try {
    await getDb().run("UPDATE hootie_asks SET status = ?, model = COALESCE(?, model) WHERE id = ?", [status, model, id]);
  } catch (err) {
    console.error("[hootie] ask log failed", err instanceof Error ? err.message : err);
  }
}

/** Un-reserve an ask that never ran (refused before the turn). */
export async function dropAsk(id: string): Promise<void> {
  await getDb().run("DELETE FROM hootie_asks WHERE id = ?", [id]).catch(() => undefined);
}
