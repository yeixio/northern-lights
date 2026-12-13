import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Download, RefreshCw } from "lucide-react";
import { api, errorText } from "../../lib/api";
import { t } from "../../lib/i18n";

/** Admin → Server log: what the server printed, failed requests, uploads and restarts (server/serverlog.ts). */
export default function ServerLog() {
  const [lines, setLines] = useState<string[] | null>(null);
  const [memory, setMemory] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api.get<{ lines: string[]; memory: string }>("/api/admin/logs?lines=1000")
      .then((r) => {
        setLines(r.lines);
        setMemory(r.memory);
      })
      .catch((err) => setError(errorText(err)));
  }, []);
  useEffect(load, [load]);

  function download() {
    const blob = new Blob([(lines ?? []).join("\n") + "\n"], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `server-log-${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <div className="space-y-6">
      <div>
        <Link to="/app/admin" className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-800"><ArrowLeft size={14} /> {t("Admin")}</Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">{t("Server log")}</h1>
        <p className="mt-1 text-ink-500">{t("What the server has been doing: errors, failed requests, uploads and restarts. It shows paths only, never passwords or messages.")}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-secondary inline-flex items-center gap-1" onClick={load}><RefreshCw size={16} /> {t("Refresh")}</button>
        <button type="button" className="btn-secondary inline-flex items-center gap-1" onClick={download} disabled={!lines?.length}><Download size={16} /> {t("Download")}</button>
        {memory && <span className="text-sm text-ink-500">{memory}</span>}
      </div>
      {error && <p className="text-sm text-rose-600">{error}</p>}
      {lines && lines.length === 0 && <p className="text-sm text-ink-500">{t("Nothing in the log yet.")}</p>}
      {lines && lines.length > 0 && (
        <pre className="card max-h-[70vh] overflow-auto p-4 text-xs leading-relaxed whitespace-pre-wrap">
          {lines.slice().reverse().map((l, i) => (
            <div key={i} className={/^\S+ error/.test(l) ? "text-rose-600" : /^\S+ warn/.test(l) ? "text-amber-600" : undefined}>{l}</div>
          ))}
        </pre>
      )}
    </div>
  );
}
