import { useRef, useState } from "react";
import { displayName, type Author } from "../lib/types";
import Avatar from "./Avatar";

/** What's being typed after an "@" just before the cursor, if anything. */
function mentionQuery(text: string, caret: number) {
  const m = /(^|\s)@([^\s@][^@\n]{0,30})?$/.exec(text.slice(0, caret));
  return m ? { query: (m[2] ?? "").toLowerCase(), start: caret - (m[2]?.length ?? 0) - 1 } : null;
}

/**
 * A text box that suggests members while typing "@na…" and puts in the full
 * "@Name", which the site turns into a mention when the text is saved.
 */
export default function MentionInput({ value, onChange, people, multiline = false, ...rest }: {
  value: string;
  onChange: (value: string) => void;
  people: Author[];
  multiline?: boolean;
  className?: string;
  placeholder?: string;
  autoFocus?: boolean;
  maxLength?: number;
}) {
  const box = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const [caret, setCaret] = useState(0);
  const [index, setIndex] = useState(0);
  const [closed, setClosed] = useState(false);

  const found = closed ? null : mentionQuery(value, caret);
  const matches = found
    ? people.filter((p) => displayName(p).toLowerCase().split(/\s+/).some((w) => w.startsWith(found.query)) || displayName(p).toLowerCase().startsWith(found.query)).slice(0, 6)
    : [];
  const open = matches.length > 0;

  function pick(p: Author) {
    if (!found) return;
    const name = `@${displayName(p)} `;
    const next = value.slice(0, found.start) + name + value.slice(caret);
    onChange(next);
    const at = found.start + name.length;
    setCaret(at);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(at, at);
    });
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (!open) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => (i + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      pick(matches[Math.min(index, matches.length - 1)]);
    } else if (e.key === "Escape") {
      e.stopPropagation();
      setClosed(true);
    }
  }

  const props = {
    ref: box,
    value,
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      onChange(e.target.value);
      setCaret(e.target.selectionStart ?? e.target.value.length);
      setClosed(false);
      setIndex(0);
    },
    onSelect: (e: React.SyntheticEvent<HTMLTextAreaElement | HTMLInputElement>) => setCaret(e.currentTarget.selectionStart ?? 0),
    onKeyDown,
    onBlur: () => setTimeout(() => setClosed(true), 150), // after a click on a suggestion lands
    ...rest,
  };

  return (
    <div className="relative min-w-0 flex-1">
      {multiline ? <textarea {...props} /> : <input {...props} />}
      {open && (
        <ul role="listbox" className="card absolute left-0 z-20 mt-1 w-64 max-w-full overflow-hidden py-1 shadow-lg">
          {matches.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === index}>
              <button
                type="button"
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm ${i === index ? "bg-primary-50" : "hover:bg-ink-100"}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(p)}
              >
                <Avatar profile={p} size="sm" /> <span className="truncate">{displayName(p)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
