/**
 * Inline chat replies (PO-1790): what the channel draws, as static markup.
 *
 * A "Reply" button under every post the reader may reply to; the replies
 * under their post (the latest two and an "N more replies" toggle, or all of
 * them when expanded in place); the toolbar's Reply; no side pane, sheet or
 * context rail anywhere. What happens after a click (the reply box opening,
 * Enter, Escape) is the e2e suite's (tests/features/chat-inline-replies/).
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ArtifactCard, ChannelMessage, ChannelPost, ChannelSummary, ConversationView } from "../../lib/api";
import type { TimelineState } from "../../lib/channels";
import { ChannelNavProvider } from "./channel-nav";
import { Conversation } from "./Conversation";

// The composer's editor reads who is signed in; the page's AuthProvider is not
// what is under test here.
vi.mock("../../auth/AuthContext", () => ({
  useAuth: () => ({ adminStatus: { me: { email: "dana@fernhill.test" } } }),
}));

// ─── fixtures ──────────────────────────────────────────────────────────────

const PRIYA = { author: "priya@fernhill.test", author_name: "Priya Patel" };
const DANA = { author: "dana@fernhill.test", author_name: "Dana Diaz" };

const actor = (name: string) => ({ human: name, agent: null, label: name });

const message = (id: string, who: { author: string; author_name: string }, body: string, at: string, over: Partial<ChannelMessage> = {}): ChannelMessage => ({
  id,
  ...who,
  actor: actor(who.author_name),
  body,
  created_at: at,
  cards: [],
  mentions: [],
  reactions: [],
  ...over,
});

const R = [1, 2, 3, 4, 5].map((n) => message(`reply-${n}`, n % 2 ? DANA : PRIYA, `R${n}`, `2026-12-08 10:0${n}:00.000`));

type Post = ChannelPost & { latest_replies?: ChannelMessage[] };

const post = (id: string, body: string, at: string, over: Partial<Post> = {}): Post => ({
  ...message(id, PRIYA, body, at),
  message_id: `${id}-m`,
  status: "open",
  reply_count: 0,
  last_reply_at: null,
  last_activity_at: at,
  promoted: [],
  latest_replies: [],
  ...over,
});

/** "Lunch at 12?", no replies (EX-1). */
const LUNCH = post("thread-lunch", "Lunch at 12?", "2026-12-08 09:00:00.000");
/** Five replies, R1 to R5 (EX-6). */
const FIVE = post("thread-five", "Who's bringing the cake?", "2026-12-08 09:30:00.000", {
  reply_count: 5,
  last_reply_at: R[4].created_at,
  last_activity_at: R[4].created_at,
  latest_replies: [R[3], R[4]],
});
/** Three replies: "1 more reply". */
const THREE = post("thread-three", "Parking lot is closed", "2026-12-08 09:15:00.000", {
  author: DANA.author,
  author_name: DANA.author_name,
  actor: actor(DANA.author_name),
  reply_count: 3,
  latest_replies: [R[1], R[2]],
});

const general = (over: Partial<ChannelSummary> = {}): ChannelSummary => ({
  id: "nodes/channels/general",
  name: "general",
  title: "#general",
  type: "channel",
  purpose: null,
  archived: false,
  post_count: 3,
  last_post_at: FIVE.created_at,
  last_activity_at: FIVE.last_activity_at!,
  unread: 0,
  can_post: true,
  post_refusal: null,
  ...over,
});

const state = (channel: ChannelSummary, posts: Post[]): TimelineState => ({ channel, posts, total: posts.length, has_more: false, next_since: null });

type Thread = { data: { post: ChannelPost; replies: ChannelMessage[] } | null; loading: boolean; error: string | null; retry: () => void };
const NO_THREAD: Thread = { data: null, loading: false, error: null, retry: () => {} };

