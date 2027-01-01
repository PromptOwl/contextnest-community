/**
 * Shared client-side read cache.
 *
 * Every screen used to fetch on mount into its own state and throw it away on
 * unmount, so bouncing between a nest and a document re-fetched the listing
 * each time and showed a spinner for data the user had just seen. These
 * definitions put all of those reads behind one cache: a revisit paints
 * immediately from memory and revalidates in the background, and two components
 * asking for the same thing at once produce one request.
 *
 * Reads live here; the api module keeps owning the wire format and mutations.
 */

import { QueryClient, infiniteQueryOptions, queryOptions, useQuery } from "@tanstack/react-query";
import { FIRST_STREAM_CURSOR, nextStreamCursor } from "./nest-stream-pages";
import * as api from "./api";
import { channelPollInterval } from "./channels";
import { sharedRead } from "./shared-read";
import { stageLabel, stageStyle } from "./task-details";
import { localToday } from "./board-tasks";
import { channelRedirectTarget } from "./view-history";
import {
  channelNameOfDoc,
  isChannelDoc,
  withoutChannelDocs,
  withoutChannelsInCensus,
  withoutChannelsInGraph,
  withoutChannelsInOverview,
} from "./channel-docs";

/**
 * Query keys, shaped as a hierarchy so invalidation can name either one entry
 * or a whole family. Everything scoped to a nest sits under `nest(id)`, and
 * everything scoped to a document under `node(nestId, nodeId)`, so invalidating
 * a prefix drops the whole subtree in one call while siblings are untouched.
 *
 * Literal segments ("detail", "nodes", …) sit BEFORE ids so a nest or document
 * whose id happens to match a segment name cannot collide with one.
 */
export const keys = {
  nests: ["nests"] as const,
  // Two lists share this prefix: the live dashboard grid and the Archived tab.
  // A write can move a nest between them (archive, restore, delete), so the
  // invalidation table names the prefix — dropping only one would leave the
  // other showing a nest that is no longer in it.
  nestList: (archived = false) =>
    [...keys.nestListAll(), archived ? "archived" : "live"] as const,
  nestListAll: () => [...keys.nests, "list"] as const,
  unsynced: () => [...keys.nests, "unsynced"] as const,
  nest: (nestId: string) => [...keys.nests, "detail", nestId] as const,

  settings: (nestId: string) => [...keys.nest(nestId), "settings"] as const,
  setup: (nestId: string) => [...keys.nest(nestId), "setup"] as const,
  // CONTEXT.md and its history (CU-wdqcq05mty). Revisions sit under it, so a
  // save that drops the instructions drops the history with them.
  instructions: (nestId: string) => [...keys.nest(nestId), "instructions"] as const,
  instructionsRevisions: (nestId: string) =>
    [...keys.instructions(nestId), "revisions"] as const,
  nodes: (nestId: string) => [...keys.nest(nestId), "nodes"] as const,
  // Under keys.nodes so a create, rename or delete refreshes the sidebar's list.
  viewNodes: (nestId: string) => [...keys.nodes(nestId), "views"] as const,
  // Under keys.nodes so every write that drops the listing drops the lazily
  // loaded folder levels with it — see the invalidation table below.
  folderNodes: (nestId: string, folder: string) =>
    [...keys.nodes(nestId), "folder", folder] as const,
  folderTitles: (nestId: string, folder: string) =>
    [...keys.nodes(nestId), "folder-titles", folder] as const,
  // Nest-wide, metadata only (no body) — the Board's read. Under keys.nodes so
  // every write that drops the listing drops this with it, same as folderNodes.
  nodesMeta: (nestId: string, approvedOnly = false) =>
    [...keys.nodes(nestId), "meta", approvedOnly ? "approved" : "all"] as const,
  // Describes the whole nest, so it is keyed per nest and NOT per folder —
  // expanding a second folder reuses the first's copy. Under keys.nodes so
  // every write that drops the listing drops this with it.
  census: (nestId: string) => [...keys.nodes(nestId), "census"] as const,
  // The nest's channel nodes (PO-1189): what the document surfaces leave out.
  // Under keys.nodes so creating or archiving a channel re-reads it.
  channelDocs: (nestId: string) => [...keys.nodes(nestId), "channel-docs"] as const,
  // The whole-nest listing without channel nodes (po-1880): the document picker.
  documentNodes: (nestId: string) => [...keys.nodes(nestId), "documents"] as const,
  // Experimental document pins (CU-wdqcq02crw). Under keys.nodes so every
  // document write (rename, move, delete) drops the strip with the listing.
  docPins: (nestId: string) => [...keys.nodes(nestId), "pins"] as const,
  /** My Home apps (PO-1613) — every nest's personal app pins. */
  homeApps: () => ["me", "apps"] as const,
  stewards: (nestId: string) => [...keys.nest(nestId), "stewards"] as const,
  collaborators: (nestId: string) =>
    [...keys.nest(nestId), "collaborators"] as const,
  // The read-tier mention roster. Its own entry, not a slice of
  // `collaborators`: that read needs write permission, and this one exists
  // precisely for the callers who don't have it.
  mentionable: (nestId: string) =>
    [...keys.nest(nestId), "mentionable"] as const,
  /** Home's @ picker: the people across every nest (GET /hootie/people). */
  homePeople: () => ["hootie", "people"] as const,
  // Channels (PO-1189). The list is the polled "anything new?" read; each
  // channel's timeline and each open thread are their own entries, which the
  // page updates in place from the "what is new" read rather than refetching.
  channels: (nestId: string) => [...keys.nest(nestId), "channels"] as const,
  channelList: (nestId: string) => [...keys.channels(nestId), "list"] as const,
  channelTimeline: (nestId: string, name: string) =>
    [...keys.channels(nestId), "timeline", name] as const,
  channelWatch: (nestId: string, name: string) => [...keys.channels(nestId), "watch", name] as const,
  /** Approve always in one channel (cold start story 4, PO-1552). */
  approveAlways: (nestId: string, name: string) => [...keys.channels(nestId), "approve-always", name] as const,
  channelThread: (nestId: string, name: string, threadId: string) =>
    [...keys.channels(nestId), "thread", name, threadId] as const,
  // C2 (PO-1197): conversations, a container's members, presence, my
  // preferences, the app-wide unread, the nest's chat switch.
  conversations: (nestId: string) => [...keys.channels(nestId), "conversations"] as const,
  conversationTimeline: (nestId: string, uuid: string) => [...keys.channels(nestId), "conv-timeline", uuid] as const,
  conversationThread: (nestId: string, uuid: string, threadId: string) => [...keys.channels(nestId), "conv-thread", uuid, threadId] as const,
  containerMembers: (nestId: string, key: string) => [...keys.channels(nestId), "members", key] as const,
  presence: (nestId: string) => [...keys.nest(nestId), "presence"] as const,
  chatPreferences: () => [...keys.me, "chat-preferences"] as const,
  chatUnread: () => [...keys.me, "chat-unread"] as const,
  myAgents: () => [...keys.me, "chat-agents"] as const,
  chatSettings: (nestId: string) => [...keys.nest(nestId), "chat-settings"] as const,
  // C1 message features (PO-1196): a channel's pins, my saved messages, a search.
  channelPins: (nestId: string, name: string) => [...keys.channels(nestId), "pins", name] as const,
  mySaved: () => [...keys.me, "saved"] as const,
  chatSearch: (nestId: string | null, q: string, channel: string | null) => [...keys.me, "chat-search", nestId ?? "*", q, channel ?? "*"] as const,
  // Agent handles the @ picker offers, and their wake-up targets (owner/admin).
  agentHandles: (nestId: string) => [...keys.nest(nestId), "agent-handles"] as const,
  agentWebhooks: (nestId: string) => [...keys.nest(nestId), "agent-webhooks"] as const,
  definitions: (nestId: string) => [...keys.nest(nestId), "definitions"] as const,
  structure: (nestId: string) => [...keys.nest(nestId), "structure"] as const,
  // Custom field definitions — what a document's `fields` values mean.
  fields: (nestId: string) => [...keys.nest(nestId), "fields"] as const,
  commentCounts: (nestId: string) =>
    [...keys.nest(nestId), "comment-counts"] as const,
  overview: (nestId: string) => [...keys.nest(nestId), "overview"] as const,
  graph: (nestId: string) => [...keys.nest(nestId), "graph"] as const,
  edgeTypes: (nestId: string) => [...keys.nest(nestId), "edge-types"] as const,
  edges: (nestId: string) => [...keys.nest(nestId), "edges"] as const,
  schedules: (nestId: string) => [...keys.nest(nestId), "schedules"] as const,
  env: (nestId: string) => [...keys.nest(nestId), "env"] as const,
  connectors: (nestId: string) => [...keys.nest(nestId), "connectors"] as const,
  nestTeams: (nestId: string) => [...keys.nest(nestId), "teams"] as const,
  hooks: (nestId: string, agent?: string) =>
    [...keys.nest(nestId), "hooks", agent ?? "all"] as const,
  // The nest's Stream (PO-1629); the badge count sits under it, so a decision
  // that drops the list drops the count.
  nestStream: (nestId: string) => [...keys.nest(nestId), "stream"] as const,
  nestStreamPage: (nestId: string, filter: string) => [...keys.nestStream(nestId), filter] as const,
  nestDecisionCount: (nestId: string) => [...keys.nestStream(nestId), "count"] as const,
  reviewQueue: (nestId: string, status: string, nodeId?: string) =>
    nodeId
      ? ([...keys.nest(nestId), "review-queue", status, nodeId] as const)
      : ([...keys.nest(nestId), "review-queue", status] as const),
  deletionRequests: (nestId: string, status: string) =>
    [...keys.nest(nestId), "deletion-requests", status] as const,
  feed: (nestId: string, filter: string, limit: number, offset: number) =>
    [...keys.nest(nestId), "feed", filter, limit, offset] as const,
  agentActivity: (nestId: string, scope: string, agent: string, offset: number) =>
    [...keys.nest(nestId), "agent-activity", scope, agent, offset] as const,

  node: (nestId: string, nodeId: string) =>
    [...keys.nodes(nestId), "node", nodeId] as const,
  nodeVersions: (nestId: string, nodeId: string) =>
    [...keys.node(nestId, nodeId), "versions"] as const,
  nodeReviews: (nestId: string, nodeId: string) =>
    [...keys.node(nestId, nodeId), "reviews"] as const,
  nodeStewards: (nestId: string, nodeId: string) =>
    [...keys.node(nestId, nodeId), "stewards"] as const,
  nodeApprovers: (nestId: string, nodeId: string) =>
    [...keys.node(nestId, nodeId), "approvers"] as const,
  nodeWatchers: (nestId: string, nodeId: string) =>
    [...keys.node(nestId, nodeId), "watchers"] as const,
  nodeRelations: (nestId: string, nodeId: string) =>
    [...keys.node(nestId, nodeId), "relations"] as const,
  nodeAnnotations: (nestId: string, nodeId: string) =>
    [...keys.node(nestId, nodeId), "annotations"] as const,
  nodePendingEdit: (nestId: string, nodeId: string) =>
    [...keys.node(nestId, nodeId), "external-edit"] as const,
  nodeActivity: (nestId: string, nodeId: string, limit: number) =>
    [...keys.node(nestId, nodeId), "activity", limit] as const,

  people: ["people"] as const,
  peopleSuggest: (q: string) => [...keys.people, "suggest", q] as const,

  teams: ["teams"] as const,
  teamList: () => [...keys.teams, "list"] as const,
  team: (teamId: string) => [...keys.teams, "detail", teamId] as const,
  promptowlTeams: () => [...keys.teams, "promptowl"] as const,

  admin: ["admin"] as const,
  adminSettings: () => [...keys.admin, "settings"] as const,
  updateStatus: () => [...keys.admin, "update-status"] as const,
  superAdmins: () => [...keys.admin, "super-admins"] as const,
  communitySites: () => [...keys.admin, "community-sites"] as const,

  auth: ["auth"] as const,
  teammates: () => [...keys.auth, "teammates"] as const,
  apiKeys: () => [...keys.auth, "keys"] as const,
  connectedApps: () => [...keys.auth, "connected-apps"] as const,

  license: ["license"] as const,
  licenseStatus: () => [...keys.license, "status"] as const,

  me: ["me"] as const,
  /** What browser alerts watch (PO-1542), per person; re-read on a work event. */
  alertFeedAll: () => [...keys.me, "alert-feed"] as const,
  alertFeed: (me: string) => [...keys.me, "alert-feed", me] as const,
  myWorkAll: () => [...keys.me, "work"] as const,
  /** My open mentions on their own (the chat sidebar, PO-1200); under
   *  myWorkAll so a reply or Mark done refreshes it with the rest. */
  myMentions: () => [...keys.myWorkAll(), "mentions"] as const,
  /** The Home rail's tasks and decisions (PO-1628); under myWorkAll so a
   *  decision or Mark done anywhere refreshes it with the rest. */
  homeRail: () => [...keys.myWorkAll(), "home-rail"] as const,
  myWork: (limit?: number, offset?: number, mentionsOffset?: number, doneTasks?: boolean) =>
    [...keys.myWorkAll(), limit ?? null, offset ?? null, mentionsOffset ?? null, doneTasks ?? null] as const,
  readerComments: () => [...keys.myWorkAll(), "reader-comments"] as const,
  /** The badge's totals (PO-2078); under myWorkAll, so every My Work signal re-reads it. */
  myWorkCount: () => [...keys.myWorkAll(), "count"] as const,
  /** Every My Drafts read (Drafts and Sent back); re-read on a work event. */
  myDraftsAll: () => [...keys.me, "drafts"] as const,
  myDrafts: (limit?: number, offset?: number, q?: string, sort?: string) =>
    [...keys.myDraftsAll(), limit ?? null, offset ?? null, q ?? null, sort ?? null] as const,

  health: ["health"] as const,

  // Cross-nest search. Not under a nest: one query spans every nest the caller
  // can see, so a write in any of them drops the whole family (see the
  // invalidation map below).
  search: ["search"] as const,
  globalSearch: (query: string, limit: number) =>
    [...keys.search, "global", query, limit] as const,
};

