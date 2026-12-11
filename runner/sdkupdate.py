"""Keeps the browser SDKs (the CloakBrowser wrapper and the Clearcote SDK) up to date without an app rebuild.

A newer release from PyPI is unpacked under `<engines>/<folder>/<version>/` and put in front of the
bundled copy on sys.path when the runner starts. It must be pure Python, accept this runner's
Python, need only versions of its dependencies that the runner bundles, and still offer everything
Masq calls; otherwise the bundled (or previous) copy stays in use.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile
from dataclasses import dataclass, field
from pathlib import Path


@dataclass(frozen=True)
class Package:
    name: str  # import and PyPI name
    label: str
    folder: str  # under the engines dir
    api: dict = field(default_factory=dict)  # everything Masq uses from it; a release without one isn't taken

    @property
    def active_file(self) -> str:
        return f"{self.folder}.json"

    @property
    def pypi(self) -> str:
        return f"https://pypi.org/pypi/{self.name}/json"


PACKAGES = {
    "cloakbrowser": Package("cloakbrowser", "CloakBrowser wrapper", "cloakbrowser-wrapper", {
        "cloakbrowser": ["launch_persistent_context_async", "validate_license", "binary_info", "__version__"],
        "cloakbrowser.license": ["resolve_license_key"],
        "cloakbrowser.download": ["check_for_pro_update", "binary_info"],
        "cloakbrowser.geoip": ["resolve_proxy_geo_with_ip", "resolve_proxy_exit_ip", "_ensure_geoip_db"],
        "cloakbrowser.config": ["IGNORE_DEFAULT_ARGS"],
        "cloakbrowser.human": ["patch_context_async"],
        "cloakbrowser.human.config": ["resolve_config"],
    }),
    "clearcote": Package("clearcote", "Clearcote SDK", "clearcote-sdk", {
        "clearcote": ["download", "__version__"],
        "clearcote.async_api": ["launch_persistent_context", "DEFAULT_IGNORED_ARGS"],
    }),
}
CANDIDATE_ENV = "MASQ_SDK_CANDIDATE"  # "<package>=<folder>": a new release being checked


def _active(engines_dir: str, pkg: Package) -> dict | None:
    try:
        data = json.loads((Path(engines_dir) / pkg.active_file).read_text())
        path = Path(engines_dir) / pkg.folder / data["version"]
        return {**data, "path": str(path)} if (path / pkg.name / "__init__.py").is_file() else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


def activate(engines_dir: str | None) -> None:
    """Call before anything imports an SDK: puts updated copies (or a candidate being checked) in
    front of the bundled ones."""
    name, _, path = (os.environ.get(CANDIDATE_ENV) or "").partition("=")
    paths = [path] if path else []
    for pkg in PACKAGES.values():
        active = _active(engines_dir, pkg) if engines_dir else None
        # An updated copy goes in front only while it is newer than the one this Masq bundles (an app update may
        # bring a newer one than was downloaded).
        if active and pkg.name != name and _vkey(active.get("version") or "") > _vkey(_bundled(pkg.name) or ""):
            paths.append(active["path"])
    for p in reversed(paths):
        sys.path.insert(0, p)


def _bundled(name: str) -> str | None:
    """The version of an SDK as bundled, read from its package record without importing it."""
    try:
        from importlib.metadata import version
        return version(name)
    except Exception:
        return None


def api_check(name: str, expected: str | None = None) -> dict:
    """Imports the SDK in use and confirms Masq's calls exist."""
    import importlib

    for module, names in PACKAGES[name].api.items():
        mod = importlib.import_module(module)
        missing = [n for n in names if not hasattr(mod, n)]
        if missing:
            raise RuntimeError(f"{module} no longer has {', '.join(missing)}")
    mod = importlib.import_module(name)
    if expected and mod.__version__ != expected:
        raise RuntimeError(f"loaded {mod.__version__} instead of {expected}")
    return {"version": mod.__version__, "path": os.path.dirname(mod.__file__)}


def _vkey(v: str) -> list[int]:
    return [int(n) for n in re.findall(r"\d+", v)]


def _requirements_met(metadata: str) -> str | None:
    """None if every requirement the runner can serve is met by what it bundles, else why not."""
    from importlib.metadata import PackageNotFoundError, version
    from packaging.markers import default_environment
    from packaging.requirements import Requirement

    env = {**default_environment(), "extra": "geoip"}
    for line in metadata.splitlines():
        if not line.startswith("Requires-Dist:"):
            continue
        req = Requirement(line.split(":", 1)[1].strip())
        if req.marker and not req.marker.evaluate(env):
            continue  # dev/serve extras Masq doesn't use
        try:
            have = version(req.name)
        except PackageNotFoundError:
            try:
                __import__(req.name.replace("-", "_"))  # bundled without its metadata
                continue
            except ImportError:
                return f"needs {req.name}, which Masq doesn't include"
        if req.specifier and not req.specifier.contains(have, prereleases=True):
            return f"needs {req}, Masq has {have}"
    return None


