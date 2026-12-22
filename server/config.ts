import fs from "node:fs";
import path from "node:path";

// Read settings from .env, or the file named by ENV_FILE, when present (real
// environment variables win). The Linux packages and Homebrew point ENV_FILE at
// their config file.
const envFile = process.env.ENV_FILE ?? ".env";
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;

const dataDir = path.resolve(env.DATA_DIR ?? "./data");

export const config = {
  port: Number(env.PORT ?? 3000),
  host: env.HOST ?? "0.0.0.0",
  dataDir,
  /**
   * sqlite:<path> (default) or postgres://user:pass@host/db.
   * A bare file path is treated as SQLite.
   */
  databaseUrl: env.DATABASE_URL ?? `sqlite:${path.join(dataDir, "northern-lights.db")}`,
  /** Public URL of the site, used in emailed links. Falls back to the request's origin. */
  appUrl: env.APP_URL?.replace(/\/$/, ""),
  cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === "true" : (env.APP_URL ?? "").startsWith("https://"),
  sessionDays: Number(env.SESSION_DAYS ?? 30),
  /** The Northern Lights app stays signed in this long after it was last used. */
  deviceDays: Number(env.DEVICE_DAYS ?? 180),
  /** Where "Get the app" QR codes and links point; the instance and a pairing code follow the #. */
  appLinkUrl: (env.APP_LINK_URL ?? "https://app.yeix.io/add").replace(/\/$/, ""),
  /**
   * The push relay that wakes the Northern Lights phone apps (docs/push.md).
   * Pushes are sealed so the relay can't read them. PUSH_RELAY_URL=off turns
   * push notifications off for this site.
   */
  pushRelayUrl: env.PUSH_RELAY_URL === "off" ? null : (env.PUSH_RELAY_URL ?? "https://app.yeix.io/push").replace(/\/$/, ""),
  inviteDays: Number(env.INVITE_DAYS ?? 14),
  /** The largest photo (or other upload that isn't a video). */
  maxUploadBytes: Number(env.MAX_UPLOAD_MB ?? 50) * 1024 * 1024,
  /**
   * The largest video. Videos go from the disk into storage without being
   * read into memory, so they can be much bigger than photos; a minute of
   * 4K from a phone is a few hundred MB.
   */
  maxVideoBytes: Number(env.MAX_VIDEO_MB ?? 500) * 1024 * 1024,
  /**
   * Videos are converted for the web after upload (server/videos.ts):
   * H.264 MP4 up to VIDEO_MAX_PX (1080p), without their metadata, replacing
   * the original. OPTIMIZE_VIDEOS=false keeps them exactly as uploaded.
   */
  videos: {
    optimize: env.OPTIMIZE_VIDEOS !== "false",
    maxPx: Number(env.VIDEO_MAX_PX ?? 1920),
    threads: Math.max(1, Number(env.VIDEO_THREADS ?? 1)),
    timeoutMinutes: Number(env.VIDEO_TIMEOUT_MINUTES ?? 60),
    ffmpeg: env.FFMPEG_PATH ?? "ffmpeg",
  },
  /**
   * Uploads are written here while they arrive, instead of being held in
   * memory, so a video can't use up the server's memory. On the data disk by
   * default, because /tmp is often small in containers.
   */
  uploadTmpDir: path.resolve(env.UPLOAD_TMP_DIR ?? path.join(dataDir, "tmp")),
  /**
   * For hosted sites (docs/hosting.md). With a setup token, only someone with
   * the setup link (/setup?token=…) can create the first admin account.
   */
  setupToken: env.SETUP_TOKEN || undefined,
  /** Total size of all uploads, in bytes; 0 for no limit. */
  storageQuotaBytes: Number(env.STORAGE_QUOTA_MB ?? 0) * 1024 * 1024,
  /**
   * Photos are kept at most this many pixels wide or tall, recompressed and
   * without their EXIF data (location and camera details), like Facebook does.
   * OPTIMIZE_PHOTOS=false keeps every photo exactly as it was uploaded.
   */
  photos: {
    optimize: env.OPTIMIZE_PHOTOS !== "false",
    maxPx: Number(env.PHOTO_MAX_PX ?? 2560),
  },
  /**
   * Lets the photo poisoning service (Site settings) be on a private network
   * address, such as a GPU at home. Off, so admins of hosted sites can't make
   * the server reach inside its own network.
   */
  poisonPrivateUrls: env.POISON_PRIVATE_URLS === "true",
  /** For hosted sites: lets the hosting service read /api/storage with "Authorization: Bearer <token>". */
  usageToken: env.USAGE_TOKEN || undefined,
  /** Read-only: people can sign in and look, but nothing can be posted, uploaded or changed. */
  readOnly: env.READ_ONLY === "true",
  storage: {
    driver: (env.STORAGE ?? "local") as "local" | "s3",
    localDir: path.resolve(env.UPLOADS_DIR ?? path.join(dataDir, "uploads")),
    s3: {
      bucket: env.S3_BUCKET ?? "",
      region: env.S3_REGION ?? "us-east-1",
      endpoint: env.S3_ENDPOINT,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      forcePathStyle: env.S3_FORCE_PATH_STYLE === "true",
      /** Keeps each site's files in its own folder when several sites share a bucket, e.g. "smith-family/". */
      prefix: env.S3_PREFIX ?? "",
    },
  },
  /** With a folder here, the site saves a backup into it once a day and keeps the newest few. */
  backup: {
    dir: env.BACKUP_DIR ? path.resolve(env.BACKUP_DIR) : undefined,
    keep: Number(env.BACKUP_KEEP ?? 7),
  },
  mail: {
    /** e.g. smtps://user:pass@smtp.example.com:465. Without it, invite links are shown to the inviter instead. */
    smtpUrl: env.SMTP_URL,
    from: env.MAIL_FROM ?? "Northern Lights <no-reply@localhost>",
  },
  clientDir: path.resolve(env.CLIENT_DIR ?? "./dist/client"),
};
