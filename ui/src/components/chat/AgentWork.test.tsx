/** The Agents room's quiet surfaces (PO-1655): steps one click away, paused said, who asked whom. */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentSteps, PausedNote, WorkingLine, stepsLabel } from "./AgentWork";
import { AgentsRoomPane, chain } from "./AgentsRoomPane";
import { agentReads } from "./MembersPanel";
import { KeepCurrentHealth, cadence, healthLine } from "./KeepCurrentHealth";
import type { AgentThread, AgentsRoom } from "../../lib/api";

const step = (text: string) => ({ tool: "search_nest", text, at: "2026-12-06T10:00:00Z" });
const thread = (over: Partial<AgentThread> = {}): AgentThread => ({
  nest_id: "n1",
  nest_name: "Fernhill",
  node_id: "nodes/channels/agents-room",
  channel: "agents-room",
  kind: "channel",
  thread_id: "t1",
  asked_by: "Dana Editor",
  task: "draft the Juniper follow-up plan",
  agents: [
    { handle: "hootie", name: "Hootie" },
    { handle: "deal-desk", name: "Deal desk" },
  ],
  handoffs: [{ from: "Hootie", to: "deal-desk", note: "Draft it", status: "done" }],
  steps: 3,
  paused: [],
  runs: [],
  status: "done",
  last_at: "2026-12-06T10:00:00Z",
  ...over,
});

describe("EX-2: who asked whom, steps one click away", () => {
  it("EX-2 the chain reads person, then each agent in order", () => {
    expect(chain(thread())).toBe("Dana Editor → Hootie → Deal desk");
    expect(chain(thread({ asked_by: "Hootie, for Dana Editor", agents: [] }))).toBe("Hootie");
  });

  it("EX-2 an answer's steps are a count until opened", () => {
    const html = renderToStaticMarkup(<AgentSteps steps={[step("Searching Fernhill for Juniper"), step("Reading Juniper deal notes")]} />);
    expect(html).toContain("2 steps");
    expect(html).not.toContain("Searching Fernhill");
    expect(renderToStaticMarkup(<AgentSteps steps={[]} />)).toBe("");
    expect(stepsLabel(1)).toBe("1 step");
  });
});

describe("EX-3, EX-7: working, stop, paused", () => {
  it("EX-3 a working agent shows who, how far and Stop to someone who may post", () => {
    const work = [{ id: "r", nest_id: "n1", container: "c", thread_id: "t1", agent: "hootie", agent_name: "Hootie", from: null, status: "running" as const, steps: [step("Reading Juniper deal notes")], started_at: "", stopped_by: null }];
    const html = renderToStaticMarkup(<WorkingLine work={work} canStop onStop={async () => {}} />);
    expect(html).toContain("Hootie");
    expect(html).toContain("1 step");
    expect(html).toContain("Stop");
    expect(renderToStaticMarkup(<WorkingLine work={work} canStop={false} onStop={async () => {}} />)).not.toContain("Stop");
    expect(renderToStaticMarkup(<WorkingLine work={[{ ...work[0], status: "done" }]} canStop onStop={async () => {}} />)).toBe("");
  });

  it("EX-7 the back-and-forth limit is said", () => {
    expect(renderToStaticMarkup(<PausedNote handles={["deal-desk"]} />)).toContain("Paused: back-and-forth limit (@deal-desk)");
  });
});

describe("EX-5: what each agent can read", () => {
  it("EX-5 Hootie, a nest agent and an outside agent each say what they read", () => {
    expect(agentReads("hootie")).toContain("only what the person who tags it can read");
    expect(agentReads({ kind: "nest", wakeable: true })).toContain("runs as whoever tags it");
    expect(agentReads({ wakeable: true })).toContain("its own key");
  });
});

describe("EX-1, EX-9: the pane", () => {
  const room: AgentsRoom = { rooms: [{ nest_id: "n1", nest_name: "Fernhill", exists: false, can_create: true }], threads: [thread()], runs: [] };
  it("EX-1 offers to start the room where it doesn't exist, and lists the threads", () => {
    const html = renderToStaticMarkup(<AgentsRoomPane room={room} loading={false} error={false} onRetry={() => {}} scope="all" onOpenThread={() => {}} onOpenRoom={() => {}} />);
    expect(html).toContain("Start Agents room");
    expect(html).toContain("Dana Editor → Hootie → Deal desk");
    expect(html).toContain("1 handoff");
  });
  it("EX-9 scoped to another nest, nothing of this one shows", () => {
    const html = renderToStaticMarkup(<AgentsRoomPane room={room} loading={false} error={false} onRetry={() => {}} scope="n2" onOpenThread={() => {}} onOpenRoom={() => {}} />);
    expect(html).not.toContain("Juniper");
    expect(html).not.toContain("Fernhill");
  });
});

describe("PO-1666: keep-current agents in the room", () => {
  const h = {
    nest_id: "n1", nest_name: "Fernhill", running: 0, paused: 1, failing: 1, next_run_at: null, cost_usd_7d: 0.42, waiting: 3, starts_per_hour: 6,
    agents: [{ node_id: "nodes/curator", name: "Curator", state: "failing" as const, last_run_at: null, next_run_at: null, every_minutes: 10080, last_error: "feed timed out", runs_7d: 1, cost_usd_7d: 0.42, waiting: 3, runs: [] }],
  };
  it("EX-1 one quiet line: zero counts left out, the agents one click away", () => {
    expect(healthLine(h)).toBe("1 paused · 1 failing · nothing scheduled · $0.42 this week · 3 waiting for review");
    const html = renderToStaticMarkup(<KeepCurrentHealth health={h} showNest={false} />);
    expect(html).toContain("Keep-current agents");
    expect(html).not.toContain("Curator");
    expect(cadence(10080)).toBe("every week");
    expect(cadence(null)).toBe("runs when started");
  });
  it("EX-6 the pane shows no header when the server sends none (not an owner or admin)", () => {
    const html = renderToStaticMarkup(<AgentsRoomPane room={{ rooms: [], threads: [], runs: [], health: [] }} loading={false} error={false} onRetry={() => {}} scope="all" onOpenThread={() => {}} onOpenRoom={() => {}} />);
    expect(html).not.toContain("Keep-current");
  });
});
