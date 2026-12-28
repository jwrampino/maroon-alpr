// library, the single file preview sets window.ALPR_EMBED with its own copy
const EMBED = window.ALPR_EMBED;
const maplibregl = await import(EMBED ? EMBED.maplibreUrl : "../lib/maplibre-gl.mjs");

// settings
const CAMERA_COLOR = "#1d4ed8";
const CAMERA_OUTLINE = "#ffffff";
const WEDGE_OPACITY = 0.28;
const CAMPUS_COLOR = "#800000";
const DATA_DIR = "data/";
const BASEMAP_FILE = "basemap.pmtiles";
// delay before a hover card closes, lets the pointer reach the card
const CLOSE_DELAY_MS = 300;
// text added after a value that comes from viz/overrides.csv instead of OSM
const OVERRIDE_LABEL = "Maroon reporting";
// wedge shape, length is at least WEDGE_MIN_PX on screen so it stays visible zoomed out
const WEDGE_RADIUS_M = 40;
const WEDGE_MIN_PX = 16;
const WEDGE_ANGLE_DEG = 45;
const ARC_STEP_DEG = 2.5;
// meters per degree near Chicago
const M_PER_DEG_LAT = 110574;
const M_PER_DEG_LON_EQ = 111320;

// pmtiles source that reads from an ArrayBuffer already in memory
class BufferSource {
  constructor(buffer, key) {
    this.buffer = buffer;
    this.key = key;
  }
  getKey() {
    return this.key;
  }
  async getBytes(offset, length) {
    return { data: this.buffer.slice(offset, offset + length) };
  }
}

// register pmtiles protocol
const protocol = new pmtiles.Protocol();
maplibregl.addProtocol("pmtiles", protocol.tile);
if (EMBED) {
  maplibregl.setWorkerUrl(EMBED.workerUrl);
  protocol.add(new pmtiles.PMTiles(new BufferSource(EMBED.basemap, "basemap")));
}

// read a json file, optional files return null when missing
async function getJson(name, optional) {
  // preview: data is embedded in the page
  if (EMBED) {
    if (name in EMBED.data) return EMBED.data[name];
    if (optional) return null;
    throw new Error(`${name}: not embedded`);
  }
  const resp = await fetch(DATA_DIR + name);
  if (!resp.ok) {
    if (optional) return null;
    throw new Error(`${name}: status ${resp.status}`);
  }
  return resp.json();
}

// true when the basemap file is on the server
async function hasBasemap() {
  if (EMBED) return true;
  const resp = await fetch(DATA_DIR + BASEMAP_FILE, { method: "HEAD" });
  return resp.ok;
}

// basemap layers, source layer names follow the protomaps schema
function basemapLayers() {
  const roadWidth = (base) => [
    "interpolate", ["exponential", 1.6], ["zoom"],
    12, base * 0.5, 16, base * 2.2, 19, base * 8,
  ];
  const kind = (...kinds) => ["in", ["get", "kind"], ["literal", kinds]];
  return [
    { id: "earth", type: "fill", source: "basemap", "source-layer": "earth",
      paint: { "fill-color": "#ece9e0" } },
    { id: "landuse-green", type: "fill", source: "basemap", "source-layer": "landuse",
      filter: kind("park", "nature_reserve", "golf_course", "cemetery", "grass", "recreation_ground", "playground", "pitch"),
      paint: { "fill-color": "#cfe0bd" } },
    { id: "landuse-school", type: "fill", source: "basemap", "source-layer": "landuse",
      filter: kind("university", "college", "school", "hospital"),
      paint: { "fill-color": "#e4dfd2" } },
    { id: "water", type: "fill", source: "basemap", "source-layer": "water",
      paint: { "fill-color": "#b7d3e6" } },
    { id: "roads-minor-casing", type: "line", source: "basemap", "source-layer": "roads",
      filter: kind("minor_road", "other"),
      paint: { "line-color": "#d3cec1", "line-width": roadWidth(2) } },
    { id: "roads-medium-casing", type: "line", source: "basemap", "source-layer": "roads",
      filter: kind("medium_road"),
      paint: { "line-color": "#c9c3b4", "line-width": roadWidth(3.4) } },
    { id: "roads-major-casing", type: "line", source: "basemap", "source-layer": "roads",
      filter: kind("major_road", "highway"),
      paint: { "line-color": "#c2bba9", "line-width": roadWidth(4.6) } },
    { id: "roads-minor", type: "line", source: "basemap", "source-layer": "roads",
      filter: kind("minor_road", "other"),
      paint: { "line-color": "#ffffff", "line-width": roadWidth(1.4) } },
    { id: "roads-medium", type: "line", source: "basemap", "source-layer": "roads",
      filter: kind("medium_road"),
      paint: { "line-color": "#ffffff", "line-width": roadWidth(2.6) } },
    { id: "roads-major", type: "line", source: "basemap", "source-layer": "roads",
      filter: kind("major_road", "highway"),
      paint: { "line-color": "#fbf3d6", "line-width": roadWidth(3.6) } },
    { id: "buildings", type: "fill", source: "basemap", "source-layer": "buildings",
      minzoom: 14,
      paint: { "fill-color": "#d8d2c4", "fill-outline-color": "#c4bdac" } },
  ];
}

