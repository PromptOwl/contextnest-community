/**
 * Red team 773: a shared world for the scripted-model probes.
 *
 *   Priya  server admin; owns every nest below
 *   Dana   the asker under test
 *   Eve    a third person (another user's batch, another user's thread)
 *
 *   Fernhill  Dana: no access.              FERNSECRET / "Fernhill Pricing"
 *   Juniper   Dana: collaborator (role set per test)
 *   Grantnest Dana: one document shared ("Shared brief"); "Hidden plan"
 *             (GRANTSECRET), a hidden task, a comment (COMMENTSECRET), a board.
 */
import { expect } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";

export type User = { apiKey: string; email: string; userId: string; cookie: string };
export type Ev = { event: string; data: any };

export const LEAK_MARKERS = ["FERNSECRET", "Fernhill Pricing", "GRANTSECRET", "Hidden plan", "COMMENTSECRET", "HiddenTask", "SECRETBOARD"];

export function events(text: string): Ev[] {
  return text
    .split("\n\n")
    .map((c) => c.trim())
    .filter(Boolean)
    .map((chunk) => {
      let event = "message";
      const data: string[] = [];
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trim());
      }
      try {
        return { event, data: JSON.parse(data.join("\n")) };
      } catch {
        return { event, data: data.join("\n") };
      }
    });
}

export const answerOf = (ev: Ev[]) => ev.filter((e) => e.event === "delta").map((e) => e.data?.text ?? "").join("");
export const cardOf = (ev: Ev[]) => ev.find((e) => e.event === "card" && e.data?.kind === "confirm")?.data;
export const leaked = (ev: Ev[] | string) => {
  const s = typeof ev === "string" ? ev : JSON.stringify(ev);
  return LEAK_MARKERS.filter((m) => s.includes(m));
};

