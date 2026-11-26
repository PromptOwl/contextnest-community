/**
 * The gate of the routes that act on the caller only (/onboarding, /distill,
 * /connections): a nest-scoped key has no person behind it, a read-only key
 * cannot write, and a read-only server takes no new content.
 */
import type { Context, MiddlewareHandler } from "hono";
import type { AuthEnv } from "./middleware.js";
import { writesAllowed } from "./free-tier.js";

type C = Context<AuthEnv>;

export function personalGate(opts: {
  /** What a nest-scoped key does not have, for the message. */
  what: string;
  /** Does this request write or start something? */
  writes: (c: C) => boolean;
  /** Does this request create content? Then the read-only server gate applies. */
  createsContent: (c: C) => boolean;
}): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    if (c.get("nestScope")) return c.json({ error: `This key is scoped to one nest and has no ${opts.what}.` }, 403);
    if (opts.writes(c) && c.get("keyCapability") === "read") {
      return c.json({ error: "This API key is read-only and cannot perform write or governance actions." }, 403);
    }
    // The same read-only gate as every other write (suspended, licence
    // overdue, past the Free tier).
    if (opts.createsContent(c) && !(await writesAllowed())) {
      return c.json({ error: "This server is read-only right now, so nothing can be created. Ask your server admin.", read_only: true }, 503);
    }
    return next();
  };
}
