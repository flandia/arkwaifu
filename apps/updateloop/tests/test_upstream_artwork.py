from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import pickle
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

import httpx
import pytest
from PIL import Image

from arkwaifu_updateloop.artwork import write_artwork_manifest
from arkwaifu_updateloop.domain import (
    ArtworkManifest,
    ArtworkRecord,
    PngArtifact,
    SourceLayerRecord,
)
from arkwaifu_updateloop.upstream import UpstreamCache
from arkwaifu_updateloop.upstream import artwork as artwork_module
from arkwaifu_updateloop.upstream.artwork import (
    UpstreamArtworkBuilder,
    _bundle_md5,
    _extract_and_render_artwork_resource,
    _ProcessingStageError,
    _Resource,
    _unzip_resource,
)
from arkwaifu_updateloop.upstream.cache import CachedDirectory


async def test_cancelled_recipe_waiter_drains_shared_fetch_before_unwinding(tmp_path, monkeypatch):
    builder = UpstreamArtworkBuilder(
        version_url="https://example.test/version",
        asset_base_url="https://example.test/assets",
        cache=UpstreamCache(tmp_path / "cache"),
    )
    started = asyncio.Event()
    finish = asyncio.Event()
    calls = 0
    recipes = artwork_module._GalleryRecipes("v1", "digest", ())

    async def fetch(_client):
        nonlocal calls
        calls += 1
        started.set()
        await finish.wait()
        return recipes

    monkeypatch.setattr(builder, "_fetch_gallery_recipes", fetch)
    cancelled = asyncio.create_task(builder._load_gallery_recipes(None))
    await started.wait()
    owned = builder._gallery_recipes_task
    cancelled.cancel()
    await asyncio.sleep(0)
    assert not cancelled.done()
    assert builder._gallery_recipes_task is owned
    other = asyncio.create_task(builder._load_gallery_recipes(None))
    await asyncio.sleep(0)
    finish.set()
    with pytest.raises(asyncio.CancelledError):
        await cancelled
    assert await other is recipes
    assert owned.done()
    assert calls == 1


async def test_extraction_worker_limit_covers_mixed_unity_and_usm_work(tmp_path, monkeypatch):
    active = peak = 0
    lock = threading.Lock()

    def work(*_args, **_kwargs):
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.02)
        with lock:
            active -= 1

    class Cache:
        async def directory(
            self, namespace, relative, fingerprint, producer, _validator, **_kwargs
        ):
            path = tmp_path / namespace / Path(*relative.parts)
            path.mkdir(parents=True, exist_ok=True)
            stage = ("fetched", "unwrapped", "extracted", "rendered")[
                len(json.loads(fingerprint)["formats"]) - 1
            ]
            if stage in {"rendered", "extracted"}:
                await producer(path)
            value = ArtworkManifest("v1", (), ()) if stage == "rendered" else None
            return CachedDirectory(path, value)

    monkeypatch.setattr(
        artwork_module,
        "ProcessPoolExecutor",
        lambda max_workers, **_kwargs: ThreadPoolExecutor(max_workers=max_workers),
    )
    for name in (
        "_extract_score_video",
        "_render_usm_video",
        "_extract_and_render_artwork_resource",
    ):
        monkeypatch.setattr(artwork_module, name, work)
    builder = UpstreamArtworkBuilder(
        version_url="https://example.test/version",
        asset_base_url="https://example.test/assets",
        cache=Cache(),
        extraction_workers=1,
    )
    resources = [
        _resource(f"avg/images/{index}.ab") if index % 2 else _resource(f"raw/video/{index}.usm")
        for index in range(8)
    ]
    manifests = await builder._process_resources(None, "v1", resources)
    assert len(manifests) == 8
    assert peak == 1


def _resource(name: str, content: bytes = b"unity asset bundle") -> _Resource:
    return _Resource(
        name,
        hashlib.md5(content, usedforsecurity=False).hexdigest(),
    )


def _write_wrapper(destination: Path, resource: _Resource, content: bytes) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(destination, "w", ZIP_DEFLATED) as archive:
        archive.writestr(resource.name, content)


def test_artwork_delta_ignores_revision_only_renames_except_for_companion_wrappers():
    plain = _resource("audio/sound_beta_2/ambience.ab")
    tagged = _resource("audio/sound_beta_2/ambience.84265c.ab")
    changed = _resource("audio/sound_beta_2/ambience.66e75e.ab", b"new audio")
    assert plain.artwork_key == tagged.artwork_key
    assert tagged.artwork_key != changed.artwork_key
    assert (
        _resource("avg/animatedkv/example.ab").artwork_key
        != _resource("avg/animatedkv/example.123456.ab").artwork_key
    )


