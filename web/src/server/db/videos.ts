import type { VideoAssetRow, VideoSceneRow } from "./types";
import { getDb } from "./db";

export function insertVideoAsset(args: {
  assetId: string;
  sourceType: "file" | "url";
  sourceUrl?: string | null;
}): VideoAssetRow {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO video_assets (asset_id, source_type, source_url, status, progress_pct, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', 0, ?, ?)`
  ).run(args.assetId, args.sourceType, args.sourceUrl ?? null, now, now);
  return getVideoAsset(args.assetId)!;
}

export function getVideoAsset(assetId: string): VideoAssetRow | null {
  const db = getDb();
  return (
    (db
      .prepare("SELECT * FROM video_assets WHERE asset_id = ?")
      .get(assetId) as VideoAssetRow | undefined) ?? null
  );
}

export function updateVideoAssetStatus(args: {
  assetId: string;
  status: VideoAssetRow["status"];
  progressPct?: number;
  errorMessage?: string | null;
  sceneCount?: number | null;
  durationSeconds?: number | null;
  fps?: number | null;
  resolutionW?: number | null;
  resolutionH?: number | null;
}) {
  const db = getDb();
  const now = new Date().toISOString();
  const sets: string[] = ["status = ?", "updated_at = ?"];
  const vals: (string | number | null)[] = [args.status, now];

  if (args.progressPct !== undefined) {
    sets.push("progress_pct = ?");
    vals.push(args.progressPct);
  }
  if (args.errorMessage !== undefined) {
    sets.push("error_message = ?");
    vals.push(args.errorMessage);
  }
  if (args.sceneCount !== undefined) {
    sets.push("scene_count = ?");
    vals.push(args.sceneCount);
  }
  if (args.durationSeconds !== undefined) {
    sets.push("duration_seconds = ?");
    vals.push(args.durationSeconds);
  }
  if (args.fps !== undefined) {
    sets.push("fps = ?");
    vals.push(args.fps);
  }
  if (args.resolutionW !== undefined) {
    sets.push("resolution_w = ?");
    vals.push(args.resolutionW);
  }
  if (args.resolutionH !== undefined) {
    sets.push("resolution_h = ?");
    vals.push(args.resolutionH);
  }

  vals.push(args.assetId);
  db.prepare(
    `UPDATE video_assets SET ${sets.join(", ")} WHERE asset_id = ?`
  ).run(...vals);
}

export function insertVideoScene(args: {
  id: string;
  assetId: string;
  sceneIndex: number;
  startTime: number;
  endTime: number;
  durationSeconds: number;
  frameAssetId?: string | null;
  shotType?: string | null;
  shotTypeName?: string | null;
  description?: string | null;
  transitionType?: string | null;
}): VideoSceneRow {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO video_scenes (
      id, asset_id, scene_index, start_time, end_time, duration_seconds,
      frame_asset_id, shot_type, shot_type_name, description, transition_type,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    args.id,
    args.assetId,
    args.sceneIndex,
    args.startTime,
    args.endTime,
    args.durationSeconds,
    args.frameAssetId ?? null,
    args.shotType ?? null,
    args.shotTypeName ?? null,
    args.description ?? null,
    args.transitionType ?? null,
    now,
    now
  );
  return getVideoScene(args.id)!;
}

export function getVideoScene(sceneId: string): VideoSceneRow | null {
  const db = getDb();
  return (
    (db
      .prepare("SELECT * FROM video_scenes WHERE id = ?")
      .get(sceneId) as VideoSceneRow | undefined) ?? null
  );
}

export function listVideoScenes(assetId: string): VideoSceneRow[] {
  const db = getDb();
  return db
    .prepare(
      "SELECT * FROM video_scenes WHERE asset_id = ? ORDER BY scene_index ASC"
    )
    .all(assetId) as VideoSceneRow[];
}

export function updateVideoSceneClassification(args: {
  sceneId: string;
  frameAssetId?: string | null;
  shotType?: string | null;
  shotTypeName?: string | null;
  description?: string | null;
  transitionType?: string | null;
  canvasObjectId?: string | null;
}) {
  const db = getDb();
  const now = new Date().toISOString();
  const sets: string[] = ["updated_at = ?"];
  const vals: (string | number | null)[] = [now];

  if (args.frameAssetId !== undefined) {
    sets.push("frame_asset_id = ?");
    vals.push(args.frameAssetId);
  }
  if (args.shotType !== undefined) {
    sets.push("shot_type = ?");
    vals.push(args.shotType);
  }
  if (args.shotTypeName !== undefined) {
    sets.push("shot_type_name = ?");
    vals.push(args.shotTypeName);
  }
  if (args.description !== undefined) {
    sets.push("description = ?");
    vals.push(args.description);
  }
  if (args.transitionType !== undefined) {
    sets.push("transition_type = ?");
    vals.push(args.transitionType);
  }
  if (args.canvasObjectId !== undefined) {
    sets.push("canvas_object_id = ?");
    vals.push(args.canvasObjectId);
  }

  vals.push(args.sceneId);
  db.prepare(
    `UPDATE video_scenes SET ${sets.join(", ")} WHERE id = ?`
  ).run(...vals);
}
