import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { api, errorText } from "../../lib/api";
import type { Post } from "../../lib/types";
import PostCard from "../../components/PostCard";
import Spinner from "../../components/Spinner";
import { t } from "../../lib/i18n";

/** One post on its own page with its comments open, for links from notifications. */
export default function PostPage() {
  const { id } = useParams();
  const [post, setPost] = useState<Post | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPost(await api.get<Post>(`/api/posts/${id}`));
    } catch (err) {
      setPost(null);
      setError(errorText(err));
    }
  }, [id]);
  useEffect(() => void load(), [load]);

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <Link to="/app" className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-900"><ArrowLeft size={16} /> {t("Feed")}</Link>
      {error && <p className="card p-6 text-center text-ink-500">{error === t("Post not found") ? t("This post is no longer here.") : error}</p>}
      {!post && !error && <Spinner full />}
      {post && <PostCard post={post} onChange={load} openComments />}
    </div>
  );
}
