import { Fragment, type ReactNode } from "react";
import { t } from "./i18n";

/**
 * A translated sentence with markup inside it. Numbered tags say where each
 * piece goes, so a translation can move them around:
 *
 *   rich("Signed out. <0>Sign in again</0>", [(text) => <Link to="/login">{text}</Link>])
 *   rich("<0/> reported a post", [() => <b>{name}</b>])
 */
export function rich(
  text: string,
  tags: ((inner: string) => ReactNode)[],
  vars?: Record<string, string | number | null | undefined> | readonly (string | number | null | undefined)[],
): ReactNode {
  // Values are filled in first; they use {braces}, tags use <angles>, so they can't collide.
  const filled = t(text, vars);
  const out: ReactNode[] = [];
  const pattern = /<(\d+)>(.*?)<\/\1>|<(\d+)\/>/gs;
  let last = 0;
  for (const m of filled.matchAll(pattern)) {
    if (m.index > last) out.push(filled.slice(last, m.index));
    const tag = tags[Number(m[1] ?? m[3])];
    out.push(<Fragment key={m.index}>{tag ? tag(m[2] ?? "") : m[2]}</Fragment>);
    last = m.index + m[0].length;
  }
  if (last < filled.length) out.push(filled.slice(last));
  return out;
}
