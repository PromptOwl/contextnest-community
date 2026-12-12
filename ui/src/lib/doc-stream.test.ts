import { describe, it, expect } from "vitest";
import { toggleFacet, streamQueryString, mergeStreamPages, EMPTY_STREAM_FILTERS } from "./doc-stream";

describe("doc stream filters", () => {
  it("toggles a facet value in and out (multi-select)", () => {
    const a = toggleFacet(EMPTY_STREAM_FILTERS, "tag", "fmt");
    expect(a.tag).toEqual(["fmt"]);
    const b = toggleFacet(a, "tag", "gerd");
    expect(b.tag).toEqual(["fmt", "gerd"]);
    expect(toggleFacet(b, "tag", "fmt").tag).toEqual(["gerd"]);
    expect(EMPTY_STREAM_FILTERS.tag).toEqual([]);
  });

  it("builds the query string with repeated params, a pinned nest, and no zero offset", () => {
    const f = toggleFacet(toggleFacet(EMPTY_STREAM_FILTERS, "tag", "fmt"), "tag", "gerd");
    expect(streamQueryString({ ...f, limit: 20, offset: 0 })).toBe("?tag=fmt&tag=gerd&limit=20");
    expect(streamQueryString({ ...EMPTY_STREAM_FILTERS, offset: 40 }, "nest-a")).toBe("?nest=nest-a&offset=40");
    // A pinned nest wins over any nest chips.
    expect(streamQueryString({ ...EMPTY_STREAM_FILTERS, nest: ["x"] }, "nest-a")).toBe("?nest=nest-a");
    expect(streamQueryString({})).toBe("");
  });

  it("appends a page without duplicating items already shown", () => {
    const it = (id: string) => ({ id }) as any;
    expect(mergeStreamPages([it("a"), it("b")], [it("b"), it("c")]).map((i) => i.id)).toEqual(["a", "b", "c"]);
  });
});

// ── po-1214: the stream as a feed ────────────────────────────────────────────
import { postAction, postDetail, postIdentity, initialsOf, newPostCount, compactTime, activeFilterCount } from "./doc-stream";

const item = (over: Record<string, unknown> = {}) =>
  ({
    id: "n:a@1", nestId: "n", nestName: "Revenue", nodeId: "a", title: "T", type: "document", tags: [],
    version: 1, status: "published", author: "dana@acme.com", authorName: "Dana Okafor", client: null,
    changeNote: null, review: null, at: "2026-11-01 09:00:00", summary: "", commentCount: 0, kind: "created",
    ...over,
  }) as any;

describe("doc stream feed posts (po-1214)", () => {
  it("AC-ST-02: Given an agent version, Then the identity is the person's display name plus the agent", () => {
    expect(postIdentity(item({ client: { agent: "mkt-amplifier" } }))).toEqual({ name: "Dana Okafor", agent: "mkt-amplifier" });
    expect(postIdentity(item({ authorName: null }))).toEqual({ name: "dana", agent: null });
    // A public reader's post has no author at all.
    expect(postIdentity(item({ author: null, authorName: null }))).toEqual({ name: "Someone", agent: null });
  });

  it("AC-ST-03: Given each kind of version, Then the post says what happened in words", () => {
    expect(postAction(item({ kind: "created" }))).toBe("created");
    expect(postAction(item({ kind: "updated", version: 2, status: "draft" }))).toBe("edited");
    expect(postAction(item({ kind: "updated", version: 2, status: "pending_review" }))).toBe("submitted for review");
    expect(postAction(item({ kind: "created", status: "pending_review" }))).toBe("submitted for review");
    expect(postAction(item({ kind: "published", version: 3 }))).toBe("published");
    // The glossary's words (#768 W2-1, W2-3): published, sent back, rejected.
    expect(postAction(item({ kind: "approved" }))).toBe("had a change published on");
    expect(postAction(item({ kind: "rejected", rejection: { by: "Priya", note: null, kind: "changes" } } as any))).toBe("had a change sent back on");
    expect(postAction(item({ kind: "rejected", rejection: { by: "Priya", note: null, kind: "reject" } } as any))).toBe("had a change rejected on");
  });

  it("AC-ST-02: Given a name, Then the avatar shows up to two initials", () => {
    expect(initialsOf("Dana Okafor")).toBe("DO");
    expect(initialsOf("dana")).toBe("D");
    expect(initialsOf("")).toBe("?");
  });

  it("AC-ST-06: Given a poll since the newest post, Then the pill counts only posts not already shown", () => {
    const shown = [item({ id: "x", at: "2026-11-01 09:05:00" }), item({ id: "y", at: "2026-11-01 09:04:00" })];
    // The poll's `since` is the newest post's time: that post is in `total` too.
    expect(newPostCount(shown, "2026-11-01 09:05:00", 4)).toBe(3);
    expect(newPostCount(shown, "2026-11-01 09:05:00", 1)).toBe(0);
    expect(newPostCount([], undefined, 5)).toBe(0);
  });

  it("AC-ST-02: Given a timestamp, Then the time is compact (5m, 3h, 2d, then a date)", () => {
    const now = Date.parse("2026-11-10T12:00:00Z");
    expect(compactTime("2026-11-10 11:55:00", now)).toBe("5m");
    expect(compactTime("2026-11-10 09:00:00", now)).toBe("3h");
    expect(compactTime("2026-11-08 12:00:00", now)).toBe("2d");
    expect(compactTime("2026-10-01 12:00:00", now)).toBe("Oct 1");
    expect(compactTime("2026-11-10 11:59:50", now)).toBe("now");
  });

  it("AC-ST-04: Given filters and a source toggle, Then the query carries source and the poll skips facets", () => {
    expect(streamQueryString({ source: "agent", limit: 1, facets: false, since: "2026-11-01 09:00:00" })).toBe(
      "?since=2026-11-01+09%3A00%3A00&limit=1&source=agent&facets=0",
    );
    const f = toggleFacet(toggleFacet(EMPTY_STREAM_FILTERS, "tag", "fmt"), "nest", "n1");
    expect(activeFilterCount(f)).toBe(2);
    expect(activeFilterCount(EMPTY_STREAM_FILTERS)).toBe(0);
  });
});

