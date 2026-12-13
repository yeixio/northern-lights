import { api } from "./api";

export interface Uploaded {
  url: string;
  type: "image" | "video";
}

/**
 * Uploads photos/videos and returns their URLs. They stay private until used
 * somewhere public. They go one at a time, so a big batch never becomes one
 * huge request (which the server would have to hold, and which can be over
 * the size limit in front of it). onProgress gets how many are done.
 */
export async function uploadFiles(files: File[], onProgress?: (done: number, total: number) => void): Promise<Uploaded[]> {
  const out: Uploaded[] = [];
  for (const f of files) {
    const form = new FormData();
    form.append("file", f);
    out.push(...(await api.post<Uploaded[]>("/api/uploads", form)));
    onProgress?.(out.length, files.length);
  }
  return out;
}
