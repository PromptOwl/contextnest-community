import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ApproveAlwaysView, ChannelOpener, ChannelSuggestion, ChannelWatchState } from "../../lib/api";
import { authorOf } from "../../lib/channels";
import { ChannelNavProvider } from "./channel-nav";
import { AgentChecksPausedNotice, AgentLine, AgentOffNotice, AgentReadsNotice, ApproveAlwaysRow, checksLine, EMPTY_STARTS, OpenerCard, SuggestionCard, agentLineState, agentLineText } from "./NestAgent";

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
    const html = renderToStaticMarkup(<AgentOffNotice name="Fernhill agent" channel="#launch" offBy="Vic Viewer" offAt="2026-12-04T09:30:00Z" />);
    expect(html).toContain("Fernhill agent is off in #launch. Vic Viewer turned it off at");
    expect(html).toContain("It is not reading this channel.");
  });

  it("EX-8: before writing, a person is told an agent reads the channel", () => {
    const html = renderToStaticMarkup(<AgentReadsNotice name="Fernhill agent" channel="#launch" onDismiss={() => {}} />);
    expect(html).toContain("Fernhill agent reads messages in #launch.");
    expect(html).toContain("saves nothing without a person");
  });

  it("EX-19: a name with HTML renders as text", () => {
    const html = renderToStaticMarkup(<AgentLine name="Ledger <b>" state="listening" onOpen={() => {}} />);
    expect(html).not.toContain("<b>");
    expect(html).toContain("Ledger &lt;b&gt; is listening");
  });
});

// Story 3 (PO-1551): the suggestion card.
const card = (over: Partial<ChannelSuggestion> = {}): ChannelSuggestion => ({
  kind: "new",
  node_id: "nodes/decisions/spring-launch",
  title: "Spring launch is April 14",
  preview: "Launch moves from April 7 to April 14 so Legal has another week.",
  folder: "decisions",
  tags: ["decision", "launch"],
  diff: [],
  sources: { message_ids: ["a", "b"], authors: ["Priya Shah", "Alex Rivera"], from: "2026-12-04T09:41:00Z", to: "2026-12-04T09:42:00Z" },
  status: "pending",
  can_decide: true,
  ...over,
});
const nav = { nestId: "n1", openNode: () => {}, decideCard: async () => {} };
const renderCard = (c: ChannelSuggestion) =>
  renderToStaticMarkup(
    <ChannelNavProvider value={nav}>
      <SuggestionCard card={c} messageId="m1" agentName="Fernhill agent" />
    </ChannelNavProvider>,
  );

describe("PO-1551 the suggestion card (UI)", () => {
  it("EX-1: a new document in Decisions, the text, tags, both names and times, suggested by the nest agent", () => {
    const html = renderCard(card());
    expect(html).toContain("This sounds settled. Save it?");
    expect(html).toContain("New document in Decisions");
    expect(html).toContain("so Legal has another week");
    expect(html).toContain(">decision<");
    expect(html).toContain("From what Priya Shah and Alex Rivera said");
    expect(html).toContain("Suggested by Fernhill agent.");
    expect(html).toContain('data-testid="suggestion-approve"');
    expect(html).toContain("Not worth saving");
    expect(html).not.toContain("Approve always");
  });

  it("EX-2: approved → who approved, and a way to open it; no buttons", () => {
    const html = renderCard(card({ status: "approved", decided_by_name: "Alex Rivera", decided_at: "2026-12-04T09:44:00Z" }));
    expect(html).toContain("Approved by Alex Rivera");
    expect(html).toContain("Open document");
    expect(html).not.toContain('data-testid="suggestion-approve"');
  });

  it("EX-3: an editor sent it to review → it says it is waiting; never approved", () => {
    const html = renderCard(card({ asked_by_name: "Dana Kim" }));
    expect(html).toContain("Waiting for a reviewer. Dana Kim sent it to the nest&#x27;s Stream.");
    expect(html).not.toContain("Approved by");
  });

  it("EX-4, EX-20: a viewer or an agent sees the card and no buttons", () => {
    const html = renderCard(card({ can_decide: false }));
    expect(html).toContain("Spring launch is April 14");
    expect(html).not.toContain('data-testid="suggestion-approve"');
  });

  it("EX-5: an edit shows minus and plus lines", () => {
    const html = renderCard(card({ kind: "edit", base_version: 1, diff: [{ op: "-", text: "Launch is April 14." }, { op: "+", text: "Launch is April 21." }] }));
    expect(html).toContain("Update it?");
    expect(html).toContain("Edit to version 1");
    expect(html).toContain("- Launch is April 14.");
    expect(html).toContain("+ Launch is April 21.");
    expect(html).toContain("Approve edit");
    expect(html).toContain("An edit always needs a person.");
    // po-1772: the agreed card vocabulary, for an edit too.
    expect(html).toContain("Not worth saving");
    expect(html).not.toContain("Not right");
  });

  it("EX-12, EX-17: dismissed or withdrawn → says so; no buttons", () => {
    expect(renderCard(card({ withdrawn: "dismissed", status: "cancelled" }))).toContain("Not worth saving. It will not be suggested again.");
    const w = renderCard(card({ withdrawn: "source_deleted", status: "cancelled" }));
    expect(w).toContain("Withdrawn: a message it came from was deleted.");
    expect(w).not.toContain('data-testid="suggestion-approve"');
  });

  it("EX-14: a script, an image and @everyone are plain text", () => {
    const html = renderCard(card({ preview: "<script>alert(1)</script> ![x](https://evil.test/p.png) @everyone" }));
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
  });

  it("EX-18: the save failed → it says so, with Retry; never approved", () => {
    const html = renderCard(card({ error: "It did not save. Try again." }));
    expect(html).toContain("It did not save. Try again.");
    expect(html).toContain(">Retry<");
    expect(html).not.toContain("Approved by");
  });

  it("EX-21: the buttons wrap on a phone (no sideways scroll)", () => {
    expect(renderCard(card())).toMatch(/flex flex-wrap items-center gap-2/);
  });
});

