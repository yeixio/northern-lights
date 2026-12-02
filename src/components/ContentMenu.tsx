import { useEffect, useRef, useState } from "react";
import { Ban, EyeOff, Flag, MoreHorizontal } from "lucide-react";
import { api } from "../lib/api";
import { Modal } from "./ui";
import { t } from "../lib/i18n";

/** How to reach the site the content is on: the website calls itself, the app calls one of its sites. */
export type Request = (method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown) => Promise<unknown>;

export const webRequest: Request = (method, path, body) => (method === "POST" ? api.post(path, body) : method === "PATCH" ? api.patch(path, body) : api.del(path));

export type ReportKind = "post" | "comment" | "message" | "member";

const LABEL: Record<ReportKind, string> = { post: t("Report this post"), comment: t("Report this comment"), message: t("Report this message"), member: t("Report this person") };

/** Asks why, then sends the report to the site's admins. */
export function ReportDialog({ request, kind, id, onClose }: { request: Request; kind: ReportKind; id: string; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [state, setState] = useState<"form" | "sent">("form");
  const [error, setError] = useState<string | null>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await request("POST", "/api/reports", { kind, id, reason });
      setState("sent");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Modal title={LABEL[kind]} onClose={onClose}>
      {state === "sent" ? (
        <div className="space-y-4">
          <p className="text-sm text-ink-600">{t("Thanks. The people who run this site have been told and will take a look.")}</p>
          <button className="btn-primary" onClick={onClose}>{t("Done")}</button>
        </div>
      ) : (
        <form onSubmit={send} className="space-y-3">
          <p className="text-sm text-ink-600">{t("Your report goes to this site's admins. The person you report isn't told who reported them.")}</p>
          <textarea className="input min-h-24" autoFocus maxLength={2000} placeholder={t("What's wrong with it? (optional)")} value={reason} onChange={(e) => setReason(e.target.value)} />
          {error && <p className="text-sm text-rose-600">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={onClose}>{t("Cancel")}</button>
            <button className="btn-danger">{t("Send report")}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** A small flag button that reports one comment or message. */
export function ReportButton({ request, kind, id }: { request: Request; kind: ReportKind; id: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="text-ink-400 hover:text-rose-600" aria-label={LABEL[kind]} title={t("Report")}>
        <Flag size={14} />
      </button>
      {open && <ReportDialog request={request} kind={kind} id={id} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * The "…" menu on someone else's post, profile or conversation: hide the post,
 * report it or the person, and block or unblock the person.
 */
export default function ContentMenu({ request, postId, person, blocked = false, onChange }: {
  request: Request;
  postId?: string;
  person: { id: string; name: string };
  blocked?: boolean;
  onChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<ReportKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  async function act(fn: () => Promise<unknown>) {
    setOpen(false);
    setError(null);
    try {
      await fn();
      onChange();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const hide = () => act(() => request("POST", `/api/posts/${postId}/hide`));
  const block = () => {
    if (!confirm(t("Block {0}? You won't see their posts, comments or messages, and they can't message you. They aren't told.", [person.name]))) return setOpen(false);
    void act(() => request("POST", `/api/people/${person.id}/block`));
  };
  const unblock = () => act(() => request("DELETE", `/api/people/${person.id}/block`));
  const item = "flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-ink-100";

  return (
    <div ref={root} className="relative">
      <button type="button" onClick={() => setOpen(!open)} className="flex h-8 w-8 items-center justify-center rounded-lg text-ink-400 hover:bg-ink-100 hover:text-ink-900" aria-label={t("More options")} aria-haspopup="menu" aria-expanded={open}>
        <MoreHorizontal size={18} />
      </button>
      {open && (
        <div role="menu" className="card absolute right-0 z-20 mt-1 w-56 overflow-hidden py-1 shadow-lg">
          {postId && <button role="menuitem" className={item} onClick={hide}><EyeOff size={16} /> {t("Hide this post")}</button>}
          {postId && <button role="menuitem" className={item} onClick={() => { setOpen(false); setReport("post"); }}><Flag size={16} /> {t("Report this post")}</button>}
          {!postId && <button role="menuitem" className={item} onClick={() => { setOpen(false); setReport("member"); }}><Flag size={16} /> {t("Report {0}", [person.name])}</button>}
          {blocked
            ? <button role="menuitem" className={item} onClick={unblock}><Ban size={16} /> {t("Unblock {0}", [person.name])}</button>
            : <button role="menuitem" className={`${item} text-rose-600`} onClick={block}><Ban size={16} /> {t("Block {0}", [person.name])}</button>}
        </div>
      )}
      {error && <p className="absolute right-0 z-20 mt-1 w-56 rounded-lg bg-rose-50 p-2 text-xs text-rose-700">{error}</p>}
      {report && <ReportDialog request={request} kind={report} id={report === "post" ? postId! : person.id} onClose={() => setReport(null)} />}
    </div>
  );
}
