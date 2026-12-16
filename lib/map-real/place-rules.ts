import type { MapCityKey } from "./geo";

/** 地址精度分档：楼栋 > 街道推算 > 区域 > 在途 > 未知 */
export type Acc = "building" | "street" | "area" | "route" | "unknown";

export type Rule = {
  /** 匹配正则（对“地点”原文小写化后测试） */
  re: RegExp;
  lat: number;
  lng: number;
  acc: Acc;
  /** 规范地点名（用于展示与聚合） */
  canon: string;
  city: MapCityKey;
};

/**
 * 规则表：越具体的放前面。
 * 坐标统一 WGS-84（高德 GCJ-02 底图渲染时由 geo.ts 转换）。
 */
export const PLACE_RULES: Rule[] = [
  // ---- 在途 / 跨城 ----
  { re: /(沪|上海).{0,4}(无锡|锡)|(无锡|锡).{0,4}(沪|上海)/, lat: 31.3986, lng: 120.8598, acc: "route", canon: "沪锡之间", city: "wx" },
  { re: /虹桥(机场|t2|站)?/, lat: 31.1979, lng: 121.3363, acc: "building", canon: "虹桥机场", city: "sh" },
  { re: /浦东(机场|t\d)?|浦东国际机场/, lat: 31.1443, lng: 121.8083, acc: "building", canon: "浦东机场", city: "sh" },
  { re: /(马己仙峡道|马己仙峡).{0,6}机场|机场.{0,6}(马己仙峡)/, lat: 22.2781, lng: 114.1536, acc: "route", canon: "马己仙峡道→机场", city: "hk" },
  { re: /(武康路|武康大楼).{0,6}浦东|浦东.{0,6}武康/, lat: 31.2035, lng: 121.4409, acc: "route", canon: "武康路→浦东", city: "sh" },
  { re: /bfc.{0,6}黄浦|黄浦.{0,6}bfc/, lat: 31.2327, lng: 121.4869, acc: "route", canon: "BFC→黄浦", city: "sh" },
  { re: /(港大|香港大学).{0,6}坚道|坚道.{0,6}港大/, lat: 22.2825, lng: 114.1472, acc: "route", canon: "港大→坚道", city: "hk" },
  { re: /坚道.{0,6}中环|中环.{0,6}坚道/, lat: 22.2818, lng: 114.1553, acc: "route", canon: "坚道→中环", city: "hk" },
  { re: /法兰克福|frankfurt/, lat: 50.1109, lng: 8.6821, acc: "area", canon: "法兰克福", city: "hk" },

  // ---- 港岛 · 住宅（半山） ----
  { re: /马己仙峡道\s*1\s*号|马己仙峡道一号|嘉慧园/, lat: 22.27416, lng: 114.1573, acc: "building", canon: "马己仙峡道1号", city: "hk" },
  { re: /马己仙峡道\s*27\s*号/, lat: 22.26909, lng: 114.16613, acc: "building", canon: "马己仙峡道27号", city: "hk" },
  { re: /马己仙峡道\s*12\s*号|马己仙峡道/, lat: 22.27202, lng: 114.16104, acc: "street", canon: "马己仙峡道", city: "hk" },
  { re: /干德道\s*68\s*号|华星阁/, lat: 22.28176, lng: 114.14369, acc: "building", canon: "干德道68号", city: "hk" },
  { re: /干德道\s*39\s*号|干德道/, lat: 22.281, lng: 114.1457, acc: "street", canon: "干德道", city: "hk" },
  { re: /坚道\s*16\s*号|主教座堂/, lat: 22.27911, lng: 114.15388, acc: "building", canon: "坚道16号", city: "hk" },
  { re: /坚道\s*68\s*号|坚道/, lat: 22.2806, lng: 114.153, acc: "street", canon: "坚道", city: "hk" },
  { re: /地利根德|地利根德里/, lat: 22.2755, lng: 114.155, acc: "street", canon: "地利根德", city: "hk" },
  { re: /乐活道\s*19|乐活道19/, lat: 22.27254, lng: 114.1849, acc: "building", canon: "乐活道19号", city: "hk" },
  { re: /乐活道\s*42|乐活道42/, lat: 22.2733, lng: 114.1855, acc: "building", canon: "乐活道42号", city: "hk" },
  { re: /乐活道|跑马地/, lat: 22.27291, lng: 114.18571, acc: "street", canon: "跑马地", city: "hk" },

  // ---- 港岛 · 商业 / 学校 ----
  { re: /国金二期|ifc|国际金融中心/, lat: 22.285, lng: 114.1594, acc: "building", canon: "国际金融中心二期", city: "hk" },
  { re: /交易广场/, lat: 22.2823, lng: 114.1586, acc: "building", canon: "交易广场", city: "hk" },
  { re: /怡和大厦/, lat: 22.282, lng: 114.1581, acc: "building", canon: "怡和大厦", city: "hk" },
  { re: /置地广场/, lat: 22.2811, lng: 114.158, acc: "building", canon: "置地广场", city: "hk" },
  { re: /pmq|元创方/, lat: 22.2836, lng: 114.1538, acc: "building", canon: "PMQ", city: "hk" },
  { re: /文翰堂|荷李活道/, lat: 22.2838, lng: 114.152, acc: "street", canon: "荷李活道文翰堂", city: "hk" },
  { re: /香港大学|港大|商学院/, lat: 22.2833, lng: 114.1372, acc: "building", canon: "香港大学", city: "hk" },
  { re: /半山.*宿舍|教职工宿舍/, lat: 22.2807, lng: 114.1445, acc: "street", canon: "半山教职工宿舍", city: "hk" },
  { re: /中环|central/, lat: 22.282, lng: 114.1575, acc: "area", canon: "中环", city: "hk" },
  { re: /湾仔/, lat: 22.277, lng: 114.174, acc: "area", canon: "湾仔", city: "hk" },
  { re: /铜锣湾/, lat: 22.28, lng: 114.184, acc: "area", canon: "铜锣湾", city: "hk" },
  { re: /西环|西营盘/, lat: 22.286, lng: 114.142, acc: "area", canon: "西环", city: "hk" },
  { re: /西九|西九龙/, lat: 22.3014, lng: 114.16, acc: "area", canon: "西九", city: "hk" },
  { re: /石澳/, lat: 22.229, lng: 114.246, acc: "area", canon: "石澳", city: "hk" },
  { re: /浅水湾/, lat: 22.236, lng: 114.195, acc: "area", canon: "浅水湾", city: "hk" },
  { re: /黄竹坑/, lat: 22.248, lng: 114.166, acc: "area", canon: "黄竹坑", city: "hk" },
  { re: /九龙塘/, lat: 22.337, lng: 114.176, acc: "area", canon: "九龙塘", city: "hk" },
  { re: /旺角/, lat: 22.32, lng: 114.17, acc: "area", canon: "旺角", city: "hk" },
  { re: /尖沙咀|尖沙嘴/, lat: 22.2976, lng: 114.1722, acc: "area", canon: "尖沙咀", city: "hk" },

  // ---- 上海 ----
  { re: /bfc|外滩金融中心|慎余/, lat: 31.232, lng: 121.493, acc: "building", canon: "外滩BFC", city: "sh" },
  { re: /愚园路/, lat: 31.223, lng: 121.4456, acc: "street", canon: "愚园路", city: "sh" },
  { re: /武康路|武康大楼/, lat: 31.2075, lng: 121.438, acc: "street", canon: "武康路", city: "sh" },
  { re: /建国西路/, lat: 31.207, lng: 121.452, acc: "street", canon: "建国西路", city: "sh" },
  { re: /陆家嘴|江氏总部/, lat: 31.2397, lng: 121.4998, acc: "area", canon: "陆家嘴", city: "sh" },
  { re: /静安嘉里/, lat: 31.226, lng: 121.447, acc: "building", canon: "静安嘉里中心", city: "sh" },
  { re: /静安/, lat: 31.227, lng: 121.448, acc: "area", canon: "静安", city: "sh" },
  { re: /西岸/, lat: 31.185, lng: 121.456, acc: "area", canon: "西岸", city: "sh" },
  { re: /徐汇|长宁|徐家汇/, lat: 31.195, lng: 121.44, acc: "area", canon: "徐汇", city: "sh" },
  { re: /青浦/, lat: 31.18, lng: 121.1, acc: "area", canon: "青浦", city: "sh" },
  { re: /上海/, lat: 31.2304, lng: 121.4737, acc: "area", canon: "上海", city: "sh" },

  // ---- 无锡 ----
  { re: /承远堂/, lat: 31.568, lng: 120.276, acc: "building", canon: "承远堂", city: "wx" },
  { re: /惠山/, lat: 31.68, lng: 120.29, acc: "area", canon: "惠山", city: "wx" },
  { re: /无锡/, lat: 31.5697, lng: 120.301, acc: "area", canon: "无锡", city: "wx" },
];

export type Located = {
  lat: number;
  lng: number;
  acc: Acc;
  canon: string;
  city: MapCityKey;
};

/** 从“地点｜注”里取前半段，再按规则匹配 */
export function primaryPlace(location: string): string {
  const raw = (location || "").replace(/[｜|]/g, "|");
  const head = raw.split("|")[0] || "";
  return head.trim();
}

export function locate(location: string): Located | null {
  const place = primaryPlace(location);
  if (!place) return null;
  const key = place.toLowerCase();
  for (const rule of PLACE_RULES) {
    if (rule.re.test(key)) {
      return { lat: rule.lat, lng: rule.lng, acc: rule.acc, canon: rule.canon, city: rule.city };
    }
  }
  return null;
}

export const ACC_LABEL: Record<Acc, string> = {
  building: "楼栋级",
  street: "街道推算",
  area: "区域级",
  route: "在途",
  unknown: "未定位",
};
