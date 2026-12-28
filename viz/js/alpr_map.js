// error text shown on the page, the first message stays
function reportError(message) {
  if (document.getElementById("map-error")) return;
  const box = document.createElement("div");
  box.id = "map-error";
  box.textContent = message;
  document.body.append(box);
}
window.addEventListener("error", (e) => reportError(`error: ${e.message}`));
window.addEventListener("unhandledrejection", (e) => reportError(`error: ${e.reason && e.reason.message ? e.reason.message : e.reason}`));

// library, the single file preview sets window.ALPR_EMBED with its own copy
const EMBED = window.ALPR_EMBED;
let maplibregl;
try {
  maplibregl = await import(EMBED ? EMBED.maplibreUrl : "../lib/maplibre-gl.mjs");
} catch (err) {
  reportError(`map library did not load: ${err.message}`);
  throw err;
}

// settings
// color per type_group in data/cameras.geojson and data/wedges.geojson
const TYPE_COLORS = {
  "ALPR": "#1d4ed8",
  "ALPR and camera": "#7c3aed",
  "camera": "#ea580c",
  "gunshot detector": "#16a34a",
  "other": "#6b7280",
};
const CAMERA_COLOR = ["match", ["get", "type_group"], ...Object.entries(TYPE_COLORS).flat(), "#6b7280"];
const CAMERA_OUTLINE = "#ffffff";
const WEDGE_OPACITY = 0.28;
const CAMPUS_COLOR = "#800000";
const DATA_DIR = "data/";
const BASEMAP_FILE = "basemap.pmtiles";
// delay before a hover card closes, lets the pointer reach the card
const CLOSE_DELAY_MS = 300;
// nodes closer than this on screen share one popup
const STACK_PX = 8;
// text added after a value that comes from viz/overrides.csv instead of OSM
const OVERRIDE_LABEL = "Maroon reporting";
// wedge shape, length is at least WEDGE_MIN_PX on screen so it stays visible zoomed out
const WEDGE_RADIUS_M = 40;
const WEDGE_MIN_PX = 7;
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
  root.className = "camera-card";
  const title = document.createElement("p");
  title.className = "camera-title";
  title.textContent = p.title;
  root.append(title);
  // status row only for nodes kept after deletion from OSM
  if (p.status_text) root.append(cardRow("Status", cardLink(p.status_text, p.status_url)));
  // fields replaced from overrides.csv, a comma separated string in the geojson
  const over = (p.overridden || "").split(",");
  root.append(cardRow("Operator", p.operator, over.includes("operator")));
  root.append(cardRow("Manufacturer", p.manufacturer, over.includes("manufacturer")));
  root.append(cardRow("Mounted on", p.mounted_on, over.includes("mounted_on")));
  root.append(cardRow("Faces", p.faces));
  root.append(cardRow("Camera type", p.camera_type));
  root.append(cardRow("Area watched", p.area_watched, over.includes("area_watched")));
  root.append(cardRow("Last edited", p.last_edited));
  // photo row only when a photo exists
  if (p.photo_url) root.append(cardRow("Photo", cardLink(p.photo_label, p.photo_url), over.includes("photo")));
  root.append(cardRow("Source", cardLink(`OpenStreetMap node ${p.osm_id}`, p.osm_url)));
  return root;
}

