import { SECRET_FILE_TYPES } from "./e2e";
import { t } from "./i18n";

/** The largest photo or video a secret chat sends; sites can lower it (MAX_UPLOAD_MB). */
const MAX_BYTES = 50 * 1024 * 1024;
/** Photos are made this many pixels across at most. */
const MAX_SIDE = 2560;

export interface PreparedFile {
  bytes: Uint8Array;
  mime: string;
  name: string;
  w?: number;
  h?: number;
}

function toBlob(canvas: HTMLCanvasElement, mime: string): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Can't read this photo"))), mime, 0.85));
}

/**
 * Gets a photo or video ready for a secret chat. Photos are drawn again, the
 * right way up and at most 2560 pixels across, which leaves behind location
 * and everything else the camera wrote into the file. GIFs and videos are
 * sent as they are.
 */
export async function prepareSecretFile(file: File): Promise<PreparedFile> {
  const name = file.name.slice(0, 200);
  if (file.type.startsWith("image/") && file.type !== "image/gif") {
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      throw new Error(t("{0} can't be sent: this photo format isn't supported here", [name]));
    }
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const mime = file.type === "image/png" ? "image/png" : "image/jpeg";
    const blob = await toBlob(canvas, mime);
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime, name, w: canvas.width, h: canvas.height };
  }
  if (!SECRET_FILE_TYPES.test(file.type)) throw new Error(t("{0} can't be sent: only photos and videos can", [name]));
  if (file.size > MAX_BYTES) throw new Error(t("{0} is too large", [name]));
  return { bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type, name };
}
