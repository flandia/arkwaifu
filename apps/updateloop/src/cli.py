"""Provide the command-line interface of the Arkwaifu update loop."""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import selectors
import sys
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import cast

from dotenv import load_dotenv

from .config import Settings
from .domain import ArtworkManifest, LocaleManifest, LocaleUnit
from .drive_archive import DriveArchive
from .object_store import S3ObjectStore
from .updater import Updater, UpdateRequest, UpdateUnit
from .upstream import UpstreamArtworkBuilder, UpstreamCache, UpstreamLocaleBuilder
from .upstream.artwork_history import WindowsVersionHistory

_ALL_UNITS: tuple[UpdateUnit, ...] = ("artwork", "CN", "EN", "JP", "KR", "TW")
_STRUCTURED_LOG_FIELDS = (
    "action",
    "status",
    "res_version",
    "resource",
    "current",
    "total",
    "elapsed_ms",
)
_LOGGER = logging.getLogger(__name__)


class _JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "timestamp": datetime.now(UTC).isoformat(),
            "level": record.levelname.lower(),
            "message": record.getMessage(),
        }
        payload.update(
            (field, getattr(record, field))
            for field in _STRUCTURED_LOG_FIELDS
            if hasattr(record, field)
        )
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(
            payload,
            ensure_ascii=False,
            separators=(",", ":"),
        )


def _configure_logging(*, suppress_incomplete_upstream_warnings: bool = False) -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(_JsonFormatter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger(
        "arkwaifu_updateloop.incomplete_upstream"
    ).disabled = suppress_incomplete_upstream_warnings


def _unit(value: str) -> UpdateUnit:
    normalized = "artwork" if value.lower() == "artwork" else value.upper()
    if normalized not in _ALL_UNITS:
        raise argparse.ArgumentTypeError(f"unknown update unit: {value}")
    return cast(UpdateUnit, normalized)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="updateloop")
    commands = parser.add_subparsers(dest="command", required=True)
    archive = commands.add_parser("archive", help="archive CN/Windows files to Drive independently")
    archive.add_argument(
        "--through", metavar="RES_VERSION", help="stop after this recorded version"
    )
    check = commands.add_parser("check", help="check for pending updates without publishing")
    check.add_argument(
        "--database-cache-dir",
        type=Path,
        help="reuse the published database when its origin ETag and cached bytes match",
    )
    run = commands.add_parser("run", help="update selected units")
    run.add_argument("units", nargs="*", type=_unit)
    run.add_argument("--force", action="store_true")
    run.add_argument(
        "--complete",
        action="store_true",
        help="rebuild artwork additively across every recorded Windows resVersion",
    )
    run.add_argument(
        "--no-cache",
        action="store_true",
        help="use temporary storage without reading or writing ./.cache",
    )
    run.add_argument(
        "--suppress-incomplete-upstream-warnings",
        action="store_true",
        help="do not warn about expected incomplete upstream data",
    )
    return parser


def _validate_arguments(parser: argparse.ArgumentParser, args: argparse.Namespace) -> None:
    """Enforce run-mode combinations which argparse cannot express declaratively."""

    if args.command == "run" and args.complete:
        if args.force:
            parser.error("--complete cannot be combined with --force")
        if args.units != ["artwork"]:
            parser.error("--complete requires exactly one update unit: artwork")
    if args.command == "run" and args.force and (not args.units or "artwork" in args.units):
        parser.error("--force is available only for locale-only updates")


def _object_store(settings: Settings, *, database_cache_dir: Path | None = None) -> S3ObjectStore:
    """Configure storage, enabling database reuse only for an explicit preflight cache."""
    return S3ObjectStore(
        bucket=settings.s3_bucket,
        region=settings.s3_region,
        access_key_id=settings.s3_access_key_id,
        secret_access_key=settings.s3_secret_access_key,
        endpoint_url=settings.s3_endpoint_url,
        path_style=settings.s3_path_style,
        database_cache_dir=database_cache_dir,
    )


def _updater(settings: Settings) -> Updater:
    return Updater(_object_store(settings))


