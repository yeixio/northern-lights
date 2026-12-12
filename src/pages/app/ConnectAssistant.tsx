import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Bot, ShieldAlert } from "lucide-react";
import { api, errorText } from "../../lib/api";
import { t } from "../../lib/i18n";
import { useSite } from "../../lib/site";
import { AccessPicker, GROUPS, type Access, type Group } from "./Assistants";

interface About { name: string; sends_to: string; known_app: string | null }

/**
 * Where an AI assistant sends an admin to sign it in (GET /oauth/authorize
 * comes here). The admin names it and picks what it may do, then the browser
 * goes back to the assistant with a code, or with a no.
 */
export default function ConnectAssistant() {
  const [params] = useSearchParams();
  const { settings: site } = useSite();
  const [about, setAbout] = useState<About | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [access, setAccess] = useState<Access>("read");
  const [groups, setGroups] = useState<Group[]>(GROUPS);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<About>(`/api/admin/assistants/authorize?${params}`).then((a) => {
      setAbout(a);
      setName(a.known_app && a.known_app !== "an app on this computer" ? a.known_app : a.name);
    }).catch((err) => setError(errorText(err)));
  }, [params]);

  async function answer(allow: boolean) {
    setBusy(true);
    try {
      const { redirect } = await api.post<{ redirect: string }>("/api/admin/assistants/authorize", {
        client_id: params.get("client_id"), redirect_uri: params.get("redirect_uri"), state: params.get("state") ?? undefined,
        code_challenge: params.get("code_challenge"), code_challenge_method: params.get("code_challenge_method"),
        allow, name: name.trim() || about?.name || "AI assistant", access, groups,
      });
      window.location.assign(redirect);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  if (error) return <div className="mx-auto max-w-xl p-6"><p className="card p-6 text-rose-600">{error}</p></div>;
  if (!about) return null;
  const local = about.known_app === "an app on this computer";

  return (
    <div className="mx-auto max-w-2xl space-y-6 p-4 md:p-8">
      <div className="card space-y-5 p-6">
        <h1 className="flex items-center gap-2 text-xl font-semibold"><Bot size={22} /> {t("Connect {0} to {1}?", [about.name, site?.site_name ?? ""])}</h1>
        <p className="flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          <ShieldAlert size={18} className="mt-0.5 shrink-0" />
          <span>
            {local
              ? t("This sends access to an app on this computer. Only go on if you just added this site to an assistant here, like Claude Code or Toskar.")
              : t("This sends access to {0}. Only go on if you just added this site to an assistant there yourself. If someone sent you this link, cancel.", [about.sends_to])}
          </span>
        </p>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t("Name")}</span>
          <span className="block text-xs text-ink-500">{t("How it appears in the activity log and approval requests.")}</span>
          <input className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="space-y-2">
          <p className="text-sm font-medium">{t("What it may do")}</p>
          <AccessPicker access={access} groups={groups} onChange={(a, g) => { setAccess(a); setGroups(g); }} />
        </div>
        <p className="text-xs text-ink-500">{t("It acts as you. You can change this, or disconnect it, any time under Admin → AI assistants.")}</p>
        <div className="flex flex-wrap gap-3">
          <button className="btn-primary" disabled={busy} onClick={() => void answer(true)}>{t("Connect")}</button>
          <button className="btn-secondary" disabled={busy} onClick={() => void answer(false)}>{t("Cancel")}</button>
        </div>
      </div>
    </div>
  );
}