/**
 * How long each kind of read stays fresh, in ms. One global number would be
 * wrong in both directions — a reviewer must never act on a stale queue, while
 * the nest list barely changes between sessions.
 */
/** How often an open nest Stream re-reads its "what changed" on its own. */
const LIVE_QUEUE_MS = 30_000;

const STALE = {
  /** Structure and configuration the user rarely changes mid-session. */
  reference: 5 * 60_000,
  /** Listings that churn as documents are created, renamed and retagged. */
  listing: 30_000,
  /** Governance and activity. Stale here means acting on a decision already made. */
  governance: 5_000,
  /** Document bodies always revalidate — an edit must start from server truth. */
  content: 0,
} as const;

/**
 * A 401/403/404 is an answer, not a blip: the session is gone, the caller lacks
 * permission, or the thing does not exist. Retrying cannot change any of those,
 * and retrying a 401 delays the redirect to login.
 */
function retryTransientOnly(failureCount: number, error: unknown): boolean {
  const status = (error as api.ApiError | undefined)?.status;
  if (status === 401 || status === 403 || status === 404) return false;
  return failureCount < 2;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: retryTransientOnly,
        // Drop entries five minutes after the last screen stops watching them,
        // so a long session browsing many documents does not grow without
        // bound. Anything still mounted is never collected.
        gcTime: 5 * 60_000,
        retryOnMount: true,
      },
    },
  });
}

/**
 * What a write to a nest sub-resource actually changes.
 *
 * Without this every nest write invalidated the whole nest subtree, so editing
 * one document's tags re-fetched its stewards, connectors, schedules and env —
 * NestView reads nine things at once, and all nine went stale together.
 *
 * Each entry is matched against the path AFTER `/nests/{id}`. Order matters:
 * the first match wins, so put the specific paths above the general ones.
 * Anything unmatched falls through to invalidating the whole nest, which keeps
 * a newly added endpoint correct-but-wasteful rather than silently stale.
 */
