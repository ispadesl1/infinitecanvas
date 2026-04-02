import { getProject } from "@/server/db/projects";
import { getVideoAsset, listVideoScenes } from "@/server/db/videos";

export const runtime = "nodejs";

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ projectId: string; assetId: string }> }
) {
  const { projectId, assetId } = await ctx.params;
  const project = getProject(projectId);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  const videoAsset = getVideoAsset(assetId);
  if (!videoAsset)
    return Response.json({ error: "Video not found" }, { status: 404 });

  const scenes = listVideoScenes(assetId);
  return Response.json({ scenes, totalScenes: scenes.length });
}
