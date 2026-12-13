import { t } from "./i18n";

/** How far a batch of uploads is: which file (from 1), how many, and percent of all the bytes. */
export interface UploadProgress {
  file: number;
  files: number;
  percent: number;
}

/** An upload that didn't go through; `status` 0 means the connection dropped. */
export class UploadError extends Error {
  constructor(message: string, public status: number, public twoStep = false) {
    super(message);
  }
}

/**
 * Sends one file as a form, reporting the bytes sent as it goes (fetch can't).
 * A dropped connection is tried once more, after a moment: phones lose their
 * signal for a second often, and a video takes a while to send.
 */
export async function sendFile<T>(
  url: string, file: File, opts: { token?: string; credentials?: boolean }, onSent?: (bytes: number) => void,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await sendOnce<T>(url, file, opts, onSent);
    } catch (err) {
      if (!(err instanceof UploadError) || err.status !== 0 || attempt >= 2) throw err;
      onSent?.(0);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

function sendOnce<T>(url: string, file: File, opts: { token?: string; credentials?: boolean }, onSent?: (bytes: number) => void) {
  return new Promise<T>((resolve, reject) => {
    const form = new FormData();
    form.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.withCredentials = Boolean(opts.credentials);
    if (opts.token) xhr.setRequestHeader("Authorization", `Bearer ${opts.token}`);
    xhr.upload.onprogress = (e) => onSent?.(e.loaded);
    const dropped = () => reject(new UploadError(t("The upload of {0} stopped before it finished. Check your connection and try again.", [file.name || t("the file")]), 0));
    xhr.onerror = dropped;
    xhr.onabort = dropped;
    xhr.ontimeout = dropped;
    xhr.onload = () => {
      let data: { error?: string; two_step?: boolean } | null = null;
      try {
        data = xhr.getResponseHeader("content-type")?.includes("json") ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as T);
      // A proxy in front of the site answers a dropped or too slow upload with 502, 504 or 499.
      if ([0, 499, 502, 504].includes(xhr.status) && !data?.error) return dropped();
      reject(new UploadError(data?.error ? t(data.error) : t("Request failed ({0})", [xhr.status]), xhr.status, Boolean(data?.two_step)));
    };
    xhr.send(form);
  });
}

/** Uploads files one at a time, with progress over all of them. */
export async function sendEach<T>(
  url: string, files: File[], opts: { token?: string; credentials?: boolean }, onProgress?: (p: UploadProgress | null) => void,
): Promise<T[]> {
  const total = files.reduce((n, f) => n + f.size, 0) || 1;
  let before = 0;
  const out: T[] = [];
  try {
    for (const [i, f] of files.entries()) {
      const report = (bytes: number) => onProgress?.({ file: i + 1, files: files.length, percent: Math.min(100, Math.round(((before + bytes) / total) * 100)) });
      report(0);
      const got = await sendFile<T | T[]>(url, f, opts, report);
      out.push(...(Array.isArray(got) ? got : [got]));
      before += f.size;
    }
  } finally {
    onProgress?.(null);
  }
  return out;
}
