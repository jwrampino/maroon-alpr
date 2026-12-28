# maroon-alpr

Automated license plate reader (ALPR) cameras in Kenwood, Hyde Park, and Woodlawn, collected from OpenStreetMap (OSM). `viz/` is a static map page of the surveillance nodes within 200 m of UChicago-owned property.

## Files

```
analysis.ipynb   collects cameras from OSM, computes distance to campus
data/             camera data and missingness.json
viz/
  index.html, css/, js/, lib/   the page
  data/           files the page reads
  overrides.csv   values and photos that replace OSM values
  photos/         images named in overrides.csv
  build/          scripts that write viz/data/
  serve.py        local server
```

## Rebuild

Run from the repo root.

```
python viz/build/make_overlays.py
python viz/build/fetch_sources.py
python viz/build/make_polygons.py
pmtiles extract https://build.protomaps.com/YYYYMMDD.pmtiles viz/data/basemap.pmtiles --bbox="-87.63576,41.74587,-87.54645,41.83694"
python viz/build/make_preview.py
```

- `make_overlays.py` writes the camera and wedge files from `data/surveillance_all.geojson`, `data/overpass_emergency_phones.json`, and `overrides.csv`.
- `fetch_sources.py` and `make_polygons.py` write the campus polygons and `bbox.json`.
- `make_preview.py` optionally writes `viz/build/preview.html`.
- `pmtiles extract` writes the basemap. Retrieve the `pmtiles` tool from https://github.com/protomaps/go-pmtiles/releases (v1.31.2 was used).
- `viz/lib/` holds maplibre-gl 6.23.1 and pmtiles 4.5.0, copied from npm.

## View locally

```
python viz/serve.py
```

Open http://127.0.0.1:8000/.

## Put it on a Maroon page

Upload `viz/` (without `build/`, `serve.py`, and `overrides.csv`) to an HTTPS static host that supports range requests. Embed it with:

```html
<div class="iframe-container"><iframe class="data-viz-container" src="https://HOST/PATH/index.html"></iframe></div>
```

## Missingness

- `data/missingness.json` counts how many cameras lack each OSM tag.
- A missing value is shown as `Unknown` on the card.
- To fill a value without changing OSM, add a row to `viz/overrides.csv` and run `make_overlays.py`.
  - Columns are `osm_id,operator,manufacturer,mounted_on,area_watched,photo`.
  - A blank cell keeps the OSM value.
  - `photo` can either be a file name in `viz/photos/`, or a URL.
  - A replaced value is displayed with "(Maroon reporting)".
- To fill a value using OSM, edit the camera's node on openstreetmap.org, re-collect in `analysis.ipynb`, then run `make_overlays.py`.

## Sources

© OpenStreetMap contributors (cameras, basemap via Protomaps). UChicago parcels from `chicagomaroon/data-visualizations` (`2025/uchicago-property`). Community areas from the City of Chicago Data Portal.
