import Typography from "@tiptap/extension-typography";

/**
 * Smart typography: -- → em-dash, (c) → ©, -> → →, smart quotes, etc.
 * ^2 / ^3 stay as typed, so LaTeX such as $x^2$ is never rewritten (po-2059).
 */
export const SmartTypography = Typography.configure({
  superscriptTwo: false,
  superscriptThree: false,
});
