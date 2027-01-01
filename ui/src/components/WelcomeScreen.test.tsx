import { describe, it, expect, vi, afterEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider, QueryObserver, focusManager } from "@tanstack/react-query";
import type { OnboardingState } from "../lib/onboarding";
import { FIRST_RUN_PROGRESS_KEY, nextScreenNest, writeFirstRunProgress, type FirstRunProgress } from "../lib/first-run";

// The final first-run flow: what the welcome screen shows before anyone clicks.
// The step logic is unit-tested in lib/first-run.test.ts; this renders the screen.

vi.mock("../lib/analytics", () => ({ track: () => {} }));

import { OtherToolPanel, WelcomeScreen, putOnboardingState } from "./WelcomeScreen";

const base: OnboardingState = {
  enabled: true,
  show: true,
  first_run: true,
  shared_nests: 0,
  dismissed: false,
  nest: null,
  can_create_nest: true,
  suggested_nest_name: "Pia's nest",
  server_url: "https://nest.promptowl.ai",
  open_mode: false,
  mcp_oauth_enabled: true,
  hootie_enabled: true,
  distill: { enabled: true, model_available: true, mode: "server" },
  connectors: {
    slack: { configured: false, can_connect: false, connected: false, admin_settings_path: null, reason: "A server admin must configure Slack first.", disclosure: "", contacts: [] },
  },
  sources: { github: false, gdrive: false },
};

const nest = (createdAt: string) => ({
  id: "n1",
  name: "Pia's nest",
  mcp_url: "https://nest.promptowl.ai/nests/n1/mcp",
  server_mcp_url: "https://nest.promptowl.ai/mcp",
  created_at: createdAt,
});

const render = (state: OnboardingState) => {
  const qc = new QueryClient();
  qc.setQueryData(["recipes"], { recipes: [] });
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <WelcomeScreen state={state} logoUrl="/logo.svg" userName="Pia Park" onOpenNest={() => {}} onManageKeys={() => {}} onClosed={() => {}} />
    </QueryClientProvider>,
  );
};

const order = (html: string, words: string[]) => words.map((w) => html.indexOf(w));

describe("the welcome screen, final flow", () => {
  it("EX-1 opens on Start with your website for a first run, with the six roles and every later step named in order", () => {
    const html = render(base);
    expect(html).toContain("Welcome, Pia");
    expect(html).toContain('data-testid="welcome-website"');
    for (const r of ["Developer", "Marketer", "Product", "Strategy", "Operations", "Service"]) expect(html).toContain(`>${r}<`);
    expect(html).toContain("Build my nest");
    const at = order(html, [
      "Start with your website",
      "Watch it learn",
      "Check five facts",
      "Ask it something",
      "Pick what this nest is for",
      "Where else should your nest learn from?",
      "Connect your AI tool",
      "Invite a reviewer",
    ]);
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // No checklist before there is a nest, and no jargon on the first screen.
    expect(html).not.toContain('data-testid="setup-checklist"');
    expect(html).not.toMatch(/\bMCP\b|harness|governance|Distill a source/);
  });

  it("EX-12 shows the setup checklist once the nest exists", () => {
    const html = render({ ...base, nest: nest(new Date().toISOString()) });
    expect(html).toContain('data-testid="setup-checklist"');
    for (const l of ["Add your website", "Add more sources", "Connect your AI tool", "Ask your first question"]) expect(html).toContain(l);
    expect(html).toContain("Read my website");
  });

  it("EX-13 suggests Slack only once the nest is a few days old", () => {
    expect(render({ ...base, nest: nest(new Date().toISOString()) })).not.toContain('data-testid="welcome-later"');
    expect(render({ ...base, nest: nest(new Date(Date.now() - 4 * 86_400_000).toISOString()) })).toContain('data-testid="welcome-later"');
  });

  it("tells someone who cannot create a nest who can", () => {
    const html = render({ ...base, can_create_nest: false });
    expect(html).toContain("Only a server admin can create nests on this server.");
    expect(html).not.toContain('data-testid="welcome-website"');
  });

  it("keeps Skip and Done, which the e2e suite and the gate rely on", () => {
    const html = render(base);
    expect(html).toContain('data-testid="welcome-screen"');
    expect(html).toContain('data-testid="welcome-skip"');
    expect(html).toContain('data-testid="welcome-done"');
  });
});