def _artwork_builder(settings: Settings, cache: UpstreamCache) -> UpstreamArtworkBuilder:
    return UpstreamArtworkBuilder(
        version_url=settings.artwork_version_url,
        asset_base_url=settings.artwork_asset_base_url,
        download_workers=settings.download_workers,
        extraction_workers=settings.extraction_workers,
        cache=cache,
        gallery_metadata_base_url=(
            "https://raw.githubusercontent.com/ArknightsAssets/ArknightsGamedata/master/cn"
        ),
    )


async def _windows_history(
    settings: Settings, cache: UpstreamCache, current: str
) -> tuple[str, ...]:
    history = WindowsVersionHistory(
        github_api_url=settings.github_api_url,
        github_raw_url="https://raw.githubusercontent.com",
        github_token=settings.github_token,
        cache=cache,
    )
    return await history.versions(current)


async def _archive_drive(through: str | None) -> int:
    settings = Settings.from_environment(drive_only=True)
    if not settings.archive_drive_folder_id:
        raise ValueError("archive requires ARKWAIFU_ARCHIVE_DRIVE_FOLDER_ID")
    store = DriveArchive(settings.archive_drive_folder_id, settings.download_workers)
    with tempfile.TemporaryDirectory(prefix="arkwaifu-archive-") as temporary:
        cache = UpstreamCache(Path(temporary))
        builder = _artwork_builder(settings, cache)
        versions = await _windows_history(settings, cache, await builder.detect_version())
        if through is not None:
            if through not in versions:
                raise ValueError(f"end version missing from Windows history: {through}")
            versions = versions[: versions.index(through) + 1]
        await store.archive_history(versions, builder)
    return 0


async def _prepare_artwork(
    settings: Settings,
    cache: UpstreamCache,
    *,
    complete: bool = False,
) -> UpdateRequest:
    builder = _artwork_builder(settings, cache)
    res_version = await builder.detect_version()

    if complete:
        versions = await _windows_history(settings, cache, res_version)

        async def build_complete(_active: str | None, _force: bool) -> ArtworkManifest:
            return await builder.build_history(versions)

        return UpdateRequest("artwork", res_version, build_complete, complete=True)

    async def build(active: str | None, force: bool) -> ArtworkManifest:
        return await builder.build(res_version, active, force)

    return UpdateRequest("artwork", res_version, build)


def _locale_builder(
    settings: Settings,
    cache: UpstreamCache,
) -> UpstreamLocaleBuilder:
    return UpstreamLocaleBuilder(
        github_api_url=settings.github_api_url,
        github_token=settings.github_token,
        cache=cache,
    )


async def _prepare_locale(
    builder: UpstreamLocaleBuilder,
    unit: LocaleUnit,
) -> UpdateRequest:
    res_version = await builder.detect_version(unit)

    async def build(active: str | None, force: bool) -> LocaleManifest:
        return await builder.build(unit, res_version, active, force)

    return UpdateRequest(unit, res_version, build)


async def _run(
    units: list[UpdateUnit],
    *,
    force: bool,
    complete: bool = False,
    use_cache: bool = True,
) -> int:
    settings = Settings.from_environment()
    if use_cache:
        cache = UpstreamCache(Path.cwd() / ".cache")
        _LOGGER.info("cache=enabled path=%s", cache.root)
        return await _run_with_cache(
            settings,
            units,
            force=force,
            complete=complete,
            cache=cache,
        )
    with tempfile.TemporaryDirectory(prefix="arkwaifu-run-") as temporary:
        cache = UpstreamCache(Path(temporary) / "upstream")
        _LOGGER.info("cache=ephemeral path=%s", cache.root)
        return await _run_with_cache(
            settings,
            units,
            force=force,
            complete=complete,
            cache=cache,
        )


