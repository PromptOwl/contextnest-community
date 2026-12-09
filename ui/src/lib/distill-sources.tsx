/**
 * The source tabs of the Distill page. To add a source: write one panel and
 * add one entry here. The page shell does not change.
 */
import type { ComponentType } from "react";
import { Github, Globe, HardDrive, Plug, Sparkles, type LucideIcon } from "lucide-react";
import { GdriveSourcePanel } from "../components/distill/GdriveSourcePanel";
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
  /** The text of the submit button. Default: "Distill". */
  submitLabel?: string;
  /** The form saves a schedule: the server must read the source. */
  repeat?: boolean;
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
  { kind: "gdrive", label: "Google Drive", icon: HardDrive, Panel: GdriveSourcePanel },
  { kind: "mcp", label: "MCP", icon: Plug, Panel: McpSourcePanel },
];

/** The icon of a job or schedule by its source kind. "mcp_server" is a mode of the MCP tab. */
export const sourceIcon = (kind: string): LucideIcon => distillSources.find((s) => s.kind === (kind === "mcp_server" ? "mcp" : kind))?.icon ?? Sparkles;
