import crypto from "node:crypto";

import { getProject } from "@/server/db/projects";
import {
  getVideoAsset,
  listVideoScenes,
  updateVideoSceneClassification,
} from "@/server/db/videos";
import { getCanvasObjects, replaceCanvasObjects } from "@/server/db/canvas";
import { getAsset } from "@/server/db/assets";

export const runtime = "nodejs";

const CARD_WIDTH = 400;
const CARD_HEIGHT = 310;
const CARD_SPACING = 60;

export async function POST(
  req: Request,
  ctx: { params: Promise<{ projectId: string; assetId: string }> }
) {
  const { projectId, assetId } = await ctx.params;
  const project = getProject(projectId);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  const videoAsset = getVideoAsset(assetId);
  if (!videoAsset)
    return Response.json({ error: "Video not found" }, { status: 404 });

  if (videoAsset.status !== "done") {
    return Response.json(
      { error: "Video processing not complete" },
      { status: 400 }
    );
  }

  const scenes = listVideoScenes(assetId);
  if (scenes.length === 0) {
    return Response.json({ error: "No scenes detected" }, { status: 400 });
  }

  // Accept optional layout params
  const body = await req.json().catch(() => ({}));
  const originX = body.originX ?? 0;
  const originY = body.originY ?? 0;

  // Get existing canvas objects to merge with
  const existingObjects = getCanvasObjects(projectId);
  const maxZ = existingObjects.reduce(
    (max, o) => Math.max(max, o.z_index),
    0
  );

  const newObjects = scenes.map((scene, i) => {
    const objId = crypto.randomUUID();

    // Update the scene with its canvas object ID
    updateVideoSceneClassification({
      sceneId: scene.id,
      canvasObjectId: objId,
    });

    const asset = scene.frame_asset_id
      ? getAsset(scene.frame_asset_id)
      : null;

    return {
      id: objId,
      type: "shot_card" as const,
      asset_id: scene.frame_asset_id,
      x: originX + i * (CARD_WIDTH + CARD_SPACING),
      y: originY,
      scale_x: 1,
      scale_y: 1,
      rotation: 0,
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
      z_index: maxZ + 1 + i,
      props_json: JSON.stringify({
        video_asset_id: assetId,
        scene_id: scene.id,
        scene_index: scene.scene_index,
        shot_type: scene.shot_type,
        shot_type_name: scene.shot_type_name,
        duration_seconds: scene.duration_seconds,
        start_time: scene.start_time,
        end_time: scene.end_time,
        description: scene.description,
        transition_type: scene.transition_type,
        frame_thumb_url: asset?.thumb_url ?? null,
        frame_storage_url: asset?.storage_url ?? null,
      }),
    };
  });

  // Merge new shot cards with existing objects
  replaceCanvasObjects({
    projectId,
    objects: [...existingObjects, ...newObjects],
  });

  return Response.json({
    ok: true,
    placedCount: newObjects.length,
    objectIds: newObjects.map((o) => o.id),
  });
}
