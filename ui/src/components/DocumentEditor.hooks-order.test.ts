/**
 * PO-1808 EX-3: a document whose load fails after the editor has mounted
 * shows "Document not found" and does not crash.
 *
 * The first render has `loading` true, so it runs every hook in the
 * component. When the load then fails, the next render takes the
 * "Document not found" early return. Any hook called after that return is
 * skipped on the second render, and React throws error #300 ("rendered fewer
 * hooks than expected"): the error boundary replaces the page with
 * "Something broke while rendering this page".
 *
 * The UI tests have no DOM to mount the editor in, so this test reads the
 * component with the TypeScript parser and checks the rule that makes the
 * failed load safe: no hook runs after any early return in DocumentEditor.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import ts from "typescript";

const file = new URL("./DocumentEditor.tsx", import.meta.url);
const source = ts.createSourceFile(
  "DocumentEditor.tsx",
  readFileSync(file, "utf8"),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);

function findComponent(): ts.FunctionDeclaration {
  let found: ts.FunctionDeclaration | undefined;
  source.forEachChild((n) => {
    if (ts.isFunctionDeclaration(n) && n.name?.text === "DocumentEditor") found = n;
  });
  if (!found?.body) throw new Error("DocumentEditor not found in DocumentEditor.tsx");
  return found;
}

const isNestedFunction = (n: ts.Node) =>
  ts.isFunctionDeclaration(n) ||
  ts.isFunctionExpression(n) ||
  ts.isArrowFunction(n) ||
  ts.isMethodDeclaration(n) ||
  ts.isClassLike(n);

/** Hook calls (`useX(...)`, `React.useX(...)`) that run during render, not inside callbacks. */
function hookCalls(node: ts.Node): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (isNestedFunction(n)) return;
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : "";
      if (/^use[A-Z0-9]/.test(name)) {
        const { line } = source.getLineAndCharacterOfPosition(n.getStart());
        out.push(`${name} (line ${line + 1})`);
      }
    }
    n.forEachChild(visit);
  };
  visit(node);
  return out;
}

/** True when a render-time statement can return (an early return), not counting nested functions. */
function canReturn(node: ts.Node): boolean {
  let hit = false;
  const visit = (n: ts.Node) => {
    if (hit || isNestedFunction(n)) return;
    if (ts.isReturnStatement(n)) {
      hit = true;
      return;
    }
    n.forEachChild(visit);
  };
  visit(node);
  return hit;
}

describe("DocumentEditor: a load that fails after mount (PO-1808)", () => {
  const body = findComponent().body!;
  const statements = [...body.statements];

  it("EX-3: shows the Document not found page from an early return once loading ends with loadFailed", () => {
    const notFound = statements.find(
      (s) =>
        ts.isIfStatement(s) &&
        /\bloadFailed\b/.test(s.expression.getText()) &&
        /!\s*loading\b/.test(s.expression.getText()) &&
        canReturn(s.thenStatement),
    ) as ts.IfStatement | undefined;
    expect(notFound, "the loadFailed early return").toBeDefined();
    const branch = notFound!.thenStatement.getText();
    expect(branch).toContain('data-testid="document-not-found"');
    expect(branch).toContain("Document not found");
    expect(branch).toContain("Try again");
    expect(branch).toMatch(/onClick=\{\(\) => void loadNode\(\)\}/);
  });

  it("EX-3: runs every hook before the first early return, so a failed load does not crash (React #300)", () => {
    const first = statements.findIndex((s) => !ts.isReturnStatement(s) && canReturn(s));
    expect(first, "an early return in DocumentEditor").toBeGreaterThanOrEqual(0);
    const after = statements.slice(first).flatMap(hookCalls);
    expect(after, "hooks called after an early return").toEqual([]);
  });

  it("still calls useViewAppMode, the hook PO-1613 added after the early return", () => {
    const all = statements.flatMap(hookCalls);
    expect(all.some((h) => h.startsWith("useViewAppMode "))).toBe(true);
  });
});
