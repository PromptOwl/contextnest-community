import { config } from "../config.js";
import { getCredits, getModelGateway, getOwnGateway, OWN_KEY_PROVIDERS, setOwnProviderKey, validateLicense } from "../auth/license.js";
import { OutOfCreditsError } from "./errors.js";
import { persistSetting } from "../db/settings.js";
import { hasEntitlement } from "../auth/entitlements.js";
import { scriptedCredential } from "../hootie/scripted-model.js";

/** Which key a model call uses, and where it goes. */
export interface ModelCredential {
  apiKey: string;
  baseUrl: string | null;
  /** own = the customer's key (unmetered); promptowl = the licence gateway (credits). */
  source: "own" | "promptowl";
  /** The gateway's default model name (PromptOwl team names, e.g. "default-claude/…"). */
  defaultModel: string | null;
}

/** Env names a nest stores its own Anthropic credential under (agent runs). */
export const OWN_KEY_ENV = ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"] as const;

/** Model when the admin picked none and nothing else names one: Anthropic's id. */
export const DIRECT_DEFAULT_MODEL = "claude-sonnet-5";

/**
 * The server's own model gateway (byok): ANTHROPIC_BASE_URL + ANTHROPIC_API_KEY,
 * both set, used as a pair. Bedrock, Azure, Ollama… sit behind a LiteLLM here.
 * null when either half is missing or the licence lacks byok.
 */
export function serverGatewayCredential(): ModelCredential | null {
  return hasEntitlement("byok") ? serverGateway() : null;
}

function serverGateway(): ModelCredential | null {
  const key = process.env.ANTHROPIC_API_KEY;
  const baseUrl = config.ANTHROPIC_BASE_URL;
  return key && baseUrl ? { apiKey: key, baseUrl, source: "own", defaultModel: null } : null;
}

/**
 * The distill's key: own keys only, on every plan, never PromptOwl's gateway.
 * A self-hosted server takes the nest's own key, then the server's gateway.
 * The PromptOwl-hosted server (DISTILL_SERVER_KEY_ONLY) takes only the
 * server's gateway. null = no server distill (the agent prompt instead).
 */
export function distillCredential(nestEnv: Record<string, string> = {}): ModelCredential | null {
  if (!config.DISTILL_SERVER_KEY_ONLY && nestEnv.ANTHROPIC_API_KEY) {
    return { apiKey: nestEnv.ANTHROPIC_API_KEY, baseUrl: nestEnv.ANTHROPIC_BASE_URL || null, source: "own", defaultModel: null };
  }
  return serverGateway();
}

/**
 * Pricing spec §6.1/§9.3: own keys only with the `byok` licence feature
 * (Enterprise); otherwise PromptOwl's gateway, metered in credits. Order: a
 * nest's own key, then the server's own gateway, then PromptOwl's gateway
 * (where own-provider keys are picked per model, ownModelRoute). Key and URL
 * always come as a pair from one source. null = nothing to call with.
 */
export function resolveModelCredential(
  nestEnv: Record<string, string> = {},
): ModelCredential | null {
  if (hasEntitlement("byok") && nestEnv.ANTHROPIC_API_KEY) {
    return { apiKey: nestEnv.ANTHROPIC_API_KEY, baseUrl: nestEnv.ANTHROPIC_BASE_URL || null, source: "own", defaultModel: null };
  }
  const server = serverGatewayCredential();
  if (server) return server;
  const gateway = getModelGateway();
  return gateway
    ? { apiKey: gateway.key, baseUrl: gateway.baseUrl, source: "promptowl", defaultModel: gateway.defaultModel }
    : // Test servers only (HOOTIE_SCRIPTED_MODEL): the scripted model, last.
      scriptedCredential();
}

/**
 * The one credits gate (S2): a call that would spend PromptOwl credits while
 * the licence owner's wallet is empty is refused before it is made. Own keys
 * (a nest's, the server's gateway, own-provider keys) never are, and no
 * wallet from PromptOwl (an older one) gates nothing.
 */
export function assertCredits(credential: ModelCredential): void {
  if (credential.source === "promptowl" && getCredits()?.empty) throw new OutOfCreditsError();
}

/**
 * A bare server Anthropic key (no gateway URL) moved into PromptOwl's model
 * gateway (an own-provider key, like OpenAI). Boot hands a stored one over
 * once, then drops it here. Without byok it stays put, unused, until the
 * licence has it.
 */
export async function moveStoredAnthropicKey(): Promise<void> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key || !hasEntitlement("byok")) return;
  // Paired with a gateway URL it is the server's own gateway key (often a
  // LiteLLM virtual key): it stays here and never goes to PromptOwl.
  if (config.ANTHROPIC_BASE_URL) return;
  const refused = await setOwnProviderKey("claude", key);
  if (refused) {
    console.warn(`[license] could not move the stored Anthropic key to the model gateway: ${refused}`);
    return;
  }
  await persistSetting("ANTHROPIC_API_KEY", null);
  delete process.env.ANTHROPIC_API_KEY;
  await validateLicense({ forceFresh: true });
  console.log("[license] stored Anthropic key moved to the model gateway (Settings → Hootie → Model keys)");
}