async def _check(*, database_cache_dir: Path | None = None) -> int:
    """Print a JSON decision after read-only detection of database updates."""

    try:
        settings = Settings.from_environment()
        with tempfile.TemporaryDirectory(prefix="arkwaifu-preflight-") as temporary:
            cache = UpstreamCache(Path(temporary))
            builder = _locale_builder(settings, cache)
            try:
                async with asyncio.TaskGroup() as group:
                    artwork = group.create_task(_prepare_artwork(settings, cache))
                    locales = [
                        group.create_task(_prepare_locale(builder, cast(LocaleUnit, unit)))
                        for unit in _ALL_UNITS
                        if unit != "artwork"
                    ]
                requests = [artwork.result(), *(task.result() for task in locales)]
                store = _object_store(settings, database_cache_dir=database_cache_dir)
                database_update = await Updater(store).needs_update(requests)
            finally:
                await builder.aclose()
        decision: dict[str, object] = {
            "update_needed": database_update,
            "database_update": database_update,
        }
        if database_cache_dir is not None:
            decision["database_cache_key"] = store.database_cache_key
        print(json.dumps(decision))
        return 0
    except Exception:
        _LOGGER.exception("update check status=failed")
        return 1


async def _run_with_cache(
    settings: Settings,
    units: list[UpdateUnit],
    *,
    force: bool,
    complete: bool,
    cache: UpstreamCache,
) -> int:
    """Prepare requested datasets concurrently and publish them as one database."""

    requested_units = tuple(dict.fromkeys(units or _ALL_UNITS))
    updater = _updater(settings)
    locale_builder = (
        _locale_builder(settings, cache)
        if any(unit != "artwork" for unit in requested_units)
        else None
    )
    preparation_tasks: dict[UpdateUnit, asyncio.Task[UpdateRequest]] = {}
    try:
        for unit in requested_units:
            if unit == "artwork":
                preparation = _prepare_artwork(settings, cache, complete=complete)
            else:
                if locale_builder is None:
                    raise AssertionError("locale builder was not created")
                preparation = _prepare_locale(locale_builder, cast(LocaleUnit, unit))
            preparation_tasks[unit] = asyncio.create_task(preparation, name=f"prepare-{unit}")

        update_requests: list[UpdateRequest] = []
        preparation_failed = False
        outcomes = await asyncio.gather(*preparation_tasks.values(), return_exceptions=True)
        for unit, outcome in zip(preparation_tasks, outcomes, strict=True):
            if isinstance(outcome, BaseException):
                preparation_failed = True
                _LOGGER.error(
                    "unit=%s status=failed",
                    unit,
                    exc_info=(type(outcome), outcome, outcome.__traceback__),
                )
            else:
                update_requests.append(outcome)
        if preparation_failed:
            return 1
        try:
            results = await updater.run(update_requests, force=force)
        except Exception:
            _LOGGER.exception("database status=failed units=%s", requested_units)
            return 1
        for result in results:
            _LOGGER.info(
                "unit=%s status=%s res_version=%s",
                result.unit,
                result.status,
                result.res_version,
            )
        return 0
    finally:
        unfinished = [task for task in preparation_tasks.values() if not task.done()]
        for task in unfinished:
            task.cancel()
        if unfinished:
            await asyncio.gather(*unfinished, return_exceptions=True)
        if locale_builder is not None:
            await locale_builder.aclose()


def main(argv: list[str] | None = None) -> None:
    """Run the command-line interface and exit with the update result."""

    parser = _parser()
    args = parser.parse_args(argv)
    _validate_arguments(parser, args)
    load_dotenv(Path.cwd() / ".env", override=False)
    _configure_logging(
        suppress_incomplete_upstream_warnings=getattr(
            args, "suppress_incomplete_upstream_warnings", False
        )
    )
    if args.command == "archive":
        operation = _archive_drive(args.through)
    elif args.command == "check":
        operation = _check(database_cache_dir=args.database_cache_dir)
    else:
        operation = _run(
            args.units,
            force=args.force,
            complete=args.complete,
            use_cache=not args.no_cache,
        )
    if sys.platform == "win32":
        loop_factory = lambda: asyncio.SelectorEventLoop(selectors.SelectSelector())
        with asyncio.Runner(loop_factory=loop_factory) as runner:
            exit_code = runner.run(operation)
    else:
        exit_code = asyncio.run(operation)
    raise SystemExit(exit_code)
