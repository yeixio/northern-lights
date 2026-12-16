import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { Media } from "../lib/types";
import PhotoComments from "./PhotoComments";

/**
 * Beside a photo opened from a post: the caption, details and comments it has
 * in its album. Photos imported from Facebook keep their own there, apart
 * from the post's. Shows nothing for a photo that isn't in an album.
 */
export default function PhotoAside({ url, me }: { url: string; me: { id: string; is_admin: boolean } }) {
  const [media, setMedia] = useState<Media | null>(null);
  useEffect(() => {
    let live = true;
    setMedia(null);
    api.get<Media>(`/api/media/for-file?url=${encodeURIComponent(url)}`)
      .then((m) => live && setMedia(m), () => undefined);
    return () => {
      live = false;
    };
  }, [url]);
  if (!media) return null;
  return <PhotoComments key={media.id} mediaId={media.id} caption={media.caption} info={media.from_facebook} me={me} />;
}
