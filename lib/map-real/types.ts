import type { Acc } from "./place-rules";
import type { MapCityKey } from "./geo";

export type RealChar = {
  id: string;
  name: string;
  initial: string;
  avatar?: string | null;
  /** 本周日程里出现最多的地点（作为常驻地） */
  home?: string;
};

export type RealSchedule = {
  id: string;
  charId: string;
  date: string; // YYYY-MM-DD
  startMin: number;
  endMin: number;
  place: string; // 已取“｜”前半段
  title: string;
  emoji?: string;
  colorKey?: string;
};

/** 某一时刻在地图上落下来的一个点 */
export type RealPoint = {
  id: string;
  charId: string;
  charName: string;
  initial: string;
  avatar?: string | null;
  lat: number;
  lng: number;
  acc: Acc;
  place: string;
  title: string;
  emoji?: string;
  city: MapCityKey;
  scheduleId?: string;
};

export type MeMode = "free" | "follow";

export type MeState = {
  mode: MeMode;
  lat: number;
  lng: number;
  /** 跟随目标角色 id */
  targetId?: string;
  pinned: boolean;
};

export type BaseKey = "sat" | "amap" | "amapSat" | "gaode";
