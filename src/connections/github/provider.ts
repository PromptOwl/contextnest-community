/** The GitHub provider: a GitHub App, authorized by the person. */
import { config } from "../../config.js";
import type { ConnectionProvider } from "../providers.js";
import { gh } from "./api.js";
import { callbackUrl, exchangeOAuthCode, githubEnabled, readSnapshot } from "./app.js";

const installUrl = () => `https://github.com/apps/${encodeURIComponent(config.GITHUB_APP_SLUG ?? "")}/installations/new`;

export const githubProvider: ConnectionProvider = {
  id: "github",
  enabled: githubEnabled,
  authorizeUrl(state) {
    const url = new URL("https://github.com/login/oauth/authorize");
    url.searchParams.set("client_id", config.GITHUB_APP_CLIENT_ID ?? "");
    url.searchParams.set("redirect_uri", callbackUrl());
    url.searchParams.set("state", state);
    return url.toString();
  },
  async complete(code) {
    const { token, keep } = await exchangeOAuthCode(code);
    const user = await gh<{ id: number; login: string }>("/user", { token });
    const data = await readSnapshot(token);
    if (!data) return { next: installUrl() };
    return { accountId: String(user.id), accountLabel: user.login, data, secret: keep };
  },
  manageUrl: installUrl,
};