describe("one AI tool's panel in the connect step", () => {
  const panel = (id: string, over: Partial<OnboardingState> = {}) =>
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <OtherToolPanel id={id} state={{ ...base, nest: nest(new Date().toISOString()), ...over }} onManageKeys={() => {}} />
      </QueryClientProvider>,
    );

  it("EX-24 keeps a coding agent's key steps, and the button that makes a key, folded under the sign-in steps", () => {
    const [steps, fallback] = panel("codex").split('data-testid="other-tool-key-codex"');
    expect(steps).toContain("codex mcp add contextnest");
    expect(steps).not.toContain("Create an API key");
    expect(fallback).toContain("Use an API key instead.");
    expect(fallback).toContain("https://nest.promptowl.ai/nests/n1/mcp");
    expect(fallback).toContain("Create an API key");
    expect(panel("chatgpt")).not.toContain("other-tool-key-");
  });
  it("EX-25 EX-26 offers a key up front when sign-in is off, and none in open mode", () => {
    const keyed = panel("codex", { mcp_oauth_enabled: false });
    expect(keyed).toContain("Create an API key");
    expect(keyed).not.toContain("other-tool-key-");
    expect(panel("codex", { open_mode: true })).not.toContain("API key");
  });
  it("EX-27 waits for a read from the tool that is open", () => {
    expect(panel("antigravity")).toContain('data-testid="connection-antigravity"');
  });
});

// ─── PO-1977: the flow's progress, Watch it learn and the recipe step (EX-16 to EX-18) ──
//
// node has no sessionStorage: each test stubs one for "this tab". A static
// render shows only the open step and runs no effects, so a kept record is
// the way to open a later step here.

const PIA = "pia@firstrun.test";

/** This tab's sessionStorage, in memory. */
function tab() {
  const map = new Map<string, string>();
  const store = { getItem: vi.fn((k: string) => map.get(k) ?? null), setItem: vi.fn((k: string, v: string) => void map.set(k, String(v))) };
  vi.stubGlobal("sessionStorage", store);
  return { map, store };
}

/** What the screen kept after website, role Marketer, Build my nest (agent mode) and Ask Hootie. */
const kept = (over: Partial<FirstRunProgress> = {}): FirstRunProgress => ({
  who: PIA,
  nest: "n1",
  step: "ask",
  reached: ["website", "learn", "check", "ask"],
  done: ["website", "learn"],
  site: "acme.com",
  role: "Marketer",
  jobId: null,
  agentPrompt: { reason: "This server has no model key.", prompt: "Read https://acme.com/ into the nest." },
  verdicts: {},
  asked: true,
  pickedRecipe: null,
  uploaded: 0,
  invited: null,
  connectSince: new Date(Date.now() - 60_000).toISOString(),
  ...over,
});

/** Keep a record in the tab the way the screen does. Before PO-1977 there is no writer, so the tab stays empty. */
const keep = (t: ReturnType<typeof tab>, p: FirstRunProgress) => writeFirstRunProgress?.(t.store, p);

const madeNest = (id = "n1", onboarding: boolean | undefined = true) => ({
  ...nest(new Date(Date.now() - 3_600_000).toISOString()),
  id,
  mcp_url: `https://nest.promptowl.ai/nests/${id}/mcp`,
  ...(onboarding === undefined ? {} : { onboarding }),
});

type Job = { status: "running" | "done" | "failed"; phase: string; done_steps: number; total_steps: number; nodes: Array<{ id: string; title: string }> };

