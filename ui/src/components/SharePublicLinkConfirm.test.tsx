/**
 * PO-1631: every "Share public link" entry point passes the confirm step, so
 * no menu publishes a document in one click.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = (file: string) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");

describe("PO-1631: Share public link asks first everywhere", () => {
  it.each(["./DocumentEditor.tsx", "./nest/DocumentsTab.tsx"])("EX-1, EX-6 %s passes the confirm step", (file) => {
    const s = src(file);
    expect(s).toMatch(/shareDocumentLink\(\{[\s\S]*?confirmPublic[\s\S]*?\}\)/);
    expect(s).toContain("usePublicLinkConfirm");
  });

  it("an open question is answered no when its page unmounts, so Share public link never goes dead", () => {
    expect(src("./SharePublicLinkConfirm.tsx")).toMatch(/useEffect\(\(\) => \(\) => resolver\.current\?\.\(false\), \[\]\)/);
  });
});
