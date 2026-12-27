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
    15: { color: '#059669', weight: 2.2, fillColor: '#059669', fillOpacity: 0.16, opacity: 0.88 },
    30: { color: '#0D9488', weight: 2.6, fillColor: '#0D9488', fillOpacity: 0.21, opacity: 0.94 },
    45: { color: '#D97706', weight: 2.0, fillColor: '#D97706', fillOpacity: 0.09, opacity: 0.82, dashArray: '6, 5' },
    60: { color: '#D97757', weight: 2.4, fillColor: '#D97757', fillOpacity: 0.13, opacity: 0.90 },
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
  const PICKS_STORAGE_KEY = 'pku_eat_my_picks_v1';

  const BEIJING_DISTRICTS = [
    '海淀', '朝阳', '西城', '东城', '丰台', '石景山', '通州', '昌平',
    '大兴', '顺义', '房山', '门头沟', '怀柔', '平谷', '密云', '延庆',
  ];

  const CUISINE_KEYWORDS = [
    ['铜锅涮肉/羊蝎子', ['涮肉', '铜锅', '羊蝎子', '羊肉', '清真', '涮锅']],
    ['北京烤鸭/京菜', ['烤鸭', '京菜', '老北京', '炸酱面', '卤煮', '爆肚', '门钉肉饼', '驴肉火烧', '炙子', '京味']],
    ['地方菜/川湘鄂', ['川菜', '湘菜', '湖北', '藕汤', '贵州', '酸汤', '螺蛳粉', '小龙虾', '江湖菜', '冒菜', '串串', '粉面', '面馆', '米线']],
    ['新疆/云南/西北菜', ['新疆', '云南', '西北', '西藏', '藏餐', '大盘鸡', '手抓', '烤包子', '拉面', '肉夹馍', '青海', '甘肃', '内蒙']],
    ['烤肉/烧烤', ['烤肉', '烧烤', '烤串', '烤鱼', '炭火', '烤羊']],
    ['火锅/海鲜锅', ['火锅', '麻辣烫', '潮汕牛肉', '打边炉', '海鲜锅', '寿喜烧']],
    ['韩餐/日料/东南亚', ['韩', '烤五花', '部队锅', '日料', '寿司', '居酒屋', '烧鸟', '泰', '越南', '东南亚', '冬阴功', '咖喱']],
    ['江浙/粤菜/西餐', ['粤菜', '茶餐厅', '早茶', '顺德', '潮汕', '江浙', '本帮', '杭帮', '宁波', '淮扬', '西餐', '牛排', '披萨', '汉堡', 'bistro', '咖啡', '烘焙', '意面']],
  ];

  const ALL_ANCHORS = [
    ...(DATA.reachable_stations || []).map((s) => ({ ...s, kind: 'subway' })),
    ...(DATA.bus_anchors || []).map((b) => ({ ...b, kind: 'bus' })),
  ];

  // =========================================================================
  // Application State
  // =========================================================================
  const visibleBands = { 15: false, 30: true, 45: false, 60: true };

  let currentScenarioKey = DATA.primary_key && DATA.scenarios && DATA.scenarios[DATA.primary_key]
    ? DATA.primary_key
    : Object.keys(DATA.scenarios || {})[0];

  let browseMode = 'restaurants'; // 'restaurants' | 'hubs' | 'stations'
  let timeBucket = 'all';         // 'all' | 'within_30' | 'within_60'
  let collectionFilter = 'all';   // 'all' | 'my_picks' | 'hidden_gem' | 'liaison' | 'old_beijing' | 'new_mall' | 'global_spicy' | 'splurge'
  let cuisineFilter = 'all';
  let priceFilter = 'all';
  let searchQuery = '';

  let selectedItem = null; // { type: 'restaurant'|'hub'|'station'|'custom', id: string|null }
  let hoveredRestId = null;
  let lastLuckyId = null;
  let currentBasemap = 'light'; // 'light' | 'dark' | 'sat' | 'offline'
  let isDarkTheme = document.body.classList.contains('theme-dark');
  let activeRouteData = null; // cached for crisp re-styling on theme toggle
  let mapPickMode = false;
  let pendingFileText = null;
  let pendingFileName = '';
  let pendingFileRecords = [];
  let pendingPasteRecords = [];
  let toastTimer = null;

  // Marker registry for instant 0ms hover promotion from sidebar cards
  const restMarkerRegistry = new Map();
  const customRouteCache = new Map();

  function loadUserPicks() {
    const empty = { starredIds: [], hiddenBakedIds: [], customItems: [], bakedEdits: {} };
    try {
      const raw = window.localStorage.getItem(PICKS_STORAGE_KEY);
      if (!raw) return empty;
      const parsed = JSON.parse(raw);
      return {
        starredIds: Array.isArray(parsed.starredIds) ? parsed.starredIds : [],
        hiddenBakedIds: Array.isArray(parsed.hiddenBakedIds) ? parsed.hiddenBakedIds : [],
        customItems: Array.isArray(parsed.customItems) ? parsed.customItems : [],
        bakedEdits: parsed.bakedEdits && typeof parsed.bakedEdits === 'object' ? parsed.bakedEdits : {},
      };
    } catch (_) {
      return empty;
    }
  }

  let userPicks = loadUserPicks();

  function saveUserPicks() {
    try {
      window.localStorage.setItem(PICKS_STORAGE_KEY, JSON.stringify(userPicks));
    } catch (_) {
      // Ignore storage quota or private-mode failures gracefully
    }
  }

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

  function showToast(message) {
    const el = $('toast');
    if (!el) return;
    el.textContent = message;
    el.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, 2800);
  }

  // WGS-84 -> GCJ-02 transform for importing GeoJSON / GPS KML coordinates accurately onto Amap
  function wgs84ToGcj02(lat, lon) {
    if (lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271) return [lat, lon];
    const pi = Math.PI;
    const a = 6378245.0;
    const ee = 0.00669342162296594323;
    const x = lon - 105.0;
    const y = lat - 35.0;
    let dLat = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    dLat += (20.0 * Math.sin(6.0 * x * pi) + 20.0 * Math.sin(2.0 * x * pi)) * 2.0 / 3.0;
    dLat += (20.0 * Math.sin(y * pi) + 40.0 * Math.sin(y / 3.0 * pi)) * 2.0 / 3.0;
    dLat += (160.0 * Math.sin(y / 12.0 * pi) + 320.0 * Math.sin(y * pi / 30.0)) * 2.0 / 3.0;
    let dLon = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    dLon += (20.0 * Math.sin(6.0 * x * pi) + 20.0 * Math.sin(2.0 * x * pi)) * 2.0 / 3.0;
    dLon += (20.0 * Math.sin(x * pi) + 40.0 * Math.sin(x / 3.0 * pi)) * 2.0 / 3.0;
    dLon += (150.0 * Math.sin(x / 12.0 * pi) + 300.0 * Math.sin(x / 30.0 * pi)) * 2.0 / 3.0;
    const radLat = (lat / 180.0) * pi;
    let magic = Math.sin(radLat);
    magic = 1 - ee * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / (((a * (1 - ee)) / (magic * sqrtMagic)) * pi);
    dLon = (dLon * 180.0) / ((a / sqrtMagic) * Math.cos(radLat) * pi);
    return [lat + dLat, lon + dLon];
  }

  function isValidChinaCoord(lat, lon) {
    return Number.isFinite(lat) && Number.isFinite(lon) && lat >= 3 && lat <= 55 && lon >= 72 && lon <= 138;
  }

  function isInBeijing(lat, lon) {
    return lat >= 39.4 && lat <= 41.1 && lon >= 115.4 && lon <= 117.55;
  }

  function parseCoordPair(val) {
    if (val == null || val === '') return null;
    let a;
    let b;
    if (Array.isArray(val) && val.length >= 2) {
      a = Number(val[0]);
      b = Number(val[1]);
    } else if (typeof val === 'string') {
      const parts = val.trim().split(/[,，;\s]+/).filter(Boolean);
      if (parts.length < 2) return null;
      a = Number(parts[0]);
      b = Number(parts[1]);
    } else {
      return null;
    }
    if (isValidChinaCoord(b, a)) return [b, a];
    if (isValidChinaCoord(a, b)) return [a, b];
    return null;
  }

  function inferDistrictFromText(text) {
    const s = String(text || '');
    for (let i = 0; i < BEIJING_DISTRICTS.length; i += 1) {
      if (s.includes(BEIJING_DISTRICTS[i])) return BEIJING_DISTRICTS[i];
    }
    return '';
  }

  function inferCuisineFromText(name, extra) {
    const hay = `${name || ''} ${extra || ''}`.toLowerCase();
    for (let i = 0; i < CUISINE_KEYWORDS.length; i += 1) {
      const [cuisine, kws] = CUISINE_KEYWORDS[i];
      if (kws.some((kw) => hay.includes(kw.toLowerCase()))) return cuisine;
    }
    return '自选风味';
  }

  function makePickId(name, lat, lon, amapPoiId) {
    const seed = amapPoiId ? `poi:${amapPoiId}` : `loc:${name}:${lat.toFixed(4)}:${lon.toFixed(4)}`;
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i += 1) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return 'my_' + (hash >>> 0).toString(16).padStart(8, '0');
  }

  function computeClientRoute(lat, lng, targetName) {
    const walkSpeed = Number(DATA.walk_speed_mps) || 1.2;
    const walkDetour = Number(DATA.walk_detour) || 1.26;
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
        to_name: targetName || '目的地',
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
          title: `出站步行约 ${Math.round(bestWalkM)}m（${bestWalkMin.toFixed(1)}分）到达${targetName || '目的地'}`,
          duration_min: Number(bestWalkMin.toFixed(1)),
          distance_m: Math.round(bestWalkM),
          to_name: targetName || '目的地',
          color: '#64748B',
          coords: [[bestAnchor.lat, bestAnchor.lon], [lat, lng]],
        });
      }
    }

    const totalMin = Number(bestT.toFixed(1));
    const stats = deriveRouteStats(legs);
    return {
      total_min: totalMin,
      bucket: bucketOfMinutes(totalMin),
      mode_category: modeCat,
      walk_min: Number(stats.walkMin.toFixed(1)),
      walk_dist_m: Math.round(stats.walkDistM),
      transfer_count: stats.transfers,
      summary_zh: summary,
      legs,
      bestAnchor,
      bestWalkM,
    };
  }

  function normalizeClientPick(raw, defaultCrs, defaultFolder) {
    if (!raw || typeof raw !== 'object') return null;
    const nameKeys = ['name', 'custom_name', 'common_name', 'title', 'poi_name', 'poiName', '名称', '店名', '标题', '地点'];
    let name = '';
    for (let i = 0; i < nameKeys.length; i += 1) {
      const v = raw[nameKeys[i]];
      if (v != null && String(v).trim()) {
        name = String(v).trim();
        break;
      }
    }
    if (!name) return null;

    let coord = null;
    if (raw.geometry && typeof raw.geometry === 'object') {
      const gpt = raw.geometry.point;
      if (gpt && typeof gpt === 'object' && gpt.lat != null && (gpt.lng != null || gpt.lon != null)) {
        const gLatV = Number(gpt.lat);
        const gLonV = Number(gpt.lng != null ? gpt.lng : gpt.lon);
        if (isValidChinaCoord(gLatV, gLonV)) coord = [gLatV, gLonV];
      } else if (raw.geometry.coordinates != null) {
        coord = parseCoordPair(raw.geometry.coordinates);
      }
    }
    if (!coord) {
      const locKeys = ['location', 'lnglat', 'coord', 'coords', 'point', 'position', '经纬度', '坐标'];
      for (let i = 0; i < locKeys.length; i += 1) {
        if (raw[locKeys[i]] != null && raw[locKeys[i]] !== '') {
          coord = parseCoordPair(raw[locKeys[i]]);
          if (coord) break;
        }
      }
    }
    if (!coord) {
      const latKeys = ['lat', 'latitude', 'pointy', 'y', 'gcj_lat', '纬度'];
      const lonKeys = ['lon', 'lng', 'longitude', 'pointx', 'x', 'gcj_lon', '经度'];
      let rLat = null;
      let rLon = null;
      for (let i = 0; i < latKeys.length; i += 1) {
        if (raw[latKeys[i]] != null && raw[latKeys[i]] !== '') { rLat = Number(raw[latKeys[i]]); break; }
      }
      for (let i = 0; i < lonKeys.length; i += 1) {
        if (raw[lonKeys[i]] != null && raw[lonKeys[i]] !== '') { rLon = Number(raw[lonKeys[i]]); break; }
      }
      if (rLat != null && rLon != null) {
        if (isValidChinaCoord(rLat, rLon)) coord = [rLat, rLon];
        else if (isValidChinaCoord(rLon, rLat)) coord = [rLon, rLat];
      }
    }
    if (!coord) return null;

    const crs = String(raw.crs || raw['坐标系'] || defaultCrs || 'gcj02').trim().toLowerCase();
    const [gLat, gLon] = (crs === 'wgs84' || crs === 'wgs-84' || crs === 'gps')
      ? wgs84ToGcj02(coord[0], coord[1])
      : coord;

    const pickStr = (keys, fallback = '') => {
      for (let i = 0; i < keys.length; i += 1) {
        const v = raw[keys[i]];
        if (v != null && String(v).trim()) return String(v).trim();
      }
      return fallback;
    };

    const address = pickStr(['address', 'custom_address', 'addr', 'formatted_address', '地址', '详细地址', '位置']);
    let folder = pickStr(['folder', 'folder_name', 'group', 'tag', '收藏夹', '分组', '标签'], defaultFolder || '');
    if (!folder && Array.isArray(raw.tags)) {
      const cleanTags = raw.tags.map((t) => String(t || '').trim()).filter(Boolean);
      if (cleanTags.length) folder = cleanTags.slice(0, 2).join(' / ');
    }
    let amapPoiId = pickStr(['amap_poi_id', 'poiid', 'poi_id', 'poiId', 'amap_id']);
    if (!amapPoiId && /^B[0-9A-Z]{8,}$/.test(String(raw.id || '').trim())) {
      amapPoiId = String(raw.id).trim();
    }
    const district = pickStr(['district', 'adname', '区', '行政区']).replace(/区$/, '') || inferDistrictFromText(`${address} ${name}`);
    const area = pickStr(['area', 'business_area', '商圈']) || (district ? `${district}区` : (address ? address.slice(0, 18) : (folder || '高德收藏')));
    const cuisine = pickStr(['cuisine', '菜系']) || inferCuisineFromText(name, `${raw.type || ''} ${raw.category || ''} ${folder} ${raw.must_order || ''}`);
    let highlight = pickStr(['highlight', 'note', 'comment', 'remark', 'memo', 'description', '备注', '推荐理由']);
    if (!highlight && address) highlight = `地址：${address}`;
    else if (highlight && address && !highlight.includes(address)) highlight = `${highlight}（地址：${address}）`;
    const mustOrder = pickStr(['must_order', 'dishes', '招牌菜', '必点']);
    const priceRaw = pickStr(['avg_price', 'cost', 'price', '人均', '消费']);
    const priceMatch = priceRaw.match(/\d+/);
    const avgPrice = priceMatch ? parseInt(priceMatch[0], 10) : 0;
    const badge = pickStr(['badge']) || folder || '高德收藏';
    const sourceNote = pickStr(['source_note']) || (folder ? `高德收藏夹 · ${folder}` : '来自我的精选 / 高德收藏');
    const id = (String(raw.id || '').startsWith('my_') || String(raw.id || '').startsWith('tasted_'))
      ? String(raw.id)
      : makePickId(name, gLat, gLon, amapPoiId);

    return {
      id,
      name,
      lat: Number(gLat.toFixed(6)),
      lon: Number(gLon.toFixed(6)),
      crs: 'gcj02',
      area,
      district: district || '北京',
      cuisine,
      badge,
      avg_price: avgPrice,
      must_order: mustOrder,
      highlight,
      address,
      folder,
      amap_poi_id: amapPoiId,
      source_note: sourceNote,
      collection: 'my_picks',
      is_user_pick: true,
    };
  }

  function parseJsonImport(data, defaultCrs) {
    const out = [];
    const rootCrs = (data && typeof data === 'object' && String(data.format || '').toLowerCase() === 'mapbridge')
      ? 'wgs84'
      : defaultCrs;
    const visit = (node, curFolder, curCrs) => {
      if (Array.isArray(node)) {
        node.forEach((it) => visit(it, curFolder, curCrs));
        return;
      }
      if (!node || typeof node !== 'object') return;
      if (node.kind && !['poi', 'place', 'point', 'marker'].includes(String(node.kind).toLowerCase())) return;
      if (node.type === 'FeatureCollection' && Array.isArray(node.features)) {
        const gjCrs = node.crs || (curCrs === 'auto' ? 'wgs84' : curCrs);
        node.features.forEach((feat) => {
          if (!feat || typeof feat !== 'object') return;
          const props = { ...(feat.properties || {}) };
          if (feat.geometry && feat.geometry.type === 'Point' && Array.isArray(feat.geometry.coordinates)) {
            if (!props.location) props.location = feat.geometry.coordinates;
          }
          const rec = normalizeClientPick(props, gjCrs, curFolder);
          if (rec) out.push(rec);
        });
        return;
      }

      let nextFolder = curFolder;
      ['folder_name', 'folderName', 'groupName', 'group_name'].forEach((fk) => {
        if (typeof node[fk] === 'string' && node[fk].trim()) nextFolder = node[fk].trim();
      });
      if (typeof node.name === 'string' && ['items', 'pois', 'list', 'places'].some((k) => Array.isArray(node[k]))) {
        nextFolder = node.name.trim();
      }

      const cKeys = ['items', 'pois', 'list', 'favorites', 'bookmarks', 'places', 'folders', 'groups', 'records', 'results'];
      let hasContainer = false;
      cKeys.forEach((ck) => {
        if (Array.isArray(node[ck])) {
          hasContainer = true;
          visit(node[ck], nextFolder, curCrs);
        }
      });
      if (node.data && typeof node.data === 'object') {
        hasContainer = true;
        visit(node.data, nextFolder, curCrs);
      }
      if (hasContainer) return;

      const rec = normalizeClientPick(node, curCrs === 'auto' ? 'gcj02' : curCrs, nextFolder);
      if (rec) out.push(rec);
    };
    visit(data, '', rootCrs);
    return out;
  }

  function parseCsvRow(line, sep) {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') { cur += '"'; i += 1; }
        else inQuotes = !inQuotes;
      } else if (ch === sep && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  }

  function parseCsvImport(text, defaultCrs) {
    const cleaned = String(text || '').replace(/^\uFEFF/, '').trim();
    const lines = cleaned.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return [];
    const sep = lines[0].includes('\t') && !lines[0].includes(',') ? '\t' : ',';
    const headers = parseCsvRow(lines[0], sep);
    const crsEff = defaultCrs === 'auto' ? 'gcj02' : defaultCrs;
    const out = [];
    for (let i = 1; i < lines.length; i += 1) {
      const cols = parseCsvRow(lines[i], sep);
      const row = {};
      headers.forEach((h, idx) => {
        if (h) row[h] = cols[idx] || '';
      });
      const rec = normalizeClientPick(row, crsEff, '');
      if (rec) out.push(rec);
    }
    return out;
  }

  function parseKmlImport(text, defaultCrs) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(text, 'text/xml');
    if (doc.querySelector('parsererror')) return [];
    const crsEff = defaultCrs === 'auto' ? 'gcj02' : defaultCrs;
    const out = [];

    const childText = (el, tag) => {
      for (let i = 0; i < el.children.length; i += 1) {
        if (el.children[i].localName === tag) return (el.children[i].textContent || '').trim();
      }
      return '';
    };

    const walk = (el, folder) => {
      const tag = el.localName;
      if (tag === 'Folder' || tag === 'Document') {
        const fn = childText(el, 'name');
        const nextF = tag === 'Folder' && fn ? fn : folder;
        Array.from(el.children).forEach((ch) => walk(ch, nextF));
        return;
      }
      if (tag === 'Placemark') {
        const name = childText(el, 'name');
        const desc = childText(el, 'description').replace(/<[^>]+>/g, ' ').trim();
        const addr = childText(el, 'address');
        const coordEl = el.getElementsByTagNameNS('*', 'coordinates')[0];
        const coordsTxt = coordEl ? (coordEl.textContent || '').trim().split(/\s+/)[0] : '';
        const rec = normalizeClientPick({
          name,
          location: coordsTxt,
          address: addr,
          description: desc,
          folder,
        }, crsEff, folder);
        if (rec) out.push(rec);
        return;
      }
      Array.from(el.children).forEach((ch) => walk(ch, folder));
    };

    if (doc.documentElement) walk(doc.documentElement, '');
    return out;
  }

  function isAmapFolderLandingUrl(text) {
    return (text.includes('2020CommonLanding') || text.includes('favorites_FavoriteFolder'))
      && (text.includes('ajx_favorites') || text.includes('ugcId'));
  }

  function parsePasteImport(text, defaultCrs) {
    const trimmed = String(text || '').trim();
    const warnings = [];
    if (!trimmed) return { records: [], warnings };

    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        return { records: parseJsonImport(parsed, defaultCrs), warnings };
      } catch (_) {
        // Fall through to line-by-line parser
      }
    }

    const crsEff = defaultCrs === 'auto' ? 'gcj02' : defaultCrs;
    const records = [];
    trimmed.split(/\r?\n/).forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) return;
      if (isAmapFolderLandingUrl(line)) {
        warnings.push('检测到高德 App 收藏夹唤起链接（2020CommonLanding）：该链接仅用于在手机打开高德 App，浏览器无法直接读取里面的点位。请改用「文件导入」上传从高德网页版/MapBridge/DIY地图导出的 JSON、CSV 或 KML 文件。');
        return;
      }
      const urlMatch = line.match(/https?:\/\/\S+/);
      if (urlMatch) {
        const rawUrl = urlMatch[0].replace(/[)】》,，;；]+$/, '');
        let decoded = rawUrl;
        try { decoded = decodeURIComponent(rawUrl); } catch (_) { /* keep raw */ }
        let name = '';
        let coord = null;
        try {
          const u = new URL(rawUrl);
          name = u.searchParams.get('name') || u.searchParams.get('poiname') || '';
          const q = u.searchParams.get('q');
          if (q) {
            const qp = q.split(',').map((s) => s.trim());
            if (qp.length >= 2) coord = parseCoordPair(qp.slice(0, 2));
            if (!name && qp.length >= 3) name = qp[2];
          }
          if (!coord) {
            ['position', 'loc', 'point', 'll', 'location'].some((k) => {
              const v = u.searchParams.get(k);
              if (v) { coord = parseCoordPair(v); return !!coord; }
              return false;
            });
          }
        } catch (_) { /* regex fallback */ }
        if (!coord) {
          const m1 = decoded.match(/(1\d{2}\.\d{4,7})[,_/\s]+([1-5]\d\.\d{4,7})/);
          if (m1) coord = [Number(m1[2]), Number(m1[1])];
          else {
            const m2 = decoded.match(/([1-5]\d\.\d{4,7})[,_/\s]+(1\d{2}\.\d{4,7})/);
            if (m2) coord = [Number(m2[1]), Number(m2[2])];
          }
        }
        if (coord) {
          const titleM = line.match(/【([^】]{2,40})】/);
          const finalName = name || (titleM ? titleM[1].trim() : `高德收藏点(${coord[0].toFixed(4)},${coord[1].toFixed(4)})`);
          const poiM = decoded.match(/\b(B[0-9A-Z]{8,})\b/);
          const rec = normalizeClientPick({
            name: finalName,
            lat: coord[0],
            lon: coord[1],
            amap_poi_id: poiM ? poiM[1] : '',
          }, 'gcj02', '');
          if (rec) { records.push(rec); return; }
        }
        warnings.push(`未能直接从短链提取坐标（若为 surl.amap.com 短链，请用本地 python import_amap_favorites.py 追踪跳转）：${rawUrl.slice(0, 64)}`);
        return;
      }

      const parts = line.split(/[,，\t]+/).map((s) => s.trim()).filter(Boolean);
      if (parts.length >= 3) {
        const coord = parseCoordPair(parts.slice(1, 3));
        if (coord) {
          const obj = { name: parts[0], lat: coord[0], lon: coord[1] };
          if (parts[3]) {
            if (/^[¥￥]?\d+$/.test(parts[3])) obj.avg_price = parts[3];
            else obj.highlight = parts[3];
          }
          if (parts[4]) obj.highlight = parts[4];
          const rec = normalizeClientPick(obj, crsEff, '');
          if (rec) { records.push(rec); return; }
        }
      }
      warnings.push(`跳过无法识别的行：${line.slice(0, 50)}`);
    });
    return { records, warnings };
  }

  function parseFileContent(text, fileName, defaultCrs) {
    const trimmed = String(text || '').replace(/^\uFEFF/, '').trim();
    const low = (fileName || '').toLowerCase();
    if (low.endsWith('.json') || low.endsWith('.geojson') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
      return { records: parseJsonImport(JSON.parse(trimmed), defaultCrs), warnings: [] };
    }
    if (low.endsWith('.kml') || trimmed.startsWith('<?xml') || trimmed.slice(0, 300).toLowerCase().includes('<kml')) {
      return { records: parseKmlImport(trimmed, defaultCrs), warnings: [] };
    }
    if (low.endsWith('.csv') || low.endsWith('.tsv')) {
      return { records: parseCsvImport(trimmed, defaultCrs), warnings: [] };
    }
    return parsePasteImport(trimmed, defaultCrs);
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

  let allRestaurantsCache = [];
  let REST_SPREAD_COORDS = new Map();

  function getEnrichedCustomPick(item) {
    const key = `${item.id}:${Number(item.lat).toFixed(5)}:${Number(item.lon).toFixed(5)}`;
    let route = customRouteCache.get(key);
    if (!route) {
      route = computeClientRoute(Number(item.lat), Number(item.lon), item.name);
      customRouteCache.set(key, route);
    }
    return {
      ...item,
      collection: 'my_picks',
      is_user_pick: true,
      source_origin: 'local',
      minutes: route.total_min,
      bucket: route.bucket,
      offpeak_minutes: null,
      route,
    };
  }

  function isPickStarred(r) {
    if (!r) return false;
    return Boolean(r.is_user_pick) || userPicks.starredIds.includes(r.id);
  }

  let tastedBuiltinIds = new Set();

  function rebuildRestaurantsCache() {
    const builtIn = (DATA.restaurants || []).map((r) => ({ ...r, is_user_pick: false }));
    const hiddenSet = new Set(userPicks.hiddenBakedIds);
    const baked = (DATA.my_picks || [])
      .filter((r) => !hiddenSet.has(r.id))
      .map((r) => {
        const edits = userPicks.bakedEdits && userPicks.bakedEdits[r.id];
        if (!edits) return { ...r, collection: 'my_picks', is_user_pick: true, source_origin: 'baked' };
        const merged = { ...r, ...edits, collection: 'my_picks', is_user_pick: true, source_origin: 'baked' };
        if (Math.abs(Number(merged.lat) - Number(r.lat)) > 1e-5 || Math.abs(Number(merged.lon) - Number(r.lon)) > 1e-5) {
          return { ...getEnrichedCustomPick(merged), source_origin: 'baked' };
        }
        return merged;
      });
    const bakedIds = new Set(baked.map((r) => r.id));
    const localCustom = (userPicks.customItems || [])
      .filter((it) => !bakedIds.has(it.id))
      .map(getEnrichedCustomPick);

    tastedBuiltinIds = new Set(
      [...baked, ...localCustom].map((r) => r.same_as_builtin).filter(Boolean)
    );

    allRestaurantsCache = [...builtIn, ...baked, ...localCustom].sort((a, b) => a.minutes - b.minutes);
    REST_SPREAD_COORDS = computeSpreadCoords(allRestaurantsCache);

    const countEl = $('my-picks-count');
    if (countEl) {
      const nPicks = allRestaurantsCache.filter((r) => (
        r.is_user_pick || (userPicks.starredIds.includes(r.id) && !tastedBuiltinIds.has(r.id))
      )).length;
      if (nPicks > 0) {
        countEl.textContent = String(nPicks);
        countEl.classList.remove('hidden');
      } else {
        countEl.textContent = '';
        countEl.classList.add('hidden');
      }
    }
  }

  function getAllRestaurants() {
    return allRestaurantsCache;
  }

  rebuildRestaurantsCache();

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

    const scList = $('scenario-list');
    if (scList) {
      scList.querySelectorAll('.sc-option').forEach((el) => {
        const isActive = el.dataset.key === scKey;
        el.classList.toggle('active', isActive);
        el.setAttribute('aria-pressed', String(isActive));
      });
    }

    syncBandUI();
    syncHeroAndGuideStats(area30, area60);
  }

  function syncHeroAndGuideStats(overrideA30, overrideA60) {
    const sc = DATA.scenarios && DATA.scenarios[currentScenarioKey];
    const area30 = Number.isFinite(overrideA30) ? overrideA30 : getScenarioBandArea(sc, 30);
    const area60 = Number.isFinite(overrideA60) ? overrideA60 : getScenarioBandArea(sc, 60);
    const uniqueRests = getAllRestaurants().filter((r) => !(r.is_user_pick && r.same_as_builtin));
    const totalRests = uniqueRests.length;
    const within30Count = uniqueRests.filter((r) => bucketOfMinutes(r.minutes, r.bucket) === 'within_30').length;
    const picksCount = getAllRestaurants().filter((r) => (
      r.is_user_pick || (userPicks.starredIds.includes(r.id) && !tastedBuiltinIds.has(r.id))
    )).length;

    const p30Text = $('pill-30-text');
    const p60Text = $('pill-60-text');
    const pRestText = $('pill-rests-text');
    if (p30Text) p30Text.textContent = `半小时可达 · ${area30.toFixed(0)} km²`;
    if (p60Text) p60Text.textContent = `1 小时可达 · ${area60.toFixed(0)} km²`;
    if (pRestText) pRestText.textContent = `共 ${totalRests} 家（30分内 ${within30Count} 家）`;

    const h30 = $('hero-stat-30');
    const h60 = $('hero-stat-60');
    const hRest = $('hero-stat-rests');
    if (h30) h30.textContent = `${area30.toFixed(0)} km²`;
    if (h60) h60.textContent = `${area60.toFixed(0)} km²`;
    if (hRest) hRest.textContent = `${totalRests} 家`;

    const g30 = $('guide-area-30');
    const g60 = $('guide-area-60');
    const gRest = $('guide-rest-count');
    if (g30) g30.textContent = `步行 + 地铁 + 公交半小时可达 · ${area30.toFixed(0)} km²`;
    if (g60) g60.textContent = `纯公共交通 1 小时可达 · ${area60.toFixed(0)} km²`;
    if (gRest) gRest.textContent = `共 ${totalRests} 家（含 ${picksCount} 家桐胃选）· 点任意处算路`;
  }

  function highlightMapLayer(key) {
    document.body.classList.toggle('highlight-rests', key === 'rests');
    [15, 30, 45, 60].forEach((m) => {
      const lyr = isoLayers[m];
      if (!lyr || !map.hasLayer(lyr)) return;
      const base = BAND_STYLE[m] || BAND_STYLE[60];
      if (!key || key === 'rests') {
        lyr.setStyle(base);
      } else if (String(m) === String(key)) {
        lyr.setStyle({
          ...base,
          weight: (base.weight || 2.2) + 1.8,
          opacity: 1,
          fillOpacity: m === 30 ? 0.34 : 0.25,
        });
      } else {
        lyr.setStyle({
          ...base,
          opacity: 0.28,
          fillOpacity: 0.03,
        });
      }
    });
  }

  function syncRestsLegendUI() {
    const pillRests = $('pill-rests');
    const chkRests = $('chk-rests');
    const visible = map.hasLayer(restMarkerGroup);
    if (chkRests) chkRests.checked = visible;
    if (pillRests) {
      pillRests.classList.toggle('off', !visible);
      pillRests.setAttribute('aria-pressed', String(visible));
    }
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
    return getAllRestaurants().filter((r) => {
      if (timeBucket !== 'all' && bucketOfMinutes(r.minutes, r.bucket) !== timeBucket) return false;
      if (collectionFilter === 'my_picks') {
        // Show all tasted/user picks + manually starred built-ins (avoiding duplicates of same_as_builtin)
        if (r.is_user_pick) {
          // keep
        } else if (userPicks.starredIds.includes(r.id) && !tastedBuiltinIds.has(r.id)) {
          // keep
        } else {
          return false;
        }
      } else if (collectionFilter === 'all') {
        // Hide the 3 user_pick entries that already exist in built-in curated list to avoid duplicate pins in 全部
        if (r.is_user_pick && r.same_as_builtin) return false;
      } else if (r.collection !== collectionFilter) {
        return false;
      }
      if (cuisineFilter !== 'all' && r.cuisine !== cuisineFilter) return false;
      if (priceFilter === 'low' && (!r.avg_price || r.avg_price > 100)) return false;
      if (priceFilter === 'mid' && (!r.avg_price || r.avg_price < 100 || r.avg_price > 200)) return false;
      if (priceFilter === 'high' && (!r.avg_price || r.avg_price < 200)) return false;
      if (q) {
        const menuText = (r.menu || []).map((m) => m.name).join(' ');
        const hay = `${r.name} ${r.area} ${r.district} ${r.address || ''} ${r.folder || ''} ${r.cuisine} ${r.badge} ${r.source_note || ''} ${r.must_order || ''} ${menuText} ${r.highlight || ''} ${(r.route && r.route.summary_zh) || ''}`.toLowerCase();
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
    const picksBar = $('my-picks-bar');

    const isRest = browseMode === 'restaurants';
    if (cuisineGrp) cuisineGrp.classList.toggle('hidden', !isRest);
    if (priceGrp) priceGrp.classList.toggle('hidden', !isRest);
    if (colBar) colBar.classList.toggle('hidden', !isRest);
    if (picksBar) picksBar.classList.toggle('hidden', !(isRest && collectionFilter === 'my_picks'));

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

  function formatShortMin(minutes) {
    if (!Number.isFinite(minutes) || minutes > 180) return '>60分';
    return `${Math.round(minutes)}分`;
  }

  function makeLabeledPinIcon(shortName, minutes, dotCls, isSelected, isPick) {
    const cls = `map-pin-labeled${isPick ? ' is-pick' : ''}${isSelected ? ' selected' : ''}`;
    const starHtml = isPick ? '<span class="pin-star" aria-hidden="true">★</span>' : '';
    return L.divIcon({
      className: 'clean-div-icon',
      html: `<div style="transform:translate(-50%,-50%);display:inline-block;"><div class="${cls}"><span class="dot-sm ${dotCls}"></span>${starHtml}<span class="pin-name">${escapeHtml(shortName)}</span><span class="pin-t pin-time">${formatShortMin(minutes)}</span></div></div>`,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });
  }

  function makeDotIcon(dotCls, isPrestige, isPick) {
    const size = isPick ? 17 : (isPrestige ? 16 : 14);
    const half = size / 2;
    const extraCls = isPick ? ' dot-pick' : (isPrestige ? ' dot-star' : '');
    return L.divIcon({
      className: 'clean-div-icon',
      html: `<div class="map-dot ${dotCls}${extraCls}"></div>`,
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

    // Priority: selected/hovered -> 我的精选 -> 必吃榜/米其林/黑珍珠 -> fastest travel time
    const prioritized = [...items].sort((a, b) => {
      const aActive = a.id === selectedRestId ? 2 : (a.id === hoveredRestId ? 1 : 0);
      const bActive = b.id === selectedRestId ? 2 : (b.id === hoveredRestId ? 1 : 0);
      if (aActive !== bActive) return bActive - aActive;

      const aPick = isPickStarred(a) ? 1 : 0;
      const bPick = isPickStarred(b) ? 1 : 0;
      if (aPick !== bPick) return bPick - aPick;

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
      const isPick = isPickStarred(r);
      const collides = placedBoxes.some((b) => boxesCollide(box, b));
      const showLabel = isSelected || isHovered || !collides;

      const shortName = shortRestName(r.name);
      const dotCls = dotTierClass(r.minutes, r.bucket);
      const prestige = isPrestigeBadge(r.badge);

      const labeledIcon = makeLabeledPinIcon(shortName, r.minutes, dotCls, isSelected || isHovered, isPick);
      const hoverPromotedIcon = makeLabeledPinIcon(shortName, r.minutes, dotCls, true, isPick);
      const dotIcon = makeDotIcon(dotCls, prestige, isPick);

      const defaultIcon = showLabel ? labeledIcon : dotIcon;
      const defaultZ = isSelected
        ? 1950
        : isHovered
          ? 1850
          : isPick
            ? (showLabel ? 1120 : 680)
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
        const pricePart = r.avg_price > 0 ? ` · ¥${r.avg_price}` : '';
        mk.bindTooltip(
          `<strong>${isPick ? '★ ' : ''}${escapeHtml(r.name)}</strong> · ${Math.round(r.minutes)}分${pricePart}` +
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
        if (collectionFilter === 'my_picks' && timeBucket === 'all' && cuisineFilter === 'all' && priceFilter === 'all' && !searchQuery.trim()) {
          listEl.innerHTML = `<div class="empty-state">
            <p style="margin:0 0 6px;color:var(--ink);font-weight:650;">还没有「桐胃选」餐厅</p>
            <p style="margin:0 0 14px;font-size:12px;">可导入高德收藏夹（JSON / CSV / KML）、在内置餐厅点 ☆ 标星，或点击地图任意点直接加入。</p>
            <div class="empty-actions">
              <button type="button" class="btn-primary" id="btn-empty-import">导入高德收藏夹</button>
              <button type="button" class="btn-soft" id="btn-empty-browse">去全部列表逛逛</button>
            </div>
          </div>`;
          const impBtn = $('btn-empty-import');
          if (impBtn) impBtn.addEventListener('click', () => openPicksModal('file'));
          const brBtn = $('btn-empty-browse');
          if (brBtn) brBtn.addEventListener('click', () => setCollectionFilter('all'));
          return;
        }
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
        const starred = isPickStarred(r) || tastedBuiltinIds.has(r.id);
        const row3Text = (r.must_order ? r.must_order.replace(/、/g, ' · ') : '') || r.highlight || r.address || compactRouteSummary((r.route && r.route.summary_zh) || '');
        const hasDeal = r.deals && r.deals.has_deal;
        const thumbHtml = r.photo
          ? `<img class="card-thumb" src="${escapeHtml(r.photo)}" alt="${escapeHtml(r.name)}" loading="lazy" onerror="this.style.display='none'" />`
          : `<div class="card-thumb-fallback" aria-hidden="true">★<span>桐胃选</span></div>`;
        const pricePart = r.avg_price > 0 ? ` · ¥${r.avg_price}` : '';
        const pickTag = ((r.is_user_pick || tastedBuiltinIds.has(r.id)) && collectionFilter !== 'my_picks')
          ? '<span class="pick-badge-inline">桐胃选</span>'
          : '';
        const timeLabel = r.minutes > 180 ? '>60分' : `${Math.round(r.minutes)} 分`;
        return `<div class="item-card has-thumb${isSel ? ' active' : ''}" data-type="restaurant" data-id="${escapeHtml(r.id)}" role="button" tabindex="0">
          ${thumbHtml}
          <div class="card-main">
            <div class="card-row-1">
              <span class="card-title">${pickTag}${escapeHtml(r.name)}</span>
              <span class="card-row-1-right">
                <button type="button" class="card-star${starred ? ' starred' : ''}" data-star-id="${escapeHtml(r.id)}" title="${r.is_user_pick ? '桐胃选' : (starred ? '已加入桐胃选 / 取消标星' : '加入桐胃选')}" aria-label="${starred ? '取消桐胃选' : '加入桐胃选'}">${starred ? '★' : '☆'}</button>
                <span class="time-pill ${tCls}">${timeLabel}</span>
              </span>
            </div>
            <div class="card-row-2">${escapeHtml(r.area)}${pricePart}${r.badge ? ` · <span class="honor-tag">${escapeHtml(r.badge)}</span>` : ''}${hasDeal ? '<span class="deal-micro">团购</span>' : ''}</div>
            <div class="card-row-3">${escapeHtml(row3Text)}</div>
          </div>
        </div>`;
      }).join('');

      listEl.querySelectorAll('.card-star').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = btn.dataset.starId;
          const rest = getAllRestaurants().find((x) => x.id === id);
          if (!rest) return;
          if (rest.is_user_pick) {
            selectRestaurant(id);
            showToast('可在详情页右上角编辑或移除该记录');
          } else {
            toggleStarBuiltIn(id);
          }
        });
      });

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
    const arrivalSub = totalMin > 180
      ? '超出市区公交等时圈范围（建议城际/自驾）'
      : `预计到达 · 全程 ${totalMin.toFixed(1)} 分钟`;
    steps.push(`<div class="tl-step tl-transit" style="--tl-color:${destColor}">
      <span class="tl-dot" aria-hidden="true"></span>
      <div class="tl-text">${escapeHtml(destName)}</div>
      <div class="tl-sub">${arrivalSub}</div>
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

    closeGuideCard(false);

    if (viewList) viewList.classList.add('hidden');
    if (viewDetail) viewDetail.classList.remove('hidden');

    const detailActions = $('detail-actions');
    if (detailActions) {
      detailActions.innerHTML = config.detailActionsHtml || '';
      if (typeof config.bindDetailActions === 'function') {
        config.bindDetailActions(detailActions);
      }
    }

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
        const poiPart = config.amapPoiId ? `&poiid=${encodeURIComponent(config.amapPoiId)}` : '';
        const amapUrl = `https://uri.amap.com/marker?position=${config.destLatLon[1].toFixed(6)},${config.destLatLon[0].toFixed(6)}&name=${qEnc}${poiPart}&coordinate=gaode&callnative=0`;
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
            <div class="dm-val ${tCls}">${config.totalMin > 180 ? '>60 分' : `${Math.round(config.totalMin)} 分`}</div>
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
    const r = getAllRestaurants().find((x) => x.id === id);
    if (!r) return;
    selectedItem = { type: 'restaurant', id: r.id };
    hoveredRestId = null;

    const route = r.route || {};
    const stats = deriveRouteStats(route.legs, route.walk_dist_m, route.transfer_count);
    const dishes = (r.must_order || '').split(/[、,，]/).map((s) => s.trim()).filter(Boolean);
    const offSub = r.minutes > 180
      ? '远郊地区（超60分）'
      : (r.offpeak_minutes != null
        ? `平峰 ${Math.round(r.offpeak_minutes)}分`
        : (r.source_origin === 'local' ? '浏览器锚点估算' : (route.mode_category || '公共交通')));

    const colMeta = r.collection && DATA.collections && DATA.collections[r.collection];
    const starred = isPickStarred(r) || tastedBuiltinIds.has(r.id);
    const detailActionsHtml = r.is_user_pick
      ? `<button type="button" class="detail-star-btn" data-act="edit">编辑</button>
         <button type="button" class="detail-star-btn danger" data-act="delete">移除</button>`
      : `<button type="button" class="detail-star-btn${starred ? ' starred' : ''}" data-act="star">${starred ? '★ 桐胃选' : '☆ 加入桐胃选'}</button>`;

    openDetailView({
      photo: r.photo,
      photoCaption: r.photo_caption,
      collectionLabel: colMeta ? colMeta.label : (r.is_user_pick ? '桐胃选' : ''),
      honor: r.badge,
      title: r.name,
      subtitle: `${r.area} · ${r.cuisine} · ${route.mode_category || '公共交通'}`,
      sourceNote: r.source_note,
      totalMin: r.minutes,
      bucket: r.bucket,
      timeSub: offSub,
      metric2Label: '人均参考',
      metric2Val: r.avg_price > 0 ? `¥${r.avg_price}` : '待补充',
      metric2Sub: stats.transfers === 0 ? '无需换乘' : `换乘 ${stats.transfers} 次`,
      walkVal: formatWalkDist(stats.walkDistM),
      walkSub: stats.walkMin > 0 ? `约 ${Math.round(stats.walkMin)} 分钟` : '出站即达',
      menu: r.menu || [],
      deals: r.deals || null,
      extQuery: r.name.replace(/（.*?）/g, ''),
      amapPoiId: r.amap_poi_id || '',
      dishesLabel: '招牌必点',
      dishes,
      noteLabel: r.is_user_pick ? '地址与个人备注' : '探店贴士与避坑',
      note: r.highlight || (r.address ? `地址：${r.address}` : ''),
      legs: route.legs || [],
      destLatLon: [r.lat, r.lon],
      detailActionsHtml,
      bindDetailActions: (container) => {
        const starBtn = container.querySelector('[data-act="star"]');
        if (starBtn) {
          starBtn.addEventListener('click', () => {
            toggleStarBuiltIn(r.id);
            selectRestaurant(r.id);
          });
        }
        const editBtn = container.querySelector('[data-act="edit"]');
        if (editBtn) {
          editBtn.addEventListener('click', () => openPicksModal('manual', r));
        }
        const delBtn = container.querySelector('[data-act="delete"]');
        if (delBtn) {
          delBtn.addEventListener('click', () => deleteUserPick(r.id));
        }
      },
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
  async function routeToCoordinate(lat, lng, customTitle, customSubtitle) {
    selectedItem = { type: 'custom', id: null };
    const title = customTitle || '地图选定位置';
    const coordLabel = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    const addPickActionHtml = '<button type="button" class="detail-star-btn accent" data-act="add-pick">＋ 加入精选</button>';
    const bindAddPick = (container) => {
      const btn = container.querySelector('[data-act="add-pick"]');
      if (btn) {
        btn.addEventListener('click', () => {
          openPicksModal('manual', {
            name: customTitle || '',
            lat,
            lon: lng,
            area: '',
            cuisine: inferCuisineFromText(customTitle || '', customSubtitle || ''),
            badge: '地图自选',
          });
        });
      }
    };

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
              detailActionsHtml: addPickActionHtml,
              bindDetailActions: bindAddPick,
            });
            renderMarkers();
            return;
          }
        }
      } catch (_) {
        // Gracefully fall back to client-side anchor routing
      }
    }

    const res = computeClientRoute(lat, lng, title);
    openDetailView({
      honor: res.mode_category,
      title,
      subtitle: customSubtitle || `坐标 ${coordLabel}`,
      totalMin: res.total_min,
      timeSub: res.total_min <= 30 ? '30分内可达' : (res.total_min <= 60 ? '60分内可达' : '超过60分'),
      metric2Label: '换乘次数',
      metric2Val: res.transfer_count === 0 ? '直达' : `${res.transfer_count} 次`,
      metric2Sub: res.mode_category,
      walkVal: formatWalkDist(res.walk_dist_m),
      walkSub: res.walk_min > 0 ? `约 ${Math.round(res.walk_min)} 分钟` : '步行极短',
      dishes: [],
      noteLabel: '路线摘要',
      note: compactRouteSummary(res.summary_zh) + (res.bestAnchor && res.bestWalkM >= 25 ? `，下车后再步行约 ${formatWalkDist(res.bestWalkM)}` : ''),
      legs: res.legs,
      destLatLon: [lat, lng],
      detailActionsHtml: addPickActionHtml,
      bindDetailActions: bindAddPick,
    });

    renderMarkers();
  }

  // =========================================================================
  // My Picks CRUD, Import / Export & Modal Controller
  // =========================================================================
  function setCollectionFilter(col) {
    collectionFilter = col || 'all';
    const colBar = $('collection-bar');
    if (colBar) {
      colBar.querySelectorAll('.col-pill').forEach((b) => {
        b.classList.toggle('active', b.dataset.col === collectionFilter);
      });
    }
    updateFilterBadge();
    renderAll();
  }

  function toggleStarBuiltIn(id) {
    const idx = userPicks.starredIds.indexOf(id);
    if (idx >= 0) {
      userPicks.starredIds.splice(idx, 1);
      showToast('已从「桐胃选」取消标星');
    } else {
      userPicks.starredIds.push(id);
      showToast('已加入「桐胃选」');
    }
    saveUserPicks();
    rebuildRestaurantsCache();
    renderAll();
  }

  function deleteUserPick(id) {
    const isBaked = (DATA.my_picks || []).some((x) => x.id === id);
    if (isBaked) {
      if (!userPicks.hiddenBakedIds.includes(id)) userPicks.hiddenBakedIds.push(id);
      if (userPicks.bakedEdits && userPicks.bakedEdits[id]) delete userPicks.bakedEdits[id];
    } else {
      userPicks.customItems = (userPicks.customItems || []).filter((x) => x.id !== id);
    }
    saveUserPicks();
    rebuildRestaurantsCache();
    showListView(true);
    showToast('已从「桐胃选」移除');
  }

  function upsertUserPick(rec, editId) {
    const isBaked = editId && (DATA.my_picks || []).some((x) => x.id === editId);
    if (isBaked) {
      userPicks.bakedEdits[editId] = { ...rec, id: editId };
      saveUserPicks();
      rebuildRestaurantsCache();
      showToast(`已更新「${rec.name}」`);
      selectRestaurant(editId);
      return;
    }

    const items = [...(userPicks.customItems || [])];
    const targetId = editId || rec.id;
    const finalRec = { ...rec, id: targetId };
    const existingIdx = items.findIndex((x) => x.id === targetId);
    if (existingIdx >= 0) {
      items[existingIdx] = finalRec;
    } else {
      items.push(finalRec);
    }
    userPicks.customItems = items;
    saveUserPicks();
    rebuildRestaurantsCache();
    setCollectionFilter('my_picks');
    selectRestaurant(targetId);
    showToast(existingIdx >= 0 ? `已更新「${finalRec.name}」` : `已添加「${finalRec.name}」到我的精选`);
  }

  function mergeImportedRecords(records, beijingOnly) {
    let added = 0;
    let updated = 0;
    let skippedNonBj = 0;

    const activeBaked = new Map(
      (DATA.my_picks || [])
        .filter((r) => !userPicks.hiddenBakedIds.includes(r.id))
        .map((r) => [r.id, r])
    );
    const items = [...(userPicks.customItems || [])];

    records.forEach((rec) => {
      if (beijingOnly && !isInBeijing(rec.lat, rec.lon)) {
        skippedNonBj += 1;
        return;
      }
      if (activeBaked.has(rec.id)) {
        userPicks.bakedEdits[rec.id] = { ...activeBaked.get(rec.id), ...rec, id: rec.id };
        updated += 1;
        return;
      }
      const matchIdx = items.findIndex((cur) => (
        (rec.amap_poi_id && cur.amap_poi_id === rec.amap_poi_id) ||
        cur.id === rec.id ||
        (cur.name === rec.name && haversineM(cur.lat, cur.lon, rec.lat, rec.lon) < 100)
      ));
      if (matchIdx >= 0) {
        items[matchIdx] = { ...items[matchIdx], ...rec, id: items[matchIdx].id };
        updated += 1;
      } else {
        items.push(rec);
        added += 1;
      }
    });

    userPicks.customItems = items;
    saveUserPicks();
    rebuildRestaurantsCache();
    setCollectionFilter('my_picks');
    closePicksModal();

    const skipPart = skippedNonBj > 0 ? `，已过滤 ${skippedNonBj} 条外地点位` : '';
    showToast(`导入完成：新增 ${added} 家${updated > 0 ? `，更新 ${updated} 家` : ''}${skipPart}`);
  }

  function exportMyPicksJson() {
    const activePicks = getAllRestaurants().filter((r) => r.is_user_pick);
    if (!activePicks.length) {
      showToast('暂无导入或自建的精选餐厅可导出；请先导入高德收藏或手动添加');
      return;
    }
    const cleanItems = activePicks.map((r) => ({
      id: r.id,
      name: r.name,
      lat: Number(Number(r.lat).toFixed(6)),
      lon: Number(Number(r.lon).toFixed(6)),
      crs: 'gcj02',
      area: r.area || '',
      district: r.district || '北京',
      cuisine: r.cuisine || '自选风味',
      badge: r.badge || '高德收藏',
      avg_price: Number(r.avg_price) || 0,
      must_order: r.must_order || '',
      highlight: r.highlight || '',
      address: r.address || '',
      folder: r.folder || '',
      amap_poi_id: r.amap_poi_id || '',
      source_note: r.source_note || '来自我的高德收藏夹',
    }));
    const payload = {
      version: 1,
      updated_at: new Date().toISOString().slice(0, 10),
      source: '高德收藏夹 / 网页端导出',
      note: '将此文件保存覆盖仓库根目录 my_restaurants.json，再运行 python run_isochrone.py 即可精确算路并发布到 GitHub Pages。',
      items: cleanItems,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'my_restaurants.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${cleanItems.length} 家至 my_restaurants.json，覆盖项目文件重算即可上线`);
  }

  function switchModalTab(tabName) {
    const tabs = $('picks-modal-tabs');
    if (tabs) {
      tabs.querySelectorAll('.seg-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.tab === tabName);
      });
    }
    ['file', 'paste', 'manual'].forEach((t) => {
      const pane = $('tab-' + t);
      if (pane) pane.classList.toggle('hidden', t !== tabName);
    });
  }

  function renderImportPreview(el, records, warnings, beijingOnly) {
    if (!el) return;
    const valid = beijingOnly ? records.filter((r) => isInBeijing(r.lat, r.lon)) : records;
    const skipped = records.length - valid.length;
    el.classList.remove('hidden');
    el.classList.toggle('warn', warnings.length > 0 && valid.length === 0);

    const parts = [];
    if (valid.length > 0) {
      const sample = valid.slice(0, 5).map((r) => `<li>${escapeHtml(r.name)}（${escapeHtml(r.area)} · ${r.lat.toFixed(4)}, ${r.lon.toFixed(4)}）</li>`).join('');
      const more = valid.length > 5 ? `<li>……等共 ${valid.length} 家</li>` : '';
      parts.push(`<div><strong>解析成功：${valid.length} 家北京餐厅</strong>${skipped > 0 ? `（将过滤 ${skipped} 条非北京点位）` : ''}</div><ul class="import-preview-list">${sample}${more}</ul>`);
    } else if (!warnings.length) {
      parts.push('<div>未识别到有效餐厅坐标。请检查文件包含名称和经纬度（或切换坐标系 / 取消仅北京过滤）。</div>');
    }
    if (warnings.length > 0) {
      parts.push(`<div style="margin-top:${valid.length ? '8px' : '0'};color:var(--accent);">${warnings.slice(0, 3).map(escapeHtml).join('<br/>')}</div>`);
    }
    el.innerHTML = parts.join('');
    return valid;
  }

  function refreshFilePreview() {
    const btnConfirm = $('btn-confirm-file-import');
    const previewEl = $('file-preview');
    if (!pendingFileText) {
      pendingFileRecords = [];
      if (btnConfirm) btnConfirm.disabled = true;
      if (previewEl) previewEl.classList.add('hidden');
      return;
    }
    const crs = ($('import-crs-select') && $('import-crs-select').value) || 'auto';
    const bjOnly = $('chk-beijing-only') ? $('chk-beijing-only').checked : true;
    try {
      const { records, warnings } = parseFileContent(pendingFileText, pendingFileName, crs);
      pendingFileRecords = records;
      const valid = renderImportPreview(previewEl, records, warnings, bjOnly) || [];
      if (btnConfirm) btnConfirm.disabled = valid.length === 0;
    } catch (err) {
      pendingFileRecords = [];
      if (btnConfirm) btnConfirm.disabled = true;
      if (previewEl) {
        previewEl.classList.remove('hidden');
        previewEl.classList.add('warn');
        previewEl.textContent = `文件解析失败：${err.message || err}`;
      }
    }
  }

  function setMapPickMode(active) {
    mapPickMode = !!active;
    document.body.classList.toggle('map-picking', mapPickMode);
    const banner = $('map-pick-banner');
    if (banner) banner.classList.toggle('hidden', !mapPickMode);
  }

  function openPicksModal(tab, prefill) {
    const backdrop = $('picks-modal-backdrop');
    if (!backdrop) return;
    closeLayersPopover();
    setMapPickMode(false);
    backdrop.classList.remove('hidden');
    switchModalTab(tab || 'file');

    const titleEl = $('picks-modal-title');
    const editIdEl = $('manual-edit-id');
    const errEl = $('manual-error');
    if (errEl) errEl.classList.add('hidden');

    if (tab === 'manual' && prefill) {
      const isEdit = Boolean(prefill.id && prefill.is_user_pick);
      if (titleEl) titleEl.textContent = isEdit ? '编辑「桐胃选」餐厅' : '添加到「桐胃选」';
      if (editIdEl) editIdEl.value = isEdit ? prefill.id : '';
      if ($('manual-name')) $('manual-name').value = prefill.name || '';
      if ($('manual-coords')) {
        $('manual-coords').value = (Number.isFinite(Number(prefill.lat)) && Number.isFinite(Number(prefill.lon)))
          ? `${Number(prefill.lat).toFixed(6)}, ${Number(prefill.lon).toFixed(6)}`
          : '';
      }
      if ($('manual-area')) $('manual-area').value = prefill.area || '';
      if ($('manual-price')) $('manual-price').value = prefill.avg_price > 0 ? String(prefill.avg_price) : '';
      if ($('manual-cuisine')) $('manual-cuisine').value = prefill.cuisine || '自选风味';
      if ($('manual-badge')) $('manual-badge').value = prefill.badge || '桐胃选';
      if ($('manual-must-order')) $('manual-must-order').value = prefill.must_order || '';
      if ($('manual-highlight')) $('manual-highlight').value = prefill.highlight || '';
      const saveBtn = $('btn-save-manual');
      if (saveBtn) saveBtn.textContent = isEdit ? '保存修改' : '保存到桐胃选';
    } else if (tab === 'manual') {
      if (titleEl) titleEl.textContent = '导入与管理「桐胃选」';
      if (editIdEl) editIdEl.value = '';
      ['manual-name', 'manual-coords', 'manual-area', 'manual-price', 'manual-must-order', 'manual-highlight'].forEach((id) => {
        if ($(id)) $(id).value = '';
      });
      if ($('manual-cuisine')) $('manual-cuisine').value = '自选风味';
      if ($('manual-badge')) $('manual-badge').value = '桐胃选';
      const saveBtn = $('btn-save-manual');
      if (saveBtn) saveBtn.textContent = '保存到桐胃选';
    } else if (titleEl) {
      titleEl.textContent = '导入与管理「桐胃选」';
    }
  }

  function closePicksModal() {
    const backdrop = $('picks-modal-backdrop');
    if (backdrop) backdrop.classList.add('hidden');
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

  function triggerLuckyPick() {
    const items = getFilteredRestaurants();
    if (!items.length) return;
    let pool = items;
    if (items.length > 1 && lastLuckyId) {
      pool = items.filter((r) => r.id !== lastLuckyId);
    }
    const pick = pool[Math.floor(Math.random() * pool.length)];
    lastLuckyId = pick.id;
    selectRestaurant(pick.id);
  }

  function openGuideCard() {
    closeLayersPopover();
    syncHeroAndGuideStats();
    const card = $('map-guide-card');
    if (card) card.classList.remove('hidden');
  }

  function closeGuideCard(remember) {
    highlightMapLayer(null);
    const card = $('map-guide-card');
    if (card) card.classList.add('hidden');
    if (remember) {
      try {
        window.sessionStorage.setItem('pku_eat_guide_seen', '1');
      } catch (_) {
        // Ignore sessionStorage restrictions
      }
    }
  }

  function hasSeenGuideThisSession() {
    try {
      return window.sessionStorage.getItem('pku_eat_guide_seen') === '1';
    } catch (_) {
      return false;
    }
  }

  function applyHeroPreset(preset) {
    if (!preset || preset === 'all') return;
    resetAllFilters();
    if (preset === 'within_30') {
      timeBucket = 'within_30';
      const segTime = $('seg-time');
      if (segTime) {
        segTime.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.b === 'within_30'));
      }
    } else if (preset === 'low_price') {
      priceFilter = 'low';
      const pChips = $('price-chips');
      if (pChips) {
        pChips.querySelectorAll('.chip').forEach((b) => b.classList.toggle('active', b.dataset.p === 'low'));
      }
    } else if (['my_picks', 'liaison', 'new_mall', 'old_beijing', 'hidden_gem'].includes(preset)) {
      setCollectionFilter(preset);
      return;
    }
    updateFilterBadge();
    renderAll();
  }

  function frameIsochronesInViewport() {
    map.invalidateSize();
    const lyr60 = isoLayers[60];
    if (lyr60 && typeof lyr60.getBounds === 'function') {
      const b = lyr60.getBounds();
      if (b && b.isValid()) {
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        const isDesktop = vw > 768;
        const drawer = $('drawer');
        const drawerOpen = isDesktop && drawer && !drawer.classList.contains('collapsed');
        const maxSideBudget = Math.round(vw * 0.54);
        let padLeft = drawerOpen ? 410 : 36;
        let padRight = isDesktop ? 286 : 28;
        if (padLeft + padRight > maxSideBudget) {
          const scale = maxSideBudget / (padLeft + padRight);
          padLeft = Math.round(padLeft * scale);
          padRight = Math.round(padRight * scale);
        }
        const padTop = document.body.classList.contains('topbar-hidden') ? 36 : 80;
        const padBottom = isDesktop ? 56 : Math.min(Math.round(vh * 0.44), 340);
        const targetZoom = map.getBoundsZoom(b, false, L.point(padLeft + padRight, padTop + padBottom));
        if (targetZoom >= 11) {
          map.fitBounds(b, {
            paddingTopLeft: [padLeft, padTop],
            paddingBottomRight: [padRight, padBottom],
            maxZoom: 12,
            animate: true,
            duration: 0.65,
          });
          return;
        }
      }
    }
    map.setView([DATA.origin.lat - 0.014, DATA.origin.lon + 0.008], 11.5, { animate: true });
  }

  let heroLaunching = false;

  function resetHeroSlider() {
    heroLaunching = false;
    const slider = $('hero-slider');
    const thumb = $('hero-slider-thumb');
    const fill = $('hero-slider-fill');
    if (slider) slider.classList.remove('dragging', 'launching');
    if (thumb) thumb.style.transform = '';
    if (fill) fill.style.width = '';
  }

  function enterMapFromHero(opts) {
    const options = opts || {};
    if (!document.body.classList.contains('hero-active')) return;
    document.body.classList.remove('hero-active');
    if (options.preset) {
      applyHeroPreset(options.preset);
    }
    setTimeout(() => {
      frameIsochronesInViewport();
      renderMarkers();
      const shouldShowGuide = options.forceGuide || (options.showGuide !== false && !hasSeenGuideThisSession());
      if (shouldShowGuide) {
        openGuideCard();
      }
    }, 180);
  }

  function launchHeroWithGlide(preset) {
    if (heroLaunching || !document.body.classList.contains('hero-active')) return;
    heroLaunching = true;
    const slider = $('hero-slider');
    const thumb = $('hero-slider-thumb');
    const fill = $('hero-slider-fill');
    if (slider && thumb) {
      const maxX = Math.max(0, slider.clientWidth - thumb.offsetWidth - 12);
      slider.classList.add('launching');
      thumb.style.transform = `translateX(${maxX}px)`;
      if (fill) fill.style.width = `${maxX + thumb.offsetWidth}px`;
      setTimeout(() => {
        enterMapFromHero({ showGuide: true, preset });
        setTimeout(resetHeroSlider, 700);
      }, 240);
    } else {
      enterMapFromHero({ showGuide: true, preset });
      heroLaunching = false;
    }
  }

  function returnToHero() {
    closeLayersPopover();
    closeGuideCard(false);
    resetHeroSlider();
    document.body.classList.add('hero-active');
  }

  function wireHeroAndChrome() {
    // 1. Hero mouse parallax for floating atmospheric questions
    const hero = $('hero-landing');
    const qNodes = hero ? Array.from(hero.querySelectorAll('.hero-q')) : [];
    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (hero && qNodes.length && !reducedMotion) {
      let rafId = null;
      let targetX = 0;
      let targetY = 0;
      hero.addEventListener('mousemove', (e) => {
        if (!document.body.classList.contains('hero-active')) return;
        const nx = (e.clientX / window.innerWidth - 0.5) * 2;
        const ny = (e.clientY / window.innerHeight - 0.5) * 2;
        targetX = nx;
        targetY = ny;
        if (rafId) return;
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          qNodes.forEach((node) => {
            const depth = Number(node.dataset.depth) || 0.7;
            node.style.setProperty('--px', `${(-targetX * 16 * depth).toFixed(1)}px`);
            node.style.setProperty('--py', `${(-targetY * 12 * depth).toFixed(1)}px`);
          });
        });
      }, { passive: true });
    }

    // 2. Hero floating question pills -> enter map with smart context
    qNodes.forEach((node) => {
      node.addEventListener('click', () => {
        launchHeroWithGlide(node.dataset.preset || 'all');
      });
    });

    // 3. Hero luminous interactive slider pill (supports BOTH light click & drag-to-slide)
    const slider = $('hero-slider');
    const thumb = $('hero-slider-thumb');
    const fill = $('hero-slider-fill');
    if (slider && thumb) {
      let pointerDown = false;
      let startX = 0;
      let curX = 0;
      let moved = false;

      const getMaxX = () => Math.max(0, slider.clientWidth - thumb.offsetWidth - 12);

      slider.addEventListener('pointerdown', (e) => {
        if (heroLaunching) return;
        pointerDown = true;
        moved = false;
        startX = e.clientX;
        curX = 0;
        if (slider.setPointerCapture) {
          try { slider.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        }
      });

      slider.addEventListener('pointermove', (e) => {
        if (!pointerDown || heroLaunching) return;
        const dx = e.clientX - startX;
        if (Math.abs(dx) > 8) {
          moved = true;
          slider.classList.add('dragging');
        }
        if (!moved) return;
        const maxX = getMaxX();
        curX = Math.max(0, Math.min(maxX, dx));
        thumb.style.transform = `translateX(${curX}px)`;
        if (fill) fill.style.width = `${curX + thumb.offsetWidth}px`;
      });

      const finishPointer = () => {
        if (!pointerDown) return;
        pointerDown = false;
        slider.classList.remove('dragging');
        if (!moved) {
          // Effortless single click!
          launchHeroWithGlide(null);
          return;
        }
        const maxX = getMaxX();
        if (curX >= maxX * 0.36) {
          launchHeroWithGlide(null);
        } else {
          thumb.style.transform = '';
          if (fill) fill.style.width = '';
        }
      };

      slider.addEventListener('pointerup', finishPointer);
      slider.addEventListener('pointercancel', finishPointer);
      slider.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          launchHeroWithGlide(null);
        }
      });
    }

    // 4. Wheel down / Swipe up on Hero smoothly enters the map
    if (hero) {
      hero.addEventListener('wheel', (e) => {
        if (!document.body.classList.contains('hero-active')) return;
        if (e.deltaY > 42) {
          launchHeroWithGlide(null);
        }
      }, { passive: true });
    }

    const btnHeroSkip = $('btn-hero-skip');
    if (btnHeroSkip) {
      btnHeroSkip.addEventListener('click', () => enterMapFromHero({ showGuide: true }));
    }

    // 5. Hideable Top Navigation Bar & Restore Pill
    const btnBackHero = $('btn-back-hero');
    if (btnBackHero) {
      btnBackHero.addEventListener('click', returnToHero);
    }

    const btnTopbarHide = $('btn-topbar-hide');
    if (btnTopbarHide) {
      btnTopbarHide.addEventListener('click', () => {
        closeLayersPopover();
        document.body.classList.add('topbar-hidden');
      });
    }

    const btnTopbarShow = $('btn-topbar-show');
    if (btnTopbarShow) {
      btnTopbarShow.addEventListener('click', () => {
        document.body.classList.remove('topbar-hidden');
      });
    }

    const btnOpenGuide = $('btn-open-guide');
    if (btnOpenGuide) {
      btnOpenGuide.addEventListener('click', () => openGuideCard());
    }

    const btnTopnavLucky = $('btn-topnav-lucky');
    if (btnTopnavLucky) {
      btnTopnavLucky.addEventListener('click', triggerLuckyPick);
    }

    // 6. Prominent Top-Right Map Legend Card (collapse + restaurants toggle + live hover highlight)
    const legendCard = $('map-legend');
    const btnLegendToggle = $('btn-legend-toggle');
    const legendToggleText = $('legend-toggle-text');
    if (legendCard && btnLegendToggle) {
      btnLegendToggle.addEventListener('click', () => {
        const collapsed = legendCard.classList.toggle('collapsed');
        btnLegendToggle.setAttribute('aria-expanded', String(!collapsed));
        if (legendToggleText) legendToggleText.textContent = collapsed ? '展开' : '收起';
      });
    }

    const pillRests = $('pill-rests');
    if (pillRests) {
      pillRests.addEventListener('click', () => {
        if (map.hasLayer(restMarkerGroup)) {
          map.removeLayer(restMarkerGroup);
        } else {
          restMarkerGroup.addTo(map);
        }
        syncRestsLegendUI();
      });
    }

    document.querySelectorAll('.legend-row[data-highlight], .guide-item[data-highlight]').forEach((el) => {
      const key = el.dataset.highlight;
      el.addEventListener('mouseenter', () => highlightMapLayer(key));
      el.addEventListener('mouseleave', () => highlightMapLayer(null));
      el.addEventListener('focus', () => highlightMapLayer(key));
      el.addEventListener('blur', () => highlightMapLayer(null));
    });

    // 7. Interactive Guide Card controls
    document.querySelectorAll('.guide-item[data-highlight]').forEach((el) => {
      el.addEventListener('click', () => {
        const key = el.dataset.highlight;
        if (key === '30' || key === '60') {
          const m = Number(key);
          if (!visibleBands[m]) setBandVisible(m, true);
          highlightMapLayer(key);
          const lyr = isoLayers[m];
          if (lyr && typeof lyr.getBounds === 'function') {
            const b = lyr.getBounds();
            if (b && b.isValid()) {
              const isDesktop = window.innerWidth > 768;
              map.fitBounds(b, {
                paddingTopLeft: [isDesktop ? 415 : 30, 84],
                paddingBottomRight: [isDesktop ? 295 : 30, isDesktop ? 64 : 260],
                maxZoom: m === 30 ? 13 : 12,
                animate: true,
              });
            }
          }
          setTimeout(() => highlightMapLayer(null), 1100);
        } else if (key === 'rests') {
          if (!map.hasLayer(restMarkerGroup)) {
            restMarkerGroup.addTo(map);
            syncRestsLegendUI();
          }
          highlightMapLayer('rests');
          setTimeout(() => highlightMapLayer(null), 1100);
        }
      });
    });

    const btnGuideClose = $('btn-guide-close');
    if (btnGuideClose) btnGuideClose.addEventListener('click', () => closeGuideCard(true));

    const btnGuideDismiss = $('btn-guide-dismiss');
    if (btnGuideDismiss) btnGuideDismiss.addEventListener('click', () => closeGuideCard(true));

    const btnGuideLucky = $('btn-guide-lucky');
    if (btnGuideLucky) {
      btnGuideLucky.addEventListener('click', () => {
        closeGuideCard(true);
        triggerLuckyPick();
      });
    }

    // Optional URL shortcut (?map=1 or #map) to skip splash hero directly
    if (window.location.search.includes('map=1') || window.location.hash === '#map') {
      document.body.classList.remove('hero-active');
      setTimeout(() => {
        frameIsochronesInViewport();
        renderMarkers();
      }, 120);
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

    // 5b. Collection category strip (全部 / 我的精选 / 宝藏小馆 / 驻京办神店 / 老北京烟火 / 大融城新店 / 异国夜宵 / 顶配犒劳)
    const colBar = $('collection-bar');
    if (colBar) {
      colBar.querySelectorAll('.col-pill').forEach((btn) => {
        btn.addEventListener('click', () => {
          setCollectionFilter(btn.dataset.col || 'all');
        });
      });
    }

    // 5c. My Picks toolbar & modal wiring
    const btnOpenPicks = $('btn-open-picks-modal');
    if (btnOpenPicks) {
      btnOpenPicks.addEventListener('click', () => openPicksModal('file'));
    }
    const btnExportPicks = $('btn-export-picks');
    if (btnExportPicks) {
      btnExportPicks.addEventListener('click', exportMyPicksJson);
    }
    const btnCloseModal = $('btn-close-picks-modal');
    if (btnCloseModal) {
      btnCloseModal.addEventListener('click', closePicksModal);
    }
    const modalBackdrop = $('picks-modal-backdrop');
    if (modalBackdrop) {
      modalBackdrop.addEventListener('click', (e) => {
        if (e.target === modalBackdrop) closePicksModal();
      });
    }
    const modalTabs = $('picks-modal-tabs');
    if (modalTabs) {
      modalTabs.querySelectorAll('.seg-btn').forEach((btn) => {
        btn.addEventListener('click', () => switchModalTab(btn.dataset.tab || 'file'));
      });
    }

    const fileInput = $('picks-file-input');
    const dropzone = $('file-dropzone');
    const handlePickedFile = (file) => {
      if (!file) return;
      pendingFileName = file.name || '';
      const reader = new FileReader();
      reader.onload = () => {
        pendingFileText = String(reader.result || '');
        refreshFilePreview();
      };
      reader.readAsText(file, 'utf-8');
    };
    if (fileInput) {
      fileInput.addEventListener('change', () => {
        if (fileInput.files && fileInput.files[0]) handlePickedFile(fileInput.files[0]);
      });
    }
    if (dropzone) {
      dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('dragover');
      });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
          handlePickedFile(e.dataTransfer.files[0]);
        }
      });
    }
    const crsSelect = $('import-crs-select');
    if (crsSelect) crsSelect.addEventListener('change', refreshFilePreview);
    const bjCheck = $('chk-beijing-only');
    if (bjCheck) bjCheck.addEventListener('change', refreshFilePreview);

    const btnConfirmFile = $('btn-confirm-file-import');
    if (btnConfirmFile) {
      btnConfirmFile.addEventListener('click', () => {
        const bjOnly = $('chk-beijing-only') ? $('chk-beijing-only').checked : true;
        mergeImportedRecords(pendingFileRecords, bjOnly);
        pendingFileText = null;
        pendingFileRecords = [];
        if (fileInput) fileInput.value = '';
        refreshFilePreview();
      });
    }

    const btnParsePaste = $('btn-parse-paste');
    const pasteInput = $('picks-paste-input');
    const pastePreview = $('paste-preview');
    const btnConfirmPaste = $('btn-confirm-paste-import');
    const runPastePreview = () => {
      if (!pasteInput) return;
      const { records, warnings } = parsePasteImport(pasteInput.value, 'gcj02');
      pendingPasteRecords = records;
      const valid = renderImportPreview(pastePreview, records, warnings, false) || [];
      if (btnConfirmPaste) btnConfirmPaste.disabled = valid.length === 0;
    };
    if (btnParsePaste) btnParsePaste.addEventListener('click', runPastePreview);
    if (pasteInput) {
      pasteInput.addEventListener('input', () => {
        if (btnConfirmPaste) btnConfirmPaste.disabled = true;
      });
    }
    if (btnConfirmPaste) {
      btnConfirmPaste.addEventListener('click', () => {
        mergeImportedRecords(pendingPasteRecords, false);
        pendingPasteRecords = [];
        if (pasteInput) pasteInput.value = '';
        if (pastePreview) pastePreview.classList.add('hidden');
        btnConfirmPaste.disabled = true;
      });
    }

    const btnPickOnMap = $('btn-pick-on-map');
    if (btnPickOnMap) {
      btnPickOnMap.addEventListener('click', () => {
        closePicksModal();
        setMapPickMode(true);
      });
    }
    const btnCancelMapPick = $('btn-cancel-map-pick');
    if (btnCancelMapPick) {
      btnCancelMapPick.addEventListener('click', () => {
        setMapPickMode(false);
        openPicksModal('manual');
      });
    }

    const btnSaveManual = $('btn-save-manual');
    if (btnSaveManual) {
      btnSaveManual.addEventListener('click', () => {
        const errEl = $('manual-error');
        const name = ($('manual-name') && $('manual-name').value.trim()) || '';
        const coordRaw = ($('manual-coords') && $('manual-coords').value.trim()) || '';
        const coord = parseCoordPair(coordRaw);
        if (!name) {
          if (errEl) { errEl.textContent = '请填写餐厅名称'; errEl.classList.remove('hidden'); }
          return;
        }
        if (!coord) {
          if (errEl) { errEl.textContent = '请填写有效的中国境内坐标，或点击右侧「地图选点」直接选取'; errEl.classList.remove('hidden'); }
          return;
        }
        if (errEl) errEl.classList.add('hidden');
        const editId = ($('manual-edit-id') && $('manual-edit-id').value.trim()) || '';
        const rec = normalizeClientPick({
          id: editId || undefined,
          name,
          lat: coord[0],
          lon: coord[1],
          area: ($('manual-area') && $('manual-area').value.trim()) || '',
          avg_price: ($('manual-price') && $('manual-price').value.trim()) || 0,
          cuisine: ($('manual-cuisine') && $('manual-cuisine').value) || '自选风味',
          badge: ($('manual-badge') && $('manual-badge').value.trim()) || '我的精选',
          must_order: ($('manual-must-order') && $('manual-must-order').value.trim()) || '',
          highlight: ($('manual-highlight') && $('manual-highlight').value.trim()) || '',
          source_note: editId ? '我的精选（已编辑）' : '手动添加到我的精选',
        }, 'gcj02', '');
        if (!rec) return;
        closePicksModal();
        upsertUserPick(rec, editId || null);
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
      btnLucky.addEventListener('click', triggerLuckyPick);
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
        if (id === 'chk-rests') syncRestsLegendUI();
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

    // 17. Click-anywhere map routing (or map coordinate pick mode)
    map.on('click', (e) => {
      if (mapPickMode) {
        setMapPickMode(false);
        const backdrop = $('picks-modal-backdrop');
        if (backdrop) backdrop.classList.remove('hidden');
        switchModalTab('manual');
        if ($('manual-coords')) {
          $('manual-coords').value = `${e.latlng.lat.toFixed(6)}, ${e.latlng.lng.toFixed(6)}`;
        }
        showToast('已填入地图选中坐标');
        return;
      }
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

    // 19. Keyboard shortcuts: Escape (cancel map pick / close modal / popover / detail), / (focus search)
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (mapPickMode) {
          setMapPickMode(false);
          const backdrop = $('picks-modal-backdrop');
          if (backdrop) backdrop.classList.remove('hidden');
          return;
        }
        const modalBd = $('picks-modal-backdrop');
        if (modalBd && !modalBd.classList.contains('hidden')) {
          closePicksModal();
          return;
        }
        const pop = $('layers-popover');
        if (pop && !pop.classList.contains('hidden')) {
          closeLayersPopover();
          return;
        }
        const guideCard = $('map-guide-card');
        if (guideCard && !guideCard.classList.contains('hidden')) {
          closeGuideCard(true);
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
  syncRestsLegendUI();
  buildScenarioPopover();
  renderIsochrones(currentScenarioKey);
  updateFilterBadge();
  wireControls();
  wireHeroAndChrome();
  renderAll();
})();
