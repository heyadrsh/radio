#!/usr/bin/env python3
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
from pathlib import Path
from zoneinfo import ZoneInfo


IST = ZoneInfo("Asia/Kolkata")


def load_json(path: Path):
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def parse_ts(value: str) -> dt.datetime:
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))


def write_jsonl(path: Path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")


def event_id(source_file: str, index: int, row: dict) -> str:
    seed = f"{source_file}:{index}:{row.get('ts')}:{row.get('spotify_track_uri')}:{row.get('spotify_episode_uri')}:{row.get('ms_played')}"
    return hashlib.sha1(seed.encode("utf-8")).hexdigest()


def streaming_rows(export_root: Path):
    streaming_dir = export_root / "extended_streaming_data" / "Spotify Extended Streaming History"
    for path in sorted(streaming_dir.glob("Streaming_History_*.json")):
        media_kind = "audio" if "_Audio_" in path.name else "video"
        for index, row in enumerate(load_json(path)):
            ts = parse_ts(row["ts"])
            local = ts.astimezone(IST)
            yield {
                "event_id": event_id(path.name, index, row),
                "ts": ts.isoformat(),
                "local_date": local.date().isoformat(),
                "local_year": local.year,
                "local_month": local.strftime("%Y-%m"),
                "local_hour": local.hour,
                "media_kind": media_kind,
                "platform": row.get("platform"),
                "ms_played": int(row.get("ms_played") or 0),
                "conn_country": row.get("conn_country"),
                "spotify_track_uri": row.get("spotify_track_uri"),
                "track_name": row.get("master_metadata_track_name"),
                "artist_name": row.get("master_metadata_album_artist_name"),
                "album_name": row.get("master_metadata_album_album_name"),
                "spotify_episode_uri": row.get("spotify_episode_uri"),
                "episode_name": row.get("episode_name"),
                "show_name": row.get("episode_show_name"),
                "reason_start": row.get("reason_start"),
                "reason_end": row.get("reason_end"),
                "shuffle": bool(row.get("shuffle")),
                "skipped": bool(row.get("skipped")),
                "offline": bool(row.get("offline")),
                "incognito_mode": bool(row.get("incognito_mode")),
                "source_file": path.name,
            }


def playlist_rows(export_root: Path):
    account_dir = export_root / "account_data" / "Spotify Account Data"
    playlist_index = 0
    for path in sorted(account_dir.glob("Playlist*.json")):
        for playlist in load_json(path).get("playlists", []):
            playlist_index += 1
            playlist_id = f"P{playlist_index:04d}"
            items = playlist.get("items") or []
            yield {
                "playlist_export_id": playlist_id,
                "name": playlist.get("name") or f"Untitled Playlist {playlist_index}",
                "last_modified_date": playlist.get("lastModifiedDate") or None,
                "description": playlist.get("description") or None,
                "number_of_followers": playlist.get("numberOfFollowers"),
                "item_count": len(items),
                "source_file": path.name,
            }


def playlist_track_rows(export_root: Path):
    account_dir = export_root / "account_data" / "Spotify Account Data"
    playlist_index = 0
    for path in sorted(account_dir.glob("Playlist*.json")):
        for playlist in load_json(path).get("playlists", []):
            playlist_index += 1
            playlist_id = f"P{playlist_index:04d}"
            playlist_name = playlist.get("name") or f"Untitled Playlist {playlist_index}"
            for position, item in enumerate(playlist.get("items") or [], 1):
                track = item.get("track") or {}
                yield {
                    "playlist_export_id": playlist_id,
                    "playlist_name": playlist_name,
                    "position": position,
                    "added_date": item.get("addedDate") or None,
                    "spotify_track_uri": track.get("trackUri"),
                    "track_name": track.get("trackName"),
                    "artist_name": track.get("artistName"),
                    "album_name": track.get("albumName"),
                    "source_file": path.name,
                }


def library_track_rows(export_root: Path):
    path = export_root / "account_data" / "Spotify Account Data" / "YourLibrary.json"
    for row in load_json(path).get("tracks", []):
        yield {
            "spotify_track_uri": row.get("uri"),
            "track_name": row.get("track"),
            "artist_name": row.get("artist"),
            "album_name": row.get("album"),
        }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--export-root", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    args.out.mkdir(parents=True, exist_ok=True)
    outputs = {
        "raw_streaming_events.jsonl": streaming_rows(args.export_root),
        "raw_playlists.jsonl": playlist_rows(args.export_root),
        "raw_playlist_tracks.jsonl": playlist_track_rows(args.export_root),
        "raw_library_tracks.jsonl": library_track_rows(args.export_root),
    }
    for name, rows in outputs.items():
        output = args.out / name
        write_jsonl(output, rows)
        print(output)


if __name__ == "__main__":
    main()