// The props after the change (ticket PO-1790, "Public interfaces"). Typed
// loosely so the file compiles against the component before and after.
function render(opts: {
  channel?: ChannelSummary;
  posts?: Post[];
  expanded?: string | null;
  thread?: Thread;
  highlightThread?: string | null;
  highlightMessage?: string | null;
  compact?: boolean;
  canManage?: boolean;
} = {}): string {
  const channel = opts.channel ?? general();
  const props: Record<string, unknown> = {
    channel,
    state: state(channel, opts.posts ?? [LUNCH, THREE, FIVE]),
    me: DANA.author,
    unreadAtOpen: 0,
    canManage: opts.canManage ?? true,
    people: [],
    agents: [],
    highlightThread: opts.highlightThread ?? null,
    highlightMessage: opts.highlightMessage ?? null,
    expanded: opts.expanded ?? null,
    thread: opts.thread ?? NO_THREAD,
    draft: "",
    onDraft: () => {},
    onPost: async () => {},
    onReply: async () => {},
    onExpand: () => {},
    onSetResolved: () => {},
    onPromote: () => {},
    onCopyLink: () => {},
    onLoadMore: async () => {},
    onOpenNode: () => {},
    lag: { stale: false, lastSuccessAt: null },
    compact: opts.compact,
  };
  const C = Conversation as unknown as (p: Record<string, unknown>) => JSX.Element;
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ChannelNavProvider value={{ nestId: "nest-fernhill", openNode: () => {} }}>
        <C {...props} />
      </ChannelNavProvider>
    </QueryClientProvider>,
  );
}

// ─── markup helpers (no DOM library here: walk the string) ─────────────────

/** Every element whose start tag matches `attr` (e.g. `data-testid="chat-post"`), as outer HTML. */
function elements(html: string, attr: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const at = html.indexOf(attr, from);
    if (at < 0) return out;
    const start = html.lastIndexOf("<", at);
    const name = /^<([a-zA-Z0-9-]+)/.exec(html.slice(start))![1];
    const tag = new RegExp(`<(/?)${name}(?=[\\s>/])[^>]*?(/?)>`, "g");
    tag.lastIndex = start;
    let depth = 0;
    let end = html.length;
    for (let m = tag.exec(html); m; m = tag.exec(html)) {
      if (m[2] === "/") {
        if (depth === 0) {
          end = tag.lastIndex;
          break;
        }
        continue;
      }
      depth += m[1] ? -1 : 1;
      if (depth === 0) {
        end = tag.lastIndex;
        break;
      }
    }
    out.push(html.slice(start, end));
    from = at + attr.length;
  }
}
const one = (html: string, attr: string): string => {
  const all = elements(html, attr);
  expect(all.length, `exactly one element with ${attr}`).toBe(1);
  return all[0];
};
/** The start tag of an element's outer HTML. */
const startTag = (outer: string) => outer.slice(0, outer.indexOf(">") + 1);
/** Visible text, entities decoded. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
const postRow = (html: string, id: string) => one(html, `data-message="${id}"`);
const inlineThread = (html: string, postId: string) => one(html, `data-thread="${postId}"`);
const replyIds = (outer: string) => elements(outer, 'data-testid="chat-reply"').map((r) => /data-message="([^"]+)"/.exec(r)![1]);
/** The "Reply" button under a post: the post-reply nearest after its row. */
const replyButtonsIn = (html: string) => elements(html, 'data-testid="post-reply"');

const GONE = ['data-testid="chat-thread"', 'data-testid="chat-thread-sheet"', 'data-testid="context-rail"', 'data-testid="post-thread-toggle"'];

// ─── EX-1: a visible Reply under every post ────────────────────────────────

describe("PO-1790 EX-1 a Reply button under every post, without hovering", () => {
  it("EX-1 one Reply button per post, a real button reading \"Reply\"", () => {
    const html = render();
    const posts = elements(html, 'data-testid="chat-post"');
    expect(posts).toHaveLength(3);
    const buttons = replyButtonsIn(html);
    expect(buttons, "a post-reply button for each post").toHaveLength(3);
    for (const b of buttons) {
      expect(b.startsWith("<button"), b).toBe(true);
      expect(text(b)).toBe("Reply");
    }
  });

  it("EX-1 the Reply button is not hidden until hover and is in the tab order", () => {
    const html = render({ posts: [LUNCH] });
    const tag = startTag(one(html, 'data-testid="post-reply"'));
    expect(tag).not.toMatch(/tabindex="-1"/);
    expect(tag).not.toMatch(/\bdisabled\b/);
    expect(tag).not.toMatch(/aria-hidden="true"/);
    // Not drawn only under the pointer, and not inside the hover toolbar.
    expect(tag).not.toMatch(/\bopacity-0\b/);
    expect(tag).not.toMatch(/\bsr-only\b/);
    expect(tag).not.toMatch(/class="[^"]*(?<![\w:-])hidden(?![\w-])/);
    for (const bar of elements(html, 'data-testid="message-actions"')) expect(bar).not.toContain('data-testid="post-reply"');
  });

  it("EX-1 / EX-2 no reply box is open before anyone clicks Reply", () => {
    const html = render();
    expect(html).not.toContain('data-testid="inline-reply-composer"');
    // The channel's own composer is the only one.
    expect(elements(html, 'data-testid="chat-composer"').length).toBeLessThanOrEqual(1);
  });

  it("EX-1 a post with no replies draws no inline thread toggle", () => {
    const html = render({ posts: [LUNCH] });
    expect(html).not.toContain('data-testid="thread-more"');
    expect(elements(html, 'data-testid="chat-reply"')).toHaveLength(0);
  });
});

