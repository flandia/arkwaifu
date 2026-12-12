import hashlib
import io
import json
import shutil
import zipfile
from types import SimpleNamespace

import httpx
import pytest

from arkwaifu_updateloop.drive_archive import DriveArchive
from arkwaifu_updateloop.extraction import unity
from arkwaifu_updateloop.upstream.artwork import (
    UpstreamArtworkBuilder,
    _Resource,
    _resource_filename,
)
from arkwaifu_updateloop.upstream.cache import UpstreamCache


@pytest.mark.parametrize(
    ("name", "filename"),
    [
        ("arts/ui/mixstory/common.802591.ab", "arts_ui_mixstory_common.802591.dat"),
        ("avg/bg/intro#1.ab", "avg_bg_intro__1.dat"),
        ("catalog.idx", "catalog.dat"),
    ],
)
def test_cdn_wrapper_filename(name, filename):
    assert _resource_filename(name) == filename


def test_archive_manifest_accepts_short_anon_digest():
    resources = UpstreamArtworkBuilder._parse_all_resources(
        {
            "abInfos": [
                {
                    "name": "anon/f97e80db75bb062d98254cfb40e2d578.bin",
                    "md5": "26A8",
                }
            ]
        },
        "v1",
    )

    assert [(resource.name, resource.md5) for resource in resources] == [
        ("anon/f97e80db75bb062d98254cfb40e2d578.bin", "26a8")
    ]


def test_archive_manifest_rejects_short_digest_for_other_resources():
    with pytest.raises(ValueError, match="invalid MD5"):
        UpstreamArtworkBuilder._parse_all_resources(
            {
                "abInfos": [
                    {
                        "name": "avg/bg/example.ab",
                        "md5": "26A8",
                    }
                ]
            },
            "v1",
        )


def wrapper(name, data, companion=b""):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        for member, content in [(name, data), ("companion.resource", companion)]:
            archive.writestr(zipfile.ZipInfo(member), content)
    return output.getvalue()


@pytest.fixture
def anonymous_bundle(monkeypatch):
    obj = SimpleNamespace(
        type=SimpleNamespace(name="AssetBundle"), peek_name=lambda: "init/config/common.ab"
    )
    monkeypatch.setattr(unity.UnityPy, "load", lambda data: SimpleNamespace(objects=[obj]))


def test_short_value_checks_original_unity_name(tmp_path, anonymous_bundle):
    name = "anon/f97e80db75bb062d98254cfb40e2d578.bin"
    file = tmp_path / "wrapper.dat"
    data = b"changed payload"
    file.write_bytes(wrapper(name, data))
    UpstreamArtworkBuilder._validate_bundle(file, _Resource(name, "26a8"))
    with pytest.raises(ValueError, match="anonymous name mismatch"):
        UpstreamArtworkBuilder._validate_bundle(
            file, _Resource(name, hashlib.md5(data).hexdigest()[:4])
        )


