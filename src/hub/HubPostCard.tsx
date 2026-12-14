import { personLink } from "./pages/HubPeople";
import { Link } from "react-router-dom";
import { useEffect, useState } from "react";
import { MessageCircle, Pencil, Trash2 } from "lucide-react";
import Avatar from "../components/Avatar";
import Comments from "../components/Comments";
import ContentMenu, { type Request } from "../components/ContentMenu";
import MediaGrid from "../components/MediaGrid";
import FromFacebook from "../components/FromFacebook";
import PostEditor from "../components/PostEditor";
import ReactionBar from "../components/ReactionBar";
import RichText from "../components/RichText";
import { timeAgo } from "../lib/format";
import { displayName, type Comment } from "../lib/types";
import type { FeedPost } from "./feed";
import { useSitePeople } from "./people";
import SiteBadge from "./SiteBadge";
import { call, withSiteAuthor } from "./sites";
import { t } from "../lib/i18n";

/** A post in the combined feed. Every action goes to the site the post came from. */
export default function HubPostCard({ post, onChange, openComments = false }: { post: FeedPost; onChange: () => void; openComments?: boolean }) {
  const { site } = post;
  const me = site.user;
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canDelete = me.id === post.user_id || me.is_admin;
  const [editing, setEditing] = useState(false);
  const edited = Boolean(post.updated_at) && post.updated_at > post.created_at;
  // Names to suggest after "@" are only needed once someone is writing.
  const people = useSitePeople(site, comments !== null || editing);
  const request: Request = (method, path, body) => call(site, method, path, body);

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function saveEdit(content: string, is_public: boolean) {
    await call(site, "PATCH", `/api/posts/${post.id}`, { content, is_public });
    setEditing(false);
    onChange();
  }

  const loadComments = () => act(async () => {
    const rows = await call<Comment[]>(site, "GET", `/api/posts/${post.id}/comments`);
    setComments(rows.map((c) => ({ ...c, author: withSiteAuthor(site, c.author) })));
  });

  useEffect(() => {
    if (openComments) void loadComments();
  }, [openComments, post.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const react = (type: string | null) => act(async () => {
    if (type) await call(site, "POST", `/api/posts/${post.id}/like`, { type });
    else await call(site, "DELETE", `/api/posts/${post.id}/like`);
    onChange();
  });

  async function addComment(content: string, parent_id: string | null) {
    setError(null);
    try {
      await call(site, "POST", `/api/posts/${post.id}/comments`, { content, parent_id });
    } catch (err) {
      setError((err as Error).message);
      throw err;
    }
    await loadComments();
    onChange();
  }

  const deleteComment = (id: string) => act(async () => {
    await call(site, "DELETE", `/api/comments/${id}`);
    await loadComments();
    onChange();
  });

  const deletePost = () => {
    if (!confirm(t("Delete this post?"))) return;
    void act(async () => {
      await call(site, "DELETE", `/api/posts/${post.id}`);
      onChange();
    });
  };

  return (
    <article className="card space-y-3 p-4">
      <header className="flex items-center gap-3">
        <Link to={personLink(site, post.user_id)}><Avatar profile={post.author} /></Link>
        <div className="min-w-0 flex-1">
          <Link to={personLink(site, post.user_id)} className="block font-semibold hover:underline">{displayName(post.author)}</Link>
          <div className="flex min-w-0 items-center gap-1 text-xs text-ink-500">
            <SiteBadge site={site} />
            <span>·</span>
            <span className="shrink-0">{timeAgo(post.created_at)}{edited && ` · ${t("edited")}`}</span>
            {post.circle && <><span>·</span><span className="truncate" title={t("Only the people in this circle see this post")}>{post.circle.name}</span></>}
          </div>
        </div>
        {me.id !== post.user_id && (
          <ContentMenu request={request} postId={post.id} person={{ id: post.user_id, name: displayName(post.author) }} onChange={onChange} />
        )}
        {me.id === post.user_id && !editing && (
          <button onClick={() => setEditing(true)} className="text-ink-400 hover:text-primary-700" aria-label={t("Edit post")}><Pencil size={17} /></button>
        )}
        {canDelete && (
          <button onClick={deletePost} className="text-ink-400 hover:text-rose-600" aria-label={t("Delete post")}>
            <Trash2 size={18} />
          </button>
        )}
      </header>

      {editing
        ? <PostEditor content={post.content} isPublic={post.is_public} hasMedia={post.media_urls.length > 0} forCircle={Boolean(post.circle)} people={people} onSave={saveEdit} onCancel={() => setEditing(false)} />
        : post.content && <RichText text={post.content} mentions={post.mentions} media previews={site.info.features.includes("link-previews") ? request : undefined} />}
      <FromFacebook info={post.from_facebook} />
      <MediaGrid urls={post.media_urls} pending={post.pending_media} since={post.created_at} />

      <div className="flex gap-4 border-t border-ink-100 pt-2 text-sm text-ink-600">
        <ReactionBar post={post} onReact={(type) => void react(type)} />
        <button onClick={() => (comments ? setComments(null) : void loadComments())} className="flex items-center gap-1 hover:text-primary-700">
          <MessageCircle size={18} /> {post.comment_count}
        </button>
      </div>
      {error && <p className="text-sm text-rose-600">{error}</p>}

      {comments && (
        <Comments comments={comments} me={me} people={people} request={request} onAdd={addComment} onDelete={(id) => void deleteComment(id)} />
      )}
    </article>
  );
}
