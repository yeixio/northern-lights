/**
 * Asks the site for a smaller copy of an uploaded photo: /files/<key>?w=<width>.
 * The site rounds up to a size it keeps (160, 480, 960 or 1920 wide) and sends
 * the original for anything it can't resize. Other addresses are left alone.
 */
export function sized<T extends string | null | undefined>(url: T, width: 160 | 480 | 960 | 1920): T {
  if (!url || !/\/files\/[\w.-]+(\?|$)/.test(url) || /[?&]w=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}w=${width}` as T;
}
