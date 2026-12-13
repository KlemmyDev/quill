#!/usr/bin/env python3
"""Give every colour in the web app a light and a dark value.

Quill's screens set colours inline ("#fff", C.ink, "1px solid #e4e4df").
This script swaps each hex colour in web/src for a CSS variable,
var(--q-c-<hex>), and writes web/src/theme.css with two values per
colour: the original for the light theme and a matching one for the dark
theme.

The dark value is worked out in OKLCH (a colour space where lightness
looks even to the eye): lightness is flipped so white paper becomes a
dark surface and near-black ink becomes near-white, while each colour
keeps its hue. Strong colours (reds, greens, the accent) keep most of
their lightness so they stay recognisable and readable.

Run it again whenever new code adds colours; it only touches hex values
that are still bare, and rebuilds theme.css from every variable in use.
To pin a colour (say white text on a person's own colour), put
"theme: keep" in a comment on that line, or wrap several lines in
"theme: keep-start" and "theme: keep-end" comments. Give a part that
is dark by design (the side rail, say) the class q-fixed and it keeps
its colours in both themes. Hand-tuned dark values go in
OVERRIDES below.

    python3 scripts/theme-colors.py
"""

import math
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent / "web" / "src"
OUT = ROOT / "theme.css"

# Files whose colours must not change with the theme.
SKIP_FILES = {
    "lib/artifacts.ts",  # artifact pages are the person's own content
    "routeTree.gen.ts",
    "theme.css",
}
# Colours that are already dark in both themes (the side rail).
KEEP = {"17181d", "15161a"}

# Hand-tuned dark values, where the formula isn't quite right.
OVERRIDES = {
    "ffffff": "#121215",  # page background: near-black, a touch cool
    "fbfbfa": "#16161a",  # paper (side panel)
    "f0f0ec": "#1c1c21",  # wash
    "f1f1ee": "#1e1e23",  # bubble
    "ecece8": "#202026",  # active row
    "e4e4df": "#26262c",  # line
    "dcdcd6": "#2d2d34",  # line2
    "1a1a1a": "#ededf0",  # ink
    "e2552d": "#f0714b",  # accent
    "b8441f": "#f59a78",  # accent as text
}

# A hex colour where CSS or a style value would have one, not a link
# fragment or an id: after a quote, space, colon, comma, ( or =.
HEX = re.compile(r"(?<=[\"'`\s:(,=])#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])")
USED = re.compile(r"var\(--q-c-([0-9a-f]{6,8})\)")


def full(h: str) -> str:
    h = h.lower()
    if len(h) in (3, 4):
        h = "".join(c * 2 for c in h)
    return h


# ---------- sRGB <-> OKLCH ----------


def _lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _gam(c):
    c = max(0.0, min(1.0, c))
    return 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055


def to_oklch(rgb):
    r, g, b = (_lin(c) for c in rgb)
    l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
    m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
    s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b
    l, m, s = (math.copysign(abs(v) ** (1 / 3), v) for v in (l, m, s))
    L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
    a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
    bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    return L, math.hypot(a, bb), math.atan2(bb, a)


def from_oklch(L, C, H):
    a, b = C * math.cos(H), C * math.sin(H)
    l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3
    r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
    g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
    bb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    return r, g, bb


def in_gamut(rgb):
    return all(-0.0001 <= c <= 1.0001 for c in rgb)


def dark(h: str) -> str:
    if h in OVERRIDES:
        return OVERRIDES[h]
    rgb = [int(h[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    alpha = h[6:8]
    L, C, H = to_oklch(rgb)
    if C > 0.09:
        # A strong colour: keep it recognisable, just readable on dark.
        L2 = min(max(L, 0.62), 0.8) if L < 0.85 else 0.36
        C2 = C
    else:
        # Greys and pale tints: flip the lightness.
        L2 = 0.93 - (L - 0.18) / 0.82 * 0.77
        L2 = min(max(L2, 0.16), 0.95)
        C2 = C * (0.85 if L > 0.85 else 1.0)
        # Near-greys that become dark surfaces get a faint cool tint, so
        # dark mode reads as deep blue-black rather than muddy brown.
        if C < 0.02 and L2 < 0.45:
            C2, H = 0.008, 275.0
    rgb2 = from_oklch(L2, C2, H)
    while not in_gamut(rgb2) and C2 > 0.001:
        C2 *= 0.95
        rgb2 = from_oklch(L2, C2, H)
    return "#" + "".join(f"{round(_gam(c) * 255):02x}" for c in rgb2) + alpha


# ---------- rewrite the sources ----------


def main():
    changed = 0
    used = set()
    for path in sorted(ROOT.rglob("*")):
        if path.suffix not in (".ts", ".tsx", ".css") or not path.is_file():
            continue
        rel = path.relative_to(ROOT).as_posix()
        if rel in SKIP_FILES:
            continue
        text = path.read_text()
        out = []
        keeping = False
        for line in text.splitlines(keepends=True):
            if "theme: keep-start" in line:
                keeping = True
            if "theme: keep-end" in line:
                keeping = False
            elif not keeping and "theme: keep" not in line:

                def swap(m):
                    h = full(m.group(1))
                    return m.group(0) if h in KEEP else f"var(--q-c-{h})"

                # @theme tokens stay as plain colours (theme.css overrides them).
                if not (path.suffix == ".css" and line.lstrip().startswith("--color-")):
                    line = HEX.sub(swap, line)
            out.append(line)
        new = "".join(out)
        used.update(USED.findall(new))
        if new != text:
            path.write_text(new)
            changed += 1

    # The design tokens Tailwind and styles.css use as var(--color-*).
    tokens = {}
    css = (ROOT / "styles.css").read_text()
    for name, h in re.findall(r"(--color-[a-z0-9-]+):\s*#([0-9a-fA-F]{3,8})\s*;", css):
        tokens[name] = full(h)

    lines = [
        "/* Generated by scripts/theme-colors.py: light and dark values for every colour. */",
        "/* Edit OVERRIDES in that script rather than this file. */",
        ":root {",
        "\tcolor-scheme: light;",
    ]
    lines += [f"\t--q-c-{h}: #{h};" for h in sorted(used)]
    lines += ["}", ':root[data-theme="dark"] {', "\tcolor-scheme: dark;"]
    lines += [f"\t--q-c-{h}: {dark(h)};" for h in sorted(used)]
    lines += [f"\t{n}: {dark(h)};" for n, h in sorted(tokens.items()) if h not in KEEP]
    lines += ["}"]
    # Parts that are dark by design (the rail, the bedtime screen) keep
    # their own colours in both themes.
    lines += [':root[data-theme="dark"] .q-fixed {', "\tcolor-scheme: light;"]
    lines += [f"\t--q-c-{h}: #{h};" for h in sorted(used)]
    lines += [f"\t{n}: #{h};" for n, h in sorted(tokens.items()) if h not in KEEP]
    lines += ["}", ""]
    OUT.write_text("\n".join(lines))
    print(f"{changed} files changed, {len(used)} colours in {OUT.relative_to(ROOT.parent.parent)}")


if __name__ == "__main__":
    main()
