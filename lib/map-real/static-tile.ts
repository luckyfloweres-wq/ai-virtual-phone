/**
 * 给聊天里的位置卡取一张卫星瓦片当底图（不起 leaflet、不加载第三方 SDK）。
 * 用的是地图 App 同一个瓦片源，所以卡片和实地看起来是同一块地。
 */

const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile";

export function satelliteTileUrl(lat: number, lng: number, zoom = 15): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return "";
  const n = Math.pow(2, zoom);
  const x = Math.floor(((lng + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return `${ESRI}/${zoom}/${y}/${x}`;
}

/** 打开「实地」定位到某个点：交给桌面壳处理（聊天层不需要知道 App 怎么起） */
export const OPEN_MAP_EVENT = "smallphone:open-map";

export type OpenMapDetail = { lat: number; lng: number; name?: string; addr?: string };

export function openMapAt(detail: OpenMapDetail): boolean {
  if (typeof window === "undefined") return false;
  if (!Number.isFinite(detail.lat) || !Number.isFinite(detail.lng)) return false;
  window.dispatchEvent(new CustomEvent<OpenMapDetail>(OPEN_MAP_EVENT, { detail }));
  return true;
}
