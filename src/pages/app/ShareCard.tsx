import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, Check, Copy, Download, ImagePlus, Link2, Share2 } from "lucide-react";
import { api, errorText } from "../../lib/api";
import { uploadFiles } from "../../lib/storage";
import { t } from "../../lib/i18n";

/** What the server keeps for the card (shareCardSchema in server/card.ts). */
interface Card {
  headline: string | null;
  message: string | null;
  photo: "home" | "custom" | "none";
  image_url: string | null;
  button: string | null;
  use_for_home: boolean;
}

interface CardInfo {
  card: Card;
  saved: boolean;
  version: string;
  site_url: string;
  site_name: string;
  tagline: string | null;
  home_photo: string | null;
  signup_mode: "invite" | "request" | "open";
}

type Target = "home" | "join" | "invite";

/**
 * Admin → Share card: a picture and link preview that tells people on other
 * feeds (Facebook, X, a group chat) where to find the site, with a link to
 * join. The picture is drawn by the server (server/card.ts), so the preview
 * here, the downloaded picture and what Facebook shows are the same.
 */
export default function ShareCard() {
  const [info, setInfo] = useState<CardInfo | null>(null);
  const [form, setForm] = useState<Card | null>(null);
  const [saved, setSaved] = useState<Card | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const [target, setTarget] = useState<Target>("home");
  const [approval, setApproval] = useState(true);
  const [days, setDays] = useState<number | null>(30);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [postText, setPostText] = useState("");
  const [copied, setCopied] = useState<"link" | "text" | null>(null);

  const load = () => api.get<CardInfo>("/api/admin/share-card").then((r) => {
    setInfo(r);
    // A card not saved yet starts with words in the site's language.
    const card = r.saved ? r.card : {
      ...r.card,
      headline: t("Find me on {0}", [r.site_name]),
      message: r.tagline ? null : t("My own place for photos, news and messages with family and friends. Come join me there."),
      button: t("Join me"),
    };
    setForm(card);
    if (r.saved) setSaved(card);
    return r;
  });
  useEffect(() => {
    void load().then((r) => {
      if (r.signup_mode !== "invite") setTarget("join");
      setPostText(t("I've made my own place online for photos and news, away from the big social networks. Come find me on {0}:", [r.site_name]));
    });
  }, []);

  // The picture as it would look with what's in the form, a moment after each change.
  useEffect(() => {
    if (!form) return;
    let url: string | null = null;
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/admin/share-card/preview", {
          method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form),
        });
        if (!res.ok || stale) return;
        url = URL.createObjectURL(await res.blob());
        setPreview(url);
      } catch {
        // The last preview stays up.
      }
    }, 400);
    return () => {
      stale = true;
      clearTimeout(timer);
      if (url) setTimeout(() => URL.revokeObjectURL(url!), 5000);
    };
  }, [form]);

  const link = target === "home" ? info?.site_url ?? "" : target === "join" ? `${info?.site_url ?? ""}/join` : inviteLink ?? "";
  const fullText = useMemo(() => (link ? `${postText.trim()}\n${link}` : postText.trim()), [postText, link]);

  if (!info || !form) return null;
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const set = (patch: Partial<Card>) => {
    setForm({ ...form, ...patch });
    setStatus(null);
  };

  async function uploadPhoto(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    try {
      const [up] = await uploadFiles([file]);
      set({ photo: "custom", image_url: up.url });
    } catch (err) {
      setStatus({ ok: false, text: errorText(err) });
    } finally {
      setUploading(false);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api.put("/api/admin/share-card", form);
      await load();
      setStatus({ ok: true, text: t("Saved. Links you share now show this card.") });
    } catch (err) {
      setStatus({ ok: false, text: errorText(err) });
    }
  }

  async function makeInvite() {
    setMaking(true);
    setLinkError(null);
    try {
      const res = await api.post<{ link: string }>("/api/invite-links", {
        label: t("Share card"), expires_in_days: days, needs_approval: approval,
      });
      setInviteLink(res.link);
    } catch (err) {
      setLinkError(errorText(err));
    } finally {
      setMaking(false);
    }
  }

  async function copy(what: "link" | "text") {
    await navigator.clipboard.writeText(what === "link" ? link : fullText);
    setCopied(what);
    setTimeout(() => setCopied(null), 2000);
  }

  const cardUrl = `/card.png?v=${info.version}`;

  // On a phone this hands the picture, words and link to the Facebook app (or any other).
  async function shareNative() {
    try {
      const blob = await (await fetch(cardUrl)).blob();
      const file = new File([blob], "share-card.png", { type: "image/png" });
      const data: ShareData = { text: fullText, url: link || undefined };
      if (navigator.canShare?.({ files: [file] })) data.files = [file];
      await navigator.share(data);
    } catch {
      // Closed without sharing.
    }
  }

  const facebook = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(link)}`;
  const x = `https://x.com/intent/post?text=${encodeURIComponent(postText.trim())}&url=${encodeURIComponent(link)}`;
  const canShare = typeof navigator !== "undefined" && "share" in navigator;

  return (
    <div className="space-y-8">
      <div>
        <Link to="/app/admin" className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-800"><ArrowLeft size={14} /> {t("Admin")}</Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">{t("Share card")}</h1>
        <p className="mt-1 text-ink-500">{t("A picture to post on Facebook or anywhere else, so people know where to find you, with a link to join. Links to this site show it as their preview.")}</p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <div className="space-y-2">
          <div className="card overflow-hidden">
            {preview
              ? <img src={preview} alt={t("How the card looks")} className="block aspect-[1200/630] w-full object-cover" />
              : <div className="aspect-[1200/630] w-full animate-pulse bg-ink-100" />}
          </div>
          <p className="text-xs text-ink-500">{t("1200 × 630, the size Facebook, X and chat apps show for a link.")}</p>
        </div>

        <form onSubmit={save} className="card space-y-4 p-5">
          <label className="block space-y-1">
            <span className="text-sm font-medium">{t("Headline")}</span>
            <input className="input" maxLength={80} value={form.headline ?? ""} placeholder={t("Find me on {0}", [info.site_name])}
              onChange={(e) => set({ headline: e.target.value || null })} />
          </label>
          <label className="block space-y-1">
            <span className="text-sm font-medium">{t("Message")}</span>
            <textarea className="input" rows={3} maxLength={200} value={form.message ?? ""}
              placeholder={info.tagline ?? t("My own place for photos, news and messages with family and friends. Come join me there.")}
              onChange={(e) => set({ message: e.target.value || null })} />
            {!form.message && info.tagline && <span className="text-xs text-ink-500">{t("Empty uses the site's tagline.")}</span>}
          </label>
          <label className="block space-y-1">
            <span className="text-sm font-medium">{t("Button")}</span>
            <input className="input" maxLength={40} value={form.button ?? ""} placeholder={t("Join me")}
              onChange={(e) => set({ button: e.target.value || null })} />
          </label>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t("Picture")}</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" checked={form.photo === "home"} onChange={() => set({ photo: "home" })} />
              {info.home_photo ? t("The home page's top photo") : t("The home page's top photo (there is none yet, so the theme's colors)")}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" checked={form.photo === "custom"} disabled={!form.image_url} onChange={() => set({ photo: "custom" })} />
              {t("A photo of its own")}
              <button type="button" className="btn-secondary ml-auto px-2 py-1 text-xs" disabled={uploading} onClick={() => fileInput.current?.click()}>
                <ImagePlus size={14} /> {uploading ? t("Uploading…") : form.image_url ? t("Change photo") : t("Upload a photo")}
              </button>
              <input ref={fileInput} type="file" accept="image/*" hidden onChange={(e) => {
                void uploadPhoto(e.target.files?.[0]);
                e.target.value = "";
              }} />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" checked={form.photo === "none"} onChange={() => set({ photo: "none" })} />
              {t("No photo, only the theme's colors")}
            </label>
            {form.photo !== "none" && <p className="text-xs text-ink-500">{t("Anyone who sees the card sees this photo, so pick one you are happy to show publicly.")}</p>}
          </fieldset>

          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={form.use_for_home} onChange={(e) => set({ use_for_home: e.target.checked })} />
            <span>{t("Also show the card when someone shares the home page's address")}</span>
          </label>

          {status && <p className={`text-sm ${status.ok ? "text-emerald-600" : "text-rose-600"}`}>{status.text}</p>}
          <button className="btn-primary" disabled={!dirty || uploading}>{dirty ? t("Save card") : <><Check size={16} /> {t("Saved")}</>}</button>
        </form>
      </div>

      <section className="card space-y-5 p-5">
        <div>
          <h2 className="text-lg font-semibold">{t("Share it")}</h2>
          <p className="text-sm text-ink-500">{t("Pick where the link goes, then post it. Facebook and others show the card under the link.")}</p>
        </div>
        {dirty && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{t("Save the card first, so what you share shows your changes.")}</p>}

        <fieldset className="space-y-3">
          <legend className="sr-only">{t("Where the link goes")}</legend>
          <label className="flex items-start gap-2 text-sm">
            <input type="radio" className="mt-1" checked={target === "home"} onChange={() => setTarget("home")} />
            <span><span className="font-medium">{t("Your home page")}</span><span className="block text-ink-500">{t("People see your public page. They can't join from there unless joining is open.")}</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="radio" className="mt-1" checked={target === "join"} disabled={info.signup_mode === "invite"} onChange={() => setTarget("join")} />
            <span>
              <span className="font-medium">{info.signup_mode === "open" ? t("The page to join") : t("The page to ask to join")}</span>
              <span className="block text-ink-500">
                {info.signup_mode === "invite"
                  ? <>{t("Joining is by invitation only. Turn on \"Ask to join\" in")} <Link className="underline" to="/app/admin/site">{t("Site settings")}</Link>.</>
                  : info.signup_mode === "open" ? t("Anyone with the link can make an account.") : t("People ask, and you approve each one on the Admin page.")}
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="radio" className="mt-1" checked={target === "invite"} onChange={() => setTarget("invite")} />
            <span><span className="font-medium">{t("A new invite link")}</span><span className="block text-ink-500">{t("Works even when joining is by invitation only. You can remove it any time on the Invite page.")}</span></span>
          </label>
          {target === "invite" && !inviteLink && (
            <div className="ml-6 space-y-3 rounded-lg bg-ink-50 p-3 text-sm">
              <p className="text-amber-800">{t("Anyone who sees your post can use this link, so keep approval on unless you want everyone in.")}</p>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={approval} onChange={(e) => setApproval(e.target.checked)} />
                {t("I approve each person before they get in")}
              </label>
              <label className="flex items-center gap-2">
                {t("Works for")}
                <select className="input w-auto py-1" value={days ?? ""} onChange={(e) => setDays(e.target.value ? Number(e.target.value) : null)}>
                  <option value="7">{t("1 week")}</option>
                  <option value="30">{t("1 month")}</option>
                  <option value="90">{t("3 months")}</option>
                  <option value="365">{t("1 year")}</option>
                  <option value="">{t("Until I remove it")}</option>
                </select>
              </label>
              {linkError && <p className="text-rose-600">{linkError}</p>}
              <button type="button" className="btn-primary" disabled={making} onClick={makeInvite}><Link2 size={16} /> {making ? t("Creating…") : t("Make the link")}</button>
            </div>
          )}
        </fieldset>

        {link && (
          <div className="space-y-4">
            <div className="flex gap-2">
              <input className="input font-mono text-xs" readOnly value={link} onFocus={(e) => e.target.select()} />
              <button type="button" className="btn-secondary" onClick={() => copy("link")}><Copy size={16} /> {copied === "link" ? t("Copied") : t("Copy")}</button>
            </div>
            <label className="block space-y-1">
              <span className="text-sm font-medium">{t("Words for your post")}</span>
              <textarea className="input" rows={3} value={postText} onChange={(e) => setPostText(e.target.value)} />
              <span className="text-xs text-ink-500">{t("Facebook doesn't let a site fill in your post, so copy these and paste them in.")}</span>
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-secondary" onClick={() => copy("text")}><Copy size={16} /> {copied === "text" ? t("Copied") : t("Copy words and link")}</button>
              <a className="btn-primary" href={facebook} target="_blank" rel="noopener noreferrer">{t("Share on Facebook")}</a>
              <a className="btn-secondary" href={x} target="_blank" rel="noopener noreferrer">{t("Post on X")}</a>
              {canShare && <button type="button" className="btn-secondary" onClick={shareNative}><Share2 size={16} /> {t("Share…")}</button>}
              <a className="btn-secondary" href={cardUrl} download="share-card.png"><Download size={16} /> {t("Download the picture")}</a>
            </div>
            <p className="text-xs text-ink-500">{t("If you change the card after posting, Facebook may keep showing the old picture for a while.")}</p>
          </div>
        )}
      </section>
    </div>
  );
}
