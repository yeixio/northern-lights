import { useState } from "react";
import { Capacitor } from "@capacitor/core";
import type { MediaLink } from "../lib/mediaLinks";
import { PlayBadge } from "./VideoTile";
import Lightbox from "./Lightbox";
import { t } from "../lib/i18n";

// In the phone apps a video site's player is opened in its own app or the
// browser; an embedded player there is often refused for the app's origin.
const native = Capacitor.isNativePlatform();

/**
 * A picture, gif or video that a post links to, shown in place. Pictures and
 * gifs come straight from the site that has them, without telling that site
 * which page they are on. If one can't be loaded, the plain link is shown
 * (when the words don't already show it).
 */
export default function LinkedMedia({ media, small = false, showLink = true }: { media: MediaLink; small?: boolean; showLink?: boolean }) {
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [viewing, setViewing] = useState(false);
  const box = small ? "max-h-60" : "max-h-[32rem]";

  if (failed) {
    // The words around it already have the link, unless they were only links.
    if (!showLink) return null;
    return <a href={media.url} target="_blank" rel="noreferrer nofollow" className="block break-all text-sm text-primary-700 underline">{media.url}</a>;
  }

  if (media.kind === "image") {
    return (
      // Opens full screen here; the viewer has a button to open where it came from.
      <>
        <button type="button" onClick={() => setViewing(true)} className="block w-fit max-w-full" aria-label={t("Open photo")}>
          <img src={media.src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)}
            className={`${box} max-w-full rounded-lg bg-ink-100 object-contain`} />
        </button>
        {viewing && (
          <Lightbox items={[{ src: media.src, type: "image", link: media.url }]} index={0} onIndex={() => undefined} onClose={() => setViewing(false)} />
        )}
      </>
    );
  }

  if (media.kind === "video") {
    return (
      <video src={media.src} controls playsInline preload="metadata" onError={() => setFailed(true)}
        className={`${box} max-w-full rounded-lg bg-black`} />
    );
  }

  // YouTube and Vimeo.
  const aspect = media.tall ? "aspect-[9/16] max-w-xs" : "aspect-video";
  const width = small ? "max-w-sm" : "";
  if (playing) {
    return (
      <iframe src={`${media.src}${media.src.includes("?") ? "&" : "?"}autoplay=1`} title={t("Video")}
        allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
        className={`w-full ${aspect} ${width} rounded-lg bg-black`} />
    );
  }
  const id = media.provider === "youtube" ? media.src.match(/\/embed\/([\w-]{11})/)?.[1] : null;
  if (!id) {
    // Vimeo has no thumbnail address without asking its API, so its player is shown as is.
    if (native) return <a href={media.url} target="_blank" rel="noreferrer nofollow" className="block break-all text-sm text-primary-700 underline">{media.url}</a>;
    return (
      <iframe src={media.src} title={t("Video")} loading="lazy"
        allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
        className={`w-full ${aspect} ${width} rounded-lg bg-black`} />
    );
  }
  // YouTube shows its thumbnail until it's tapped, so nothing from YouTube
  // runs until someone wants to watch.
  const poster = (
    <span className={`relative block w-full ${aspect} ${width} overflow-hidden rounded-lg bg-black`}>
      <img src={`https://i.ytimg.com/vi/${id}/hqdefault.jpg`} alt="" loading="lazy" referrerPolicy="no-referrer"
        onError={() => setFailed(true)} className="h-full w-full object-cover" />
      <PlayBadge />
    </span>
  );
  if (native) {
    return <a href={media.url} target="_blank" rel="noreferrer nofollow" className="block">{poster}</a>;
  }
  return (
    <button type="button" onClick={() => setPlaying(true)} className="block w-full text-left" aria-label={t("Video")}>
      {poster}
    </button>
  );
}
