"""Builds src/data/lmuShiftLights.json: each Le Mans Ultimate car's shift
lights (the RPM at which each light comes on, its colour, and the redline),
so the Car Dash can light them the way the car in the game does.

The data is Lovely Car Data (https://github.com/Lovely-Sim-Racing/lovely-car-data),
the table SimHub dashboards use. Run again to pick up new cars:

    python dashboard/scripts/build-shift-lights.py

Cars that share their lights share one profile, which keeps the file small.
"""

import json
import os
import sys
import urllib.request
from datetime import date

REPO = "Lovely-Sim-Racing/lovely-car-data"
RAW = f"https://raw.githubusercontent.com/{REPO}/main/data/"
OUT = os.path.join(os.path.dirname(__file__), "..", "src", "data", "lmuShiftLights.json")


def fetch_json(url: str):
    req = urllib.request.Request(url, headers={"User-Agent": "lmu-pitwall-build"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def css_color(argb: str):
    """'#AARRGGBB' -> '#rrggbb'; None for a see-through colour (no light / keep colours)."""
    s = argb.strip().lstrip("#")
    if len(s) == 8:
        if s[:2].lower() == "00":
            return None
        s = s[2:]
    if len(s) != 6:
        raise ValueError(f"unexpected colour {argb!r}")
    return "#" + s.lower()


def profile_of(car: dict) -> dict:
    gears = car["ledRpm"][0]
    n = len(car["ledColor"])
    for key, rpms in gears.items():
        if len(rpms) != n:
            raise ValueError(f"{car['carId']}: gear {key} has {len(rpms)} values, {n} colours")
    distinct = {json.dumps(v) for v in gears.values()}
    p = {
        "blink": int(car.get("redlineBlinkInterval", 0)),
        # [0] is the redline, [1..] one per light (a 0 RPM with no colour is a gap).
        "colors": [css_color(c) for c in car["ledColor"]],
    }
    if len(distinct) == 1:
        p["rpm"] = next(iter(gears.values()))
    else:
        p["gears"] = gears
    return p


def main() -> int:
    manifest = fetch_json(RAW + "manifest.json")
    entries = manifest["cars"]["lmu"]
    profiles: list[dict] = []
    index: dict[str, int] = {}
    cars = []
    for e in entries:
        car = fetch_json(RAW + e["path"])
        p = profile_of(car)
        key = json.dumps(p, sort_keys=True)
        if key not in index:
            index[key] = len(profiles)
            profiles.append(p)
        cars.append([car["carId"], car["carName"], (car.get("carClass") or "").lower(), index[key]])
        print(f"{len(cars):3}/{len(entries)} {car['carId']}", file=sys.stderr)
    out = {
        "source": f"https://github.com/{REPO} (data/lmu)",
        "fetched": date.today().isoformat(),
        "profiles": profiles,
        # [carId, carName, carClass, profile]
        "cars": cars,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        f.write("{\n")
        f.write(f'  "source": {json.dumps(out["source"])},\n')
        f.write(f'  "fetched": {json.dumps(out["fetched"])},\n')
        f.write('  "profiles": [\n')
        f.write(",\n".join("    " + json.dumps(p, separators=(",", ":")) for p in profiles))
        f.write("\n  ],\n")
        f.write('  "cars": [\n')
        f.write(",\n".join("    " + json.dumps(c, ensure_ascii=False) for c in cars))
        f.write("\n  ]\n}\n")
    print(f"{len(cars)} cars, {len(profiles)} profiles -> {os.path.normpath(OUT)}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