import { pollDelay, POLL_MS, POLL_MAX_MS } from "./doc-stream";

describe("new-posts poll (po-1214 review)", () => {
  it("asks for the count only: items=0 rides with facets=0", () => {
    expect(streamQueryString({ since: "t", limit: 1, facets: false, items: false })).toBe("?since=t&limit=1&facets=0&items=0");
  });

  it("backs off after failed polls, doubling up to a ceiling, and resets on success", () => {
    expect(pollDelay(0)).toBe(POLL_MS);
    expect(pollDelay(1)).toBe(POLL_MS * 2);
    expect(pollDelay(2)).toBe(POLL_MS * 4);
    expect(pollDelay(50)).toBe(POLL_MAX_MS);
  });
});

import { vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startNewPostsPoll, reviewedPatch } from "./doc-stream";
import { statusWord } from "./lifecycle-status";

describe("new-posts poll reads the shown posts at each tick (po-1375)", () => {
  const post = (id: string, at: string) => ({ id, at }) as any;

  it("Given posts patched after the poll started, When it ticks, Then it counts against the posts shown now, without a restart", async () => {
    vi.useFakeTimers();
    try {
      let shown = [post("a", "2026-11-01 09:00:00")];
      const seen: number[] = [];
      const count = vi.fn(async () => 3);
      const stop = startNewPostsPoll({
        newest: "2026-11-01 09:00:00",
        shown: () => shown,
        count,
        onFresh: (n) => seen.push(n),
        visible: () => true,
      });
      // A local patch (a reply, an approve) changes the list; the timer runs on.
      shown = [post("b", "2026-11-01 09:05:00"), ...shown];
      await vi.advanceTimersByTimeAsync(POLL_MS);
      expect(count).toHaveBeenCalledTimes(1);
      expect(seen).toEqual([1]);
      await vi.advanceTimersByTimeAsync(POLL_MS);
      expect(count).toHaveBeenCalledTimes(2);
      stop();
      await vi.advanceTimersByTimeAsync(POLL_MS * 4);
      expect(count).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Given a hidden tab, Then it skips its turn; Given a failed poll, Then it backs off", async () => {
    vi.useFakeTimers();
    try {
      let visible = false;
      let fail = true;
      const count = vi.fn(async () => {
        if (fail) throw new Error("offline");
        return 0;
      });
      const errors: unknown[] = [];
      const stop = startNewPostsPoll({
        newest: "2026-11-01 09:00:00",
        shown: () => [],
        count,
        onFresh: () => {},
        visible: () => visible,
        onError: (e) => errors.push(e),
      });
      await vi.advanceTimersByTimeAsync(POLL_MS);
      expect(count).not.toHaveBeenCalled();
      visible = true;
      await vi.advanceTimersByTimeAsync(POLL_MS);
      expect(count).toHaveBeenCalledTimes(1);
      expect(errors).toHaveLength(1);
      // One failure: the next poll waits pollDelay(1), not POLL_MS.
      fail = false;
      await vi.advanceTimersByTimeAsync(POLL_MS);
      expect(count).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(pollDelay(1) - POLL_MS);
      expect(count).toHaveBeenCalledTimes(2);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Given DocStream, Then the poll effect does not depend on items (a patch must not restart the timer)", () => {
    const src = readFileSync(join(__dirname, "..", "components", "DocStream.tsx"), "utf8");
    const effect = src.slice(src.indexOf("startNewPostsPoll({"));
    const deps = effect.match(/\}, \[([^\]]*)\]\);/)?.[1] ?? "";
    expect(deps.split(",").map((d) => d.trim())).toEqual(["newest", "filters", "source", "pinnedNestId"]);
  });
});

