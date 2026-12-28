/** PO-2182: start a direct message with anyone we share a nest with, from any place. */
import { describe, expect, it } from "vitest";
import { nestForMessage, reachable, sharedNests, withConversation, type Reachable } from "./one-chat";

const N = (id: string, name: string) => ({ id, name });
const marketing = N("m", "Marketing"), sales = N("s", "Sales"), finance = N("f", "Finance 2"), quiet = N("q", "No chat here");
const people: Reachable[] = [
  { email: "dana@fernhill.test", name: "Dana", nests: [marketing, sales, quiet] },
  { email: "lee@fernhill.test", name: "Lee", nests: [sales] },
  { email: "kim@fernhill.test", name: "Kim", nests: [finance] },
  { email: "out@fernhill.test", name: "Out", nests: [quiet] },
];
const summary = { total: 0, mentions: 0, nests: [marketing, sales, finance].map((n) => ({ nest_id: n.id, nest_name: n.name, unread: 0, mentions: 0, channels: [], conversations: [] })) } as any;
const person = (email: string) => ({ kind: "person" as const, email });
const dm = (...members: unknown[]) => ({ id: "nodes/conversations/x", members: [person("me@fernhill.test"), ...members] }) as any;
const none = new Map();

describe("PO-2182 who can be messaged", () => {
  it("EX-1, EX-4: everyone we share a nest with, by the nests that have a chat; nobody else", () => {
    const r = reachable(people, summary);
    expect(r.map((p) => p.name)).toEqual(["Dana", "Lee", "Kim"]);
    expect(r[0].nests.map((n) => n.name)).toEqual(["Marketing", "Sales"]);
    expect(reachable(people, undefined)).toEqual([]);
  });
  it("EX-3: the nests we share are said in a few words", () => {
    expect(sharedNests([marketing])).toBe("Marketing");
    expect(sharedNests([marketing, sales])).toBe("Marketing and 1 more nest");
    expect(sharedNests([marketing, sales, finance])).toBe("Marketing and 2 more nests");
  });
});

describe("PO-2182 the nest a conversation goes in", () => {
  it("EX-2: one we share, though the open nest isn't", () => {
    expect(nestForMessage([person("Dana@fernhill.test")], people, finance, none)).toEqual(marketing);
    expect(nestForMessage([person("dana@fernhill.test")], people, null, none)).toEqual(marketing);
  });
  it("the open nest when it is one of them; else where the conversation already is", () => {
    const had = new Map([["s", [dm(person("dana@fernhill.test"))]]]);
    expect(nestForMessage([person("dana@fernhill.test")], people, marketing, had)).toEqual(marketing);
    expect(nestForMessage([person("dana@fernhill.test")], people, finance, had)).toEqual(sales);
    // a group with Dana in it is not the conversation with Dana
    expect(nestForMessage([person("dana@fernhill.test")], people, null, new Map([["s", [dm(person("dana@fernhill.test"), person("lee@fernhill.test"))]]]))).toEqual(marketing);
  });
  it("several people need one nest that has them all", () => {
    expect(nestForMessage([person("dana@fernhill.test"), person("lee@fernhill.test")], people, null, none)).toEqual(sales);
    expect(nestForMessage([person("lee@fernhill.test"), person("kim@fernhill.test")], people, null, none)).toBeNull();
  });
  it("an agent is in the open nest only; someone unknown is nowhere", () => {
    const scribe = { kind: "agent" as const, handle: "scribe" };
    expect(nestForMessage([scribe], people, finance, none)).toEqual(finance);
    expect(nestForMessage([scribe, person("dana@fernhill.test")], people, finance, none)).toBeNull();
    expect(nestForMessage([person("stranger@else.test")], people, finance, none)).toBeNull();
    expect(nestForMessage([], people, finance, none)).toBeNull();
  });
});

describe("PO-2182 the list after starting one", () => {
  it("shows the new conversation at once, once, in its nest only", () => {
    const one = withConversation(summary, "s", "nodes/conversations/x")!;
    expect(one.nests.map((n) => n.conversations.length)).toEqual([0, 1, 0]);
    expect(withConversation(one, "s", "nodes/conversations/x")!.nests[1].conversations).toHaveLength(1);
    expect(summary.nests[1].conversations).toHaveLength(0);
    expect(withConversation(undefined, "s", "nodes/conversations/x")).toBeUndefined();
  });
});
