import { useState } from "react";
import { Heart, SmilePlus } from "lucide-react";
import type { Post } from "../lib/types";
import { t } from "../lib/i18n";

export const REACTIONS = [
  ["like", "❤️", t("Love")], ["haha", "😂", t("Haha")], ["wow", "😮", t("Wow")],
  ["sad", "😢", t("Sad")], ["yay", "🎉", t("Yay")], ["thumbs", "👍", t("Thumbs up")],
] as const;

const EMOJI: Record<string, string> = Object.fromEntries(REACTIONS.map(([type, emoji]) => [type, emoji]));

/**
 * The heart under a post, the other reactions behind the smiley, and how many
 * of each the post has. Each person gives one reaction; picking it again takes it back.
 */
export default function ReactionBar({ post, onReact }: { post: Post; onReact: (type: string | null) => void }) {
  const [picking, setPicking] = useState(false);
  // Sites from before reactions only know likes.
  const reactions = post.reactions ?? (post.like_count ? { like: post.like_count } : {});
  const mine = post.reactions ? post.my_reaction : post.liked ? "like" : null;
  const kinds = Object.entries(reactions).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const onlyLikes = kinds.every(([type]) => type === "like");

  const choose = (type: string) => {
    setPicking(false);
    onReact(mine === type ? null : type);
  };

  return (
    <div className="relative flex items-center gap-1">
      <button
        onClick={() => onReact(mine ? null : "like")}
        className={`flex items-center gap-1 ${mine ? "text-rose-600" : "hover:text-rose-600"}`}
        aria-label={mine ? t("Take back your reaction") : t("Love this post")}
        aria-pressed={Boolean(mine)}
      >
        {mine && mine !== "like" ? <span className="text-base leading-none">{EMOJI[mine] ?? "❤️"}</span> : <Heart size={18} fill={mine ? "currentColor" : "none"} />}
        {post.like_count}
      </button>
      {!onlyLikes && (
        <span className="ml-1 flex items-center gap-1.5 text-xs text-ink-500" aria-label={t("Reactions")}>
          {kinds.map(([type, n]) => <span key={type} title={type}>{EMOJI[type] ?? "❤️"} {n}</span>)}
        </span>
      )}
      {post.reactions && (
        <button onClick={() => setPicking(!picking)} className="ml-1 text-ink-400 hover:text-primary-700" aria-label={t("Choose a reaction")} aria-expanded={picking}>
          <SmilePlus size={17} />
        </button>
      )}
      {picking && (
        <div className="card absolute bottom-full left-0 z-20 mb-2 flex gap-1 p-1.5 shadow-lg" role="menu">
          {REACTIONS.map(([type, emoji, label]) => (
            <button
              key={type}
              role="menuitem"
              onClick={() => choose(type)}
              className={`flex h-9 w-9 items-center justify-center rounded-full text-xl transition hover:scale-125 ${mine === type ? "bg-primary-100" : "hover:bg-ink-100"}`}
              aria-label={label}
              title={label}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