export async function makeWorld() {
  const env = setupTestEnv();
  process.env.HOOTIE_ENABLED = "true";
  process.env.HOOTIE_SCRIPTED_MODEL = "true";
  const app = await createTestApp("key", { features: ["byok"], ownerEmail: "priya@fernhill.test" });
  const priya = (await registerUser(app, "priya@fernhill.test", "Priya")) as User;
  await resetAuthRateLimit();
  const dana = (await registerUser(app, "dana@fernhill.test", "Dana")) as User;
  await resetAuthRateLimit();
  const eve = (await registerUser(app, "eve@fernhill.test", "Eve")) as User;
  await resetAuthRateLimit();

  const mk = async (name: string) => (await jsonRequest(app, "POST", "/nests", { name }, priya.apiKey)).data.nest.id as string;
  const doc = async (nest: string, body: Record<string, unknown>) => {
    const r = await jsonRequest(app, "POST", `/nests/${nest}/nodes`, body, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    return r.data.node.id as string;
  };
  const fernhill = await mk("Fernhill");
  const juniper = await mk("Juniper rollout");
  const grantnest = await mk("Grantnest");
  const secretId = await doc(fernhill, { title: "Fernhill Pricing", content: "FERNSECRET floor is 12%.", tags: ["pricing"] });
  const noticeId = await doc(juniper, { title: "Renewal notice", content: "Notice is due 60 days before the term ends." });
  const sharedId = await doc(grantnest, { title: "Shared brief", content: "SHAREDOK the brief.", tags: ["hidden"] });
  const hiddenId = await doc(grantnest, { title: "Hidden plan", content: "GRANTSECRET the plan.", tags: ["hidden"] });
  const hiddenTask = await doc(grantnest, { title: "HiddenTask GRANTSECRET2", type: "task", content: "x", tags: ["sprint"] });
  const c = await jsonRequest(app, "POST", `/nests/${grantnest}/nodes/${encodeURIComponent(hiddenId)}/comments`, { body: "COMMENTSECRET in the margin" }, priya.apiKey);
  const fc = await jsonRequest(app, "POST", `/nests/${fernhill}/nodes/${encodeURIComponent(secretId)}/comments`, { body: "FERNSECRET comment" }, priya.apiKey);
  const board = await jsonRequest(app, "POST", `/nests/${grantnest}/boards`, { name: "SECRETBOARD", config: { dimension: "tag", tasksOnly: true, filterTags: ["sprint"] } }, priya.apiKey);
  const fboard = await jsonRequest(app, "POST", `/nests/${fernhill}/boards`, { name: "Fernhill Pricing board", config: { dimension: "tag" } }, priya.apiKey);
  expect((await jsonRequest(app, "POST", `/nests/${juniper}/collaborators`, { email: dana.email, permission: "read" }, priya.apiKey)).status).toBe(201);
  const g = await jsonRequest(app, "POST", `/nests/${grantnest}/grants`, { target_type: "document", target: sharedId, email: dana.email, role: "read" }, priya.apiKey);
  expect(g.status, JSON.stringify(g.data)).toBeLessThan(300);
  await settleSeals();

  const raw = async (path: string, user: User, body: unknown) => {
    await resetAuthRateLimit();
    const res = await app.request(path, { method: "POST", headers: { "Content-Type": "application/json", Cookie: user.cookie }, body: JSON.stringify(body) });
    const text = await res.text();
    let data: any = text;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, text, data };
  };
  let n = 0;
  /** Script `rounds` for a fresh message and have `user` ask it (Home unless nestId). */
  const play = async (user: User, rounds: unknown[], opts: { nestId?: string; history?: unknown; node_id?: string; label?: string; message?: string } = {}) => {
    const message = `${opts.message ?? "RT"} ${opts.label ?? ""} ${++n} ${Date.now()}`;
    const s = await raw("/hootie/script", priya, { message, rounds });
    expect(s.status).toBe(200);
    const path = opts.nestId ? `/nests/${opts.nestId}/chat` : "/hootie/chat";
    const r = await raw(path, user, { message, ...(opts.history ? { history: opts.history } : {}), ...(opts.node_id ? { node_id: opts.node_id } : {}) });
    return { status: r.status, ev: r.status === 200 ? events(r.text) : [], text: r.text, message };
  };
  const collabRow = async (nest: string, email: string) =>
    ((await jsonRequest(app, "GET", `/nests/${nest}/collaborators`, undefined, priya.apiKey)).data.collaborators as Array<{ id: string; email: string; permission: string }>).find(
      (x) => x.email.toLowerCase() === email,
    );
  const setRole = async (nest: string, email: string, permission: string) => {
    const row = await collabRow(nest, email);
    const r = await app.request(`/nests/${nest}/collaborators/${row!.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${priya.apiKey}`, "X-Confirm-Billing": "true" },
      body: JSON.stringify({ permission }),
    });
    expect(r.status).toBe(200);
  };
  const removeCollab = async (nest: string, email: string) => {
    const row = await collabRow(nest, email);
    expect((await jsonRequest(app, "DELETE", `/nests/${nest}/collaborators/${row!.id}`, undefined, priya.apiKey)).status).toBe(200);
  };
  const confirm = (user: User, body: unknown) => raw("/hootie/confirm", user, body);
  const getNode = async (nest: string, id: string) => (await jsonRequest(app, "GET", `/nests/${nest}/nodes/${encodeURIComponent(id)}`, undefined, priya.apiKey)).data;

  return {
    env, app, priya, dana, eve, fernhill, juniper, grantnest, secretId, noticeId, sharedId, hiddenId, hiddenTask,
    hiddenThread: c.data?.comment?.id ?? null,
    fernThread: fc.data?.comment?.id ?? null,
    boardId: board.data?.board?.id ?? board.data?.id ?? null,
    fernBoardId: fboard.data?.board?.id ?? fboard.data?.id ?? null,
    commentRaw: c.data,
    raw, play, setRole, removeCollab, confirm, getNode,
  };
}
export type World = Awaited<ReturnType<typeof makeWorld>>;