describe("a post reviewed in place says what the server stores (po-1375)", () => {
  const inReview = { id: "n:a@2", status: "pending_review", kind: "updated", review: { canReview: true } } as any;

  it("Given an approve, Then status is published (what review-service stores) and the kind is approved", () => {
    expect(reviewedPatch(inReview, "approved")).toMatchObject({ status: "published", kind: "approved", review: null });
  });

  // #768 W-3: a send-back stores a draft; the rejection says how it ended,
  // so the chip reads Sent back, not Rejected.
  it("Given a request for changes, Then the status is draft, the kind rejected, and the verdict changes", () => {
    const p = reviewedPatch(inReview, "rejected");
    expect(p).toMatchObject({ status: "draft", kind: "rejected", review: null, rejection: { kind: "changes" } });
    expect(statusWord(p.status, p.rejection?.kind)).toBe("Sent back");
  });
});

describe("a task field change reads as what it is (PO-1648)", () => {
  const fields = (f: unknown[]) => item({ kind: "fields", version: 2, fields: f });
  it("EX-1: Given a reassignment, Then it reads reassigned <title> to <name>", () => {
    expect(postAction(fields([{ field: "assignee", from: null, to: "Dana Okafor" }]))).toBe("assigned");
    expect(postAction(fields([{ field: "assignee", from: "Sam Lee", to: "Dana Okafor" }]))).toBe("reassigned");
    expect(postDetail(fields([{ field: "assignee", from: "Sam Lee", to: "Dana Okafor" }]))).toBe("to Dana Okafor");
  });
  it("EX-2: Given the assignee cleared, Then it reads unassigned <title>", () => {
    expect(postAction(fields([{ field: "assignee", from: "Dana Okafor", to: null }]))).toBe("unassigned");
    expect(postDetail(fields([{ field: "assignee", from: "Dana Okafor", to: null }]))).toBeNull();
  });
  it("EX-3: Given a due date, Then it reads changed the due date of <title> to Dec 10", () => {
    expect(postAction(fields([{ field: "due", from: null, to: "2026-12-10" }]))).toBe("changed the due date of");
    expect(postDetail(fields([{ field: "due", from: null, to: "2026-12-10" }]))).toBe("to Dec 10");
    expect(postAction(fields([{ field: "due", from: "2026-12-10", to: null }]))).toBe("removed the due date of");
  });
  it("EX-4: Given a priority, Then it reads set the priority of <title> to high", () => {
    expect(postAction(fields([{ field: "priority", from: null, to: "high" }]))).toBe("set the priority of");
    expect(postDetail(fields([{ field: "priority", from: null, to: "high" }]))).toBe("to high");
  });
  it("Given several fields at once, Then it reads updated <title> with each change", () => {
    const f = fields([{ field: "assignee", from: null, to: "Dana Okafor" }, { field: "due", from: null, to: "2026-12-10" }]);
    expect(postAction(f)).toBe("updated");
    expect(postDetail(f)).toBe("(assignee Dana Okafor, due Dec 10)");
  });
  it("Given a field change a public reader can't see the value of, Then it reads updated with no detail", () => {
    expect(postAction(fields([]))).toBe("updated");
    expect(postDetail(fields([]))).toBeNull();
  });
  it("Given any other kind, Then there is no detail and the verbs are unchanged", () => {
    expect(postDetail(item({ kind: "published", version: 3 }))).toBeNull();
    expect(postAction(item({ kind: "published", version: 3 }))).toBe("published");
  });
});

import { reconcileReviews } from "./doc-stream";
import type { StreamItem } from "./api";

describe("#767 W-8 reconcileReviews: a decision elsewhere reaches a shown post", () => {
  const post = (id: string, status: string, canReview: boolean | null): StreamItem =>
    ({ id, nestId: "n", nestName: "N", nodeId: id, title: id, type: "document", tags: [], version: 2, status, author: "d@x", at: "2026-12-11", summary: "", commentCount: 0, kind: "updated", review: canReview === null ? null : { canReview } }) as StreamItem;
  it("a withdrawn or sent-back post loses its review buttons; the order stays", () => {
    const shown = [post("a", "pending_review", true), post("b", "pending_review", true), post("c", "published", null)];
    const out = reconcileReviews(shown, [post("b", "draft", null), post("a", "pending_review", true)]);
    expect(out.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(out[0]).toBe(shown[0]);
    expect(out[1]).toMatchObject({ status: "draft", review: null });
  });
  it("nothing changed: the same array, so nothing re-renders", () => {
    const shown = [post("a", "pending_review", true)];
    expect(reconcileReviews(shown, [post("a", "pending_review", true)])).toBe(shown);
  });
});
