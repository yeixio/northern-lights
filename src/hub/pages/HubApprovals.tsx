import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Bot, Check, X } from "lucide-react";
import Spinner from "../../components/Spinner";
import { errorText } from "../../lib/api";
import { timeAgo } from "../../lib/format";
import { t } from "../../lib/i18n";
import SiteBadge from "../SiteBadge";
import { call, useSites } from "../sites";

interface Request { id: string; connection_name: string; summary: string; created_at: string }

/**
 * Changes an AI assistant asked for on one site, for its admins to approve or
 * decline from the notification. /approvals?site=<site url>
 */
export default function HubApprovals() {
  const [params] = useSearchParams();
  const site = useSites().find((s) => s.url === params.get("site") && !s.signedOut);
  const [items, setItems] = useState<Request[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!site) return;
    try {
      setItems(await call<Request[]>(site, "GET", "/api/assistant-requests"));
    } catch (err) {
      setProblem(errorText(err));
      setItems([]);
    }
  }, [site]);
  useEffect(() => void load(), [load]);

  async function decide(id: string, yes: boolean) {
    if (!site) return;
    setBusy(id);
    setProblem(null);
    try {
      const out = await call<{ status?: string; result?: string }>(site, "POST", `/api/assistant-requests/${id}/${yes ? "approve" : "decline"}`);
      if (yes && out.status === "failed") setProblem(t("It didn't work: {0}", [t(out.result ?? "")]));
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setBusy(null);
      void load();
    }
  }

  if (!site) return <p className="p-6 text-center text-sm text-ink-500">{t("This site isn't in the app any more.")}</p>;
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="flex items-center gap-2 text-2xl font-semibold"><Bot size={22} /> {t("Waiting for your approval")}</h1>
      <SiteBadge site={site} />
      <section className="card divide-y divide-ink-100 overflow-hidden">
        {items === null && <div className="flex justify-center p-6"><Spinner /></div>}
        {items?.length === 0 && <p className="p-6 text-center text-sm text-ink-500">{t("Nothing is waiting. Someone may have decided already.")}</p>}
        {items?.map((r) => (
          <div key={r.id} className="space-y-3 p-4">
            <div>
              <p className="font-medium">{r.summary}</p>
              <p className="text-xs text-ink-500">{t("{0} asked {1}", [r.connection_name, timeAgo(r.created_at)])}</p>
            </div>
            <div className="flex gap-2">
              <button className="btn-primary" disabled={busy === r.id} onClick={() => void decide(r.id, true)}><Check size={16} /> {t("Approve")}</button>
              <button className="btn-secondary" disabled={busy === r.id} onClick={() => void decide(r.id, false)}><X size={16} /> {t("Decline")}</button>
            </div>
          </div>
        ))}
      </section>
      {problem && <p className="text-sm text-rose-600">{problem}</p>}
      <p className="text-center text-xs text-ink-500">{t("Which assistants are connected, and what they may do, is set on the website under Admin → AI assistants.")}</p>
    </div>
  );
}
