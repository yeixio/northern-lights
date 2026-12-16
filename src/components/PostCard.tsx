import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Globe, MessageCircle, Pencil, Trash2, Users } from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../auth/AuthProvider";
import { displayName, type Comment, type Post } from "../lib/types";
import { timeAgo } from "../lib/format";
import { usePeople } from "../lib/people";
import Avatar from "./Avatar";
import Comments from "./Comments";
import MediaGrid from "./MediaGrid";
import FromFacebook from "./FromFacebook";
import PostEditor from "./PostEditor";
import ContentMenu, { webRequest } from "./ContentMenu";
import ReactionBar from "./ReactionBar";
import RichText from "./RichText";
import { t } from "../lib/i18n";

const personLink = (id: string) => `/app/people/${id}`;

export default function PostCard({ post, onChange, openComments = false }: { post: Post; onChange: () => void; openComments?: boolean }) {
  const { user: profile } = useAuth();
  const people = usePeople();
  const [comments, setComments] = useState<Comment[] | null>(null);
  const canDelete = profile && (profile.id === post.user_id || profile.is_admin);
  const [editing, setEditing] = useState(false);
  const edited = post.updated_at > post.created_at;

  async function saveEdit(content: string, is_public: boolean) {
    await api.patch(`/api/posts/${post.id}`, { content, is_public });
    setEditing(false);
    onChange();
  }

  async function react(type: string | null) {
    if (type) await api.post(`/api/posts/${post.id}/like`, { type });
    else await api.del(`/api/posts/${post.id}/like`);
    onChange();
  }

  async function loadComments() {
    setComments(await api.get<Comment[]>(`/api/posts/${post.id}/comments`));
  }
  useEffect(() => {
    if (openComments) void loadComments();
  }, [openComments, post.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function addComment(content: string, parent_id: string | null) {
    await api.post(`/api/posts/${post.id}/comments`, { content, parent_id });
    await loadComments();
    onChange();
  }

  async function deleteComment(id: string) {
    await api.del(`/api/comments/${id}`);
    await loadComments();
    onChange();
  }

  async function deletePost() {
    if (!confirm(t("Delete this post?"))) return;
    await api.del(`/api/posts/${post.id}`);
    onChange();
  }

  return (
    <article className="card space-y-3 p-4">
      <header className="flex items-center gap-3">
        <Link to={`/app/people/${post.user_id}`}><Avatar profile={post.author} /></Link>
        <div className="min-w-0 flex-1">
          <Link to={`/app/people/${post.user_id}`} className="font-semibold hover:underline">
            {displayName(post.author)}
          </Link>
          <div className="flex items-center gap-1 text-xs text-ink-500">
            {timeAgo(post.created_at)}
            {edited && <><span>·</span>{t("edited")}</>}
            {post.circle && <><span>·</span><Link to={`/app?circle=${post.circle.id}`} className="inline-flex items-center gap-1 hover:underline" title={t("Only the people in this circle see this post")}><Users size={12} /> {post.circle.name}</Link></>}
            {post.is_public && <><span>·</span><Link to={`/updates/${post.id}`} className="inline-flex items-center gap-1 hover:underline" title={t("Open the public page for this post, to share its link")}><Globe size={12} /> {t("Public")}</Link></>}
          </div>
        </div>
        {profile && profile.id !== post.user_id && (
          <ContentMenu request={webRequest} postId={post.id} person={{ id: post.user_id, name: displayName(post.author) }} onChange={onChange} />
        )}
        {profile?.id === post.user_id && !editing && (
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
        : post.content && <RichText text={post.content} mentions={post.mentions} personLink={personLink} media previews={webRequest} />}
      <FromFacebook info={post.from_facebook} />
      <MediaGrid urls={post.media_urls} pending={post.pending_media} since={post.created_at} me={profile} />

      <div className="flex gap-4 border-t border-ink-100 pt-2 text-sm text-ink-600">
        <ReactionBar post={post} onReact={(type) => void react(type)} />
        <button
          onClick={() => (comments ? setComments(null) : void loadComments())}
          className="flex items-center gap-1 hover:text-primary-700"
        >
          <MessageCircle size={18} /> {post.comment_count}
        </button>
      </div>

      {comments && profile && (
        <Comments comments={comments} me={profile} people={people} request={webRequest} personLink={personLink} onAdd={addComment} onDelete={(id) => void deleteComment(id)} />
      )}
    </article>
  );
}
