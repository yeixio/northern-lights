import { useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { ArrowLeft, FileArchive, FolderOpen } from "lucide-react";
import { errorText } from "../../lib/api";
import { buildPlan, type ImportPlan } from "../../lib/facebook";
import { buildGooglePhotosPlan } from "../../lib/googlePhotos";
import { buildInstagramPlan } from "../../lib/instagram";
import { runImport, type ImportProgress } from "../../lib/importer";
import { folderEntries, readZip, type ArchiveEntry } from "../../lib/zip";
import Spinner from "../../components/Spinner";
import { language, t, tn } from "../../lib/i18n";
import { rich } from "../../lib/rich";

type State =
  | { step: "pick" }
  | { step: "scanning" }
  | { step: "ready"; plan: ImportPlan }
  | { step: "importing"; plan: ImportPlan; progress: ImportProgress | null }
  | { step: "done"; plan: ImportPlan; progress: ImportProgress; stopped: string | null };


const bold = (text: string) => <b>{text}</b>;

interface Source {
  name: string;
  intro: string;
  steps: ReactNode;
  plan: (entries: ArchiveEntry[]) => Promise<ImportPlan>;
}

/** Where photos can be brought in from. Each reads its own kind of export into the same plan. */
export const SOURCES: Record<string, Source> = {
  facebook: {
    name: "Facebook",
    intro: t("Bring your Facebook photos and videos here, with their albums, captions, comments and dates."),
    steps: (
      <>
        <li>{rich("On Facebook, open <0>Settings → Accounts Center → Your information and permissions → Export your information</0> (called <0>Download your information</0> in some versions).", [bold])}</li>
        <li>{rich("Choose <0>Photos and videos</0> (and <0>Posts</0> if you want those too), set the format to <0>JSON</0>, media quality to <0>High</0>, and the date range to <0>All time</0>.", [bold])}</li>
        <li>{t("When Facebook says it's ready, download the zip file. Big accounts get several; choose them all at once below.")}</li>
      </>
    ),
    plan: buildPlan,
  },
  instagram: {
    name: "Instagram",
    intro: t("Bring your Instagram posts, reels and stories here, with their captions and dates."),
    steps: (
      <>
        <li>{rich("On Instagram, open <0>Settings → Accounts Center → Your information and permissions → Export your information</0> (called <0>Download your information</0> in some versions).", [bold])}</li>
        <li>{rich("Choose to export to your device, pick <0>Posts</0>, <0>Reels</0> and <0>Stories</0> (or everything), set the format to <0>JSON</0>, media quality to <0>High</0>, and the date range to <0>All time</0>.", [bold])}</li>
        <li>{t("When Instagram says it's ready, download the zip file. Big accounts get several; choose them all at once below.")}</li>
      </>
    ),
    plan: buildInstagramPlan,
  },
  "google-photos": {
    name: t("Google Photos"),
    intro: t("Bring your Google Photos here, album by album, with the dates they were taken and their descriptions."),
    steps: (
      <>
        <li>{rich("Open <0>takeout.google.com</0>, choose <0>Deselect all</0>, then tick only <0>Google Photos</0>. With \"All photo albums included\" you can pick just some albums.", [bold])}</li>
        <li>{rich("Choose <0>.zip</0> as the file type and create the export.", [bold])}</li>
        <li>{t("When Google says it's ready, download the zip file. Big libraries get several; choose them all at once below.")}</li>
      </>
    ),
    plan: buildGooglePhotosPlan,
  },
};

export default function ImportPage() {
  const source = SOURCES[useParams().source ?? ""];
  if (!source) return <Navigate to="/app/albums" replace />;
  return <Import key={source.name} source={source} />;
}

function Import({ source }: { source: Source }) {
  const [state, setState] = useState<State>({ step: "pick" });
  const [error, setError] = useState<string | null>(null);
  const [withPosts, setWithPosts] = useState(false);
  const zipInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);

  async function scan(load: () => Promise<ArchiveEntry[]>) {
    setError(null);
    setState({ step: "scanning" });
    try {
      const plan = await source.plan(await load());
      if (plan.albums.length === 0) throw new Error(t("No photos or videos were found in this export."));
      setState({ step: "ready", plan });
    } catch (err) {
      setError(errorText(err));
      setState({ step: "pick" });
    }
  }

  async function start(plan: ImportPlan) {
    abort.current = new AbortController();
    setState({ step: "importing", plan, progress: null });
    let last: ImportProgress = { done: 0, total: 0, step: "", skipped: [], albums: 0, posts: 0, comments: 0, removed: 0 };
    try {
      last = await runImport(plan, {
        posts: withPosts,
        signal: abort.current.signal,
        onProgress: (progress) => {
          last = progress;
          setState({ step: "importing", plan, progress });
        },
      });
      setState({ step: "done", plan, progress: last, stopped: null });
    } catch (err) {
      const stopped = abort.current.signal.aborted ? t("Import stopped.") : errorText(err);
      setState({ step: "done", plan, progress: last, stopped });
    }
  }

  return (
    <div className="max-w-2xl space-y-4">
      <Link to="/app/albums" className="inline-flex items-center gap-1 text-sm text-ink-600 hover:underline"><ArrowLeft size={16} /> {t("Albums")}</Link>
      <h1 className="text-2xl font-semibold">{t("Import from {0}", [source.name])}</h1>

      {state.step === "pick" && (
        <>
          <div className="card space-y-3 p-4 text-sm text-ink-700">
            <p>{source.intro}</p>
            <ol className="list-decimal space-y-1 pl-5">{source.steps}</ol>
            <p className="text-ink-500">{t("The zip is read in your browser, so nothing except the photos themselves is sent to this site.")}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" onClick={() => zipInput.current?.click()}><FileArchive size={16} /> {t("Choose zip file(s)")}</button>
            <button className="btn-secondary" onClick={() => folderInput.current?.click()}><FolderOpen size={16} /> {t("Choose an unzipped folder")}</button>
          </div>
          <input ref={zipInput} type="file" accept=".zip,application/zip" multiple hidden onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) void scan(async () => (await Promise.all(files.map(readZip))).flat());
          }} />
          <input ref={folderInput} type="file" hidden {...{ webkitdirectory: "" }} onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) void scan(async () => folderEntries(files));
          }} />
        </>
      )}

      {state.step === "scanning" && <div className="card flex items-center gap-3 p-4 text-sm"><Spinner /> {t("Reading your export…")}</div>}

      {state.step === "ready" && (
        <div className="card space-y-4 p-4 text-sm">
          <p>
            {t("Found:")}{" "}
            {[
              tn(state.plan.photos, "1 photo", "{n} photos"),
              state.plan.videos > 0 && tn(state.plan.videos, "1 video", "{n} videos"),
              tn(state.plan.albums.length, "1 album", "{n} albums"),
              state.plan.posts.length > 0 && tn(state.plan.posts.length, "1 post", "{n} posts"),
              !!state.plan.comments && tn(state.plan.comments, "1 comment", "{n} comments"),
            ].filter(Boolean).map((part, i) => <span key={i}>{i > 0 && ", "}<b>{part}</b></span>)}.
          </p>
          {state.plan.missing > 0 && (
            <p className="text-amber-700">
              {tn(state.plan.missing, "1 file mentioned in the export wasn't in what you chose.", "{n} files mentioned in the export weren't in what you chose.")}{" "}
              {t("If {0} gave you several zip files, start again and choose all of them together.", [source.name])}
            </p>
          )}
          <ul className="max-h-48 space-y-0.5 overflow-auto text-ink-600">
            {state.plan.albums.map((a) => <li key={a.key}>{a.title} <span className="text-ink-400">({a.items.length})</span></li>)}
          </ul>
          {state.plan.posts.length > 0 && (
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={withPosts} onChange={(e) => setWithPosts(e.target.checked)} />
              <span>{tn(state.plan.posts.length, "Also add my 1 post to the feed, with its original date.", "Also add my {n} posts to the feed, with their original dates.")}</span>
            </label>
          )}
          <p className="text-ink-500">
            {t("Everything is imported as members-only. You can choose which albums to show on the public page afterwards. Keep this page open while it runs; if it's interrupted, run it again and it will pick up where it left off.")}
          </p>
          <div className="flex gap-2">
            <button className="btn-primary" onClick={() => void start(state.plan)}>{t("Start import")}</button>
            <button className="btn-secondary" onClick={() => setState({ step: "pick" })}>{t("Cancel")}</button>
          </div>
        </div>
      )}

      {state.step === "importing" && (
        <div className="card space-y-3 p-4 text-sm">
          <ProgressBar progress={state.progress} />
          <button className="btn-secondary" onClick={() => abort.current?.abort()}>{t("Stop")}</button>
        </div>
      )}

      {state.step === "done" && (
        <div className="card space-y-3 p-4 text-sm">
          {state.stopped
            ? <p className="text-rose-600">{t("{0} Run the import again to continue; what's already here won't be copied twice.", [state.stopped])}</p>
            : <p className="font-medium text-primary-700">{t("Import finished.")}</p>}
          <p>
            {t("{0} of {1} are here, in {2}.", [
              (state.progress.done - state.progress.skipped.length).toLocaleString(language()),
              tn(state.progress.total, "1 photo and video", "{n} photos and videos"),
              tn(state.progress.albums, "1 album", "{n} albums"),
            ])}
            {state.progress.posts > 0 && <> {tn(state.progress.posts, "1 post was added to the feed.", "{n} posts were added to the feed.")}</>}
            {state.progress.comments > 0 && <> {tn(state.progress.comments, "1 comment was added.", "{n} comments were added.")}</>}
            {state.progress.removed > 0 && <> {tn(state.progress.removed, "1 sticker or post from someone else's timeline that an earlier import brought in was taken away.", "{n} stickers and posts from other people's timelines that an earlier import brought in were taken away.")}</>}
          </p>
          {state.progress.skipped.length > 0 && (
            <details>
              <summary className="cursor-pointer text-amber-700">{tn(state.progress.skipped.length, "1 file skipped", "{n} files skipped")}</summary>
              <ul className="mt-2 max-h-48 overflow-auto text-ink-600">
                {state.progress.skipped.map((s) => <li key={s.name}>{s.name}: {s.reason}</li>)}
              </ul>
            </details>
          )}
          <div className="flex gap-2">
            <Link to="/app/albums" className="btn-primary">{t("See albums")}</Link>
            {state.stopped && <button className="btn-secondary" onClick={() => void start(state.plan)}>{t("Resume")}</button>}
          </div>
        </div>
      )}

      {error && <p className="text-sm text-rose-600">{error}</p>}
    </div>
  );
}

function ProgressBar({ progress }: { progress: ImportProgress | null }) {
  const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <div className="space-y-2">
      <div className="flex justify-between text-ink-600">
        <span className="truncate">{progress?.step ?? t("Starting…")}</span>
        <span>{progress ? `${progress.done.toLocaleString()} / ${progress.total.toLocaleString()}` : ""}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-ink-200">
        <div className="h-full bg-primary-500 transition-all" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