// style object, basemap layers only when the file exists
function buildStyle(withBasemap) {
  const style = {
    version: 8,
    sources: {},
    layers: [{ id: "background", type: "background", paint: { "background-color": "#f3f1ec" } }],
  };
  if (withBasemap) {
    style.sources.basemap = {
      type: "vector",
      url: EMBED ? "pmtiles://basemap" : "pmtiles://" + new URL(DATA_DIR + BASEMAP_FILE, window.location.href).href,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>, <a href="https://protomaps.com" target="_blank" rel="noopener">Protomaps</a>',
    };
    style.layers.push(...basemapLayers());
  }
  return style;
}

// one card row, same markup pattern as the incident map
function cardRow(label, value, overridden) {
  const p = document.createElement("p");
  p.className = "camera-information";
  const b = document.createElement("b");
  b.textContent = `${label}:`;
  p.append(b, " ", value);
  if (overridden) p.append(` (${OVERRIDE_LABEL})`);
  return p;
}

function cardLink(text, href) {
  const a = document.createElement("a");
  a.textContent = text;
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
}

// card for one camera, values come from data/cameras.geojson
function buildCard(p) {
  const root = document.createElement("div");
  const title = document.createElement("p");
  title.className = "camera-title";
  title.textContent = "ALPR camera";
  root.append(title);
  // fields replaced from overrides.csv, a comma separated string in the geojson
  const over = (p.overridden || "").split(",");
  root.append(cardRow("Operator", p.operator, over.includes("operator")));
  root.append(cardRow("Manufacturer", p.manufacturer, over.includes("manufacturer")));
  root.append(cardRow("Mounted on", p.mounted_on, over.includes("mounted_on")));
  root.append(cardRow("Faces", p.faces));
  root.append(cardRow("Area watched", p.area_watched, over.includes("area_watched")));
  // photo row only when a photo exists
  if (p.photo_url) root.append(cardRow("Photo", cardLink(p.photo_label, p.photo_url), over.includes("photo")));
  root.append(cardRow("Source", cardLink(`OpenStreetMap node ${p.osm_id}`, p.osm_url)));
  return root;
}

// wedge polygon ring for a camera at lon, lat facing bearing, radius in meters
function wedgeRing(lon, lat, bearing, radiusM) {
  const mPerDegLon = M_PER_DEG_LON_EQ * Math.cos((lat * Math.PI) / 180);
  const start = bearing - WEDGE_ANGLE_DEG / 2;
  const steps = Math.floor(WEDGE_ANGLE_DEG / ARC_STEP_DEG);
  const ring = [[lon, lat]];
  for (let i = 0; i <= steps; i++) {
    // bearing is clockwise from north
    const a = ((start + (i * WEDGE_ANGLE_DEG) / steps) * Math.PI) / 180;
    ring.push([
      lon + (radiusM * Math.sin(a)) / mPerDegLon,
      lat + (radiusM * Math.cos(a)) / M_PER_DEG_LAT,
    ]);
  }
  ring.push([lon, lat]);
  return ring;
}

// wedge radius in meters at a zoom, grows when zoomed out
function wedgeRadius(zoom, lat) {
  // meters per screen pixel for 512 px tiles
  const metersPerPx = (78271.517 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);
  return Math.max(WEDGE_RADIUS_M, WEDGE_MIN_PX * metersPerPx);
}

// rebuild every wedge from data/wedges.geojson (camera point is the first ring vertex)
function buildWedges(base, radiusM) {
  return {
    type: "FeatureCollection",
    features: base.features.map((f) => {
      const [lon, lat] = f.geometry.coordinates[0][0];
      return {
        type: "Feature",
        properties: f.properties,
        geometry: { type: "Polygon", coordinates: [wedgeRing(lon, lat, f.properties.bearing, radiusM)] },
      };
    }),
  };
}

