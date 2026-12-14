import assert from "node:assert/strict";
import { test } from "node:test";
import { homePhoto, overlaySvg, parseShareCard, wrap } from "./card.js";

test("text is wrapped into lines that fit, with … when it runs over", () => {
  assert.deepEqual(wrap("Find me on Juneau Lights", 64, 1000, 3, true), ["Find me on Juneau Lights"]);
  const lines = wrap("one two three four five six seven eight nine ten eleven twelve", 30, 200, 2);
  assert.equal(lines.length, 2);
  assert.ok(lines[1].endsWith("…"));
  assert.ok(lines.every((l) => l.length * 30 * 0.55 <= 200));
  // A word longer than a line (a web address) is cut rather than spilling off the card.
  assert.ok(wrap("https://a-very-long-address.example/with/a/path", 30, 200, 5).every((l) => l.length * 30 * 0.55 <= 200));
});

test("the card's words are escaped", () => {
  const svg = overlaySvg({
    siteName: "Tom & Jo", tagline: null, host: "fam.example", card: parseShareCard(JSON.stringify({ headline: "<script>" })),
    photoUrl: null, logoUrl: null, primary: "#000000", accent: "#ffffff",
  }, false, false).toString();
  assert.ok(!svg.includes("<script>"));
  assert.ok(svg.includes("Tom &#38; Jo"));
});

test("settings that don't parse fall back to the defaults", () => {
  assert.equal(parseShareCard(null).photo, "home");
  assert.equal(parseShareCard("not json").use_for_home, true);
});

test("the home photo is the edited home page's header picture, or the original one", () => {
  const home = JSON.stringify({ sections: [{ id: "t", type: "text" }, { id: "h", type: "hero", image: "/files/lake.jpg" }] });
  assert.equal(homePhoto({ hero_image_url: "/files/old.jpg", home }), "/files/lake.jpg");
  assert.equal(homePhoto({ hero_image_url: "/files/old.jpg", home: JSON.stringify({ sections: [{ id: "h", type: "hero", image: null }] }) }), "/files/old.jpg");
  assert.equal(homePhoto({ hero_image_url: null, home: JSON.stringify({ sections: [{ id: "h", type: "hero", image: "https://x.example/a.jpg" }] }) }), null);
  assert.equal(homePhoto({ hero_image_url: null, home: null }), null);
});
