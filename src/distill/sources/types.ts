/**
 * The source seam of a distill. A source turns the input of a person into
 * sections of text. The job code (../service.ts) knows no source by name.
 *
 * To add a source: write one adapter and add it to the registry in index.ts.
 */

export const FETCH_TIMEOUT_MS = 10_000;
export const MAX_PAGE_BYTES = 2_000_000;
/** The cap of the transport. A page read stops at MAX_PAGE_BYTES; the file tree of a large repository needs more. */
export const MAX_FETCH_BYTES = 8_000_000;
export const CHUNK_CHARS = 12_000;
export const MAX_CHUNKS = 6;

export interface SourceSection {
  /** Where the text came from: a URL or a repo path. */
  locator: string;
  text: string;
}

export interface SourceDoc {
  title: string;
  /** The `kind` of the source that read it. */
  kind: string;
  url: string;
  sections: SourceSection[];
  /** Name of the folder for the drafts. Default: the title. */
  folder?: string;
}

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface SourceContext {
  userId: string;
  fetchImpl: FetchLike;
}

export interface DistillSource<Ref = any> {
  /** "site" | "github" | "mcp". */
  kind: string;
  /** Only the person's own agent can read this source: always the agent prompt, never a server run. */
  agentOnly?: boolean;
  /** Step 1 of the agent prompt. Default: fetch the locator with a web tool. */
  agentReadStep?(ref: Ref): string;
  /** Checks the input. Uses no network. Throws ValidationError. */
  parse(input: Record<string, unknown>): Ref;
  /** The text for the job row and for the source line of each draft. */
  locator(ref: Ref): string;
  /** A cheap refusal before a job row exists. Uses no network. */
  preflight?(ref: Ref, userId: string): Promise<{ private: boolean }>;
  fetch(ref: Ref, ctx: SourceContext): Promise<SourceDoc>;
  limits?: { maxChunks?: number };
}
