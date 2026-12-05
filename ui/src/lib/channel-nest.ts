/**
 * How a private channel's own nest (PO-1555) names where it belongs. The
 * channel is private, so it is never "#name": the product marks private
 * channels with a lock (follow-up 2026-12-05).
 */
export interface ChannelOf {
  channel: string | null;
  nest_name: string;
}

export function channelNestPlace(c: Pick<ChannelOf, "channel">): string {
  return c.channel ? `the ${c.channel} channel` : "a conversation";
}

export function channelNestLine(c: ChannelOf): string {
  return `Private nest of ${channelNestPlace(c)} in ${c.nest_name}`;
}