// ─── EX-6 / EX-7: the replies under their post ─────────────────────────────

describe("PO-1790 EX-6 the latest two replies under the post", () => {
  it("EX-6 latest two replies show under the post with \"3 more replies\"", () => {
    const html = render();
    const thread = inlineThread(html, FIVE.id);
    expect(startTag(thread)).toContain('data-testid="inline-thread"');
    expect(replyIds(thread)).toEqual(["reply-4", "reply-5"]);
    const more = one(thread, 'data-testid="thread-more"');
    expect(text(more)).toBe("3 more replies");
    expect(startTag(more)).toContain('aria-expanded="false"');
    expect(more.startsWith("<button")).toBe(true);
    // R1 to R3 are not drawn.
    for (const hidden of ["reply-1", "reply-2", "reply-3"]) expect(thread).not.toContain(`data-message="${hidden}"`);
  });

  it("EX-6 the toggle sits above the replies it reveals", () => {
    const thread = inlineThread(render(), FIVE.id);
    expect(thread.indexOf('data-testid="thread-more"')).toBeLessThan(thread.indexOf('data-message="reply-4"'));
  });

  it("EX-6 one hidden reply reads \"1 more reply\"", () => {
    const thread = inlineThread(render(), THREE.id);
    expect(replyIds(thread)).toEqual(["reply-2", "reply-3"]);
    expect(text(one(thread, 'data-testid="thread-more"'))).toBe("1 more reply");
  });

  it("EX-6 each reply shows its author and body", () => {
    const thread = inlineThread(render(), FIVE.id);
    const [r4, r5] = elements(thread, 'data-testid="chat-reply"');
    expect(text(r4)).toContain("R4");
    expect(text(r4)).toContain("Priya Patel");
    expect(text(r5)).toContain("R5");
    expect(text(r5)).toContain("Dana Diaz");
  });

  it("EX-6 the inline thread comes after its post's row and before the next post", () => {
    const html = render({ posts: [FIVE, LUNCH] });
    const at = html.indexOf(`data-thread="${FIVE.id}"`);
    expect(at).toBeGreaterThan(html.indexOf(`data-message="${FIVE.id}"`));
    // Posts render oldest first: FIVE (09:30) after LUNCH (09:00).
    expect(html.indexOf(`data-message="${LUNCH.id}"`)).toBeLessThan(html.indexOf(`data-message="${FIVE.id}"`));
  });

  it("EX-6 a reply is not drawn as a post", () => {
    const html = render();
    const posts = elements(html, 'data-testid="chat-post"').map((p) => /data-message="([^"]+)"/.exec(p)![1]);
    expect(posts.sort()).toEqual([FIVE.id, LUNCH.id, THREE.id].sort());
  });
});

describe("PO-1790 EX-7 expanded in place", () => {
  const full = { data: { post: FIVE as ChannelPost, replies: R }, loading: false, error: null, retry: () => {} };

  it("EX-7 R1 to R5 in order, the toggle reads \"Show fewer replies\", nothing opens beside the channel", () => {
    const html = render({ expanded: FIVE.id, thread: full });
    const thread = inlineThread(html, FIVE.id);
    expect(replyIds(thread)).toEqual(["reply-1", "reply-2", "reply-3", "reply-4", "reply-5"]);
    const more = one(thread, 'data-testid="thread-more"');
    expect(text(more)).toBe("Show fewer replies");
    expect(startTag(more)).toContain('aria-expanded="true"');
    for (const id of GONE) expect(html, id).not.toContain(id);
  });

  it("EX-7 only the expanded post shows in full; the others stay collapsed", () => {
    const html = render({ expanded: FIVE.id, thread: full });
    expect(replyIds(inlineThread(html, THREE.id))).toEqual(["reply-2", "reply-3"]);
    expect(text(one(inlineThread(html, THREE.id), 'data-testid="thread-more"'))).toBe("1 more reply");
  });
});

