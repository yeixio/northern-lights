import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import Spinner from "../../components/Spinner";
import type { Post } from "../../lib/types";
import { fromSite, type FeedPost } from "../feed";
import HubPostCard from "../HubPostCard";
import { call, useSites } from "../sites";
import { t } from "../../lib/i18n";

/** One post with its comments open: /post?site=<site url>&id=<post id>. */
export default function HubPost() {
  const [params] = useSearchParams();
  const site = useSites().find((s) => s.url === params.get("site") && !s.signedOut);
  const id = params.get("id");
  const [post, setPost] = useState<FeedPost | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!site || !id) return setError(t("This post is no longer here."));
    try {
      setPost(fromSite(site, await call<Post>(site, "GET", `/api/posts/${id}`)));
    } catch (err) {
      setPost(null);
      setError((err as Error).message === t("Post not found") ? t("This post is no longer here.") : (err as Error).message);
    }
  }, [site?.url, site?.token, id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => void load(), [load]);

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <Link to="/notifications" className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-900"><ArrowLeft size={16} /> {t("Notifications")}</Link>
      {error && <p className="card p-6 text-center text-ink-500">{error}</p>}
      {!post && !error && <Spinner full />}
      {post && <HubPostCard post={post} onChange={load} openComments />}
    </div>
  );
}
