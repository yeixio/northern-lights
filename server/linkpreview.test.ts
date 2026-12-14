import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { linkPreview, parsePreview } from "./linkpreview.js";

test("a page's Open Graph tags make its preview", () => {
  const html = `<!doctype html><html><head><meta charset="utf-8">
    <title>Fallback title</title>
    <meta property="og:title" content="Juneau &amp; the Glacier">
    <meta content="A day on the ice." property="og:description">
    <meta property="og:image" content="/img/card.jpg">
    <meta property="og:site_name" content='Sprucy'>
    </head><body><meta property="og:title" content="not this"></body></html>`;
  assert.deepEqual(parsePreview(html, "https://sprucy.org/juneau"), {
    url: "https://sprucy.org/juneau",
    title: "Juneau & the Glacier",
    description: "A day on the ice.",
    image: "https://sprucy.org/img/card.jpg",
    site: "Sprucy",
  });
});

test("without Open Graph tags the title and description tags are used", () => {
  const p = parsePreview(`<head><title> yeix.io  </title><meta name="description" content="Hosting"><meta name="twitter:image" content="http://x.com/a.png"></head>`, "https://www.yeix.io/");
  assert.deepEqual(p, { url: "https://www.yeix.io/", title: "yeix.io", description: "Hosting", image: null, site: "yeix.io" });
  assert.equal(parsePreview("<head></head><body>hi</body>", "https://e.com/"), null);
});

test("the server never fetches previews from its own network", async () => {
  let hits = 0;
  const server = http.createServer((_req, res) => { hits++; res.setHeader("content-type", "text/html"); res.end("<title>secret</title>"); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  try {
    assert.equal(await linkPreview(`http://127.0.0.1:${port}/`), null);
    assert.equal(await linkPreview("http://127.0.0.1/"), null);
    assert.equal(await linkPreview("http://localhost/"), null);
    assert.equal(await linkPreview("http://[::1]/"), null);
    assert.equal(hits, 0);
  } finally {
    server.close();
  }
});
