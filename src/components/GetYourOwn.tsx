import { t } from "../lib/i18n";

/**
 * Where "Get your own Northern Lights" goes: the Northern Lights page on
 * yeix.io (hosted plans and the self-host guide). The tags say which site and
 * which spot sent the visitor; nothing about the visitor is sent.
 */
export function getYourOwnUrl(spot: "join-page" | "thanks" | "footer", path = "/northern-lights") {
  const u = new URL(`https://yeix.io${path}`);
  u.searchParams.set("utm_source", "northern-lights");
  u.searchParams.set("utm_medium", spot);
  u.searchParams.set("utm_campaign", window.location.host);
  return u.toString();
}

/**
 * A short "What is Northern Lights?" for people who came to join someone's
 * site (often from its share card on another feed), shown under the join form
 * when Site settings allow it. Joining stays first: this is a quiet panel.
 */
export function WhatIsNorthernLights() {
  return (
    <aside className="mt-6 rounded-2xl border border-ink-200 bg-surface p-5 text-left text-sm">
      <h2 className="font-semibold">{t("What is Northern Lights?")}</h2>
      <p className="mt-1 text-ink-600">
        {t("A private social site for a family or group: posts, photos and messages that only invited people see. No ads and no algorithm.")}
      </p>
      <a className="mt-3 inline-block font-medium text-primary-700 hover:underline" href={getYourOwnUrl("join-page")} target="_blank" rel="noopener">
        {t("Get your own Northern Lights")}
      </a>
    </aside>
  );
}

/** After a join request: two ways to have a site of one's own, while the request waits. */
export function WhileYouWait() {
  return (
    <aside className="mt-8 rounded-2xl border border-ink-200 bg-surface p-5 text-left text-sm">
      <h2 className="font-semibold">{t("While you wait: want a site like this for your own family or group?")}</h2>
      <p className="mt-1 text-ink-600">{t("Northern Lights is free and open source. Run it yourself, or have it hosted for you.")}</p>
      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        <a className="btn-primary" href={getYourOwnUrl("thanks")} target="_blank" rel="noopener">{t("Have it hosted")}</a>
        <a className="btn-secondary" href={getYourOwnUrl("thanks", "/northern-lights/self-host")} target="_blank" rel="noopener">{t("Host it yourself")}</a>
      </div>
    </aside>
  );
}
