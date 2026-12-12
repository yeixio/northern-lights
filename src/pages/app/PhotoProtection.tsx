import { useEffect, useRef, useState } from "react";
import { Check, Droplets, FlaskConical, Info, RefreshCw, ScanSearch, ShieldCheck } from "lucide-react";
import { api, errorText } from "../../lib/api";
import { Field, Segmented, Toggle } from "../../components/ui";
import { rich } from "../../lib/rich";
import { t } from "../../lib/i18n";
import { useSite } from "../../lib/site";

type Position = "bottom-right" | "bottom-left" | "top-right" | "top-left" | "center" | "tiled";
type Size = "small" | "medium" | "large";

interface Settings {
  watermark: { enabled: boolean; kind: "text" | "logo"; text: string; position: Position; opacity: number; size: Size };
  hidden: boolean;
  no_ai: boolean;
  poison: { enabled: boolean; url: string; token: string };
}
interface Loaded extends Settings {
  poison: Settings["poison"] & { has_token: boolean };
  photos: number;
  poisoned: number;
}
interface PoisonTest { running: boolean; ok: boolean; error: string | null; seconds: number }

const strip = (s: Loaded): Settings => ({ watermark: s.watermark, hidden: s.hidden, no_ai: s.no_ai, poison: { enabled: s.poison.enabled, url: s.poison.url, token: "" } });

/**
 * Watermarks, "don't train AI on this" signals and poisoning, for every photo
 * members post (server/protection.ts). All three are off until an admin turns them on.
 */
