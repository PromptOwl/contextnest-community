// PO-2022: pictures in a document load as they come into view, without
// blocking the page, so a long document with many screenshots opens at once.
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DocumentViewer } from "./DocumentViewer";

const render = (md: string) => renderToStaticMarkup(<DocumentViewer content={md} />);

describe("PO-2022 DocumentViewer images", () => {
  it("EX-2 a markdown image is lazy and decodes off the main thread", () => {
    const html = render("![shot](/nests/0918c6ae-07a2-4ba2-b0b8-cd8f254b23a2/assets/0f0e0d0c-0b0a-4908-8706-050403020100.png)");
    const img = html.match(/<img[^>]*>/)?.[0] ?? "";
    expect(img).toContain('loading="lazy"');
    expect(img).toContain('decoding="async"');
    expect(img).toContain('alt="shot"');
  });
});
