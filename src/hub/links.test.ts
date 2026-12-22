import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { linkPath, pushRoute } from "./links.js";

describe("links that open the app", () => {
  test("a QR code link keeps its pairing code", () => {
    assert.deepEqual(linkPath("https://app.yeix.io/add#instance=https%3A%2F%2Ffamily.example.org&code=abc"), {
      pathname: "/add",
      hash: "#instance=https%3A%2F%2Ffamily.example.org&code=abc",
    });
  });

  test("the app's own scheme, with the code as a query or a fragment", () => {
    assert.deepEqual(linkPath("northernlights://add?instance=family.example.org&code=abc"), {
      pathname: "/add",
      hash: "#instance=family.example.org&code=abc",
    });
    assert.deepEqual(linkPath("northernlights://add#invite=x"), { pathname: "/add", hash: "#invite=x" });
    assert.deepEqual(linkPath("northernlights://"), { pathname: "/", hash: "" });
  });

  test("other links are ignored", () => {
    assert.equal(linkPath("https://evil.example/add#code=abc"), null);
    assert.equal(linkPath("http://app.yeix.io/add"), null);
    assert.equal(linkPath("not a url"), null);
  });
});

describe("tapping a push notification", () => {
  const site = "https://family.example.org";
  test("opens the app's page for the website page it is about", () => {
    assert.equal(pushRoute(site, "/app/posts/p1"), `/post?site=${encodeURIComponent(site)}&id=p1`);
    assert.equal(pushRoute(site, "/app/messages/u1"), `/messages?c=${encodeURIComponent(`${site} u1`)}`);
    assert.equal(pushRoute(site, "/app/messages/g/g1"), `/messages?c=${encodeURIComponent(`${site} g:g1`)}`);
    assert.equal(pushRoute(site, "/app/messages/s/s1"), `/messages?c=${encodeURIComponent(`${site} s:s1`)}`);
    assert.equal(pushRoute(site, "/app/messages"), "/messages");
    assert.equal(pushRoute(site, "/app/events"), "/events");
    assert.equal(pushRoute(site, "/app/notifications"), "/notifications");
    assert.equal(pushRoute(site, "/somewhere/else"), "/notifications");
  });
});