const NEST_WRITE_SCOPES: Array<{
  match: RegExp;
  /** `m` is this pattern's own match, so `m[1]` is its captured node id.
   *  Node ids contain slashes ("nodes/getting-started"), so the id can only be
   *  read from the pattern that knows where it ends. */
  affects: (
    nestId: string,
    m: RegExpMatchArray,
  ) => Array<readonly unknown[]>;
}> = [
  // A post, reply, resolve or reopen in a channel (PO-1189): an annotation
  // write on the channel's node, so it sits ABOVE the discussion rule. It
  // changes the list's unread/activity and can clear a My Work mention. The
  // open timeline is deliberately not dropped: the page folds in what is new
  // itself, and a refetch would throw away the pages "Load more" loaded.
  {
    match: /^\/nodes\/nodes\/channels\/[^/]+\/annotations(?:\/|$)/,
    affects: (n) => [
      keys.channelList(n),
      keys.myWorkAll(),
      keys.commentCounts(n),
      [...keys.nest(n), "feed"],
    ],
  },
  // Mark read is the caller's own mark; the page writes the returned row into
  // the cached list, so nothing needs refetching.
  { match: /^\/channels\/[^/]+\/read$/, affects: () => [] },
  // C2: posting into a conversation is an annotation write on its node.
  {
    match: /^\/nodes\/nodes\/conversations\/[^/]+\/annotations(?:\/|$)/,
    affects: (n) => [keys.conversations(n), keys.myWorkAll()],
  },
  { match: /^\/conversations\/[^/]+\/read$/, affects: () => [] },
  { match: /^\/conversations(?:\/|$)/, affects: (n) => [keys.conversations(n), [...keys.channels(n), "members"]] },
  { match: /^\/channels\/[^/]+\/(?:members|join|leave|private)$/, affects: (n) => [keys.channelList(n), [...keys.channels(n), "members"]] },
  { match: /^\/chat\/settings$/, affects: (n) => [keys.nest(n), keys.chatSettings(n)] },
  { match: /^\/chat\/(?:presence|typing)$/, affects: () => [] },
  // A reaction, edit, delete, pin or save on one message (C1): the channel's
  // timeline and threads are patched in place by the hook; pins and the
  // saved list are re-read.
  {
    match: /^\/channels\/[^/]+\/messages\/[^/]+\/(?:pin)$/,
    affects: (n) => [[...keys.channels(n), "pins"]],
  },
  {
    match: /^\/channels\/[^/]+\/messages\/[^/]+\/(?:save)$/,
    affects: () => [keys.mySaved(), keys.myWorkAll()],
  },
  {
    match: /^\/channels\/[^/]+\/messages\/[^/]+(?:\/reactions(?:\/|$)|$)/,
    affects: () => [],
  },
  // Create, archive, restore: a channel is a node, so the document listing
  // (the sidebar's Channels folder) changes with the channel list.
  {
    match: /^\/channels(?:\/|$)/,
    affects: (n) => [keys.channelList(n), keys.nodes(n), keys.nestListAll()],
  },
  // Promote creates a decision or task node from a thread.
  {
    match: /^\/threads\/[^/]+\/promote$/,
    affects: (n) => [
      keys.nodes(n),
      keys.nestListAll(),
      keys.search,
      [...keys.nest(n), "feed"],
    ],
  },
  // Wake-up targets; a handle with a target is offered by the @ picker.
  {
    match: /^\/agent-webhooks(?:\/|$)/,
    affects: (n) => [keys.agentWebhooks(n), keys.agentHandles(n)],
  },
  // Discussion. Comment counts drive the document list's sort, and both show
  // up in the activity feed.
  {
    match: /^\/nodes\/(.+)\/(?:comments|annotations)(?:\/|$)/,
    affects: (n, m) => [
      keys.node(n, m[1]),
      keys.commentCounts(n),
      [...keys.nest(n), "feed"],
    ],
  },
  // Task relations. Both ends' panels and every card's "Blocked" badge read
  // them, so drop the whole listing (which holds every node key) and My Work.
  {
    match: /^\/nodes\/(.+)\/relations(?:\/|$)/,
    affects: (n) => [keys.nodes(n), keys.me],
  },
  // Who gets notified about a document — nothing else reads it.
  {
    match: /^\/nodes\/(.+)\/watchers(?:\/|$|\?)/,
    affects: (n, m) => [keys.nodeWatchers(n, m[1])],
  },
  // Governance verdicts. These move a document between queues, write a new
  // version, and land in both the feed and the actor's own inbox.
  //
  // No per-document key here, deliberately. An external-edit verdict puts the
  // suggestion id AFTER the document id (/nodes/{id}/external-edits/{sid}/approve),
  // so no single capture reads the document id off every path this matches.
  // `keys.nodes(n)` is the prefix of every document key under the nest, so it
  // already drops the body — naming one would only risk naming the wrong one.
  {
    match:
      /^\/(?:nodes\/(.+)\/(?:approve(?:-with-edits)?|reject|submit-review|revert|external-edits)|review-queue\/bulk)(?:\/|$)/,
    affects: (n) => [
      keys.nodes(n),
      [...keys.nest(n), "review-queue"],
      keys.nestStream(n),
      [...keys.nest(n), "feed"],
      keys.me,
    ],
  },
  {
    match: /^\/nodes\/(.+)\/request-deletion(?:\/|$)/,
    affects: (n) => [[...keys.nest(n), "deletion-requests"], keys.me],
  },
  // A move changes the document's id, so both the old and new parents are
  // covered by dropping the whole listing rather than one entry.
  {
    match: /^\/nodes\/(.+)\/move(?:\/|$)/,
    affects: (n, m) => [
      keys.node(n, m[1]),
      keys.nodes(n),
      keys.nestListAll(),
      [...keys.nest(n), "feed"],
    ],
  },
  // Create — no id in the path. A new document is findable, so the cross-nest
  // search results cached from before it existed have to go.
  {
    match: /^\/nodes(?:\/)?$/,
    affects: (n) => [
      keys.nodes(n),
      keys.nestListAll(),
      keys.search,
      [...keys.nest(n), "feed"],
    ],
  },
  // Any other write to one document: its body, the listing it appears in, the
  // nest row's document_count / updated_at that the Dashboard totals use, and
  // any search result that quoted the old title or body.
  {
    match: /^\/nodes\/(.+)$/,
    affects: (n, m) => [
      keys.node(n, m[1]),
      keys.nodes(n),
      keys.nestListAll(),
      keys.search,
      [...keys.nest(n), "feed"],
    ],
  },
  // Roles change what the caller may see, so the nest's own permission payload
  // goes with them.
  // keys.mentionable rides along with all three rosters below (stewards,
  // collaborators, team shares): each of them changes WHO can be mentioned, and
  // a stale picker offers someone who no longer has access — or misses someone
  // who just got it.
  {
    match: /^\/stewards/,
    affects: (n) => [keys.stewards(n), keys.mentionable(n), keys.nest(n)],
  },
  {
    match: /^\/collaborators/,
    affects: (n) => [keys.collaborators(n), keys.mentionable(n), keys.nest(n)],
  },
  // Sharing a nest with a team, or revoking that share, changes WHO CAN REACH
  // the nest — so it has to drop the collaborators read too. That response
  // carries `people` (owner, collaborators, shared teams' members, stewards and
  // grant holders), which is the roster the editor's @mention picker offers and
  // validates against: without this, a team removed from the nest kept showing
  // up under `@` until the page was reloaded. keys.nest(n) goes with it for the
  // reason the /collaborators scope drops it — revoking a share can change the
  // caller's own permission.
  {
    match: /^\/teams/,
    affects: (n) => [
      keys.nestTeams(n),
      keys.teams,
      keys.collaborators(n),
      keys.mentionable(n),
      keys.nest(n),
    ],
  },
  // Not just the settings payload: toggling stewardship changes what the access
  // guard returns (`filterAccessible` returns every node outright while it is
  // off), so the document listing and everything gated with it change too.
  { match: /^\/settings/, affects: (n) => [keys.nest(n)] },
  { match: /^\/visibility/, affects: (n) => [keys.nest(n), keys.nestListAll()] },
  // Reader mode changes what GET /nests/:id returns (reader_mode /
  // reader_home_node) and, for read-only callers, flips the whole presentation
  // to the docs reader — so the nest payload must refetch.
  { match: /^\/reader-mode/, affects: (n) => [keys.nest(n), keys.nestListAll()] },
  // Branding rides GET /nests/:id (nest.branding), which the reader and the
  // shell's header/footer both read.
  { match: /^\/branding/, affects: (n) => [keys.nest(n)] },
  // CONTEXT.md (CU-wdqcq05mty): its text and history, nothing else.
  { match: /^\/instructions/, affects: (n) => [keys.instructions(n)] },
  { match: /^\/definitions/, affects: (n) => [keys.definitions(n)] },
  // A structure check judges, never writes; saving rules changes only the rules.
  { match: /^\/structure\/check$/, affects: () => [] },
  { match: /^\/structure$/, affects: (n) => [keys.structure(n)] },
  // A definition change re-labels or hides values on every listed document,
  // and a time-in-status field changes what the listing computes.
  { match: /^\/fields/, affects: (n) => [keys.fields(n), keys.nodes(n)] },
  { match: /^\/edges/, affects: (n) => [keys.edges(n), keys.graph(n)] },
  { match: /^\/edge-types/, affects: (n) => [keys.edgeTypes(n), keys.edges(n)] },
  { match: /^\/env/, affects: (n) => [keys.env(n)] },
  { match: /^\/hooks/, affects: (n) => [[...keys.nest(n), "hooks"]] },
  { match: /^\/schedules/, affects: (n) => [keys.schedules(n)] },
  { match: /^\/connectors/, affects: (n) => [keys.connectors(n)] },
  {
    match: /^\/external-edits/,
    affects: (n) => [keys.nestStream(n), keys.nodes(n)],
  },
  {
    match: /^\/deletion-requests/,
    affects: (n) => [
      [...keys.nest(n), "deletion-requests"],
      keys.nodes(n),
      keys.nestListAll(),
      keys.me,
    ],
  },
  {
    match: /^\/(delete-folder|folders\/move|request-deletion)/,
    affects: (n) => [keys.nodes(n), keys.nestListAll()],
  },
  // Archiving or restoring moves the nest between the two lists and takes its
  // pending reviews, deletion flags and drafts out of (or back into) the work
  // inbox with it — /me/work and /me/drafts are scoped to visible nests. Its
  // documents also leave the cross-nest search.
  {
    match: /^\/(archive|restore)/,
    affects: (n) => [keys.nest(n), keys.nestListAll(), keys.me, keys.search],
  },
  // Pinning reorders the dashboard grid and the palette's nest rows, both of
  // which read `pinned` off the cached nest list. Nothing inside the nest
  // changes, so this deliberately does NOT drop keys.nest(n).
  // Document pins (CU-wdqcq02crw) — BEFORE the nest-pin rule below, whose
  // `/pin` is a prefix of `/pins`.
  { match: /^\/pins(?:\/|$)/, affects: (n) => [keys.docPins(n), keys.homeApps()] },
  // A board renamed, made private or deleted changes its pin tile (PO-1634).
  { match: /^\/boards\/[^/]+$/, affects: (n) => [keys.docPins(n), keys.homeApps()] },
  { match: /^\/pin/, affects: () => [keys.nestList()] },
];

