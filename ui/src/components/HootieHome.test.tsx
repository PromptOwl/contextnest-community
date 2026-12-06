/**
 * Hootie on Home (PO-1628 follow-up; One nest shape EX-20, EX-32): with no
 * nest picked, the panel asks across every nest the person can read — no
 * picker — and an answer's sources and plate card say which nest each item
 * is from.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { renderToStaticMarkup } from "react-dom/server";
import { AnswerBubble } from "./HootiePanel";
import { PlateCardView } from "./HootieCard";
import { hootieScopeLabel } from "@/lib/hootie-panel";

const noop = () => {};

describe("EX-20: Home asks across your nests, no picker", () => {
  it("the scope line says so when no nest is picked on Home", () => {
    expect(hootieScopeLabel({ nestName: null, across: true })).toBe("Asking across your nests");
  });
  it("elsewhere without a nest it still asks for one, and a picked nest narrows it as today", () => {
    expect(hootieScopeLabel({ nestName: null, across: false })).toBe("Pick a nest to ask about");
    expect(hootieScopeLabel({ nestName: "Fernhill", across: true })).toBe("Asking about Fernhill");
    expect(hootieScopeLabel({ nestName: "Fernhill", documentTitle: "Pricing", across: false })).toBe("Asking about “Pricing” in Fernhill");
  });
  it("the picker shows only when there is no nest and the panel is not on Home", () => {
    const src = readFileSync(new URL("./HootiePanel.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/!scope && !across \? \(\s*<PickNest/);
    // Home's Chat passes `home`.
    const chat = readFileSync(new URL("../pages/app/chat/page.tsx", import.meta.url), "utf8");
    expect(chat).toMatch(/<HootiePanel\s+inline\s+[^>]*home/);
  });
});

describe("sources say which nest they are from", () => {
  it("a cited chip on Home names its nest", () => {
    const html = renderToStaticMarkup(
      <AnswerBubble
        name="Hootie"
        nestId=""
        onOpenNode={noop}
        message={{ id: 1, role: "assistant", content: "See [[Juniper renewal terms]].", cited: [{ id: "nodes/terms", title: "Juniper renewal terms", tags: [], type: "document", nest_id: "n-jun", nest_name: "Juniper rollout" }] } as any}
      />,
    );
    expect(html).toContain("Juniper renewal terms");
    expect(html).toContain("· Juniper rollout");
  });
});

describe("EX-32: the plate card is the rail's rows", () => {
  const card = {
    kind: "plate" as const,
    assigned: [
      { nest_id: "n-jun", nest_name: "Juniper rollout", node_id: "nodes/kickoff", title: "Kickoff deck for Granite Partners", type: "task", due: "2026-12-11", priority: null, assigned_at: null },
      { nest_id: "n-fern", nest_name: "Fernhill", node_id: "nodes/redlines", title: "Redlines on the Bluewater DPA", type: "task", due: "2026-12-05", priority: null, assigned_at: null },
    ],
    items: [{ type: "review", nest_id: "n-fern", nest_name: "Fernhill", node_id: "nodes/notes", title: "Juniper Health — account notes", requested_by: "dana@fernhill.test", requested_by_name: "Dana Ortiz", requested_at: "2026-12-05 08:00:00" }],
    external: [],
  };
  const html = renderToStaticMarkup(<PlateCardView card={card} today="2026-12-05" onOpenTask={noop} onOpenDecision={noop} />);

  it("lists the tasks due first, each with its nest and the rail's due label", () => {
    expect(html.indexOf("Redlines on the Bluewater DPA")).toBeLessThan(html.indexOf("Kickoff deck"));
    expect(html).toContain("Fernhill");
    expect(html).toContain("Juniper rollout");
    expect(html).toContain("Today");
    expect(html).toContain("Fri");
  });

  it("lists what waits on a decision, named the way the rail names it", () => {
    expect(html).toContain("Needs your decision · 1");
    expect(html).toContain("Draft · from Dana Ortiz · Fernhill");
  });

  it("an empty plate says so in one line", () => {
    const empty = renderToStaticMarkup(<PlateCardView card={{ kind: "plate", assigned: [], items: [], external: [] }} today="2026-12-05" onOpenTask={noop} onOpenDecision={noop} />);
    expect(empty).toContain("No tasks assigned to you.");
    expect(empty).not.toContain("Needs your decision");
  });
});

describe("FU-2: @ on Home opens the people picker", () => {
  it("on Home the panel's @ list is the people across the person's nests (GET /hootie/people)", () => {
    const src = readFileSync(new URL("./HootiePanel.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/reads\.homePeople\(\)[^;]*enabled: open && across/);
    expect(src).toMatch(/across \? everyone\?\.people : roster\?\.people/);
    const api = readFileSync(new URL("../lib/api.ts", import.meta.url), "utf8");
    expect(api).toContain("`/hootie/people`");
  });
});
