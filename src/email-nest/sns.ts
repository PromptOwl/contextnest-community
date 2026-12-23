/**
 * Amazon SNS message verification (PRD §5.3.5 steps a and b), for the inbound
 * mail endpoint. No AWS SDK: the signature is SHA1withRSA (SignatureVersion
 * 1) or SHA256withRSA (2) over the "Key\nValue\n" lines AWS documents, with
 * the signing certificate fetched from the message's SigningCertURL, which
 * must be AWS's certificate path on sns.<region>.amazonaws.com for the region
 * of our own topic (SF-5). A URL anywhere else is never fetched, and a failed
 * fetch is remembered for a minute so a stream of bad messages can't make us
 * fetch again and again. EMAIL_SNS_SIGNATURE_VERSION=2 accepts SHA256 only.
 */
import { createVerify } from "node:crypto";
import { config } from "../config.js";

const MAX_AGE_MS = 3_600_000;
const FAILED_CERT_MS = 60_000;

/** The region of our topic (arn:aws:sns:<region>:<account>:<name>), or null. */
export function topicRegion(arn: string): string | null {
  const m = /^arn:aws:sns:([a-z0-9-]+):\d{12}:[A-Za-z0-9_-]+$/.exec(arn);
  return m ? m[1] : null;
}

/** AWS's signing-certificate URL in our topic's region, exactly. */
function isCertUrl(url: string, region: string): boolean {
  return url.startsWith(`https://sns.${region}.amazonaws.com/`) && /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com\/SimpleNotificationService-[0-9a-f]+\.pem$/.test(url);
}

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
/** URL → when its failed fetch may be tried again. */
const failedCerts = new Map<string, number>();
async function certAt(url: string): Promise<string | null> {
  const hit = certs.get(url);
  if (hit) return hit;
  const retryAt = failedCerts.get(url);
  if (retryAt !== undefined && retryAt > Date.now()) return null;
  const pem = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) })
    .then(async (res) => (res.ok ? res.text() : null))
    .catch(() => null);
  if (!pem || !pem.includes("BEGIN CERTIFICATE")) {
    if (failedCerts.size > 200) failedCerts.clear();
    failedCerts.set(url, Date.now() + FAILED_CERT_MS);
    return null;
  }
  if (certs.size > 20) certs.clear();
  certs.set(url, pem);
  return pem;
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
  const region = topicRegion(topic);
  if (!region || !isCertUrl(body.SigningCertURL, region)) return null;
  const at = Date.parse(body.Timestamp);
  if (!Number.isFinite(at) || Math.abs(Date.now() - at) > MAX_AGE_MS) return null;
  const keys = body.Type === "Notification" ? NOTIFICATION_KEYS : body.Type === "SubscriptionConfirmation" ? SUBSCRIPTION_KEYS : null;
  if (!keys) return null;
  const record = body as unknown as Record<string, string | undefined>;
  const canonical = keys
    .filter((k) => record[k] !== undefined)
    .map((k) => `${k}\n${record[k]}\n`)
    .join("");
  const v2Only = config.EMAIL_SNS_SIGNATURE_VERSION === "2";
  const algorithm = body.SignatureVersion === "2" ? "RSA-SHA256" : body.SignatureVersion === "1" && !v2Only ? "RSA-SHA1" : null;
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

/** Step b: confirm our topic's subscription, once, only at AWS's confirm URL in our topic's region. */
export async function confirmSubscription(m: SnsMessage): Promise<void> {
  const url = m.SubscribeURL ?? "";
  const region = topicRegion(config.EMAIL_INBOUND_TOPIC_ARN);
  if (!region || !url.startsWith(`https://sns.${region}.amazonaws.com/?Action=ConfirmSubscription&`)) return;
  await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) }).catch(() => undefined);
}
