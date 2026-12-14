import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Check, Link2 } from "lucide-react";
import { api } from "../../lib/api";
import type { PublicPost } from "../../lib/types";
import MediaGrid from "../../components/MediaGrid";
import RichText from "../../components/RichText";
import Spinner from "../../components/Spinner";
import { locale, t } from "../../lib/i18n";

/** One public post on its own page, so it can be linked to and shared. */
export default function PublicPostPage() {
  const { id } = useParams();
  const [post, setPost] = useState<PublicPost | null | undefined>(undefined);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setPost(undefined);
    api.get<PublicPost>(`/api/public/posts/${id}`).then(setPost).catch(() => setPost(null));
  }, [id]);

  if (post === undefined) return <Spinner full />;
  if (post === null) {
    return (
      <p className="p-12 text-center text-ink-500">
        {t("This post isn't public any more, or was removed.")} <Link className="underline" to="/">{t("Back to the home page")}</Link>.
      </p>
    );
  }

  async function copy() {
    await navigator.clipboard.writeText(window.location.href).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="mx-auto max-w-2xl px-4 py-8 sm:py-12">
      <Link to="/" className="mb-4 inline-flex items-center gap-1 text-sm text-ink-600 hover:underline">
        <ArrowLeft size={16} /> {t("Home")}
      </Link>
      <article className="card space-y-4 p-6 sm:p-8">
        <p className="text-xs font-medium tracking-wide text-ink-500 uppercase">
          {new Date(post.created_at).toLocaleDateString(locale(), { year: "numeric", month: "long", day: "numeric" })}
        </p>
        {post.content && <RichText text={post.content} className="text-lg leading-relaxed" media />}
        <MediaGrid urls={post.media_urls} />
        <button className="btn-secondary" onClick={() => void copy()}>
          {copied ? <><Check size={16} /> {t("Link copied")}</> : <><Link2 size={16} /> {t("Copy link")}</>}
        </button>
      </article>
    </div>
  );
}
