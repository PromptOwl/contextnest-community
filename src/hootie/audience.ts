/**
 * The channel-answer rule (PO-1757): an @hootie answer posted in a channel
 * draws only on what EVERY member of that channel can read.
 *
 *   - approved or published versions only (a working draft is never read);
 *   - no private channel or DM but the one asked in;
 *   - no personal instructions (instructions.ts leaves the person's layer out);
 *   - no document some member can't read: the asker's access narrowed by each
 *     member's, through the same batched `filterAccessible` every listing uses.
 *
 * Built in one place: prepareTurn() puts the audience on the turn's
 * principal, and every document the turn reads passes `narrow()` — the first
 * retrieval and each search (resolveContext), the standing documents, a nest
 * agent's own document (prepare.ts persona). Reads
 * that don't go through it are not offered in a channel turn (`allows`);
 * writes still become proposals on the asker's own card.
 *
 * When the answer would have needed something the audience can't read, the
 * channel gets `declineText` — which names nothing it found.
 */
import { filterAccessible } from "../governance/access-guard.js";
import { getApprovedVersions } from "../governance/version-service.js";
import { approvedBodyOrNull } from "../nodes/readable-body.js";
import { channelNameOf, isChannelId } from "../channels/channel-node.js";
import { isConversationId, isPrivateContainer, listPeople } from "../chat/containers.js";
import { addedToNest, listNestPeople } from "../nests/people-service.js";

/** The reads a channel turn keeps: each reaches documents only through `narrow()`. */
const AUDIENCE_READS = new Set(["context_search", "hand_off"]);

type Member = { userId: string; email: string };

export class ChannelAudience {
  /** Documents the asker could read that the audience can't: what makes a decline. */
  private withheldCount = 0;
  private approvedNow: Promise<Map<string, number>> | null = null;

  constructor(
    readonly nestId: string,
    /** The channel asked in: its own node stays readable. */
    readonly channelId: string,
    /** Everyone the answer is posted to, the asker included. */
    private readonly members: Member[],
  ) {}

  /** Who reads the channel, now: a private channel's members; a public
   *  channel's people on the nest (as listChannelMembers counts them). */
  static async of(nestId: string, channelId: string, asker: Member): Promise<ChannelAudience> {
    const people = (await isPrivateContainer(nestId, channelId))
      ? (await listPeople(nestId, channelId)).map((p) => ({ userId: p.user_id, email: p.email }))
      : [
          ...(await listNestPeople(nestId)).filter((p) => addedToNest(p) && p.userId).map((p) => ({ userId: p.userId!, email: p.email })),
          ...(await listPeople(nestId, channelId)).map((p) => ({ userId: p.user_id, email: p.email })),
        ];
    const byId = new Map([asker, ...people].map((m) => [m.userId, { userId: m.userId, email: m.email.toLowerCase() }]));
    return new ChannelAudience(nestId, channelId, [...byId.values()]);
  }

  /** The documents of `nodes` every member can read, at a version they may: the
   *  nodes come already filtered to what the asker reads. */
  async narrow<T extends { id: string; frontmatter?: { status?: unknown } }>(nodes: T[]): Promise<T[]> {
    let kept = nodes.filter((n) => n.id === this.channelId || !(isChannelId(n.id) || isConversationId(n.id)));
    if (kept.length) {
      const approved = await this.approved();
      kept = kept.filter((n) => n.id === this.channelId || approved.has(n.id) || n.frontmatter?.status === "published");
    }
    for (const m of this.members) {
      if (!kept.length) break;
      kept = await filterAccessible(this.nestId, m.userId, m.email, kept);
    }
    this.withheld(nodes.length - kept.length);
    return kept;
  }

  /** A document's text as the audience reads it: the approved version when
   *  there is one (never a draft on top of it), else the published text.
   *  Null: the approved version won't rebuild, so it isn't read. */
  async body(nodeId: string, working: string): Promise<string | null> {
    const approved = await this.approved();
    return approved.has(nodeId) ? approvedBodyOrNull(this.nestId, nodeId) : working;
  }

  /** The nest's approved versions, read once per turn. */
  private approved(): Promise<Map<string, number>> {
    return (this.approvedNow ??= getApprovedVersions(this.nestId));
  }

  /** Something was left out for the audience (a document, a channel's messages). */
  withheld(n = 1): void {
    if (n > 0) this.withheldCount += n;
  }

  /** The turn needed more than the channel can read, and found nothing it could cite. */
  declines(cited: number): boolean {
    return this.withheldCount > 0 && cited === 0;
  }

  /** A read the turn may offer: one that reaches documents only through `narrow()`;
   *  writes stay (each is a proposal on the asker's card). */
  static allows(audience: ChannelAudience | null | undefined, name: string, writes: boolean): boolean {
    return !audience || writes || AUDIENCE_READS.has(name);
  }

  /** What the channel is told instead: where to ask, and nothing about what was found. */
  declineText(): string {
    const name = channelNameOf(this.channelId);
    const where = name ? `#${name}` : "this channel";
    return `I can only answer here from what everyone in ${where} can read, and that isn't enough for this question. Ask me on Home: there I answer from everything you can open.`;
  }
}
