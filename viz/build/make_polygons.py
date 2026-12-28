# build campus and neighborhood polygons from raw files, local files only
import json
from pathlib import Path

BUILD = Path(__file__).resolve().parent
RAW = BUILD / "raw"
OUT = BUILD.parent / "data"
OUT.mkdir(exist_ok=True)

TARGET_AREAS = {"HYDE PARK", "KENWOOD", "WOODLAWN"}
# degrees added around the neighborhood bbox, about 2 km
BUFFER_DEG = 0.02


def round_coords(obj, nd=6):
    # shrink file size, 6 decimals is about 0.1 m
    if isinstance(obj, (int, float)):
        return round(obj, nd)
    return [round_coords(o, nd) for o in obj]


def bounds(geom):
    # [minx, miny, maxx, maxy] of a polygon or multipolygon
    pts = []

    def walk(c):
        if isinstance(c[0], (int, float)):
            pts.append(c)
        else:
            for k in c:
                walk(k)

    walk(geom["coordinates"])
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    return [min(xs), min(ys), max(xs), max(ys)]


# neighborhood: kenwood, hyde park, woodlawn
areas = json.load(open(RAW / "community_areas.geojson"))["features"]
hood = []
for f in areas:
    name = f["properties"]["community"].upper()
    if name in TARGET_AREAS:
        hood.append({
            "type": "Feature",
            "properties": {"neighborhood": name.title()},
            "geometry": {"type": f["geometry"]["type"],
                         "coordinates": round_coords(f["geometry"]["coordinates"])},
        })
if len(hood) != len(TARGET_AREAS):
    raise RuntimeError(f"expected {len(TARGET_AREAS)} community areas, found {len(hood)}")

# campus: owned and existing parcels, polygons only
props = json.load(open(RAW / "properties.geojson"))["features"]
campus = []
for f in props:
    p, g = f["properties"], f.get("geometry")
    if not (p.get("currently_owned") is True and p.get("currently_exists") is True):
        continue
    if not g or g["type"] not in ("Polygon", "MultiPolygon"):
        continue
    campus.append({
        "type": "Feature",
        "properties": {},
        "geometry": {"type": g["type"], "coordinates": round_coords(g["coordinates"])},
    })
if not campus:
    raise RuntimeError("no campus parcels after filter")

# bbox of neighborhood plus buffer, used for the basemap extract and map max bounds
boxes = [bounds(f["geometry"]) for f in hood]
bbox = [min(b[0] for b in boxes) - BUFFER_DEG, min(b[1] for b in boxes) - BUFFER_DEG,
        max(b[2] for b in boxes) + BUFFER_DEG, max(b[3] for b in boxes) + BUFFER_DEG]

# neighborhood is only used for the bbox, it is not drawn
with open(OUT / "campus.geojson", "w") as fh:
    json.dump({"type": "FeatureCollection", "features": campus}, fh)
print(f"wrote viz/data/campus.geojson: {len(campus)} features")

with open(OUT / "bbox.json", "w") as fh:
    json.dump({"bbox": [round(v, 5) for v in bbox]}, fh)
print("bbox (west,south,east,north):", ",".join(str(round(v, 5)) for v in bbox))
