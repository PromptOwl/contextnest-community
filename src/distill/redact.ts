/**
 * Secret and personal data redaction, ported from promptOwl
 * (lib/distill/guards.ts). It runs on source text before a model call and on
 * model output before a write. The text is untrusted, so each pattern has
 * bounds: no pattern may scan the rest of the text from each position.
 */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  // To the end of the text when the key is cut: half of a key is still a key.
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g, "[REDACTED_PRIVATE_KEY]"],
  [/\b(?:sk-[A-Za-z0-9]{20,}|sk-(?:ant|proj|svcacct|admin)-[A-Za-z0-9_-]{20,300}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,})/g, "[REDACTED_KEY]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]"],
  [/\bAIza[0-9A-Za-z_-]{35}/g, "[REDACTED_KEY]"],
  [/\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,300}/g, "[REDACTED_GH_TOKEN]"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,300}/g, "[REDACTED_SLACK_TOKEN]"],
  [/\beyJ[A-Za-z0-9_-]{8,2000}\.[A-Za-z0-9_-]{8,4000}\.[A-Za-z0-9_-]{8,2000}/g, "[REDACTED_JWT]"],
  [/\b\d{3}-\d{2}-\d{4}\b/g, "[REDACTED_SSN]"],
  [/\b(?:npm_[A-Za-z0-9]{30,300}|glpat-[A-Za-z0-9_-]{20,300})/g, "[REDACTED_KEY]"],
  [/https:\/\/hooks\.slack\.com\/[A-Za-z0-9_/-]{10,300}/g, "[REDACTED_SLACK_WEBHOOK]"],
  [/\bBearer\s{1,20}[A-Za-z0-9._~+/=-]{16,}/gi, "[REDACTED_SECRET]"],
  // `PASSWORD=x`, `"client_secret": "x"`, `AWS_SECRET_ACCESS_KEY = 'x'`. A quoted value goes to its closing quote.
  [
    /(?:password|passwd|secret|api[_-]?key|access[_-]?token|bearer)[A-Za-z0-9_-]{0,40}['"]?\s{0,20}[:=]\s{0,20}(?:"[^"\n]{6,500}"|'[^'\n]{6,500}'|['"]?[A-Za-z0-9._\-/+=]{6,})/gi,
    "[REDACTED_SECRET]",
  ],
  [/\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}\b/g, "[email-redacted]"],
];

export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}
