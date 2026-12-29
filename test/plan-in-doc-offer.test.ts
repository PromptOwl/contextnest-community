/** What a selection can become, and which copy of a repeated line it is (PR 806 review B2). */
import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { selectionOffer } from "../ui/src/components/MarkdownEditor/extensions/PlanInDoc";

const schema = getSchema([StarterKit, TaskList, TaskItem.configure({ nested: true })]);
const p = (t: string) => schema.node("paragraph", null, t ? [schema.text(t)] : []);
const h = (t: string) => schema.node("heading", { level: 2 }, [schema.text(t)]);
const list = (...items: string[]) =>
  schema.node("taskList", null, items.map((t) => schema.node("taskItem", { checked: false }, [p(t)])));
const doc = schema.node("doc", null, [
  h("Notes"),
  list("Write tests", "Ship it"),
  h("Notes"),
  list("Write tests", "[[nodes/a|Done one]]", ""),
]);

/** Select the whole text of the `n`th text node reading `text`. */
function select(text: string, n: number) {
  let at = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text === text && --n === 0) at = pos;
  });
  return EditorState.create({ doc, selection: TextSelection.create(doc, at, at + text.length) });
}

describe("selectionOffer", () => {
  it("names the second copy of a repeated line", () => {
    expect(selectionOffer(select("Write tests", 2))).toEqual({ lines: ["- [ ] Write tests"], heading: null, nth: [2] });
    expect(selectionOffer(select("Write tests", 1)).nth).toEqual([1]);
  });
  it("names the second copy of a repeated heading", () => {
    expect(selectionOffer(select("Notes", 2))).toEqual({ lines: [], heading: "Notes", nth: [2] });
  });
  it("offers nothing for a line already linked", () => {
    expect(selectionOffer(select("[[nodes/a|Done one]]", 1)).lines).toEqual([]);
  });
});
