import { getProject } from "@/server/db/projects";
import { getVideoAsset, updateVideoAssetStatus } from "@/server/db/videos";

export const runtime = "nodejs";

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ projectId: string; assetId: string }> }
) {
  const { projectId, assetId } = await ctx.params;
  const project = getProject(projectId);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  const videoAsset = getVideoAsset(assetId);
  if (!videoAsset)
    return Response.json({ error: "Video not found" }, { status: 404 });

  if (videoAsset.status !== "failed") {
    return Response.json(
      { error: "Video is not in failed state" },
      { status: 400 }
    );
  }

  updateVideoAssetStatus({
    assetId,
    status: "pending",
    progressPct: 0,
    errorMessage: null,
  });

  return Response.json({ ok: true, status: "pending" });
}
