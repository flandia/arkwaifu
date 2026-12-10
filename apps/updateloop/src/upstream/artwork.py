"""Pull and process artwork from the Arknights asset API.

An artwork resource passes through four cacheable stages:

``fetched``
    Download the CDN wrapper and verify its embedded bundle against the MD5
    published in ``hot_update_list.json``.
``unwrapped``
    Extract the Unity bundle from the wrapper ZIP.
``extracted``
    Export the Unity objects into the normalized asset tree.
``rendered``
    Merge alpha channels and character variations into PNG manifests.

Resource pipelines, downloads, and extraction processes each have their own
concurrency bound.
"""

from __future__ import annotations

import asyncio
import fnmatch
import hashlib
import io
import json
import logging
import os
import re
import time
import zipfile
from concurrent.futures import ProcessPoolExecutor
from dataclasses import asdict, dataclass, replace
from functools import partial
from pathlib import Path, PurePosixPath
from typing import Any, cast
from urllib.parse import quote

import httpx

from ..artwork import (
    IvfMetadata,
    add_gallery_artworks,
    build_artwork_manifest,
    demux_usm_to_ivf,
    merge_artwork_manifests,
    read_artwork_manifest,
    remux_ivf_to_webm,
    validate_ivf,
    write_artwork_manifest,
)
from ..asset_bundle_archive import AssetBundleArchiveStore
from ..asyncio_tools import await_owned
from ..domain import (
    ArtworkCategory,
    ArtworkLayout,
    ArtworkManifest,
    ArtworkPanel,
    GalleryArtwork,
    MediaRecord,
    ScoreVideoRecord,
)
from ..extraction import extract_assets
from ..extraction.unity import logical_bundle_name
from .cache import UpstreamCache
from .version import version_response

_ARTWORK_PATTERNS = (
    "avg/imgs/**",
    "avg/images/**",
    "avg/bg/**",
    "avg/backgrounds/**",
    "avg/items/**",
    "avg/characters/**",
    "avg/animatedkv/**",
    "audio/sound_beta_2/music/**",
    "audio/sound_beta_2/voice/**",
    "audio/sound_beta_2/avg_se_*.ab",
    "audio/sound_beta_2/general_*.ab",
    "audio/sound_beta_2/dialog.ab",
    "audio/sound_beta_2/ambience.ab",
    "audio/sound_beta_2/beta1leaveover.ab",
    "audio/sound_beta_2/battle/**",
    "audio/sound_beta_2/player/**",
    "audio/sound_beta_2/enemy/**",
    "audio/custom_se/**",
    "arts/ui/mixstory/**",
    "spritepack/mixstory_*.ab",
    "raw/video/mixstory/*.usm",
    "raw/video/*.usm",
    "raw/video/**/*.usm",
)
# A resource may hold one lock for each cache stage while it is materialized.
# Bound the complete pipeline so a cold all-resource run cannot exhaust file handles.
_ARTWORK_RESOURCE_WORKERS = 32
# Bump a stage when its persisted layout or recipe changes. Each fingerprint
# includes earlier formats, so changing one stage also invalidates its dependents.
_ARTWORK_STAGE_FORMATS = {
    "fetched": "1",
    "unwrapped": "1",
    "extracted": "5",
    "rendered": "10",
}
_ARTWORK_CONTENT_CACHE_NAMESPACE = "artwork-content-v1"
_LOGGER = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class _Resource:
    """Identify one asset bundle by its upstream name and integrity checksum."""

    name: str
    md5: str

    @property
    def artwork_key(self) -> tuple[str, str]:
        # A renamed wrapper can contain new companion streams outside the bundle MD5.
        name = self.name if _uses_companion_streams(self.name) else logical_bundle_name(self.name)
        return name, self.md5


@dataclass(frozen=True, slots=True)
class _ProcessingTimings:
    """Measure the two operations performed by one disposable child process."""

    extract_seconds: float
    compose_seconds: float


@dataclass(frozen=True, slots=True)
class _GalleryRecipes:
    """Hold one branch-consistent, picklable CN gallery recipe catalog."""

    version: str
    digest: str
    recipes: tuple[GalleryArtwork, ...]

    @property
    def cache_identity(self) -> str:
        return self.digest


def _gallery_recipe_digest(recipes: tuple[GalleryArtwork, ...]) -> str:
    """Hash only the normalized recipe data that can change rendered artwork."""

    payload = json.dumps(
        [asdict(recipe) for recipe in recipes],
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode()).hexdigest()


class _ProcessingStageError(RuntimeError):
    """Carry the failing child-process stage across the process boundary."""

    def __init__(self, stage: str, detail: str, elapsed_seconds: float) -> None:
        self.stage = stage
        self.elapsed_seconds = elapsed_seconds
        super().__init__(stage, detail, elapsed_seconds)