const renderAs = (state: OnboardingState, userEmail: string | null | undefined, jobs: Record<string, Job> = {}, qc = new QueryClient()) => {
  qc.setQueryData(["recipes"], { recipes: ["product-factory", "gtm-factory", "operations", "ideation", "blank"].map((id) => ({ id })) });
  for (const [id, j] of Object.entries(jobs)) {
    qc.setQueryData(["onboarding", "distill", id], {
      job: { id, nest_id: state.nest?.id ?? "", url: "https://acme.com/", source_kind: "site", error: null, error_code: null, created_at: new Date().toISOString(), ...j },
    });
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <WelcomeScreen
        state={state}
        logoUrl="/logo.svg"
        userName="Pia Park"
        userEmail={userEmail}
        onOpenNest={() => {}}
        onOpenDocument={() => {}}
        onManageKeys={() => {}}
        onClosed={() => {}}
      />
    </QueryClientProvider>,
  );
};

/** One attribute of the element that carries a test id, in any attribute order. */
const attr = (html: string, testId: string, name: string) => {
  const tag = html.match(new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? "";
  return tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? null;
};
const stepState = (html: string, id: string) => attr(html, `welcome-step-${id}`, "data-state");
/** The markup of one step. */
const stepHtml = (html: string, id: string) => html.split("<section").find((part) => part.includes(`data-testid="welcome-step-${id}"`)) ?? "";

const CARDS = ["product-factory", "gtm-factory", "operations", "ideation", "blank"];

describe("PO-1977 the welcome screen keeps its progress in this tab", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("EX-16 opens again on the step the person reached, with Add your website and Ask your first question ticked and Run go-to-market pre-selected", () => {
    // Given Pia entered a website, picked Marketer, pressed Build my nest and then Ask Hootie.
    const t = tab();
    keep(t, kept());
    // When she comes back to the welcome screen in the same tab.
    const html = renderAs({ ...base, first_run: false, nest: madeNest() }, PIA);
    // Then the checklist still ticks the website and the question, and Ask it something is open.
    expect(attr(html, "checklist-website", "data-done")).toBe("true");
    expect(attr(html, "checklist-asked", "data-done")).toBe("true");
    expect(stepState(html, "ask")).toBe("open");
    expect(stepState(html, "website")).not.toBe("open");
    // And step 5 pre-selects Run go-to-market, the Marketer card.
    keep(t, kept({ step: "recipe", reached: ["website", "learn", "check", "ask", "recipe"], done: ["website", "learn", "ask"] }));
    const atRecipe = renderAs({ ...base, first_run: false, nest: madeNest() }, PIA);
    expect(stepState(atRecipe, "recipe")).toBe("open");
    expect(attr(atRecipe, "welcome-recipe-gtm-factory", "aria-checked")).toBe("true");
  });

  it("EX-16 (job) shows the kept job's progress in Watch it learn, and its facts in Check five facts once it is done", () => {
    // Given a site is being read (a server distill job runs).
    const t = tab();
    keep(t, kept({ step: "learn", reached: ["website", "learn"], done: ["website"], jobId: "job-1", agentPrompt: null, asked: false }));
    // When Pia leaves and comes back in the same tab.
    const running = renderAs({ ...base, first_run: false, nest: madeNest() }, PIA, {
      "job-1": { status: "running", phase: "extracting", done_steps: 1, total_steps: 4, nodes: [] },
    });
    // Then Watch it learn shows that job's progress again.
    const learn = stepHtml(running, "learn");
    expect(learn).toContain('data-testid="distill-progress"');
    expect(learn).toContain("Extracting (1 of 3 parts)");
    expect(stepState(running, "learn")).toBe("open");
    expect(attr(running, "checklist-website", "data-done")).toBe("true");
    // And once the job is done, its facts show in step 3.
    keep(t, kept({ step: "check", reached: ["website", "learn", "check"], done: ["website", "learn"], jobId: "job-1", agentPrompt: null, asked: false }));
    const done = renderAs({ ...base, first_run: false, nest: madeNest() }, PIA, {
      "job-1": { status: "done", phase: "done", done_steps: 4, total_steps: 4, nodes: [{ id: "f1", title: "Pricing" }, { id: "f2", title: "Team" }] },
    });
    const check = stepHtml(done, "check");
    expect(check).toContain('data-testid="fact-f1"');
    expect(check).toContain('data-testid="fact-f2"');
    expect(stepState(done, "check")).toBe("open");
  });

  it("EX-16 (edit) keeps each fact's Looks right or Remove after Edit opened the document", () => {
    // Given Pia approved one fact, removed one, and pressed Edit on the third (the document opened).
    const t = tab();
    keep(t, kept({ step: "check", reached: ["website", "learn", "check"], done: ["website", "learn"], jobId: "job-1", agentPrompt: null, asked: false, verdicts: { f1: "approved", f2: "removed" } }));
    // When she comes back.
    const html = renderAs({ ...base, first_run: false, nest: madeNest() }, PIA, {
      "job-1": { status: "done", phase: "done", done_steps: 4, total_steps: 4, nodes: [{ id: "f1", title: "Pricing" }, { id: "f2", title: "Team" }, { id: "f3", title: "Offices" }] },
    });
    // Then nothing she did is lost.
    expect(attr(html, "fact-f1", "data-verdict")).toBe("approved");
    expect(attr(html, "fact-f2", "data-verdict")).toBe("removed");
    expect(attr(html, "fact-f3", "data-verdict")).toBe("");
    expect(stepHtml(html, "check")).toContain("1 approved, 1 removed, 1 to go.");
    expect(stepState(html, "check")).toBe("open");
  });

  it("EX-16 (other person) shows none of another person's or another nest's progress", () => {
    // Given progress was kept for Pia and nest n1 in this tab (and Pia on n1 gets it back).
    const t = tab();
    keep(t, kept());
    expect(stepState(renderAs({ ...base, first_run: false, nest: madeNest() }, PIA), "ask")).toBe("open");
    // When Omar signs in in the same tab, the screen works on another nest, or does not know who is signed in.
    for (const [who, nestId] of [["omar@firstrun.test", "n1"], [PIA, "n2"], [undefined, "n1"]] as const) {
      const html = renderAs({ ...base, first_run: false, nest: madeNest(nestId) }, who);
      // Then none of Pia's progress shows: the screen opens on Start with your website.
      expect(stepState(html, "website"), `${who} on ${nestId}`).toBe("open");
      expect(stepState(html, "ask"), `${who} on ${nestId}`).not.toBe("open");
      expect(attr(html, "checklist-website", "data-done"), `${who} on ${nestId}`).toBe("false");
      expect(attr(html, "checklist-asked", "data-done"), `${who} on ${nestId}`).toBe("false");
    }
  });

  it("EX-16 (bad storage) opens on Start with your website when storage throws", () => {
    const state: OnboardingState = { ...base, first_run: false, nest: madeNest() };
    // Storage that throws on each read.
    const getItem = vi.fn(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.stubGlobal("sessionStorage", { getItem, setItem: vi.fn() });
    let html = "";
    expect(() => (html = renderAs(state, PIA))).not.toThrow();
    expect(stepState(html, "website")).toBe("open");
    // The screen did try to read its progress, so this is the bad-storage path.
    expect(getItem).toHaveBeenCalled();
    expect(getItem).toHaveBeenCalledWith(FIRST_RUN_PROGRESS_KEY);
    vi.unstubAllGlobals();

    // Storage that holds unreadable data.
    const t = tab();
    t.map.set(FIRST_RUN_PROGRESS_KEY, "{not json");
    expect(() => (html = renderAs(state, PIA))).not.toThrow();
    expect(stepState(html, "website")).toBe("open");
    expect(t.store.getItem).toHaveBeenCalledWith(FIRST_RUN_PROGRESS_KEY);
    vi.unstubAllGlobals();

    // The storage property itself throws (a blocked browser).
    let touched = 0;
    const had = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      get() {
        touched++;
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
    try {
      expect(() => (html = renderAs(state, PIA))).not.toThrow();
      expect(stepState(html, "website")).toBe("open");
      expect(touched).toBeGreaterThan(0);
    } finally {
      if (had) Object.defineProperty(globalThis, "sessionStorage", had);
      else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    }
  });
});

describe("PO-1977 the recipe step and Watch it learn on a reopened screen", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("EX-17 shows no recipe cards and no Set up my nest for a nest this step cannot set up, with one line and Continue", () => {
    // Given Pia's screen nest was made with New nest (not by Build my nest).
    const t = tab();
    keep(t, kept({ step: "recipe", reached: ["website", "learn", "check", "ask", "recipe"], done: [], agentPrompt: null, asked: false, role: null }));
    // When she opens step 5, Pick what this nest is for.
    const html = renderAs({ ...base, first_run: false, recipe_set: false, nest: madeNest("n1", false) }, PIA);
    const recipe = stepHtml(html, "recipe");
    // Then one line says a recipe cannot be added here, and Continue goes on.
    expect(recipe).toContain('data-testid="welcome-recipe-elsewhere"');
    expect(stepState(html, "recipe")).toBe("open");
    expect(recipe).toContain("Continue");
    // And there are no recipe cards and no Set up my nest.
    for (const id of CARDS) expect(recipe).not.toContain(`data-testid="welcome-recipe-${id}"`);
    expect(recipe).not.toContain("Set up my nest");
    // The onboarding nest keeps its cards and Set up my nest (unchanged).
    const own = stepHtml(renderAs({ ...base, first_run: false, recipe_set: false, nest: madeNest("n1", true) }, PIA), "recipe");
    for (const id of CARDS) expect(own).toContain(`data-testid="welcome-recipe-${id}"`);
    expect(own).toContain("Set up my nest");
    expect(own).not.toContain('data-testid="welcome-recipe-elsewhere"');
  });

  it("EX-18 says no website is being read, offers Read my website and a way on, and shows no progress bar", () => {
    // Given the screen has a nest, and in this tab no site is being read and no agent prompt was given.
    const t = tab();
    keep(t, kept({ step: "learn", reached: ["website", "learn", "check", "ask", "recipe", "sources", "connect", "invite"], done: [], jobId: null, agentPrompt: null, asked: false }));
    // When Pia opens Watch it learn.
    const html = renderAs({ ...base, first_run: false, nest: madeNest() }, PIA);
    const learn = stepHtml(html, "learn");
    // Then it says no website is being read now, with Read my website and a way to go on.
    expect(learn).toContain('data-testid="welcome-learn-idle"');
    expect(stepState(html, "learn")).toBe("open");
    expect(learn).toContain("Read my website");
    expect((learn.match(/<button/g) ?? []).length).toBeGreaterThanOrEqual(2);
    // And no "Starting" progress bar.
    expect(learn).not.toContain('data-testid="distill-progress"');
    expect(learn).not.toContain(">Starting<");
  });

  it("EX-18 (job) shows the progress bar while a job runs", () => {
    // Given a distill job runs.
    const t = tab();
    keep(t, kept({ step: "learn", reached: ["website", "learn"], done: ["website"], jobId: "job-1", agentPrompt: null, asked: false }));
    // When Pia opens Watch it learn.
    const html = renderAs({ ...base, first_run: false, nest: madeNest() }, PIA, {
      "job-1": { status: "running", phase: "fetching", done_steps: 0, total_steps: 4, nodes: [] },
    });
    const learn = stepHtml(html, "learn");
    // Then the progress bar shows, as today, and not the idle line.
    expect(learn).toContain('data-testid="distill-progress"');
    expect(stepState(html, "learn")).toBe("open");
    expect(learn).toContain("Reading the source");
    expect(learn).not.toContain('data-testid="welcome-learn-idle"');
  });
});

describe("PO-1977 Watch it learn when a read of the kept job fails (QA fix)", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A client whose job query is in error state after a failed read, with or without the job data it had.
   *  retryOnMount off: a static render then shows the settled error state, not a new first load. */
  const failedRead = (jobId: string, job: Job | null) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } });
    const q = qc.getQueryCache().build(qc, { queryKey: ["onboarding", "distill", jobId] });
    q.setState({
      ...q.state,
      status: "error",
      error: new Error("502 Bad Gateway"),
      errorUpdatedAt: Date.now(),
      ...(job
        ? {
            data: { job: { id: jobId, nest_id: "n1", url: "https://acme.com/", source_kind: "site", error: null, error_code: null, created_at: new Date().toISOString(), ...job } },
            dataUpdatedAt: Date.now(),
          }
        : {}),
    });
    return qc;
  };

  it("EX-18 (job) keeps the progress bar when one read of the running job fails but its data is known, and says nothing is being read only when no job data is known", () => {
    // Given a distill job runs and the screen keeps its id.
    const t = tab();
    keep(t, kept({ step: "learn", reached: ["website", "learn"], done: ["website"], jobId: "job-1", agentPrompt: null, asked: false }));
    const state: OnboardingState = { ...base, first_run: false, nest: madeNest() };
    // When one poll of the job fails (502) after the running job was read.
    const html = renderAs(state, PIA, {}, failedRead("job-1", { status: "running", phase: "extracting", done_steps: 1, total_steps: 4, nodes: [] }));
    const learn = stepHtml(html, "learn");
    // Then Watch it learn still shows the job's progress, not the idle line.
    expect(stepState(html, "learn")).toBe("open");
    expect(learn).toContain('data-testid="distill-progress"');
    expect(learn).toContain("Extracting (1 of 3 parts)");
    expect(learn).not.toContain('data-testid="welcome-learn-idle"');
    // When the read fails and no job data is known (the job is gone).
    const lost = stepHtml(renderAs(state, PIA, {}, failedRead("job-1", null)), "learn");
    // Then it says no website is being read, with no progress bar.
    expect(lost).toContain('data-testid="welcome-learn-idle"');
    expect(lost).not.toContain('data-testid="distill-progress"');
  });
});

