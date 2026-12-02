import { Fragment, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Mention } from "../lib/types";

const URL_RE = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A post's or comment's words: web addresses become links, and "@Name" for
 * each member it mentions is highlighted (and linked to their profile where
 * `personLink` gives one).
 */
export default function RichText({ text, mentions = [], personLink, className = "" }: {
  text: string;
  mentions?: Mention[];
  personLink?: (id: string) => string | null;
  className?: string;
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
