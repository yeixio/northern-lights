import { MapPin, ThumbsUp, Users } from "lucide-react";
import type { ImportedInfo } from "../lib/types";
import { t, tn } from "../lib/i18n";

/** A line under an imported post or photo: where it was, who was with you, and its likes on Facebook. */
export default function FromFacebook({ info, className = "" }: { info?: ImportedInfo | null; className?: string }) {
  if (!info || (!info.place && !info.with?.length && !info.likes)) return null;
  return (
    <p className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-500 ${className}`}>
      {info.place && <span className="flex items-center gap-1"><MapPin size={12} /> {t("At {0}", [info.place])}</span>}
      {!!info.with?.length && <span className="flex items-center gap-1"><Users size={12} /> {t("With {0}", [info.with.join(", ")])}</span>}
      {!!info.likes && <span className="flex items-center gap-1"><ThumbsUp size={12} /> {tn(info.likes, "1 like on Facebook", "{n} likes on Facebook")}</span>}
    </p>
  );
}
