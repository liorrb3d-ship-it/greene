"""Bake assets/map.svg + assets/map.json (the Map modal) from OpenStreetMap data.
Run only to change the map: python build_map.py [cached_overpass.json]. Without a file it asks Overpass once
(if Python rejects the certificate, save the query result with curl and pass the file)."""
import json, math, sys, urllib.parse, urllib.request
from pathlib import Path

ASSETS = Path(__file__).resolve().parent / "assets"
CROSSING = (40.72615, -73.99840)   # Greene St x W Houston St (mean of the OSM crossing nodes)
STREET_BEARING = 210.2             # Greene St heading downtown, true degrees (from the OSM way)
CAMERA_ALONG = 30.6                # m down Greene from the crossing (building line 16.3 m + 14.3 m scene offset)
SCENE_YAW_OFFSET = -1.0            # UE camera yaw -91: 1 degree east of the street axis
VIEW = (-270, -140, 500, 470)      # x, y, w, h in metres around the camera (x east, y south)
QUERY = ('[out:json][timeout:90];(way["highway"](40.7218,-74.0030,40.7290,-73.9930);'
         'way["building"](40.7218,-74.0030,40.7290,-73.9930););out body geom;')

K_LAT, K_LON = 110990.0, 111320.0 * math.cos(math.radians(CROSSING[0]))
rad = math.radians(STREET_BEARING)
cam_e, cam_n = CAMERA_ALONG * math.sin(rad), CAMERA_ALONG * math.cos(rad)
CAMERA = (CROSSING[0] + cam_n / K_LAT, CROSSING[1] + cam_e / K_LON)


def xy(p):
    return (p["lon"] - CAMERA[1]) * K_LON, (CAMERA[0] - p["lat"]) * K_LAT


def path(pts, close=False):
    return "M" + "L".join(f"{x:.1f} {y:.1f}" for x, y in pts) + ("Z" if close else "")


def inside(pts, pad=20):
    x, y, w, h = VIEW
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    return max(xs) > x - pad and min(xs) < x + w + pad and max(ys) > y - pad and min(ys) < y + h + pad


def main():
    if len(sys.argv) > 1:
        data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    else:
        req = urllib.request.Request("https://overpass-api.de/api/interpreter",
                                     urllib.parse.urlencode({"data": QUERY}).encode(), {"User-Agent": "map-build-script/1.0"})
        data = json.load(urllib.request.urlopen(req, timeout=120))
    ways = [e for e in data["elements"] if e["type"] == "way" and "geometry" in e]
    widths = {"primary": 24, "secondary": 16, "tertiary": 11, "residential": 10, "unclassified": 10}
    roads, blocks, named = [], [], {}
    for e in ways:
        t, pts = e["tags"], [xy(p) for p in e["geometry"]]
        if not inside(pts):
            continue
        if "building" in t:
            blocks.append(path(pts, True))
        elif t.get("highway") in widths and t.get("tunnel") != "yes":
            roads.append((widths[t["highway"]], t.get("name", ""), path(pts)))
            named.setdefault(t.get("name", ""), []).extend(zip(pts, pts[1:]))

    # label: (street, text, axis to fix, value) - placed where the street passes that x or y
    labels = [("Greene Street", "Greene St", 1, 70), ("Greene Street", "Greene St", 1, 235),
              ("Mercer Street", "Mercer St", 1, 25), ("Wooster Street", "Wooster St", 1, 135),
              ("Broadway", "Broadway", 1, 130), ("West Houston Street", "W Houston St", 0, -55),
              ("Prince Street", "Prince St", 0, 25), ("Spring Street", "Spring St", 0, -90)]
    texts = []
    for street, text, axis, val in labels:
        hits = [(a, b) for a, b in named.get(street, []) if min(a[axis], b[axis]) <= val <= max(a[axis], b[axis]) and a[axis] != b[axis]]
        if not hits:
            print("no label position for", text, axis, val)
            continue
        pts = [tuple(a[i] + (b[i] - a[i]) * (val - a[axis]) / (b[axis] - a[axis]) for i in (0, 1)) for a, b in hits]
        x, y = (sum(p[i] for p in pts) / len(pts) for i in (0, 1))
        a, b = max(hits, key=lambda s: math.dist(*s))
        ang = (math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) + 90) % 180 - 90
        main_st = " class='main'" if street in ("Greene Street", "West Houston Street") else ""
        texts.append(f"<text{main_st} transform='translate({x:.1f} {y:.1f}) rotate({ang:.1f})' dy='0.35em'>{text}</text>")

    vx, vy, vw, vh = VIEW
    nx, ny = vx + vw - 30, vy + 42
    roads.sort(key=lambda r: r[0])
    svg = (f"<svg xmlns='http://www.w3.org/2000/svg' viewBox='{vx} {vy} {vw} {vh}' role='img' "
           f"aria-label='Street map of SoHo around Greene Street and West Houston Street'>"
           f"<rect class='bg' x='{vx}' y='{vy}' width='{vw}' height='{vh}'/>"
           f"<path class='blocks' d='{''.join(blocks)}'/>"
           + "".join(f"<path class='road' stroke-width='{w + 3}' d='{d}'/>" for w, _, d in roads)
           + "".join(f"<path class='lane{' greene' if n == 'Greene Street' else ''}' stroke-width='{w}' d='{d}'/>" for w, n, d in roads)
           + "<g class='labels'>" + "".join(texts) + "</g>"
           f"<g class='north' transform='translate({nx} {ny})'><circle r='22'/><path d='M0 -17L7 6L0 1L-7 6Z'/><text y='17'>N</text></g>"
           "</svg>")
    ASSETS.joinpath("map.svg").write_text(svg, encoding="utf-8")
    ASSETS.joinpath("map.json").write_text(json.dumps({
        "camera": {"x": 0, "y": 0, "heading": round((STREET_BEARING + SCENE_YAW_OFFSET) % 360, 1),
                   "lat": round(CAMERA[0], 5), "lon": round(CAMERA[1], 5)},
        "intersection": {"lat": CROSSING[0], "lon": CROSSING[1]},
        "caption": "Greene St & W Houston St, SoHo, Manhattan, NY",
    }, indent=1), encoding="utf-8")
    print("camera", CAMERA, "blocks", len(blocks), "roads", len(roads), "svg bytes", len(svg))


if __name__ == "__main__":
    main()
