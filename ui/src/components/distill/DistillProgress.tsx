/** The progress of one distill, and the prompt when the server has no model. The welcome screen and the Distill page use both. */
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import * as api from "../../lib/api";
import { distillProgress } from "../../lib/onboarding";
import { Progress } from "@/components/ui/progress";
import { CopyButton } from "@/components/ui/copy-button";
import { cn } from "@/lib/utils";

/** One job, polled while it runs. */
export function useDistillJob(jobId: string | null) {
  return useQuery({
    queryKey: ["onboarding", "distill", jobId],
    queryFn: () => api.getDistillJob(jobId!),
    enabled: !!jobId,
    refetchInterval: (q) => {
      if (q.state.data) return q.state.data.job.status === "running" ? 1_500 : false;
      // No read has worked yet: go on after a server or network error, stop on a refusal (4xx).
      const status = (q.state.error as api.ApiError | null)?.status;
      return status && status < 500 ? false : 1_500;
    },
  });
}

/** `children` shows when the job is done. */
export function DistillProgress({ job, children }: { job: api.DistillJobView | undefined; children?: ReactNode }) {
  const progress = distillProgress(job);
  return (
    <div className="space-y-1.5" role="status" data-testid="distill-progress">
      <Progress value={progress.percent} aria-label="Distill progress" />
      <p className={cn("text-xs", job?.status === "failed" ? "text-destructive" : "text-muted-foreground")}>{progress.label || "Starting"}</p>
      {job?.status === "done" && children}
    </div>
  );
}

export function DistillAgentPrompt({ reason, prompt }: { reason: string; prompt: string }) {
  return (
    <div className="space-y-1.5" data-testid="distill-agent-prompt">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{reason}</span>
        <CopyButton text={prompt} variant="outline" className="h-7 px-2" label="Copy prompt" />
      </div>
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-muted p-3 font-mono text-xs">{prompt}</pre>
    </div>
  );
}
