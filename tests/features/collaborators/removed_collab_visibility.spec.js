/**
 * Removed collaborator visibility after visibility change (po-2060) — CN-COLLAB-VIS-001
 *
 * Uses primary_user (owner) and secondary_user (collaborator) API requests:
 * 1. Owner creates a nest and sets visibility to `org`.
 * 2. Owner invites secondary_user as a read collaborator, then removes them.
 * 3. Owner changes visibility back to `private`.
 * 4. Secondary_user verifies the nest is absent from GET /nests and returns 404
 *    on GET /nests/:id and GET /nests/:id/nodes.
 */

import { test, expect } from '../../src/lib/base_test.js';
import { samples } from '../../src/lib/roles.js';

const primaryRole = samples.primary_user ?? null;
const secondaryRole = samples.secondary_user ?? null;

test.describe('Removed collaborator stays revoked after visibility changes (po-2060)', { tag: ['@regression', '@area-sharing-visibility-and-access'] }, () => {
  test.skip(!primaryRole || !secondaryRole, 'primary_user and secondary_user must be configured. See tests/env.template.');

  test('CN-COLLAB-VIS-001: removing collaborator on org nest then switching to private returns 404', { tag: ['@po-2060'] }, async ({ primary_user, secondary_user }) => {
    await primary_user.initialize();
    await secondary_user.initialize();

    const ownerReq = primary_user.page.request;
    const removedReq = secondary_user.page.request;

    const nestRes = await ownerReq.post('/nests', {
      data: { name: `AUTO_PO2060_${Date.now()}` },
    });
    expect(nestRes.ok()).toBe(true);
    const nestId = (await nestRes.json()).nest.id;

    try {
      const widen = await ownerReq.patch(`/nests/${nestId}/visibility`, {
        data: { visibility: 'org' },
        headers: { 'X-Confirm-Billing': 'true' }, // an org nest makes every account a seat (PO-1868)
      });
      expect(widen.ok()).toBe(true);

      const add = await ownerReq.post(`/nests/${nestId}/collaborators`, {
        data: { email: secondaryRole.email, permission: 'read' },
        headers: { 'X-Confirm-Billing': 'true' },
      });
      expect(add.status()).toBe(201);
      const added = await add.json();
      const collabId = added.collaborator?.id ?? added.id;
      expect(collabId).toBeTruthy();

      const rem = await ownerReq.delete(`/nests/${nestId}/collaborators/${collabId}`);
      expect(rem.ok()).toBe(true);

      const narrow = await ownerReq.patch(`/nests/${nestId}/visibility`, {
        data: { visibility: 'private' },
        headers: { 'X-Confirm-Billing': 'true' },
      });
      expect(narrow.ok()).toBe(true);

      const listRes = await removedReq.get('/nests');
      expect(listRes.ok()).toBe(true);
      const nests = (await listRes.json()).nests ?? [];
      expect(nests.find((n) => n.id === nestId)).toBeUndefined();

      expect((await removedReq.get(`/nests/${nestId}`)).status()).toBe(404);
      expect((await removedReq.get(`/nests/${nestId}/nodes`)).status()).toBe(404);
    } finally {
      await ownerReq.delete(`/nests/${nestId}`).catch(() => {});
    }
  });
});