export default function PhotoProtection() {
  const { settings: site } = useSite();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [test, setTest] = useState<PoisonTest | null>(null);
  const previewUrl = useRef<string | null>(null);

  const load = () => api.get<Loaded>("/api/admin/protection").then((s) => {
    setLoaded(s);
    setForm(strip(s));
  });
  useEffect(() => void load(), []);

  // The preview is drawn by the server, so it looks exactly like the photos will.
  const look = form && JSON.stringify({ watermark: form.watermark });
  useEffect(() => {
    if (!form) return;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/admin/protection/preview", {
          method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...form, poison: { enabled: false, url: "", token: "" } }),
        });
        if (!res.ok) return;
        const next = URL.createObjectURL(await res.blob());
        if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
        previewUrl.current = next;
        setPreview(next);
      } catch {
        // The preview is a nicety; the settings still save.
      }
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [look]);

  if (!form || !loaded) return null;
  const saved = JSON.stringify(strip(loaded)) === JSON.stringify(form);
  const set = (patch: Partial<Settings>) => {
    setForm({ ...form, ...patch });
    setStatus(null);
  };
  const mark = (patch: Partial<Settings["watermark"]>) => set({ watermark: { ...form.watermark, ...patch } });
  const poison = (patch: Partial<Settings["poison"]>) => set({ poison: { ...form.poison, ...patch } });

  async function save() {
    if (!form) return;
    setBusy(true);
    setStatus(null);
    try {
      await api.put("/api/admin/protection", form);
      await load();
      setStatus({ ok: true, text: t("Saved. Photos get the new protection the next time someone looks at them.") });
    } catch (err) {
      setStatus({ ok: false, text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  async function runTest() {
    if (!form) return;
    setTest({ running: true, ok: false, error: null, seconds: 0 });
    try {
      await api.post("/api/admin/protection/poison-test", { url: form.poison.url, token: form.poison.token });
      for (;;) {
        await new Promise((r) => setTimeout(r, 2000));
        const now = await api.get<PoisonTest>("/api/admin/protection/poison-test");
        setTest(now);
        if (!now.running) break;
      }
    } catch (err) {
      setTest({ running: false, ok: false, error: errorText(err), seconds: 0 });
    }
  }

  const positions: [Position, string][] = [
    ["bottom-right", t("Bottom right")], ["bottom-left", t("Bottom left")], ["top-right", t("Top right")],
    ["top-left", t("Top left")], ["center", t("Middle")], ["tiled", t("All over")],
  ];

  return (
    <section className="card space-y-6 p-6">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold"><ShieldCheck size={18} /> {t("Photo protection")}</h2>
        <p className="mt-1 text-sm text-ink-500">
          {t("For every photo members post. Whoever posted a photo, and admins, still see it clean at full size. Profile photos, the logo and the header picture are left alone.")}
        </p>
      </div>

      <div className="grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_260px]">
        <div className="space-y-5">
          <Toggle
            label={t("Watermark photos")}
            hint={t("Puts your site's name or logo on every photo others see, so a copied photo shows where it came from.")}
            checked={form.watermark.enabled}
            onChange={(enabled) => mark({ enabled })}
          />
          {form.watermark.enabled && (
            <div className="space-y-4 border-l-2 border-ink-100 pl-4">
              <Field label={t("Watermark")}>
                <Segmented
                  label={t("Watermark")}
                  value={form.watermark.kind}
                  onChange={(kind) => mark({ kind })}
                  options={[["text", t("Text")], ["logo", t("Logo")]] as const}
                />
              </Field>
              {form.watermark.kind === "text" ? (
                <label className="block space-y-1 text-sm">
                  <span className="font-medium">{t("Text")}</span>
                  <input className="input" maxLength={80} placeholder={site?.site_name ?? ""} value={form.watermark.text} onChange={(e) => mark({ text: e.target.value })} />
                </label>
              ) : !site?.logo_url && (
                <p className="text-xs text-ink-500">{t("Your site has no logo yet, so its name is used. Upload one above under Name and logo.")}</p>
              )}
              <label className="block space-y-1 text-sm">
                <span className="font-medium">{t("Where")}</span>
                <select className="input w-auto" value={form.watermark.position} onChange={(e) => mark({ position: e.target.value as Position })}>
                  {positions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <Field label={t("Size")}>
                <Segmented
                  label={t("Size")}
                  value={form.watermark.size}
                  onChange={(size) => mark({ size })}
                  options={[["small", t("Small")], ["medium", t("Medium")], ["large", t("Large")]] as const}
                />
              </Field>
              <label className="block space-y-1 text-sm">
                <span className="font-medium">{t("How solid: {0}%", [Math.round(form.watermark.opacity * 100)])}</span>
                <input type="range" className="w-full accent-primary-600" min={10} max={100} step={5}
                  value={Math.round(form.watermark.opacity * 100)} onChange={(e) => mark({ opacity: Number(e.target.value) / 100 })} />
              </label>
            </div>
          )}

          <Toggle
            label={t("Hidden watermark")}
            hint={t("Hides your site and the photo's ID in every photo others see, where nobody can see it. It survives resizing, recompressing and screenshots, but usually not cropping or heavy editing. Photos also get a copyright line in their details.")}
            checked={form.hidden}
            onChange={(hidden) => set({ hidden })}
          />

          <Toggle
            label={t("Ask AI companies not to train on photos")}
            hint={t("Turns away AI training crawlers in robots.txt, and marks pages and photos \"noai\" and \"not for AI training\" in their metadata. The big AI companies say they respect this; others may not.")}
            checked={form.no_ai}
            onChange={(no_ai) => set({ no_ai })}
          />

          <Toggle
            label={t("Poison photos against AI training")}
            hint={t("Sends each photo once to a poisoning service you run on your own GPU or pay for. It adds changes people can't see that throw off AI models trained on the photo.")}
            checked={form.poison.enabled}
            onChange={(enabled) => poison({ enabled })}
          />
          {form.poison.enabled && (
            <div className="space-y-4 border-l-2 border-ink-100 pl-4">
              <label className="block space-y-1 text-sm">
                <span className="font-medium">{t("Service address")}</span>
                <span className="block text-xs text-ink-500">{t("Where photos are sent, like https://gpu.example.com/protect.")}</span>
                <input className="input" type="url" required placeholder="https://" value={form.poison.url} onChange={(e) => poison({ url: e.target.value })} />
              </label>
              <label className="block space-y-1 text-sm">
                <span className="font-medium">{t("Access token")}</span>
                <span className="block text-xs text-ink-500">{loaded.poison.has_token ? t("Saved. Leave empty to keep it.") : t("If the service asks for one.")}</span>
                <input className="input" type="password" autoComplete="off" placeholder={loaded.poison.has_token ? "••••••••" : ""} value={form.poison.token} onChange={(e) => poison({ token: e.target.value })} />
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" className="btn-secondary" disabled={!form.poison.url || test?.running} onClick={() => void runTest()}>
                  <FlaskConical size={16} /> {test?.running ? t("Testing… a GPU can take a few minutes") : t("Test the service")}
                </button>
                {test && !test.running && (
                  <span className={`text-sm ${test.ok ? "text-primary-700" : "text-rose-600"}`}>
                    {test.ok ? t("It works. That took {0} seconds.", [test.seconds]) : t("It didn't work: {0}", [test.error ?? ""])}
                  </span>
                )}
              </div>
              {loaded.poison.enabled && (
                <p className="text-xs text-ink-500">{t("{0} of {1} photos poisoned so far. Until a photo is done, its usual copies are shown.", [loaded.poisoned, loaded.photos])}</p>
              )}
              <p className="flex gap-2 rounded-lg bg-ink-50 p-3 text-xs text-ink-600">
                <Info size={14} className="mt-0.5 shrink-0" />
                <span>
                  {rich("Poisoning raises the cost of copying a style or a face, but researchers have shown ways to remove it, so it is not a guarantee. A GPU takes a few minutes per photo. How to set up a service: <0>AI protection guide</0>.", [
                    (text) => <a className="underline" href="https://github.com/yeixio/northern-lights/blob/main/docs/ai-protection.md" target="_blank" rel="noreferrer">{text}</a>,
                  ])}
                </span>
              </p>
            </div>
          )}
        </div>

        <figure className="space-y-2">
          <div className="text-xs font-semibold tracking-wide text-ink-500 uppercase">{t("Preview")}</div>
          {preview
            ? <img src={preview} alt={t("How a photo looks with these settings")} className="w-full rounded-lg border border-ink-200" />
            : <div className="flex aspect-[3/2] items-center justify-center rounded-lg bg-ink-100 text-ink-400"><Droplets size={24} /></div>}
          <figcaption className="text-xs text-ink-500">{t("Your newest photo, as others will see it.")}</figcaption>
        </figure>
      </div>

      <CheckPhoto />

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-primary" disabled={saved || busy} onClick={() => void save()}>
          {saved ? <><Check size={16} /> {t("Saved")}</> : busy ? <><RefreshCw size={16} className="animate-spin" /> {t("Saving…")}</> : t("Save photo protection")}
        </button>
        {!saved && <button type="button" className="btn-secondary" onClick={() => setForm(strip(loaded))}>{t("Undo changes")}</button>}
        {status && <span className={`text-sm ${status.ok ? "text-primary-700" : "text-rose-600"}`}>{status.text}</span>}
      </div>
    </section>
  );
}

interface CheckResult {
  found: boolean;
  ours: boolean;
  confidence: number;
  photo?: { url: string; uploaded_at: string; posted_by: string | null; post_id: string | null; album_id: string | null } | null;
}

/** Drop in a photo found elsewhere to see whether it carries this site's hidden watermark. */
function CheckPhoto() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function check(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setResult(null);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      setResult(await api.post<CheckResult>("/api/admin/protection/check", form));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const photo = result?.photo;
  return (
    <div className="space-y-3 rounded-xl border border-ink-200 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-medium"><ScanSearch size={16} /> {t("Check a photo")}</div>
          <div className="text-xs text-ink-500">{t("Found one of your photos somewhere else? See if it carries your hidden watermark.")}</div>
        </div>
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? t("Checking…") : t("Choose a photo")}
        </button>
        <input ref={input} type="file" accept="image/*" hidden onChange={(e) => { void check(e.target.files?.[0]); e.target.value = ""; }} />
      </div>
      {error && <p className="text-sm text-rose-600">{error}</p>}
      {result && (
        <div className="flex gap-3 text-sm">
          {photo && <img src={`${photo.url}?w=160`} alt="" className="h-16 w-16 shrink-0 rounded-lg object-cover" />}
          <div className="space-y-1">
            {!result.found && <p>{t("No hidden watermark found. The photo may not be from your site, or it was cropped or edited too much to read.")}</p>}
            {result.found && !result.ours && <p>{t("This photo carries a hidden watermark from another Northern Lights site, not yours.")}</p>}
            {result.found && result.ours && !photo && <p>{t("This photo came from your site, but it has since been deleted.")}</p>}
            {photo && (
              <>
                <p className="font-medium text-primary-700">{t("This photo came from your site.")}</p>
                <p className="text-ink-600">
                  {photo.posted_by ? t("Posted by {0} on {1}.", [photo.posted_by, new Date(photo.uploaded_at).toLocaleDateString()]) : t("Uploaded on {0}.", [new Date(photo.uploaded_at).toLocaleDateString()])}
                  {" "}
                  {photo.post_id && <a className="underline" href={`/app/posts/${photo.post_id}`}>{t("Open the post")}</a>}
                  {!photo.post_id && photo.album_id && <a className="underline" href={`/app/albums/${photo.album_id}`}>{t("Open the album")}</a>}
                </p>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
