import { serve } from "@hono/node-server";
import { relayKey } from "./handles.js";
import { createRelay } from "./relay.js";
import { apnsSender, fcmSender, type Sender } from "./senders.js";

// Starts the push relay: node dist/server/relay/main.js
// Settings (docs/push.md):
//   RELAY_SECRET          32 random bytes, base64 (openssl rand -base64 32); keep it, changing it voids every handle
//   APNS_KEY              the .p8 push key from Apple (its text, or base64 of it)
//   APNS_KEY_ID           the key's id (10 characters)
//   APNS_TEAM_ID          the Apple developer team id
//   APNS_TOPIC            the app's bundle id (default com.yeix.northernlights)
//   FCM_SERVICE_ACCOUNT   the Firebase service account JSON key (its text, or base64 of it)
//   PORT                  default 8080

const env = process.env;
const senders: { ios?: Sender; android?: Sender } = {};
if (env.APNS_KEY && env.APNS_KEY_ID && env.APNS_TEAM_ID) {
  senders.ios = apnsSender({ key: env.APNS_KEY, keyId: env.APNS_KEY_ID, teamId: env.APNS_TEAM_ID, topic: env.APNS_TOPIC ?? "com.yeix.northernlights" });
}
if (env.FCM_SERVICE_ACCOUNT) senders.android = fcmSender({ serviceAccount: env.FCM_SERVICE_ACCOUNT });

const app = createRelay({ key: relayKey(env.RELAY_SECRET), senders });
const port = Number(env.PORT ?? 8080);
serve({ fetch: app.fetch, port, hostname: "0.0.0.0" }, () => {
  console.log(`Northern Lights push relay on port ${port}: iPhone ${senders.ios ? "on" : "off (no APNS_KEY)"}, Android ${senders.android ? "on" : "off (no FCM_SERVICE_ACCOUNT)"}`);
});
process.on("SIGTERM", () => process.exit(0));
