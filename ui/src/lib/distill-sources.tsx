/**
 * The source tabs of the Distill page. To add a source: write one panel and
 * add one entry here. The page shell does not change.
 */
import type { ComponentType } from "react";
import { Github, Globe, HardDrive, Plug, Sparkles, type LucideIcon } from "lucide-react";
import { GdriveSourcePanel } from "../components/distill/GdriveSourcePanel";
import { GithubSourcePanel } from "../components/distill/GithubSourcePanel";
import { McpEndpointPanel } from "../components/distill/McpEndpointPanel";
import { SiteSourcePanel } from "../components/distill/SiteSourcePanel";

/** The `source` of POST /distill/jobs. */
export type DistillSourceInput = { kind: string } & Record<string, unknown>;

export interface SourcePanelProps {
  nestId: string | null;
  /** The name of the chosen nest, or null (a new nest, or none yet). */
  nestName: string | null;
  /** The form values that came back from a provider. */
  initial: { repo: string; ref: string };
  /** A distill runs or starts now. */
  busy: boolean;
  /** The last refusal, when the panel can offer a next step for its code. */
  problem: { code: string | null } | null;
  onStart: (source: DistillSourceInput) => void;
  /** The text of the submit button. Default: "Distill". */
  submitLabel?: string;
}

export interface DistillSourceEntry {
  kind: string;
  label: string;
  icon: LucideIcon;
  Panel: ComponentType<SourcePanelProps>;
  /** The tab only shows how to distill from an agent: it has no form, so no Repeat. */
  noForm?: boolean;
}

export const distillSources: DistillSourceEntry[] = [
  { kind: "github", label: "GitHub", icon: Github, Panel: GithubSourcePanel },
  { kind: "site", label: "Site", icon: Globe, Panel: SiteSourcePanel },
  { kind: "gdrive", label: "Google Drive", icon: HardDrive, Panel: GdriveSourcePanel },
  { kind: "mcp", label: "MCP", icon: Plug, Panel: McpEndpointPanel, noForm: true },
];

/** The icon of a job or schedule by its source kind. */
export const sourceIcon = (kind: string): LucideIcon => distillSources.find((s) => s.kind === kind)?.icon ?? Sparkles;
