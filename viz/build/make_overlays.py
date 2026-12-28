# derive camera overlays from data/surveillance_all.geojson, local files only, no requests
import csv
import json
import math
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "data" / "surveillance_all.geojson"
PHONES = ROOT / "data" / "overpass_emergency_phones.json"
COMPARISON = ROOT / "data" / "old_vs_new_nodes.csv"
OLD_SRC = ROOT / "data" / "cameras.geojson"

# nodes deleted from OSM that stay on the map until people visit the site, kept from the September pull
RETAINED = {
    14056315803: {
        "text": "Deleted from OSM in changeset 190168037",
        "url": "https://www.openstreetmap.org/changeset/190168037",
    },
}
OUT = ROOT / "viz" / "data"
OVERRIDES = ROOT / "viz" / "overrides.csv"
PHOTO_DIR = ROOT / "viz" / "photos"

# display settings, same for every node
WEDGE_RADIUS_M = 40
WEDGE_ANGLE_DEG = 45
ARC_STEP_DEG = 2.5
CUTOFF_M = 200
PHONE_RADIUS_M = 2

# meters per degree near Chicago
M_PER_DEG_LAT = 110574
M_PER_DEG_LON_EQ = 111320

COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
           "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
MOUNTS = {"emergency_phone": "Emergency phone", "street_lamp": "Street lamp"}
AREAS = {"traffic": "Traffic", "public": "Public space"}
# card title per type group
TITLES = {"ALPR": "ALPR camera", "ALPR and camera": "ALPR and camera", "camera": "Camera",
          "gunshot detector": "Gunshot detector", "other": "Surveillance node"}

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


def type_group(value):
    # group from surveillance:type, several values are separated by ; or :
    if not value:
        return "other"
    parts = set(value.replace(":", ";").split(";"))
    if parts == {"ALPR"}:
        return "ALPR"
    if parts == {"ALPR", "camera"}:
        return "ALPR and camera"
    if parts == {"camera"}:
        return "camera"
    if parts == {"gunshot_detector"}:
        return "gunshot detector"
    return "other"


def camera_type(value):
    # camera:type values joined, for example dome;fixed becomes Dome and fixed
    if not value:
        return "Unknown"
    parts = sorted(set(value.replace(":", ";").split(";")))
    return " and ".join(parts).capitalize()


def meters(lon1, lat1, lon2, lat2):
    # distance in meters, flat approximation for short distances
    dx = (lon1 - lon2) * M_PER_DEG_LON_EQ * math.cos(math.radians(lat1))
    dy = (lat1 - lat2) * M_PER_DEG_LAT
    return math.hypot(dx, dy)


def wedge(lon, lat, bearing):
    # polygon: node point, then arc of WEDGE_ANGLE_DEG centered on bearing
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


def circle(lon, lat):
    # full circle of WEDGE_RADIUS_M around the node, for nodes noted as 360 degree
    m_per_deg_lon = M_PER_DEG_LON_EQ * math.cos(math.radians(lat))
    steps = int(360 / ARC_STEP_DEG)
    ring = [
        [round(lon + WEDGE_RADIUS_M * math.sin(math.radians(i * ARC_STEP_DEG)) / m_per_deg_lon, 7),
         round(lat + WEDGE_RADIUS_M * math.cos(math.radians(i * ARC_STEP_DEG)) / M_PER_DEG_LAT, 7)]
        for i in range(steps)
    ]
    ring.append(ring[0])
    return {"type": "Polygon", "coordinates": [ring]}


def replaced_ids():
    # old id to current id for nodes OSM replaced, from the comparison cell in analysis.ipynb
    if not COMPARISON.exists():
        return {}
    with open(COMPARISON, newline="", encoding="utf-8") as fh:
        return {int(r["old_id"]): int(float(r["new_id"]))
                for r in csv.DictReader(fh) if r["status"] == "replaced by a nearby node"}


def load_overrides(valid_ids):
    # one row per node, blank cells are not overrides, any problem stops the run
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
                moved = replaced_ids().get(osm_id)
                if moved:
                    raise ValueError(f"overrides.csv line {line}: osm_id {osm_id} was replaced in OSM by node {moved}")
                raise ValueError(f"overrides.csv line {line}: osm_id {osm_id} is not one of the mapped nodes")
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


