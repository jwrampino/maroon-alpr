# build viz/build/preview.html, one file with page, libraries, data, photos, and basemap embedded
import base64
import json
import mimetypes
from pathlib import Path
from urllib.parse import unquote

VIZ = Path(__file__).resolve().parents[1]
OUT = VIZ / "build" / "preview.html"
PHOTO_DIR = VIZ / "photos"

# data files the page reads, optional ones are skipped when missing
DATA_FILES = ["cameras.geojson", "wedges.geojson", "campus.geojson", "bbox.json"]


def read(path):
    return (VIZ / path).read_text(encoding="utf-8")


def b64(path):
    return base64.b64encode((VIZ / path).read_bytes()).decode("ascii")


def inline_safe(text, name):
    # a closing script tag inside the text would end the inline script early
    if "</script" in text.lower():
        raise ValueError(f"{name} contains a closing script tag")
    return text


data = {}
for name in DATA_FILES:
    path = VIZ / "data" / name
    if path.exists():
        data[name] = json.loads(path.read_text(encoding="utf-8"))

# local photos, keyed by the photo_url written in cameras.geojson, the page turns each into a blob link
photos = {}
for feat in data["cameras.geojson"]["features"]:
    url = feat["properties"].get("photo_url")
    if url and url.startswith("photos/") and url not in photos:
        file = PHOTO_DIR / unquote(url[len("photos/"):])
        mime = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
        photos[url] = [mime, base64.b64encode(file.read_bytes()).decode("ascii")]

prelude = f"""<script>
(function () {{
  const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const blobUrl = (b64, type) => URL.createObjectURL(new Blob([bytes(b64)], {{ type }}));
  const data = {inline_safe(json.dumps(data), "embedded data")};
  const photos = {json.dumps(photos)};
  // photo links point at blobs made from the embedded images
  for (const f of data["cameras.geojson"].features) {{
    const photo = photos[f.properties.photo_url];
    if (photo) f.properties.photo_url = blobUrl(photo[1], photo[0]);
  }}
  window.ALPR_EMBED = {{
    data,
    maplibreUrl: blobUrl("{b64('lib/maplibre-gl.mjs')}", "text/javascript"),
    workerUrl: blobUrl("{b64('lib/maplibre-gl-worker.mjs')}", "text/javascript"),
    basemap: bytes("{b64('data/basemap.pmtiles')}").buffer,
  }};
}})();
</script>"""

# each tag of index.html is replaced by its inline version, every one must be found exactly once
html = read("index.html")
replacements = [
    ('<link href="lib/maplibre-gl.css" rel="stylesheet">',
     "<style>\n" + inline_safe(read("lib/maplibre-gl.css"), "maplibre-gl.css") + "\n</style>"),
    ('<link href="css/custom.css" rel="stylesheet">',
     "<style>\n" + inline_safe(read("css/custom.css"), "custom.css") + "\n</style>"),
    ('<script src="lib/pmtiles.js"></script>',
     prelude + "\n<script>\n" + inline_safe(read("lib/pmtiles.js"), "pmtiles.js") + "\n</script>"),
    ('<script type="module" src="js/alpr_map.js"></script>',
     '<script type="module">\n' + inline_safe(read("js/alpr_map.js"), "alpr_map.js") + "\n</script>"),
]
for old, new in replacements:
    if html.count(old) != 1:
        raise ValueError(f"expected one occurrence in index.html of: {old}")
    html = html.replace(old, new)

OUT.write_text(html, encoding="utf-8")
print(f"wrote {OUT.relative_to(VIZ.parent)}: {OUT.stat().st_size / 1e6:.1f} MB, {len(photos)} photos embedded")
