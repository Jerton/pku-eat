(function () {
  'use strict';

  const DATA = window.ISOCHRONE_DATA;
  if (!DATA || !DATA.origin) {
    console.error('[Isochrone] Missing window.ISOCHRONE_DATA payload.');
    return;
  }

  // =========================================================================
  // Constants & Design Palette (Editorial Warmth × Apple Maps Restraint)
  // =========================================================================
  const BAND_STYLE = {
    15: { color: '#059669', weight: 2.0, fillColor: '#059669', fillOpacity: 0.14, opacity: 0.86 },
    30: { color: '#0D9488', weight: 2.4, fillColor: '#0D9488', fillOpacity: 0.16, opacity: 0.90 },
    45: { color: '#D97706', weight: 1.9, fillColor: '#D97706', fillOpacity: 0.08, opacity: 0.80, dashArray: '6, 5' },
    60: { color: '#D97757', weight: 2.2, fillColor: '#D97757', fillOpacity: 0.09, opacity: 0.86 },
  };

  const BAND_ORDER = [60, 45, 30, 15];

  const COLORS = {
    t15: '#059669',
    t30: '#0D9488',
    t45: '#D97706',
    t60: '#D97757',
    over: '#71717A',
    bus: '#16A34A',
    transfer: '#D97706',
    origin: '#DC2626',
  };

  const SEARCH_PLACEHOLDERS = {
    restaurants: '搜店名、菜名或商圈...',
    hubs: '搜商圈或特色美食...',
    stations: '搜地铁站名或线路...',
  };

  // Screen-space collision box for labeled restaurant pills (padded)
  const PILL_BOX_W = 116;
  const PILL_BOX_H = 30;

  // =========================================================================
  // Application State
  // =========================================================================
  const visibleBands = { 15: false, 30: true, 45: false, 60: true };

  let currentScenarioKey = DATA.primary_key && DATA.scenarios && DATA.scenarios[DATA.primary_key]
    ? DATA.primary_key
    : Object.keys(DATA.scenarios || {})[0];

  let browseMode = 'restaurants'; // 'restaurants' | 'hubs' | 'stations'
  let timeBucket = 'all';         // 'all' | 'within_30' | 'within_60'
  let collectionFilter = 'all';   // 'all' | 'hidden_gem' | 'liaison' | 'old_beijing' | 'new_mall' | 'global_spicy' | 'splurge'
  let cuisineFilter = 'all';
  let priceFilter = 'all';
  let searchQuery = '';

  let selectedItem = null; // { type: 'restaurant'|'hub'|'station'|'custom', id: string|null }
  let hoveredRestId = null;
  let lastLuckyId = null;
  let currentBasemap = 'light'; // 'light' | 'dark' | 'sat' | 'offline'
  let isDarkTheme = document.body.classList.contains('theme-dark');
  let activeRouteData = null; // cached for crisp re-styling on theme toggle

  // Marker registry for instant 0ms hover promotion from sidebar cards
  const restMarkerRegistry = new Map();

  // =========================================================================
  // Utility Helpers
  // =========================================================================
  const $ = (id) => document.getElementById(id);

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function shortRestName(full) {
    if (!full) return '';
    let s = String(full).split('（')[0].split('(')[0].trim();
    if (/泥靴/.test(s)) return '泥靴西餐';
    if (s.includes('·')) {
      const first = s.split('·')[0].trim();
      if (first.length >= 2) s = first;
    }
    s = s
      .replace(/海鲜火锅酒家$/, '海鲜锅')
      .replace(/韩国料理$/, '韩料')
      .replace(/餐厅$/, '')
      .replace(/烤鸭店$/, '烤鸭')
      .replace(/69号炸酱面$/, '69号面');
    if (s.length > 8) s = s.slice(0, 7) + '…';
    return s;
  }

  function compactRouteSummary(summary) {
    if (!summary) return '';
    return String(summary)
      .replace(/地铁4号线大兴线/g, '4号线')
      .replace(/地铁1号线\(八通线\)/g, '1号线')
      .replace(/地铁/g, '');
  }

  function shortLineName(lineName) {
    if (!lineName) return '';
    return String(lineName)
      .replace(/^地铁/, '')
      .replace(/4号线大兴线/, '4号线')
      .replace(/1号线\(八通线\)/, '1号线');
  }

  function bucketOfMinutes(minutes, explicitBucket) {
    if (explicitBucket === 'within_30' || explicitBucket === 'within_60' || explicitBucket === 'over_60') {
      return explicitBucket;
    }
    if (minutes <= 30.0) return 'within_30';
    if (minutes <= 60.0) return 'within_60';
    return 'over_60';
  }

  function timeTierClass(minutes, bucket) {
    const b = bucketOfMinutes(minutes, bucket);
    if (b === 'within_30') return 'time-30';
    if (b === 'within_60') return 'time-60';
    return 'time-over';
  }

  function dotTierClass(minutes, bucket) {
    const b = bucketOfMinutes(minutes, bucket);
    if (b === 'within_30') return 'dot-30';
    if (b === 'within_60') return 'dot-60';
    return 'dot-over';
  }

  function dotTierColor(minutes, bucket) {
    const b = bucketOfMinutes(minutes, bucket);
    if (b === 'within_30') return COLORS.t30;
    if (b === 'within_60') return COLORS.t60;
    return COLORS.over;
  }

  function formatWalkDist(meters) {
    if (!Number.isFinite(meters) || meters <= 0) return '0 m';
    if (meters >= 1000) return (meters / 1000).toFixed(1) + ' km';
    return Math.round(meters) + ' m';
  }

  function isPrestigeBadge(badge) {
    return /必吃榜|米其林|黑珍珠/.test(badge || '');
  }

  function haversineM(lat1, lon1, lat2, lon2) {
    const R = 6371008.8;
    const toRad = Math.PI / 180;
    const dLat = (lat2 - lat1) * toRad;
    const dLon = (lon2 - lon1) * toRad;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function parseLegDetails(lg) {
    const mode = lg.mode || 'walk';
    const title = lg.title || '';
    const dur = Number.isFinite(Number(lg.duration_min)) ? Number(lg.duration_min) : 0;
    let lineName = lg.line_name || '';
    let fromName = lg.from_name || '';
    let toName = lg.to_name || '';
    let nStops = Number.isFinite(Number(lg.n_stops)) ? Number(lg.n_stops) : 0;
    let distM = Number.isFinite(Number(lg.distance_m)) ? Number(lg.distance_m) : 0;

    if (mode === 'subway' && !lineName) {
      const m = title.match(/乘坐\s+([^：:]+)[：:](.+?)\s*→\s*([^（(]+)[（(](\d+)站/);
      if (m) {
        lineName = m[1].trim();
        fromName = fromName || m[2].trim();
        toName = toName || m[3].trim();
        nStops = nStops || parseInt(m[4], 10);
      }
    } else if (mode === 'bus' && !lineName) {
      const m = title.match(/乘坐\s+(.+?)\s*公交[：:](.+?)\s*→\s*([^（(]+)[（(](\d+)站/);
      if (m) {
        lineName = m[1].trim();
        fromName = fromName || m[2].trim();
        toName = toName || m[3].trim();
        nStops = nStops || parseInt(m[4], 10);
      }
    } else if (mode === 'subway_transfer' && !fromName) {
      const m = title.match(/站内换乘[（(]([^）)]+)[）)][：:](.+?)\s*→\s*([^（(]+)/);
      if (m) {
        fromName = m[1].trim();
        lineName = lineName || m[3].trim();
      }
    } else if (mode === 'walk' && !distM) {
      const m = title.match(/(\d+)\s*m/i);
      if (m) distM = parseInt(m[1], 10);
    }

    return {
      mode,
      title,
      durationMin: dur,
      lineName,
      fromName,
      toName,
      nStops,
      distM,
      color: lg.color || (mode === 'bus' ? COLORS.bus : mode === 'subway_transfer' ? COLORS.transfer : COLORS.t30),
    };
  }

  function deriveRouteStats(legs, explicitWalkM, explicitTransfers) {
    let walkDistM = Number.isFinite(Number(explicitWalkM)) ? Number(explicitWalkM) : 0;
    let walkMin = 0;
    let transfers = Number.isFinite(Number(explicitTransfers)) ? Number(explicitTransfers) : 0;
    let transitLegs = 0;
    const needWalkSum = !Number.isFinite(Number(explicitWalkM));
    const needTransferCount = !Number.isFinite(Number(explicitTransfers));

    (legs || []).forEach((lg) => {
      const p = parseLegDetails(lg);
      if (p.mode === 'walk') {
        walkMin += p.durationMin;
        if (needWalkSum) walkDistM += p.distM;
      } else if (p.mode === 'subway' || p.mode === 'bus') {
        transitLegs += 1;
      }
    });

    if (needTransferCount) {
      transfers = Math.max(0, transitLegs - 1);
    }
    return { walkDistM, walkMin, transfers };
  }

  // Deterministic micro-spread ONLY for co-located restaurants (e.g. same mall)
  function computeSpreadCoords(items) {
    const out = new Map();
    const groups = new Map();
    items.forEach((item) => {
      const key = `${item.lat.toFixed(3)},${item.lon.toFixed(3)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    });
    groups.forEach((group) => {
      if (group.length === 1) {
        out.set(group[0].id, [group[0].lat, group[0].lon]);
        return;
      }
      group.forEach((item, idx) => {
        if (idx === 0) {
          out.set(item.id, [item.lat, item.lon]);
        } else {
          const angle = (idx - 1) * ((2 * Math.PI) / Math.max(1, group.length - 1)) + 0.5;
          const ring = Math.ceil(idx / 6);
          const rad = 0.00042 * ring;
          out.set(item.id, [
            item.lat + rad * Math.sin(angle),
            item.lon + rad * Math.cos(angle) * 1.28,
          ]);
        }
      });
    });
    return out;
  }

  const REST_SPREAD_COORDS = computeSpreadCoords(DATA.restaurants || []);

  // =========================================================================
  // Map Initialization & Basemaps
  // =========================================================================
  const mapEl = $('map');
  const map = L.map('map', {
    center: [DATA.origin.lat, DATA.origin.lon],
    zoom: 12,
    zoomControl: false,
    preferCanvas: true,
    attributionControl: true,
  });

  L.control.zoom({ position: 'bottomright' }).addTo(map);

  // Offline vector road skeleton — ALWAYS rendered subtly underneath so the map is never blank
  const offlineRoadGroup = L.layerGroup().addTo(map);
  const offlineRoadPolylines = [];
  (DATA.offline_roads || []).forEach((coords) => {
    const pl = L.polyline(coords, {
      color: '#94A3B8',
      weight: 1.15,
      opacity: 0.36,
      interactive: false,
    }).addTo(offlineRoadGroup);
    offlineRoadPolylines.push(pl);
  });

  // China-fast Amap vector & satellite tiles (GCJ-02)
  const amapVec = L.tileLayer(
    'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
    {
      subdomains: ['1', '2', '3', '4'],
      maxZoom: 18,
      attribution: '高德地图 (GCJ-02)',
    }
  );

  const amapSat = L.layerGroup([
    L.tileLayer('https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}', {
      subdomains: ['1', '2', '3', '4'],
      maxZoom: 18,
      attribution: '高德影像 (GCJ-02)',
    }),
    L.tileLayer('https://webst0{s}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}', {
      subdomains: ['1', '2', '3', '4'],
      maxZoom: 18,
    }),
  ]);

  let activeTileLayer = null;

  function updateOfflineRoadStyle() {
    const isOffline = currentBasemap === 'offline';
    const useDarkTone = currentBasemap === 'dark' || (isOffline && isDarkTheme);
    const color = useDarkTone ? '#52525B' : '#94A3B8';
    const opacity = isOffline ? 0.78 : 0.34;
    const weight = isOffline ? 1.45 : 1.15;
    offlineRoadPolylines.forEach((pl) => pl.setStyle({ color, opacity, weight }));
  }

  function setBasemap(mode) {
    if (!['light', 'dark', 'sat', 'offline'].includes(mode)) return;
    currentBasemap = mode;

    if (activeTileLayer) {
      map.removeLayer(activeTileLayer);
      activeTileLayer = null;
    }

    if (mapEl) {
      mapEl.classList.remove('tile-light', 'tile-dark', 'tile-sat', 'tile-offline');
      mapEl.classList.add('tile-' + mode);
    }

    if (mode === 'light' || mode === 'dark') {
      activeTileLayer = amapVec.addTo(map);
    } else if (mode === 'sat') {
      activeTileLayer = amapSat.addTo(map);
    }

    updateOfflineRoadStyle();

    const seg = $('basemap-seg');
    if (seg) {
      seg.querySelectorAll('button').forEach((btn) => {
        const val = btn.dataset.bm || btn.dataset.base || btn.dataset.val;
        btn.classList.toggle('active', val === mode);
      });
    }
  }

  // =========================================================================
  // Overlay Layer Groups
  // =========================================================================
  const isoLayers = {};
  const subwayLineGroup = L.layerGroup();
  const subwayStationGroup = L.layerGroup();
  const restMarkerGroup = L.layerGroup();
  const hubMarkerGroup = L.layerGroup();
  const osmRestGroup = L.layerGroup();
  const mallGroup = L.layerGroup();
  const distanceRingGroup = L.layerGroup();
  const activeRouteGroup = L.layerGroup().addTo(map);

  // Origin beacon + quiet floating label (beacon dead-center at origin coordinate)
  const originIcon = L.divIcon({
    className: 'clean-div-icon',
    html: `<div style="transform:translate(-8px,-50%);display:inline-block;"><div class="origin-pin"><span class="origin-beacon"></span><span class="origin-label">${escapeHtml(DATA.origin.name)}</span></div></div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
  L.marker([DATA.origin.lat, DATA.origin.lon], {
    icon: originIcon,
    zIndexOffset: 2400,
    interactive: false,
  }).addTo(map);

  // Distance reference rings (3 km / 8 km / 15 km)
  [3000, 8000, 15000].forEach((radiusM) => {
    L.circle([DATA.origin.lat, DATA.origin.lon], {
      radius: radiusM,
      color: '#94A3B8',
      weight: 1.2,
      opacity: 0.65,
      dashArray: '5, 6',
      fill: false,
      interactive: false,
    }).addTo(distanceRingGroup);

    const northLat = DATA.origin.lat + (radiusM / 111320);
    L.marker([northLat, DATA.origin.lon], {
      interactive: false,
      icon: L.divIcon({
        className: 'clean-div-icon',
        html: `<div style="transform:translate(-50%,-50%);display:inline-block;"><span class="hub-pin">${radiusM / 1000} km</span></div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      }),
    }).addTo(distanceRingGroup);
  });

  // 27 Beijing subway lines
  (DATA.subway_lines || []).forEach((ln) => {
    L.polyline(ln.coords, {
      color: ln.color || '#64748B',
      weight: 2.1,
      opacity: 0.56,
      interactive: false,
    }).addTo(subwayLineGroup);
  });

  // Reachable subway stations (optional layer)
  (DATA.reachable_stations || []).forEach((st) => {
    const col = st.minutes <= 15
      ? COLORS.t15
      : st.minutes <= 30
        ? COLORS.t30
        : st.minutes <= 45
          ? COLORS.t45
          : COLORS.t60;
    const mk = L.circleMarker([st.lat, st.lon], {
      radius: 4.5,
      color: '#FFFFFF',
      weight: 1.3,
      fillColor: col,
      fillOpacity: 0.92,
    });
    mk.bindTooltip(
      `<strong>${escapeHtml(st.name)}站</strong> · ${Math.round(st.minutes)}分` +
      (st.lines && st.lines.length ? `<br/><span style="opacity:0.75">${escapeHtml(st.lines.join(' / '))}</span>` : ''),
      { direction: 'top', offset: [0, -6] }
    );
    mk.on('click', (ev) => {
      L.DomEvent.stopPropagation(ev);
      closeLayersPopover();
      selectStation(st.name);
    });
    mk.addTo(subwayStationGroup);
  });

  // OSM nearby 250 restaurants (optional layer)
  (DATA.osm_restaurants || []).forEach((om) => {
    const mk = L.circleMarker([om.lat, om.lon], {
      radius: 3.8,
      color: '#FFFFFF',
      weight: 0.9,
      fillColor: '#8B5CF6',
      fillOpacity: 0.80,
    });
    mk.bindTooltip(
      `<strong>${escapeHtml(om.name)}</strong> · ${Math.round(om.minutes)}分` +
      (om.cuisine ? ` (${escapeHtml(om.cuisine)})` : ''),
      { direction: 'top', offset: [0, -5] }
    );
    mk.on('click', (ev) => {
      L.DomEvent.stopPropagation(ev);
      closeLayersPopover();
      routeToCoordinate(om.lat, om.lon, om.name, om.cuisine ? `周边餐饮 · ${om.cuisine}` : '周边餐饮');
    });
    mk.addTo(osmRestGroup);
  });

  // OSM shopping malls (optional layer)
  (DATA.malls || []).forEach((ml) => {
    const col = dotTierColor(ml.minutes);
    const mk = L.circleMarker([ml.lat, ml.lon], {
      radius: 5,
      color: '#FFFFFF',
      weight: 1.2,
      fillColor: col,
      fillOpacity: 0.88,
    });
    mk.bindTooltip(
      `<strong>${escapeHtml(ml.name)}</strong> · ${Math.round(ml.minutes)}分`,
      { direction: 'top', offset: [0, -6] }
    );
    mk.on('click', (ev) => {
      L.DomEvent.stopPropagation(ev);
      closeLayersPopover();
      routeToCoordinate(ml.lat, ml.lon, ml.name, '大型商业综合体');
    });
    mk.addTo(mallGroup);
  });

  function syncInitialOverlays() {
    const pairs = [
      ['chk-rests', restMarkerGroup, true],
      ['chk-sub-lines', subwayLineGroup, true],
      ['chk-sub-st', subwayStationGroup, false],
      ['chk-osm-rests', osmRestGroup, false],
      ['chk-malls', mallGroup, false],
      ['chk-rings', distanceRingGroup, false],
    ];
    pairs.forEach(([id, group, fallback]) => {
      const el = $(id);
      const checked = el ? el.checked : fallback;
      if (checked) group.addTo(map);
      else if (map.hasLayer(group)) map.removeLayer(group);
    });
  }

  // =========================================================================
  // Restrained Isochrones, Toolbar Pills & Scenario Popover
  // =========================================================================
  function restackIsoLayers() {
    BAND_ORDER.forEach((m) => {
      const lyr = isoLayers[m];
      if (lyr && map.hasLayer(lyr)) {
        lyr.bringToFront();
      }
    });
    if (map.hasLayer(activeRouteGroup)) {
      activeRouteGroup.eachLayer((l) => {
        if (typeof l.bringToFront === 'function') l.bringToFront();
      });
    }
  }

  function syncBandUI() {
    [15, 30, 45, 60].forEach((m) => {
      const chk = $('chk-b' + m);
      if (chk) chk.checked = !!visibleBands[m];
    });

    const p30 = $('pill-30');
    if (p30) {
      p30.classList.toggle('off', !visibleBands[30]);
      p30.setAttribute('aria-pressed', String(!!visibleBands[30]));
    }
    const p60 = $('pill-60');
    if (p60) {
      p60.classList.toggle('off', !visibleBands[60]);
      p60.setAttribute('aria-pressed', String(!!visibleBands[60]));
    }
  }

  function setBandVisible(minutes, visible) {
    visibleBands[minutes] = !!visible;
    const lyr = isoLayers[minutes];
    if (lyr) {
      if (visibleBands[minutes]) {
        if (!map.hasLayer(lyr)) lyr.addTo(map);
      } else if (map.hasLayer(lyr)) {
        map.removeLayer(lyr);
      }
    }
    restackIsoLayers();
    syncBandUI();
  }

  function getScenarioBandArea(sc, minutes) {
    if (!sc) return 0;
    const direct = sc['area_' + minutes];
    if (Number.isFinite(Number(direct))) return Number(direct);
    const feat = ((sc.geojson && sc.geojson.features) || []).find(
      (f) => f.properties && Number(f.properties.minutes) === minutes
    );
    return feat && feat.properties ? Number(feat.properties.area_km2 || 0) : 0;
  }

  function renderIsochrones(scKey) {
    const sc = DATA.scenarios && DATA.scenarios[scKey];
    if (!sc) return;
    currentScenarioKey = scKey;

    Object.values(isoLayers).forEach((lyr) => {
      if (lyr && map.hasLayer(lyr)) map.removeLayer(lyr);
    });
    Object.keys(isoLayers).forEach((k) => delete isoLayers[k]);

    const features = [...((sc.geojson && sc.geojson.features) || [])].sort(
      (a, b) => (b.properties.minutes || 0) - (a.properties.minutes || 0)
    );

    features.forEach((f) => {
      const m = Number(f.properties && f.properties.minutes);
      const style = BAND_STYLE[m] || BAND_STYLE[60];
      const lyr = L.geoJSON(f, { style, interactive: false });
      isoLayers[m] = lyr;
      if (visibleBands[m]) lyr.addTo(map);
    });

    restackIsoLayers();

    const area30 = getScenarioBandArea(sc, 30);
    const area60 = getScenarioBandArea(sc, 60);
    const p30Text = $('pill-30-text');
    const p60Text = $('pill-60-text');
    if (p30Text) p30Text.textContent = `30分 · ${area30.toFixed(0)} km²`;
    if (p60Text) p60Text.textContent = `60分 · ${area60.toFixed(0)} km²`;

    const scList = $('scenario-list');
    if (scList) {
      scList.querySelectorAll('.sc-option').forEach((el) => {
        const isActive = el.dataset.key === scKey;
        el.classList.toggle('active', isActive);
        el.setAttribute('aria-pressed', String(isActive));
      });
    }

    syncBandUI();
  }

  function buildScenarioPopover() {
    const scList = $('scenario-list');
    const entries = Object.entries(DATA.scenarios || {});
    if (scList) {
      scList.innerHTML = entries.map(([key, sc]) => {
        const a30 = getScenarioBandArea(sc, 30);
        const a60 = getScenarioBandArea(sc, 60);
        const isActive = key === currentScenarioKey;
        return `<div class="sc-option${isActive ? ' active' : ''}" data-key="${escapeHtml(key)}" role="button" tabindex="0" aria-pressed="${isActive}" title="${escapeHtml(sc.short_note || sc.label)}">
          <span class="sc-radio" aria-hidden="true"></span>
          <span class="sc-name">${escapeHtml(sc.short_label || sc.label)}</span>
          <span class="sc-area">${a30.toFixed(0)} / ${a60.toFixed(0)} km²</span>
        </div>`;
      }).join('');

      scList.querySelectorAll('.sc-option').forEach((el) => {
        el.addEventListener('click', () => renderIsochrones(el.dataset.key));
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            renderIsochrones(el.dataset.key);
          }
        });
      });
    }

    const barsWrap = $('mode-bars');
    if (barsWrap) {
      const barNames = {
        peak_all: '晚高峰·全公交',
        offpeak_all: '平峰·全公交',
        peak_subway: '仅地铁+步行',
        peak_bus: '仅公交+步行',
        peak_walk: '纯步行',
      };
      const maxA60 = Math.max(1, ...entries.map(([, sc]) => getScenarioBandArea(sc, 60)));
      barsWrap.innerHTML = entries.map(([key, sc]) => {
        const a30 = getScenarioBandArea(sc, 30);
        const a60 = getScenarioBandArea(sc, 60);
        const p30 = Math.min(100, (a30 / maxA60) * 100);
        const p60 = Math.min(100, (a60 / maxA60) * 100);
        const lbl = barNames[key] || sc.short_label || sc.label;
        return `<div class="mb-row" title="${escapeHtml(sc.label)}：30分 ${a30.toFixed(1)} km² / 60分 ${a60.toFixed(1)} km²">
          <span class="mb-lbl">${escapeHtml(lbl)}</span>
          <div class="mb-track">
            <div class="mb-60" style="width:${p60.toFixed(1)}%"></div>
            <div class="mb-30" style="width:${p30.toFixed(1)}%"></div>
          </div>
          <span class="mb-val">${a30.toFixed(0)} / ${a60.toFixed(0)}</span>
        </div>`;
      }).join('');
    }
  }

  // =========================================================================
  // Filtering Logic
  // =========================================================================
  function getFilteredRestaurants() {
    const q = searchQuery.trim().toLowerCase();
    return (DATA.restaurants || []).filter((r) => {
      if (timeBucket !== 'all' && bucketOfMinutes(r.minutes, r.bucket) !== timeBucket) return false;
      if (collectionFilter !== 'all' && r.collection !== collectionFilter) return false;
      if (cuisineFilter !== 'all' && r.cuisine !== cuisineFilter) return false;
      if (priceFilter === 'low' && r.avg_price > 100) return false;
      if (priceFilter === 'mid' && (r.avg_price < 100 || r.avg_price > 200)) return false;
      if (priceFilter === 'high' && r.avg_price < 200) return false;
      if (q) {
        const menuText = (r.menu || []).map((m) => m.name).join(' ');
        const hay = `${r.name} ${r.area} ${r.district} ${r.cuisine} ${r.badge} ${r.source_note || ''} ${r.must_order} ${menuText} ${r.highlight} ${(r.route && r.route.summary_zh) || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function getFilteredHubs() {
    const q = searchQuery.trim().toLowerCase();
    return (DATA.dining || []).filter((d) => {
      if (timeBucket !== 'all' && bucketOfMinutes(d.minutes, d.bucket) !== timeBucket) return false;
      if (q) {
        const hay = `${d.name} ${d.district} ${d.tier} ${d.vibe} ${d.specialties} ${d.price_range} ${(d.route && d.route.summary_zh) || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function getFilteredStations() {
    const q = searchQuery.trim().toLowerCase();
    return (DATA.reachable_stations || []).filter((st) => {
      if (timeBucket !== 'all' && bucketOfMinutes(st.minutes) !== timeBucket) return false;
      if (q) {
        const hay = `${st.name} ${(st.lines || []).join(' ')} ${st.mode || ''} ${st.summary || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function updateFilterBadge() {
    const badge = $('filter-badge');
    const cuisineGrp = $('filter-group-cuisine');
    const priceGrp = $('filter-group-price');
    const colBar = $('collection-bar');

    const isRest = browseMode === 'restaurants';
    if (cuisineGrp) cuisineGrp.classList.toggle('hidden', !isRest);
    if (priceGrp) priceGrp.classList.toggle('hidden', !isRest);
    if (colBar) colBar.classList.toggle('hidden', !isRest);

    let activeCount = 0;
    if (browseMode !== 'restaurants') activeCount += 1;
    if (cuisineFilter !== 'all') activeCount += 1;
    if (priceFilter !== 'all') activeCount += 1;

    if (badge) {
      if (activeCount > 0) {
        badge.textContent = String(activeCount);
        badge.classList.remove('hidden');
      } else {
        badge.textContent = '';
        badge.classList.add('hidden');
      }
    }
  }

  function resetAllFilters() {
    timeBucket = 'all';
    collectionFilter = 'all';
    cuisineFilter = 'all';
    priceFilter = 'all';
    searchQuery = '';
    const input = $('search-input');
    if (input) input.value = '';
    const colBar = $('collection-bar');
    if (colBar) {
      colBar.querySelectorAll('.col-pill').forEach((b) => b.classList.toggle('active', b.dataset.col === 'all'));
    }

    const segTime = $('seg-time');
    if (segTime) {
      segTime.querySelectorAll('.seg-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.b === 'all');
      });
    }
    const cChips = $('cuisine-chips');
    if (cChips) {
      cChips.querySelectorAll('.chip').forEach((b) => {
        b.classList.toggle('active', b.dataset.c === 'all');
      });
    }
    const pChips = $('price-chips');
    if (pChips) {
      pChips.querySelectorAll('.chip').forEach((b) => {
        b.classList.toggle('active', b.dataset.p === 'all');
      });
    }
    updateFilterBadge();
    renderAll();
  }

  // =========================================================================
  // Non-Overlapping Map Pins (Screen-Space Greedy Collision Detection)
  // =========================================================================
  function boxesCollide(a, b) {
    return !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
  }

  function makeLabeledPinIcon(shortName, minutes, dotCls, isSelected) {
    const cls = isSelected ? 'map-pin-labeled selected' : 'map-pin-labeled';
    return L.divIcon({
      className: 'clean-div-icon',
      html: `<div style="transform:translate(-50%,-50%);display:inline-block;"><div class="${cls}"><span class="dot-sm ${dotCls}"></span><span class="pin-name">${escapeHtml(shortName)}</span><span class="pin-t pin-time">${Math.round(minutes)}分</span></div></div>`,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });
  }

  function makeDotIcon(dotCls, isPrestige) {
    const size = isPrestige ? 16 : 14;
    const half = size / 2;
    const starCls = isPrestige ? ' dot-star' : '';
    return L.divIcon({
      className: 'clean-div-icon',
      html: `<div class="map-dot ${dotCls}${starCls}"></div>`,
      iconSize: [size, size],
      iconAnchor: [half, half],
    });
  }

  function renderMarkers() {
    restMarkerGroup.clearLayers();
    hubMarkerGroup.clearLayers();
    restMarkerRegistry.clear();

    const items = getFilteredRestaurants();
    const placedBoxes = [];

    // Reserve origin badge footprint so no restaurant pill overlaps it
    const origPt = map.latLngToContainerPoint([DATA.origin.lat, DATA.origin.lon]);
    placedBoxes.push({
      x1: origPt.x - 16,
      y1: origPt.y - 18,
      x2: origPt.x + 128,
      y2: origPt.y + 18,
    });

    const selectedRestId = selectedItem && selectedItem.type === 'restaurant' ? selectedItem.id : null;

    // Priority: selected/hovered first -> 必吃榜/米其林/黑珍珠 -> fastest travel time
    const prioritized = [...items].sort((a, b) => {
      const aActive = a.id === selectedRestId ? 2 : (a.id === hoveredRestId ? 1 : 0);
      const bActive = b.id === selectedRestId ? 2 : (b.id === hoveredRestId ? 1 : 0);
      if (aActive !== bActive) return bActive - aActive;

      const aPrestige = isPrestigeBadge(a.badge) ? 1 : 0;
      const bPrestige = isPrestigeBadge(b.badge) ? 1 : 0;
      if (aPrestige !== bPrestige) return bPrestige - aPrestige;

      return a.minutes - b.minutes;
    });

    const halfW = PILL_BOX_W / 2;
    const halfH = PILL_BOX_H / 2;

    prioritized.forEach((r) => {
      const [mLat, mLon] = REST_SPREAD_COORDS.get(r.id) || [r.lat, r.lon];
      const pt = map.latLngToContainerPoint([mLat, mLon]);
      const box = {
        x1: pt.x - halfW,
        y1: pt.y - halfH,
        x2: pt.x + halfW,
        y2: pt.y + halfH,
      };

      const isSelected = r.id === selectedRestId;
      const isHovered = r.id === hoveredRestId;
      const collides = placedBoxes.some((b) => boxesCollide(box, b));
      const showLabel = isSelected || isHovered || !collides;

      const shortName = shortRestName(r.name);
      const dotCls = dotTierClass(r.minutes, r.bucket);
      const prestige = isPrestigeBadge(r.badge);

      const labeledIcon = makeLabeledPinIcon(shortName, r.minutes, dotCls, isSelected || isHovered);
      const hoverPromotedIcon = makeLabeledPinIcon(shortName, r.minutes, dotCls, true);
      const dotIcon = makeDotIcon(dotCls, prestige);

      const defaultIcon = showLabel ? labeledIcon : dotIcon;
      const defaultZ = isSelected
        ? 1950
        : isHovered
          ? 1850
          : showLabel
            ? (bucketOfMinutes(r.minutes, r.bucket) === 'within_30' ? 920 : 760)
            : (bucketOfMinutes(r.minutes, r.bucket) === 'within_30' ? 480 : 380);

      if (showLabel) {
        placedBoxes.push(box);
      }

      const mk = L.marker([mLat, mLon], {
        icon: defaultIcon,
        zIndexOffset: defaultZ,
      });

      if (!showLabel) {
        mk.bindTooltip(
          `<strong>${escapeHtml(r.name)}</strong> · ${Math.round(r.minutes)}分 · ¥${r.avg_price}` +
          (r.badge ? `<br/><span style="opacity:0.75">${escapeHtml(r.badge)}</span>` : ''),
          { direction: 'top', offset: [0, -10] }
        );
      }

      mk.on('click', (ev) => {
        L.DomEvent.stopPropagation(ev);
        closeLayersPopover();
        selectRestaurant(r.id);
      });

      mk.on('mouseover', () => {
        if (!isSelected) mk.setZIndexOffset(1820);
        highlightSidebarCard(r.id, true);
      });

      mk.on('mouseout', () => {
        if (!isSelected && hoveredRestId !== r.id) mk.setZIndexOffset(defaultZ);
        highlightSidebarCard(r.id, false);
      });

      mk.addTo(restMarkerGroup);
      restMarkerRegistry.set(r.id, {
        marker: mk,
        defaultIcon,
        hoverPromotedIcon,
        defaultZ,
        isSelected,
      });
    });

    // In Hub browse mode, render non-overlapping Hub pills cleanly too
    if (browseMode === 'hubs') {
      if (!map.hasLayer(hubMarkerGroup)) hubMarkerGroup.addTo(map);
      const hubBoxes = [{
        x1: origPt.x - 16,
        y1: origPt.y - 18,
        x2: origPt.x + 128,
        y2: origPt.y + 18,
      }];
      const selHubId = selectedItem && selectedItem.type === 'hub' ? selectedItem.id : null;
      const hubs = [...getFilteredHubs()].sort((a, b) => {
        if (a.id === selHubId) return -1;
        if (b.id === selHubId) return 1;
        return a.minutes - b.minutes;
      });

      hubs.forEach((d) => {
        const pt = map.latLngToContainerPoint([d.lat, d.lon]);
        const box = { x1: pt.x - halfW, y1: pt.y - halfH, x2: pt.x + halfW, y2: pt.y + halfH };
        const isSel = d.id === selHubId;
        const collides = hubBoxes.some((b) => boxesCollide(box, b));
        const showLbl = isSel || !collides;
        if (showLbl) hubBoxes.push(box);

        const dotCls = dotTierClass(d.minutes, d.bucket);
        const icon = showLbl
          ? makeLabeledPinIcon(shortRestName(d.name), d.minutes, dotCls, isSel)
          : makeDotIcon(dotCls, false);
        const mk = L.marker([d.lat, d.lon], {
          icon,
          zIndexOffset: isSel ? 1960 : (showLbl ? 1050 : 520),
        });
        if (!showLbl) {
          mk.bindTooltip(`<strong>${escapeHtml(d.name)}</strong> · ${Math.round(d.minutes)}分`, {
            direction: 'top',
            offset: [0, -10],
          });
        }
        mk.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          closeLayersPopover();
          selectHub(d.id);
        });
        mk.addTo(hubMarkerGroup);
      });
    } else if (map.hasLayer(hubMarkerGroup)) {
      map.removeLayer(hubMarkerGroup);
    }
  }

  function elevateRestaurantMarker(restId, active) {
    const entry = restMarkerRegistry.get(restId);
    if (!entry || entry.isSelected) return;
    if (active) {
      hoveredRestId = restId;
      entry.marker.setIcon(entry.hoverPromotedIcon);
      entry.marker.setZIndexOffset(1850);
    } else {
      if (hoveredRestId === restId) hoveredRestId = null;
      entry.marker.setIcon(entry.defaultIcon);
      entry.marker.setZIndexOffset(entry.defaultZ);
    }
  }

  function highlightSidebarCard(id, active) {
    const listEl = $('card-list');
    if (!listEl) return;
    const escapedId = typeof CSS !== 'undefined' && CSS.escape
      ? CSS.escape(String(id))
      : String(id).replace(/"/g, '\\"');
    const card = listEl.querySelector(`.item-card[data-id="${escapedId}"]`);
    if (!card || card.classList.contains('active')) return;
    card.style.background = active ? 'var(--surface-subtle)' : '';
    card.style.borderColor = active ? 'var(--border)' : '';
  }

  // =========================================================================
  // Sidebar List View (Compact 3-line Progressive Disclosure Cards)
  // =========================================================================
  function renderList() {
    const listEl = $('card-list');
    const summaryEl = $('result-summary');
    if (!listEl) return;

    if (browseMode === 'restaurants') {
      const items = getFilteredRestaurants();
      const within30 = items.filter((r) => bucketOfMinutes(r.minutes, r.bucket) === 'within_30').length;
      if (summaryEl) {
        const colMeta = collectionFilter !== 'all' && DATA.collections && DATA.collections[collectionFilter];
        if (!items.length) {
          summaryEl.textContent = '暂无符合条件的餐厅';
        } else if (colMeta) {
          summaryEl.textContent = `${colMeta.label}（${items.length}家）· ${colMeta.desc}`;
        } else {
          summaryEl.textContent = `共 ${items.length} 家餐厅 · 30 分钟内 ${within30} 家 · 含宝藏小馆与驻京办`;
        }
      }

      if (!items.length) {
        listEl.innerHTML = `<div class="empty-state">
          <p style="margin:0 0 12px;">当前筛选条件下暂无餐厅</p>
          <button type="button" class="btn-soft" id="btn-reset-filters">重置全部筛选</button>
        </div>`;
        const resetBtn = $('btn-reset-filters');
        if (resetBtn) resetBtn.addEventListener('click', resetAllFilters);
        return;
      }

      listEl.innerHTML = items.map((r) => {
        const isSel = selectedItem && selectedItem.type === 'restaurant' && selectedItem.id === r.id;
        const tCls = timeTierClass(r.minutes, r.bucket);
        const dishes = (r.must_order || '').replace(/、/g, ' · ');
        const hasDeal = r.deals && r.deals.has_deal;
        const thumbHtml = r.photo
          ? `<img class="card-thumb" src="${escapeHtml(r.photo)}" alt="${escapeHtml(r.name)}" loading="lazy" onerror="this.style.display='none'" />`
          : '';
        return `<div class="item-card has-thumb${isSel ? ' active' : ''}" data-type="restaurant" data-id="${escapeHtml(r.id)}" role="button" tabindex="0">
          ${thumbHtml}
          <div class="card-main">
            <div class="card-row-1">
              <span class="card-title">${escapeHtml(r.name)}</span>
              <span class="time-pill ${tCls}">${Math.round(r.minutes)} 分</span>
            </div>
            <div class="card-row-2">${escapeHtml(r.area)} · ¥${r.avg_price}${r.badge ? ` · <span class="honor-tag">${escapeHtml(r.badge)}</span>` : ''}${hasDeal ? '<span class="deal-micro">团购</span>' : ''}</div>
            <div class="card-row-3">${escapeHtml(dishes)}</div>
          </div>
        </div>`;
      }).join('');

      listEl.querySelectorAll('.item-card').forEach((card) => {
        const id = card.dataset.id;
        card.addEventListener('click', () => selectRestaurant(id));
        card.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            selectRestaurant(id);
          }
        });
        card.addEventListener('mouseenter', () => elevateRestaurantMarker(id, true));
        card.addEventListener('mouseleave', () => elevateRestaurantMarker(id, false));
      });
      return;
    }

    if (browseMode === 'hubs') {
      const items = getFilteredHubs();
      const within30 = items.filter((d) => bucketOfMinutes(d.minutes, d.bucket) === 'within_30').length;
      if (summaryEl) {
        summaryEl.textContent = items.length
          ? `共 ${items.length} 个热门美食商圈 · 30 分钟内 ${within30} 个`
          : '暂无符合条件的商圈';
      }

      if (!items.length) {
        listEl.innerHTML = `<div class="empty-state">
          <p style="margin:0 0 12px;">当前筛选条件下暂无商圈</p>
          <button type="button" class="btn-soft" id="btn-reset-filters">重置筛选</button>
        </div>`;
        const resetBtn = $('btn-reset-filters');
        if (resetBtn) resetBtn.addEventListener('click', resetAllFilters);
        return;
      }

      listEl.innerHTML = items.map((d) => {
        const isSel = selectedItem && selectedItem.type === 'hub' && selectedItem.id === d.id;
        const tCls = timeTierClass(d.minutes, d.bucket);
        const specs = (d.specialties || '').replace(/、/g, ' · ');
        return `<div class="item-card${isSel ? ' active' : ''}" data-type="hub" data-id="${escapeHtml(d.id)}" role="button" tabindex="0">
          <div class="card-row-1">
            <span class="card-title">${escapeHtml(d.name)}</span>
            <span class="time-pill ${tCls}">${Math.round(d.minutes)} 分</span>
          </div>
          <div class="card-row-2">${escapeHtml(d.district)} · ${escapeHtml(d.price_range)}${d.tier ? ` · <span class="honor-tag">${escapeHtml(d.tier)}</span>` : ''}</div>
          <div class="card-row-3">${escapeHtml(specs)}</div>
        </div>`;
      }).join('');

      listEl.querySelectorAll('.item-card').forEach((card) => {
        const id = card.dataset.id;
        card.addEventListener('click', () => selectHub(id));
        card.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            selectHub(id);
          }
        });
      });
      return;
    }

    // Station browse mode
    const items = getFilteredStations();
    const visible = items.slice(0, 140);
    if (summaryEl) {
      summaryEl.textContent = items.length
        ? `可达地铁站 ${items.length} 座${items.length > visible.length ? `（显示最快前 ${visible.length} 座）` : ''}`
        : '暂无符合条件的地铁站';
    }

    if (!visible.length) {
      listEl.innerHTML = `<div class="empty-state">
        <p style="margin:0 0 12px;">暂无匹配地铁站</p>
        <button type="button" class="btn-soft" id="btn-reset-filters">重置筛选</button>
      </div>`;
      const resetBtn = $('btn-reset-filters');
      if (resetBtn) resetBtn.addEventListener('click', resetAllFilters);
      return;
    }

    listEl.innerHTML = visible.map((st) => {
      const isSel = selectedItem && selectedItem.type === 'station' && selectedItem.id === st.name;
      const tCls = timeTierClass(st.minutes);
      const linesTxt = (st.lines || []).map(shortLineName).join(' / ');
      return `<div class="item-card${isSel ? ' active' : ''}" data-type="station" data-id="${escapeHtml(st.name)}" role="button" tabindex="0">
        <div class="card-row-1">
          <span class="card-title">${escapeHtml(st.name)} 站</span>
          <span class="time-pill ${tCls}">${Math.round(st.minutes)} 分</span>
        </div>
        <div class="card-row-2">${escapeHtml(linesTxt || '北京地铁')}${st.mode ? ` · <span class="honor-tag">${escapeHtml(st.mode)}</span>` : ''}</div>
        <div class="card-row-3">${escapeHtml(compactRouteSummary(st.summary || ''))}</div>
      </div>`;
    }).join('');

    listEl.querySelectorAll('.item-card').forEach((card) => {
      const name = card.dataset.id;
      card.addEventListener('click', () => selectStation(name));
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectStation(name);
        }
      });
    });
  }

  function renderAll() {
    renderList();
    renderMarkers();
  }

  // =========================================================================
  // Route Drawing & Gentle Auto-Fit Bounds
  // =========================================================================
  function drawRouteOnMap(legs, destLatLon, fitView) {
    activeRouteGroup.clearLayers();
    activeRouteData = { legs: legs || [], destLatLon };

    const boundsPts = [[DATA.origin.lat, DATA.origin.lon]];
    const casingColor = isDarkTheme ? '#18181B' : '#FFFFFF';
    const walkColor = isDarkTheme ? '#CBD5E1' : '#52525B';

    (legs || []).forEach((lg) => {
      const coords = lg.coords || [];
      coords.forEach((pt) => {
        if (Array.isArray(pt) && pt.length >= 2) boundsPts.push(pt);
      });

      if (lg.mode === 'subway_transfer' && coords.length >= 1) {
        L.circleMarker(coords[0], {
          radius: 5.5,
          color: casingColor,
          weight: 2,
          fillColor: COLORS.transfer,
          fillOpacity: 1,
          interactive: false,
        }).addTo(activeRouteGroup);
        return;
      }

      if (coords.length < 2) return;

      if (lg.mode === 'walk') {
        L.polyline(coords, {
          color: casingColor,
          weight: 6,
          opacity: 0.65,
          lineCap: 'round',
          interactive: false,
        }).addTo(activeRouteGroup);
        L.polyline(coords, {
          color: walkColor,
          weight: 3.4,
          opacity: 0.88,
          dashArray: '5, 7',
          lineCap: 'round',
          interactive: false,
        }).addTo(activeRouteGroup);
      } else {
        const col = lg.color || (lg.mode === 'bus' ? COLORS.bus : COLORS.t30);
        L.polyline(coords, {
          color: casingColor,
          weight: 8.5,
          opacity: 0.92,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false,
        }).addTo(activeRouteGroup);
        L.polyline(coords, {
          color: col,
          weight: 5.0,
          opacity: 0.96,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false,
        }).addTo(activeRouteGroup);

        // Crisp boarding & alighting station rings
        [coords[0], coords[coords.length - 1]].forEach((endPt) => {
          L.circleMarker(endPt, {
            radius: 4.5,
            color: col,
            weight: 2.2,
            fillColor: '#FFFFFF',
            fillOpacity: 1,
            interactive: false,
          }).addTo(activeRouteGroup);
        });
      }
    });

    // Origin route start dot
    L.circleMarker([DATA.origin.lat, DATA.origin.lon], {
      radius: 5.5,
      color: '#FFFFFF',
      weight: 2.2,
      fillColor: COLORS.origin,
      fillOpacity: 1,
      interactive: false,
    }).addTo(activeRouteGroup);

    // Destination target dot
    if (destLatLon && destLatLon.length >= 2) {
      boundsPts.push(destLatLon);
      L.circleMarker(destLatLon, {
        radius: 8,
        color: '#FFFFFF',
        weight: 3,
        fillColor: COLORS.t60,
        fillOpacity: 1,
        interactive: false,
      }).addTo(activeRouteGroup);
    }

    if (fitView && boundsPts.length >= 2) {
      const bounds = L.latLngBounds(boundsPts);
      const drawer = $('drawer');
      const drawerVisibleDesktop = window.innerWidth > 768 && drawer && !drawer.classList.contains('collapsed');
      const padLeft = drawerVisibleDesktop ? 410 : 60;
      map.fitBounds(bounds, {
        paddingTopLeft: [padLeft, 60],
        paddingBottomRight: [60, 60],
        maxZoom: 15,
        animate: true,
        duration: 0.55,
      });
    }
  }

  function clearActiveRoute() {
    activeRouteGroup.clearLayers();
    activeRouteData = null;
  }

  // =========================================================================
  // Detail View & Vertical Transit Timeline (.timeline)
  // =========================================================================
  function buildTimelineHtml(legs, destName, totalMin) {
    const steps = [];

    (legs || []).forEach((lg) => {
      const p = parseLegDetails(lg);
      const durText = `${p.durationMin.toFixed(1)} 分钟`;

      if (p.mode === 'walk') {
        const distLabel = p.distM > 0 ? `步行 ${formatWalkDist(p.distM)}` : '步行';
        const targetTxt = p.toName ? ` 至 ${p.toName}` : '';
        steps.push(`<div class="tl-step tl-walk">
          <span class="tl-dot" aria-hidden="true"></span>
          <div class="tl-text">${escapeHtml(distLabel + targetTxt)}</div>
          <div class="tl-sub">${escapeHtml(durText)}</div>
        </div>`);
      } else if (p.mode === 'subway') {
        const badgeName = shortLineName(p.lineName) || '地铁';
        const spanTxt = (p.fromName && p.toName)
          ? `${p.fromName} → ${p.toName}`
          : compactRouteSummary(p.title);
        const subParts = [];
        if (p.nStops > 0) subParts.push(`${p.nStops} 站`);
        subParts.push(durText);
        steps.push(`<div class="tl-step tl-transit" style="--tl-color:${p.color}">
          <span class="tl-dot" aria-hidden="true"></span>
          <div class="tl-text"><span class="tl-line-pill" style="background:${p.color}">${escapeHtml(badgeName)}</span>${escapeHtml(spanTxt)}</div>
          <div class="tl-sub">${escapeHtml(subParts.join(' · '))}</div>
        </div>`);
      } else if (p.mode === 'bus') {
        const badgeName = p.lineName || '公交';
        const spanTxt = (p.fromName && p.toName) ? `${p.fromName} → ${p.toName}` : p.title;
        const subParts = [];
        if (p.nStops > 0) subParts.push(`${p.nStops} 站`);
        subParts.push(durText);
        steps.push(`<div class="tl-step tl-transit" style="--tl-color:${COLORS.bus}">
          <span class="tl-dot" aria-hidden="true"></span>
          <div class="tl-text"><span class="tl-line-pill" style="background:${COLORS.bus}">${escapeHtml(badgeName)}</span>${escapeHtml(spanTxt)}</div>
          <div class="tl-sub">${escapeHtml(subParts.join(' · '))}</div>
        </div>`);
      } else if (p.mode === 'subway_transfer') {
        const targetBadge = shortLineName(p.lineName);
        const stationTxt = p.fromName ? `（${p.fromName}）` : '';
        const badgeHtml = targetBadge
          ? ` 换乘 <span class="tl-line-pill" style="background:${p.color}">${escapeHtml(targetBadge)}</span>`
          : '';
        steps.push(`<div class="tl-step tl-walk">
          <span class="tl-dot" aria-hidden="true"></span>
          <div class="tl-text">站内换乘${escapeHtml(stationTxt)}${badgeHtml}</div>
          <div class="tl-sub">含步行与候车 · ${escapeHtml(durText)}</div>
        </div>`);
      }
    });

    // Final destination step (:last-child hides vertical connector cleanly)
    const destColor = dotTierColor(totalMin);
    steps.push(`<div class="tl-step tl-transit" style="--tl-color:${destColor}">
      <span class="tl-dot" aria-hidden="true"></span>
      <div class="tl-text">${escapeHtml(destName)}</div>
      <div class="tl-sub">预计到达 · 全程 ${totalMin.toFixed(1)} 分钟</div>
    </div>`);

    return steps.join('');
  }

  function openDetailView(config) {
    const viewList = $('view-list');
    const viewDetail = $('view-detail');
    const detailBody = $('detail-body');
    const drawer = $('drawer');
    const expandBtn = $('btn-drawer-expand');

    if (drawer && drawer.classList.contains('collapsed')) {
      drawer.classList.remove('collapsed');
      if (expandBtn) expandBtn.classList.remove('visible');
    }

    if (viewList) viewList.classList.add('hidden');
    if (viewDetail) viewDetail.classList.remove('hidden');

    if (detailBody) {
      const photoHtml = config.photo
        ? `<div class="detail-photo-wrap">
            <img class="detail-photo" src="${escapeHtml(config.photo)}" alt="${escapeHtml(config.title)}" onerror="this.parentElement.style.display='none'" />
            <div class="detail-photo-cap">
              <span>${escapeHtml(config.photoCaption || '招牌菜参考图')}</span>
              ${config.collectionLabel ? `<span class="detail-col-tag">${escapeHtml(config.collectionLabel)}</span>` : ''}
            </div>
          </div>`
        : '';

      const menuItems = config.menu || [];
      let menuOrDishesHtml = '';
      if (menuItems.length) {
        menuOrDishesHtml = `<div class="detail-section-title">招牌菜单与参考价</div>
          <div class="menu-card">${menuItems.map((m) => `<div class="menu-row">
            <div class="menu-left">
              <span class="menu-name">${escapeHtml(m.name)}</span>
              ${m.tag ? `<span class="menu-tag">${escapeHtml(m.tag)}</span>` : ''}
            </div>
            <span class="menu-price">${escapeHtml(m.price)}</span>
          </div>`).join('')}</div>`;
      } else {
        const dishes = (config.dishes || []).filter(Boolean);
        if (dishes.length) {
          menuOrDishesHtml = `<div class="detail-section-title">${escapeHtml(config.dishesLabel || '招牌必点')}</div>
            <div class="dish-pills">${dishes.map((d) => `<span class="dish-pill">${escapeHtml(d)}</span>`).join('')}</div>`;
        }
      }

      let dealsHtml = '';
      if (config.deals) {
        const dl = config.deals;
        const dealItemsHtml = (dl.items || []).map((it) => `<div class="deal-item">
          <span class="deal-title">${escapeHtml(it.title)}</span>
          <span class="deal-prices"><span class="deal-price">${escapeHtml(it.price)}</span>${it.orig ? `<span class="deal-orig">${escapeHtml(it.orig)}</span>` : ''}</span>
        </div>`).join('');
        dealsHtml = `<div class="detail-section-title">团购套餐与省钱参考</div>
          <div class="deals-card${dl.has_deal ? '' : ' no-deal'}">
            <div class="deals-summary">${escapeHtml(dl.summary || '')}</div>
            ${dealItemsHtml}
            ${dl.note ? `<div class="deal-note">${escapeHtml(dl.note)}</div>` : ''}
          </div>`;
      }

      let extLinksHtml = '';
      if (config.extQuery && config.destLatLon && config.destLatLon.length >= 2) {
        const qEnc = encodeURIComponent(config.extQuery);
        const dpUrl = `https://www.dianping.com/search/keyword/2/0_${qEnc}`;
        const amapUrl = `https://uri.amap.com/marker?position=${config.destLatLon[1].toFixed(6)},${config.destLatLon[0].toFixed(6)}&name=${qEnc}&coordinate=gaode&callnative=0`;
        const xhsUrl = `https://www.xiaohongshu.com/search_result?keyword=${qEnc}`;
        extLinksHtml = `<div class="ext-links">
          <a class="ext-btn" href="${dpUrl}" target="_blank" rel="noopener noreferrer">点评查团购</a>
          <a class="ext-btn" href="${amapUrl}" target="_blank" rel="noopener noreferrer">高德实景导航</a>
          <a class="ext-btn" href="${xhsUrl}" target="_blank" rel="noopener noreferrer">小红书看实拍</a>
        </div>`;
      }

      const noteHtml = config.note
        ? `<div class="detail-section-title">${escapeHtml(config.noteLabel || '推荐理由与贴士')}</div>
           <div class="detail-note">${escapeHtml(config.note)}</div>`
        : '';

      const tCls = timeTierClass(config.totalMin, config.bucket);

      detailBody.innerHTML = `
        ${photoHtml}
        ${config.honor ? `<div class="detail-honor">${escapeHtml(config.honor)}</div>` : ''}
        <h2 class="detail-title">${escapeHtml(config.title)}</h2>
        <div class="detail-sub">${escapeHtml(config.subtitle)}</div>
        ${config.sourceNote ? `<div class="detail-source">入选依据：${escapeHtml(config.sourceNote)}</div>` : ''}

        <div class="detail-metrics">
          <div class="dm-card">
            <div class="dm-lbl">预计耗时</div>
            <div class="dm-val ${tCls}">${Math.round(config.totalMin)} 分</div>
            ${config.timeSub ? `<div class="dm-lbl">${escapeHtml(config.timeSub)}</div>` : ''}
          </div>
          <div class="dm-card">
            <div class="dm-lbl">${escapeHtml(config.metric2Label)}</div>
            <div class="dm-val">${escapeHtml(config.metric2Val)}</div>
            ${config.metric2Sub ? `<div class="dm-lbl">${escapeHtml(config.metric2Sub)}</div>` : ''}
          </div>
          <div class="dm-card">
            <div class="dm-lbl">步行距离</div>
            <div class="dm-val">${escapeHtml(config.walkVal)}</div>
            ${config.walkSub ? `<div class="dm-lbl">${escapeHtml(config.walkSub)}</div>` : ''}
          </div>
        </div>

        ${menuOrDishesHtml}
        ${dealsHtml}
        ${extLinksHtml}
        ${noteHtml}

        <div class="detail-section-title">换乘路线 · 从 ${escapeHtml(DATA.origin.name)} 出发</div>
        <div class="timeline">${buildTimelineHtml(config.legs, config.title, config.totalMin)}</div>
      `;

      detailBody.scrollTop = 0;
    }

    drawRouteOnMap(config.legs, config.destLatLon, true);
  }

  function showListView(shouldClearRoute) {
    const viewList = $('view-list');
    const viewDetail = $('view-detail');
    if (viewDetail) viewDetail.classList.add('hidden');
    if (viewList) viewList.classList.remove('hidden');
    if (shouldClearRoute) {
      selectedItem = null;
      clearActiveRoute();
      renderAll();
    }
  }

  // =========================================================================
  // Selection Handlers (Restaurant / Hub / Station / Click-Anywhere)
  // =========================================================================
  function selectRestaurant(id) {
    const r = (DATA.restaurants || []).find((x) => x.id === id);
    if (!r) return;
    selectedItem = { type: 'restaurant', id: r.id };
    hoveredRestId = null;

    const route = r.route || {};
    const stats = deriveRouteStats(route.legs, route.walk_dist_m, route.transfer_count);
    const dishes = (r.must_order || '').split(/[、,，]/).map((s) => s.trim()).filter(Boolean);
    const offSub = r.offpeak_minutes != null
      ? `平峰 ${Math.round(r.offpeak_minutes)}分`
      : (route.mode_category || '公共交通');

    const colMeta = r.collection && DATA.collections && DATA.collections[r.collection];
    openDetailView({
      photo: r.photo,
      photoCaption: r.photo_caption,
      collectionLabel: colMeta ? colMeta.label : '',
      honor: r.badge,
      title: r.name,
      subtitle: `${r.area} · ${r.cuisine} · ${route.mode_category || '公共交通'}`,
      sourceNote: r.source_note,
      totalMin: r.minutes,
      bucket: r.bucket,
      timeSub: offSub,
      metric2Label: '人均参考',
      metric2Val: `¥${r.avg_price}`,
      metric2Sub: stats.transfers === 0 ? '无需换乘' : `换乘 ${stats.transfers} 次`,
      walkVal: formatWalkDist(stats.walkDistM),
      walkSub: stats.walkMin > 0 ? `约 ${Math.round(stats.walkMin)} 分钟` : '出站即达',
      menu: r.menu || [],
      deals: r.deals || null,
      extQuery: r.name.replace(/（.*?）/g, ''),
      dishesLabel: '招牌必点',
      dishes,
      noteLabel: '探店贴士与避坑',
      note: r.highlight,
      legs: route.legs || [],
      destLatLon: [r.lat, r.lon],
    });

    renderAll();
  }

  function selectHub(id) {
    const d = (DATA.dining || []).find((x) => x.id === id);
    if (!d) return;
    selectedItem = { type: 'hub', id: d.id };

    const route = d.route || {};
    const stats = deriveRouteStats(route.legs, route.walk_dist_m, route.transfer_count);
    const dishes = (d.specialties || '').split(/[、,，]/).map((s) => s.trim()).filter(Boolean);
    const offSub = d.offpeak_minutes != null
      ? `平峰 ${Math.round(d.offpeak_minutes)}分`
      : (route.mode_category || '公共交通');
    const noteParts = [d.vibe, d.winter_tip].filter(Boolean);

    openDetailView({
      honor: d.tier,
      title: d.name,
      subtitle: `${d.district}区 · ${route.mode_category || '公共交通'}`,
      totalMin: d.minutes,
      bucket: d.bucket,
      timeSub: offSub,
      metric2Label: '人均参考',
      metric2Val: d.price_range || '—',
      metric2Sub: stats.transfers === 0 ? '直达可达' : `换乘 ${stats.transfers} 次`,
      walkVal: formatWalkDist(stats.walkDistM),
      walkSub: stats.walkMin > 0 ? `约 ${Math.round(stats.walkMin)} 分钟` : '出站即达',
      dishesLabel: '商圈特色美食',
      dishes,
      noteLabel: '推荐理由与贴士',
      note: noteParts.join('。'),
      legs: route.legs || [],
      destLatLon: [d.lat, d.lon],
    });

    renderAll();
  }

  function selectStation(name) {
    const st = (DATA.reachable_stations || []).find((x) => x.name === name);
    if (!st) return;
    selectedItem = { type: 'station', id: st.name };

    const stats = deriveRouteStats(st.legs);
    const linesTxt = (st.lines || []).map(shortLineName).join(' / ');

    openDetailView({
      honor: st.mode || '北京地铁',
      title: `${st.name} 地铁站`,
      subtitle: linesTxt || '北京轨道交通',
      totalMin: st.minutes,
      timeSub: st.minutes <= 30 ? '30分内速达' : '60分内可达',
      metric2Label: '换乘次数',
      metric2Val: stats.transfers === 0 ? '直达' : `${stats.transfers} 次`,
      metric2Sub: `${(st.lines || []).length || 1} 条线路`,
      walkVal: formatWalkDist(stats.walkDistM),
      walkSub: stats.walkMin > 0 ? `约 ${Math.round(stats.walkMin)} 分钟` : '步行极短',
      dishes: [],
      noteLabel: '路线摘要',
      note: compactRouteSummary(st.summary || ''),
      legs: st.legs || [],
      destLatLon: [st.lat, st.lon],
    });

    renderAll();
  }

  // Click-anywhere multimodal routing (live server OR exact client-side anchor lookup)
  const ALL_ANCHORS = [
    ...(DATA.reachable_stations || []).map((s) => ({ ...s, kind: 'subway' })),
    ...(DATA.bus_anchors || []).map((b) => ({ ...b, kind: 'bus' })),
  ];

  async function routeToCoordinate(lat, lng, customTitle, customSubtitle) {
    selectedItem = { type: 'custom', id: null };
    const title = customTitle || '地图选定位置';
    const coordLabel = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;

    if (DATA.live_server) {
      try {
        const resp = await fetch(`/api/route?lat=${lat.toFixed(6)}&lon=${lng.toFixed(6)}&crs=gcj02`);
        if (resp.ok) {
          const r = await resp.json();
          if (r && r.reachable) {
            const stats = deriveRouteStats(r.legs, r.walk_dist_m, r.transfer_count);
            openDetailView({
              honor: r.mode_category || '实时算路',
              title,
              subtitle: customSubtitle || `GCJ-02 坐标 ${coordLabel}`,
              totalMin: r.total_min,
              timeSub: r.total_min <= 30 ? '半小时内可达' : (r.total_min <= 60 ? '1 小时内可达' : '超过 1 小时'),
              metric2Label: '换乘次数',
              metric2Val: stats.transfers === 0 ? '直达' : `${stats.transfers} 次`,
              metric2Sub: r.mode_category || '公共交通',
              walkVal: formatWalkDist(stats.walkDistM),
              walkSub: stats.walkMin > 0 ? `约 ${Math.round(stats.walkMin)} 分钟` : '直达附近',
              dishes: [],
              noteLabel: '路线摘要',
              note: compactRouteSummary(r.summary_zh || ''),
              legs: r.legs || [],
              destLatLon: [lat, lng],
            });
            renderMarkers();
            return;
          }
        }
      } catch (_) {
        // Gracefully fall back to client-side anchor routing
      }
    }

    const walkSpeed = Number(DATA.walk_speed_mps) || 1.25;
    const walkDetour = Number(DATA.walk_detour) || 1.25;
    const vEff = (walkSpeed * 60) / walkDetour;

    const directDist = haversineM(DATA.origin.lat, DATA.origin.lon, lat, lng);
    let bestT = directDist / vEff;
    let bestAnchor = null;
    let bestWalkM = directDist * walkDetour;
    let bestWalkMin = bestT;

    for (let i = 0; i < ALL_ANCHORS.length; i += 1) {
      const anc = ALL_ANCHORS[i];
      if (anc.minutes >= bestT) continue;
      const d = haversineM(anc.lat, anc.lon, lat, lng);
      if (d > 3800) continue;
      const wMin = d / vEff;
      const tot = anc.minutes + wMin;
      if (tot < bestT) {
        bestT = tot;
        bestAnchor = anc;
        bestWalkM = d * walkDetour;
        bestWalkMin = wMin;
      }
    }

    let legs = [];
    let modeCat = '纯步行';
    let summary = `直接步行约 ${Math.round(bestWalkM)}m`;

    if (!bestAnchor) {
      legs = [{
        mode: 'walk',
        title: `步行约 ${Math.round(bestWalkM)}m（${bestT.toFixed(1)}分）直达`,
        duration_min: Number(bestT.toFixed(1)),
        distance_m: Math.round(bestWalkM),
        to_name: title,
        color: '#64748B',
        coords: [[DATA.origin.lat, DATA.origin.lon], [lat, lng]],
      }];
    } else {
      legs = [...(bestAnchor.legs || [])];
      modeCat = bestAnchor.mode || '公共交通';
      summary = bestAnchor.summary || '';
      if (bestWalkM >= 25) {
        legs.push({
          mode: 'walk',
          title: `出站步行约 ${Math.round(bestWalkM)}m（${bestWalkMin.toFixed(1)}分）到达${title}`,
          duration_min: Number(bestWalkMin.toFixed(1)),
          distance_m: Math.round(bestWalkM),
          to_name: title,
          color: '#64748B',
          coords: [[bestAnchor.lat, bestAnchor.lon], [lat, lng]],
        });
      }
    }

    const stats = deriveRouteStats(legs);
    openDetailView({
      honor: modeCat,
      title,
      subtitle: customSubtitle || `坐标 ${coordLabel}`,
      totalMin: bestT,
      timeSub: bestT <= 30 ? '30分内可达' : (bestT <= 60 ? '60分内可达' : '超过60分'),
      metric2Label: '换乘次数',
      metric2Val: stats.transfers === 0 ? '直达' : `${stats.transfers} 次`,
      metric2Sub: modeCat,
      walkVal: formatWalkDist(stats.walkDistM),
      walkSub: stats.walkMin > 0 ? `约 ${Math.round(stats.walkMin)} 分钟` : '步行极短',
      dishes: [],
      noteLabel: '路线摘要',
      note: compactRouteSummary(summary) + (bestAnchor && bestWalkM >= 25 ? `，下车后再步行约 ${formatWalkDist(bestWalkM)}` : ''),
      legs,
      destLatLon: [lat, lng],
    });

    renderMarkers();
  }

  // =========================================================================
  // UI Event Wiring
  // =========================================================================
  function closeLayersPopover() {
    const pop = $('layers-popover');
    const btn = $('btn-layers');
    if (pop && !pop.classList.contains('hidden')) {
      pop.classList.add('hidden');
    }
    if (btn) {
      btn.classList.remove('active-btn');
      btn.setAttribute('aria-expanded', 'false');
    }
  }

  function toggleLayersPopover() {
    const pop = $('layers-popover');
    const btn = $('btn-layers');
    if (!pop || !btn) return;
    const willOpen = pop.classList.contains('hidden');
    pop.classList.toggle('hidden', !willOpen);
    btn.classList.toggle('active-btn', willOpen);
    btn.setAttribute('aria-expanded', String(willOpen));
  }

  function syncThemeUI() {
    document.body.classList.toggle('theme-dark', isDarkTheme);
    document.body.classList.toggle('theme-light', !isDarkTheme);
    const themeBtn = $('btn-theme');
    if (themeBtn) {
      themeBtn.textContent = isDarkTheme ? '浅色' : '深色';
    }
  }

  function wireControls() {
    // 1. Drawer collapse / expand
    const drawer = $('drawer');
    const btnCollapse = $('btn-drawer-collapse');
    const btnExpand = $('btn-drawer-expand');
    if (btnCollapse && drawer) {
      btnCollapse.addEventListener('click', () => {
        drawer.classList.add('collapsed');
        if (btnExpand) btnExpand.classList.add('visible');
      });
    }
    if (btnExpand && drawer) {
      btnExpand.addEventListener('click', () => {
        drawer.classList.remove('collapsed');
        btnExpand.classList.remove('visible');
      });
    }

    // 2. Detail view Back & Clear Route
    const btnBack = $('btn-back');
    if (btnBack) {
      btnBack.addEventListener('click', () => showListView(false));
    }
    const btnClearRoute = $('btn-clear-route');
    if (btnClearRoute) {
      btnClearRoute.addEventListener('click', () => showListView(true));
    }

    // 3. Search input
    const searchInput = $('search-input');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value;
        renderAll();
      });
    }

    // 4. Filter tray toggle
    const btnFilterToggle = $('btn-filter-toggle');
    const filterTray = $('filter-tray');
    if (btnFilterToggle && filterTray) {
      btnFilterToggle.addEventListener('click', () => {
        const willOpen = filterTray.classList.contains('hidden');
        filterTray.classList.toggle('hidden', !willOpen);
        btnFilterToggle.classList.toggle('active', willOpen);
        btnFilterToggle.setAttribute('aria-expanded', String(willOpen));
      });
    }

    // 5. Time bucket segmented control
    const segTime = $('seg-time');
    if (segTime) {
      segTime.querySelectorAll('.seg-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          segTime.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          timeBucket = btn.dataset.b || 'all';
          renderAll();
        });
      });
    }

    // 5b. Collection category strip (宝藏小馆 / 驻京办神店 / 老北京烟火 / 大融城新店 / 异国夜宵 / 顶配犒劳)
    const colBar = $('collection-bar');
    if (colBar) {
      colBar.querySelectorAll('.col-pill').forEach((btn) => {
        btn.addEventListener('click', () => {
          colBar.querySelectorAll('.col-pill').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          collectionFilter = btn.dataset.col || 'all';
          renderAll();
        });
      });
    }

    // 6. Browse mode chips (restaurants / hubs / stations)
    const browseSeg = $('browse-mode-seg');
    if (browseSeg) {
      browseSeg.querySelectorAll('.chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          browseSeg.querySelectorAll('.chip').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          browseMode = btn.dataset.m || 'restaurants';
          if (searchInput && SEARCH_PLACEHOLDERS[browseMode]) {
            searchInput.placeholder = SEARCH_PLACEHOLDERS[browseMode];
          }
          updateFilterBadge();
          renderAll();
        });
      });
    }

    // 7. Cuisine chips
    const cuisineChips = $('cuisine-chips');
    if (cuisineChips) {
      cuisineChips.querySelectorAll('.chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          cuisineChips.querySelectorAll('.chip').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          cuisineFilter = btn.dataset.c || 'all';
          updateFilterBadge();
          renderAll();
        });
      });
    }

    // 8. Price chips
    const priceChips = $('price-chips');
    if (priceChips) {
      priceChips.querySelectorAll('.chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          priceChips.querySelectorAll('.chip').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          priceFilter = btn.dataset.p || 'all';
          updateFilterBadge();
          renderAll();
        });
      });
    }

    // 9. Lucky random restaurant picker
    const btnLucky = $('btn-lucky');
    if (btnLucky) {
      btnLucky.addEventListener('click', () => {
        const items = getFilteredRestaurants();
        if (!items.length) return;
        let pool = items;
        if (items.length > 1 && lastLuckyId) {
          pool = items.filter((r) => r.id !== lastLuckyId);
        }
        const pick = pool[Math.floor(Math.random() * pool.length)];
        lastLuckyId = pick.id;
        selectRestaurant(pick.id);
      });
    }

    // 10. Top toolbar 30m / 60m quick pills
    const pill30 = $('pill-30');
    if (pill30) {
      pill30.addEventListener('click', () => setBandVisible(30, !visibleBands[30]));
    }
    const pill60 = $('pill-60');
    if (pill60) {
      pill60.addEventListener('click', () => setBandVisible(60, !visibleBands[60]));
    }

    // 11. Isochrone band checkboxes inside popover
    [15, 30, 45, 60].forEach((m) => {
      const chk = $('chk-b' + m);
      if (chk) {
        chk.addEventListener('change', (e) => setBandVisible(m, e.target.checked));
      }
    });

    // 12. Map layer checkboxes inside popover
    const layerCheckboxes = [
      ['chk-rests', restMarkerGroup],
      ['chk-sub-lines', subwayLineGroup],
      ['chk-sub-st', subwayStationGroup],
      ['chk-osm-rests', osmRestGroup],
      ['chk-malls', mallGroup],
      ['chk-rings', distanceRingGroup],
    ];
    layerCheckboxes.forEach(([id, group]) => {
      const chk = $(id);
      if (!chk) return;
      chk.addEventListener('change', (e) => {
        if (e.target.checked) {
          if (!map.hasLayer(group)) group.addTo(map);
        } else if (map.hasLayer(group)) {
          map.removeLayer(group);
        }
      });
    });

    // 13. Layers popover toggle & click-outside dismiss
    const btnLayers = $('btn-layers');
    const layersPop = $('layers-popover');
    if (btnLayers) {
      btnLayers.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleLayersPopover();
      });
    }
    document.addEventListener('click', (e) => {
      if (!layersPop || layersPop.classList.contains('hidden')) return;
      if (layersPop.contains(e.target)) return;
      if (btnLayers && btnLayers.contains(e.target)) return;
      closeLayersPopover();
    });

    // 14. Basemap segmented control
    const bmSeg = $('basemap-seg');
    if (bmSeg) {
      bmSeg.querySelectorAll('button').forEach((btn) => {
        btn.addEventListener('click', () => {
          const val = btn.dataset.bm || btn.dataset.base || btn.dataset.val;
          if (val) setBasemap(val);
        });
      });
    }

    // 15. Theme toggle (#btn-theme) — auto-syncs Amap light/dark tiles
    const btnTheme = $('btn-theme');
    if (btnTheme) {
      btnTheme.addEventListener('click', () => {
        isDarkTheme = !isDarkTheme;
        syncThemeUI();
        if (currentBasemap === 'light' && isDarkTheme) {
          setBasemap('dark');
        } else if (currentBasemap === 'dark' && !isDarkTheme) {
          setBasemap('light');
        } else {
          updateOfflineRoadStyle();
        }
        if (activeRouteData) {
          drawRouteOnMap(activeRouteData.legs, activeRouteData.destLatLon, false);
        }
      });
    }

    // 16. Export GeoJSON (WGS-84)
    const btnDl = $('btn-dl-geojson');
    if (btnDl) {
      btnDl.addEventListener('click', () => {
        const sc = DATA.scenarios && DATA.scenarios[currentScenarioKey];
        if (!sc) return;
        const payload = sc.geojson_wgs84 || sc.geojson;
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/geo+json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `beijing_isochrone_${currentScenarioKey}_wgs84.geojson`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      });
    }

    // 17. Click-anywhere map routing
    map.on('click', (e) => {
      const pop = $('layers-popover');
      if (pop && !pop.classList.contains('hidden')) {
        closeLayersPopover();
        return;
      }
      routeToCoordinate(e.latlng.lat, e.latlng.lng);
    });

    // 18. Re-run screen-space collision detection on zoom change
    map.on('zoomend', () => {
      renderMarkers();
    });

    // 19. Keyboard shortcuts: Escape (close popover or exit detail view), / (focus search)
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const pop = $('layers-popover');
        if (pop && !pop.classList.contains('hidden')) {
          closeLayersPopover();
          return;
        }
        const detail = $('view-detail');
        if (detail && !detail.classList.contains('hidden')) {
          showListView(false);
        }
        return;
      }

      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const active = document.activeElement;
        const isTyping = active && (
          active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable
        );
        if (!isTyping && searchInput) {
          e.preventDefault();
          if (drawer && drawer.classList.contains('collapsed')) {
            drawer.classList.remove('collapsed');
            if (btnExpand) btnExpand.classList.remove('visible');
          }
          const detail = $('view-detail');
          if (detail && !detail.classList.contains('hidden')) {
            showListView(false);
          }
          searchInput.focus();
          searchInput.select();
        }
      }
    });
  }

  // =========================================================================
  // Bootstrap
  // =========================================================================
  syncThemeUI();
  setBasemap(isDarkTheme ? 'dark' : 'light');
  syncInitialOverlays();
  buildScenarioPopover();
  renderIsochrones(currentScenarioKey);
  updateFilterBadge();
  wireControls();
  renderAll();
})();
