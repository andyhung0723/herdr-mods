#!/usr/bin/env python3
"""Install markdown-preview."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mod_installer import Mod, installer_options, instead_of, run


def markdown_preview(herdr, options) -> Mod:
    """Files opens Markdown files in this preview, so make sure that panel is in use."""
    files_installed = herdr.read("mods/enhanced-files/main.js") is not None
    return Mod(
        source=Path(__file__).resolve().parent / "mods" / "markdown-preview",
        keys=("ctrl-b m",),
        place=instead_of("files", "enhanced-files") if files_installed else None,
    )


if __name__ == "__main__":
    parser = installer_options("Install markdown-preview")
    raise SystemExit(run(markdown_preview, parser))
