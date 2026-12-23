/**
 * The construct block of an agent or skill node (PO-2043): the Claude-Code
 * frontmatter keys an agent or skill carries locally (name, tools,
 * allowed-tools) plus AI Studio's (reads, writes, mode, drive, source, runs).
 *
 * Stored as `metadata.construct` — the engine's extra-frontmatter extension
 * point (`context_create` refuses unknown top-level keys), beside the
 * `metadata.schedule` and `metadata.model` this server already keeps. The
 * block is validated here and replaced whole on update; null removes it.
 */
import { ValidationError } from "../shared/errors.js";

export const CONSTRUCT_KEYS = [
  "name",
  "tools",
  "allowed-tools",
  "reads",
  "writes",
  "mode",
  "drive",
  "source",
  "runs",
] as const;

const DRIVES = ["communication", "organization", "delegation", "observation", "setup"];
const RUNS = ["local", "cloud"];
const MAX_BYTES = 4096;

export type Construct = Record<string, string | string[]>;

const isText = (v: unknown): v is string => typeof v === "string";

/**
 * Validate a construct block for a node of `type`. `undefined` means "not
 * sent"; `null` means "remove it" and is returned as is.
 */
export function parseConstruct(raw: unknown, type: string | undefined): Construct | null | undefined {
  if (raw === undefined) return undefined;
  if (type !== "agent" && type !== "skill") {
    throw new ValidationError("construct is only valid for agent and skill nodes");
  }
  if (raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("construct must be an object of construct keys");
  }
  const out: Construct = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!(CONSTRUCT_KEYS as readonly string[]).includes(key)) {
      throw new ValidationError(`construct key "${key}" is not one of: ${CONSTRUCT_KEYS.join(", ")}`);
    }
    if (!isText(value) && !(Array.isArray(value) && value.every(isText))) {
      throw new ValidationError(`construct "${key}" must be a string or a list of strings`);
    }
    if (key === "drive" && !DRIVES.includes(value as string)) {
      throw new ValidationError(`construct drive must be one of: ${DRIVES.join(", ")}`);
    }
    if (key === "runs" && !RUNS.includes(value as string)) {
      throw new ValidationError(`construct runs must be one of: ${RUNS.join(", ")}`);
    }
    out[key] = value as string | string[];
  }
  if (Buffer.byteLength(JSON.stringify(out)) > MAX_BYTES) {
    throw new ValidationError("construct must be at most 4 KB (4096 bytes) as JSON");
  }
  return out;
}

/** The stored block, for the node response; undefined when there is none. */
export function readConstruct(metadata: unknown): Construct | undefined {
  const c = (metadata as { construct?: unknown } | undefined)?.construct;
  return c && typeof c === "object" && !Array.isArray(c) ? (c as Construct) : undefined;
}
