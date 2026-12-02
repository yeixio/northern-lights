import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { t } from "../lib/i18n";

/**
 * The search field. With `onSearch` it reports what was typed, shortly after
 * the person stops typing; pages that only link to search pass `onSubmit`.
 */
export default function SearchBox({ value = "", placeholder = t("Search"), onSearch, onSubmit, autoFocus = false }: {
  value?: string;
  placeholder?: string;
  onSearch?: (q: string) => void;
  onSubmit?: (q: string) => void;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState(value);
  useEffect(() => {
    if (!onSearch || text.trim() === value.trim()) return;
    const timer = setTimeout(() => onSearch(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <form
      role="search"
      className="relative"
      onSubmit={(e) => {
        e.preventDefault();
        (onSubmit ?? onSearch)?.(text.trim());
      }}
    >
      <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-400" />
      <input className="input pl-9" type="search" aria-label={t("Search")} autoFocus={autoFocus} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} />
    </form>
  );
}