@pytest.mark.parametrize("use_rclone", [False, True], ids=["offline", "rclone"])
async def test_manifest_restore_and_retry(tmp_path, monkeypatch, use_rclone, anonymous_bundle):
    if use_rclone and not shutil.which("rclone"):
        pytest.skip("install rclone for the offline transfer integration test")
    remote = tmp_path / "remote"
    remote.mkdir()
    monkeypatch.setenv("RCLONE_CONFIG", str(tmp_path / "rclone.conf"))
    monkeypatch.setenv("RCLONE_CONFIG_ARCHIVE_TYPE", "alias")
    monkeypatch.setenv("RCLONE_CONFIG_ARCHIVE_REMOTE", str(remote))
    data = b"unchanged inner bundle"
    name = "ui/example.123abc.ab"
    contents = {
        "v1": {name: data, "old.ab": data, "index.idx": b"1", "anon/test.bin": b"a"},
        "v2": {name: data, "new.ab": data, "index.idx": b"2", "anon/renamed.bin": b"b"},
        "v3": {name: data, "old.ab": data, "index.idx": b"1", "anon/renamed.bin": b"b"},
    }
    lookup = {
        v: {
            _resource_filename(n): wrapper(n, content, v.encode() if n == name else b"")
            for n, content in files.items()
        }
        for v, files in contents.items()
    }

    def manifest(v):
        return json.dumps(
            {
                "versionId": v,
                "abInfos": [
                    {
                        "name": n,
                        "md5": "26a8"
                        if n.startswith("anon/")
                        else hashlib.md5(content).hexdigest(),
                        "totalSize": len(lookup[v][_resource_filename(n)]),
                    }
                    for n, content in contents[v].items()
                ],
                "packInfos": [{"name": "bulk", "totalSize": 100}],
            }
        ).encode()

    requests = []

    def respond(request):
        v, f = request.url.path.strip("/").split("/")
        requests.append((v, f))
        return httpx.Response(
            200, content=manifest(v) if f == "hot_update_list.json" else lookup[v][f]
        )

    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(respond), **kw)
    )

    archive = DriveArchive("folder-id", 2)
    builder = UpstreamArtworkBuilder(
        version_url="unused",
        asset_base_url="https://cdn.example",
        cache=UpstreamCache(tmp_path / "cache"),
    )
    if not use_rclone:

        async def fake(*args):
            cmd, *opts = args

            def path(value):
                return remote / value.removeprefix("archive:")

            if cmd == "lsf":
                return "\n".join(
                    f"{p.parent.name}/{p.name}" for p in remote.glob("*/hot_update_list.json")
                ).encode()
            if cmd == "cat":
                return path(opts[0]).read_bytes()
            if cmd == "copy":
                shutil.copytree(opts[0], path(opts[1]), dirs_exist_ok=True)
            elif cmd == "copyto":
                shutil.copyfile(opts[0], path(opts[1]))
            else:
                raise AssertionError(args)
            return b""

        monkeypatch.setattr(archive, "_rclone", fake)

    await archive.archive_history(("v1",), builder)
    assert ("v1", "old.dat") in requests
    assert ("v1", "anon_test.dat") in requests
    real_publish = archive._publish

    async def interrupted(version, directory, manifest):
        await archive._rclone(
            "copy", str(directory), f"archive:{version}", "--checksum", "--immutable"
        )
        raise RuntimeError("interrupted before marker")

    monkeypatch.setattr(archive, "_publish", interrupted)
    with pytest.raises(RuntimeError, match="before marker"):
        await archive.archive_history(("v1", "v2"), builder)
    assert await archive.completed_versions() == {"v1"}
    monkeypatch.setattr(archive, "_publish", real_publish)
    await archive.archive_history(("v1", "v2", "v3"), builder)
    assert await archive.completed_versions() == {"v1", "v2", "v3"}
    assert [v for v, f in requests if f == "ui_example.123abc.dat"] == ["v1"]
    assert ("v3", "old.dat") in requests
    assert ("v2", "anon_renamed.dat") in requests
    assert ("v3", "anon_renamed.dat") not in requests
    assert not (remote / "v3/abInfos/anon_renamed.dat").exists()
    restored = {}
    for v, expected in lookup.items():
        folder = remote / v
        raw = (folder / "hot_update_list.json").read_bytes()
        assert raw == manifest(v)
        assert {p.name for p in folder.iterdir()} == {"abInfos", "hot_update_list.json"}
        active = {_resource_filename(e["name"]) for e in json.loads(raw)["abInfos"]}
        restored = {key: content for key, content in restored.items() if key in active}
        for path in (folder / "abInfos").glob("*.dat"):
            restored[path.name] = path.read_bytes()
        assert restored == {
            key: lookup["v1"][key] if key == "ui_example.123abc.dat" else content
            for key, content in expected.items()
        }
    requests.clear()
    contents["v4"] = contents["v3"]
    lookup["v4"] = lookup["v3"]
    versions = ("v1", "v2", "v3", "v4")
    await archive.archive_history(versions, builder)
    assert requests == [("v4", "hot_update_list.json")]
    assert (remote / "v4/hot_update_list.json").read_bytes() == manifest("v4")
    assert not list((remote / "v4").rglob("*.dat"))
    requests.clear()
    await archive.archive_history(versions, builder)
    assert not requests