// ─── EX-8: the toolbar's Reply ─────────────────────────────────────────────

describe("PO-1790 EX-8 Reply in the post's hover toolbar", () => {
  it("EX-8 the toolbar has a Reply button (aria-label \"Reply\")", () => {
    const html = render({ posts: [LUNCH] });
    const bar = one(postRow(html, LUNCH.id), 'data-testid="message-actions"');
    const reply = one(bar, 'data-action="reply"');
    expect(startTag(reply)).toContain('aria-label="Reply"');
  });
});

// ─── EX-9: a reply named by a link is highlighted ──────────────────────────

describe("PO-1790 EX-9 a linked reply is highlighted in the expanded thread", () => {
  it("EX-9 the reply named by highlightMessage flashes; its post's thread is expanded", () => {
    const html = render({
      expanded: FIVE.id,
      thread: { data: { post: FIVE, replies: R }, loading: false, error: null, retry: () => {} },
      highlightThread: FIVE.id,
      highlightMessage: "reply-2",
    });
    const r2 = one(inlineThread(html, FIVE.id), 'data-message="reply-2"');
    expect(startTag(r2)).toContain('data-testid="chat-reply"');
    expect(startTag(r2)).toMatch(/\banchor-flash\b/);
    expect(startTag(one(html, 'data-message="reply-1"'))).not.toMatch(/\banchor-flash\b/);
  });
});

// ─── EX-13 / EX-14: who may not reply ──────────────────────────────────────

describe("PO-1790 EX-13 (denied) a reader who cannot post", () => {
  const readOnly = general({ can_post: false, post_refusal: "You can read this channel but not post in it." });

  it("EX-13 replies show, but no Reply button, no toolbar Reply and no reply box; the refusal line stays", () => {
    const html = render({ channel: readOnly, canManage: false });
    expect(replyIds(inlineThread(html, FIVE.id))).toEqual(["reply-4", "reply-5"]);
    expect(text(one(inlineThread(html, FIVE.id), 'data-testid="thread-more"'))).toBe("3 more replies");
    expect(html).not.toContain('data-testid="post-reply"');
    expect(html).not.toContain('data-action="reply"');
    expect(html).not.toContain('data-testid="inline-reply-composer"');
    expect(html).toContain('data-testid="chat-post-refusal"');
  });
});

describe("PO-1790 EX-14 (denied) an archived channel", () => {
  const old = general({ id: "nodes/channels/old", name: "old", title: "#old", archived: true, can_post: false, post_refusal: "This channel is archived." });

  it("EX-14 replies show; no Reply button, no toolbar Reply, no reply box anywhere", () => {
    const html = render({ channel: old });
    expect(replyIds(inlineThread(html, FIVE.id))).toEqual(["reply-4", "reply-5"]);
    expect(html).not.toContain('data-testid="post-reply"');
    expect(html).not.toContain('data-action="reply"');
    expect(html).not.toContain('data-testid="inline-reply-composer"');
    expect(html).not.toContain('data-testid="chat-composer"');
  });

  it("EX-14 archived wins even if can_post were true", () => {
    const html = render({ channel: { ...old, can_post: true } });
    expect(replyIds(inlineThread(html, FIVE.id))).toEqual(["reply-4", "reply-5"]);
    expect(html).not.toContain('data-testid="post-reply"');
    expect(html).not.toContain('data-action="reply"');
  });
});

// ─── EX-16: dms and groups ─────────────────────────────────────────────────