def _normalized_mapping(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        return {}
    return {key: item for key, item in value.items() if isinstance(key, str)}


def _mapping_entry(values: dict[str, Any], identifier: str) -> Any:
    """Find one metadata entry without changing the resource identifier."""

    if identifier in values:
        return values[identifier]
    matches = [value for key, value in values.items() if key.casefold() == identifier.casefold()]
    if len(matches) != 1:
        raise KeyError(identifier)
    return matches[0]


def _declared_gallery_identifier(
    value: dict[str, Any],
    field: str,
    mapping_key: str,
    context: str,
) -> str:
    declared = value.get(field)
    if not isinstance(declared, str) or not declared:
        raise ValueError(f"{context} has an invalid {field}: {declared!r}")
    identifier = declared
    if identifier.casefold() != mapping_key.casefold():
        raise ValueError(
            f"{context} mapping key does not match {field}: key={mapping_key} declared={identifier}"
        )
    return identifier


def _string_values(value: Any) -> tuple[str, ...]:
    if isinstance(value, list):
        return tuple(item for item in value if isinstance(item, str) and item)
    if isinstance(value, dict):
        return tuple(item for item in value.values() if isinstance(item, str) and item)
    return ()


def _log_artwork_action(
    action: str,
    *,
    version: str,
    status: str,
    resource: str | None = None,
    current: int | None = None,
    total: int | None = None,
    elapsed_seconds: float | None = None,
) -> None:
    """Emit one structured, resource-stable artwork pipeline event."""

    extra: dict[str, object] = {
        "action": action,
        "res_version": version,
        "status": status,
    }
    if resource is not None:
        extra["resource"] = resource
    if current is not None:
        extra["current"] = current
    if total is not None:
        extra["total"] = total
    if elapsed_seconds is not None:
        extra["elapsed_ms"] = round(elapsed_seconds * 1000, 3)
    _LOGGER.info("artwork action", extra=extra)


def _bundle_md5(wrapper: bytes, resource_name: str) -> str:
    """Calculate the upstream checksum of one bundle inside its CDN wrapper."""

    with zipfile.ZipFile(io.BytesIO(wrapper)) as archive:
        return _archive_member_md5(archive, resource_name)


def _archive_member_md5(archive: zipfile.ZipFile, resource_name: str) -> str:
    """Calculate an archive member's MD5 without loading the bundle in memory."""

    try:
        member = archive.getinfo(resource_name)
    except KeyError as error:
        raise ValueError(f"download does not contain {resource_name}") from error
    digest = hashlib.md5(usedforsecurity=False)
    with archive.open(member) as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def _unzip_resource(
    wrapper: Path,
    resource_name: str,
    destination: Path,
    *,
    extract_companions: bool = False,
) -> None:
    """Unwrap one Unity bundle and, optionally, adjacent stream resources."""

    relative = _resource_member_path(resource_name)
    output = destination.joinpath(*relative.parts).resolve()
    output.relative_to(destination.resolve())
    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(wrapper) as archive:
        try:
            member = archive.getinfo(resource_name)
        except KeyError as error:
            raise ValueError(f"download does not contain {resource_name}") from error
        members = [member]
        if extract_companions:
            companion_suffixes = {".resource", ".ress", ".resss"}
            for candidate in archive.infolist():
                if candidate.filename == resource_name or candidate.is_dir():
                    continue
                candidate_path = _resource_member_path(candidate.filename)
                if (
                    candidate_path.parent == relative.parent
                    and candidate_path.suffix.lower() in companion_suffixes
                ):
                    members.append(candidate)
        for candidate in members:
            candidate_path = _resource_member_path(candidate.filename)
            candidate_output = destination.joinpath(*candidate_path.parts).resolve()
            candidate_output.relative_to(destination.resolve())
            candidate_output.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(candidate) as source, candidate_output.open("wb") as target:
                while chunk := source.read(1024 * 1024):
                    target.write(chunk)


def _render_artwork_resource(
    extracted: Path,
    rendered: Path,
    upstream_version: str,
    recipes: tuple[GalleryArtwork, ...] = (),
) -> None:
    """Process one extracted resource and write its file-backed manifest."""

    manifest = add_gallery_artworks(
        build_artwork_manifest(extracted, upstream_version),
        recipes,
    )
    write_artwork_manifest(manifest, rendered)


def _extract_and_render_artwork_resource(
    bundle: Path,
    extracted: Path,
    rendered: Path,
    upstream_version: str,
    recipes: tuple[GalleryArtwork, ...] = (),
) -> _ProcessingTimings:
    """Populate both expensive stages in one disposable child on a cold miss."""
    started = time.perf_counter()
    try:
        extract_assets([bundle], extracted, workers=1)
    except Exception as error:
        raise _ProcessingStageError(
            "extract",
            str(error),
            time.perf_counter() - started,
        ) from error
    extracted_at = time.perf_counter()
    try:
        _render_artwork_resource(extracted, rendered, upstream_version, recipes)
    except Exception as error:
        raise _ProcessingStageError(
            "compose",
            str(error),
            time.perf_counter() - extracted_at,
        ) from error
    completed_at = time.perf_counter()
    return _ProcessingTimings(
        extract_seconds=extracted_at - started,
        compose_seconds=completed_at - extracted_at,
    )


def _extract_score_video(source: Path, extracted: Path) -> IvfMetadata:
    audio = extracted / "audio.adx"
    metadata = demux_usm_to_ivf(source, extracted / "video.ivf", audio)
    (extracted / "metadata.json").write_text(
        json.dumps(
            {
                "width": metadata.width,
                "height": metadata.height,
                "frame_rate_numerator": metadata.frame_rate_numerator,
                "frame_rate_denominator": metadata.frame_rate_denominator,
                "frame_count": metadata.frame_count,
                "has_audio": audio.is_file(),
            },
            sort_keys=True,
            separators=(",", ":"),
        ),
        encoding="utf-8",
    )
    return metadata


def _read_score_video_metadata(extracted: Path) -> IvfMetadata:
    payload = json.loads((extracted / "metadata.json").read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise TypeError("Score IVF metadata is not an object")
    values = []
    for name in (
        "width",
        "height",
        "frame_rate_numerator",
        "frame_rate_denominator",
        "frame_count",
    ):
        value = payload.get(name)
        if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
            raise ValueError(f"Score IVF metadata has invalid {name}: {value!r}")
        values.append(value)
    metadata = IvfMetadata(*values)
    if validate_ivf((extracted / "video.ivf").read_bytes()) != metadata:
        raise ValueError("Score IVF metadata does not match its stream")
    has_audio = payload.get("has_audio")
    if not isinstance(has_audio, bool):
        raise TypeError(f"Score IVF metadata has invalid has_audio: {has_audio!r}")
    audio = extracted / "audio.adx"
    if audio.is_file() != has_audio:
        raise ValueError("Score IVF metadata does not match its audio stream")
    return metadata


def _render_usm_video(
    extracted: Path,
    rendered: Path,
    upstream_version: str,
    video_id: str,
    *,
    score: bool,
) -> None:
    metadata = _read_score_video_metadata(extracted)
    artifact = remux_ivf_to_webm(
        extracted / "video.ivf",
        rendered / "processed/00000000.webm",
        metadata,
        extracted / "audio.adx" if (extracted / "audio.adx").is_file() else None,
    )
    if score:
        manifest = ArtworkManifest(
            upstream_version,
            (),
            (),
            score_videos=(ScoreVideoRecord(video_id, artifact),),
        )
    else:
        manifest = ArtworkManifest(
            upstream_version,
            (),
            (),
            media=(MediaRecord(video_id, "video", artifact),),
        )
    write_artwork_manifest(manifest, rendered)


def _is_score_video(resource_name: str) -> bool:
    return resource_name.lower().startswith("raw/video/mixstory/")


def _story_video_id(resource_name: str) -> str:
    relative = _resource_member_path(resource_name)
    if relative.parts[:2] != ("raw", "video"):
        raise ValueError(f"not a story video resource: {resource_name!r}")
    return PurePosixPath("video", *relative.parts[2:]).with_suffix(".mp4").as_posix()


def _resource_member_path(resource_name: str) -> PurePosixPath:
    """Parse an upstream bundle name that is safe to place below a directory."""

    parts = resource_name.split("/")
    if not resource_name or "\\" in resource_name or any(part in {"", ".", ".."} for part in parts):
        raise ValueError(f"unsafe upstream resource name: {resource_name!r}")
    relative = PurePosixPath(*parts)
    if relative.is_absolute():
        raise ValueError(f"unsafe upstream resource name: {resource_name!r}")
    return relative


def _resource_cache_path(resource: _Resource) -> PurePosixPath:
    """Identify a resource with its readable name and upstream-provided MD5."""
    _resource_member_path(resource.name)
    content_identity = quote(resource.md5, safe="") or "unknown-md5"
    return PurePosixPath(
        "artwork",
        "resources",
        quote(resource.name, safe=""),
        content_identity,
    )


def _resource_stage_cache_path(
    resource: _Resource,
    stage: str,
    fingerprint: str,
) -> PurePosixPath:
    """Place one immutable stage format beside the resource's other variants."""

    identity = json.dumps(
        {"md5": resource.md5, "resource": resource.name},
        sort_keys=True,
        separators=(",", ":"),
    )
    resource_digest = hashlib.sha256(identity.encode()).hexdigest()
    fingerprint_digest = hashlib.sha256(fingerprint.encode()).hexdigest()
    return PurePosixPath(
        "artwork",
        "resources",
        resource_digest[:2],
        resource_digest,
        stage,
        fingerprint_digest,
    )


def _uses_companion_streams(resource_name: str) -> bool:
    """Return whether processing consumes wrapper members not covered by the bundle MD5."""

    return resource_name.lower().startswith("avg/animatedkv/")


def _uses_gallery_recipes(resource_name: str) -> bool:
    """Return whether a static picture bundle can contain gallery composition panels."""

    return any(
        fnmatch.fnmatchcase(resource_name, pattern)
        for pattern in ("avg/imgs/**", "avg/images/**", "avg/bg/**", "avg/backgrounds/**")
    )


def _contains_score_artwork(resource_name: str) -> bool:
    """Return whether a resource can export artwork used by the Score index."""

    return fnmatch.fnmatchcase(resource_name, "arts/ui/mixstory/**") or fnmatch.fnmatchcase(
        resource_name,
        "spritepack/mixstory_*.ab",
    )


def _processing_cache_key(
    resource: _Resource,
    version: str,
    stage: str,
    fingerprint: str,
) -> tuple[str, PurePosixPath]:
    """Keep companion-bearing wrappers versioned and share every complete ordinary stage."""

    if stage == "fetched" or _uses_companion_streams(resource.name):
        return version, _resource_cache_path(resource) / stage
    return (
        _ARTWORK_CONTENT_CACHE_NAMESPACE,
        _resource_stage_cache_path(resource, stage, fingerprint),
    )


def _is_artwork_resource(resource_name: str) -> bool:
    name = logical_bundle_name(resource_name)
    return any(fnmatch.fnmatchcase(name, pattern) for pattern in _ARTWORK_PATTERNS)


def _resource_filename(resource_name: str) -> str:
    """Return the flat wrapper filename used by the official CDN."""

    _resource_member_path(resource_name)
    filename = re.sub(r"\.[^./]*\Z", ".dat", resource_name)
    return filename.replace("/", "_").replace("#", "__")


def _stage_fingerprint(
    stage: str,
    resource: _Resource,
    gallery_recipes: _GalleryRecipes | None = None,
) -> str:
    """Describe every input format on which a cached stage depends.

    Changing an early format invalidates that stage and every stage after it,
    while leaving independent resources and earlier compatible work reusable.
    """

    stage_order = tuple(_ARTWORK_STAGE_FORMATS)
    dependency_formats = {
        name: _ARTWORK_STAGE_FORMATS[name] for name in stage_order[: stage_order.index(stage) + 1]
    }
    payload = {
        "formats": dependency_formats,
        "resource": resource.name,
        "md5": resource.md5,
    }
    if stage in {"extracted", "rendered"} and resource.name != logical_bundle_name(resource.name):
        payload["bundle_directory_format"] = "2"
    if stage == "rendered" and gallery_recipes is not None:
        payload["gallery_recipes"] = gallery_recipes.cache_identity
    if stage == "rendered" and _contains_score_artwork(resource.name):
        payload["score_asset_identity_format"] = "2"
    return json.dumps(
        payload,
        sort_keys=True,
        separators=(",", ":"),
    )


class UpstreamArtworkBuilder:
    """Fetch and build an artwork delta for one detected upstream version.

    Unless forced, the builder processes only bundles whose name or published MD5 changed. The published database retains unchanged artwork.
    """

    def __init__(
        self,
        *,
        version_url: str,
        asset_base_url: str,
        cache: UpstreamCache,
        gallery_metadata_base_url: str | None = None,
        download_workers: int = 16,
        extraction_workers: int | None = None,
    ) -> None:
        """Configure Windows artwork downloads, caching, and processing limits."""
        if download_workers <= 0:
            raise ValueError("download_workers must be positive")
        if extraction_workers is not None and extraction_workers <= 0:
            raise ValueError("extraction_workers must be positive")
        if os.name == "nt" and extraction_workers is not None and extraction_workers > 61:
            raise ValueError("extraction_workers cannot exceed 61 on Windows")
        self._version_url = version_url
        self._asset_base_url = asset_base_url.rstrip("/")
        self._download_workers = download_workers
        self._extraction_workers = extraction_workers
        self._cache = cache
        self._gallery_metadata_base_url = (
            gallery_metadata_base_url.rstrip("/") if gallery_metadata_base_url else None
        )
        self._gallery_recipes_task: asyncio.Task[_GalleryRecipes] | None = None

    async def detect_version(self) -> str:
        """Get the current ``resVersion`` from the configured version API."""

        async with httpx.AsyncClient(timeout=30, follow_redirects=True) as client:
            response = await version_response(client, self._version_url)
            version = response.json().get("resVersion")
        if not isinstance(version, str) or not version:
            raise ValueError("upstream version response does not contain resVersion")
        return version

    async def build(
        self,
        upstream_version: str,
        active_version: str | None,
        force: bool,
    ) -> ArtworkManifest:
        """Fetch, extract, and render the resources that need updating."""

        async with httpx.AsyncClient(timeout=120, follow_redirects=True) as client:
            gallery_recipes = await self._load_gallery_recipes(client)
            if active_version and not force:
                current, previous = await asyncio.gather(
                    self._resources(client, upstream_version),
                    self._resources(client, active_version),
                )
                previous_keys = {resource.artwork_key for resource in previous}
                selected = [
                    resource for resource in current if resource.artwork_key not in previous_keys
                ]
            else:
                current = await self._resources(client, upstream_version)
                selected = current
            manifests = (
                await self._process_resources(
                    client,
                    upstream_version,
                    selected,
                    gallery_recipes,
                )
                if selected
                else []
            )
        return merge_artwork_manifests(manifests, upstream_version)

    async def build_history(self, versions: tuple[str, ...]) -> ArtworkManifest:
        """Build every recorded version as one additive, latest-wins manifest.

        The earliest version is a full build. Each later version compares only
        with its immediate predecessor, so bundles temporarily published and
        later removed remain in the cumulative result. Repeated artwork identities
        are replaced by the newest version that contains them.
        """

        if not versions:
            raise ValueError("artwork version history cannot be empty")
        if any(not isinstance(version, str) or not version for version in versions):
            raise ValueError("artwork version history contains an invalid resVersion")
        if len(set(versions)) != len(versions):
            raise ValueError("artwork version history contains a duplicate resVersion")

        artworks = {}
        sources = {}
        score_assets = {}
        score_videos = {}
        media = {}
        previous: str | None = None
        total = len(versions)
        for current, version in enumerate(versions, start=1):
            started = time.perf_counter()
            try:
                manifest = await self.build(version, previous, False)
            except Exception:
                _log_artwork_action(
                    "version",
                    version=version,
                    status="failed",
                    current=current,
                    total=total,
                    elapsed_seconds=time.perf_counter() - started,
                )
                raise
            artworks.update(
                {
                    (artwork.category, artwork.id): replace(
                        artwork,
                        res_version=artwork.res_version or manifest.upstream_version,
                    )
                    for artwork in manifest.artworks
                }
            )
            sources.update(
                {
                    (source.category, source.id): replace(
                        source,
                        res_version=source.res_version or manifest.upstream_version,
                    )
                    for source in manifest.source_layers
                }
            )
            score_assets.update(
                {
                    (asset.kind, asset.id): replace(
                        asset,
                        res_version=asset.res_version or manifest.upstream_version,
                    )
                    for asset in manifest.score_assets
                }
            )
            score_videos.update(
                {
                    video.id: replace(
                        video,
                        res_version=video.res_version or manifest.upstream_version,
                    )
                    for video in manifest.score_videos
                }
            )
            media.update(
                {
                    (record.kind, record.id): replace(
                        record,
                        res_version=record.res_version or manifest.upstream_version,
                    )
                    for record in manifest.media
                }
            )
            _log_artwork_action(
                "version",
                version=version,
                status="done",
                current=current,
                total=total,
                elapsed_seconds=time.perf_counter() - started,
            )
            previous = version
        return ArtworkManifest(
            upstream_version=versions[-1],
            artworks=tuple(
                sorted(artworks.values(), key=lambda artwork: (artwork.category, artwork.id))
            ),
            source_layers=tuple(
                sorted(sources.values(), key=lambda source: (source.category, source.id))
            ),
            score_assets=tuple(
                sorted(score_assets.values(), key=lambda asset: (asset.kind, asset.id))
            ),
            score_videos=tuple(sorted(score_videos.values(), key=lambda video: video.id)),
            media=tuple(sorted(media.values(), key=lambda record: (record.kind, record.id))),
        )

    async def archive_history(
        self,
        versions: tuple[str, ...],
        archive: AssetBundleArchiveStore,
    ) -> None:
        """Archive every missing historical wrapper, publishing each manifest last."""

        if not versions:
            raise ValueError("asset-bundle archive history cannot be empty")
        if any(not isinstance(version, str) or not version for version in versions):
            raise ValueError("asset-bundle archive history contains an invalid resVersion")
        if len(set(versions)) != len(versions):
            raise ValueError("asset-bundle archive history contains a duplicate resVersion")

        completed = await archive.completed_versions()
        baseline_index = -1
        for index, version in enumerate(versions):
            if version not in completed:
                break
            baseline_index = index
        previous: list[_Resource] = []
        if baseline_index >= 0:
            baseline_version = versions[baseline_index]
            baseline = await archive.read_manifest(baseline_version)
            previous = self._parse_all_resources(json.loads(baseline), baseline_version)

        pending = versions[baseline_index + 1 :]
        if not pending:
            _LOGGER.info(
                "asset-bundle archive status=current res_version=%s",
                versions[-1],
            )
            return

        async with httpx.AsyncClient(timeout=120, follow_redirects=True) as client:
            for current, version in enumerate(pending, start=1):
                manifest_path = await self._resource_list_path(client, version)
                resources = self._parse_all_resources(
                    json.loads(manifest_path.read_text(encoding="utf-8")),
                    version,
                )
                previous_keys = {(resource.name, resource.md5) for resource in previous}
                selected = [
                    resource
                    for resource in resources
                    if (resource.name, resource.md5) not in previous_keys
                ]
                await self._archive_resources(client, archive, version, selected)
                started = time.perf_counter()
                try:
                    uploaded = await archive.put_manifest(version, manifest_path)
                except Exception:
                    _log_artwork_action(
                        "archive",
                        version=version,
                        resource="hot_update_list.json",
                        current=current,
                        total=len(pending),
                        status="failed",
                        elapsed_seconds=time.perf_counter() - started,
                    )
                    raise
                _log_artwork_action(
                    "archive",
                    version=version,
                    resource="hot_update_list.json",
                    current=current,
                    total=len(pending),
                    status="done" if uploaded else "cached",
                    elapsed_seconds=time.perf_counter() - started,
                )
                previous = resources

    async def _resource_list_path(self, client: httpx.AsyncClient, version: str) -> Path:
        """Get the cached exact hot-update list for one resource version."""

        url = f"{self._asset_base_url}/{quote(version, safe='')}/hot_update_list.json"

        async def fetch(destination: Path) -> None:
            started = time.perf_counter()
            try:
                response = await client.get(url)
                response.raise_for_status()
                destination.write_bytes(response.content)
            except Exception:
                _log_artwork_action(
                    "list",
                    version=version,
                    resource="hot_update_list.json",
                    current=1,
                    total=1,
                    status="failed",
                    elapsed_seconds=time.perf_counter() - started,
                )
                raise
            _log_artwork_action(
                "list",
                version=version,
                resource="hot_update_list.json",
                current=1,
                total=1,
                status="done",
                elapsed_seconds=time.perf_counter() - started,
            )

        return await self._cache.file(
            version,
            PurePosixPath("artwork", "hot_update_list.json"),
            fetch,
            self._validate_resource_list,
            on_hit=lambda: _log_artwork_action(
                "list",
                version=version,
                resource="hot_update_list.json",
                current=1,
                total=1,
                status="cached",
            ),
        )

    async def _resources(self, client: httpx.AsyncClient, version: str) -> list[_Resource]:
        """Select processable artwork resources from one cached hot-update list."""

        path = await self._resource_list_path(client, version)
        payload = json.loads(path.read_text(encoding="utf-8"))
        return self._parse_resources(payload, version)

    async def _load_gallery_recipes(
        self,
        client: httpx.AsyncClient,
    ) -> _GalleryRecipes:
        task = self._gallery_recipes_task
        if task is None:
            task = asyncio.create_task(
                self._fetch_gallery_recipes(client),
                name="fetch-cn-gallery-recipes",
            )
            self._gallery_recipes_task = task
        try:
            return await await_owned(task)
        except BaseException:
            if self._gallery_recipes_task is task:
                self._gallery_recipes_task = None
            raise

    async def _fetch_gallery_recipes(
        self,
        client: httpx.AsyncClient,
    ) -> _GalleryRecipes:
        """Fetch one branch-consistent CN recipe catalog once per artwork build."""

        if self._gallery_metadata_base_url is None:
            return _GalleryRecipes("disabled", "none", ())
        version_url = f"{self._gallery_metadata_base_url}/hot_update_list.json"
        stage_url = f"{self._gallery_metadata_base_url}/gamedata/excel/stage_table.json"

        async def version() -> str:
            response = await client.get(version_url, headers={"Cache-Control": "no-cache"})
            response.raise_for_status()
            payload = response.json()
            value = payload.get("versionId") if isinstance(payload, dict) else None
            if not isinstance(value, str) or not value:
                raise ValueError("CN gallery metadata does not contain versionId")
            return value

        before = await version()
        response = await client.get(stage_url, headers={"Cache-Control": "no-cache"})
        response.raise_for_status()
        content = response.content
        after = await version()
        if before != after:
            raise RuntimeError(
                f"CN gallery metadata changed during artwork preparation: {before} to {after}"
            )
        content_digest = hashlib.sha256(content).hexdigest()

        async def materialize(destination: Path) -> None:
            await await_owned(asyncio.to_thread(destination.write_bytes, content))

        def validate(path: Path) -> tuple[GalleryArtwork, ...]:
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as error:
                raise ValueError(f"invalid cached CN gallery metadata: {error}") from error
            return self._parse_gallery_recipes(payload)

        cached = await self._cache.file(
            before,
            PurePosixPath("artwork", "gallery-recipes", f"{content_digest}.json"),
            materialize,
            validate,
        )
        recipes = validate(cached)
        return _GalleryRecipes(before, _gallery_recipe_digest(recipes), recipes)

    @staticmethod
    def _parse_gallery_recipes(payload: object) -> tuple[GalleryArtwork, ...]:
        """Normalize category-qualified Gallery Artwork layouts from stage metadata."""

        if not isinstance(payload, dict):
            raise TypeError("CN stage_table.json is not an object")
        groups = _normalized_mapping(payload.get("cgGalleryDisplays"))
        cgs = _normalized_mapping(payload.get("cgGalleryCgs"))
        categories: dict[str, ArtworkCategory] = {}
        for group_key, raw_group in groups.items():
            if not isinstance(raw_group, dict):
                raise TypeError(f"Gallery Group is not an object: {group_key}")
            group_id = _declared_gallery_identifier(
                raw_group,
                "displayId",
                group_key,
                "Gallery Group",
            )
            source = raw_group.get("cgSource")
            if not isinstance(source, str) or source.upper() not in {
                "IMAGE",
                "BACKGROUND",
            }:
                raise ValueError(f"Gallery Group has unknown cgSource: {group_id}={source!r}")
            category: ArtworkCategory = (
                "background" if source.upper() == "BACKGROUND" else "illustration"
            )
            for raw_id in _string_values(raw_group.get("cgList")):
                try:
                    raw_cg = _mapping_entry(cgs, raw_id)
                except KeyError:
                    raise ValueError(f"gallery artwork is not declared: {raw_id}")
                cg_id = _declared_gallery_identifier(
                    raw_cg,
                    "cgId",
                    raw_id,
                    "gallery artwork",
                )
                previous = categories.get(cg_id)
                if previous is not None and previous != category:
                    raise ValueError(f"gallery CG has conflicting source categories: {cg_id}")
                categories[cg_id] = category

        recipes = []
        for raw_id, raw_value in cgs.items():
            if not isinstance(raw_value, dict):
                raise TypeError(f"gallery artwork is not an object: {raw_id}")
            raw = raw_value
            cg_id = _declared_gallery_identifier(
                raw,
                "cgId",
                raw_id,
                "gallery artwork",
            )
            raw_layout = raw.get("compositeType")
            if not isinstance(raw_layout, str):
                raise TypeError(f"gallery artwork has no layout: {cg_id}")
            layout = raw_layout.lower()
            if layout == "none":
                continue
            if layout not in {"vertical", "horizontal"}:
                raise ValueError(f"unknown Gallery Artwork layout: {layout!r}")
            category = categories.get(cg_id)
            if category is None:
                raise ValueError(f"Gallery Artwork is not referenced by a Gallery Group: {cg_id}")
            raw_panels = raw.get("compositeList")
            if not isinstance(raw_panels, list) or not raw_panels:
                raise ValueError(f"Gallery Artwork has no panels: {cg_id}")
            panels = []
            for position, raw_panel in enumerate(raw_panels):
                if not isinstance(raw_panel, dict):
                    raise TypeError(f"Gallery Artwork panel is not an object: {cg_id}")
                panel_id = raw_panel.get("cgId")
                width = raw_panel.get("width")
                height = raw_panel.get("height")
                if not isinstance(panel_id, str) or not panel_id:
                    raise ValueError(f"Gallery Artwork has an invalid panel ID: {cg_id}")
                if (
                    not isinstance(width, int)
                    or isinstance(width, bool)
                    or width <= 0
                    or not isinstance(height, int)
                    or isinstance(height, bool)
                    or height <= 0
                ):
                    raise ValueError(f"Gallery Artwork has invalid dimensions: {cg_id}")
                panels.append(ArtworkPanel(panel_id, position, width, height))
            recipes.append(
                GalleryArtwork(
                    position=int(raw.get("sortId", 0)),
                    cg_id=cg_id,
                    asset_id="/".join(panel.id for panel in panels),
                    category=category,
                    layout=cast(ArtworkLayout, layout),
                    panels=tuple(panels),
                )
            )
        return tuple(sorted(recipes, key=lambda recipe: (recipe.category, recipe.asset_id)))

    @staticmethod
    def _parse_resources(payload: object, version: str) -> list[_Resource]:
        """Select artwork bundles from a HyperGryph hot-update list."""

        raw = payload.get("abInfos") if isinstance(payload, dict) else None
        if not isinstance(raw, list):
            raise TypeError(f"resource list for {version} does not contain abInfos")
        resources = [
            _Resource(
                name=item["name"],
                md5=UpstreamArtworkBuilder._parse_md5(item.get("md5"), version, item["name"]),
            )
            for item in raw
            if isinstance(item, dict)
            and isinstance(item.get("name"), str)
            and _is_artwork_resource(item["name"])
        ]
        return sorted(resources, key=lambda resource: resource.name)

    @staticmethod
    def _parse_md5(value: object, version: str, name: str) -> str:
        valid_full_md5 = isinstance(value, str) and re.fullmatch(r"[0-9A-Fa-f]{32}", value)
        valid_anon_digest = (
            fnmatch.fnmatchcase(name, "anon/*.bin")
            and isinstance(value, str)
            and re.fullmatch(r"[0-9A-Fa-f]{4}", value)
        )
        if not valid_full_md5 and not valid_anon_digest:
            raise ValueError(f"resource list entry has an invalid MD5: {version}:{name}")
        assert isinstance(value, str)
        return value.lower()

    @staticmethod
    def _parse_all_resources(payload: object, version: str) -> list[_Resource]:
        """Validate and return every asset-bundle entry in an upstream manifest."""

        raw = payload.get("abInfos") if isinstance(payload, dict) else None
        if not isinstance(raw, list):
            raise TypeError(f"resource list for {version} does not contain abInfos")
        resources: list[_Resource] = []
        names: set[str] = set()
        filenames: dict[str, str] = {}
        for position, item in enumerate(raw):
            if not isinstance(item, dict):
                raise TypeError(f"resource list entry is not an object: {version}[{position}]")
            name = item.get("name")
            md5 = item.get("md5")
            if not isinstance(name, str) or not name:
                raise ValueError(f"resource list entry has no name: {version}[{position}]")
            md5 = UpstreamArtworkBuilder._parse_md5(md5, version, name)
            _resource_member_path(name)
            if name in names:
                raise ValueError(f"resource list contains a duplicate name: {version}:{name}")
            filename = _resource_filename(name)
            previous = filenames.setdefault(filename, name)
            if previous != name:
                raise ValueError(
                    "resource list contains colliding CDN filenames: "
                    f"{version}:{previous!r} and {name!r}"
                )
            names.add(name)
            resources.append(_Resource(name, md5))
        return sorted(resources, key=lambda resource: resource.name)

    @classmethod
    def _validate_resource_list(cls, path: Path) -> None:
        cls._parse_resources(json.loads(path.read_text(encoding="utf-8")), path.parent.name)

    def _resource_url(self, version: str, resource: _Resource) -> str:
        """Translate a logical bundle name to its CDN wrapper URL."""

        filename = _resource_filename(resource.name)
        return f"{self._asset_base_url}/{quote(version, safe='')}/{quote(filename, safe='')}"

    async def _archive_resources(
        self,
        client: httpx.AsyncClient,
        archive: AssetBundleArchiveStore,
        version: str,
        resources: list[_Resource],
    ) -> None:
        """Download and upload selected wrappers with bounded concurrency."""

        if not resources:
            return
        iterator = iter(enumerate(resources, start=1))
        total = len(resources)

        async def archive_one(current: int, resource: _Resource) -> None:
            resource_root = _resource_cache_path(resource)

            def log_fetch(status: str, elapsed_seconds: float | None = None) -> None:
                _log_artwork_action(
                    "fetch",
                    version=version,
                    resource=resource.name,
                    current=current,
                    total=total,
                    status=status,
                    elapsed_seconds=elapsed_seconds,
                )

            async def materialize(fetched: Path) -> None:
                started = time.perf_counter()
                try:
                    await self._download_resource(
                        client,
                        version,
                        resource,
                        fetched / "wrapper.dat",
                    )
                except Exception:
                    log_fetch("failed", time.perf_counter() - started)
                    raise
                log_fetch("done", time.perf_counter() - started)

            fetched = await self._cache.directory(
                version,
                resource_root / "fetched",
                _stage_fingerprint("fetched", resource),
                materialize,
                lambda path: self._validate_fetched(path, resource),
                on_hit=lambda: log_fetch("cached"),
            )
            started = time.perf_counter()
            filename = _resource_filename(resource.name)
            try:
                uploaded = await archive.put_bundle(
                    version,
                    filename,
                    fetched.path / "wrapper.dat",
                    bundle_md5=resource.md5,
                )
            except Exception:
                _log_artwork_action(
                    "archive",
                    version=version,
                    resource=filename,
                    current=current,
                    total=total,
                    status="failed",
                    elapsed_seconds=time.perf_counter() - started,
                )
                raise
            _log_artwork_action(
                "archive",
                version=version,
                resource=filename,
                current=current,
                total=total,
                status="done" if uploaded else "cached",
                elapsed_seconds=time.perf_counter() - started,
            )

        async def worker() -> None:
            for current, resource in iterator:
                await archive_one(current, resource)

        tasks = [
            asyncio.create_task(worker(), name=f"asset-bundle-archive-{index}")
            for index in range(min(self._download_workers, total))
        ]
        try:
            await asyncio.gather(*tasks)
        except BaseException:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise

    async def _process_resources(
        self,
        client: httpx.AsyncClient,
        version: str,
        resources: list[_Resource],
        gallery_recipes: _GalleryRecipes | None = None,
    ) -> list[ArtworkManifest]:
        """Run selected resources concurrently without unbounded cache locks."""

        gallery_recipes = gallery_recipes or _GalleryRecipes("disabled", "none", ())

        resource_semaphore = asyncio.Semaphore(_ARTWORK_RESOURCE_WORKERS)
        download_semaphore = asyncio.Semaphore(self._download_workers)
        loop = asyncio.get_running_loop()
        executor = ProcessPoolExecutor(
            max_workers=self._extraction_workers,
            max_tasks_per_child=1,
        )

        total = len(resources)

        async def process_one(resource: _Resource, current: int) -> ArtworkManifest:
            resource_gallery_recipes = (
                gallery_recipes if _uses_gallery_recipes(resource.name) else None
            )
            recipes = (
                resource_gallery_recipes.recipes if resource_gallery_recipes is not None else ()
            )

            def log(
                action: str,
                status: str,
                elapsed_seconds: float | None = None,
            ) -> None:
                _log_artwork_action(
                    action,
                    version=version,
                    resource=resource.name,
                    current=current,
                    total=total,
                    status=status,
                    elapsed_seconds=elapsed_seconds,
                )

            async def cache_stage(
                stage,
                fingerprint,
                producer,
                validator,
                *,
                on_hit,
            ):
                namespace, relative = _processing_cache_key(
                    resource,
                    version,
                    stage,
                    fingerprint,
                )
                return await self._cache.directory(
                    namespace,
                    relative,
                    fingerprint,
                    producer,
                    validator,
                    on_hit=on_hit,
                )

            def validate_rendered(destination: Path) -> ArtworkManifest:
                return replace(read_artwork_manifest(destination), upstream_version=version)

            if resource.name.endswith(".usm"):
                score_video = _is_score_video(resource.name)
                video_id = (
                    PurePosixPath(resource.name).stem
                    if score_video
                    else _story_video_id(resource.name)
                )

                async def materialize_video_rendered(rendered: Path) -> None:
                    async def materialize_video_extracted(extracted: Path) -> None:
                        async def materialize_video_unwrapped(unwrapped: Path) -> None:
                            async def materialize_video_fetched(fetched: Path) -> None:
                                async with download_semaphore:
                                    started = time.perf_counter()
                                    try:
                                        await self._download_resource(
                                            client,
                                            version,
                                            resource,
                                            fetched / "wrapper.dat",
                                        )
                                    except Exception:
                                        log("fetch", "failed", time.perf_counter() - started)
                                        raise
                                log("fetch", "done", time.perf_counter() - started)

                            fetched = await cache_stage(
                                "fetched",
                                _stage_fingerprint("fetched", resource),
                                materialize_video_fetched,
                                lambda path: self._validate_fetched(path, resource),
                                on_hit=lambda: log("fetch", "cached"),
                            )
                            started = time.perf_counter()
                            await await_owned(
                                asyncio.to_thread(
                                    _unzip_resource,
                                    fetched.path / "wrapper.dat",
                                    resource.name,
                                    unwrapped,
                                    extract_companions=_uses_companion_streams(resource.name),
                                )
                            )
                            log("unzip", "done", time.perf_counter() - started)

                        unwrapped = await cache_stage(
                            "unwrapped",
                            _stage_fingerprint("unwrapped", resource),
                            materialize_video_unwrapped,
                            lambda path: self._validate_unwrapped(path, resource),
                            on_hit=lambda: log("unzip", "cached"),
                        )
                        started = time.perf_counter()
                        source = unwrapped.path.joinpath(
                            *_resource_member_path(resource.name).parts
                        )
                        await await_owned(
                            loop.run_in_executor(executor, _extract_score_video, source, extracted)
                        )
                        log("extract", "done", time.perf_counter() - started)

                    extracted = await cache_stage(
                        "extracted",
                        _stage_fingerprint("extracted", resource),
                        materialize_video_extracted,
                        _read_score_video_metadata,
                        on_hit=lambda: log("extract", "cached"),
                    )
                    started = time.perf_counter()
                    await await_owned(
                        loop.run_in_executor(
                            executor,
                            partial(
                                _render_usm_video,
                                extracted.path,
                                rendered,
                                version,
                                video_id,
                                score=score_video,
                            ),
                        )
                    )
                    log("compose", "done", time.perf_counter() - started)

                rendered_video = await cache_stage(
                    "rendered",
                    _stage_fingerprint("rendered", resource),
                    materialize_video_rendered,
                    validate_rendered,
                    on_hit=lambda: log("compose", "cached"),
                )
                if not isinstance(rendered_video.value, ArtworkManifest):
                    raise TypeError(f"rendered USM video has no manifest: {rendered_video.path}")
                return rendered_video.value

            async def materialize_rendered(rendered: Path) -> None:
                rendered_by_extractor = False

                async def materialize_extracted(extracted: Path) -> None:
                    nonlocal rendered_by_extractor

                    async def materialize_unwrapped(unwrapped: Path) -> None:
                        async def materialize_fetched(fetched: Path) -> None:
                            async with download_semaphore:
                                started = time.perf_counter()
                                try:
                                    await self._download_resource(
                                        client,
                                        version,
                                        resource,
                                        fetched / "wrapper.dat",
                                    )
                                except Exception:
                                    log("fetch", "failed", time.perf_counter() - started)
                                    raise
                            log("fetch", "done", time.perf_counter() - started)

                        fetched = await cache_stage(
                            "fetched",
                            _stage_fingerprint("fetched", resource),
                            materialize_fetched,
                            lambda path: self._validate_fetched(path, resource),
                            on_hit=lambda: log("fetch", "cached"),
                        )
                        started = time.perf_counter()
                        try:
                            await await_owned(
                                asyncio.to_thread(
                                    _unzip_resource,
                                    fetched.path / "wrapper.dat",
                                    resource.name,
                                    unwrapped,
                                    extract_companions=_uses_companion_streams(resource.name),
                                )
                            )
                        except Exception:
                            log("unzip", "failed", time.perf_counter() - started)
                            raise
                        log("unzip", "done", time.perf_counter() - started)

                    unwrapped = await cache_stage(
                        "unwrapped",
                        _stage_fingerprint("unwrapped", resource),
                        materialize_unwrapped,
                        lambda path: self._validate_unwrapped(path, resource),
                        on_hit=lambda: log("unzip", "cached"),
                    )
                    bundle = unwrapped.path.joinpath(*_resource_member_path(resource.name).parts)
                    try:
                        timings = await await_owned(
                            loop.run_in_executor(
                                executor,
                                _extract_and_render_artwork_resource,
                                bundle,
                                extracted,
                                rendered,
                                version,
                                recipes,
                            )
                        )
                    except _ProcessingStageError as error:
                        log(error.stage, "failed", error.elapsed_seconds)
                        raise
                    if isinstance(timings, _ProcessingTimings):
                        log("extract", "done", timings.extract_seconds)
                        log("compose", "done", timings.compose_seconds)
                    else:
                        # Test doubles and third-party executors may not return timings.
                        log("extract", "done")
                        log("compose", "done")
                    rendered_by_extractor = True

                extracted = await cache_stage(
                    "extracted",
                    _stage_fingerprint("extracted", resource),
                    materialize_extracted,
                    self._validate_extracted,
                    on_hit=lambda: log("extract", "cached"),
                )
                if not rendered_by_extractor:
                    started = time.perf_counter()
                    try:
                        await await_owned(
                            loop.run_in_executor(
                                executor,
                                _render_artwork_resource,
                                extracted.path,
                                rendered,
                                version,
                                recipes,
                            )
                        )
                    except Exception:
                        log("compose", "failed", time.perf_counter() - started)
                        raise
                    log("compose", "done", time.perf_counter() - started)

            rendered = await cache_stage(
                "rendered",
                _stage_fingerprint("rendered", resource, resource_gallery_recipes),
                materialize_rendered,
                validate_rendered,
                on_hit=lambda: log("compose", "cached"),
            )
            if not isinstance(rendered.value, ArtworkManifest):
                raise TypeError(f"rendered artwork resource has no manifest: {rendered.path}")
            return rendered.value

        async def process(resource: _Resource, current: int) -> ArtworkManifest:
            async with resource_semaphore:
                return await process_one(resource, current)

        tasks = [
            asyncio.create_task(process(resource, current))
            for current, resource in enumerate(resources, start=1)
        ]
        try:
            manifests = await asyncio.gather(*tasks)
        except BaseException:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise
        finally:
            await await_owned(asyncio.to_thread(executor.shutdown, wait=True, cancel_futures=True))

        _LOGGER.info(
            "artwork pipeline completed resources=%s resource_workers=%s download_workers=%s extraction_workers=%s",
            len(resources),
            _ARTWORK_RESOURCE_WORKERS,
            self._download_workers,
            self._extraction_workers or "default",
        )
        return list(manifests)

    async def _download_resource(
        self,
        client: httpx.AsyncClient,
        version: str,
        resource: _Resource,
        destination: Path,
    ) -> None:
        """Download one wrapper, retrying until it passes upstream admission."""

        destination.parent.mkdir(parents=True, exist_ok=True)
        await self._fetch_bundle(client, version, resource, destination)

    async def _fetch_bundle(
        self,
        client: httpx.AsyncClient,
        version: str,
        resource: _Resource,
        destination: Path,
        *,
        validate: bool = True,
    ) -> None:
        """Stream one CDN wrapper to disk and retry one failed attempt."""

        url = self._resource_url(version, resource)
        last_error: Exception | None = None
        for attempt in range(2):
            try:
                async with client.stream("GET", url) as response:
                    response.raise_for_status()
                    with destination.open("wb") as output:
                        async for chunk in response.aiter_bytes(1024 * 1024):
                            output.write(chunk)
                if validate:
                    await await_owned(
                        asyncio.to_thread(self._validate_bundle, destination, resource)
                    )
                return
            except (httpx.HTTPError, OSError, ValueError, zipfile.BadZipFile) as error:
                last_error = error
                destination.unlink(missing_ok=True)
                if attempt == 0:
                    await asyncio.sleep(0.25)
        raise RuntimeError(f"failed to download {resource.name}") from last_error

    @staticmethod
    def _validate_bundle(path: Path, resource: _Resource) -> None:
        """Verify the wrapper and its bundle against upstream's MD5."""

        with zipfile.ZipFile(path) as archive:
            digest = _archive_member_md5(archive, resource.name)
        if len(resource.md5) == 4:
            return
        if digest != resource.md5:
            raise ValueError(
                f"MD5 mismatch for {resource.name}: expected {resource.md5}, got {digest}"
            )

    @staticmethod
    def _validate_fetched(path: Path, resource: _Resource) -> Path:
        """Validate a completed ``fetched`` cache stage."""

        wrapper = path / "wrapper.dat"
        UpstreamArtworkBuilder._validate_bundle(wrapper, resource)
        return wrapper

    @staticmethod
    def _validate_unwrapped(path: Path, resource: _Resource) -> Path:
        """Validate an unwrapped bundle against the same upstream MD5."""

        bundle = path.joinpath(*_resource_member_path(resource.name).parts)
        if not bundle.is_file():
            raise ValueError(f"unwrapped bundle is missing: {bundle}")
        digest = hashlib.md5(usedforsecurity=False)
        with bundle.open("rb") as source:
            while chunk := source.read(1024 * 1024):
                digest.update(chunk)
        actual = digest.hexdigest()
        if len(resource.md5) == 4:
            return bundle
        if actual != resource.md5:
            raise ValueError(
                f"MD5 mismatch for {resource.name}: expected {resource.md5}, got {actual}"
            )
        return bundle

    @staticmethod
    def _validate_extracted(path: Path) -> Path:
        """Reject incomplete or unsafe extracted trees before cache reuse."""

        if not path.is_dir():
            raise ValueError(f"extracted artwork tree is missing: {path}")
        for candidate in path.rglob("*"):
            if candidate.is_symlink():
                raise ValueError(f"extracted artwork tree contains a symlink: {candidate}")
        return path
