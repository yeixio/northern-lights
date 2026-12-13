import path from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { openDatabase } from "./db/index.js";
import { mailSource } from "./mail.js";
import { createStorage } from "./storage.js";
import { startReminders } from "./reminders.js";
import { runCommand } from "./cli.js";
import { startBackups } from "./backup.js";
import { EncryptedStorage, vaultOf } from "./atrest.js";
import { clearSpool } from "./multipart.js";
import { startServerLog, stopServerLog } from "./serverlog.js";
import { queueWaitingVideos } from "./videos.js";

// "backup", "restore" and the other commands print to the terminal only.
const [command, ...args] = process.argv.slice(2);
const serving = !command || command.startsWith("-");
// Readable under Admin → Server log (server/serverlog.ts).
if (serving) startServerLog(path.join(config.dataDir, "logs"));

const db = await openDatabase(config.databaseUrl);
// Encrypts uploads when ENCRYPTION_KEY is set, and reads encrypted ones either way (server/atrest.ts).
const storage = new EncryptedStorage(createStorage(), vaultOf(db));

// "backup <file>", "restore <file>" and "optimize-photos" do their work and stop; anything else starts the site.
if (!serving) {
  process.exitCode = await runCommand(db, storage, command, args);
  await db.destroy();
  process.exit();
}

clearSpool(); // uploads that were cut off when the server last stopped
const app = createApp(db, storage, { serveClient: true });

const kind = config.databaseUrl.startsWith("postgres") ? "Postgres" : "SQLite";
const mail = { env: "on (SMTP_URL)", site: "on (Site settings)", off: "off (invite links are shown instead)" }[await mailSource(db)];
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`Northern Lights listening on http://localhost:${info.port}`);
  console.log(`  database: ${kind}   storage: ${config.storage.driver}   email: ${mail}   encryption at rest: ${vaultOf(db).on ? "on" : "off"}`);
});
// Node ends a request after 5 minutes; a big video over a slow connection takes longer.
(server as import("node:http").Server).requestTimeout = 60 * 60 * 1000;

startReminders(db);
void queueWaitingVideos(db, storage); // left waiting when the server last stopped
startBackups(db, storage);

const shutdown = async () => {
  stopServerLog();
  await db.destroy();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
