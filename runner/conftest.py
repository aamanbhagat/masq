import sys
from pathlib import Path

# The Camoufox and Clearcote packages that scripts/build-sidecar.sh installs (runner.py adds them the same way).
_PYDEPS = Path(__file__).resolve().parent.parent / "build" / "pydeps"
if _PYDEPS.is_dir() and str(_PYDEPS) not in sys.path:
    sys.path.append(str(_PYDEPS))
