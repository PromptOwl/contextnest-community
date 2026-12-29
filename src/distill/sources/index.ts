/** The source registry of the distill: one entry for each adapter. */
import { OutboundBlockedError } from "../../metacognition/net.js";
import { AppError, ValidationError } from "../../shared/errors.js";
import { gdriveSource, parseDriveUrl } from "./gdrive.js";
import { githubSource } from "./github.js";
import { mcpSource } from "./mcp.js";
import { siteSource } from "./site.js";
import type { DistillSource, FetchLike, SourceContext, SourceDoc } from "./types.js";
import { defaultFetch, parseGithubRepo, validateDistillUrl } from "./web.js";

const SOURCES: DistillSource[] = [githubSource, siteSource, gdriveSource, mcpSource];

/** One checked input: the adapter and the reference that it parsed. */
export interface ParsedSource {
  source: DistillSource;
  ref: unknown;
}

/** `{ kind, … }` from POST /distill/jobs. */
export function parseSource(input: unknown): ParsedSource {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const source = SOURCES.find((s) => s.kind === raw.kind);
  if (!source) throw new ValidationError(`source.kind must be one of: ${SOURCES.map((s) => s.kind).join(", ")}.`);
  return { source, ref: source.parse(raw) };
}

/**
 * A `{ url }` input as a source: a GitHub repository URL is `github`, a Google
 * Drive folder or file link is `gdrive`, all else is `site`. The only place
 * that decides it.
 */
export function sourceInputFromUrl(url: unknown): { kind: string; [field: string]: unknown } {
  const checked = validateDistillUrl(url);
  const driveId = parseDriveUrl(checked);
  if (driveId) return { kind: gdriveSource.kind, id: driveId, name: checked.toString() };
  return { kind: parseGithubRepo(checked) ? githubSource.kind : siteSource.kind, url };
}

export const sourceFromUrl = (url: unknown): ParsedSource => parseSource(sourceInputFromUrl(url));

/** Reads a source. Each failure becomes a message that a person can act on. */
export async function readSource({ source, ref }: ParsedSource, ctx: SourceContext): Promise<SourceDoc> {
  try {
    return await source.fetch(ref, ctx);
  } catch (err) {
    if (err instanceof OutboundBlockedError) throw new ValidationError("That address is private or local. Only public sites can be distilled.");
    if (err instanceof AppError) throw err;
    throw new ValidationError("The site could not be read (it timed out, was too large, or refused the connection).");
  }
}

/** Reads a URL with no person behind it, so with no connection. */
export function fetchSource(url: URL, fetchImpl: FetchLike = defaultFetch()): Promise<SourceDoc> {
  return readSource(sourceFromUrl(url.toString()), { userId: "", fetchImpl });
}
