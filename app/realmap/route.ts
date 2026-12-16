import { REALMAP_HTML } from "./page-html";

/** 「实地」地图整页：内联 leaflet，静态输出，给 App 内 iframe 用 */
export const dynamic = "force-static";

export async function GET() {
  return new Response(REALMAP_HTML, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=600",
    },
  });
}