def _content_stage_path(
    root: Path,
    resource: _Resource,
    stage: str,
    gallery_recipes=None,
) -> Path:
    fingerprint = artwork_module._stage_fingerprint(stage, resource, gallery_recipes)
    relative = artwork_module._resource_stage_cache_path(resource, stage, fingerprint)
    return root / artwork_module._ARTWORK_CONTENT_CACHE_NAMESPACE / Path(*relative.parts)


def _versioned_stage_path(root: Path, version: str, resource: _Resource, stage: str) -> Path:
    relative = artwork_module._resource_cache_path(resource) / stage
    return root / version / Path(*relative.parts)


def _empty_render(extracted: Path, rendered: Path, version: str) -> None:
    extracted.mkdir(parents=True, exist_ok=True)
    (extracted / "unity-export.txt").write_text("uncomposed", encoding="utf-8")
    write_artwork_manifest(ArtworkManifest(version, (), ()), rendered)


def test_animated_kv_unwrap_keeps_adjacent_stream_resource(tmp_path: Path):
    resource = _resource("avg/animatedkv/example.ab")
    wrapper = tmp_path / "wrapper.dat"
    with ZipFile(wrapper, "w", ZIP_DEFLATED) as archive:
        archive.writestr(resource.name, b"bundle")
        archive.writestr("avg/animatedkv/example.resource", b"stream")
        archive.writestr("avg/animatedkv/ignored.ab", b"other bundle")

    destination = tmp_path / "unwrapped"
    _unzip_resource(wrapper, resource.name, destination, extract_companions=True)

    assert (destination / resource.name).read_bytes() == b"bundle"
    assert (destination / "avg/animatedkv/example.resource").read_bytes() == b"stream"
    assert not (destination / "avg/animatedkv/ignored.ab").exists()


def test_companion_resources_keep_versioned_processing_cache_keys():
    normal = _resource("avg/images/example.ab")
    companion = _resource("avg/animatedkv/example.ab")
    fingerprint = artwork_module._stage_fingerprint("rendered", normal)

    normal_namespace, normal_path = artwork_module._processing_cache_key(
        normal,
        "version-1",
        "rendered",
        fingerprint,
    )
    companion_namespace, companion_path = artwork_module._processing_cache_key(
        companion,
        "version-1",
        "rendered",
        artwork_module._stage_fingerprint("rendered", companion),
    )
    fetched_namespace, fetched_path = artwork_module._processing_cache_key(
        normal,
        "version-1",
        "fetched",
        artwork_module._stage_fingerprint("fetched", normal),
    )

    assert normal_namespace == artwork_module._ARTWORK_CONTENT_CACHE_NAMESPACE
    assert normal_path.parts[-2] == "rendered"
    assert companion_namespace == "version-1"
    assert companion_path.parts[-1] == "rendered"
    assert fetched_namespace == "version-1"
    assert fetched_path.parts[-1] == "fetched"


def test_score_identity_change_invalidates_only_score_rendering():
    score = _resource("arts/ui/mixstory/common.ab")
    ordinary = _resource("avg/images/example.ab")

    score_fingerprint = json.loads(artwork_module._stage_fingerprint("rendered", score))
    ordinary_fingerprint = json.loads(artwork_module._stage_fingerprint("rendered", ordinary))

    assert score_fingerprint["formats"]["rendered"] == "10"
    assert score_fingerprint["score_asset_identity_format"] == "2"
    assert ordinary_fingerprint["formats"]["rendered"] == "10"
    assert "score_asset_identity_format" not in ordinary_fingerprint


@pytest.mark.parametrize(
    ("download_workers", "extraction_workers", "message"),
    [(0, None, "download_workers"), (1, 0, "extraction_workers")],
)
def test_worker_counts_must_be_positive(
    download_workers: int,
    extraction_workers: int | None,
    message: str,
    tmp_path: Path,
):
    with pytest.raises(ValueError, match=message):
        UpstreamArtworkBuilder(
            version_url="https://example.test/version",
            asset_base_url="https://example.test/assets",
            cache=UpstreamCache(tmp_path / ".cache"),
            download_workers=download_workers,
            extraction_workers=extraction_workers,
        )


def test_artwork_builder_requires_a_cache_workspace():
    with pytest.raises(TypeError, match="cache"):
        UpstreamArtworkBuilder(
            version_url="https://example.test/version",
            asset_base_url="https://example.test/assets",
        )


