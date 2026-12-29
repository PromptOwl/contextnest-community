/**
 * The Google Drive source: one folder (its readable files, the last changed
 * first) or one file, read with the Drive connection of the person. The
 * server reads it with the stored refresh token, so it also runs on a
 * schedule with nobody present. The agent prompt cannot read it.
 */
import { CodedError, ValidationError } from "../../shared/errors.js";
import { FOLDER_MIME, READABLE_MIMES, VALID_DRIVE_ID, driveAccessToken, getDriveFile, listDriveFiles, readDriveText } from "../../connections/google/drive.js";
import { getConnection } from "../../connections/store.js";
import type { DistillSource, SourceSection } from "./types.js";

/** The files of one folder that one run reads. */
export const MAX_FOLDER_FILES = 20;

export interface DriveRef {
  id: string;
  /** The name that the person picked, for the job row. */
  name: string;
}

const openUrl = (id: string) => `https://drive.google.com/open?id=${id}`;

/**
 * The Drive id in a Google Drive or Google Docs link: drive.google.com/drive/folders/<id>,
 * drive.google.com/file/d/<id>, drive.google.com/open?id=<id>, docs.google.com/document/d/<id>.
 * Null for any other address.
 */
export function parseDriveUrl(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host !== "drive.google.com" && host !== "docs.google.com") return null;
  const id = /\/(?:folders|d)\/([A-Za-z0-9_-]+)/.exec(url.pathname)?.[1] ?? url.searchParams.get("id") ?? "";
  return VALID_DRIVE_ID.test(id) ? id : null;
}

export const gdriveSource: DistillSource<DriveRef> = {
  kind: "gdrive",
  parse(input) {
    const id = typeof input.id === "string" ? input.id.trim() : "";
    if (!VALID_DRIVE_ID.test(id)) throw new ValidationError("source.id must be the id of a Google Drive folder or file. Copy it from the link, or give the link as url.");
    const name = typeof input.name === "string" ? input.name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200) : "";
    return { id, name: name || "Google Drive" };
  },
  locator: (ref) => `Google Drive: ${ref.name}`,
  // Only the server reads Drive: with no server model there is no distill.
  // No connection is a refusal now, before a job or a schedule exists (a database read only).
  async preflight(_ref, userId) {
    if (!(await getConnection(userId, "google"))) throw new CodedError(409, "Connect Google Drive first, on the Distill page.", "connection_missing");
    return { private: true };
  },
  async fetch(ref, ctx) {
    const token = await driveAccessToken(ctx.userId, ctx.fetchImpl);
    const item = await getDriveFile(token, ref.id, ctx.fetchImpl);
    const isFolder = item.mimeType === FOLDER_MIME;
    if (!isFolder && !READABLE_MIMES.includes(item.mimeType)) {
      throw new ValidationError("This file type cannot be distilled. Pick a Google Doc, a text file, a Markdown file or a folder.");
    }
    // ponytail: the 20 last-changed files of the folder, not its subfolders.
    // A folder that gets more than 20 new files between two scheduled runs
    // loses the oldest of them. Add a modifiedTime cursor if that happens.
    const files = isFolder ? await listDriveFiles(token, { parent: item.id, mimes: READABLE_MIMES, pageSize: MAX_FOLDER_FILES }, ctx.fetchImpl) : [item];
    const sections: SourceSection[] = [];
    let refused: unknown = null;
    for (const f of files) {
      try {
        const text = (await readDriveText(token, f, ctx.fetchImpl)).trim();
        if (text) sections.push({ locator: f.webViewLink ?? openUrl(f.id), text: `# ${f.name}\n\n${text}` });
      } catch (err) {
        // A broken connection stops the run. One file that Drive refuses (download
        // blocked, too large, gone) is left out, so it cannot fail each scheduled run.
        // ponytail: a file over 2 MB is left out. Read it in parts if notes ever get that long.
        if (err instanceof CodedError && err.code === "connection_error") throw err;
        if (!isFolder || !(err instanceof Error)) throw err;
        refused = err;
      }
    }
    if (refused && !sections.length) throw refused;
    return { title: item.name || ref.name, kind: "gdrive", url: item.webViewLink ?? openUrl(item.id), sections };
  },
};
