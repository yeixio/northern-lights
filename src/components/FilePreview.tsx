import { useEffect, useState } from "react";
import { PlayBadge } from "./VideoTile";

/**
 * A small preview of a photo or video picked to upload. The preview's
 * address is made once per file and let go when it goes away. Making a new
 * one on every render (every key pressed in the composer) kept every full
 * size photo in memory, which made phones close the page after a big batch.
 * Its parent must be `relative`, for the play mark on videos.
 */
export default function FilePreview({ file, className }: { file: File; className: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  if (!url) return <div className={`${className} bg-ink-100`} />;
  return file.type.startsWith("video/")
    ? (
      // #t=0.1 makes Safari show a frame instead of a black box; the mark says it's a video.
      <>
        <video src={`${url}#t=0.1`} preload="metadata" muted playsInline className={className} />
        <PlayBadge small />
      </>
    )
    : <img src={url} alt="" loading="lazy" decoding="async" className={className} />;
}