/**
 * A reviewer clears a queue one decision at a time, and every decision drops
 * the same five groups of reads: the document listings, the review queue,
 * external edits, the feed and My Work. Five quick approvals refetched all of
 * them five times inside a few seconds, which is a lot of requests for the
 * server to answer and an easy way to trip a request-rate limit.
 *
 * Verdicts now share a refetch. The first one after a quiet spell drops its
 * keys at once, exactly as before, so a single approval still updates the
 * screen straight away. Any that follow inside the window are folded together
 * and dropped once when it ends.
 */
export const VERDICT_REFETCH_WINDOW_MS = 2500;
const VERDICT_PATH = /^\/(?:nodes\/.+\/(?:approve(?:-with-edits)?|reject)|review-queue\/bulk)(?:\/|$)/;
const queuedVerdictDrops = new Map<
  string,
  { qc: QueryClient; queryKey: readonly unknown[] }
>();
let verdictTimer: ReturnType<typeof setTimeout> | null = null;
let lastVerdictDropAt = 0;

function runVerdictDrops(): void {
  verdictTimer = null;
  lastVerdictDropAt = Date.now();
  const batch = [...queuedVerdictDrops.values()];
  queuedVerdictDrops.clear();
  for (const { qc, queryKey } of batch) void qc.invalidateQueries({ queryKey });
}

function dropForVerdict(
  qc: QueryClient,
  queryKeys: ReadonlyArray<readonly unknown[]>,
): void {
  const sinceLast = Date.now() - lastVerdictDropAt;
  if (!verdictTimer && sinceLast >= VERDICT_REFETCH_WINDOW_MS) {
    lastVerdictDropAt = Date.now();
    for (const queryKey of queryKeys) void qc.invalidateQueries({ queryKey });
    return;
  }
  for (const queryKey of queryKeys) {
    queuedVerdictDrops.set(JSON.stringify(queryKey), { qc, queryKey });
  }
  if (!verdictTimer) {
    verdictTimer = setTimeout(
      runVerdictDrops,
      Math.max(0, VERDICT_REFETCH_WINDOW_MS - sinceLast),
    );
  }
}

/** Test hook: forget any queued verdict drops and start a fresh window. */
export function resetVerdictDrops(): void {
  if (verdictTimer) clearTimeout(verdictTimer);
  verdictTimer = null;
  queuedVerdictDrops.clear();
  lastVerdictDropAt = 0;
}

/**
 * Which cached reads a mutation to `path` could have changed.
 *
 * Derived from the request path rather than registered per endpoint, so a new
 * write is covered the day it is added instead of the day someone remembers it.
 * Where the path is not recognised it errs broad: over-invalidating costs one
 * refetch, while missing an entry leaves the user looking at a value the server
 * no longer holds.
 */
export function invalidateForPath(qc: QueryClient, path: string): void {
  const drop = (queryKey: readonly unknown[]) =>
    void qc.invalidateQueries({ queryKey });

  const nest = path.match(/^\/nests\/([^/?]+)/)?.[1];
  if (nest && nest !== "import" && nest !== "unsynced") {
    const rest = path.slice(`/nests/${nest}`.length).split("?")[0];
    for (const scope of NEST_WRITE_SCOPES) {
      const m = rest.match(scope.match);
      if (!m) continue;
      const affected = scope.affects(nest, m);
      if (VERDICT_PATH.test(rest)) dropForVerdict(qc, affected);
      else for (const key of affected) drop(key);
      return;
    }
    // Unrecognised write (including PATCH/DELETE of the nest itself): assume
    // it touched everything under this nest.
    drop(keys.nest(nest));
    drop(keys.nestListAll());
    return;
  }
  if (path.startsWith("/nests")) {
    // Create, import, or sync-a-folder — the list itself, and the candidate
    // folders that a sync consumes.
    drop(keys.nestListAll());
    drop(keys.unsynced());
    return;
  }
  if (path.startsWith("/teams")) {
    drop(keys.teams);
    // Membership changes move people in and out of nest-level grants.
    drop(keys.nests);
    return;
  }
  if (path.startsWith("/admin")) {
    drop(keys.admin);
    drop(keys.auth);
    // Settings can widen the people directory (PEOPLE_SUGGEST_ALL_USERS),
    // which feeds the add-a-person suggestions and every nest's @ roster.
    drop(keys.people);
    drop(keys.nests);
    return;
  }
  if (path.startsWith("/auth")) {
    drop(keys.auth);
    return;
  }
  if (path.startsWith("/license")) {
    drop(keys.license);
    return;
  }
  // The "I'm here" beacon changes no cached read (PO-2078).
  if (path === "/me/seen") return;
  // Nor do the email settings: no cached read holds them (po-1998).
  if (path === "/me/email-settings") return;
  if (path.startsWith("/me")) {
    drop(keys.me);
  }
}

// ── Channel nodes and the document surfaces (PO-1189) ────────────────────
// A channel is a node, so every document listing returns it. While channels
// are on, a person on the nest meets a channel on the Channels page; the
// listing reads below (one folder level, the nest's metadata, the census, the
// overview, the graph, search) leave channel nodes out for them. `reads.nodes`
// (the full listing with bodies) is deliberately untouched: wikilink
// resolution reads it, and a link to a channel must still resolve.

