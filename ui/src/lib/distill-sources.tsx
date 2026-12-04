/**
 * The source tabs of the Distill page. To add a source: write one panel and
 * add one entry here. The page shell does not change.
 */
import type { ComponentType } from "react";
import { Github, Globe, Plug, type LucideIcon } from "lucide-react";
import { GithubSourcePanel } from "../components/distill/GithubSourcePanel";
import { McpSourcePanel } from "../components/distill/McpSourcePanel";
import { SiteSourcePanel } from "../components/distill/SiteSourcePanel";

/** The `source` of POST /distill/jobs. */
export type DistillSourceInput = { kind: string } & Record<string, unknown>;

export interface SourcePanelProps {
  nestId: string | null;
  /** The form values that came back from a provider. */
  initial: { repo: string; ref: string };
  /** A distill runs or starts now. */
  busy: boolean;
  /** The last refusal, when the panel can offer a next step for its code. */
  problem: { code: string | null } | null;
  onStart: (source: DistillSourceInput) => void;
}

export interface DistillSourceEntry {
  kind: string;
  label: string;
  icon: LucideIcon;
  Panel: ComponentType<SourcePanelProps>;
}

export const distillSources: DistillSourceEntry[] = [
  { kind: "github", label: "GitHub", icon: Github, Panel: GithubSourcePanel },
  { kind: "site", label: "Site", icon: Globe, Panel: SiteSourcePanel },
  { kind: "mcp", label: "MCP", icon: Plug, Panel: McpSourcePanel },
];
