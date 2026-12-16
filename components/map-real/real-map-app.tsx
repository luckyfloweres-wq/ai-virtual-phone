"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as LeafletTypes from "leaflet";
import "leaflet/dist/leaflet.css";

import { MAP_CITIES, cityOf, gcj2wgs, wgs2gcj, type MapCityKey } from "@/lib/map-real/geo";
import {
  CITY_LABEL,
  MAX_QUICK_PLACES,
  loadQuickPlaces,
  newPlaceId,
  saveQuickPlaces,
  type QuickPlace,
} from "@/lib/map-real/quick-places";
import { ACC_LABEL } from "@/lib/map-real/place-rules";
import {
  buildDataset,
  clusterPoints,
  loadMountedBooks,
  minToTime,
  pointsAt,
  todayIso,
  weekOf,
  type ClusteredPoint,
  type MapDataset,
} from "@/lib/map-real/storage";
import type { BaseKey, MeState, RealPoint } from "@/lib/map-real/types";

const TMIN = 8 * 60;
const TMAX = 23 * 60 + 30;
const AMAP_KEY_STORAGE = "map_amap_key";
const BOOKS_STORAGE = "map_books_list";

type Panel = "none" | "calendar" | "books" | "settings" | "search" | "places";

const BASE_OPTIONS: { key: BaseKey; label: string }[] = [
  { key: "sat", label: "卫星" },
  { key: "amap", label: "高德" },
  { key: "amapSat", label: "高德卫星" },
];

const CITY_CODE: Record<MapCityKey, string> = { hk: "810000", sh: "310000", wx: "320200" };

function useLeaflet() {
  const [leaflet, setLeaflet] = useState<typeof LeafletTypes | null>(null);
  useEffect(() => {
    let alive = true;
    import("leaflet").then(mod => {
      if (alive) setLeaflet(mod.default ?? (mod as unknown as typeof LeafletTypes));
    });
    return () => {
      alive = false;
    };
  }, []);
  return leaflet;
}

function nowMinute(): number {
  const d = new Date();
  const min = d.getHours() * 60 + d.getMinutes();
  return Math.max(TMIN, Math.min(TMAX, Math.round(min / 5) * 5));
}

function weekdayLabel(dateIso: string): string {
  const names = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  return names[new Date(`${dateIso}T00:00:00`).getDay()];
}

