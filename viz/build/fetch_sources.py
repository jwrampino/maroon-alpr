# fetch polygon sources, 2 files, sequential, stops at first error
import os
import time
from pathlib import Path

import requests

RAW = Path(__file__).resolve().parent / "raw"
RAW.mkdir(exist_ok=True)

# header with contact email
HEADERS = {"User-Agent": f"maroon-alpr (data@chicagomaroon.com)"}
PAUSE_S = 1

# target list, run ends when every file is on disk
SOURCES = [
    ("community_areas.geojson",
     "https://data.cityofchicago.org/resource/igwz-8jzy.geojson?$limit=100"),
    ("properties.geojson",
     "https://raw.githubusercontent.com/chicagomaroon/data-visualizations/"
     "main/2025/uchicago-property/data/properties.geojson"),
]

sent = 0
for name, url in SOURCES:
    out = RAW / name
    # skip completed files on rerun
    if out.exists() and out.stat().st_size > 0:
        print(f"skip {name}")
        continue
    if sent:
        time.sleep(PAUSE_S)
    try:
        resp = requests.get(url, headers=HEADERS, timeout=120)
    except requests.exceptions.RequestException as e:
        raise RuntimeError(f"request failed for {name}: {url}: {e}")
    sent += 1
    # any non-200 stops the run, no retry
    if resp.status_code != 200:
        raise RuntimeError(f"{name}: status {resp.status_code} for {url}")
    out.write_bytes(resp.content)
    print(f"saved {name}: {len(resp.content)} bytes")

print(f"done, {sent} requests sent")
