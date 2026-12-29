/**
 * The email gate's rules (prd-s4 §3.3, amendment A1): one editable file,
 * `email-policy.default.json` beside this module, loaded once by
 * `emailPolicy()` and validated with zod (`.strict()` at every level, so a
 * misspelt key is an error, not a silent default). Code reads these numbers
 * nowhere else. Changing the file takes a restart, no code change.
 *
 * An invalid file refuses to boot: `emailPolicy()` throws an error naming the
 * path, e.g. `email policy: quiet_hours.start must be HH:MM (got "25:00")`,
 * and the gate loop calls it at startup.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import defaultPolicyFile from "./email-policy.default.json";
import { NOTIFICATION_KINDS, type NotificationKind } from "./inbox.js";
import { isTimeOfDay, isTimeZone } from "../workflow/schedule-time.js";

export const EMAIL_MODES = ["digest", "digest_twice", "now", "off"] as const;
export type EmailMode = (typeof EMAIL_MODES)[number];
export type EmailClass = "now" | "digest" | "none";
const CLASSES = ["now", "digest", "none"] as const;

const got = (v: unknown) => `(got ${JSON.stringify(v)})`;
const hhmm = z.string().refine(isTimeOfDay, { error: (i) => `must be HH:MM ${got(i.input)}` });
const int = (min: number, max: number) =>
  z
    .number({ error: (i) => `must be a whole number ${got(i.input)}` })
    .int({ error: (i) => `must be a whole number ${got(i.input)}` })
    .min(min, { error: (i) => `must be between ${min} and ${max} ${got(i.input)}` })
    .max(max, { error: (i) => `must be between ${min} and ${max} ${got(i.input)}` });
const timeList = z
  .array(hhmm)
  .min(1, { error: "must list at least one time" })
  .refine((a) => a.every((t, i) => i === 0 || a[i - 1] < t), { error: "must be sorted, with no time twice" });

const KIND_SET = new Set<string>(NOTIFICATION_KINDS);

const Schema = z
  .object({
    classes: z
      .record(z.string(), z.enum(CLASSES, { error: (i) => `must be one of now, digest, none ${got(i.input)}` }))
      .superRefine((rec, ctx) => {
        for (const k of Object.keys(rec)) {
          if (!KIND_SET.has(k)) ctx.addIssue({ code: "custom", path: [k], message: "is not an inbox kind (NOTIFICATION_KINDS)" });
        }
      }),
    digest: z
      .object({
        times: timeList,
        twice_times: timeList,
        weekdays_only: z.boolean(),
        retry_minutes: z.array(int(1, 1440)).max(10),
      })
      .strict(),
    now: z
      .object({
        group_minutes: int(1, 120),
        skip_if_active_minutes: int(0, 60),
        fold_into_digest_minutes: int(0, 240),
      })
      .strict(),
    quiet_hours: z.object({ start: hhmm, end: hhmm }).strict(),
    caps: z.object({ per_person_per_day: int(1, 50) }).strict(),
    max_age_hours: int(24, 336),
    lease_minutes: int(2, 60),
    bulk_collapse: z.object({ group_by: z.array(z.enum(["actor", "kind", "nest"])) }).strict(),
    lines: z.object({ per_kind: int(1, 50), nests: int(1, 50) }).strict(),
    default_time_zone: z.string().refine(isTimeZone, { error: (i) => `must be an IANA time zone ${got(i.input)}` }),
    default_mode: z.enum(EMAIL_MODES, { error: (i) => `must be one of ${EMAIL_MODES.join(", ")} ${got(i.input)}` }),
  })
  .strict()
  .superRefine((p, ctx) => {
    const { start, end } = p.quiet_hours;
    if (start === end) ctx.addIssue({ code: "custom", path: ["quiet_hours"], message: "start and end must differ" });
    for (const list of ["times", "twice_times"] as const) {
      p.digest[list].forEach((t, i) => {
        if (inQuietHours(t, p.quiet_hours)) ctx.addIssue({ code: "custom", path: ["digest", list, i], message: "falls in quiet_hours" });
      });
    }
    const slots = p.digest.twice_times.length;
    if (p.caps.per_person_per_day < slots) {
      ctx.addIssue({ code: "custom", path: ["caps", "per_person_per_day"], message: `must be at least ${slots} (twice_times)` });
    }
  });

export type EmailPolicy = z.infer<typeof Schema> & { hash: string };

/** Whether wall-clock "HH:MM" falls in the quiet span (which may cross midnight). */
export function inQuietHours(t: string, q: { start: string; end: string }): boolean {
  return q.start < q.end ? t >= q.start && t < q.end : t >= q.start || t < q.end;
}

function pathOf(path: ReadonlyArray<PropertyKey>): string {
  let out = "";
  for (const seg of path) out += typeof seg === "number" ? `[${seg}]` : `${out ? "." : ""}${String(seg)}`;
  return out;
}

function messageOf(issue: z.core.$ZodIssue): string {
  const at = pathOf(issue.path);
  if (issue.code === "unrecognized_keys") {
    const keys = issue.keys.map((k) => `"${k}"`).join(", ");
    return `email policy: ${at ? `${at}: ` : ""}unrecognized key ${keys}`;
  }
  return `email policy: ${at ? `${at} ` : ""}${issue.message}`;
}

/** Validate a policy object; throws the first problem as `email policy: …`. */
export function parseEmailPolicy(raw: unknown): EmailPolicy {
  const r = Schema.safeParse(raw);
  if (!r.success) throw new Error(messageOf(r.error.issues[0]));
  const hash = createHash("sha256").update(JSON.stringify(r.data)).digest("hex").slice(0, 12);
  return { ...r.data, hash };
}

let loaded: EmailPolicy | null = null;

/** The policy, loaded and validated once per process. Throws when the file is invalid. */
export function emailPolicy(): EmailPolicy {
  return (loaded ??= parseEmailPolicy(defaultPolicyFile));
}

const unclassifiedLogged = new Set<string>();

/** A kind's email class. A kind the file leaves out goes to the digest, logged once per process (§3.2). */
export function emailClassOf(kind: NotificationKind | string): EmailClass {
  const c = (emailPolicy().classes as Record<string, EmailClass>)[kind];
  if (c) return c;
  if (!unclassifiedLogged.has(kind)) {
    unclassifiedLogged.add(kind);
    console.warn(`[email-gate] unclassified kind ${kind}`);
  }
  return "digest";
}
