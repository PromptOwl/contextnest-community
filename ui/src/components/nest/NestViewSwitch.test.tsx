/**
 * The nest's one switch (PO-1627, One nest shape story 1). Static render, like
 * the other component tests here: which views it offers, which is selected,
 * and the Stream count.
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NestViewSwitch } from "./NestViewSwitch";

const noop = () => {};
const tabs = (html: string) => [...html.matchAll(/data-testid="nest-view-(chat|documents|stream)"/g)].map((m) => m[1]);
const selected = (html: string) => [...html.matchAll(/aria-selected="true"[^>]*data-testid="nest-view-(\w+)"/g)].map((m) => m[1]);

describe("the nest view switch", () => {
  it("EX-6: Given a member (a read-only one too) who has the nest's chat, then Chat, Documents and Stream, in that order", () => {
    const html = renderToStaticMarkup(<NestViewSwitch value="documents" chatAvailable onSelect={noop} />);
    expect(tabs(html)).toEqual(["chat", "documents", "stream"]);
    expect(html).toContain('role="tablist"');
    expect(html).not.toContain("Setup");
  });

  it("EX-1: Given the nest opened on Chat, then Chat is the selected view", () => {
    expect(selected(renderToStaticMarkup(<NestViewSwitch value="chat" chatAvailable onSelect={noop} />))).toEqual(["chat"]);
  });

  it("EX-2: Given the nest opened on Documents, then Documents is selected", () => {
    expect(selected(renderToStaticMarkup(<NestViewSwitch value="documents" chatAvailable onSelect={noop} />))).toEqual(["documents"]);
  });

  it("Given someone without the nest's chat (not a member, or chat off), then no Chat", () => {
    expect(tabs(renderToStaticMarkup(<NestViewSwitch value="documents" chatAvailable={false} onSelect={noop} />))).toEqual(["documents", "stream"]);
  });

  it("Given Setup open, then none of the three is selected", () => {
    expect(selected(renderToStaticMarkup(<NestViewSwitch value={null} chatAvailable onSelect={noop} />))).toEqual([]);
  });

  it("Given nothing waits, then Stream has no count; given two, then 2", () => {
    expect(renderToStaticMarkup(<NestViewSwitch value="documents" chatAvailable onSelect={noop} />)).not.toContain("nest-view-stream-count");
    const html = renderToStaticMarkup(<NestViewSwitch value="documents" chatAvailable streamCount={2} onSelect={noop} />);
    expect(html).toMatch(/data-testid="nest-view-stream-count"[^>]*>2</);
  });

  it("Red team: Given someone who reads the nest only through a share grant, then no Stream (the server gives them none)", () => {
    const html = renderToStaticMarkup(<NestViewSwitch value="documents" chatAvailable={false} streamAvailable={false} onSelect={noop} />);
    expect(tabs(html)).toEqual(["documents"]);
  });
});