def test_bundle_checksum_uses_the_inner_asset_not_zip_wrapper():
    content = b"unity asset bundle"
    wrapper = BytesIO()
    with ZipFile(wrapper, "w", ZIP_DEFLATED) as archive:
        archive.writestr("avg/bg/example.ab", content)

    assert (
        _bundle_md5(wrapper.getvalue(), "avg/bg/example.ab")
        == hashlib.md5(content, usedforsecurity=False).hexdigest()
    )


def test_bundle_checksum_rejects_a_missing_inner_asset():
    wrapper = BytesIO()
    with ZipFile(wrapper, "w", ZIP_DEFLATED) as archive:
        archive.writestr("other.ab", b"data")

    with pytest.raises(ValueError, match="does not contain"):
        _bundle_md5(wrapper.getvalue(), "expected.ab")


@pytest.mark.asyncio
async def test_gallery_recipes_are_branch_consistent_and_fetched_once(tmp_path: Path):
    calls = []
    stage = {
        "cgGalleryDisplays": {
            "group": {
                "displayId": "Group",
                "cgSource": "BACKGROUND",
                "cgList": ["PanelArtwork"],
            }
        },
        "cgGalleryCgs": {
            "PanelArtwork": {
                "cgId": "PanelArtwork",
                "compositeType": "VERTICAL",
                "compositeList": [
                    {"cgId": "Top", "width": 2, "height": 1},
                    {"cgId": "Bottom", "width": 2, "height": 1},
                ],
            }
        },
    }

    def respond(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if request.url.path.endswith("hot_update_list.json"):
            return httpx.Response(200, json={"versionId": "cn-v1"})
        return httpx.Response(200, json=stage)

    builder = UpstreamArtworkBuilder(
        version_url="https://example.test/version",
        asset_base_url="https://example.test/assets",
        gallery_metadata_base_url="https://example.test/cn",
        cache=UpstreamCache(tmp_path / ".cache"),
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        first = await builder._load_gallery_recipes(client)
        second = await builder._load_gallery_recipes(client)

    assert first is second
    assert calls == [
        "/cn/hot_update_list.json",
        "/cn/gamedata/excel/stage_table.json",
        "/cn/hot_update_list.json",
    ]
    assert first.version == "cn-v1"
    assert first.cache_identity == first.digest
    assert first.recipes[0].asset_id == "Top/Bottom"
    assert first.recipes[0].category == "background"


@pytest.mark.asyncio
async def test_gallery_recipe_fetch_rejects_a_branch_race(tmp_path: Path):
    versions = iter(("cn-v1", "cn-v2"))

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("hot_update_list.json"):
            return httpx.Response(200, json={"versionId": next(versions)})
        return httpx.Response(
            200,
            json={"cgGalleryDisplays": {}, "cgGalleryCgs": {}},
        )

    builder = UpstreamArtworkBuilder(
        version_url="https://example.test/version",
        asset_base_url="https://example.test/assets",
        gallery_metadata_base_url="https://example.test/cn",
        cache=UpstreamCache(tmp_path / ".cache"),
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with pytest.raises(RuntimeError, match="changed during artwork preparation"):
            await builder._load_gallery_recipes(client)


def _gallery_recipe_stage() -> dict[str, object]:
    return {
        "cgGalleryDisplays": {
            "Group": {
                "displayId": "group",
                "cgSource": "IMAGE",
                "cgList": ["PanelArtwork"],
            }
        },
        "cgGalleryCgs": {
            "PanelArtwork": {
                "cgId": "panelartwork",
                "compositeType": "VERTICAL",
                "compositeList": [
                    {"cgId": "Top", "width": 2, "height": 1},
                    {"cgId": "Bottom", "width": 2, "height": 1},
                ],
            }
        },
    }


def test_gallery_recipe_identity_ignores_unrelated_stage_metadata():
    first = _gallery_recipe_stage()
    second = json.loads(json.dumps(first))
    second["unrelatedStageData"] = {"changed": True}

    first_recipes = UpstreamArtworkBuilder._parse_gallery_recipes(first)
    second_recipes = UpstreamArtworkBuilder._parse_gallery_recipes(second)

    assert artwork_module._gallery_recipe_digest(first_recipes) == (
        artwork_module._gallery_recipe_digest(second_recipes)
    )


def test_gallery_recipe_fingerprint_only_applies_to_static_picture_bundles():
    recipes = artwork_module._GalleryRecipes("cn-v1", "a" * 64, ())

    picture = json.loads(
        artwork_module._stage_fingerprint(
            "rendered",
            _resource("avg/images/example.ab"),
            recipes,
        )
    )
    assert picture["gallery_recipes"] == recipes.cache_identity

    for name in (
        "avg/characters/example.ab",
        "avg/items/example.ab",
        "avg/animatedkv/example.ab",
        "arts/ui/mixstory/example.ab",
        "audio/sound_beta_2/music/example.ab",
    ):
        assert not artwork_module._uses_gallery_recipes(name)


@pytest.mark.parametrize(
    ("case", "error_type", "message"),
    [
        ("unknown_source", ValueError, "unknown cgSource"),
        ("missing_cg", ValueError, "artwork is not declared"),
        ("missing_layout", TypeError, "has no layout"),
        ("group_id_mismatch", ValueError, "mapping key does not match displayId"),
        ("cg_id_mismatch", ValueError, "mapping key does not match cgId"),
    ],
)
def test_gallery_recipe_parser_rejects_modern_schema_drift(
    case: str,
    error_type: type[Exception],
    message: str,
):
    stage = _gallery_recipe_stage()
    group = stage["cgGalleryDisplays"]["Group"]
    artwork = stage["cgGalleryCgs"]["PanelArtwork"]
    if case == "unknown_source":
        group["cgSource"] = "UNKNOWN"
    elif case == "missing_cg":
        stage["cgGalleryCgs"] = {}
    elif case == "missing_layout":
        del artwork["compositeType"]
    elif case == "group_id_mismatch":
        group["displayId"] = "different"
    elif case == "cg_id_mismatch":
        artwork["cgId"] = "different"

    with pytest.raises(error_type, match=message):
        UpstreamArtworkBuilder._parse_gallery_recipes(stage)


def test_gallery_recipe_parser_preserves_slashes_in_panel_ids():
    stage = _gallery_recipe_stage()
    stage["cgGalleryCgs"]["PanelArtwork"]["compositeList"][0]["cgId"] = "top/ambiguous"

    (recipe,) = UpstreamArtworkBuilder._parse_gallery_recipes(stage)

    assert recipe.asset_id == "top/ambiguous/Bottom"


@pytest.mark.parametrize("failing_stage", ["extract", "compose"])
def test_combined_worker_reports_the_stage_that_failed(tmp_path, monkeypatch, failing_stage):
    def extract(_bundles, extracted, *, workers):
        assert workers == 1
        if failing_stage == "extract":
            raise ValueError("cannot extract")
        extracted.mkdir()

    def compose(_extracted, _rendered, _version):
        raise ValueError("cannot compose")

    monkeypatch.setattr(artwork_module, "extract_assets", extract)
    monkeypatch.setattr(artwork_module, "_render_artwork_resource", compose)

    with pytest.raises(_ProcessingStageError) as raised:
        _extract_and_render_artwork_resource(
            tmp_path / "bundle.ab",
            tmp_path / "extracted",
            tmp_path / "rendered",
            "version",
        )

    assert raised.value.stage == failing_stage
    assert raised.value.elapsed_seconds >= 0
    restored = pickle.loads(pickle.dumps(raised.value))
    assert (restored.stage, restored.elapsed_seconds) == (
        failing_stage,
        raised.value.elapsed_seconds,
    )


@pytest.mark.asyncio
async def test_complete_history_is_additive_and_latest_identity_wins(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    image = PngArtifact.from_image(Image.new("RGBA", (1, 1)))
    original = ArtworkRecord("shared", "illustration", image)
    replacement_image = PngArtifact.from_image(Image.new("RGBA", (1, 1), (1, 2, 3, 255)))
    replacement = ArtworkRecord("shared", "illustration", replacement_image)
    transient = ArtworkRecord("temporary", "background", image)
    same_id_other_category = ArtworkRecord("shared", "background", image)
    old_source = SourceLayerRecord("source", "char", "body", "1", image)
    new_source = SourceLayerRecord(
        "source",
        "char",
        "whole_body",
        "1",
        image,
    )
    manifests = {
        "v1": ArtworkManifest("v1", (original, transient), (old_source,)),
        "v2": ArtworkManifest("v2", (replacement,), (new_source,)),
        "v3": ArtworkManifest("v3", (same_id_other_category,), ()),
    }
    calls = []
    builder = UpstreamArtworkBuilder(
        version_url="https://example.test/version",
        asset_base_url="https://example.test/assets",
        cache=UpstreamCache(tmp_path / ".cache"),
    )

    async def build(version, active, force):
        calls.append((version, active, force))
        return manifests[version]

    monkeypatch.setattr(builder, "build", build)
    caplog.set_level(logging.INFO, logger=artwork_module.__name__)

    result = await builder.build_history(("v1", "v2", "v3"))

    assert calls == [
        ("v1", None, False),
        ("v2", "v1", False),
        ("v3", "v2", False),
    ]
    assert result.upstream_version == "v3"
    assert result.artworks == (
        replace(same_id_other_category, res_version="v3"),
        replace(transient, res_version="v1"),
        replace(replacement, res_version="v2"),
    )
    assert result.source_layers == (replace(new_source, res_version="v2"),)
    version_records = [
        record for record in caplog.records if getattr(record, "action", None) == "version"
    ]
    assert [(record.res_version, record.status) for record in version_records] == [
        ("v1", "done"),
        ("v2", "done"),
        ("v3", "done"),
    ]
    assert [(record.current, record.total) for record in version_records] == [
        (1, 3),
        (2, 3),
        (3, 3),
    ]
    assert all(record.elapsed_ms >= 0 for record in version_records)


@pytest.mark.asyncio
async def test_cold_fetched_stage_retries_a_corrupt_wrapper(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    content = b"valid unity asset bundle"
    resource = _resource("avg/images/retry.ab", content)
    wrapper = BytesIO()
    with ZipFile(wrapper, "w", ZIP_DEFLATED) as archive:
        archive.writestr(resource.name, content)
    valid_wrapper = wrapper.getvalue()
    wrapper = BytesIO()
    with ZipFile(wrapper, "w", ZIP_DEFLATED) as archive:
        archive.writestr(resource.name, b"corrupt bundle contents")
    corrupt_wrapper = wrapper.getvalue()
    requests = 0

    def executor_factory(*, max_workers: int | None, max_tasks_per_child: int):
        assert max_tasks_per_child == 1
        return ThreadPoolExecutor(max_workers=max_workers)

    async def respond(_request: httpx.Request) -> httpx.Response:
        nonlocal requests
        requests += 1
        return httpx.Response(200, content=corrupt_wrapper if requests == 1 else valid_wrapper)

    builder = UpstreamArtworkBuilder(
        version_url="https://example.test/version",
        asset_base_url="https://example.test/assets",
        cache=UpstreamCache(tmp_path / ".cache"),
        extraction_workers=1,
    )

    def process_resource(
        _bundle: Path,
        extracted: Path,
        rendered: Path,
        upstream_version: str,
        _recipes=(),
    ) -> None:
        _empty_render(extracted, rendered, upstream_version)

    monkeypatch.setattr(artwork_module, "ProcessPoolExecutor", executor_factory)
    monkeypatch.setattr(artwork_module, "_extract_and_render_artwork_resource", process_resource)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        manifests = await builder._process_resources(client, "version", [resource])

    assert requests == 2
    assert manifests == [ArtworkManifest("version", (), ())]
    cached_wrapper = (
        _versioned_stage_path(tmp_path / ".cache", "version", resource, "fetched") / "wrapper.dat"
    )
    UpstreamArtworkBuilder._validate_bundle(cached_wrapper, resource)


@pytest.mark.asyncio
async def test_current_gallery_image_bundles_are_selected(tmp_path: Path):
    builder = UpstreamArtworkBuilder(
        version_url="https://example.test/version",
        asset_base_url="https://x",
        cache=UpstreamCache(tmp_path / ".cache"),
    )

    async def respond(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "abInfos": [
                    {"name": "avg/images/76_i01_2.ab", "md5": "AABB" * 8},
                    {"name": "avg/backgrounds/76_g1.ab", "md5": "BBCC" * 8},
                    {"name": "unrelated/data.ab", "md5": "CCDD" * 8},
                ]
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        resources = await builder._resources(client, "version")

    assert [(resource.name, resource.md5) for resource in resources] == [
        ("avg/backgrounds/76_g1.ab", "bbcc" * 8),
        ("avg/images/76_i01_2.ab", "aabb" * 8),
    ]


@pytest.mark.asyncio
async def test_story_media_and_animated_bundles_are_selected(tmp_path: Path):
    builder = UpstreamArtworkBuilder(
        version_url="https://example.test/version",
        asset_base_url="https://x",
        cache=UpstreamCache(tmp_path / ".cache"),
    )

    async def respond(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "abInfos": [
                    {"name": "avg/animatedkv/act3mainss_01.ab", "md5": "AA11" * 8},
                    {"name": "audio/sound_beta_2/music/act16main/intro.ab", "md5": "BB22" * 8},
                    {"name": "audio/custom_se/act50side/impact.ab", "md5": "CC33" * 8},
                    {"name": "audio/sound_beta_2/battle/b_char.ab", "md5": "BC44" * 8},
                    {"name": "audio/sound_beta_2/ambience.66e75e.ab", "md5": "AD55" * 8},
                    {"name": "audio/sound_beta_2/dialog.cbfba8.ab", "md5": "DC66" * 8},
                    {"name": "audio/sound_beta_2/beta1leaveover.9243e8.ab", "md5": "BD77" * 8},
                    {"name": "audio/sound_beta_2/dialog.backup.ab", "md5": "BD88" * 8},
                    {"name": "raw/video/03.usm", "md5": "DD44" * 8},
                    {"name": "audio/sound_beta_2/voice_en/foo.ab", "md5": "EE55" * 8},
                    {"name": "avg/effects/background/spark.ab", "md5": "FF66" * 8},
                ]
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        resources = await builder._resources(client, "version")

    assert [(resource.name, resource.md5) for resource in resources] == [
        ("audio/custom_se/act50side/impact.ab", "cc33" * 8),
        ("audio/sound_beta_2/ambience.66e75e.ab", "ad55" * 8),
        ("audio/sound_beta_2/battle/b_char.ab", "bc44" * 8),
        ("audio/sound_beta_2/beta1leaveover.9243e8.ab", "bd77" * 8),
        ("audio/sound_beta_2/dialog.cbfba8.ab", "dc66" * 8),
        ("audio/sound_beta_2/music/act16main/intro.ab", "bb22" * 8),
        ("avg/animatedkv/act3mainss_01.ab", "aa11" * 8),
        ("raw/video/03.usm", "dd44" * 8),
    ]


@pytest.mark.asyncio
async def test_resource_processing_starts_while_another_download_is_in_flight(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    processing_started = threading.Event()
    overlap_observed = False

    def executor_factory(*, max_workers: int | None, max_tasks_per_child: int):
        assert max_tasks_per_child == 1
        return ThreadPoolExecutor(max_workers=max_workers)

    content = b"overlap bundle"

    def process_resource(
        bundle: Path,
        extracted: Path,
        rendered: Path,
        upstream_version: str,
        _recipes=(),
    ) -> None:
        if bundle.name == "first.ab":
            processing_started.set()
        _empty_render(extracted, rendered, upstream_version)

    builder = UpstreamArtworkBuilder(
        version_url="https://example.test/version",
        asset_base_url="https://example.test/assets",
        cache=UpstreamCache(tmp_path / ".cache"),
        download_workers=2,
        extraction_workers=2,
    )

    async def download(
        _client: httpx.AsyncClient,
        _version: str,
        resource: _Resource,
        destination: Path,
    ) -> Path:
        nonlocal overlap_observed
        if resource.name.endswith("second.ab"):
            overlap_observed = await asyncio.wait_for(
                asyncio.to_thread(processing_started.wait), timeout=2
            )
        _write_wrapper(destination, resource, content)
        return destination

    monkeypatch.setattr(artwork_module, "ProcessPoolExecutor", executor_factory)
    monkeypatch.setattr(artwork_module, "_extract_and_render_artwork_resource", process_resource)
    monkeypatch.setattr(builder, "_download_resource", download)

    resources = [
        _resource("avg/images/first.ab", content),
        _resource("avg/images/second.ab", content),
    ]
    async with httpx.AsyncClient() as client:
        manifests = await builder._process_resources(client, "version", resources)

    assert overlap_observed
    assert len(manifests) == 2


@pytest.mark.asyncio
async def test_resource_processing_concurrency_is_bounded(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    resource_limit = 32
    active = 0
    maximum = 0
    saturated = asyncio.Event()
    release = asyncio.Event()
    cache = UpstreamCache(tmp_path / ".cache")

    async def directory(*_args, **_kwargs):
        nonlocal active, maximum
        active += 1
        maximum = max(maximum, active)
        if active == resource_limit:
            saturated.set()
        try:
            await release.wait()
            return CachedDirectory(
                tmp_path,
                ArtworkManifest("version", (), ()),
            )
        finally:
            active -= 1

    monkeypatch.setattr(cache, "directory", directory)
    builder = UpstreamArtworkBuilder(
        version_url="https://example.test/version",
        asset_base_url="https://example.test/assets",
        cache=cache,
    )
    resources = [
        _resource(f"avg/images/resource-{index}.ab") for index in range(resource_limit + 1)
    ]

    async with httpx.AsyncClient() as client:
        operation = asyncio.create_task(builder._process_resources(client, "version", resources))
        await asyncio.wait_for(saturated.wait(), timeout=2)
        await asyncio.sleep(0)
        observed = maximum
        release.set()
        manifests = await operation

    assert observed == resource_limit
    assert len(manifests) == len(resources)


@pytest.mark.asyncio
async def test_build_returns_promoted_file_backed_paths_in_cache_workspace(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    content = b"callback bundle"
    resource = _resource("avg/images/callback.ab", content)

    def executor_factory(*, max_workers: int | None, max_tasks_per_child: int):
        assert max_tasks_per_child == 1
        return ThreadPoolExecutor(max_workers=max_workers)

    def process_resource(
        _bundle: Path,
        extracted: Path,
        rendered: Path,
        upstream_version: str,
        _recipes=(),
    ) -> None:
        image = PngArtifact.from_image(Image.new("RGBA", (2, 3), (1, 2, 3, 255)))
        write_artwork_manifest(
            ArtworkManifest(
                upstream_version,
                (ArtworkRecord("callback", "illustration", image),),
                (),
            ),
            rendered,
        )
        extracted.mkdir(parents=True, exist_ok=True)

    builder = UpstreamArtworkBuilder(
        version_url="https://example.test/version",
        asset_base_url="https://example.test/assets",
        cache=UpstreamCache(tmp_path / ".cache"),
        extraction_workers=1,
    )

    async def resources(_client: httpx.AsyncClient, _version: str) -> list[_Resource]:
        return [resource]

    async def download(
        _client: httpx.AsyncClient,
        _version: str,
        selected: _Resource,
        destination: Path,
    ) -> Path:
        _write_wrapper(destination, selected, content)
        return destination

    monkeypatch.setattr(artwork_module, "ProcessPoolExecutor", executor_factory)
    monkeypatch.setattr(artwork_module, "_extract_and_render_artwork_resource", process_resource)
    monkeypatch.setattr(builder, "_resources", resources)
    monkeypatch.setattr(builder, "_download_resource", download)

    merged = await builder.build("version", None, False)

    path = merged.artworks[0].image.path
    assert path is not None and path.is_file()
    cache_root = tmp_path / ".cache"
    rendered = _content_stage_path(
        cache_root, resource, "rendered", artwork_module._GalleryRecipes("disabled", "none", ())
    )
    assert path.is_relative_to(rendered)
    assert (
        _versioned_stage_path(cache_root, "version", resource, "fetched") / "wrapper.dat"
    ).is_file()
    assert (
        _content_stage_path(cache_root, resource, "unwrapped") / "avg" / "images" / "callback.ab"
    ).is_file()
    assert _content_stage_path(cache_root, resource, "extracted").is_dir()


@pytest.mark.asyncio
async def test_staged_content_cache_reuses_versions_and_render_variants(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    downloads = 0
    extractions = 0
    renders = 0
    content = b"cached bundle"

    def executor_factory(*, max_workers: int | None, max_tasks_per_child: int):
        assert max_tasks_per_child == 1
        return ThreadPoolExecutor(max_workers=max_workers)

    def process_resource(
        _bundle: Path,
        extracted: Path,
        rendered: Path,
        upstream_version: str,
        _recipes=(),
    ) -> None:
        nonlocal extractions, renders
        extractions += 1
        renders += 1
        _empty_render(extracted, rendered, upstream_version)

    def render_resource(
        extracted: Path,
        rendered: Path,
        upstream_version: str,
        _recipes=(),
    ) -> None:
        nonlocal renders
        renders += 1
        assert (extracted / "unity-export.txt").read_text(encoding="utf-8") == "uncomposed"
        write_artwork_manifest(ArtworkManifest(upstream_version, (), ()), rendered)

    builder = UpstreamArtworkBuilder(
        version_url="https://example.test/version",
        asset_base_url="https://example.test/assets",
        extraction_workers=1,
        cache=UpstreamCache(tmp_path / ".cache"),
    )

    async def download(
        _client: httpx.AsyncClient,
        _version: str,
        selected: _Resource,
        destination: Path,
    ) -> Path:
        nonlocal downloads
        downloads += 1
        _write_wrapper(destination, selected, content)
        return destination

    monkeypatch.setattr(artwork_module, "ProcessPoolExecutor", executor_factory)
    monkeypatch.setattr(artwork_module, "_extract_and_render_artwork_resource", process_resource)
    monkeypatch.setattr(artwork_module, "_render_artwork_resource", render_resource)
    monkeypatch.setattr(builder, "_download_resource", download)
    resource = _resource("avg/images/cached.ab", content)
    recipes_a_v1 = artwork_module._GalleryRecipes("cn-v1", "a" * 64, ())
    recipes_a_v2 = artwork_module._GalleryRecipes("cn-v2", "a" * 64, ())
    recipes_b = artwork_module._GalleryRecipes("cn-v3", "b" * 64, ())
    caplog.set_level(logging.INFO, logger=artwork_module.__name__)

    async with httpx.AsyncClient() as client:
        first = await builder._process_resources(client, "version-1", [resource], recipes_a_v1)
        second = await builder._process_resources(client, "version-2", [resource], recipes_a_v2)

    assert downloads == 1
    assert extractions == 1
    assert renders == 1
    assert first[0].upstream_version == "version-1"
    assert second[0].upstream_version == "version-2"
    assert first[0].artworks == second[0].artworks
    action_records = [record for record in caplog.records if hasattr(record, "action")]
    assert [(record.action, record.status) for record in action_records] == [
        ("fetch", "done"),
        ("unzip", "done"),
        ("extract", "done"),
        ("compose", "done"),
        ("compose", "cached"),
    ]
    assert [record.res_version for record in action_records] == [
        "version-1",
        "version-1",
        "version-1",
        "version-1",
        "version-2",
    ]
    assert all((record.current, record.total) == (1, 1) for record in action_records)

    cache_root = tmp_path / ".cache"
    stage_paths = {
        stage: _content_stage_path(
            cache_root,
            resource,
            stage,
            recipes_a_v1 if stage == "rendered" else None,
        )
        for stage in ("unwrapped", "extracted", "rendered")
    }
    fetched_path = _versioned_stage_path(cache_root, "version-1", resource, "fetched")
    assert (fetched_path / "wrapper.dat").is_file()
    assert (stage_paths["unwrapped"] / "avg" / "images" / "cached.ab").is_file()
    assert (stage_paths["extracted"] / "unity-export.txt").is_file()
    assert (stage_paths["rendered"] / "manifest.json").is_file()
    assert (fetched_path / ".arkwaifu-cache.json").is_file()
    for stage in ("unwrapped", "extracted", "rendered"):
        assert (stage_paths[stage] / ".arkwaifu-cache.json").is_file()

    async with httpx.AsyncClient() as client:
        changed_recipe = await builder._process_resources(
            client, "version-3", [resource], recipes_b
        )
        reused_recipe = await builder._process_resources(
            client, "version-4", [resource], recipes_a_v1
        )

    assert changed_recipe[0].upstream_version == "version-3"
    assert reused_recipe[0].upstream_version == "version-4"
    assert downloads == 1
    assert extractions == 1
    assert renders == 2
    assert (
        _content_stage_path(cache_root, resource, "rendered", recipes_b) / "manifest.json"
    ).is_file()

    manifest_path = stage_paths["rendered"] / "manifest.json"
    payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    payload["upstream_version"] = "wrong-version"
    manifest_path.write_text(json.dumps(payload), encoding="utf-8")

    async with httpx.AsyncClient() as client:
        manifests = await builder._process_resources(client, "version-5", [resource], recipes_a_v1)

    assert downloads == 1
    assert extractions == 1
    assert renders == 2
    assert manifests[0].upstream_version == "version-5"
    assert manifests[0].artworks == ()
    assert manifests[0].source_layers == ()

    payload["artworks"] = "corrupt"
    manifest_path.write_text(json.dumps(payload), encoding="utf-8")
    async with httpx.AsyncClient() as client:
        await builder._process_resources(client, "version-6", [resource], recipes_a_v1)

    assert downloads == 1
    assert extractions == 1
    assert renders == 3

    changed_content = b"changed cached bundle"
    changed = _resource(resource.name, changed_content)
    content = changed_content
    async with httpx.AsyncClient() as client:
        await builder._process_resources(client, "version-6", [changed], recipes_a_v1)

    changed_path = _content_stage_path(cache_root, changed, "rendered", recipes_a_v1)
    assert manifest_path.is_file()
    assert (changed_path / "manifest.json").is_file()
    assert downloads == 2
    assert extractions == 2
    assert renders == 4