// one card, or several stacked when nodes overlap on the map
function buildStack(features) {
  if (features.length === 1) return buildCard(features[0].properties);
  const root = document.createElement("div");
  const note = document.createElement("p");
  note.className = "camera-information";
  note.textContent = `${features.length} nodes at this spot`;
  root.append(note);
  features.forEach((f) => root.append(buildCard(f.properties)));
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

// full circle ring for a node noted as 360 degree, radius in meters
function circleRing(lon, lat, radiusM) {
  const mPerDegLon = M_PER_DEG_LON_EQ * Math.cos((lat * Math.PI) / 180);
  const steps = Math.floor(360 / ARC_STEP_DEG);
  const ring = [];
  for (let i = 0; i < steps; i++) {
    const a = (i * ARC_STEP_DEG * Math.PI) / 180;
    ring.push([lon + (radiusM * Math.sin(a)) / mPerDegLon, lat + (radiusM * Math.cos(a)) / M_PER_DEG_LAT]);
  }
  ring.push(ring[0]);
  return ring;
}

// wedge radius in meters at a zoom, grows when zoomed out
function wedgeRadius(zoom, lat) {
  // meters per screen pixel for 512 px tiles
  const metersPerPx = (78271.517 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);
  return Math.max(WEDGE_RADIUS_M, WEDGE_MIN_PX * metersPerPx);
}

// rebuild every wedge and circle from data/wedges.geojson, the node position is in the properties
function buildWedges(base, radiusM) {
  return {
    type: "FeatureCollection",
    features: base.features.map((f) => {
      const { lon, lat, bearing, full } = f.properties;
      const ring = full ? circleRing(lon, lat, radiusM) : wedgeRing(lon, lat, bearing, radiusM);
      return { type: "Feature", properties: f.properties, geometry: { type: "Polygon", coordinates: [ring] } };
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
    "Surveillance nodes within 200 m of UChicago-owned property.";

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
  map.on("error", (e) => reportError(`map error: ${e.error ? e.error.message : e.message}`));
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

  map.on("load", () => {
    // UChicago-owned property polygons, one color for all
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
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 5, 16, 11], "circle-color": CAMERA_COLOR, "circle-opacity": 0 } });
    map.addLayer({ id: "cameras", type: "circle", source: "cameras",
      paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 2, 16, 5],
        "circle-color": CAMERA_COLOR,
        "circle-stroke-color": CAMERA_OUTLINE,
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 12, 0.5, 16, 1.5] } });

    // hover card, stays open while the pointer is on it, click pins it
    let popup = null;
    let current = null;
    let closeTimer = null;
    let pinned = false;
    let pinnedId = null;

    // card text and width scale with zoom, 1 at zoom 16
    const cardScale = () => Math.min(1.15, Math.max(0.75, 1 + (map.getZoom() - 16) * 0.08));
    const cardFontPx = () => Math.round(13 * cardScale() * 10) / 10;

    const cancelClose = () => clearTimeout(closeTimer);
    const scheduleClose = () => {
      if (pinned) return;
      cancelClose();
      closeTimer = setTimeout(() => popup && popup.remove(), CLOSE_DELAY_MS);
    };

    // natural size of a card, measured in a hidden copy
    const measureCard = (features) => {
      const probe = document.createElement("div");
      probe.className = "maplibregl-popup";
      probe.style.cssText = `position:absolute;visibility:hidden;left:0;top:0;font-size:${cardFontPx()}px`;
      const content = document.createElement("div");
      content.className = "maplibregl-popup-content";
      content.append(buildStack(features));
      probe.append(content);
      map.getContainer().append(probe);
      const rect = content.getBoundingClientRect();
      probe.remove();
      return { w: rect.width, h: rect.height };
    };

    // side of the node with room for the card, and the largest size the card may have there
    const CARD_PAD = 12;
    const CARD_GAP = 22;
    const placeCard = (coords, size) => {
      const box = map.getContainer();
      const W = box.clientWidth;
      const H = box.clientHeight;
      const pt = map.project(coords);
      const below = H - pt.y - CARD_GAP - CARD_PAD;
      const above = pt.y - CARD_GAP - CARD_PAD;
      const v = size.h <= below ? "top" : size.h <= above ? "bottom" : below >= above ? "top" : "bottom";
      const maxH = Math.max(80, v === "top" ? below : above);
      const right = W - pt.x - CARD_PAD;
      const left = pt.x - CARD_PAD;
      let h = "";
      let maxW = W - 2 * CARD_PAD;
      if (pt.x - size.w / 2 < CARD_PAD || pt.x + size.w / 2 > W - CARD_PAD) {
        h = size.w <= right ? "left" : size.w <= left ? "right" : right >= left ? "left" : "right";
        maxW = Math.max(120, h === "left" ? right : left);
      }
      return { anchor: h ? `${v}-${h}` : v, maxW: Math.floor(maxW), maxH: Math.floor(maxH) };
    };
    // nodes within STACK_PX on screen of the hovered node share one popup, hovered node first
    const byId = new Map(cameras.features.map((f) => [f.properties.osm_id, f]));
    const stackAt = (feature) => {
      const anchor = map.project(feature.geometry.coordinates);
      const near = cameras.features.filter((f) => {
        const q = map.project(f.geometry.coordinates);
        return f !== feature && Math.hypot(q.x - anchor.x, q.y - anchor.y) <= STACK_PX;
      });
      return [feature, ...near];
    };
    // builds a new popup on the side that fits, then removes the old one
    const showCard = (feature, features) => {
      const coords = feature.geometry.coordinates.slice();
      const place = placeCard(coords, measureCard(features));
      const key = `${place.anchor}|${place.maxW}|${place.maxH}|${cardFontPx()}`;
      if (current && current.feature === feature && current.key === key) return;
      const old = popup;
      const scroll = old ? old.getElement().querySelector(".maplibregl-popup-content").scrollTop : 0;
      const next = new maplibregl.Popup({
        closeButton: false, closeOnClick: false, offset: 10,
        anchor: place.anchor, maxWidth: `${place.maxW}px`,
      });
      next.on("open", () => {
        const el = next.getElement();
        el.addEventListener("mouseenter", cancelClose);
        el.addEventListener("mouseleave", scheduleClose);
      });
      // a replaced popup closing must not unpin the new one
      next.on("close", () => {
        if (next !== popup) return;
        popup = null;
        current = null;
        pinned = false;
        pinnedId = null;
      });
      popup = next;
      current = { feature, features, key };
      next.setLngLat(coords).setDOMContent(buildStack(features)).addTo(map);
      const el = next.getElement();
      el.style.fontSize = `${cardFontPx()}px`;
      const content = el.querySelector(".maplibregl-popup-content");
      content.style.maxHeight = `${place.maxH}px`;
      content.scrollTop = scroll;
      if (old) old.remove();
    };
    // name of each property under a click, text on its centroid, cleared by the next click or a camera card
    let parcelLabels = [];
    const clearParcelLabels = () => {
      parcelLabels.forEach((m) => m.remove());
      parcelLabels = [];
    };
    const showParcelLabels = (e) => {
      const seen = new Set();
      map.queryRenderedFeatures(e.point, { layers: ["campus-fill"] }).forEach((f) => {
        const { name, clon, clat } = f.properties;
        const key = `${name}|${clon}|${clat}`;
        if (seen.has(key)) return;
        seen.add(key);
        const el = document.createElement("div");
        el.className = "parcel-label";
        el.textContent = name;
        parcelLabels.push(new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([clon, clat]).addTo(map));
      });
    };

    const openCard = (hit) => {
      clearParcelLabels();
      cancelClose();
      const feature = byId.get(hit.properties.osm_id);
      showCard(feature, stackAt(feature));
    };

    // keep the open card on screen while the map moves or zooms, at most once per frame
    let moveQueued = false;
    map.on("move", () => {
      if (!current || moveQueued) return;
      moveQueued = true;
      requestAnimationFrame(() => {
        moveQueued = false;
        if (!current) return;
        const pt = map.project(current.feature.geometry.coordinates);
        const box = map.getContainer();
        if (pt.x < 0 || pt.y < 0 || pt.x > box.clientWidth || pt.y > box.clientHeight) {
          popup.remove();
          return;
        }
        showCard(current.feature, current.features);
      });
    });

    map.on("mouseenter", "cameras-hit", (e) => {
      map.getCanvas().style.cursor = "pointer";
      openCard(e.features[0]);
    });
    map.on("mouseleave", "cameras-hit", () => {
      map.getCanvas().style.cursor = "";
      scheduleClose();
    });
    // button press, the dot shrinks while the mouse is down and returns on release
    const DOT_RADIUS = ["interpolate", ["linear"], ["zoom"], 12, 2, 16, 5];
    const pressedRadius = (id) => ["interpolate", ["linear"], ["zoom"],
      12, ["case", ["==", ["get", "osm_id"], id], 1.4, 2],
      16, ["case", ["==", ["get", "osm_id"], id], 3.5, 5]];
    let releaseTimer = null;
    const pressDot = (e) => {
      clearTimeout(releaseTimer);
      map.setPaintProperty("cameras", "circle-radius", pressedRadius(e.features[0].properties.osm_id));
    };
    // stays down at least 120 ms so a quick click is still visible
    const releaseDot = () => {
      clearTimeout(releaseTimer);
      releaseTimer = setTimeout(() => map.setPaintProperty("cameras", "circle-radius", DOT_RADIUS), 120);
    };
    map.on("mousedown", "cameras-hit", pressDot);
    map.on("touchstart", "cameras-hit", pressDot);
    window.addEventListener("mouseup", releaseDot);
    window.addEventListener("touchend", releaseDot);

    // click pins the card, clicking the same node again closes it
    map.on("click", "cameras-hit", (e) => {
      const id = e.features[0].properties.osm_id;
      if (pinned && pinnedId === id) {
        popup.remove();
        return;
      }
      openCard(e.features[0]);
      pinned = true;
      pinnedId = id;
    });
    // click on empty map closes a pinned card
    // click on empty map also names the property under the pointer, on its centroid
    map.on("click", (e) => {
      if (map.queryRenderedFeatures(e.point, { layers: ["cameras-hit"] }).length) return;
      if (popup) popup.remove();
      clearParcelLabels();
      if (map.getLayer("campus-fill")) showParcelLabels(e);
    });
  });
}

// module scripts run after the document is parsed
init().catch((err) => {
  document.getElementById("map-container").textContent = `map failed to load: ${err.message}`;
  throw err;
});
