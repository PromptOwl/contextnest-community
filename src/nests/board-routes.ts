/**
 * /nests/:nestId/boards — saved Board views (see board-service.ts).
 *
 * Tiering comes from the nest middleware in app.ts: GET is read-tier (anyone
 * who can see the nest sees its shared boards), every write is write-tier.
 */
import { Hono } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import {
  createBoard,
  deleteBoard,
  listBoards,
  rankColumn,
  updateBoard,
} from "./board-service.js";
import { listBoardItems } from "./board-items.js";
import { permissionLevel } from "../shared/access.js";
import { ValidationError } from "../shared/errors.js";
import { callerCanReadNode } from "../governance/access-guard.js";
import { conflictMessage, headConflict } from "../governance/version-service.js";
import { titleForNode } from "../governance/title-resolver.js";

export const boardRoutes = new Hono<AuthEnv>();

// A JSON body that isn't an object (null, "text", []) is a 400, not a TypeError.
async function jsonObject(c: { req: { json: () => Promise<unknown> } }) {
  const body = await c.req.json();
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError("request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

boardRoutes.get("/", async (c) => {
  const boards = await listBoards(c.req.param("nestId")!, c.get("userId"));
  // Read tier reaches public/org visitors; like GET /collaborators, member
  // emails are for writers only.
  if (permissionLevel(c.get("nestPermission")) < permissionLevel("write")) {
    for (const b of boards) b.created_by_email = null;
  }
  return c.json({ boards });
});

// The board as a list (its List view): the board's filters and grouping,
// sortable and paged. Read tier, like GET / — rows come from the caller-gated
// node listing, so nobody sees a row they couldn't open.
boardRoutes.get("/:boardId/items", async (c) => {
  const q = c.req.query();
  const result = await listBoardItems(
    c.req.param("nestId")!,
    c.req.param("boardId")!,
    c.get("userId"),
    { ...q, assignee: c.req.queries("assignee")?.join(",") },
  );
  return c.json(result);
});

boardRoutes.post("/", async (c) => {
  const body = await jsonObject(c);
  const board = await createBoard(c.req.param("nestId")!, c.get("userId"), body);
  return c.json({ board }, 201);
});

boardRoutes.patch("/:boardId", async (c) => {
  const body = await jsonObject(c);
  const board = await updateBoard(
    c.req.param("nestId")!,
    c.req.param("boardId")!,
    c.get("userId"),
    body,
  );
  return c.json({ board });
});

// POST, not PATCH on /:boardId: it changes one column's order, merged
// server-side, so concurrent reorders of different columns don't clobber.
boardRoutes.post("/:boardId/rank", async (c) => {
  const body = await jsonObject(c);
  // Through a live view (viewWriteGuard passed): a rank move names the task it
  // moves and the version the frame saw, and is refused if that task changed.
  if (c.get("viaView")) {
    const nestId = c.req.param("nestId")!;
    const task = body.task;
    if (typeof task !== "string" || !Number.isInteger(body.base_version)) {
      throw new ValidationError("A rank move from a view needs task and base_version.");
    }
    // The task moved must be one of the cards ordered: anything else would
    // reorder cards the move doesn't name. Checked here, for the bridge too.
    if (!Array.isArray(body.order) || !body.order.includes(task)) {
      throw new ValidationError("A rank move from a view must name its task in order.");
    }
    if (!(await callerCanReadNode(nestId, task, c.get("userId")))) return c.json({ error: "Not found" }, 404);
    // ponytail: checked outside rankColumn's board lock, so a task edit can land
    // in between. Rank writes board config, not the task; lock both if that matters.
    const current = await headConflict(nestId, task, body.base_version as number);
    if (current !== null) {
      return c.json(
        {
          error: "Version conflict",
          message: conflictMessage(await titleForNode(nestId, task), body.base_version as number, current),
          your_version: body.base_version,
          current_version: current,
        },
        409,
      );
    }
  }
  const board = await rankColumn(
    c.req.param("nestId")!,
    c.req.param("boardId")!,
    c.get("userId"),
    body,
  );
  return c.json({ board });
});

boardRoutes.delete("/:boardId", async (c) => {
  await deleteBoard(
    c.req.param("nestId")!,
    c.req.param("boardId")!,
    c.get("userId"),
    c.get("nestPermission"),
  );
  return c.json({ deleted: true });
});