/** "default-openai/gpt-4o" → "openai": the provider is the group's last dash part. */
const providerOf = (callModel: string): string | null => {
  const slash = callModel.indexOf("/");
  return slash > 0 ? callModel.slice(0, slash).split("-").pop() || null : null;
};

/** For the model picker's groups: a gateway id's provider, else a bare claude name's, else "other". */
export const modelProvider = (id: string): string =>
  providerOf(id) ?? (/^claude/i.test(id) ? "claude" : "other");

/**
 * With byok, a call whose provider has an own key (Settings → Other model
 * providers) goes on that key, renamed onto the licence's own model group:
 * "default-openai/gpt-4o" → "community-<licence>-openai/gpt-4o" (the own model
 * is a provider wildcard, so any of its model names works). null = keep today's key.
 */
export function ownModelRoute(callModel: string): { credential: ModelCredential; model: string } | null {
  if (!hasEntitlement("byok")) return null;
  const own = getOwnGateway();
  const provider = providerOf(callModel);
  // Only providers an admin can add a key for. ponytail: the provider is the
  // group's last dash part (PromptOwl's groups are "<instance>-<provider>"), so a
  // group like "team-azure-openai" would read as openai; match exact groups if one appears.
  if (!own || !provider || !(OWN_KEY_PROVIDERS as readonly string[]).includes(provider)) return null;
  const group = own.models.filter((m) => m.includes("/")).map((m) => m.slice(0, m.indexOf("/"))).find((g) => providerOf(`${g}/`) === provider);
  if (!group) return null;
  return {
    credential: { apiKey: own.key, baseUrl: own.baseUrl, source: "own", defaultModel: null },
    model: `${group}/${callModel.slice(callModel.indexOf("/") + 1)}`,
  };
}

/**
 * The key and model name one call uses, as Hootie picks them: a nest's own key
 * or the server's own gateway keeps the call; on PromptOwl's gateway, a provider
 * the admin added their own key for runs on that key, else on credits.
 */
export async function resolveModelCall(base: ModelCredential, picked: string): Promise<{ credential: ModelCredential; model: string }> {
  const model = await resolveGatewayModel(base, picked);
  return (base.source === "promptowl" && ownModelRoute(model)) || { credential: base, model };
}

/** For logs: which key a call uses and why; the key only by its last 4 characters. */
export function credentialLabel(c: ModelCredential): string {
  const via =
    c.source === "promptowl"
      ? "promptowl-credits"
      : getOwnGateway()?.key === c.apiKey
        ? "own-provider(LiteLLM)"
        : c.apiKey === process.env.ANTHROPIC_API_KEY && c.baseUrl === config.ANTHROPIC_BASE_URL
          ? "server-gateway"
          : "nest-key";
  return `key=${via} …${c.apiKey.slice(-4)} base=${c.baseUrl || "anthropic"}`;
}

/** "default-claude/claude-sonnet-5" → "claude-sonnet-5": PromptOwl's instance prefix off. */
export function bareModelName(id: string): string {
  const i = id.indexOf("/");
  return i >= 0 ? id.slice(i + 1) : id;
}

/**
 * The model Hootie asks for, as people see and store it (no instance prefix):
 * the admin's pick (Settings → Hootie), else the efficient default — never the
 * gateway's default (pricing spec: it decides how far credits go).
 */
export function hootieModel(_credential?: ModelCredential | null): string {
  return process.env.HOOTIE_MODEL || DIRECT_DEFAULT_MODEL;
}

/** Model ids a credential's endpoint lists (`/v1/models`), cached 5 min per key. */
const listCache = new Map<string, { at: number; ids: string[] }>();
export async function listCredentialModels(credential: ModelCredential): Promise<string[]> {
  const base = (credential.baseUrl || "https://api.anthropic.com").replace(/\/+$/, "");
  const cacheKey = `${base}|${credential.apiKey}`;
  const hit = listCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.ids;
  const res = await fetch(`${base}/v1/models`, {
    headers: {
      // Anthropic reads x-api-key; LiteLLM accepts the bearer form too.
      "x-api-key": credential.apiKey,
      authorization: `Bearer ${credential.apiKey}`,
      "anthropic-version": "2023-06-01",
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`model list answered ${res.status}`);
  const body = (await res.json()) as { data?: Array<{ id?: unknown }> };
  const ids = (body.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string");
  listCache.set(cacheKey, { at: Date.now(), ids });
  return ids;
}

/**
 * The name to send. On PromptOwl's gateway a stored "claude-sonnet-5" becomes
 * the team's "default-claude/claude-sonnet-5" (the prefix is PromptOwl's
 * instance name and can change, so it is looked up, never stored). A name that
 * already carries a prefix, and any own-key (byok) call, go as given.
 */
export async function resolveGatewayModel(credential: ModelCredential, name: string): Promise<string> {
  if (credential.source !== "promptowl" || name.includes("/")) return name;
  if (credential.defaultModel && bareModelName(credential.defaultModel) === name) {
    return credential.defaultModel;
  }
  try {
    return (await listCredentialModels(credential)).find((id) => bareModelName(id) === name) ?? name;
  } catch {
    return name; // the gateway's own error will name the model
  }
}