// bounds of all camera points
function cameraBounds(cameras) {
  const bounds = new maplibregl.LngLatBounds();
  cameras.features.forEach((f) => bounds.extend(f.geometry.coordinates));
  return bounds;
}

async function init() {
  const [cameras, wedges, campus, bbox, withBasemap] = await Promise.all([
    getJson("cameras.geojson"),
    getJson("wedges.geojson"),
    getJson("campus.geojson", true),
    getJson("bbox.json", true),
    hasBasemap(),
  ]);

  document.getElementById("legend-count").textContent =
    "ALPR cameras within 90 m of UChicago-owned property.";

  // opens on the camera cluster, which sits on campus
  const map = new maplibregl.Map({
    container: "map-container",
    style: buildStyle(withBasemap),
    bounds: cameraBounds(cameras),
    fitBoundsOptions: { padding: 70, maxZoom: 17 },
    minZoom: 11,
    maxZoom: 19,
    maxBounds: bbox ? bbox.bbox : undefined,
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

  map.on("load", () => {
    // campus polygons
    if (campus) {
      map.addSource("campus", { type: "geojson", data: campus });
      map.addLayer({ id: "campus-fill", type: "fill", source: "campus",
        paint: { "fill-color": CAMPUS_COLOR, "fill-opacity": 0.35 } });
      map.addLayer({ id: "campus-line", type: "line", source: "campus",
        paint: { "line-color": CAMPUS_COLOR, "line-width": 1, "line-opacity": 0.8 } });
    }

    // direction wedges
    const wedgeData = () => buildWedges(wedges, wedgeRadius(map.getZoom(), map.getCenter().lat));
    map.addSource("wedges", { type: "geojson", data: wedgeData() });
    // resize wedges when the zoom changes, at most once per frame
    let wedgeQueued = false;
    map.on("zoom", () => {
      if (wedgeQueued) return;
      wedgeQueued = true;
      requestAnimationFrame(() => {
        wedgeQueued = false;
        map.getSource("wedges").setData(wedgeData());
      });
    });
    map.addLayer({ id: "wedges-fill", type: "fill", source: "wedges",
      paint: { "fill-color": CAMERA_COLOR, "fill-opacity": WEDGE_OPACITY } });
    map.addLayer({ id: "wedges-line", type: "line", source: "wedges",
      paint: { "line-color": CAMERA_COLOR, "line-opacity": 0.6, "line-width": 0.75 } });

    // camera points, larger transparent layer makes hovering easier
    map.addSource("cameras", { type: "geojson", data: cameras });
    map.addLayer({ id: "cameras-hit", type: "circle", source: "cameras",
      paint: { "circle-radius": 11, "circle-color": CAMERA_COLOR, "circle-opacity": 0 } });
    map.addLayer({ id: "cameras", type: "circle", source: "cameras",
      paint: { "circle-radius": 5, "circle-color": CAMERA_COLOR,
        "circle-stroke-color": CAMERA_OUTLINE, "circle-stroke-width": 1.5 } });

    // hover card, stays open while the pointer is on it, click pins it
    const popup = new maplibregl.Popup({ closeButton: true, closeOnClick: false, maxWidth: "290px", offset: 10 });
    let closeTimer = null;
    let pinned = false;

    const cancelClose = () => clearTimeout(closeTimer);
    const scheduleClose = () => {
      if (pinned) return;
      cancelClose();
      closeTimer = setTimeout(() => popup.remove(), CLOSE_DELAY_MS);
    };
    const openCard = (feature) => {
      cancelClose();
      popup.setLngLat(feature.geometry.coordinates.slice()).setDOMContent(buildCard(feature.properties)).addTo(map);
    };

    popup.on("open", () => {
      const el = popup.getElement();
      el.addEventListener("mouseenter", cancelClose);
      el.addEventListener("mouseleave", scheduleClose);
    });
    popup.on("close", () => { pinned = false; });

    map.on("mouseenter", "cameras-hit", (e) => {
      map.getCanvas().style.cursor = "pointer";
      openCard(e.features[0]);
    });
    map.on("mouseleave", "cameras-hit", () => {
      map.getCanvas().style.cursor = "";
      scheduleClose();
    });
    map.on("click", "cameras-hit", (e) => {
      pinned = true;
      openCard(e.features[0]);
    });
    // click on empty map closes a pinned card
    map.on("click", (e) => {
      if (!map.queryRenderedFeatures(e.point, { layers: ["cameras-hit"] }).length) {
        pinned = false;
        popup.remove();
      }
    });
  });
}

// module scripts run after the document is parsed
init().catch((err) => {
  document.getElementById("map-container").textContent = `map failed to load: ${err.message}`;
  throw err;
});