export default function RealMapApp({ onClose }: { onClose: () => void }) {
  const leaflet = useLeaflet();
  const [dataset, setDataset] = useState<MapDataset | null>(null);
  const [day, setDay] = useState<string>(todayIso());
  const [minute, setMinute] = useState<number>(nowMinute);
  const [baseKey, setBaseKey] = useState<BaseKey>("sat");
  const [amapKey, setAmapKey] = useState<string>(() =>
    typeof window === "undefined" ? "" : localStorage.getItem(AMAP_KEY_STORAGE) ?? "",
  );
  const [city, setCity] = useState<MapCityKey>("hk");
  const [places, setPlaces] = useState<QuickPlace[]>(() => loadQuickPlaces());
  const [placeId, setPlaceId] = useState<string>("hk");
  const [newPlaceName, setNewPlaceName] = useState("");
  const [placeFocus, setPlaceFocus] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>("none");
  const [sheet, setSheet] = useState<ClusteredPoint | null>(null);
  const [includeIdle, setIncludeIdle] = useState(false);
  const [books, setBooks] = useState<string[]>([]);
  const [newBook, setNewBook] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ name: string; lat: number; lng: number }[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchNote, setSearchNote] = useState("");
  const [longPressMenu, setLongPressMenu] = useState<{ x: number; y: number; lat: number; lng: number } | null>(null);
  const [me, setMe] = useState<MeState>({ mode: "free", lat: 22.2825, lng: 114.1526, pinned: false });

  const mapElRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletTypes.Map | null>(null);
  const baseRef = useRef<LeafletTypes.Layer | null>(null);
  const markRef = useRef<LeafletTypes.LayerGroup | null>(null);
  const meRef = useRef<LeafletTypes.CircleMarker | LeafletTypes.Marker | null>(null);
  const pickerRef = useRef<LeafletTypes.LayerGroup | null>(null);
  const pressTimer = useRef<number | null>(null);
  const longPressedRef = useRef(false);

  // ---------- 数据 ----------
  useEffect(() => {
    setDataset(buildDataset());
    setBooks(loadMountedBooks());
  }, []);

  const week = useMemo(() => weekOf(day), [day]);
  const datesWithData = useMemo(() => dataset?.datesWithData ?? new Set<string>(), [dataset]);

  const points = useMemo(() => {
    if (!dataset) return [];
    return pointsAt(dataset, day, minute, { includeIdle });
  }, [dataset, day, minute, includeIdle]);

  const clusters = useMemo(() => clusterPoints(points), [points]);

  const meFollowPoint = useMemo(() => {
    if (me.mode !== "follow" || !me.targetId) return null;
    return points.find(p => p.charId === me.targetId) ?? null;
  }, [me.mode, me.targetId, points]);

  const actualMe = useMemo(() => {
    if (meFollowPoint) return { lat: meFollowPoint.lat, lng: meFollowPoint.lng };
    return { lat: me.lat, lng: me.lng };
  }, [meFollowPoint, me.lat, me.lng]);

  // ---------- 投影（高德底图 = GCJ-02） ----------
  const usesGcj = baseKey === "amap" || baseKey === "amapSat";
  const proj = useCallback(
    (lat: number, lng: number): [number, number] => (usesGcj ? wgs2gcj(lat, lng) : [lat, lng]),
    [usesGcj],
  );
  const unproj = useCallback(
    (lat: number, lng: number): [number, number] => (usesGcj ? gcj2wgs(lat, lng) : [lat, lng]),
    [usesGcj],
  );

  // ---------- 地图初始化 ----------
  useEffect(() => {
    if (!leaflet || !mapElRef.current || mapRef.current) return;
    const map = leaflet.map(mapElRef.current, {
      center: MAP_CITIES.hk.center,
      zoom: MAP_CITIES.hk.zoom,
      zoomControl: false,
      attributionControl: false,
      preferCanvas: false,
    });
    mapRef.current = map;
    markRef.current = leaflet.layerGroup().addTo(map);
    pickerRef.current = leaflet.layerGroup().addTo(map);

    // 长按（移动端）/ 右键（桌面）落点
    const container = map.getContainer();
    const clearTimer = () => {
      if (pressTimer.current != null) {
        window.clearTimeout(pressTimer.current);
        pressTimer.current = null;
      }
    };
    const onDown = (ev: PointerEvent) => {
      if (ev.button === 2) return;
      longPressedRef.current = false;
      clearTimer();
      pressTimer.current = window.setTimeout(() => {
        longPressedRef.current = true;
        const rect = container.getBoundingClientRect();
        const point = leaflet.point(ev.clientX - rect.left, ev.clientY - rect.top);
        const ll = map.containerPointToLatLng(point);
        const [wlat, wlng] = unproj(ll.lat, ll.lng);
        if (navigator.vibrate) navigator.vibrate(12);
        setLongPressMenu({ x: ev.clientX - rect.left, y: ev.clientY - rect.top, lat: wlat, lng: wlng });
      }, 550);
    };
    const onUp = () => clearTimer();
    container.addEventListener("pointerdown", onDown);
    container.addEventListener("pointerup", onUp);
    container.addEventListener("pointercancel", onUp);
    container.addEventListener("pointermove", (ev) => {
      if (ev.buttons) clearTimer();
    });

    return () => {
      clearTimer();
      container.removeEventListener("pointerdown", onDown);
      container.removeEventListener("pointerup", onUp);
      container.removeEventListener("pointercancel", onUp);
      map.remove();
      mapRef.current = null;
    };
  }, [leaflet, unproj]);

  // ---------- 底图 ----------
  useEffect(() => {
    if (!leaflet || !mapRef.current) return;
    const map = mapRef.current;
    if (baseRef.current) {
      map.removeLayer(baseRef.current);
      baseRef.current = null;
    }
    let layer: LeafletTypes.Layer;
    if (baseKey === "sat") {
      const imagery = leaflet.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        { maxZoom: 19, crossOrigin: true },
      );
      const labels = leaflet.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
        { maxZoom: 19, opacity: 0.9 },
      );
      layer = leaflet.layerGroup([imagery, labels]);
    } else if (baseKey === "amap") {
      const keySuffix = amapKey ? `&key=${encodeURIComponent(amapKey)}` : "";
      layer = leaflet.tileLayer(
        `https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}${keySuffix}`,
        { subdomains: ["1", "2", "3", "4"], maxZoom: 18 },
      );
    } else {
      const keySuffix = amapKey ? `&key=${encodeURIComponent(amapKey)}` : "";
      const imagery = leaflet.tileLayer(
        `https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}${keySuffix}`,
        { subdomains: ["1", "2", "3", "4"], maxZoom: 18 },
      );
      const labels = leaflet.tileLayer(
        `https://webst0{s}.is.autonavi.com/appmaptile?style=4&x={x}&y={y}&z={z}${keySuffix}`,
        { subdomains: ["1", "2", "3", "4"], maxZoom: 18, opacity: 0.85 },
      );
      layer = leaflet.layerGroup([imagery, labels]);
    }
    layer.addTo(map);
    baseRef.current = layer;
  }, [leaflet, baseKey, amapKey]);

  // ---------- 快捷地点：飞过去 ----------
  const flyToPlace = useCallback(
    (place: QuickPlace) => {
      if (!mapRef.current) return;
      const [lat, lng] = proj(place.lat, place.lng);
      mapRef.current.flyTo([lat, lng], place.zoom || 14, { animate: true, duration: 0.8 });
      setPlaceId(place.id);
      setCity(cityOf(place.lat, place.lng));
      setSheet(null);
      setPanel("none");
    },
    [proj],
  );

  const updatePlaces = useCallback((next: QuickPlace[]) => {
    const list = next.slice(0, MAX_QUICK_PLACES);
    setPlaces(list);
    saveQuickPlaces(list);
  }, []);

  const addPlaceFromView = useCallback(() => {
    if (!mapRef.current || places.length >= MAX_QUICK_PLACES) return;
    const center = mapRef.current.getCenter();
    const [wlat, wlng] = unproj(center.lat, center.lng);
    const label = newPlaceName.trim() || `地点 ${places.length + 1}`;
    const place: QuickPlace = {
      id: newPlaceId(),
      label: label.slice(0, 10),
      lat: wlat,
      lng: wlng,
      zoom: Math.round(mapRef.current.getZoom() * 10) / 10,
    };
    updatePlaces([...places, place]);
    setNewPlaceName("");
    setPlaceFocus(place.id);
  }, [places, newPlaceName, updatePlaces, unproj]);

  // ---------- 角色点 ----------
  useEffect(() => {
    if (!leaflet || !mapRef.current || !markRef.current) return;
    const group = markRef.current;
    group.clearLayers();

    clusters.forEach(cluster => {
      const [clat, clng] = proj(cluster.lat, cluster.lng);
      const many = cluster.members.length > 1;
      const jittered = cluster.members.map((member, idx) => {
        if (!many) return { member, lat: clat, lng: clng };
        const angle = (Math.PI * 2 * idx) / cluster.members.length;
        const r = 0.00011 + 0.00002 * idx;
        return { member, lat: clat + Math.sin(angle) * r, lng: clng + Math.cos(angle) * r };
      });

      jittered.forEach(({ member, lat, lng }) => {
        const icon = leaflet.divIcon({
          className: "rm-pin-wrap",
          html: `<div class="rm-pin rm-pin--${member.acc}"><span>${escapeHtml(member.initial)}</span></div>`,
          iconSize: [30, 30],
          iconAnchor: [15, 15],
        });
        const marker = leaflet.marker([lat, lng], { icon, keyboard: false });
        marker.on("click", () => {
          setSheet(cluster);
          setLongPressMenu(null);
        });
        marker.addTo(group);
      });

      if (many) {
        const badge = leaflet.divIcon({
          className: "rm-cluster-wrap",
          html: `<div class="rm-cluster">×${cluster.members.length}</div>`,
          iconSize: [34, 18],
          iconAnchor: [-6, 26],
        });
        leaflet.marker([clat, clng], { icon: badge, interactive: false }).addTo(group);
      }

      // 街道推算画 ±80m 圈，区域级画 ±300m 圈
      if (cluster.acc === "street" || cluster.acc === "area") {
        const radius = cluster.acc === "street" ? 80 : 300;
        leaflet
          .circle([clat, clng], {
            radius,
            color: "#8fd0ff",
            weight: 1,
            opacity: 0.5,
            fillColor: "#8fd0ff",
            fillOpacity: 0.06,
          })
          .addTo(group);
      }
    });
  }, [leaflet, clusters, proj]);

  // ---------- 我 ----------
  useEffect(() => {
    if (!leaflet || !mapRef.current) return;
    const [lat, lng] = proj(actualMe.lat, actualMe.lng);
    if (meRef.current) {
      meRef.current.setLatLng([lat, lng]);
      return;
    }
    const icon = leaflet.divIcon({
      className: "rm-me-wrap",
      html: `<div class="rm-me"><span class="rm-me-dot"></span></div>`,
      iconSize: [26, 26],
      iconAnchor: [13, 13],
    });
    meRef.current = leaflet.marker([lat, lng], { icon, interactive: false, zIndexOffset: 800 }).addTo(mapRef.current);
  }, [leaflet, actualMe, proj]);

  // ---------- 搜索 ----------
  const runSearch = useCallback(async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setSearchNote("");
    setResults([]);
    try {
      if (amapKey) {
        const url = `https://restapi.amap.com/v3/place/text?key=${encodeURIComponent(amapKey)}&keywords=${encodeURIComponent(
          q,
        )}&city=${CITY_CODE[city]}&offset=8&page=1`;
        const res = await fetch(url);
        const json = (await res.json()) as { status?: string; pois?: { name: string; location: string }[] };
        if (json.status === "1" && json.pois?.length) {
          setResults(
            json.pois
              .map(poi => {
                const [lngStr, latStr] = poi.location.split(",");
                const [wlat, wlng] = gcj2wgs(parseFloat(latStr), parseFloat(lngStr));
                return { name: poi.name, lat: wlat, lng: wlng };
              })
              .filter(r => Number.isFinite(r.lat) && Number.isFinite(r.lng)),
          );
        } else {
          setSearchNote(amapKey ? "高德没搜到，可换个关键词" : "");
        }
      } else {
        const center = MAP_CITIES[city].center;
        const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&lat=${center[0]}&lon=${center[1]}`;
        const res = await fetch(url);
        const json = (await res.json()) as {
          features?: { geometry: { coordinates: [number, number] }; properties: { name?: string; city?: string; street?: string } }[];
        };
        const list = (json.features ?? [])
          .map(f => ({
            name: f.properties.name || f.properties.street || f.properties.city || q,
            lat: f.geometry.coordinates[1],
            lng: f.geometry.coordinates[0],
          }))
          .filter(r => Number.isFinite(r.lat) && Number.isFinite(r.lng));
        setResults(list);
        if (!list.length) setSearchNote("没搜到，试试更完整的门牌或英文名");
      }
    } catch {
      setSearchNote("网络不通，稍后再试");
    } finally {
      setSearching(false);
    }
  }, [query, amapKey, city]);

  const focusResult = useCallback(
    (lat: number, lng: number) => {
      if (!leaflet || !mapRef.current || !pickerRef.current) return;
      const [plat, plng] = proj(lat, lng);
      mapRef.current.setView([plat, plng], 16, { animate: true });
      pickerRef.current.clearLayers();
      leaflet
        .marker([plat, plng], {
          icon: leaflet.divIcon({
            className: "rm-pick-wrap",
            html: `<div class="rm-pick"></div>`,
            iconSize: [22, 22],
            iconAnchor: [11, 11],
          }),
        })
        .addTo(pickerRef.current);
      setMe(prev => ({ ...prev, mode: "free", lat, lng, pinned: true }));
      setPanel("none");
      setCity(cityOf(lat, lng));
    },
    [leaflet, proj],
  );

  const onPreviewDay = (dateIso: string) => {
    setDay(dateIso);
    setPanel("none");
  };

  // ---------- 面板 ----------
  const monthCells = useMemo(() => buildMonthCells(day, datesWithData), [day, datesWithData]);

  const followName = me.mode === "follow" && me.targetId ? dataset?.chars.find(c => c.id === me.targetId)?.name : "";

  return (
    <div className="rm-root">
      <style>{CSS_TEXT}</style>
      <div ref={mapElRef} className="rm-map" />

      <div className="rm-topbar">
        <button className="rm-icon-btn" onClick={onClose} aria-label="返回">
          ‹
        </button>
        <div className="rm-title">实地</div>
        <div className="rm-cities">
          {places.map(place => (
            <button
              key={place.id}
              className={`rm-chip ${placeId === place.id ? "is-on" : ""}`}
              onClick={() => flyToPlace(place)}
              onContextMenu={e => {
                e.preventDefault();
                setPlaceFocus(place.id);
                setPanel("places");
              }}
            >
              {place.label}
            </button>
          ))}
          <button
            className="rm-chip rm-chip-add"
            onClick={() => {
              setPlaceFocus(null);
              setPanel(panel === "places" ? "none" : "places");
            }}
            aria-label="快捷地点"
          >
            ＋
          </button>
        </div>
      </div>

      <div className="rm-floatcol">
        <button className="rm-icon-btn" onClick={() => setPanel(panel === "search" ? "none" : "search")} aria-label="搜地点">
          ⌕
        </button>
        <button
          className="rm-icon-btn"
          onClick={() => {
            setPanel("none");
            if (!mapRef.current) return;
            const [lat, lng] = proj(me.lat, me.lng);
            mapRef.current.flyTo([lat, lng], 16, { animate: true });
            setCity(cityOf(me.lat, me.lng));
          }}
          aria-label="回到我"
        >
          ◎
        </button>
        <button className="rm-icon-btn" onClick={() => setPanel(panel === "books" ? "none" : "books")} aria-label="世界书">
          ◱
        </button>
        <button className="rm-icon-btn" onClick={() => setPanel(panel === "settings" ? "none" : "settings")} aria-label="设置">
          ⚙
        </button>
      </div>

      <div className="rm-timeline">
        <button className="rm-daybtn" onClick={() => setPanel(panel === "calendar" ? "none" : "calendar")}>
          <b>{day.slice(5).replace("-", "/")}</b>
          <span>{weekdayLabel(day)}</span>
        </button>
        <div className="rm-weeklabel">
          {week[0].slice(5).replace("-", "/")} – {week[6].slice(5).replace("-", "/")} · 周一到周日
        </div>
        <div className="rm-time">
          <span className="rm-now">{minToTime(minute)}</span>
          <input
            className="rm-slider"
            type="range"
            min={TMIN}
            max={TMAX}
            step={5}
            value={minute}
            onChange={e => setMinute(parseInt(e.target.value, 10))}
          />
        </div>
        <div className="rm-me-row">
          <span className="rm-me-label">
            {me.mode === "follow" ? `跟随 · ${followName || "—"}` : me.pinned ? "我 · 已放置" : "我 · 未放置"}
          </span>
          <button
            className="rm-mini"
            onClick={() => setMe(prev => ({ ...prev, mode: prev.mode === "follow" ? "free" : "free", targetId: undefined }))}
          >
            自由行动
          </button>
        </div>
      </div>

      {panel === "calendar" && (
        <div className="rm-panel rm-cal">
          <div className="rm-cal-head">
            <button className="rm-mini" onClick={() => shiftMonth(day, -1, setDay)}>
              ‹
            </button>
            <span>{day.slice(0, 7).replace("-", " 年 ")} 月</span>
            <button className="rm-mini" onClick={() => shiftMonth(day, 1, setDay)}>
              ›
            </button>
          </div>
          <div className="rm-cal-week">
            {["一", "二", "三", "四", "五", "六", "日"].map(w => (
              <span key={w}>{w}</span>
            ))}
          </div>
          <div className="rm-cal-grid">
            {monthCells.map(cell => (
              <button
                key={cell.iso}
                className={`rm-cal-cell ${cell.iso === day ? "is-on" : ""} ${cell.inMonth ? "" : "is-out"}`}
                onClick={() => onPreviewDay(cell.iso)}
              >
                {cell.dom}
                {datesWithData.has(cell.iso) && <i className="rm-dot" />}
              </button>
            ))}
          </div>
          <div className="rm-panel-note">选哪天，就把那天所在周（周一–周日）排在时间轴上。</div>
        </div>
      )}

      {panel === "places" && (
        <div className="rm-panel rm-places">
          <div className="rm-panel-title">
            快捷地点 <span className="rm-places-count">{places.length} / {MAX_QUICK_PLACES}</span>
          </div>
          <div className="rm-panel-note">点顶上的胶囊就是飞到这里；改名、搬位置、删掉都在这里。</div>
          <div className="rm-place-list">
            {places.map(place => (
              <div className="rm-row rm-place-row" key={place.id}>
                <input
                  className="rm-input rm-place-name"
                  value={place.label}
                  maxLength={10}
                  onChange={e => {
                    const label = e.target.value;
                    updatePlaces(places.map(p => (p.id === place.id ? { ...p, label } : p)));
                    if (place.label) setPlaceFocus(place.id);
                  }}
                  onBlur={() => {
                    if (!place.label.trim()) {
                      updatePlaces(places.map(p => (p.id === place.id ? { ...p, label: CITY_LABEL[cityOf(p.lat, p.lng)] } : p)));
                    }
                  }}
                />
                <button className="rm-mini" onClick={() => flyToPlace(place)}>去</button>
                <button
                  className="rm-mini"
                  onClick={() => {
                    if (!mapRef.current) return;
                    const center = mapRef.current.getCenter();
                    const [wlat, wlng] = unproj(center.lat, center.lng);
                    const zoom = Math.round(mapRef.current.getZoom() * 10) / 10;
                    updatePlaces(places.map(p => (p.id === place.id ? { ...p, lat: wlat, lng: wlng, zoom } : p)));
                  }}
                >
                  改到当前视图
                </button>
                <button
                  className="rm-mini rm-danger"
                  disabled={places.length <= 1}
                  onClick={() => {
                    const next = places.filter(p => p.id !== place.id);
                    updatePlaces(next);
                    if (placeId === place.id && next[0]) setPlaceId(next[0].id);
                  }}
                >
                  删
                </button>
              </div>
            ))}
          </div>
          <div className="rm-row">
            <input
              className="rm-input"
              placeholder="新快捷地点名，如 中环 / 家 / 学校"
              value={newPlaceName}
              onChange={e => setNewPlaceName(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter") addPlaceFromView();
              }}
            />
            <button className="rm-mini" onClick={addPlaceFromView} disabled={places.length >= MAX_QUICK_PLACES}>
              存当前视图
            </button>
          </div>
          {placeFocus && <div className="rm-panel-note">正在编辑：{places.find(p => p.id === placeFocus)?.label ?? ""}</div>}
        </div>
      )}

      {panel === "books" && (
        <div className="rm-panel rm-books">
          <div className="rm-panel-title">世界书挂载</div>
          <div className="rm-panel-note">只作为设定上下文挂着，不参与坐标解析。</div>
          <div className="rm-book-list">
            {books.length === 0 && <div className="rm-empty">还没挂载世界书</div>}
            {books.map(name => (
              <div className="rm-book" key={name}>
                <span>📖 {name}</span>
                <button className="rm-mini" onClick={() => setBooks(prev => prev.filter(b => b !== name))}>
                  卸下
                </button>
              </div>
            ))}
          </div>
          <div className="rm-row">
            <input
              className="rm-input"
              placeholder="输入世界书名"
              value={newBook}
              onChange={e => setNewBook(e.target.value)}
            />
            <button
              className="rm-mini"
              onClick={() => {
                const name = newBook.trim();
                if (!name) return;
                setBooks(prev => {
                  const next = prev.includes(name) ? prev : [...prev, name];
                  if (typeof window !== "undefined") localStorage.setItem(BOOKS_STORAGE, JSON.stringify(next));
                  return next;
                });
                setNewBook("");
              }}
            >
              挂载
            </button>
          </div>
        </div>
      )}

      {panel === "settings" && (
        <div className="rm-panel rm-settings">
          <div className="rm-panel-title">设置</div>
          <div className="rm-label">底图</div>
          <div className="rm-row">
            {BASE_OPTIONS.map(opt => (
              <button
                key={opt.key}
                className={`rm-chip ${baseKey === opt.key ? "is-on" : ""}`}
                onClick={() => setBaseKey(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="rm-label">高德 Key（只存本机，换人换设备各填各的）</div>
          <div className="rm-row">
            <input
              className="rm-input"
              placeholder="粘贴 Web 服务 Key"
              value={amapKey}
              onChange={e => {
                setAmapKey(e.target.value.trim());
                if (typeof window !== "undefined") localStorage.setItem(AMAP_KEY_STORAGE, e.target.value.trim());
              }}
            />
          </div>
          <div className="rm-label">跟着谁移动</div>
          <div className="rm-row rm-wrap">
            <button
              className={`rm-chip ${me.mode === "free" ? "is-on" : ""}`}
              onClick={() => setMe(prev => ({ ...prev, mode: "free", targetId: undefined }))}
            >
              自由行动
            </button>
            {(dataset?.chars ?? []).slice(0, 12).map(char => (
              <button
                key={char.id}
                className={`rm-chip ${me.mode === "follow" && me.targetId === char.id ? "is-on" : ""}`}
                onClick={() => setMe(prev => ({ ...prev, mode: "follow", targetId: char.id }))}
              >
                {char.name}
              </button>
            ))}
          </div>
          <label className="rm-check">
            <input type="checkbox" checked={includeIdle} onChange={e => setIncludeIdle(e.target.checked)} />
            显示空闲角色（按常驻地点）
          </label>
        </div>
      )}

      {panel === "search" && (
        <div className="rm-panel rm-search">
          <div className="rm-row">
            <input
              className="rm-input"
              placeholder={amapKey ? "搜地点（高德）" : "搜地点（免 Key 兜底）"}
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter") void runSearch();
              }}
            />
            <button className="rm-mini" onClick={() => void runSearch()} disabled={searching}>
              {searching ? "…" : "搜"}
            </button>
          </div>
          {searchNote && <div className="rm-panel-note">{searchNote}</div>}
          <div className="rm-result-list">
            {results.map((item, idx) => (
              <button key={`${item.name}-${idx}`} className="rm-result" onClick={() => focusResult(item.lat, item.lng)}>
                <span>{item.name}</span>
                <em>
                  {item.lat.toFixed(4)}, {item.lng.toFixed(4)}
                </em>
              </button>
            ))}
          </div>
        </div>
      )}

      {longPressMenu && (
        <div className="rm-longmenu" style={{ left: longPressMenu.x, top: longPressMenu.y }}>
          <button
            onClick={() => {
              if (!mapRef.current) return;
              setMe({ mode: "free", lat: longPressMenu.lat, lng: longPressMenu.lng, pinned: true });
              setCity(cityOf(longPressMenu.lat, longPressMenu.lng));
              setLongPressMenu(null);
            }}
          >
            把「我」放在这里
          </button>
          <button
            onClick={() => {
              setMe(prev => ({ ...prev, mode: "follow", targetId: nearestCharId(points, longPressMenu.lat, longPressMenu.lng) }));
              setLongPressMenu(null);
            }}
          >
            钉一个最近的人
          </button>
          <button onClick={() => setLongPressMenu(null)}>取消</button>
        </div>
      )}

      {sheet && (
        <div className="rm-sheet" onClick={() => setSheet(null)}>
          <div className="rm-sheet-body" onClick={e => e.stopPropagation()}>
            <div className="rm-sheet-head">
              <b>{sheet.place}</b>
              <span className="rm-acc">{ACC_LABEL[sheet.acc]}</span>
            </div>
            <div className="rm-sheet-note">{minToTime(minute)} 这一刻 · {sheet.members.length} 人</div>
            {sheet.members.map(member => (
              <div className="rm-person" key={member.id}>
                <span className="rm-avatar">{member.avatar ? <img src={member.avatar} alt="" /> : member.initial}</span>
                <span className="rm-person-name">{member.charName}</span>
                <span className="rm-person-title">
                  {member.emoji ? `${member.emoji} ` : ""}
                  {member.title}
                </span>
                <button
                  className="rm-mini"
                  onClick={() => {
                    setMe(prev => ({ ...prev, mode: "follow", targetId: member.charId }));
                    setSheet(null);
                  }}
                >
                  跟随
                </button>
              </div>
            ))}
            <button className="rm-sheet-close" onClick={() => setSheet(null)}>
              收起
            </button>
          </div>
        </div>
      )}

      <div className="rm-legend">
        <span><i className="rm-pin rm-pin--building" /> 楼栋</span>
        <span><i className="rm-pin rm-pin--street" /> 街道推算</span>
        <span><i className="rm-pin rm-pin--area" /> 区域</span>
        <span><i className="rm-me"><span className="rm-me-dot" /></i> 我</span>
      </div>
    </div>
  );
}

function nearestCharId(points: RealPoint[], lat: number, lng: number): string | undefined {
  let best: RealPoint | undefined;
  let bestDist = Infinity;
  for (const p of points) {
    const d = (p.lat - lat) ** 2 + (p.lng - lng) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best?.charId;
}

function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string);
}

function shiftMonth(dayIso: string, delta: number, apply: (iso: string) => void) {
  const d = new Date(`${dayIso}T00:00:00`);
  const target = new Date(d.getFullYear(), d.getMonth() + delta, 1);
  apply(`${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-01`);
}

function buildMonthCells(dayIso: string, datesWithData: Set<string>) {
  const base = new Date(`${dayIso}T00:00:00`);
  const year = base.getFullYear();
  const month = base.getMonth();
  const first = new Date(year, month, 1);
  const startOffset = (first.getDay() + 6) % 7; // 周一开头
  const cells: { iso: string; dom: number; inMonth: boolean; hasData: boolean }[] = [];
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(year, month, 1 - startOffset + i);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    cells.push({ iso, dom: d.getDate(), inMonth: d.getMonth() === month, hasData: datesWithData.has(iso) });
  }
  return cells;
}

const CSS_TEXT = `
.rm-root{position:absolute;inset:0;overflow:hidden;background:#0b0f14;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#eef3f8}
.rm-map{position:absolute;inset:0}
.leaflet-container{background:#0b0f14}
.rm-topbar{position:absolute;top:44px;left:0;right:0;display:flex;align-items:center;justify-content:space-between;padding:0 14px;z-index:600;pointer-events:none}
.rm-topbar>*{pointer-events:auto}
.rm-title{position:absolute;left:50%;top:6px;transform:translateX(-50%);font-size:15px;letter-spacing:.24em;color:rgba(255,255,255,.86)}
.rm-cities{display:flex;gap:6px;max-width:56vw;overflow-x:auto;scrollbar-width:none}
.rm-cities::-webkit-scrollbar{display:none}
.rm-chip{flex:0 0 auto;white-space:nowrap}
.rm-chip-add{padding:5px 10px;color:rgba(255,255,255,.62);border-style:dashed}
.rm-places{top:150px;bottom:252px;overflow:auto}
.rm-places-count{font-size:10px;color:rgba(255,255,255,.4);margin-left:6px}
.rm-place-list{display:flex;flex-direction:column;gap:6px;margin:8px 0;max-height:38vh;overflow-y:auto}
.rm-place-row{gap:5px}
.rm-place-name{flex:1 1 80px;min-width:64px}
.rm-danger{color:#f0a9a9;border-color:rgba(240,169,169,.32)}
.rm-chip{background:rgba(20,26,34,.62);border:1px solid rgba(255,255,255,.12);color:rgba(255,255,255,.72);border-radius:999px;padding:5px 11px;font-size:12px;backdrop-filter:blur(14px)}
.rm-chip.is-on{background:rgba(255,255,255,.9);color:#10161d;border-color:transparent}
.rm-icon-btn{width:38px;height:38px;border-radius:13px;background:rgba(20,26,34,.62);border:1px solid rgba(255,255,255,.12);color:rgba(255,255,255,.85);font-size:17px;line-height:1;backdrop-filter:blur(14px);display:flex;align-items:center;justify-content:center}
.rm-floatcol{position:absolute;right:12px;bottom:276px;display:flex;flex-direction:column;gap:8px;z-index:600}
.rm-timeline{position:absolute;left:12px;right:12px;bottom:104px;padding:10px 12px 8px;border-radius:18px;background:rgba(16,21,28,.72);border:1px solid rgba(255,255,255,.1);backdrop-filter:blur(18px);z-index:600;display:grid;grid-template-columns:auto 1fr;gap:6px 10px;align-items:center}
.rm-daybtn{display:flex;flex-direction:column;align-items:flex-start;gap:1px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:5px 10px;color:#fff}
.rm-daybtn b{font-size:15px;font-weight:600}
.rm-daybtn span{font-size:10px;color:rgba(255,255,255,.55)}
.rm-weeklabel{font-size:11px;color:rgba(255,255,255,.5);text-align:right}
.rm-time{grid-column:1 / -1;display:flex;align-items:center;gap:10px}
.rm-now{font-size:12px;color:#9fd6ff;min-width:44px;font-variant-numeric:tabular-nums}
.rm-slider{flex:1;-webkit-appearance:none;height:3px;border-radius:3px;background:linear-gradient(90deg,rgba(159,214,255,.85),rgba(255,255,255,.16));outline:none}
.rm-slider::-webkit-slider-thumb{-webkit-appearance:none;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.45)}
.rm-me-row{grid-column:1 / -1;display:flex;align-items:center;justify-content:space-between}
.rm-me-label{font-size:11px;color:rgba(255,255,255,.6)}
.rm-mini{background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.14);color:#fff;border-radius:9px;padding:3px 9px;font-size:11px}
.rm-mini:disabled{opacity:.5}
.rm-panel{position:absolute;left:12px;right:12px;z-index:700;border-radius:18px;background:rgba(16,21,28,.9);border:1px solid rgba(255,255,255,.12);backdrop-filter:blur(22px);padding:12px;color:#eef3f8;box-shadow:0 18px 46px rgba(0,0,0,.5)}
.rm-cal{bottom:206px;max-height:46vh;overflow:auto}
.rm-books{top:158px;bottom:252px;overflow:auto}
.rm-settings{top:152px;bottom:252px;overflow:auto}
.rm-search{top:86px;max-height:44vh;overflow:auto}
.rm-panel-title{font-size:13px;letter-spacing:.08em;margin-bottom:6px}
.rm-panel-note{font-size:11px;color:rgba(255,255,255,.45);line-height:1.5;margin:6px 0}
.rm-cal-head{display:flex;align-items:center;justify-content:space-between;font-size:12px;margin-bottom:8px}
.rm-cal-week{display:grid;grid-template-columns:repeat(7,1fr);font-size:10px;color:rgba(255,255,255,.4);text-align:center;margin-bottom:4px}
.rm-cal-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:3px}
.rm-cal-cell{position:relative;height:34px;border-radius:10px;background:transparent;border:1px solid transparent;color:rgba(255,255,255,.8);font-size:12px}
.rm-cal-cell.is-out{color:rgba(255,255,255,.22)}
.rm-cal-cell.is-on{background:rgba(255,255,255,.92);color:#111821;font-weight:600}
.rm-dot{position:absolute;left:50%;bottom:5px;transform:translateX(-50%);width:4px;height:4px;border-radius:50%;background:#e8c479}
.rm-cal-cell.is-on .rm-dot{background:#c99a2e}
.rm-row{display:flex;align-items:center;gap:8px;margin:6px 0}
.rm-wrap{flex-wrap:wrap}
.rm-input{flex:1;min-width:0;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:7px 10px;font-size:12px;color:#fff;outline:none}
.rm-label{font-size:11px;color:rgba(255,255,255,.42);margin-top:8px}
.rm-check{display:flex;align-items:center;gap:8px;font-size:12px;color:rgba(255,255,255,.7);margin-top:10px}
.rm-book-list{display:flex;flex-direction:column;gap:6px}
.rm-book{display:flex;align-items:center;justify-content:space-between;font-size:12px;background:rgba(255,255,255,.05);border-radius:10px;padding:7px 10px}
.rm-empty{font-size:11px;color:rgba(255,255,255,.35)}
.rm-result-list{display:flex;flex-direction:column;gap:4px;margin-top:6px}
.rm-result{display:flex;flex-direction:column;align-items:flex-start;background:rgba(255,255,255,.05);border:none;border-radius:10px;padding:7px 10px;color:#fff;text-align:left}
.rm-result em{font-style:normal;font-size:10px;color:rgba(255,255,255,.4);margin-top:2px}
.rm-pin-wrap,.rm-cluster-wrap,.rm-me-wrap,.rm-pick-wrap{background:transparent;border:none}
.rm-pin{width:27px;height:27px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:11px;color:#0d1219;font-weight:600;background:rgba(255,255,255,.94);box-shadow:0 4px 12px rgba(0,0,0,.45)}
.rm-pin--street{background:rgba(190,225,255,.9);border:1.5px dashed rgba(255,255,255,.9)}
.rm-pin--area{background:rgba(160,190,220,.62);color:#f2f7ff}
.rm-pin--route{background:rgba(255,226,168,.9)}
.rm-cluster{background:rgba(12,18,26,.86);border:1px solid rgba(255,255,255,.4);color:#fff;font-size:10px;border-radius:9px;padding:1px 5px;white-space:nowrap}
.rm-me{width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;border:1.5px solid rgba(255,255,255,.92);background:rgba(255,255,255,.12);box-shadow:0 0 0 6px rgba(255,255,255,.08)}
.rm-me-dot{width:9px;height:9px;border-radius:50%;background:#fff;box-shadow:0 0 8px rgba(160,220,255,.9)}
.rm-pick{width:20px;height:20px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:#ffd166;box-shadow:0 3px 10px rgba(0,0,0,.5)}
.rm-longmenu{position:absolute;z-index:900;display:flex;flex-direction:column;background:rgba(14,19,26,.94);border:1px solid rgba(255,255,255,.14);border-radius:14px;padding:4px;backdrop-filter:blur(18px);box-shadow:0 14px 40px rgba(0,0,0,.55)}
.rm-longmenu button{background:transparent;border:none;color:#eef3f8;font-size:12px;padding:8px 12px;text-align:left;border-radius:10px}
.rm-longmenu button:hover{background:rgba(255,255,255,.08)}
.rm-sheet{position:absolute;inset:0;z-index:950;background:rgba(4,8,12,.42);display:flex;align-items:flex-end}
.rm-sheet-body{width:100%;max-height:62%;overflow:auto;background:rgba(15,20,27,.96);border-radius:22px 22px 0 0;border-top:1px solid rgba(255,255,255,.12);padding:16px 16px 26px;backdrop-filter:blur(24px)}
.rm-sheet-head{display:flex;align-items:center;justify-content:space-between;font-size:14px}
.rm-acc{font-size:10px;color:rgba(255,255,255,.45);border:1px solid rgba(255,255,255,.16);border-radius:999px;padding:2px 8px}
.rm-sheet-note{font-size:11px;color:rgba(255,255,255,.42);margin:4px 0 10px}
.rm-person{display:flex;align-items:center;gap:8px;padding:8px 0;border-top:1px solid rgba(255,255,255,.06)}
.rm-avatar{width:26px;height:26px;border-radius:50%;background:rgba(255,255,255,.14);display:flex;align-items:center;justify-content:center;font-size:11px;overflow:hidden;flex:none}
.rm-avatar img{width:100%;height:100%;object-fit:cover}
.rm-person-name{font-size:12px;flex:none}
.rm-person-title{font-size:11px;color:rgba(255,255,255,.5);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rm-sheet-close{width:100%;margin-top:12px;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.14);color:#fff;border-radius:12px;padding:9px;font-size:12px}
.rm-legend{position:absolute;left:12px;bottom:80px;display:flex;gap:8px;font-size:10px;color:rgba(255,255,255,.55);z-index:590}
.rm-legend span{display:flex;align-items:center;gap:4px}
.rm-legend i{display:inline-block;width:10px;height:10px;border-radius:50%}
.rm-legend .rm-me{width:12px;height:12px;box-shadow:none}
`;
