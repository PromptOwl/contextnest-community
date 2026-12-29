/**
 * Attributes that keep credential managers out of a field that is not the
 * user's own login (server secrets, filters). Left alone, Chrome reads a
 * `type="password"` box as a login form: it fills the saved password there
 * and the saved username into the nearest text box.
 *
 * Three opt-outs because they honour different things:
 *   - autoComplete="new-password": the only value Chrome/Safari respect on a
 *     password input; plain "off" is ignored there by design.
 *   - data-1p-ignore / data-lpignore: 1Password and LastPass ignore the
 *     autocomplete attribute entirely and need their own vendor opt-out.
 */
export const noAutofill = (type: string) =>
  ({
    autoComplete: type === "password" ? "new-password" : "off",
    "data-1p-ignore": true,
    "data-lpignore": "true",
    "data-form-type": "other",
  }) as const;
