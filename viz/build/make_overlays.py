# derive camera overlays from data/cameras.geojson, local files only, no requests
import csv
import json
import math
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "data" / "cameras.geojson"
OUT = ROOT / "viz" / "data"
OVERRIDES = ROOT / "viz" / "overrides.csv"
PHOTO_DIR = ROOT / "viz" / "photos"

# display settings, same for every camera
WEDGE_RADIUS_M = 40
WEDGE_ANGLE_DEG = 45
ARC_STEP_DEG = 2.5
CUTOFF_M = 90

# meters per degree near Chicago
M_PER_DEG_LAT = 110574
M_PER_DEG_LON_EQ = 111320

COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
           "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
MOUNTS = {"emergency_phone": "Emergency phone", "street_lamp": "Street lamp"}
AREAS = {"traffic": "Traffic", "public": "Public space"}

# columns of overrides.csv after osm_id
TEXT_FIELDS = ["operator", "manufacturer", "mounted_on", "area_watched"]
OVERRIDE_COLUMNS = ["osm_id"] + TEXT_FIELDS + ["photo"]


def compass_label(bearing):
    # 16 point compass name for a bearing in degrees
    return f"{round(bearing) % 360}° ({COMPASS[round(bearing / 22.5) % 16]})"


def clean(value, mapping=None):
    # unknown when the tag is missing
    if not value:
        return "Unknown"
    if mapping is not None:
        return mapping.get(value, value.replace("_", " ").capitalize())
    return value


def wedge(lon, lat, bearing):
    # polygon: camera point, then arc of WEDGE_ANGLE_DEG centered on bearing
    m_per_deg_lon = M_PER_DEG_LON_EQ * math.cos(math.radians(lat))
    start = bearing - WEDGE_ANGLE_DEG / 2
    steps = int(WEDGE_ANGLE_DEG / ARC_STEP_DEG)
    ring = [[lon, lat]]
    for i in range(steps + 1):
        a = math.radians(start + i * WEDGE_ANGLE_DEG / steps)
        # bearing is clockwise from north
        ring.append([
            round(lon + WEDGE_RADIUS_M * math.sin(a) / m_per_deg_lon, 7),
            round(lat + WEDGE_RADIUS_M * math.cos(a) / M_PER_DEG_LAT, 7),
        ])
    ring.append([lon, lat])
    return {"type": "Polygon", "coordinates": [ring]}


def load_overrides(valid_ids):
    # one row per camera, blank cells are not overrides, any problem stops the run
    if not OVERRIDES.exists():
        return {}
    out = {}
    with open(OVERRIDES, newline="", encoding="utf-8-sig") as fh:
        reader = csv.DictReader(fh)
        if reader.fieldnames != OVERRIDE_COLUMNS:
            raise ValueError(f"overrides.csv columns must be {OVERRIDE_COLUMNS}, found {reader.fieldnames}")
        for line, row in enumerate(reader, start=2):
            if not (row["osm_id"] or "").strip():
                raise ValueError(f"overrides.csv line {line}: osm_id is empty")
            osm_id = int(row["osm_id"])
            if osm_id not in valid_ids:
                raise ValueError(f"overrides.csv line {line}: osm_id {osm_id} is not one of the mapped cameras")
            if osm_id in out:
                raise ValueError(f"overrides.csv line {line}: osm_id {osm_id} appears twice")
            values = {k: row[k].strip() for k in OVERRIDE_COLUMNS[1:] if row[k] and row[k].strip()}
            if values:
                out[osm_id] = values
    return out


def photo_href(value):
    # url as given, or a file name inside viz/photos/
    if value.startswith(("http://", "https://")):
        return value
    if Path(value).name != value or not (PHOTO_DIR / value).is_file():
        raise FileNotFoundError(f"photo '{value}' is not a url or a file directly inside {PHOTO_DIR}")
    return f"photos/{quote(value)}"


features = json.load(open(SRC))["features"]
valid_ids = {f["properties"]["osm_id"] for f in features if f["properties"]["dist_to_uchicago_m"] <= CUTOFF_M}
overrides = load_overrides(valid_ids)
cameras, wedges = [], []

for f in features:
    p = f["properties"]
    if p["dist_to_uchicago_m"] > CUTOFF_M:
        continue
    lon, lat = p["lon"], p["lat"]
    # direction tag holds one or more bearings separated by ;
    bearings = [float(b) for b in str(p["direction"]).split(";")]
    mapillary = p.get("mapillary")
    props = {
        "osm_id": p["osm_id"],
        "osm_url": f"https://www.openstreetmap.org/node/{p['osm_id']}",
        "operator": clean(p.get("operator")),
        "manufacturer": clean(p.get("manufacturer")),
        "mounted_on": clean(p.get("camera:mount"), MOUNTS),
        "faces": " and ".join(compass_label(b) for b in bearings),
        "area_watched": clean(p.get("surveillance"), AREAS),
        # photo row is shown only when this is set
        "photo_url": f"https://www.mapillary.com/app/?pKey={mapillary}" if mapillary else None,
        "photo_label": "Mapillary" if mapillary else None,
    }
    # overrides replace the osm value, fields are listed so the card can mark them
    ov = overrides.get(p["osm_id"], {})
    overridden = [k for k in TEXT_FIELDS if k in ov]
    for k in overridden:
        props[k] = ov[k]
    if "photo" in ov:
        props["photo_url"] = photo_href(ov["photo"])
        props["photo_label"] = "Photo"
        overridden.append("photo")
    props["overridden"] = ",".join(overridden)
    cameras.append({
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [lon, lat]},
        "properties": props,
    })
    for b in bearings:
        wedges.append({
            "type": "Feature",
            "geometry": wedge(lon, lat, b),
            "properties": {"osm_id": p["osm_id"], "bearing": b},
        })

OUT.mkdir(parents=True, exist_ok=True)
for name, feats in (("cameras", cameras), ("wedges", wedges)):
    with open(OUT / f"{name}.geojson", "w") as fh:
        json.dump({"type": "FeatureCollection", "features": feats}, fh)
    print(f"wrote viz/data/{name}.geojson: {len(feats)} features")
print(f"overrides applied to {len(overrides)} cameras")
