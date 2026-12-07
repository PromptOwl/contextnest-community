/**
 * App Pins REST Helpers (PO-1613)
 *
 * Preconditions for the App Pins suite are arranged through the REST API: a
 * nest with an artifact and a view whose layout has an html block (an "app"),
 * and whether the document pins switch is on. Pins are read back the same way.
 *
 * Extends NestSettingsApi, so the nest, share and cleanup helpers are the same
 * ones: every nest created here is in the entity registry and is deleted after
 * the test (`deleteCreatedNests()`).
 */

import NestSettingsApi from './nest_settings_api.js';

const APP_HTML = '<!doctype html><html><body><h1>Pipeline board</h1></body></html>';

class AppPinsApi extends NestSettingsApi {
  /** GET /health — whether the document pins switch is on. */
  async docPinsOn() {
    const { data } = await this.request('GET', '/health');
    return !!data?.experimental?.doc_pins;
  }

  /** An artifact plus a view that shows it in an html block: a view that is an app. */
  async createAppView(nestId, title) {
    const art = await this.expectOk('POST', `/nests/${nestId}/nodes`, {
      title: `${title} html`,
      type: 'artifact',
      content: APP_HTML,
    });
    const view = await this.expectOk('POST', `/nests/${nestId}/nodes`, {
      title,
      type: 'view',
      content: `${title}.`,
      view: { blocks: [{ id: 'h', html: { ref: art.node.id } }] },
    });
    return view.node;
  }

  /** GET /nests/:id/pins */
  async pins(nestId) {
    return this.expectOk('GET', `/nests/${nestId}/pins`);
  }

  /** GET /me/apps — this caller's Home apps. */
  async homeApps() {
    return (await this.expectOk('GET', '/me/apps')).apps ?? [];
  }
}

export default AppPinsApi;