/** The client the app runs on (set by connectReadCache); null in bare tests. */
let activeClient: QueryClient | null = null;
/** /health experimental.agent_stream, as last told by the auth context. */
let channelsOn = false;

/** Channels were switched on or off. Listings cached under the other setting
 *  are dropped, so documents and channels do not show in both places. */
export function setChannelsOn(on: boolean): void {
  if (on === channelsOn) return;
  channelsOn = on;
  void activeClient?.invalidateQueries({ queryKey: keys.nests });
  // Cross-nest search sits outside keys.nests.
  void activeClient?.invalidateQueries({ queryKey: keys.search });
}

/**
 * Are this nest's channel nodes kept out of its document surfaces for the
 * caller? Only while channels are on and the caller is a person added to the
 * nest: someone who holds just a share on a channel node has no Channels page
 * and reads the node as the document it is.
 */
/**
 * Does the caller reach this nest only through a share or a document/tag
 * steward row (GET /nests/:id `grant_only`)? Nest-wide reads (census, roster,
 * external edits, pending pushes) 404 for them, so those reads skip the call.
 * Never starts a request: it uses the cached nest meta, or joins a meta read
 * already in flight (NestView starts one before these reads). No meta → false.
 */
export async function isGrantOnly(nestId: string): Promise<boolean> {
  if (!activeClient) return false;
  const opts = reads.nest(nestId);
  const state = activeClient.getQueryState(opts.queryKey);
  if (state?.data === undefined && state?.fetchStatus !== "fetching") return false;
  try {
    return ((await activeClient.ensureQueryData(opts)) as { grant_only?: boolean }).grant_only === true;
  } catch {
    return false;
  }
}

export async function hidesChannelDocs(nestId: string): Promise<boolean> {
  if (!channelsOn || !activeClient) return false;
  try {
    return (await activeClient.fetchQuery(reads.nest(nestId))).member === true;
  } catch {
    return false;
  }
}

/** The nest's channel nodes when they are being hidden, else none. */
async function hiddenChannelDocs(nestId: string): Promise<any[]> {
  if (!(await hidesChannelDocs(nestId)) || !activeClient) return [];
  try {
    return (await activeClient.fetchQuery(reads.channelDocs(nestId))).nodes;
  } catch {
    return [];
  }
}

/**
 * The channel to open when this node is addressed as a document (from search,
 * a wikilink, a card), or null when it should open as the document it is.
 */
export async function channelForDocument(nestId: string, nodeId: string): Promise<string | null> {
  if (!channelNameOfDoc(nodeId)) return null;
  const member = await hidesChannelDocs(nestId);
  if (!member) return null;
  const isChannel = (await hiddenChannelDocs(nestId)).some((d) => d.id === nodeId);
  return channelRedirectTarget(nodeId, { streamOn: channelsOn, member, isChannel });
}

/** A `{ count, nodes }` listing as the document surfaces should show it. */
export async function asDocumentListing<T extends { nodes: any[]; count?: number }>(nestId: string, listing: T): Promise<T> {
  if (!listing.nodes.some(isChannelDoc)) return listing;
  return (await hidesChannelDocs(nestId)) ? withoutChannelDocs(listing) : listing;
}

/** GET /graph as the Graph view should show it. */
export async function asDocumentGraph<G extends Parameters<typeof withoutChannelsInGraph>[0]>(nestId: string, graph: G): Promise<G> {
  return (await hidesChannelDocs(nestId)) ? withoutChannelsInGraph(graph) : graph;
}

