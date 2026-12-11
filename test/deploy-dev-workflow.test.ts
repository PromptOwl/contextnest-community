import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

/**
 * The dev deploy (.github/workflows/deploy-dev.yml) signs in to Google Cloud
 * with Workload Identity Federation, not a stored key. These checks keep the
 * parts that make that safe: only a run on development can sign in, the run
 * asks GitHub for an OIDC token and nothing more, no key is read from secrets,
 * and the action's credentials file never goes into the image.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const text = readFileSync(join(repoRoot, ".github/workflows/deploy-dev.yml"), "utf8");
const wf = yaml.load(text) as any;
const job = wf.jobs.deploy;
const steps: any[] = job.steps;
const indexOfUses = (prefix: string) => steps.findIndex((s) => String(s.uses ?? "").startsWith(prefix));

describe("deploy-dev workflow: Google Cloud sign-in without a stored key", () => {
  it("runs when development changes and by hand, never for a pull request", () => {
    expect(wf.on.push.branches).toEqual(["development"]);
    expect(wf.on).toHaveProperty("workflow_dispatch");
    expect(wf.on).not.toHaveProperty("pull_request");
    expect(wf.on).not.toHaveProperty("pull_request_target");
  });

  it("deploys only from development, also when started by hand", () => {
    expect(job.if).toContain("github.ref == 'refs/heads/development'");
  });

  it("asks GitHub for an OIDC token and read access, nothing more", () => {
    expect(job.permissions).toEqual({ contents: "read", "id-token": "write" });
  });

  it("reads no Google key from secrets", () => {
    expect(text).not.toMatch(/secrets\.GCP_/);
    expect(text).not.toContain("GCP_DEV_SA_KEY");
    expect(text).not.toContain("activate-service-account");
  });

  it("signs in with the workload identity provider as the deployer, before gcloud or docker runs", () => {
    const auth = indexOfUses("google-github-actions/auth@");
    expect(auth).toBeGreaterThan(-1);
    expect(steps[auth].with.workload_identity_provider).toBe("${{ env.WIF_PROVIDER }}");
    expect(steps[auth].with.service_account).toBe("${{ env.DEPLOYER_SA }}");
    expect(steps[auth].with).not.toHaveProperty("credentials_json");
    expect(auth).toBeLessThan(indexOfUses("google-github-actions/setup-gcloud@"));
    const firstCli = steps.findIndex((s) => /\b(gcloud|docker)\b/.test(String(s.run ?? "")));
    expect(auth).toBeLessThan(firstCli);
  });

  it("names a default provider and deployer, each overridable by a repository variable", () => {
    expect(job.env.WIF_PROVIDER).toMatch(
      /^\$\{\{ vars\.GCP_DEV_WIF_PROVIDER \|\| 'projects\/\d+\/locations\/global\/workloadIdentityPools\/github-actions\/providers\/contextnest-community' \}\}$/,
    );
    expect(job.env.DEPLOYER_SA).toMatch(/^\$\{\{ vars\.GCP_DEV_DEPLOYER_SA \|\| '[^']+@theowl-462315\.iam\.gserviceaccount\.com' \}\}$/);
  });

  it("documents the provider condition that limits sign-in to this repository on development", () => {
    expect(text).toContain("assertion.repository_id == '1220325855' && assertion.ref == 'refs/heads/development'");
  });

  it("keeps the auth action's credentials file out of the Docker build", () => {
    const ignore = readFileSync(join(repoRoot, ".dockerignore"), "utf8").split("\n").map((l) => l.trim());
    expect(ignore).toContain("gha-creds-*.json");
  });
});
