import { ApiError } from "./api";
import { sendEach, UploadError, type UploadProgress } from "./upload";

export interface Uploaded {
  url: string;
  type: "image" | "video";
}

/**
 * Uploads photos/videos and returns their URLs. They stay private until used
 * somewhere public. They go one at a time, so a big batch never becomes one
 * huge request (which the server would have to hold, and which can be over
 * the size limit in front of it). onProgress gets how far along they are,
 * then null when done.
 */
export async function uploadFiles(files: File[], onProgress?: (p: UploadProgress | null) => void): Promise<Uploaded[]> {
  try {
    return await sendEach<Uploaded>("/api/uploads", files, { credentials: true }, onProgress);
  } catch (err) {
    if (err instanceof UploadError) throw new ApiError(err.message, err.status, err.twoStep);
    throw err;
  }
}