/** A tag count map as sorted names without the `#`. */
const tagNamesOf = (tags: Record<string, number> = {}): string[] =>
  Object.keys(tags)
    .map((t) => t.replace(/^#+/, ""))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));

/** How many documents "Recently edited" shows. */
const RECENT_SHOWN = 5;

/**
 * The census without the nest's channel nodes. The server sends the newest
 * documents next to any newer channels, so the list is full once they are out.
 */
async function asDocumentCensus(nestId: string, res: { census: api.NestCensus }): Promise<{ census: api.NestCensus }> {
  const census = withoutChannelsInCensus(res.census, await hiddenChannelDocs(nestId));
  return { ...res, census: { ...census, recent: census.recent.slice(0, RECENT_SHOWN) } };
}

/** Cross-nest search hits without the channel nodes of nests the caller is on. */
async function asDocumentHits<R extends { nodes: api.GlobalSearchHit[]; count: number }>(res: R): Promise<R> {
  const suspects = res.nodes.filter(isChannelDoc);
  if (suspects.length === 0) return res;
  const hidden = new Map<string, boolean>();
  for (const nestId of new Set(suspects.map((n) => n.nest_id))) hidden.set(nestId, await hidesChannelDocs(nestId));
  const nodes = res.nodes.filter((n) => !(isChannelDoc(n) && hidden.get(n.nest_id)));
  return { ...res, nodes, count: Math.max(0, res.count - (res.nodes.length - nodes.length)) };
}

/**
 * Point the api module's invalidation hooks at this client, so every mutation
 * invalidates the reads it affects without any call site knowing this layer
 * exists. Called by the app shell at startup, and by tests that need the same
 * wiring without mounting React.
 */
export function connectReadCache(qc: QueryClient): void {
  activeClient = qc;
  api.registerReadCache({
    // Identity change: remove outright rather than mark stale. Permission
    // filtering means the previous user's response is not merely old, it is
    // theirs — it must never paint, not even for the moment before a
    // background refetch would replace it.
    clear: () => qc.clear(),
    invalidatePath: (path) => invalidateForPath(qc, path),
  });
}

/**
 * One definition per read, shared by both ways of consuming it.
 *
 * A screen that renders a single list uses the `use*` hook and re-renders when
 * a background refresh changes the data. A screen that fans out many reads at
 * once — NestView loads nine in one `Promise.all`, each with its own error
 * fallback — passes the same options object to `queryClient.fetchQuery` and
 * keeps its structure. Both hit the same cache, keys and invalidation; only the
 * subscription differs.
 *
 * Deliberately absent: search (results must match the query exactly), exports
 * and artifact HTML (not JSON reads), device-auth polling, run state, and the
 * admin-status probe — caching the identity check is the one thing a
 * per-identity cache must never do.
 */
export const reads = {
  // ── Nest-scoped ────────────────────────────────────────────────────────
  nestList: (archived = false) =>
    queryOptions({
      queryKey: keys.nestList(archived),
      queryFn: () => api.listNests({ archived }),
      staleTime: STALE.reference,
    }),
  unsynced: () =>
    queryOptions({
      queryKey: keys.unsynced(),
      queryFn: () => api.listUnsyncedFolders(),
      staleTime: STALE.listing,
    }),
  nest: (nestId: string) =>
    queryOptions({
      queryKey: keys.nest(nestId),
      queryFn: () => api.getNest(nestId),
      staleTime: STALE.reference,
    }),
  instructions: (nestId: string) =>
    queryOptions({
      queryKey: keys.instructions(nestId),
      queryFn: () => api.getInstructions(nestId),
      staleTime: STALE.reference,
    }),
  instructionsRevisions: (nestId: string) =>
    queryOptions({
      queryKey: keys.instructionsRevisions(nestId),
      queryFn: () => api.listInstructionsRevisions(nestId),
      staleTime: STALE.reference,
    }),
  settings: (nestId: string) =>
    queryOptions({
      queryKey: keys.settings(nestId),
      queryFn: () => api.getNestSettings(nestId),
      staleTime: STALE.reference,
    }),
  // The nest's Setup page in one read (PO-1635).
  setup: (nestId: string) =>
    queryOptions({
      queryKey: keys.setup(nestId),
      queryFn: () => api.getNestSetup(nestId),
      staleTime: STALE.reference,
    }),
  nodes: (nestId: string) =>
    queryOptions({
      queryKey: keys.nodes(nestId),
      queryFn: () => api.listNodes(nestId),
      staleTime: STALE.listing,
    }),
  documentNodes: (nestId: string) =>
    queryOptions({
      queryKey: keys.documentNodes(nestId),
      queryFn: async () => asDocumentListing(nestId, await api.listNodes(nestId)),
      staleTime: STALE.listing,
    }),
  folderNodes: (nestId: string, folder: string) =>
    queryOptions({
      queryKey: keys.folderNodes(nestId, folder),
      queryFn: async () => asDocumentListing(nestId, await api.listFolderNodes(nestId, folder)),
      staleTime: STALE.listing,
    }),
  // One folder level as the sidebar tree draws it on a document page: the short
  // list (po-1998). Starts from the nest page's full rows when they are loaded;
  // rows that are old, or that a write made out of date, are read again.
  folderTitles: (nestId: string, folder: string) => {
    const loaded = () => activeClient?.getQueryState<{ count: number; nodes: any[] }>(keys.folderNodes(nestId, folder));
    return queryOptions({
      queryKey: keys.folderTitles(nestId, folder),
      queryFn: async () => asDocumentListing(nestId, await api.listFolderTitles(nestId, folder)),
      staleTime: STALE.listing,
      initialData: () => loaded()?.data,
      initialDataUpdatedAt: () => (loaded()?.isInvalidated ? 0 : loaded()?.dataUpdatedAt),
    });
  },
  // Nest-wide, body-free listing (DB index, no vault crawl) — for a dimension
  // board that buckets every node by tag/folder/status and never reads a body.
  nodesMeta: (nestId: string, approvedOnly = false) =>
    queryOptions({
      queryKey: keys.nodesMeta(nestId, approvedOnly),
      queryFn: async () => asDocumentListing(nestId, await api.listNodesMeta(nestId, approvedOnly)),
      staleTime: STALE.listing,
    }),
  // Just the View nodes, for the sidebar. Not reads.nodes: that is a whole-nest
  // fetch and the tree loads lazily per folder.
  viewNodes: (nestId: string) =>
    queryOptions({
      queryKey: keys.viewNodes(nestId),
      queryFn: () => api.listViewNodes(nestId),
      staleTime: STALE.listing,
    }),
  // The nest's channel nodes, read raw from their folder (see channel-docs.ts).
  channelDocs: (nestId: string) =>
    queryOptions({
      queryKey: keys.channelDocs(nestId),
      // Conversation nodes (C2) too: a member's dms are not documents either.
      queryFn: async () => {
        const [channels, conversations] = await Promise.all([
          api.listFolderNodes(nestId, "channels"),
          api.listFolderNodes(nestId, "conversations").catch(() => ({ nodes: [] as any[] })),
        ]);
        return { nodes: [...channels.nodes, ...conversations.nodes].filter(isChannelDoc) };
      },
      staleTime: STALE.listing,
    }),
  census: (nestId: string) =>
    queryOptions({
      queryKey: keys.census(nestId),
      // null for a grant-only caller: the census is the WHOLE nest's shape.
      // `tagNames` is every tag in use, for the tag pickers. It is taken before
      // the channels are left out, so a tag only a channel carries is offered.
      queryFn: async (): Promise<{ census: api.NestCensus | null; tagNames: string[] }> => {
        if (await isGrantOnly(nestId)) return { census: null, tagNames: [] };
        const res = await api.getNestCensus(nestId);
        return { ...(await asDocumentCensus(nestId, res)), tagNames: tagNamesOf(res.census?.tags) };
      },
      staleTime: STALE.listing,
    }),
  stewards: (nestId: string) =>
    queryOptions({
      queryKey: keys.stewards(nestId),
      queryFn: () => api.listStewards(nestId),
      staleTime: STALE.reference,
    }),
  collaborators: (nestId: string) =>
    queryOptions({
      queryKey: keys.collaborators(nestId),
      queryFn: () => api.listCollaborators(nestId),
      staleTime: STALE.reference,
    }),
  homePeople: () =>
    queryOptions({
      queryKey: keys.homePeople(),
      queryFn: () => api.listHomePeople(),
      staleTime: STALE.reference,
    }),
  mentionable: (nestId: string) =>
    queryOptions({
      queryKey: keys.mentionable(nestId),
      queryFn: async () =>
        (await isGrantOnly(nestId)) ? { people: [] } : api.listMentionablePeople(nestId),
      staleTime: STALE.reference,
    }),
  // The channel list, archived ones included (the page splits them). This is
  // the refresh read (PO-1189): re-read on an interval while the tab is
  // visible and at once when it comes back, never in a hidden tab. Everything
  // else on the Channels page hangs off a change in this answer.
  channelList: (nestId: string) =>
    queryOptions({
      queryKey: keys.channelList(nestId),
      queryFn: () => api.listChannels(nestId, { archived: true }),
      staleTime: STALE.content,
      // A 403/404 is an answer (removed from the nest, channels switched off):
      // asking again every few seconds cannot change it. Retry asks once more.
      refetchInterval: (query: { state: { error: unknown } }) =>
        channelPollInterval((query.state.error as api.ApiError | null)?.status),
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: "always",
    }),
  agentHandles: (nestId: string) =>
    queryOptions({
      queryKey: keys.agentHandles(nestId),
      queryFn: () => api.listAgentHandles(nestId),
      staleTime: STALE.reference,
    }),
  agentWebhooks: (nestId: string) =>
    queryOptions({
      queryKey: keys.agentWebhooks(nestId),
      queryFn: () => api.listAgentWebhooks(nestId),
      staleTime: STALE.listing,
    }),
  peopleSuggest: (q: string) =>
    queryOptions({
      queryKey: keys.peopleSuggest(q),
      queryFn: () => api.suggestPeople(q),
      staleTime: STALE.reference,
    }),
  /** The chat @ picker's directory people (po-1801). */
  mentionDirectory: (q: string) =>
    queryOptions({
      queryKey: [...keys.peopleSuggest(q), "mention"],
      queryFn: () => api.suggestPeople(q, true),
      staleTime: STALE.reference,
    }),
  homeApps: () =>
    queryOptions({
      queryKey: keys.homeApps(),
      queryFn: () => api.getHomeApps(),
      staleTime: STALE.reference,
    }),
  docPins: (nestId: string) =>
    queryOptions({
      queryKey: keys.docPins(nestId),
      queryFn: () => api.getDocPins(nestId),
      staleTime: STALE.reference,
    }),
  fields: (nestId: string) =>
    queryOptions({
      queryKey: keys.fields(nestId),
      queryFn: () => api.listFields(nestId),
      staleTime: STALE.reference,
    }),
  definitions: (nestId: string) =>
    queryOptions({
      queryKey: keys.definitions(nestId),
      queryFn: () => api.listDefinitions(nestId),
      staleTime: STALE.reference,
    }),
  structure: (nestId: string, opts: { folder?: string; report?: boolean } = {}) =>
    queryOptions({
      queryKey: [...keys.structure(nestId), opts.folder ?? "", opts.report ? "report" : ""] as const,
      queryFn: () => api.getStructure(nestId, opts),
      staleTime: STALE.reference,
    }),
  commentCounts: (nestId: string) =>
    queryOptions({
      queryKey: keys.commentCounts(nestId),
      queryFn: () => api.getCommentCounts(nestId),
      staleTime: STALE.listing,
    }),
  overview: (nestId: string) =>
    queryOptions({
      queryKey: keys.overview(nestId),
      queryFn: async () => {
        const overview = await api.getOverview(nestId);
        return (await hidesChannelDocs(nestId)) ? withoutChannelsInOverview(overview) : overview;
      },
      staleTime: STALE.listing,
    }),
  /**
   * Cross-nest search. The server fans out over every visible nest, so a cold
   * query is the most expensive read in the app — caching it means retyping a
   * term (or reopening the palette on it) paints from memory, and the two
   * requests a fast typist fires for the same string collapse into one.
   * `listing` matches the server's own discovery TTL, so both go stale on the
   * same clock rather than the client holding results the server has moved past.
   */
  globalSearch: (query: string, limit: number) =>
    queryOptions({
      queryKey: keys.globalSearch(query, limit),
      queryFn: async () => asDocumentHits(await api.searchAllNests(query, limit)),
      staleTime: STALE.listing,
    }),
  graph: (nestId: string) =>
    queryOptions({
      queryKey: keys.graph(nestId),
      queryFn: async () => asDocumentGraph(nestId, await api.getNestGraph(nestId)),
      staleTime: STALE.listing,
    }),
  edgeTypes: (nestId: string) =>
    queryOptions({
      queryKey: keys.edgeTypes(nestId),
      queryFn: () => api.listEdgeTypes(nestId),
      staleTime: STALE.reference,
    }),
  edges: (nestId: string) =>
    queryOptions({
      queryKey: keys.edges(nestId),
      queryFn: () => api.listEdges(nestId),
      staleTime: STALE.listing,
    }),
  schedules: (nestId: string) =>
    queryOptions({
      queryKey: keys.schedules(nestId),
      queryFn: () => api.listSchedules(nestId),
      staleTime: STALE.reference,
    }),
  env: (nestId: string) =>
    queryOptions({
      queryKey: keys.env(nestId),
      queryFn: () => api.listEnv(nestId),
      staleTime: STALE.reference,
    }),
  connectors: (nestId: string) =>
    queryOptions({
      queryKey: keys.connectors(nestId),
      queryFn: () => api.listConnectors(nestId),
      staleTime: STALE.reference,
    }),
  nestTeams: (nestId: string) =>
    queryOptions({
      queryKey: keys.nestTeams(nestId),
      queryFn: () => api.listNestTeams(nestId),
      staleTime: STALE.reference,
    }),
  hooks: (nestId: string, agent?: string) =>
    queryOptions({
      queryKey: keys.hooks(nestId, agent),
      queryFn: () => api.listHooks(nestId, agent),
      staleTime: STALE.reference,
    }),
  // Read in pages: what is pending and what changed each have their own
  // place (lib/nest-stream-pages).
  nestStream: (nestId: string, filter: string) =>
    infiniteQueryOptions({
      queryKey: keys.nestStreamPage(nestId, filter),
      queryFn: ({ pageParam }) => api.getNestStream(nestId, filter, pageParam),
      initialPageParam: FIRST_STREAM_CURSOR,
      getNextPageParam: (last, _all, sent) => nextStreamCursor(last, sent),
      staleTime: STALE.governance,
      // Its review rows move on the same signal as My Work (lib/work-events.ts).
      // The timer is for "what changed": someone else's edit sends nobody a signal.
      refetchInterval: LIVE_QUEUE_MS,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: "always",
    }),
  nestDecisionCount: (nestId: string) =>
    queryOptions({
      queryKey: keys.nestDecisionCount(nestId),
      queryFn: async () => ((await isGrantOnly(nestId)) ? { needs_decision: 0 } : api.countNestDecisions(nestId)),
      staleTime: STALE.governance,
      // No timer of its own: lib/work-events.ts re-reads it with My Work, so
      // the badge here, Home and My Work move together (#767 W-2).
    }),
  /** With `nodeId`: that one document's request (a pane showing one change). */
  reviewQueue: (nestId: string, status = "pending", nodeId?: string) =>
    queryOptions({
      queryKey: keys.reviewQueue(nestId, status, nodeId),
      queryFn: () => api.getReviewQueue(nestId, status, nodeId),
      staleTime: STALE.governance,
      // Someone else deciding, withdrawing or filing changes this list with no
      // action here: lib/work-events.ts re-reads it on the same signal as My
      // Work (#767 W-1, a withdrawn change's pane loses Publish at once), and
      // on focus.
      refetchOnWindowFocus: "always",
    }),
  deletionRequests: (nestId: string, status = "pending") =>
    queryOptions({
      queryKey: keys.deletionRequests(nestId, status),
      queryFn: () => api.getDeletionRequests(nestId, status),
      staleTime: STALE.governance,
    }),
  feed: (
    nestId: string,
    filter: api.FeedFilter = "all",
    limit = 50,
    offset = 0,
  ) =>
    queryOptions({
      queryKey: keys.feed(nestId, filter, limit, offset),
      queryFn: () => api.getNestFeed(nestId, filter, limit, offset),
      staleTime: STALE.governance,
    }),

  // ── Document-scoped ────────────────────────────────────────────────────
  node: (nestId: string, nodeId: string) =>
    queryOptions({
      queryKey: keys.node(nestId, nodeId),
      queryFn: () => api.getNode(nestId, nodeId),
      staleTime: STALE.content,
      // Bodies are the heaviest thing cached, and a document the user has
      // navigated away from is rarely the next one they open. Let them go early.
      gcTime: 60_000,
    }),
  nodeVersions: (nestId: string, nodeId: string) =>
    queryOptions({
      queryKey: keys.nodeVersions(nestId, nodeId),
      queryFn: () => api.getNodeVersions(nestId, nodeId),
      staleTime: STALE.listing,
    }),
  nodeReviews: (nestId: string, nodeId: string) =>
    queryOptions({
      queryKey: keys.nodeReviews(nestId, nodeId),
      queryFn: () => api.getNodeReviews(nestId, nodeId),
      staleTime: STALE.governance,
    }),
  nodeStewards: (nestId: string, nodeId: string) =>
    queryOptions({
      queryKey: keys.nodeStewards(nestId, nodeId),
      queryFn: () => api.getNodeStewards(nestId, nodeId),
      staleTime: STALE.reference,
    }),
  nodeApprovers: (nestId: string, nodeId: string) =>
    queryOptions({
      queryKey: keys.nodeApprovers(nestId, nodeId),
      queryFn: () => api.getNodeApprovers(nestId, nodeId),
      staleTime: STALE.governance,
    }),
  nodeWatchers: (nestId: string, nodeId: string) =>
    queryOptions({
      queryKey: keys.nodeWatchers(nestId, nodeId),
      queryFn: () => api.listNodeWatchers(nestId, nodeId),
      staleTime: STALE.reference,
    }),
  nodeRelations: (nestId: string, nodeId: string) =>
    queryOptions({
      queryKey: keys.nodeRelations(nestId, nodeId),
      queryFn: () => api.listRelations(nestId, nodeId),
      staleTime: STALE.listing,
      // A blocker closed in another tab: the open task's Blocked badge updates on return (po-1799).
      refetchOnWindowFocus: "always",
    }),
  nodeAnnotations: (nestId: string, nodeId: string) =>
    queryOptions({
      queryKey: keys.nodeAnnotations(nestId, nodeId),
      queryFn: () => api.listAnnotations(nestId, nodeId),
      staleTime: STALE.governance,
    }),
  nodePendingEdit: (nestId: string, nodeId: string) =>
    queryOptions({
      queryKey: keys.nodePendingEdit(nestId, nodeId),
      queryFn: () => api.getNodePendingExternalEdit(nestId, nodeId),
      staleTime: STALE.governance,
    }),
  nodeActivity: (nestId: string, nodeId: string, limit = 100) =>
    queryOptions({
      queryKey: keys.nodeActivity(nestId, nodeId, limit),
      queryFn: () => api.getNodeActivity(nestId, nodeId, limit),
      staleTime: STALE.governance,
    }),

  // ── Server-wide ────────────────────────────────────────────────────────
  health: () =>
    queryOptions({
      queryKey: keys.health,
      queryFn: () => api.getHealth(),
      staleTime: STALE.reference,
    }),
  adminSettings: () =>
    queryOptions({
      queryKey: keys.adminSettings(),
      queryFn: () => api.getAdminSettings(),
      staleTime: STALE.reference,
    }),
  updateStatus: () =>
    queryOptions({
      queryKey: keys.updateStatus(),
      queryFn: () => api.getUpdateStatus(),
      staleTime: STALE.reference,
    }),
  superAdmins: () =>
    queryOptions({
      queryKey: keys.superAdmins(),
      queryFn: () => api.listSuperAdmins(),
      staleTime: STALE.reference,
    }),
  communitySites: () =>
    queryOptions({
      queryKey: keys.communitySites(),
      queryFn: () => api.listCommunitySites(),
      staleTime: STALE.reference,
    }),
  teammates: () =>
    queryOptions({
      queryKey: keys.teammates(),
      queryFn: () => api.listTeammates(),
      staleTime: STALE.reference,
    }),
  apiKeys: () =>
    queryOptions({
      queryKey: keys.apiKeys(),
      queryFn: () => api.listApiKeys(),
      staleTime: STALE.reference,
    }),
  connectedApps: () =>
    queryOptions({
      queryKey: keys.connectedApps(),
      queryFn: () => api.listConnectedApps(),
      staleTime: STALE.reference,
    }),
  licenseStatus: () =>
    queryOptions({
      queryKey: keys.licenseStatus(),
      queryFn: () => api.getLicenseStatus(),
      staleTime: STALE.reference,
    }),
  teamList: () =>
    queryOptions({
      queryKey: keys.teamList(),
      queryFn: () => api.listTeams(),
      staleTime: STALE.reference,
    }),
  team: (teamId: string) =>
    queryOptions({
      queryKey: keys.team(teamId),
      queryFn: () => api.getTeam(teamId),
      staleTime: STALE.reference,
    }),
  promptowlTeams: () =>
    queryOptions({
      queryKey: keys.promptowlTeams(),
      queryFn: () => api.listPromptowlTeams(),
      staleTime: STALE.reference,
    }),
  conversations: (nestId: string) =>
    queryOptions({
      queryKey: keys.conversations(nestId),
      queryFn: () => api.listConversations(nestId),
      staleTime: 0,
    }),
  containerMembers: (nestId: string, key: string, fetcher: () => Promise<api.ContainerMembers>) =>
    queryOptions({
      queryKey: keys.containerMembers(nestId, key),
      queryFn: fetcher,
      staleTime: 30_000,
    }),
  presence: (nestId: string) =>
    queryOptions({
      queryKey: keys.presence(nestId),
      queryFn: () => api.getPresence(nestId),
      staleTime: 30_000,
    }),
  chatPreferences: () =>
    queryOptions({
      queryKey: keys.chatPreferences(),
      queryFn: () => api.getChatPreferences(),
      staleTime: 60_000,
    }),
  myAgents: () =>
    queryOptions({ queryKey: keys.myAgents(), queryFn: () => api.getMyAgents(), staleTime: 15_000, retry: false }),
  /** One nest's agent work, for the live lines in a channel (Agents room, PO-1655). */
  nestAgentWork: (nestId: string) =>
    queryOptions({ queryKey: [...keys.myAgents(), "nest", nestId] as const, queryFn: () => api.getMyAgents(nestId), staleTime: 2_000, retry: false }),
  chatUnread: () =>
    queryOptions({
      queryKey: keys.chatUnread(),
      // One request per signal across this browser's tabs (PO-1806).
      queryFn: () => sharedRead("chat-unread", () => api.getChatUnread()),
      staleTime: 10_000,
    }),
  chatSettings: (nestId: string) =>
    queryOptions({
      queryKey: keys.chatSettings(nestId),
      queryFn: () => api.getChatSettings(nestId),
      staleTime: 0,
    }),
  channelPins: (nestId: string, name: string) =>
    queryOptions({
      queryKey: keys.channelPins(nestId, name),
      queryFn: () => api.listChannelPins(nestId, name),
      staleTime: 0,
    }),
  mySaved: () =>
    queryOptions({
      queryKey: keys.mySaved(),
      queryFn: () => api.listSavedMessages({ limit: 50 }),
      staleTime: 0,
    }),
  chatSearch: (nestId: string | null, q: string, channel: string | null) =>
    queryOptions({
      queryKey: keys.chatSearch(nestId, q, channel),
      queryFn: () => api.searchChannelMessages(nestId, { q, channel: channel ?? undefined, limit: 20 }),
      staleTime: 30_000,
    }),
  myMentions: () =>
    queryOptions({
      queryKey: keys.myMentions(),
      queryFn: () => api.getMyMentions({ limit: 50 }),
      staleTime: 0,
    }),
  homeRail: () =>
    queryOptions({
      queryKey: keys.homeRail(),
      queryFn: () => api.getHomeRail(),
      staleTime: STALE.governance,
      // Under myWorkAll: lib/work-events.ts says when to re-read it.
      refetchOnWindowFocus: "always",
    }),
  myWork: (opts?: { limit?: number; offset?: number; mentionsOffset?: number; doneTasks?: boolean }) =>
    queryOptions({
      queryKey: keys.myWork(opts?.limit, opts?.offset, opts?.mentionsOffset, opts?.doneTasks),
      // The signal: a re-read that replaces this one aborts it, server too (PO-2078).
      queryFn: ({ signal }) => api.getMyWork(opts, signal),
      staleTime: STALE.governance,
      // No timer of its own: lib/work-events.ts says when to re-read it
      // (a /me/events signal, a stream open, the one slow fallback; PO-1681).
      refetchOnWindowFocus: "always",
    }),
  readerComments: () =>
    queryOptions({
      queryKey: keys.readerComments(),
      queryFn: () => api.listPendingReaderComments(),
      staleTime: STALE.governance,
      refetchOnWindowFocus: "always",
    }),
  /** What the header ribbon, the rail badge and the preview count: one read
   *  of the totals, never the lists (PO-2078). */
  myWorkCount: () =>
    queryOptions({
      queryKey: keys.myWorkCount(),
      // The day is read at each fetch, so the 90 s re-read (lib/work-events.ts)
      // moves a tab left open past midnight onto the new day's overdue count.
      queryFn: ({ signal }) => api.getMyWorkCount(localToday(), signal),
      staleTime: STALE.governance,
      refetchOnWindowFocus: "always",
    }),
  myDrafts: (opts?: {
    limit?: number;
    offset?: number;
    q?: string;
    sort?: "updated" | "title";
  }) =>
    queryOptions({
      queryKey: keys.myDrafts(opts?.limit, opts?.offset, opts?.q, opts?.sort),
      queryFn: () => api.getMyDrafts(opts),
      staleTime: STALE.governance,
    }),
};

// ── Hooks for screens that render one read and want it to update in place ──

export const useNests = (archived = false) =>
  useQuery(reads.nestList(archived));
export const useNodes = (nestId: string | undefined) =>
  useQuery({ ...reads.nodes(nestId ?? ""), enabled: !!nestId });
export const useCollaborators = (nestId: string | undefined) =>
  useQuery({ ...reads.collaborators(nestId ?? ""), enabled: !!nestId });
// The three reads that decide what a caller may do to a document. Subscribed,
// not fetched once: a steward assignment, a collaborator change or a
// stewardship toggle already invalidates these (see invalidateForPath), and a
// screen that snapshotted them into state would keep showing the permissions
// the caller had when it mounted.
export const useNestMeta = (nestId: string | undefined) =>
  useQuery({ ...reads.nest(nestId ?? ""), enabled: !!nestId });
export const useNestSettings = (nestId: string | undefined) =>
  useQuery({ ...reads.settings(nestId ?? ""), enabled: !!nestId });
/** A nest's stages as the UI draws them: order, done tags, and each stage's
 *  name and colour (the nest's own first, the defaults after). */
export function useStages(nestId: string | undefined) {
  const s = useNestSettings(nestId).data as api.NestSettings | undefined;
  const rules = s?.task_rules;
  return {
    order: rules?.stage_order ?? [],
    doneTags: ((s as any)?.done_tags as string[] | undefined) ?? ["done"],
    label: (key: string) => stageStyle(rules, key).label || stageLabel(key),
    color: (key: string | null | undefined) => stageStyle(rules, key).color,
    /** Only the name the nest typed, for places that otherwise show the raw key. */
    customLabel: (key: string) => stageStyle(rules, key).label,
  };
}
export const useNodeStewards = (
  nestId: string | undefined,
  nodeId: string | undefined,
) =>
  useQuery({
    ...reads.nodeStewards(nestId ?? "", nodeId ?? ""),
    enabled: !!nestId && !!nodeId,
  });
export const useTeams = () => useQuery(reads.teamList());
export const useTeam = (teamId: string | undefined) =>
  useQuery({ ...reads.team(teamId ?? ""), enabled: !!teamId });
export const useAdminSettings = () => useQuery(reads.adminSettings());
export const useTeammates = () => useQuery(reads.teammates());
export const useApiKeys = (opts?: { enabled?: boolean }) =>
  useQuery({ ...reads.apiKeys(), ...opts });
export const useConnectedApps = () => useQuery(reads.connectedApps());
export const useNestTeams = (nestId: string | undefined) =>
  useQuery({ ...reads.nestTeams(nestId ?? ""), enabled: !!nestId });
export const useDefinitions = (nestId: string | undefined) =>
  useQuery({ ...reads.definitions(nestId ?? ""), enabled: !!nestId });
