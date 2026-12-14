import { Fragment, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Mention } from "../lib/types";
import { URL_RE, linkedMedia } from "../lib/mediaLinks";
import LinkedMedia from "./LinkedMedia";
import LinkCard from "./LinkCard";
import type { Request } from "./ContentMenu";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A post's or comment's words: web addresses become links, and "@Name" for
 * each member it mentions is highlighted (and linked to their profile where
 * `personLink` gives one). With `media`, links to pictures, gifs and videos
 * are shown in place under the words; words that are only such links are
 * not repeated as text.
 */
export default function RichText({ text, mentions = [], personLink, className = "", media, previews }: {
  text: string;
  mentions?: Mention[];
  personLink?: (id: string) => string | null;
  className?: string;
  /** Show linked media in place; "small" for comments. */
  media?: boolean | "small";
  /** Show a preview card for the first other link, asking the site with this. */
  previews?: Request;
}) {
  const shown = media ? linkedMedia(text) : [];
  const urls = [...text.matchAll(URL_RE)].map((m) => m[0]);
  const card = previews && !shown.length ? urls.find((u) => /^https:\/\//i.test(u)) : undefined;
  // Words that are only the links shown below aren't repeated as text.
  const rest = urls.length ? text.replace(URL_RE, (u) => (u === card || shown.some((m) => m.url === u) ? "" : u)).trim() : text;
  const onlyLinks = (shown.length > 0 || card !== undefined) && rest === "";
  const words = onlyLinks ? null : <Words text={text} mentions={mentions} personLink={personLink} className={className} />;
  if (!shown.length && !card) return words;
  return (
    <div className="space-y-2">
      {words}
      {shown.map((m) => <LinkedMedia key={m.url} media={m} small={media === "small"} showLink={onlyLinks} />)}
      {card && <LinkCard url={card} request={previews!} showLink={onlyLinks} />}
    </div>
  );
}

function Words({ text, mentions, personLink, className }: {
  text: string;
  mentions: Mention[];
  personLink?: (id: string) => string | null;
  className: string;
}) {
  // Longest names first, so "@Maja Lund" wins over "@Maja".
  const names = [...mentions].sort((a, b) => b.name.length - a.name.length);
  const pattern = [URL_RE.source, ...names.map((m) => `@${escapeRe(m.name)}`)].join("|");
  const re = new RegExp(pattern, "g");
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(re)) {
    const at = match.index;
    if (at > last) out.push(<Fragment key={last}>{text.slice(last, at)}</Fragment>);
    const piece = match[0];
    if (piece.startsWith("@")) {
      const person = names.find((m) => `@${m.name}` === piece);
      const to = person && personLink?.(person.id);
      out.push(to
        ? <Link key={at} to={to} className="font-medium text-primary-700 hover:underline">{piece}</Link>
        : <span key={at} className="font-medium text-primary-700">{piece}</span>);
    } else {
      out.push(<a key={at} href={piece} target="_blank" rel="noreferrer nofollow" className="break-all text-primary-700 underline">{piece}</a>);
    }
    last = at + piece.length;
  }
  if (last < text.length) out.push(<Fragment key={last}>{text.slice(last)}</Fragment>);
  return <p className={`whitespace-pre-wrap ${className}`}>{out}</p>;
}
