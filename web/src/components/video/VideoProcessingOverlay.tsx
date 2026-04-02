"use client";

import { useEffect, useRef } from "react";

type VideoJob = {
  assetId: string;
  status: string;
  progressPct: number;
  sceneCount: number | null;
};

const STATUS_LABELS: Record<string, string> = {
  pending: "Queued…",
  downloading: "Downloading video…",
  detecting: "Detecting scenes…",
  extracting: "Extracting frames…",
  classifying: "Classifying shots…",
  done: "Done!",
  failed: "Failed",
};

export function VideoProcessingOverlay(props: {
  projectId: string;
  jobs: VideoJob[];
  onJobUpdate: (assetId: string, update: Partial<VideoJob>) => void;
  onJobDone: (assetId: string) => void;
  onJobRemove: (assetId: string) => void;
}) {
  const { projectId, jobs, onJobUpdate, onJobDone, onJobRemove } = props;
  const intervalsRef = useRef<Map<string, ReturnType<typeof setInterval>>>(new Map());

  useEffect(() => {
    // Start polling for each active job
    for (const job of jobs) {
      if (job.status === "done" || job.status === "failed") continue;
      if (intervalsRef.current.has(job.assetId)) continue;

      const id = setInterval(async () => {
        try {
          const res = await fetch(
            `/api/projects/${projectId}/videos/${job.assetId}/progress`
          );
          if (!res.ok) return;
          const data = await res.json();
          onJobUpdate(job.assetId, {
            status: data.status,
            progressPct: data.progressPct ?? 0,
            sceneCount: data.sceneCount ?? null,
          });

          if (data.status === "done") {
            clearInterval(intervalsRef.current.get(job.assetId)!);
            intervalsRef.current.delete(job.assetId);
            onJobDone(job.assetId);
          }
          if (data.status === "failed") {
            clearInterval(intervalsRef.current.get(job.assetId)!);
            intervalsRef.current.delete(job.assetId);
          }
        } catch {
          // ignore
        }
      }, 2000);
      intervalsRef.current.set(job.assetId, id);
    }

    return () => {
      // Cleanup intervals for removed jobs
      for (const [assetId, id] of intervalsRef.current.entries()) {
        if (!jobs.some((j) => j.assetId === assetId)) {
          clearInterval(id);
          intervalsRef.current.delete(assetId);
        }
      }
    };
  }, [jobs, projectId, onJobUpdate, onJobDone]);

  const activeJobs = jobs.filter((j) => j.status !== "done" || Date.now() < Date.now() + 3000);
  if (activeJobs.length === 0) return null;

  return (
    <div className="pointer-events-auto absolute bottom-4 right-4 z-50 flex flex-col gap-2">
      {jobs.map((job) => (
        <div
          key={job.assetId}
          className="flex w-72 flex-col gap-1.5 rounded-xl border border-white/10 bg-black/80 px-4 py-3 text-sm text-zinc-200 shadow-xl backdrop-blur"
        >
          <div className="flex items-center justify-between">
            <span className="font-medium">
              {STATUS_LABELS[job.status] ?? job.status}
            </span>
            {job.sceneCount != null && job.sceneCount > 0 && (
              <span className="text-xs text-zinc-400">
                {job.sceneCount} scene{job.sceneCount !== 1 ? "s" : ""}
              </span>
            )}
            {(job.status === "done" || job.status === "failed") && (
              <button
                onClick={() => onJobRemove(job.assetId)}
                className="ml-2 text-xs text-zinc-500 hover:text-zinc-300"
              >
                ✕
              </button>
            )}
          </div>
          <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-800">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                job.status === "failed" ? "bg-red-500" : "bg-blue-500"
              }`}
              style={{ width: `${Math.min(job.progressPct, 100)}%` }}
            />
          </div>
          {job.status === "done" && (
            <button
              onClick={async () => {
                try {
                  await fetch(
                    `/api/projects/${projectId}/videos/${job.assetId}/storyboard`,
                    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }
                  );
                  // Reload page to pick up new canvas objects
                  window.location.reload();
                } catch {
                  // ignore
                }
              }}
              className="mt-1 rounded-lg bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-500"
            >
              Place on Canvas
            </button>
          )}
          {job.status === "failed" && (
            <button
              onClick={async () => {
                try {
                  await fetch(
                    `/api/projects/${projectId}/videos/${job.assetId}/retry`,
                    { method: "POST" }
                  );
                  onJobUpdate(job.assetId, { status: "pending", progressPct: 0 });
                } catch {
                  // ignore
                }
              }}
              className="mt-1 rounded-lg bg-zinc-700 px-3 py-1 text-xs font-medium text-zinc-200 hover:bg-zinc-600"
            >
              Retry
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
