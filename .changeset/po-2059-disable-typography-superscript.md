---
"@promptowl/contextnest-community": patch
---

Disable TipTap `Typography` auto-conversion of `^2` → `²` and `^3` → `³` so LaTeX caret notation is preserved in the Rich editor (po-2059).

- In `ui/src/components/MarkdownEditor/MarkdownEditor.tsx`, configure `Typography.configure({ superscriptTwo: false, superscriptThree: false })`.
