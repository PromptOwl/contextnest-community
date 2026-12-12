/**
 * PO-1700 (red team M1): a draft page drawn before anyone hosted it (the
 * confirm card's app preview, the artifact editor's live preview) is a
 * srcDoc frame, so it has no response headers. It must carry the hosted
 * artifact policy inside the document, from the one constant.
 */
import { describe, it, expect } from "vitest";
import {
  ARTIFACT_PREVIEW_SANDBOX,
  ARTIFACT_SANDBOX_CSP_NO_POPUPS,
  artifactPreviewDocument,
} from "../src/shared/artifact-sandbox.js";

const META = /^<meta http-equiv="Content-Security-Policy" content="([^"]*)">/;
const LEAKY = "<script>fetch('http://other.test/leak');new Image().src='http://other.test/img'</script>";

describe("PO-1700: a draft preview carries the hosted artifact policy", () => {
  it("EX-3: the policy is the first thing in a document with no doctype", () => {
    const doc = artifactPreviewDocument(`<html><body>${LEAKY}</body></html>`);
    expect(doc).toMatch(META);
    expect(doc.endsWith(`<html><body>${LEAKY}</body></html>`)).toBe(true);
  });

  it("EX-3: after the doctype when there is one, so the page stays in standards mode, and before anything else", () => {
    const doc = artifactPreviewDocument(`<!DOCTYPE html>\n<html><head><title>t</title></head><body>${LEAKY}</body></html>`);
    expect(doc.startsWith("<!DOCTYPE html><meta http-equiv=")).toBe(true);
    expect(doc.endsWith("\n<html><head><title>t</title></head><body>" + LEAKY + "</body></html>")).toBe(true);
    expect(doc.indexOf("<meta http-equiv=")).toBeLessThan(doc.indexOf("<html>"));
  });

  it("EX-1, EX-2: the policy closes the network, and is the hosted one minus the sandbox directive a meta can't carry", () => {
    const content = META.exec(artifactPreviewDocument("<p>x</p>"))![1];
    expect(content).toContain("default-src 'none'");
    expect(content).toContain("connect-src 'none'");
    expect(content).toContain("img-src data: blob:");
    expect(content).toContain("form-action 'none'");
    expect(content).not.toContain("sandbox");
    const hosted = ARTIFACT_SANDBOX_CSP_NO_POPUPS.split("; ");
    expect(content.split("; ")).toEqual(hosted.filter((d) => !d.startsWith("sandbox")));
  });

  it("a page can't push the policy out of the way: nothing it writes comes before it", () => {
    for (const html of [
      "<!-- <!doctype html> --><script>fetch('http://other.test')</script>",
      "<script>fetch('http://other.test')</script><!doctype html>",
      "﻿<head><script>fetch('http://other.test')</script></head>",
      `<!doctype html "><script>fetch('http://other.test')</script>">`,
    ]) {
      const doc = artifactPreviewDocument(html);
      expect(doc.indexOf("<meta http-equiv=")).toBeLessThan(doc.indexOf("<script"));
    }
  });

  it("the frame's sandbox is the hosted one: scripts and modals, no popups, never same-origin", () => {
    expect(ARTIFACT_PREVIEW_SANDBOX).toBe("allow-scripts allow-modals");
    expect(ARTIFACT_SANDBOX_CSP_NO_POPUPS.startsWith(`sandbox ${ARTIFACT_PREVIEW_SANDBOX};`)).toBe(true);
  });
});
