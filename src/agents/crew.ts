/**
 * A crew (Agents room, PO-1655): the in-house agents one person's message tags
 * in a channel thread — Hootie and nest agent documents — answering one after
 * the other, never in parallel and never blind to each other.
 *
 *   1. The first agent tagged leads. It runs the ordinary channel turn
 *      (ask-nest.ts answerAndMaybePost, as the person) with one more provider,
 *      hand_off (handoff-provider.ts), naming the rest of the crew.
 *   2. Each handoff it makes is posted in the thread, as the lead, with the
 *      existing `handoff` mark (agents/handoffs.ts shape): "who asked whom".
 *   3. The handed-to agents run next, with the brief; any agent the lead did
 *      not hand to runs after, with the thread so far. They get no hand_off
 *      (depth 1).
 *
 * Every turn is a run (runs.ts): steps live while it works, Stop aborts it,
 * the posted answer keeps its steps. Every turn after the first is counted
 * by the same back-and-forth fence as an outside agent's wake-up
 * (agent-wake.ts relayHeld); when it holds, the agent is shown paused and the
 * message says so. Writes stay proposals on the one confirm card
 * (confirm.ts): the person who asked confirms them.
 *
 * Nothing here is a second turn driver, confirm flow or mention path: it
 * orders calls to the one channel turn.
 */
import { randomUUID } from "node:crypto";
import { effectiveHootieBrand } from "../hootie/brand.js";
import { inertAnswer } from "../hootie/inert.js";
import { resolveBodyMentions } from "../channels/message-meta.js";
import { recordRelay, relayHeld } from "../stream/agent-wake.js";
import { HOOTIE_HANDLE } from "./reserved.js";
import { nestAgentFor } from "./nest-agents.js";
import { agentRuns, markMessage } from "./runs.js";
import { handoffProvider, type RecordedHandoff } from "./handoff-provider.js";
import { answerAndMaybePost, couldNotAnswer, crewBudget, postHootieMessage, type AskCaller, type Place } from "./ask-nest.js";

/** Most in-house agents one message runs. */
export const MAX_CREW = 4;

export interface CrewMember {
  handle: string;
  name: string;
  kind: "hootie" | "nest";
  persona: { handle: string; name: string; nodeId: string; instructions: string } | null;
}

/**
 * The in-house agents this message tags, in the order tagged: Hootie (once,
 * whichever alias) and the nest agents the writer may open. Who a name is
 * comes from the one mention resolution (message-meta.ts
 * resolveBodyMentions), so a name that is a person, or everyone, is never an
 * agent, and a handle with an outside runner is that runner's (its wake-up
 * goes out as today).
 */
export async function crewOf(nestId: string, body: string, viewer: { userId: string; email: string }): Promise<CrewMember[]> {
  const out: CrewMember[] = [];
  const seen = new Set<string>();
  const [named] = await resolveBodyMentions(nestId, [body ?? ""], { broadcast: true, viewer });
  for (const { agent } of named) {
    if (agent?.kind !== "nest" || seen.has(agent.handle)) continue;
    seen.add(agent.handle);
    if (agent.handle === HOOTIE_HANDLE) {
      out.push({ handle: HOOTIE_HANDLE, name: effectiveHootieBrand().name, kind: "hootie", persona: null });
    } else {
      const doc = await nestAgentFor(nestId, agent.handle, viewer);
      if (!doc) continue;
      out.push({ handle: doc.handle, name: doc.title, kind: "nest", persona: { handle: doc.handle, name: doc.title, nodeId: doc.node_id, instructions: doc.instructions } });
    }
    if (out.length >= MAX_CREW) break;
  }
  return out;
}