def run_self(args: list[str], env: dict | None = None, payload: dict | None = None, timeout: float = 120) -> dict:
    """Runs another runner (`runner.py oneshot …`) and returns its JSON result line."""
    cmd = [sys.executable, *args] if getattr(sys, "frozen", False) else [sys.executable, str(Path(__file__).with_name("runner.py")), *args]
    try:
        done = subprocess.run(cmd, input=json.dumps(payload or {}) + "\n", capture_output=True, text=True, encoding="utf-8", errors="replace",
                              env=env or dict(os.environ), timeout=timeout)
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": f"it took longer than {timeout / 60:g} minutes"}
    try:
        return json.loads(done.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        return {"ok": False, "error": done.stderr.strip()[-300:] or "no result"}


def update(engines_dir: str, name: str = "cloakbrowser") -> dict:
    """Installs the newest release of SDK `name` from PyPI if it fits this runner. Never asks."""
    import httpx
    from packaging.specifiers import SpecifierSet

    import importlib

    pkg = PACKAGES[name]
    current = importlib.import_module(name).__version__
    root = Path(engines_dir) / pkg.folder
    try:
        meta = httpx.get(pkg.pypi, timeout=15.0, follow_redirects=True)
        meta.raise_for_status()
        info = meta.json()
    except Exception as e:
        return {"status": "failed", "version": current, "message": f"Couldn't check PyPI: {e}"}
    latest = info["info"]["version"]
    if _vkey(latest) <= _vkey(current) or info["info"].get("yanked"):
        return {"status": "current", "version": current}
    py = ".".join(map(str, sys.version_info[:3]))
    if info["info"].get("requires_python") and not SpecifierSet(info["info"]["requires_python"]).contains(py):
        return {"status": "skipped", "version": current, "message": f"{latest} needs Python {info['info']['requires_python']}; rebuild Masq to get it"}
    wheel = next((f for f in info.get("urls", []) if re.search(r"-py3(?:\.py2)?-none-any\.whl$|-py2\.py3-none-any\.whl$", f["filename"]) and not f.get("yanked")), None)
    if not wheel:
        return {"status": "skipped", "version": current, "message": f"{latest} has no pure-Python wheel"}

    target = root / latest
    try:
        data = httpx.get(wheel["url"], timeout=60.0, follow_redirects=True).content
        if hashlib.sha256(data).hexdigest() != wheel["digests"]["sha256"]:
            raise RuntimeError("the download didn't match PyPI's SHA-256")
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            meta_name = next(n for n in z.namelist() if n.endswith(".dist-info/METADATA"))
            why = _requirements_met(z.read(meta_name).decode())
            if why:
                return {"status": "skipped", "version": current, "message": f"{latest} {why}; rebuild Masq to get it"}
            tmp = root / f".{latest}-{os.getpid()}"
            shutil.rmtree(tmp, ignore_errors=True)
            z.extractall(tmp)  # zipfile drops absolute and ".." parts of member names
        shutil.rmtree(target, ignore_errors=True)
        os.replace(tmp, target)
        # Import it in a fresh runner, as every later launch will.
        result = run_self(["oneshot", "sdk_check"], {**os.environ, CANDIDATE_ENV: f"{name}={target}", "MASQ_SDK_CHECK": name,
                                                      "MASQ_SDK_EXPECT": latest})
        if not result.get("ok"):
            raise RuntimeError(result.get("error") or "it didn't load")
    except Exception as e:
        shutil.rmtree(target, ignore_errors=True)
        return {"status": "failed", "version": current, "message": f"{latest} didn't pass its check, kept {current}: {e}"}

    previous = _active(engines_dir, pkg)
    path = Path(engines_dir) / pkg.active_file
    tmpf = path.with_suffix(".tmp")
    tmpf.write_text(json.dumps({"version": latest}))
    os.replace(tmpf, path)
    keep = {latest, previous["version"] if previous else ""}
    for entry in root.iterdir():  # keep the one open profiles may still be running with
        if entry.name not in keep:
            shutil.rmtree(entry, ignore_errors=True)
    return {"status": "updated", "from": current, "version": latest}
