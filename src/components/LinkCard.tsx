import { useEffect, useState } from "react";
import type { Request } from "./ContentMenu";

export interface LinkPreview {
  url: string;
  title: string;
  description: string | null;
  image: string | null;
  site: string;
}

// Each link is asked about once while the app is open.
const asked = new Map<string, Promise<LinkPreview | null>>();

function preview(url: string, request: Request) {
  let p = asked.get(url);
  if (!p) {
    p = request("POST", "/api/link-preview", { url })
      .then((r) => (r as { preview: LinkPreview | null }).preview)
      .catch(() => { asked.delete(url); return null; });
    asked.set(url, p);
  }
  return p;
}

/**
 * The card a social site shows under a shared link: the page's picture,
 * title and description, as the page gives them. The site's server reads
 * the page, so the page's owner doesn't see who is reading. Pages with no
 * preview show nothing, or the plain link when the words were only the link.
 */
export default function LinkCard({ url, request, showLink }: { url: string; request: Request; showLink: boolean }) {
  const [card, setCard] = useState<LinkPreview | null | undefined>(undefined);
  const [noImage, setNoImage] = useState(false);
  useEffect(() => {
    let live = true;
    void preview(url, request).then((p) => { if (live) setCard(p); });
    return () => { live = false; };
  }, [url, request]);

  const link = <a href={url} target="_blank" rel="noreferrer nofollow" className="block break-all text-primary-700 underline">{url}</a>;
  if (card === undefined) {
    return showLink
      ? <div className="h-20 animate-pulse rounded-lg border border-ink-100 bg-ink-50" aria-busy="true" />
      : null;
  }
  if (!card) return showLink ? link : null;

  return (
    <a href={url} target="_blank" rel="noreferrer nofollow"
      className="block overflow-hidden rounded-lg border border-ink-200 bg-ink-50 transition hover:bg-ink-100">
      {card.image && !noImage && (
        <img src={card.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setNoImage(true)}
          className="aspect-[1.91/1] w-full bg-ink-100 object-cover" />
      )}
      <span className="block space-y-0.5 px-3 py-2">
        <span className="block truncate text-xs tracking-wide text-ink-500 uppercase">{card.site}</span>
        <span className="line-clamp-2 block font-semibold text-ink-900">{card.title}</span>
        {card.description && <span className="line-clamp-2 block text-sm text-ink-600">{card.description}</span>}
      </span>
    </a>
  );
}
