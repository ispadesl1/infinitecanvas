#!/usr/bin/env python3
"""
Video scene detection worker.

Polls the shared SQLite DB for video_assets with status='pending' and processes them through:
1. Download (if URL source) via yt-dlp
2. Scene detection via PySceneDetect
3. Frame extraction via FFmpeg
4. Shot classification via Moondream/HuggingFace provider

Status transitions: pending -> downloading -> detecting -> extracting -> classifying -> done/failed
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
import datetime
import uuid
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple


def repo_root_from_here() -> str:
    return os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def default_db_path() -> str:
    return os.path.join(repo_root_from_here(), "data", "moondream.sqlite3")


def now_iso_utc() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


@dataclass
class VideoJob:
    asset_id: str
    project_id: str
    source_type: str
    source_url: Optional[str]
    storage_path: str
    status: str


def connect(db_path: str) -> sqlite3.Connection:
    con = sqlite3.connect(db_path)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    con.execute("PRAGMA busy_timeout = 5000")
    # Best-effort schema ensure so the worker can run before migrations.
    con.execute("""
        CREATE TABLE IF NOT EXISTS video_assets (
          asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
          source_type TEXT NOT NULL DEFAULT 'file',
          source_url TEXT,
          duration_seconds REAL,
          fps REAL,
          resolution_w INTEGER,
          resolution_h INTEGER,
          scene_count INTEGER,
          status TEXT NOT NULL DEFAULT 'pending',
          progress_pct REAL DEFAULT 0,
          error_message TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
    """)
    con.execute("""
        CREATE TABLE IF NOT EXISTS video_scenes (
          id TEXT PRIMARY KEY,
          asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
          scene_index INTEGER NOT NULL,
          start_time REAL NOT NULL,
          end_time REAL NOT NULL,
          duration_seconds REAL NOT NULL,
          frame_asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
          shot_type TEXT,
          shot_type_name TEXT,
          description TEXT,
          transition_type TEXT,
          canvas_object_id TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
    """)
    con.execute("CREATE INDEX IF NOT EXISTS video_scenes_asset_idx ON video_scenes(asset_id)")
    return con


def fetch_next_video_job(con: sqlite3.Connection) -> Optional[VideoJob]:
    row = con.execute("""
        SELECT va.asset_id, a.project_id, va.source_type, va.source_url, a.storage_path, va.status
        FROM video_assets va
        JOIN assets a ON a.id = va.asset_id
        WHERE va.status = 'pending'
        ORDER BY va.created_at ASC
        LIMIT 1
    """).fetchone()
    if not row:
        return None
    return VideoJob(
        asset_id=row["asset_id"],
        project_id=row["project_id"],
        source_type=row["source_type"],
        source_url=row["source_url"],
        storage_path=row["storage_path"],
        status=row["status"],
    )


def set_video_status(
    con: sqlite3.Connection,
    asset_id: str,
    status: str,
    progress_pct: float = 0,
    error_message: Optional[str] = None,
    **kwargs: Any,
) -> None:
    ts = now_iso_utc()
    sets = ["status = ?", "progress_pct = ?", "updated_at = ?"]
    vals: list = [status, progress_pct, ts]
    if error_message is not None:
        sets.append("error_message = ?")
        vals.append(error_message)
    for key in ("scene_count", "duration_seconds", "fps", "resolution_w", "resolution_h"):
        if key in kwargs and kwargs[key] is not None:
            sets.append(f"{key} = ?")
            vals.append(kwargs[key])
    vals.append(asset_id)
    con.execute(f"UPDATE video_assets SET {', '.join(sets)} WHERE asset_id = ?", vals)
    con.commit()


def project_dir(project_id: str) -> str:
    return os.path.join(repo_root_from_here(), "data", "projects", project_id)


def project_assets_dir(project_id: str) -> str:
    return os.path.join(project_dir(project_id), "assets")


def project_thumbs_dir(project_id: str) -> str:
    return os.path.join(project_dir(project_id), "thumbs")


def project_videos_dir(project_id: str) -> str:
    return os.path.join(project_dir(project_id), "videos")


# ---------------------------------------------------------------------------
# Stage 1: Download video from URL
# ---------------------------------------------------------------------------

def download_video(job: VideoJob, con: sqlite3.Connection) -> str:
    """Download video from URL using yt-dlp. Returns path to downloaded file."""
    set_video_status(con, job.asset_id, "downloading", 5)

    videos_dir = project_videos_dir(job.project_id)
    os.makedirs(videos_dir, exist_ok=True)

    output_template = os.path.join(videos_dir, f"{job.asset_id}.%(ext)s")

    cmd = [
        "yt-dlp",
        "-f", "bestvideo[height<=1080]+bestaudio/best[height<=1080]",
        "--merge-output-format", "mp4",
        "-o", output_template,
        "--no-playlist",
        job.source_url,
    ]

    print(f"[video-worker] downloading: {job.source_url}")
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=600)

    if result.returncode != 0:
        raise RuntimeError(f"yt-dlp failed: {result.stderr[:500]}")

    # Find the downloaded file
    for f in os.listdir(videos_dir):
        if f.startswith(job.asset_id):
            video_path = os.path.join(videos_dir, f)
            # Update asset storage_path
            con.execute(
                "UPDATE assets SET storage_path = ?, byte_size = ? WHERE id = ?",
                (video_path, os.path.getsize(video_path), job.asset_id),
            )
            con.commit()
            set_video_status(con, job.asset_id, "downloading", 15)
            return video_path

    raise RuntimeError("Downloaded file not found")


def get_video_metadata(video_path: str) -> Dict[str, Any]:
    """Extract video metadata using ffprobe."""
    cmd = [
        "ffprobe", "-v", "quiet",
        "-print_format", "json",
        "-show_format", "-show_streams",
        video_path,
    ]
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    if result.returncode != 0:
        return {}
    data = json.loads(result.stdout)

    duration = None
    fps = None
    width = None
    height = None

    # Get duration from format
    fmt = data.get("format", {})
    if fmt.get("duration"):
        duration = float(fmt["duration"])

    # Get video stream info
    for stream in data.get("streams", []):
        if stream.get("codec_type") == "video":
            width = stream.get("width")
            height = stream.get("height")
            # Parse fps from r_frame_rate (e.g. "30/1" or "24000/1001")
            rfr = stream.get("r_frame_rate", "")
            if "/" in rfr:
                num, den = rfr.split("/")
                try:
                    fps = float(num) / float(den)
                except (ValueError, ZeroDivisionError):
                    pass
            if duration is None and stream.get("duration"):
                duration = float(stream["duration"])
            break

    return {
        "duration_seconds": duration,
        "fps": fps,
        "resolution_w": width,
        "resolution_h": height,
    }


# ---------------------------------------------------------------------------
# Stage 2: Scene detection
# ---------------------------------------------------------------------------

def detect_scenes(video_path: str, job: VideoJob, con: sqlite3.Connection) -> List[Dict[str, float]]:
    """Detect scene changes using PySceneDetect. Returns list of {start, end, duration}."""
    set_video_status(con, job.asset_id, "detecting", 25)

    from scenedetect import detect, ContentDetector

    threshold = float(os.getenv("VIDEO_SCENE_THRESHOLD", "27.0"))
    scene_list = detect(video_path, ContentDetector(threshold=threshold))

    scenes = []
    for i, (start, end) in enumerate(scene_list):
        start_sec = start.get_seconds()
        end_sec = end.get_seconds()
        duration = end_sec - start_sec

        scene_id = str(uuid.uuid4())
        ts = now_iso_utc()
        con.execute(
            """INSERT INTO video_scenes (id, asset_id, scene_index, start_time, end_time, duration_seconds, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (scene_id, job.asset_id, i, start_sec, end_sec, duration, ts, ts),
        )

        scenes.append({
            "id": scene_id,
            "index": i,
            "start": start_sec,
            "end": end_sec,
            "duration": duration,
        })

        progress = 25 + (15 * (i + 1) / max(len(scene_list), 1))
        set_video_status(con, job.asset_id, "detecting", progress, scene_count=len(scene_list))

    con.commit()
    print(f"[video-worker] detected {len(scenes)} scenes")
    return scenes


# ---------------------------------------------------------------------------
# Stage 3: Frame extraction
# ---------------------------------------------------------------------------

def extract_frames(
    video_path: str,
    scenes: List[Dict[str, Any]],
    job: VideoJob,
    con: sqlite3.Connection,
) -> List[Dict[str, Any]]:
    """Extract a representative frame from each scene. Returns scenes with frame_path added."""
    set_video_status(con, job.asset_id, "extracting", 42)

    assets_dir = project_assets_dir(job.project_id)
    thumbs_dir = project_thumbs_dir(job.project_id)
    os.makedirs(assets_dir, exist_ok=True)
    os.makedirs(thumbs_dir, exist_ok=True)

    for i, scene in enumerate(scenes):
        # Extract frame at start + 0.5s or midpoint for very short scenes
        if scene["duration"] < 1.0:
            timestamp = scene["start"] + scene["duration"] / 2
        else:
            timestamp = scene["start"] + 0.5

        # Extract full frame
        tmp_frame = os.path.join(assets_dir, f"_tmp_frame_{i}.jpg")
        cmd = [
            "ffmpeg", "-y",
            "-ss", str(timestamp),
            "-i", video_path,
            "-frames:v", "1",
            "-q:v", "2",
            tmp_frame,
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        if result.returncode != 0 or not os.path.exists(tmp_frame):
            print(f"[video-worker] frame extraction failed for scene {i}: {result.stderr[:200]}")
            scene["frame_path"] = None
            scene["frame_asset_id"] = None
            continue

        # Hash the frame for content-addressed storage
        with open(tmp_frame, "rb") as f:
            sha256 = hashlib.sha256(f.read()).hexdigest()

        frame_filename = f"{sha256}.jpg"
        frame_path = os.path.join(assets_dir, frame_filename)

        if os.path.exists(frame_path) and frame_path != tmp_frame:
            os.remove(tmp_frame)
        else:
            os.rename(tmp_frame, frame_path)

        byte_size = os.path.getsize(frame_path)

        # Generate thumbnail with FFmpeg
        thumb_filename = f"{sha256}.webp"
        thumb_path = os.path.join(thumbs_dir, thumb_filename)
        thumb_cmd = [
            "ffmpeg", "-y",
            "-i", frame_path,
            "-vf", "scale=320:-1",
            "-quality", "80",
            thumb_path,
        ]
        subprocess.run(thumb_cmd, capture_output=True, text=True, timeout=15)

        # Get frame dimensions
        probe_cmd = [
            "ffprobe", "-v", "quiet",
            "-print_format", "json",
            "-show_streams",
            frame_path,
        ]
        probe_result = subprocess.run(probe_cmd, capture_output=True, text=True, timeout=10)
        width = None
        height = None
        if probe_result.returncode == 0:
            try:
                probe_data = json.loads(probe_result.stdout)
                for stream in probe_data.get("streams", []):
                    if stream.get("codec_type") == "video":
                        width = stream.get("width")
                        height = stream.get("height")
                        break
            except Exception:
                pass

        # Insert frame as an asset (no asset_ai row — don't trigger moondream worker)
        frame_asset_id = str(uuid.uuid4())
        ts = now_iso_utc()
        storage_url = f"/files/projects/{job.project_id}/assets/{frame_filename}"
        thumb_url = f"/files/projects/{job.project_id}/thumbs/{thumb_filename}" if os.path.exists(thumb_path) else None

        con.execute(
            """INSERT INTO assets (id, project_id, original_name, mime_type, byte_size, sha256,
               storage_path, storage_url, thumb_path, thumb_url, width, height, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(project_id, sha256) DO UPDATE SET id=id""",
            (
                frame_asset_id, job.project_id,
                f"scene-{i + 1:03d}.jpg", "image/jpeg", byte_size, sha256,
                frame_path, storage_url,
                thumb_path if os.path.exists(thumb_path) else None, thumb_url,
                width, height, ts,
            ),
        )

        # Check if we hit the conflict (existing frame with same sha256)
        existing = con.execute(
            "SELECT id FROM assets WHERE project_id = ? AND sha256 = ? AND deleted_at IS NULL",
            (job.project_id, sha256),
        ).fetchone()
        actual_frame_id = existing["id"] if existing else frame_asset_id

        # Update scene with frame reference
        con.execute(
            "UPDATE video_scenes SET frame_asset_id = ?, updated_at = ? WHERE id = ?",
            (actual_frame_id, ts, scene["id"]),
        )

        scene["frame_path"] = frame_path
        scene["frame_asset_id"] = actual_frame_id

        progress = 42 + (28 * (i + 1) / max(len(scenes), 1))
        set_video_status(con, job.asset_id, "extracting", progress)

    con.commit()
    print(f"[video-worker] extracted frames for {len([s for s in scenes if s.get('frame_path')])} scenes")
    return scenes


# ---------------------------------------------------------------------------
# Stage 4: Shot classification
# ---------------------------------------------------------------------------

def get_provider():
    """Reuse the moondream provider from the main worker."""
    # Try to import from moondream_worker in the same directory
    worker_dir = os.path.dirname(__file__)
    if worker_dir not in sys.path:
        sys.path.insert(0, worker_dir)
    try:
        from moondream_worker import get_provider as _get_provider
        return _get_provider()
    except Exception:
        return None


def classify_shots(
    scenes: List[Dict[str, Any]],
    job: VideoJob,
    con: sqlite3.Connection,
) -> None:
    """Classify each scene's shot type using AI provider."""
    set_video_status(con, job.asset_id, "classifying", 72)

    provider = get_provider()
    if not provider:
        print("[video-worker] no AI provider available, skipping shot classification")
        set_video_status(con, job.asset_id, "done", 100)
        return

    prompt = (
        'Classify this camera shot. Respond with ONLY a JSON object:\n'
        '{"shot_type": "<code>", "shot_type_name": "<name>", "description": "<how to recreate>"}\n'
        "Codes: EWS (Extreme Wide Shot), WS (Wide Shot), FS (Full Shot), MS (Medium Shot), "
        "MCU (Medium Close-Up), CU (Close-Up), ECU (Extreme Close-Up), OTS (Over-the-Shoulder), "
        "POV (Point of View), BirdEye (Bird's Eye), LowAngle (Low Angle), HighAngle (High Angle), "
        "DutchAngle (Dutch Angle), Tracking (Tracking Shot), Static (Static Shot).\n"
        "Description should explain camera position, approximate lens focal length, and framing to recreate this shot."
    )

    for i, scene in enumerate(scenes):
        frame_path = scene.get("frame_path")
        if not frame_path or not os.path.exists(frame_path):
            continue

        try:
            response = provider.query(frame_path, prompt)
            # Parse JSON from response
            data = _parse_json_response(response)
            if data:
                ts = now_iso_utc()
                con.execute(
                    """UPDATE video_scenes SET
                       shot_type = ?, shot_type_name = ?, description = ?, updated_at = ?
                       WHERE id = ?""",
                    (
                        data.get("shot_type", ""),
                        data.get("shot_type_name", ""),
                        data.get("description", ""),
                        ts,
                        scene["id"],
                    ),
                )
                con.commit()
                print(f"[video-worker] scene {i}: {data.get('shot_type_name', '?')}")
        except Exception as exc:
            print(f"[video-worker] classification failed for scene {i}: {exc}")

        progress = 72 + (28 * (i + 1) / max(len(scenes), 1))
        set_video_status(con, job.asset_id, "classifying", progress)


def _parse_json_response(text: str) -> Optional[Dict[str, str]]:
    """Extract JSON object from AI response text."""
    text = (text or "").strip()
    # Try direct parse
    try:
        return json.loads(text)
    except Exception:
        pass
    # Try extracting JSON from markdown code block
    if "```" in text:
        for block in text.split("```"):
            block = block.strip()
            if block.startswith("json"):
                block = block[4:].strip()
            try:
                return json.loads(block)
            except Exception:
                continue
    # Try finding { ... } in the text
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        try:
            return json.loads(text[start : end + 1])
        except Exception:
            pass
    return None


# ---------------------------------------------------------------------------
# Main polling loop
# ---------------------------------------------------------------------------

def process_video(job: VideoJob, con: sqlite3.Connection) -> None:
    """Process a single video through all stages."""
    video_path = job.storage_path

    # Stage 1: Download if URL
    if job.source_type == "url" and job.source_url:
        video_path = download_video(job, con)
    elif not video_path or not os.path.exists(video_path):
        raise RuntimeError(f"Video file not found: {video_path}")

    # Get and store video metadata
    meta = get_video_metadata(video_path)
    set_video_status(
        con, job.asset_id, "detecting", 20,
        duration_seconds=meta.get("duration_seconds"),
        fps=meta.get("fps"),
        resolution_w=meta.get("resolution_w"),
        resolution_h=meta.get("resolution_h"),
    )

    # Update asset dimensions
    if meta.get("resolution_w") and meta.get("resolution_h"):
        con.execute(
            "UPDATE assets SET width = ?, height = ? WHERE id = ?",
            (meta["resolution_w"], meta["resolution_h"], job.asset_id),
        )
        con.commit()

    # Stage 2: Detect scenes
    scenes = detect_scenes(video_path, job, con)
    if not scenes:
        set_video_status(con, job.asset_id, "done", 100, scene_count=0)
        print("[video-worker] no scenes detected")
        return

    # Stage 3: Extract frames
    scenes = extract_frames(video_path, scenes, job, con)

    # Stage 4: Classify shots
    classify_shots(scenes, job, con)

    set_video_status(con, job.asset_id, "done", 100)
    print(f"[video-worker] completed: {len(scenes)} scenes processed")


def main() -> int:
    db_path = os.getenv("MOONDREAM_DB_PATH", default_db_path())
    poll = float(os.getenv("VIDEO_POLL_SECONDS", "2.0"))

    print(f"[video-worker] db={db_path}")
    print(f"[video-worker] poll={poll}s")

    # Check FFmpeg availability
    try:
        subprocess.run(["ffmpeg", "-version"], capture_output=True, timeout=5)
    except Exception:
        print("[video-worker] ERROR: ffmpeg not found on PATH")
        return 1

    while True:
        con = connect(db_path)
        try:
            job = fetch_next_video_job(con)
            if not job:
                con.close()
                time.sleep(poll)
                continue

            print(f"[video-worker] processing video asset={job.asset_id} source={job.source_type}")

            try:
                process_video(job, con)
            except Exception as exc:
                print(f"[video-worker] FAILED asset={job.asset_id}: {exc}")
                set_video_status(
                    con, job.asset_id, "failed", 0,
                    error_message=str(exc)[:500],
                )
        finally:
            try:
                con.close()
            except Exception:
                pass


if __name__ == "__main__":
    raise SystemExit(main())