describe("PO-1790 EX-16 a dm or a group chat works the same", () => {
  const conv = (kind: "dm" | "group"): ConversationView => ({
    id: "nodes/conversations/0b6a1c1e-0000-4000-8000-000000000001",
    type: "conversation",
    kind,
    title: kind === "dm" ? "Priya Patel" : "Priya Patel, Vic Viewer",
    members: [],
    created_by: DANA.author,
    created_at: "2026-12-08 08:00:00.000",
    post_count: 3,
    last_post_at: null,
    last_activity_at: null,
    unread: 0,
    can_post: true,
    post_refusal: null,
  });

  for (const kind of ["dm", "group"] as const) {
    it(`EX-16 ${kind}: Reply under every message, the latest two replies and the toggle`, () => {
      const c = conv(kind);
      const channel = general({ id: c.id, name: `~${c.id.split("/").pop()}`, title: c.title, conversation: c });
      const html = render({ channel });
      expect(replyButtonsIn(html)).toHaveLength(3);
      expect(replyIds(inlineThread(html, FIVE.id))).toEqual(["reply-4", "reply-5"]);
      expect(text(one(inlineThread(html, FIVE.id), 'data-testid="thread-more"'))).toBe("3 more replies");
      expect(one(postRow(html, LUNCH.id), 'data-action="reply"')).toContain('aria-label="Reply"');
    });
  }
});

// ─── EX-18: loading and a failed read ──────────────────────────────────────

describe("PO-1790 EX-18 expanding: loading and failure", () => {
  it("EX-18 while the replies load, a loading line shows in the thread", () => {
    const html = render({ expanded: FIVE.id, thread: { data: null, loading: true, error: null, retry: () => {} } });
    const thread = inlineThread(html, FIVE.id);
    expect(thread).toContain('data-testid="thread-loading"');
  });

  it("EX-18 a failed read shows \"Couldn't load the replies\" with Try again", () => {
    const html = render({ expanded: FIVE.id, thread: { data: null, loading: false, error: "Server error", retry: () => {} } });
    const thread = inlineThread(html, FIVE.id);
    expect(text(thread)).toContain("Couldn't load the replies");
    const buttons = thread.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? [];
    expect(buttons.map(text)).toContain("Try again");
    expect(html).not.toContain('data-testid="thread-loading"');
  });
});

// ─── EX-19: promoted chip and document cards, no pane or rail ──────────────

describe("PO-1790 EX-19 decision chip and document card, no side pane or rail", () => {
  const card: ArtifactCard = {
    link: "[[nodes/menu]]",
    resolved: true,
    kind: "node",
    nest_id: "nest-fernhill",
    node_id: "nodes/menu",
    title: "Lunch Menu",
    type: "document",
    stage: null,
    status: "published",
    version: 2,
    url: "/nest/nest-fernhill?doc=nodes%2Fmenu",
  };
  const withCard = message("reply-card", DANA, "See [[nodes/menu]]", "2026-12-08 10:06:00.000", { cards: [card] });
  const decided = post("thread-decided", "Where do we eat?", "2026-12-08 09:45:00.000", {
    reply_count: 1,
    latest_replies: [withCard],
    promoted: [{ kind: "decision", node_id: "nodes/decisions/lunch", title: "Lunch at Rosa's" }],
  });

  it("EX-19 the decision chip is on the post, the document card is in the reply", () => {
    const html = render({ posts: [decided] });
    expect(postRow(html, decided.id)).toContain('data-testid="post-promoted"');
    const r = one(inlineThread(html, decided.id), 'data-message="reply-card"');
    expect(startTag(r)).toContain('data-testid="chat-reply"');
    expect(r).toContain('href="/nest/nest-fernhill?doc=nodes%2Fmenu"');
    expect(text(r)).toContain("Lunch Menu");
  });

  it("EX-19 expanded: no thread pane, sheet, context rail or thread toggle", () => {
    const html = render({
      posts: [decided, FIVE],
      expanded: decided.id,
      thread: { data: { post: decided, replies: [withCard] }, loading: false, error: null, retry: () => {} },
    });
    expect(html).toContain(`data-thread="${decided.id}"`);
    for (const id of GONE) expect(html, id).not.toContain(id);
  });

  it("EX-19 collapsed: none of them either", () => {
    const html = render();
    for (const id of GONE) expect(html, id).not.toContain(id);
  });
});

// ─── EX-20: the slide-over ─────────────────────────────────────────────────

describe("PO-1790 EX-20 the chat slide-over (compact)", () => {
  it("EX-20 Reply under each post and the inline thread, no separate thread screen", () => {
    const html = render({ compact: true });
    expect(replyButtonsIn(html)).toHaveLength(3);
    expect(replyIds(inlineThread(html, FIVE.id))).toEqual(["reply-4", "reply-5"]);
    for (const id of GONE) expect(html, id).not.toContain(id);
  });
});