/** Run the crew in the thread of `commentId`. Never throws for one agent's failure. */
export async function runCrew(p: { caller: AskCaller; place: Place; question: string; commentId: string; crew: CrewMember[]; signal: AbortSignal }): Promise<void> {
  const { caller, place, question, commentId, crew, signal } = p;
  const threadId = place.threadId!;
  const lead = crew[0];
  const byHandle = new Map(crew.map((m) => [m.handle, m]));
  const briefs = new Map<string, { from: string; brief: string; message: string | null }>();
  const done = new Set<string>();
  const paused: string[] = [];

  while (done.size < crew.length) {
    if (signal.aborted) return;
    const next = crew.find((m) => !done.has(m.handle) && briefs.has(m.handle)) ?? crew.find((m) => !done.has(m.handle))!;
    done.add(next.handle);
    const isLead = next === lead;
    const via = briefs.get(next.handle) ?? null;
    const base = { nestId: caller.nestId, container: place.nodeId, threadId, agent: next.handle, agentName: next.name, askedBy: { userId: caller.userId, email: caller.userEmail }, from: isLead ? null : (via?.from ?? lead.handle) };

    if (!isLead) {
      // The same fence an outside agent's wake-up passes: no endless relays.
      if (await relayHeld(caller.nestId, threadId, next.handle)) {
        agentRuns.paused(base);
        paused.push(next.handle);
        await markMessage(caller.nestId, place.nodeId, threadId, commentId, { wake_paused: paused }).catch(() => {});
        continue;
      }
      if (!crewBudget(caller.userId)) {
        await postHootieMessage({ nestId: caller.nestId, nodeId: place.nodeId, threadId, askedBy: caller.userEmail, persona: next.persona, body: couldNotAnswer("too many questions in a short time — give it a few minutes.") });
        return;
      }
      await recordRelay({ nestId: caller.nestId, nodeId: place.nodeId, threadId, commentId, handle: next.handle });
    }

    const run = agentRuns.start(base);
    if (via?.message) await setHandoffStatus(caller.nestId, place.nodeId, threadId, via.message, "accepted");
    const handoffs: RecordedHandoff[] = [];
    const targets = isLead ? crew.slice(1).map((m) => ({ handle: m.handle, name: m.name })) : [];
    const ask = isLead
      ? question
      : `${via ? `${byHandle.get(via.from)?.name ?? "The lead agent"} handed this part to you: ${via.brief}` : `It is your turn on this task; the thread above shows what ${lead.name} did.`}\n\nThe task, from the person: ${question}`;
    try {
      const handOff = await handoffProvider({ targets, out: handoffs });
      await answerAndMaybePost(caller, place, ask, isLead ? commentId : null, true, signal, {
        persona: next.persona,
        run,
        extraTools: handOff.tools,
        extraLines: handOff.lines,
      });
    } catch (err) {
      run.finish("failed");
      throw err;
    }
    run.finish("done");
    if (via?.message) await setHandoffStatus(caller.nestId, place.nodeId, threadId, via.message, run.stopped() ? "open" : "done");
    // A person pressed Stop: the task ends here, whichever agent was
    // working. The rest of the crew doesn't start.
    if (run.stopped()) return;
    for (const h of handoffs) {
      const to = byHandle.get(h.to);
      if (!to || done.has(to.handle)) continue;
      const posted = await postHootieMessage({
        nestId: caller.nestId,
        nodeId: place.nodeId,
        threadId,
        askedBy: caller.userEmail,
        persona: next.persona,
        body: inertAnswer(`Handing off to @${to.handle}: ${h.brief}`),
      });
      await markMessage(caller.nestId, place.nodeId, threadId, posted.message_id, {
        handoff: { handoff_id: posted.message_id, from: next.name, from_email: next.handle, to: to.handle, to_kind: "agent", note: h.brief, status: "open", created_at: new Date().toISOString(), relay: randomUUID() },
      }).catch(() => {});
      briefs.set(to.handle, { from: next.handle, brief: h.brief, message: posted.message_id });
    }
  }
}

async function setHandoffStatus(nestId: string, nodeId: string, threadId: string, messageId: string, status: "open" | "accepted" | "done"): Promise<void> {
  const { getDb } = await import("../db/client.js");
  const { deserializeClient } = await import("../shared/client-metadata.js");
  const row = (await getDb().get("SELECT client_json FROM annotation_comments WHERE id = ?", [messageId])) as { client_json: string | null } | undefined;
  const h = (deserializeClient(row?.client_json ?? null) as Record<string, any> | undefined)?.handoff;
  if (!h) return;
  await markMessage(nestId, nodeId, threadId, messageId, { handoff: { ...h, status, updated_at: new Date().toISOString() } }).catch(() => {});
}