assert SRC.exists(), f"{SRC} is missing, the query cell in analysis.ipynb has not run"
assert PHONES.exists(), f"{PHONES} is missing, the emergency phone cell in analysis.ipynb has not run"
features = json.load(open(SRC))["features"]

# retained nodes come from the old pull, an id that is back in the current data stops the run
current_ids = {f["properties"]["osm_id"] for f in features}
old_by_id = {f["properties"]["osm_id"]: f for f in json.load(open(OLD_SRC))["features"]}
for retained_id in RETAINED:
    if retained_id in current_ids:
        raise ValueError(f"retained node {retained_id} is in the current data, remove it from RETAINED")
    if retained_id not in old_by_id:
        raise ValueError(f"retained node {retained_id} is not in {OLD_SRC}")
    features.append(old_by_id[retained_id])

# phone points, from the phone query and from phone tags on the surveillance nodes
phone_points = {e["id"]: (e["lon"], e["lat"]) for e in json.load(open(PHONES))["elements"]}
for f in features:
    if f["properties"].get("emergency") == "phone":
        phone_points[f["properties"]["osm_id"]] = tuple(f["geometry"]["coordinates"])

valid_ids = {f["properties"]["osm_id"] for f in features if f["properties"]["dist_to_uchicago_m"] <= CUTOFF_M}
overrides = load_overrides(valid_ids)
cameras, wedges = [], []

for f in features:
    p = f["properties"]
    if p["dist_to_uchicago_m"] > CUTOFF_M:
        continue
    lon, lat = p["lon"], p["lat"]
    group = type_group(p.get("surveillance:type"))
    # direction tag holds one or more bearings separated by ;, some nodes have none
    bearings = [float(b) for b in str(p["direction"]).split(";")] if p.get("direction") else []
    mapillary = p.get("mapillary")
    # a 360 in the note tag means a panoramic camera, drawn as a full circle
    full = "360" in (p.get("note") or "")

    # mount from the tag, else the phone tag, else distance to the nearest other phone node
    near_phone = any(
        meters(lon, lat, plon, plat) <= PHONE_RADIUS_M
        for pid, (plon, plat) in phone_points.items() if pid != p["osm_id"]
    )
    if p.get("camera:mount"):
        mounted_on = clean(p["camera:mount"], MOUNTS)
    elif p.get("emergency") == "phone":
        mounted_on = "Emergency phone"
    elif near_phone:
        mounted_on = f"Unknown (within {PHONE_RADIUS_M} m of an emergency phone)"
    else:
        mounted_on = "Unknown"

    props = {
        "osm_id": p["osm_id"],
        "osm_url": f"https://www.openstreetmap.org/node/{p['osm_id']}",
        "type_group": group,
        "title": TITLES[group],
        "operator": clean(p.get("operator")),
        "manufacturer": clean(p.get("manufacturer")),
        "mounted_on": mounted_on,
        "faces": "All directions (360-degree note in OSM)" if full
        else " and ".join(compass_label(b) for b in bearings) if bearings else "Unknown",
        "camera_type": camera_type(p.get("camera:type")),
        "area_watched": clean(p.get("surveillance"), AREAS),
        "last_edited": p["osm_timestamp"][:10],
        # status row is shown only for retained nodes
        "status_text": RETAINED.get(p["osm_id"], {}).get("text"),
        "status_url": RETAINED.get(p["osm_id"], {}).get("url"),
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
    # one circle for a 360 node, else one wedge per bearing
    shapes = [(None, circle(lon, lat))] if full else [(b, wedge(lon, lat, b)) for b in bearings]
    for b, geometry in shapes:
        wedges.append({
            "type": "Feature",
            "geometry": geometry,
            "properties": {"osm_id": p["osm_id"], "bearing": b, "full": full, "lon": lon, "lat": lat,
                           "type_group": group},
        })

OUT.mkdir(parents=True, exist_ok=True)
for name, feats in (("cameras", cameras), ("wedges", wedges)):
    with open(OUT / f"{name}.geojson", "w") as fh:
        json.dump({"type": "FeatureCollection", "features": feats}, fh)
    print(f"wrote viz/data/{name}.geojson: {len(feats)} features")
print(f"overrides applied to {len(overrides)} nodes")
