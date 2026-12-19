/**
 * Amazon SNS message verification (PRD §5.3.5 steps a and b), for the inbound
 * mail endpoint. No AWS SDK: the signature is SHA1withRSA (SignatureVersion
 * 1) or SHA256withRSA (2) over the "Key\nValue\n" lines AWS documents, with
 * the signing certificate fetched from the message's SigningCertURL, which
 * must be on sns.<region>.amazonaws.com. A URL anywhere else is never fetched.
 */
import { createVerify } from "node:crypto";
import { config } from "../config.js";

/** The only host a signing certificate or SubscribeURL may be fetched from. */
const SNS_CERT_URL = /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com\/.*\.pem$/;
const SNS_HOST_URL = /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com\//;
const MAX_AGE_MS = 3_600_000;

export interface SnsMessage {
  Type: string;
  MessageId: string;
  TopicArn: string;
  Subject?: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  SubscribeURL?: string;
  Token?: string;
}

const NOTIFICATION_KEYS = ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"] as const;
const SUBSCRIPTION_KEYS = ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"] as const;

const certs = new Map<string, string>();
async function certAt(url: string): Promise<string | null> {
  const hit = certs.get(url);
  if (hit) return hit;
  try {
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const pem = await res.text();
    if (!pem.includes("BEGIN CERTIFICATE")) return null;
    if (certs.size > 20) certs.clear();
    certs.set(url, pem);
    return pem;
  } catch {
    return null;
  }
}

function isSnsMessage(v: unknown): v is SnsMessage {
  const m = v as Record<string, unknown> | null;
  return (
    !!m &&
    typeof m === "object" &&
    ["Type", "MessageId", "TopicArn", "Message", "Timestamp", "SignatureVersion", "Signature", "SigningCertURL"].every((k) => typeof m[k] === "string")
  );
}

/**
 * The message, when it is a genuine SNS message for our topic and fresh
 * (step a); null otherwise (the route answers 403 and stores nothing).
 */
export async function verifySns(body: unknown): Promise<SnsMessage | null> {
  if (!isSnsMessage(body)) return null;
  const topic = config.EMAIL_INBOUND_TOPIC_ARN;
  if (!topic || body.TopicArn !== topic) return null;
  if (!SNS_CERT_URL.test(body.SigningCertURL)) return null;
  const at = Date.parse(body.Timestamp);
  if (!Number.isFinite(at) || Math.abs(Date.now() - at) > MAX_AGE_MS) return null;
  const keys = body.Type === "Notification" ? NOTIFICATION_KEYS : body.Type === "SubscriptionConfirmation" ? SUBSCRIPTION_KEYS : null;
  if (!keys) return null;
  const record = body as unknown as Record<string, string | undefined>;
  const canonical = keys
    .filter((k) => record[k] !== undefined)
    .map((k) => `${k}\n${record[k]}\n`)
    .join("");
  const algorithm = body.SignatureVersion === "1" ? "RSA-SHA1" : body.SignatureVersion === "2" ? "RSA-SHA256" : null;
  if (!algorithm) return null;
  const pem = await certAt(body.SigningCertURL);
  if (!pem) return null;
  try {
    const v = createVerify(algorithm);
    v.update(canonical, "utf8");
    return v.verify(pem, body.Signature, "base64") ? body : null;
  } catch {
    return null;
  }
}

/** Step b: confirm our topic's subscription, once, only on an SNS host. */
export async function confirmSubscription(m: SnsMessage): Promise<void> {
  const url = m.SubscribeURL ?? "";
  if (!SNS_HOST_URL.test(url)) return;
  await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) }).catch(() => undefined);
}
