/**
 * The one add-to-the-nest step (PO-1853 EX-9, friction audit F-2). Every
 * place that can name someone who is not in the nest (a channel's members, an
 * @mention, a document) offers the same thing: "Add Sal to the nest", the
 * ordinary nest share (POST /collaborators, or the level change for a
 * collaborator who only reads), with its usual billing confirm. Called from
 * MentionInviteHost, the one card those offers land in. When what they were
 * being added to is a channel, they are put in it too: one click, no trip to
 * Collaboration.
 */
import * as api from "./api";
import { channelNameOfDoc } from "./channel-docs";
import { shortName, type NamedPerson } from "./mention-invite";

export async function addToNest(input: { nestId: string; nodeId: string; level: "read" | "write"; person: NamedPerson }): Promise<string> {
  const { nestId, nodeId, level, person } = input;
  // The billing confirm names them as the card does (walk-through W-7).
  const names = api.namesOf([{ email: person.email, name: person.display_name }]);
  // A collaborator who reads gets the level change; anyone else a new share.
  const row = person.in_nest
    ? ((await api.listCollaborators(nestId)).collaborators ?? []).find(
        (c: { email?: string }) => (c.email || "").toLowerCase() === person.email.toLowerCase(),
      )
    : undefined;
  if (row?.id) await api.updateCollaborator(nestId, row.id, level, names);
  else await api.addCollaborator(nestId, { email: person.email, permission: level }, names);
  const channel = channelNameOfDoc(nodeId);
  if (channel) {
    // The nest share already put them in #general (settleGainedAccess).
    if (channel !== "general") await api.inviteChannelMember(nestId, channel, person.email);
    return `${shortName(person)} is in this nest and in #${channel}`;
  }
  return `${shortName(person)} can now ${level === "write" ? "view and edit" : "view"} this nest`;
}
