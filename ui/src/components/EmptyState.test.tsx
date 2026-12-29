/**
 * PO-1853 EX-6 to EX-8: the one empty state. Nothing is blank, and nobody is
 * offered a step their role cannot take.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { EmptyState } from "./EmptyState";
import { stepsFor, type EmptyStep } from "@/lib/empty-state";

const HERE = dirname(fileURLToPath(import.meta.url));

const steps: EmptyStep[] = [
  { label: "Look around" },
  { label: "New document", need: "write" },
  { label: "Invite people", need: "admin" },
];

describe("PO-1853 EX-7: stepsFor keeps only the steps the role may take", () => {
  it("an owner gets every step", () => {
    expect(stepsFor(steps, "owner").map((s) => s.label)).toEqual(["Look around", "New document", "Invite people"]);
  });
  it("an editor gets the writing step, not Invite", () => {
    expect(stepsFor(steps, "write").map((s) => s.label)).toEqual(["Look around", "New document"]);
  });
  it("a reader, or a role not known yet, gets only the open step", () => {
    expect(stepsFor(steps, "read").map((s) => s.label)).toEqual(["Look around"]);
    expect(stepsFor(steps, undefined).map((s) => s.label)).toEqual(["Look around"]);
  });
});

describe("PO-1853 EX-6/EX-7: the component says the line and the steps that fit", () => {
  it("PO-1853 EX-6: a writer sees the line, the hint and the step", () => {
    const h = renderToStaticMarkup(
      <EmptyState title="Channels are where people talk." hint="Make one." readerHint="Ask an editor." steps={[{ label: "New channel", need: "write", onClick: () => {} }]} permission="write" />,
    );
    expect(h).toContain("Channels are where people talk.");
    expect(h).toContain("Make one.");
    expect(h).toContain("New channel");
    expect(h).not.toContain("Ask an editor.");
  });
  it("PO-1853 EX-7: a reader sees the line and the reader hint, no button", () => {
    const h = renderToStaticMarkup(
      <EmptyState title="Channels are where people talk." hint="Make one." readerHint="Ask an editor." steps={[{ label: "New channel", need: "write", onClick: () => {} }]} permission="read" />,
    );
    expect(h).toContain("Ask an editor.");
    expect(h).not.toContain("New channel");
    expect(h).not.toContain("<button");
  });
  it("PO-1853 EX-8: a link step renders as a link", () => {
    const h = renderToStaticMarkup(<EmptyState title="You have no nest yet." steps={[{ label: "Go to Nests", href: "/app/nests" }]} />);
    expect(h).toContain('href="/app/nests"');
  });
});

describe("PO-1853 EX-6 to EX-8: one empty state, no parallel copies", () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx$/.test(f) && !/\.test\.tsx$/.test(f)) files.push(p);
    }
  };
  walk(join(HERE, ".."));
  it("only components/EmptyState.tsx defines an EmptyState", () => {
    const defs = files.filter((f) => /export function EmptyState\b/.test(readFileSync(f, "utf8")));
    expect(defs.map((f) => f.replace(/\\/g, "/").replace(/.*\/src\//, "src/"))).toEqual(["src/components/EmptyState.tsx"]);
  });
  it("the Scope 2 screens draw it", () => {
    for (const f of [
      "components/DocStream.tsx",
      "components/nest/DocumentsHome.tsx",
      "components/nest/NestStream.tsx",
      "components/nest/NestAgents.tsx",
      "components/chat/ChatPage.tsx",
      "components/chat/ChatSidebar.tsx",
      "components/chat/Conversation.tsx",
      "components/chat/AgentsRoomPane.tsx",
      "components/MaturityBoard.tsx",
      "components/HootiePanel.tsx",
      "pages/app/my-work/page.tsx",
      "pages/app/chat/page.tsx",
    ]) {
      expect(readFileSync(join(HERE, "..", f), "utf8"), f).toMatch(/<EmptyState\b/);
    }
  });
});
