/**
 * The durable daily ask caps (PRD §5.4), counted in `hootie_asks` so a
 * restart doesn't reset them. One row per counted ask: a placeless
 * context_ask_nest or REST ask, and the welcome email's summary round. No
 * text, ever: ids, surface, model, token counts, status.
 *
 * - Per person per UTC day, all nests and surfaces (ASK_PER_PERSON_DAY). A
 *   hired agent counts against the person who hired it.
 * - Per nest per day (ASK_PER_NEST_DAY), per server per day (ASK_PER_SERVER_DAY).
 * - Checked before the slot is reserved. A race can overshoot by the in-flight
 *   slots. Panel turns are not counted; summary rounds have their own limit.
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

/** The refusal for the first cap this ask would pass, or null. */
export async function askCapRefusal(countedUserId: string, nestId: string): Promise<string | null> {
  const db = getDb();
  const day = utcDayStart();
  const count = async (sql: string, params: string[]) => Number(((await db.get(sql, params)) as { n?: number } | undefined)?.n ?? 0);
  const name = effectiveHootieBrand().name;
  const person = config.ASK_PER_PERSON_DAY;
  if ((await count("SELECT COUNT(*) AS n FROM hootie_asks WHERE counted_user_id = ? AND created_at >= ? AND surface <> 'summary'", [countedUserId, day])) >= person) {
    return `You've reached today's ${name} limit (${person} questions). It resets at 00:00 UTC.`;
  }
  if ((await count("SELECT COUNT(*) AS n FROM hootie_asks WHERE nest_id = ? AND created_at >= ? AND surface <> 'summary'", [nestId, day])) >= config.ASK_PER_NEST_DAY) {
    return `This nest has reached today's ${name} limit. It resets at 00:00 UTC.`;
  }
  if ((await count("SELECT COUNT(*) AS n FROM hootie_asks WHERE created_at >= ? AND surface <> 'summary'", [day])) >= config.ASK_PER_SERVER_DAY) {
    return `${name} has reached today's limit on this server. It resets at 00:00 UTC.`;
  }
  return null;
}

/** Log one ask. Best-effort: the log never fails an answer. */
export async function recordAsk(a: {
  surface: AskSurface;
  userId: string | null;
  countedUserId: string | null;
  nestId: string | null;
  model?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  status: string;
}): Promise<void> {
  try {
    await getDb().run(
      `INSERT INTO hootie_asks (id, surface, user_id, counted_user_id, nest_id, model, input_tokens, output_tokens, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        a.surface,
        a.userId,
        a.countedUserId,
        a.nestId,
        a.model ?? null,
        a.inputTokens ?? null,
        a.outputTokens ?? null,
        a.status,
        new Date().toISOString(),
      ],
    );
  } catch (err) {
    console.error("[hootie] ask log failed", err instanceof Error ? err.message : err);
  }
}
