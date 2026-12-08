import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChannelOpener, ChannelWatchState } from "../../lib/api";
import { authorOf } from "../../lib/channels";
import { ChannelNavProvider } from "./channel-nav";
import { AgentLine, AgentOffNotice, AgentReadsNotice, EMPTY_STARTS, OpenerCard, agentLineState, agentLineText } from "./NestAgent";

// Cold start in channels, story 1 (PO-1549): the first message as a reader sees it.
const base: ChannelOpener = {
  state: "found",
  channel: "launch",
  nest: "Fernhill",
  docs: [
    { id: "nodes/service-line", title: "Service Line", status: "approved", owner: "Alex Rivera" },
    { id: "nodes/event", title: "Event", status: "approved", owner: null },
  ],
  questions: [
    { text: "Who owns Event?", doc_id: "nodes/event" },
    { text: "What changed this week?", doc_id: null },
  ],
  listening: false,
  agent_name: "Fernhill agent",
};

const render = (opener: ChannelOpener, withNav = true) =>
  renderToStaticMarkup(
    withNav ? (
      <ChannelNavProvider value={{ nestId: "n1", openNode: () => {}, ask: () => {}, retryOpener: async () => {} }}>
        <OpenerCard opener={opener} messageId="m1" />
      </ChannelNavProvider>
    ) : (
      <OpenerCard opener={opener} messageId="m1" />
    ),
  );

describe("PO-1549 the channel's first message (UI)", () => {
  it("EX-1: names both documents, says Event has no owner, and offers two questions", () => {
    const html = render(base);
    expect(html).toContain("This channel starts with what Fernhill already knows");
    expect(html).toContain("Two documents look related to launch:");
    expect(html).toContain("Service Line");
    expect(html).toContain(", approved, owner Alex Rivera");
    expect(html).toContain(", no owner named");
    expect(html.match(/data-testid="opener-question"/g)).toHaveLength(2);
    expect(html).toContain("Who owns Event?");
  });

  it("EX-2: a question is a button for the composer, not a link or a sent message", () => {
    const html = render(base);
    expect(html).toMatch(/<button[^>]*data-testid="opener-question"[^>]*>Who owns Event\?<\/button>/);
    expect(html).not.toContain("href=");
  });

  it("EX-3 (empty): says nothing matches and offers three ways to start", () => {
    const html = render({ ...base, state: "empty", docs: [], questions: [] });
    expect(html).toContain("Nothing in Fernhill matches #launch yet.");
    expect(html.match(/data-testid="opener-start"/g)).toHaveLength(3);
    expect(EMPTY_STARTS.map((s) => s.label)).toEqual(["Start from a document", "Share a link", "Ask a question"]);
  });

  it("EX-8: without an active watch it never says it will suggest; with one it does", () => {
    expect(render(base)).not.toContain("I will suggest");
    expect(render({ ...base, listening: true })).toContain("When you settle something worth keeping, I will suggest it here.");
    // The same in an empty channel, as the server's text (MCP) says it.
    expect(render({ ...base, state: "empty", docs: [], questions: [], listening: true })).toContain("I will suggest it here.");
  });

  it("EX-9 (error): says it could not look, with Try again", () => {
    const html = render({ ...base, state: "error", docs: [], questions: [] });
    expect(html).toContain("I could not look through Fernhill just now.");
    expect(html).toContain('data-testid="opener-retry"');
    expect(html).toContain("Try again");
  });

  it("a document title is plain text, never markup", () => {
    const html = render({ ...base, docs: [{ id: "nodes/x", title: "<img src=x onerror=alert(1)>", status: "in_review", owner: null }] });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).toContain(", in review");
  });

  it("EX-11: the nest agent's message is marked as an agent, never as a person or on someone's behalf", () => {
    const who = authorOf({ author: "persona-1@agents.invalid", author_name: "Fernhill agent", actor: { human: "Fernhill agent", agent: "Fernhill agent", label: "Fernhill agent (agent)" }, nest_agent: true });
    expect(who).toEqual({ name: "Fernhill agent", onBehalfOf: null, agent: true });
  });
});

// Story 2 (PO-1550): the header line, the off notice, the first-time notice, the panel.

const watchState = (over: Partial<NonNullable<ChannelWatchState["watch"]>> | null, perms = { can_turn_off: true, can_turn_on: false, can_rename: false }): ChannelWatchState => ({
  agent_name: "Fernhill agent",
  permissions: perms,
  watch:
    over === null
      ? null
      : {
          channel: "launch",
          enabled: true,
          mode: "asks",
          agent: { node_id: "nodes/agents/nest-agent", name: "Fernhill agent" },
          active: true,
          inactive_reason: null,
          last_run: null,
          state: "listening",
          off_by: null,
          off_at: null,
          on_since: "2026-12-04T10:00:00Z",
          pays: "own",
          nest_agent: true,
          ...over,
        },
});

describe("PO-1550 the channel's agent in the header (UI)", () => {
  it("EX-1, EX-11: the header names who is listening in words, and the button is read out", () => {
    const { name, state } = agentLineState(watchState({}));
    const html = renderToStaticMarkup(<AgentLine name={name} state={state} onOpen={() => {}} />);
    expect(html).toContain("Fernhill agent is listening");
    expect(html).toContain('aria-label="Fernhill agent is listening. Open the agent&#x27;s settings for this channel."');
    expect(html).toContain("<button");
  });

  it("EX-6: no model key → it says it cannot run, never listening", () => {
    const s = agentLineState(watchState({ state: "cannot_run", active: false, inactive_reason: "No model key is set up for this nest, so it cannot read or suggest." }));
    expect(agentLineText(s.name, s.state)).toBe("Fernhill agent cannot run");
  });

  it("EX-7: no watch at all → the header says it is off", () => {
    const s = agentLineState(watchState(null));
    expect(agentLineText(s.name, s.state)).toBe("Fernhill agent is off");
  });

  it("EX-2: off → the channel says who turned it off and that it is not reading", () => {
    const html = renderToStaticMarkup(<AgentOffNotice name="Fernhill agent" channel="launch" offBy="Vic Viewer" offAt="2026-12-04T09:30:00Z" />);
    expect(html).toContain("Fernhill agent is off in #launch. Vic Viewer turned it off at");
    expect(html).toContain("It is not reading this channel.");
  });

  it("EX-8: before writing, a person is told an agent reads the channel", () => {
    const html = renderToStaticMarkup(<AgentReadsNotice name="Fernhill agent" channel="launch" onDismiss={() => {}} />);
    expect(html).toContain("Fernhill agent reads messages in #launch.");
    expect(html).toContain("saves nothing without a person");
  });

  it("EX-19: a name with HTML renders as text", () => {
    const html = renderToStaticMarkup(<AgentLine name="Ledger <b>" state="listening" onOpen={() => {}} />);
    expect(html).not.toContain("<b>");
    expect(html).toContain("Ledger &lt;b&gt; is listening");
  });
});
