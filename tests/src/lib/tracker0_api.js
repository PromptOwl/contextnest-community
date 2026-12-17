/**
 * Tracker 0 REST Helpers
 *
 * Preconditions for the Tracker 0 suite are arranged through the REST API, as
 * the signed-in role: a governed nest with the stage rules and ticket prefix
 * TRK, T1 "Fix login" and T2 "Write docs" under nodes/tracker/, an artifact
 * (the app) and the view nodes/tracker/board-view whose `t` block binds
 * `{select: "type:task + #tracker"}` and whose `h` block writes to it. The view
 * carries `view:app`, so its document page opens as the app.
 *
 * Extends NestSettingsApi, so the nest and cleanup helpers are the same ones:
 * every nest created here is in the entity registry and is deleted after the
 * test (`deleteCreatedNests()`).
 */

import NestSettingsApi from './nest_settings_api.js';

/**
 * The app: one button per row of `nest-data.t`; a click posts `nest-open` for
 * that row. Every result message lands in #result as JSON.
 */
export const TRACKER_APP_HTML = `<!doctype html><html><head><script>
(function(){var tok=null;try{tok=JSON.parse(document.getElementById("nest-write-token").textContent)}catch(e){}
var data={};try{data=JSON.parse(document.getElementById("nest-data").textContent)}catch(e){}
window.addEventListener("message",function(ev){var d=ev.data||{};if(d.type==="nest-open-result"||d.type==="nest-write-result"){
var o=document.getElementById("result");if(o)o.textContent=JSON.stringify(d)}});
document.addEventListener("DOMContentLoaded",function(){var rows=(data.t&&data.t.rows)||[];var ul=document.getElementById("rows");
rows.forEach(function(r){var b=document.createElement("button");b.textContent=r.title;b.setAttribute("data-node",r.id);
b.onclick=function(){parent.postMessage({type:"nest-open",token:tok,id:"open-1",node:r.id},"*")};var li=document.createElement("li");li.appendChild(b);ul.appendChild(li)});});
})();
</script></head><body><ul id="rows"></ul><pre id="result"></pre></body></html>`;

export const T1 = 'nodes/tracker/fix-login';
export const VIEW = 'nodes/tracker/board-view';

class Tracker0Api extends NestSettingsApi {
  /** A nest shaped like the examples' n1 (the signed-in role is its owner and plays `ed`). */
  async trackerNest(name) {
    const nest = await this.createNest(name, 'Tracker 0 suite (safe to delete)');
    const base = `/nests/${nest.id}`;
    // The whole task_rules object, sent before T1. PATCH /nests/:id (answers Q19) ignores ticket_prefix
    // today, so this uses /settings (test/tracker0/questions.md Round 2, R2-1).
    await this.expectOk('PATCH', `${base}/settings`, {
      task_rules: {
        exclusive_namespaces: ['stage'],
        default_stage_tag: 'stage:todo',
        stage_order: ['todo', 'doing', 'done'],
        ticket_numbering: true,
        ticket_prefix: 'TRK',
      },
    });
    const art = await this.expectOk('POST', `${base}/nodes`, {
      title: 'App',
      type: 'artifact',
      folder: 'tracker',
      content: TRACKER_APP_HTML,
    });
    await this.expectOk('PATCH', `${base}/settings`, { stewardship_enabled: true, allow_self_approve: true });
    await this.expectOk('POST', `${base}/nodes`, {
      title: 'Fix login',
      content: "Users on Safari can't sign in…",
      type: 'task',
      folder: 'tracker',
      tags: ['tracker', 'stage:todo'],
      due: '2026-12-20',
      priority: 'high',
    });
    await this.expectOk('POST', `${base}/nodes`, {
      title: 'Write docs',
      content: 'Document the login fix for support staff.',
      type: 'task',
      folder: 'tracker',
      tags: ['tracker', 'stage:doing'],
      parent: T1,
    });
    const view = await this.expectOk('POST', `${base}/nodes`, {
      title: 'Board View',
      type: 'view',
      folder: 'tracker',
      content: 'Tracker.',
      tags: ['view:app'],
      view: {
        blocks: [
          { id: 't', data: { select: 'type:task + #tracker' } },
          { id: 'h', html: { ref: art.node.id, data_from: ['t'], write_to: ['t'] } },
        ],
      },
    });
    return { nest, viewId: view.node.id, artifactId: art.node.id };
  }
}

export default Tracker0Api;
