/**
 * Chat REST Helpers
 *
 * Preconditions for the chat suites — a nest with its chat on, a second
 * person added to it, channels (public, private, archived), posts and
 * replies — are arranged through the REST API, as each signed-in role.
 *
 * Extends CollaboratorsApi, so nest creation, sharing and cleanup are the same
 * helpers: every nest created here is in the entity registry and is deleted
 * after the suite (`deleteCreatedNests()`), and the teardown or the next run's
 * orphan sweeper catches anything left behind.
 *
 * Routes (API.md, src/channels/routes.ts, src/chat/routes.ts):
 *   GET  /nests/:id                                      → { chat }
 *   POST /nests/:id/channels                             { name, private? }
 *   POST /nests/:id/channels/:name/archive               { archived? }
 *   GET  /nests/:id/channels/:name[?thread=]             timeline / thread
 *   POST /nests/:id/nodes/:node/annotations              { body } → { thread, comment_id }
 *   POST /nests/:id/nodes/:node/annotations/:t/comments  { body } → { comment_id }
 *   POST /nests/:id/conversations                        { members } → { conversation }
 *   GET  /me/chat/unread                                 → { nests } (kept by the server for 30 s)
 */

import CollaboratorsApi from './collaborators_api.js';

const channelNode = (name) => `nodes/channels/${name}`;
const enc = encodeURIComponent;

class ChatApi extends CollaboratorsApi {
  /** Is team chat on for this nest on the server under test? */
  async chatOn(nestId) {
    const nest = await this.request('GET', `/nests/${nestId}`);
    if (!nest.ok || nest.data?.chat !== true) return false;
    return (await this.request('GET', `/nests/${nestId}/channels`)).ok;
  }

  /** Create a channel; one that already exists (a new nest's #general) is fine. */
  async ensureChannel(nestId, name, extra = {}) {
    const r = await this.request('POST', `/nests/${nestId}/channels`, { name, ...extra });
    if (!r.ok && r.status !== 409) throw new Error(`POST channel #${name} → HTTP ${r.status}${r.data?.error ? ` (${r.data.error})` : ''}`);
    return r;
  }

  async archiveChannel(nestId, name, archived = true) {
    return this.expectOk('POST', `/nests/${nestId}/channels/${enc(name)}/archive`, { archived });
  }

  /** Open a post in a container node (a channel or a conversation) → { id, message_id }. */
  async postIn(nestId, node, body) {
    const data = await this.expectOk('POST', `/nests/${nestId}/nodes/${enc(node)}/annotations`, { body });
    return { id: data.thread.id, message_id: data.comment_id };
  }

  /** Open a post in a channel by name. */
  async post(nestId, channel, body) {
    return this.postIn(nestId, channelNode(channel), body);
  }

  /** Reply in a container's thread → the reply's id. */
  async replyIn(nestId, node, threadId, body) {
    const data = await this.expectOk('POST', `/nests/${nestId}/nodes/${enc(node)}/annotations/${threadId}/comments`, { body });
    return data.comment_id;
  }

  async reply(nestId, channel, threadId, body) {
    return this.replyIn(nestId, channelNode(channel), threadId, body);
  }

  async timeline(nestId, channel) {
    return this.expectOk('GET', `/nests/${nestId}/channels/${enc(channel)}`);
  }

  async thread(nestId, channel, threadId) {
    return (await this.expectOk('GET', `/nests/${nestId}/channels/${enc(channel)}?thread=${enc(threadId)}`)).thread;
  }

  /** Start (or find) a dm / group with these people → its node id. */
  async conversation(nestId, members) {
    return (await this.expectOk('POST', `/nests/${nestId}/conversations`, { members })).conversation.id;
  }

  /**
   * The ids of the nests that Chat across nests lists for this person. For
   * polling: suites that run side by side share an account and its read limit,
   * so a 429 is "not known yet" ([]), and any other refusal is an error.
   */
  async chatNests() {
    const r = await this.request('GET', '/me/chat/unread');
    if (r.status === 429) return [];
    if (!r.ok) throw new Error(`GET /me/chat/unread → HTTP ${r.status}`);
    return r.data.nests.map((n) => n.nest_id);
  }
}

export default ChatApi;
