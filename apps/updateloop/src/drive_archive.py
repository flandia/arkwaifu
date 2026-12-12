"""Archive CN/Windows abInfos deltas under a Google My Drive folder."""

from __future__ import annotations

import asyncio
import json
import logging
import subprocess
import tempfile
from pathlib import Path

import httpx

from .asyncio_tools import await_owned
from .local_path import resolve_local_path
from .upstream.artwork import UpstreamArtworkBuilder, _Resource, _resource_filename

_LOGGER = logging.getLogger(__name__)
_MARKER = "hot_update_list.json"


class DriveArchive:
    """Use rclone for resumable binary transfers to a folder-ID-rooted Drive remote."""

    def __init__(self, folder_id: str, workers: int):
        """Keep cloud authentication in the rclone environment."""
        self.folder_id = folder_id
        self.workers = workers

    async def _rclone(self, *args: str) -> bytes:
        result = await await_owned(
            asyncio.to_thread(
                subprocess.run,
                ["rclone", *args, "--drive-root-folder-id", self.folder_id],
                check=True,
                stdout=subprocess.PIPE,
            )
        )
        return result.stdout

    async def completed_versions(self) -> frozenset[str]:
        """Find completion markers directly inside version folders."""
        listing = await self._rclone(
            "lsf",
            "archive:",
            "--recursive",
            "--max-depth",
            "2",
            "--files-only",
            "--include",
            f"/*/{_MARKER}",
        )
        return frozenset(line.split("/")[0] for line in listing.decode().splitlines())

    async def _publish(self, version: str, directory: Path, manifest: Path) -> None:
        target = f"archive:{version}"
        await self._rclone("copy", str(directory), target, "--checksum", "--immutable")
        await self._rclone(
            "copyto", str(manifest), f"{target}/{_MARKER}", "--checksum", "--immutable"
        )

    async def archive_history(
        self, versions: tuple[str, ...], builder: UpstreamArtworkBuilder
    ) -> None:
        """Use each original manifest as the baseline for the next version."""
        completed = await self.completed_versions()
        start = next((i for i, v in enumerate(versions) if v not in completed), len(versions))
        if start == len(versions):
            return
        if any(v in completed for v in versions[start:]):
            raise ValueError("Drive archive history has a gap before a completed version")

        previous: set[_Resource] = set()
        if start:
            baseline = versions[start - 1]
            raw = await self._rclone("cat", f"archive:{baseline}/{_MARKER}")
            previous = set(_resources(raw, baseline))
        async with httpx.AsyncClient(timeout=120, follow_redirects=True) as client:
            for version in versions[start:]:
                manifest = await builder._resource_list_path(client, version)
                resources = _resources(manifest.read_bytes(), version)
                selected = {
                    resource: size
                    for resource, size in resources.items()
                    if resource not in previous
                }
                with tempfile.TemporaryDirectory(prefix="arkwaifu-drive-") as temporary:
                    directory = Path(temporary)
                    await self._stage(client, builder, version, directory, selected)
                    await self._publish(version, directory, manifest)
                previous = set(resources)
                _LOGGER.info("Drive archived %s", version)

    async def _stage(self, client, builder, version, directory, selected) -> None:
        pending = iter(selected.items())

        async def worker():
            for resource, size in pending:
                filename = _resource_filename(resource.name)
                dest = resolve_local_path(
                    directory / "abInfos", filename, context="archive filename"
                )
                await builder._download_resource(client, version, resource, dest)
                if dest.stat().st_size != size:
                    raise ValueError(f"archive size mismatch for {version}/{filename}")

        async with asyncio.TaskGroup() as group:
            for _ in range(min(self.workers, len(selected))):
                group.create_task(worker())


def _resources(raw: bytes, version: str) -> dict[_Resource, int]:
    payload = json.loads(raw)
    if payload.get("versionId") != version:
        raise ValueError(f"Drive archive manifest version mismatch: {version}")
    resources = UpstreamArtworkBuilder._parse_all_resources(payload, version)
    sizes = {item["name"]: item["totalSize"] for item in payload["abInfos"]}
    return {resource: sizes[resource.name] for resource in resources}
