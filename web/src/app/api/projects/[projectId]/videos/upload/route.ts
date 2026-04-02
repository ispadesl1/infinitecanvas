import crypto from "node:crypto";
import fs from "node:fs";

import { getProject } from "@/server/db/projects";
import { insertAsset, findAssetByProjectSha } from "@/server/db/assets";
import { insertVideoAsset } from "@/server/db/videos";
import {
  assetDiskPath,
  assetUrlPath,
  projectAssetsDir,
  projectVideosDir,
} from "@/server/storage/paths";

export const runtime = "nodejs";

function safeVideoExt(originalName: string, mimeType: string) {
  const ext = (originalName || "").split(".").pop()?.toLowerCase();
  if (ext && ["mp4", "mov", "avi", "mkv", "webm", "m4v"].includes(ext))
    return `.${ext}`;
  if (mimeType === "video/mp4") return ".mp4";
  if (mimeType === "video/quicktime") return ".mov";
  if (mimeType === "video/webm") return ".webm";
  return ".mp4";
}

export async function POST(
  req: Request,
  ctx: { params: Promise<{ projectId: string }> }
) {
  const { projectId } = await ctx.params;
  const project = getProject(projectId);
  if (!project) return Response.json({ error: "Not found" }, { status: 404 });

  const contentType = req.headers.get("content-type") || "";

  // URL submission (JSON body)
  if (contentType.includes("application/json")) {
    const body = await req.json().catch(() => null);
    if (!body?.url || typeof body.url !== "string") {
      return Response.json({ error: "Missing url field" }, { status: 400 });
    }

    const url = body.url.trim();
    const assetId = crypto.randomUUID();
    const now = new Date().toISOString();

    // Create a placeholder asset row for the video
    fs.mkdirSync(projectVideosDir(projectId), { recursive: true });

    insertAsset({
      id: assetId,
      project_id: projectId,
      original_name: url.split("/").pop()?.split("?")[0] || "video-from-url",
      mime_type: "video/mp4",
      byte_size: 0,
      sha256: crypto.createHash("sha256").update(url + now).digest("hex"),
      storage_path: "",
      storage_url: "",
      thumb_path: null,
      thumb_url: null,
      width: null,
      height: null,
      created_at: "",
    } as any);

    const videoAsset = insertVideoAsset({
      assetId,
      sourceType: "url",
      sourceUrl: url,
    });

    return Response.json({ assetId, videoAsset });
  }

  // File upload (multipart form data)
  if (contentType.includes("multipart/form-data")) {
    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    if (!file) {
      return Response.json({ error: "No file provided" }, { status: 400 });
    }

    const originalName = file.name || "upload.mp4";
    const mimeType = file.type || "video/mp4";
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");

    // Check for duplicate
    const existing = findAssetByProjectSha(projectId, sha256);
    if (existing) {
      const existingVideo = (await import("@/server/db/videos")).getVideoAsset(
        existing.id
      );
      return Response.json({ assetId: existing.id, videoAsset: existingVideo });
    }

    fs.mkdirSync(projectAssetsDir(projectId), { recursive: true });
    fs.mkdirSync(projectVideosDir(projectId), { recursive: true });

    const ext = safeVideoExt(originalName, mimeType);
    const finalFilename = `${sha256}${ext}`;
    const finalPath = assetDiskPath(projectId, finalFilename);
    fs.writeFileSync(finalPath, buffer);

    const assetId = crypto.randomUUID();
    insertAsset({
      id: assetId,
      project_id: projectId,
      original_name: originalName,
      mime_type: mimeType,
      byte_size: buffer.length,
      sha256,
      storage_path: finalPath,
      storage_url: assetUrlPath(projectId, finalFilename),
      thumb_path: null,
      thumb_url: null,
      width: null,
      height: null,
      created_at: "",
    } as any);

    const videoAsset = insertVideoAsset({
      assetId,
      sourceType: "file",
    });

    return Response.json({ assetId, videoAsset });
  }

  return Response.json({ error: "Unsupported content type" }, { status: 400 });
}
