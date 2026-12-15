#!/usr/bin/env bash
# Builds runner/runner.py into a standalone folder (build/sidecar-bundle/masq-runner/) that the app bundles:
# scripts/build-app.sh (Swift, Mac) as Contents/Resources/masq-runner/, scripts/build-desktop.sh (any system) among its resources.
# One-folder mode (--onedir), not one-file (--onefile): a one-file build unpacks ~55 MB to a temp dir on every run,
# which added 4-14 s to each proxy test, launch and cookie action.
# Usage: scripts/build-sidecar.sh          install the runner's packages, then bundle it
#        scripts/build-sidecar.sh --deps   only install the packages (what runner/'s tests and a run from source need)
set -euo pipefail
cd "$(dirname "$0")/.."
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) DEFAULT_PY=python ;; *) DEFAULT_PY=python3 ;; esac
PY="${PYTHON:-$DEFAULT_PY}"
# In a virtualenv (as CI uses) --user is refused, so it is only added outside one.
USER_FLAG=$("$PY" -c 'import sys; print("" if sys.prefix != sys.base_prefix else "--user")')
# numpy by name: nothing here asks for it (Camoufox comes without its dependencies), yet matching a picture
# and every AliasMode Firefox launch import it. A computer that happens to have it hides the gap.
"$PY" -m pip install $USER_FLAG --quiet pyinstaller "cloakbrowser[geoip]" numpy
# The --copy-metadata version records below let an updated CloakBrowser wrapper (runner/cbwrapper.py) check its
# requirements against what the runner bundles.
# tzdata: Windows has no time zone database of its own, and warm-up schedules read the profile's zone.
# AliasMode Firefox profiles: Camoufox's fingerprint generator. Kept in build/pydeps, which the dev
# runner also reads. screeninfo comes without its pyobjc dependency (no wheel for this Python;
# Masq passes the screen size itself, so screeninfo is never asked).
PYDEPS=build/pydeps
# From empty each time: pip --target keeps the version records of what it replaces, and the runner reads a
# package's version from the first record it finds (an older one made a newer bundled SDK look out of date).
rm -rf "$PYDEPS"
"$PY" -m pip install --quiet --upgrade --target "$PYDEPS" browserforge language-tags lxml orjson ua-parser pysocks platformdirs pyyaml tqdm requests click tzdata
"$PY" -m pip install --quiet --upgrade --target "$PYDEPS" --no-deps "camoufox==0.4.11" screeninfo
# Clearcote profiles: its SDK (its maxminddb and playwright needs are already bundled).
"$PY" -m pip install --quiet --upgrade --target "$PYDEPS" --no-deps clearcote
# Finding a step's element by its picture: Pillow opens PNG/JPEG pictures and screenshots (numpy, above, matches them).
"$PY" -m pip install --quiet --upgrade --target "$PYDEPS" pillow
# Ask AI steps: Anthropic's own Python SDK, used with the person's Claude API key (Settings → AI). On Python 3.9 pip
# picks its newest 0.x release; runner/ai_step.py only calls what 0.x and current releases both have.
"$PY" -m pip install --quiet --upgrade --target "$PYDEPS" anthropic
# Solve captcha steps (reCAPTCHA's audio challenge, runner/speech.py): Whisper run by CTranslate2, its tokenizer and an
# MP3 decoder. Without their dependencies: tokenizers would bring the Hugging Face hub client and ctranslate2 the
# model converters' packages, none of which Masq uses (the model itself is downloaded on first use, checksummed).
"$PY" -m pip install --quiet --upgrade --target "$PYDEPS" --no-deps ctranslate2 tokenizers miniaudio
if [ "${1:-}" = "--deps" ]; then
  echo "runner packages: $PYDEPS/"
  exit 0
fi
# PYTHONPATH as well as --paths: --collect-all looks packages up in this Python, and without it a computer whose
# own Python lacks them (a clean build machine) would bundle their code but not their data files.
PYTHONPATH="$PYDEPS" "$PY" -m PyInstaller --noconfirm --clean --onedir --name masq-runner \
  --distpath build/sidecar --workpath build/pyinstaller --specpath build --paths "$PYDEPS" \
  --collect-all cloakbrowser --collect-all playwright --collect-all geoip2 --collect-all maxminddb \
  --collect-all camoufox --collect-all browserforge --collect-all apify_fingerprint_datapoints --collect-all language_tags \
  --collect-all clearcote --collect-all tzdata --collect-all ctranslate2 --collect-all miniaudio --collect-submodules anthropic --copy-metadata anthropic --collect-submodules packaging --copy-metadata packaging --copy-metadata maxminddb \
  --copy-metadata playwright --copy-metadata httpx --copy-metadata cryptography --copy-metadata geoip2 --copy-metadata socksio \
  --add-data "$PWD/runner/catalog.json:." --add-data "$PWD/runner/humanize_spec.json:." --add-data "$PWD/runner/bench.html:." \
  --add-data "$PWD/runner/regions.json:." \
  runner/runner.py
# The four data files above: the action catalogue the app's builder shares with the runner, the limits the
# input test checks, the test page itself, and what warm-up knows of each country (scripts/build-regions.py).
# Stage a copy with the symlinks inside the embedded Python.framework resolved to real files.
# That is what the app bundles.
rm -rf build/sidecar-bundle
mkdir -p build/sidecar-bundle
cp -RL build/sidecar/masq-runner build/sidecar-bundle/
echo "runner: build/sidecar-bundle/masq-runner/"
