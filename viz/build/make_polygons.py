# build UChicago-owned property polygons (written to campus.geojson) and the bbox from raw files, local files only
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


def centroid(geom):
    # centroid of the outer ring with the largest area, shoelace formula, lon and lat are close enough to planar here
    polys = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]
    best = None
    for poly in polys:
        # coordinates are taken relative to the first vertex, large lon and lat values lose precision in the products
        ox, oy = poly[0][0][0], poly[0][0][1]
        ring = [(x - ox, y - oy) for x, y in (p[:2] for p in poly[0])]
        a = cx = cy = 0.0
        for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1]):
            cross = x1 * y2 - x2 * y1
            a += cross
            cx += (x1 + x2) * cross
            cy += (y1 + y2) * cross
        if a == 0:
            continue
        if best is None or abs(a) > best[0]:
            best = (abs(a), ox + cx / (3 * a), oy + cy / (3 * a))
    if best is None:
        raise RuntimeError("polygon with no area")
    return best[1], best[2]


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

# owned property: every parcel the Maroon file marks as currently owned and existing, polygons only
# commercial, charter school, and parking parcels are kept, nothing is split out
props = json.load(open(RAW / "properties.geojson"))["features"]
campus = []
for f in props:
    p, g = f["properties"], f.get("geometry")
    if not (p.get("currently_owned") is True and p.get("currently_exists") is True):
        continue
    if not g or g["type"] not in ("Polygon", "MultiPolygon"):
        continue
    clon, clat = centroid(g)
    campus.append({
        "type": "Feature",
        "properties": {"name": p.get("name") or "Unknown", "clon": round(clon, 6), "clat": round(clat, 6)},
        "geometry": {"type": g["type"], "coordinates": round_coords(g["coordinates"])},
    })
if not campus:
    raise RuntimeError("no owned parcels after filter")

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
