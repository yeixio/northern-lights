import type { UploadProgress } from "../lib/upload";
import { t } from "../lib/i18n";

/** "Uploading 2 of 5… 40%" with a bar, while photos or videos are being sent. */
export default function UploadBar({ progress }: { progress: UploadProgress | null }) {
  if (!progress) return null;
  return (
    <div className="space-y-1 text-xs text-ink-500" role="status">
      <div>
        {progress.files > 1
          ? t("Uploading {0} of {1}… {2}%", [progress.file, progress.files, progress.percent])
          : t("Uploading… {0}%", [progress.percent])}
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-ink-200">
        <div className="h-full rounded-full bg-primary-500 transition-[width] duration-300" style={{ width: `${Math.max(2, progress.percent)}%` }} />
      </div>
    </div>
  );
}
