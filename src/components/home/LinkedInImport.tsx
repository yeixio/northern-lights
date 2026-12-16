import { useRef, useState } from "react";
import { FileArchive } from "lucide-react";
import { applyLinkedIn, LINKEDIN_FILES, partsIn, readLinkedIn, type LinkedInPart, type LinkedInProfile } from "../../lib/linkedin";
import type { Section } from "../../lib/home";
import { readZip } from "../../lib/zip";
import { errorText } from "../../lib/api";
import { t, tn } from "../../lib/i18n";
import { rich } from "../../lib/rich";
import Spinner from "../Spinner";

/** Reads the export's profile files, from a zip or from CSV files chosen one by one. */
async function readFiles(files: File[]) {
  const texts: Record<string, string> = {};
  for (const file of files) {
    if (/\.zip$/i.test(file.name)) {
      for (const entry of await readZip(file)) {
        if (LINKEDIN_FILES.includes(entry.path.split("/").pop()!.toLowerCase())) texts[entry.path] = await (await entry.blob()).text();
      }
    } else if (/\.csv$/i.test(file.name)) texts[file.name] = await file.text();
  }
  return texts;
}

/**
 * Fills the professional page from LinkedIn's data export, read in the
 * browser. Email and phone are left unticked: they become public.
 */
export default function LinkedInImport({ onImport }: { onImport: (fill: (sections: Section[]) => Section[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<LinkedInProfile | null>(null);
  const [parts, setParts] = useState<Set<LinkedInPart>>(new Set());

  async function pick(files: File[]) {
    setBusy(true);
    setError(null);
    try {
      const profile = readLinkedIn(await readFiles(files));
      const has = partsIn(profile);
      if (has.length === 0) throw new Error(t("No profile was found in that file. Choose the zip LinkedIn sent you, or Profile.csv and Positions.csv from it."));
      setFound(profile);
      setParts(new Set(has.filter((p) => p !== "email" && p !== "phone")));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const label: Record<LinkedInPart, string> = found ? {
    profile: t("Name, headline and location"),
    about: t("About"),
    experience: tn(found.positions.length, "1 job", "{n} jobs"),
    education: tn(found.education.length, "1 school", "{n} schools"),
    certifications: tn(found.certifications.length, "1 certification", "{n} certifications"),
    skills: tn(found.skills.length, "1 skill", "{n} skills"),
    links: tn(found.websites.length, "1 website", "{n} websites"),
    email: t("Email address: {0}", [found.email]),
    phone: t("Phone number: {0}", [found.phone]),
  } : ({} as Record<LinkedInPart, string>);

  return (
    <div className="space-y-4 text-sm">
      {!found && (
        <>
          <ol className="list-decimal space-y-1.5 pl-5 text-ink-700">
            <li>{rich("On LinkedIn, open <0>Settings</0>, then <0>Data privacy</0>, then <0>Get a copy of your data</0>.", [(x) => <b>{x}</b>])}</li>
            <li>{t("Pick the files you want, or the larger archive, and request it. LinkedIn emails you when it's ready, usually within a few minutes for the smaller one.")}</li>
            <li>{t("Download the zip and choose it below.")}</li>
          </ol>
          <p className="text-ink-500">{t("The zip is read in your browser. Only what you choose is put on this page, and nothing is public until you save.")}</p>
          <button className="btn-primary" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? <Spinner /> : <FileArchive size={16} />} {t("Choose LinkedIn export")}
          </button>
          <input ref={input} type="file" accept=".zip,.csv,application/zip,text/csv" multiple hidden onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) void pick(files);
          }} />
        </>
      )}
      {error && <p className="text-rose-600">{error}</p>}
      {found && (
        <>
          <p className="font-medium">{t("Bring over:")}</p>
          <div className="space-y-2">
            {partsIn(found).map((part) => (
              <label key={part} className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5 accent-primary-600"
                  checked={parts.has(part)}
                  onChange={(e) => {
                    const next = new Set(parts);
                    if (e.target.checked) next.add(part);
                    else next.delete(part);
                    setParts(next);
                  }}
                />
                <span className="min-w-0 break-words">{label[part]}</span>
              </label>
            ))}
          </div>
          <p className="text-xs text-ink-500">{t("Each part replaces what that section says now. Photos aren't in LinkedIn's export, so add your photo and cover on the page.")}</p>
          <div className="flex gap-2">
            <button className="btn-primary" disabled={parts.size === 0} onClick={() => onImport((sections) => applyLinkedIn(sections, found, parts))}>
              {t("Put on page")}
            </button>
            <button className="btn-secondary" onClick={() => setFound(null)}>{t("Choose another file")}</button>
          </div>
        </>
      )}
    </div>
  );
}