// ─── PO-1977: QA recheck B2, a read of GET /onboarding that answers after Build my nest ──
//
// A real QueryClient, no DOM: the gate remounts the screen when the cache's nest
// changes (nextScreenNest), so the cache after a late answer decides the screen.

describe("PO-1977 a read of the onboarding state that answers after Build my nest (QA recheck)", () => {
  /** A read of ["onboarding"] in flight, which answers only when the test says so
   *  (a GET /onboarding that started before Build my nest). prefetchQuery never
   *  rejects, so a cancelled read gives no unhandled rejection. */
  const slowRead = (qc: QueryClient) => {
    let answer!: (s: OnboardingState) => void;
    const held = new Promise<OnboardingState>((r) => (answer = r));
    const done = qc.prefetchQuery({ queryKey: ["onboarding"], queryFn: () => held });
    return { answer, done };
  };
  const cacheNest = (qc: QueryClient) => qc.getQueryData<OnboardingState>(["onboarding"])?.nest?.id ?? null;
  /** Let a write that the late answer causes land before the Then. */
  const settle = () => new Promise((r) => setTimeout(r, 0));

  const before: OnboardingState = { ...base, nest: null };
  const built: OnboardingState = { ...base, first_run: false, nest: madeNest("n1") };

  it("EX-16 (job) a read that started before Build my nest cannot put the older state back, so the open screen keeps the build", async () => {
    // The race this guards against: a plain cache write while the read is in flight is overwritten.
    const plain = new QueryClient();
    plain.setQueryData(["onboarding"], before);
    const plainRead = slowRead(plain);
    plain.setQueryData(["onboarding"], built);
    plainRead.answer(before);
    await plainRead.done;
    await settle();
    expect(cacheNest(plain), "the fixture makes the race").toBeNull();

    // Given the open screen has no nest yet, and a read of GET /onboarding is in flight.
    const qc = new QueryClient();
    qc.setQueryData(["onboarding"], before);
    let gate = nextScreenNest({ nest: null, key: 0 }, cacheNest(qc));
    const read = slowRead(qc);
    expect(qc.isFetching({ queryKey: ["onboarding"] })).toBe(1);
    // When Build my nest writes the new state, and then the older read answers.
    await putOnboardingState(qc, built);
    gate = nextScreenNest(gate, cacheNest(qc));
    expect(gate).toEqual({ nest: "n1", key: 0 });
    read.answer(before);
    await read.done;
    await settle();
    // Then the cache keeps the new state.
    expect(cacheNest(qc), "the nest Build my nest made is still in the cache").toBe("n1");
    expect(qc.getQueryData(["onboarding"])).toEqual(built);
    // And the gate keeps the open screen (same key, no remount), so the build is not lost.
    expect(nextScreenNest(gate, cacheNest(qc))).toBe(gate);

    // And with no read in flight, the write lands as it is.
    const idle = new QueryClient();
    await putOnboardingState(idle, built);
    expect(idle.getQueryData(["onboarding"])).toEqual(built);
  });

  /** The gate's reader: a QueryObserver with useOnboarding's options. Each read it
   *  starts is held until the test answers it (a GET that started before Build my nest). */
  const gateObserver = (qc: QueryClient) => {
    const held: Array<(s: OnboardingState) => void> = [];
    const observer = new QueryObserver<OnboardingState>(qc, {
      queryKey: ["onboarding"],
      queryFn: () => new Promise<OnboardingState>((r) => held.push(r)),
      staleTime: 60_000,
    });
    const unsubscribe = observer.subscribe(() => {});
    return { observer, unsubscribe, answerLast: (s: OnboardingState) => held[held.length - 1](s), reads: () => held.length };
  };
  const stale = { updatedAt: Date.now() - 120_000 };

  it("EX-16 (job) a read the gate's observer started (on mount, on focus, or the first load) cannot put the older state back either", async () => {
    // The race this guards against: a plain cache write while the observer's read is in flight is overwritten.
    const plain = new QueryClient();
    plain.setQueryData(["onboarding"], before, stale);
    const plainGate = gateObserver(plain);
    expect(plain.isFetching({ queryKey: ["onboarding"] }), "the observer reads on mount").toBe(1);
    plain.setQueryData(["onboarding"], built);
    plainGate.answerLast(before);
    await settle();
    expect(cacheNest(plain), "the fixture makes the race").toBeNull();
    plainGate.unsubscribe();

    // Mount read. Given the gate mounts on stale data (no nest), and its read is in flight.
    const qc = new QueryClient();
    qc.mount();
    qc.setQueryData(["onboarding"], before, stale);
    const gate = gateObserver(qc);
    try {
      expect(qc.isFetching({ queryKey: ["onboarding"] }), "mount read in flight").toBe(1);
      // When Build my nest writes the new state, and then the older read answers.
      await putOnboardingState(qc, built);
      gate.answerLast(before);
      await settle();
      // Then the cache and the gate keep the new state.
      expect(qc.getQueryData(["onboarding"]), "after the mount read").toEqual(built);
      expect(gate.observer.getCurrentResult().data?.nest?.id, "the gate sees the nest after the mount read").toBe("n1");

      // Focus read. Given the screen has no nest yet and the state is stale, and the window gets focus.
      qc.setQueryData(["onboarding"], before, stale);
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await settle();
      expect(qc.isFetching({ queryKey: ["onboarding"] }), "focus read in flight").toBe(1);
      const focusReads = gate.reads();
      // When Build my nest writes the new state, and then the focus read answers.
      await putOnboardingState(qc, built);
      gate.answerLast(before);
      await settle();
      // Then the cache and the gate keep the new state.
      expect(gate.reads(), "the focus read was the last read").toBe(focusReads);
      expect(qc.getQueryData(["onboarding"]), "after the focus read").toEqual(built);
      expect(gate.observer.getCurrentResult().data?.nest?.id, "the gate sees the nest after the focus read").toBe("n1");
    } finally {
      gate.unsubscribe();
      focusManager.setFocused(undefined);
      qc.unmount();
    }

    // First load. Given the gate mounts with no data at all, and its first read is in flight.
    const fresh = new QueryClient();
    const first = gateObserver(fresh);
    expect(fresh.isFetching({ queryKey: ["onboarding"] }), "first load in flight").toBe(1);
    expect(first.observer.getCurrentResult().status).toBe("pending");
    // When Build my nest writes the new state, and then the first read answers with the older state.
    await putOnboardingState(fresh, built);
    first.answerLast(before);
    await settle();
    // Then the query ends with the written state: success, not stuck pending, and not fetching.
    expect(fresh.getQueryState(["onboarding"])).toMatchObject({ status: "success", fetchStatus: "idle", data: built });
    expect(first.observer.getCurrentResult()).toMatchObject({ status: "success", fetchStatus: "idle", data: built });
    first.unsubscribe();
  });
});