// Story 4 (PO-1552): Approve always, on a short leash.
const aaView = (over: Partial<ApproveAlwaysView> = {}): ApproveAlwaysView => ({
  channel: "launch",
  on: false,
  mine: false,
  holder_name: null,
  since: null,
  expires_at: null,
  can_turn_on: false,
  can_turn_off: false,
  refusal: null,
  saved_last_hour: 0,
  limit_per_hour: 5,
  days: 90,
  ...over,
});

describe("PO-1552 Approve always (UI)", () => {
  it("EX-1: offered on the card to a person who may approve; a card it saved says so, with Undo", () => {
    expect(renderCard(card({ can_approve_always: true }))).toContain('data-testid="suggestion-approve-always"');
    const html = renderCard(card({ status: "approved", auto: { by: "priya@fernhill.test", at: "2026-12-04T09:44:00Z" }, auto_by_name: "Priya Shah", can_undo: true }));
    expect(html).toContain("Saved by Approve always for Priya Shah");
    expect(html).toContain('data-testid="suggestion-undo"');
    expect(html).not.toContain('data-testid="suggestion-approve"');
  });

  it("EX-7 (denied): Dana cannot approve → Approve always is not offered; no Undo for someone else", () => {
    const html = renderCard(card({ can_approve_always: false }));
    expect(html).not.toContain("Approve always here");
    const saved = renderCard(card({ status: "approved", auto: { by: "priya@fernhill.test", at: "2026-12-04T09:44:00Z" }, auto_by_name: "Priya Shah", can_undo: false }));
    expect(saved).not.toContain('data-testid="suggestion-undo"');
  });

  it("EX-9: undone → the document is archived, its history kept; no Undo, no Open", () => {
    const html = renderCard(card({ status: "approved", auto: { by: "p", at: "2026-12-04T09:44:00Z" }, undone: { by: "p", at: "2026-12-04T10:00:00Z" }, can_undo: false }));
    expect(html).toContain("Undone. The document is archived; its history is kept.");
    expect(html).not.toContain("Open document");
  });

  it("EX-2, EX-8, EX-12, EX-16: Approve always was on but this one asks → the card says why", () => {
    const html = renderCard(card({ auto_note: "Approve always stopped: Priya Shah can no longer approve here. A person decides this one." }));
    expect(html).toContain("Approve always stopped: Priya Shah can no longer approve here.");
    expect(html).toContain('data-testid="suggestion-approve"');
  });

  it("EX-11, EX-14: the agent's panel shows who has it and offers Off; off says each suggestion waits", () => {
    const on = renderToStaticMarkup(<ApproveAlwaysRow view={aaView({ on: true, mine: true, holder_name: "Priya Shah", since: "2026-12-04T09:00:00Z", expires_at: "2027-03-04T09:00:00Z", can_turn_off: true, saved_last_hour: 2 })} busy={false} onSet={() => {}} />);
    expect(on).toContain("On for you");
    expect(on).toContain("2 of 5 saves used this hour");
    expect(on).toContain("Turn off Approve always");
    const off = renderToStaticMarkup(<ApproveAlwaysRow view={aaView({ refusal: "You cannot approve documents in this nest, so Approve always is not offered." })} busy={false} onSet={() => {}} />);
    expect(off).toContain("Off. Each suggestion waits for a person.");
    expect(off).not.toContain("Approve always here");
  });
});

describe("PO-1553 a cheap check every few turns (UI)", () => {
  const checks = { on: true, every: 3, per_day: 200, used_today: 200, today: { checks: 12, yes: 2, failed: 0, full_runs: 2, proposals: 1 }, cost_usd_today: 0.0123, limit_reached: true, resets_at: "2026-12-05T00:00:00.000Z" };
  it("EX-5: the header says the daily limit was reached, when it resets, and that asking still works", () => {
    const html = renderToStaticMarkup(<AgentChecksPausedNotice name="Fernhill agent" perDay={200} resetsAt={checks.resets_at} />);
    expect(html).toContain('role="status"');
    expect(html).toContain("used today&#x27;s 200 checks");
    expect(html).toContain("It starts again at");
    expect(html).toContain("Asking it to remember still works");
  });
  it("the panel's counter: checks against suggestions; cost only when the server sends it (owners and admins)", () => {
    expect(checksLine(checks)).toBe("Checks every 3 messages. Today here: 12 checks, 2 said yes, 1 suggestion. About $0.01 today.");
    expect(checksLine({ ...checks, cost_usd_today: null })).toBe("Checks every 3 messages. Today here: 12 checks, 2 said yes, 1 suggestion.");
    expect(checksLine({ ...checks, on: false })).toBeNull();
    expect(checksLine(undefined)).toBeNull();
  });
});
