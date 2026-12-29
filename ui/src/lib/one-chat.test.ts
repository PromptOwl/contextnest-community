import { describe, expect, it } from "vitest";
import { chatRows, nestsMatching } from "./one-chat";

const U = "11111111-1111-4111-8111-111111111111";
const summary = {
  total: 3, mentions: 0,
  nests: [
    { nest_id: "f", nest_name: "Fernhill", unread: 1, mentions: 0, channels: [{ id: "x", name: "general", unread: 1 }, { id: "y", name: "archive-talk", unread: 0 }], conversations: [] },
    { nest_id: "p", nest_name: "Partner", unread: 2, mentions: 0, channels: [{ id: "z", name: "general", unread: 2 }], conversations: [] },
  ],
} as any;
const convs = new Map([["p", [{ id: `nodes/conversations/${U}`, title: "Ed Marsh", unread: 0 }]]]) as any;

describe("chat across nests", () => {
  it("EX-1 the same channel name shows once under each nest", () => {
    const r = chatRows(summary, convs, "all", "");
    expect(r.nests.map((n) => [n.nestName, n.channels.map((c) => c.label)])).toEqual([["Fernhill", ["general", "archive-talk"]], ["Partner", ["general"]]]);
    expect(new Set(r.nests.flatMap((n) => n.channels.map((c) => c.key))).size).toBe(3);
  });
  it("EX-5 a direct message names its nest", () => {
    expect(chatRows(summary, convs, "all", "").direct[0]).toMatchObject({ label: "Ed Marsh", nestName: "Partner", channel: `~${U}` });
  });
  it("one nest shows only its rows, and only a number for the rest", () => {
    const r = chatRows(summary, convs, "f", "");
    expect(r.nests.map((n) => n.nestName)).toEqual(["Fernhill"]);
    expect(r.direct).toEqual([]);
    expect(r.elsewhere).toBe(2);
  });
  it("typing filters channels and people", () => {
    expect(chatRows(summary, convs, "all", "#arch").nests.flatMap((n) => n.channels.map((c) => c.label))).toEqual(["archive-talk"]);
    expect(chatRows(summary, convs, "all", "@ed").direct).toHaveLength(1);
  });
});

describe("PO-1639 a private channel is marked so it draws a lock, not a #", () => {
  it("EX-P1 the row carries private from the summary; an open channel is not private", () => {
    const s = {
      total: 0, mentions: 0,
      nests: [{ nest_id: "f", nest_name: "Fernhill", unread: 0, mentions: 0, conversations: [],
        channels: [{ id: "a", name: "general", unread: 0, private: false }, { id: "b", name: "leadership", unread: 0, private: true }] }],
    } as any;
    const rows = chatRows(s, new Map(), "all", "").nests[0].channels;
    expect(rows.map((c) => [c.label, c.private])).toEqual([["general", false], ["leadership", true]]);
  });
  it("EX-P1 a summary from an older server (no flag) counts as open", () => {
    expect(chatRows(summary, convs, "all", "").nests[0].channels.every((c) => c.private === false)).toBe(true);
  });
});

describe("po-1588 a nest with no channel", () => {
  const s = {
    total: 0, mentions: 0,
    nests: [
      { nest_id: "f", nest_name: "Fernhill", unread: 0, mentions: 0, conversations: [], channels: [{ id: "x", name: "general", unread: 0 }] },
      { nest_id: "e", nest_name: "Empty", unread: 0, mentions: 0, conversations: [], channels: [] },
    ],
  } as any;
  it("is left out of All nests", () => {
    expect(chatRows(s, new Map(), "all", "").nests.map((n) => n.nestName)).toEqual(["Fernhill"]);
  });
  it("still shows (empty) when it is the nest picked", () => {
    expect(chatRows(s, new Map(), "e", "").nests).toEqual([{ nestId: "e", nestName: "Empty", channels: [] }]);
  });
});

describe("po-1590: search in the Chat nest selector", () => {
  const list = [{ nest_id: "a", nest_name: "PO - Engineering Ops" }, { nest_id: "b", nest_name: "Legal Sample" }, { nest_id: "c", nest_name: "PO - Operations Nest" }];
  it("no query lists every nest", () => {
    expect(nestsMatching(list, "")).toHaveLength(3);
  });
  it("part of a name, any case, filters the list", () => {
    expect(nestsMatching(list, " po - ").map((n) => n.nest_id)).toEqual(["a", "c"]);
    expect(nestsMatching(list, "LEGAL").map((n) => n.nest_id)).toEqual(["b"]);
  });
  it("the chosen nest stays listed, so the selector keeps its name", () => {
    expect(nestsMatching(list, "legal", "a").map((n) => n.nest_id)).toEqual(["a", "b"]);
  });
  it("no match lists nothing", () => {
    expect(nestsMatching(list, "zzz")).toEqual([]);
  });
});
