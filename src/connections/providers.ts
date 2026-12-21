/** The connection providers. To add one: write it and add it to the list. */
import { githubProvider } from "./github/provider.js";
import { googleProvider } from "./google/drive.js";

export interface ConnectionProvider {
  /** "github" | "google". The id is in the routes and in the rows. */
  id: string;
  /** The server has the credentials. */
  enabled(): boolean;
  authorizeUrl(state: string): string;
  /** Turns the code into a connection, or asks for one more provider page. */
  complete(code: string): Promise<{ accountId: string; accountLabel: string; data: unknown; secret?: string } | { next: string }>;
  /** The provider page where a person adds or removes access. */
  manageUrl(): string;
  /** Each read checks the access at the provider, so the connection never needs a check in the browser. */
  liveCheck?: boolean;
}

export const PROVIDERS: ConnectionProvider[] = [githubProvider, googleProvider];

export const providerById = (id: string): ConnectionProvider | undefined => PROVIDERS.find((p) => p.id === id);
