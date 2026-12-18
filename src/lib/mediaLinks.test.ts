import { test } from "node:test";
import assert from "node:assert/strict";
import { linkedMedia, mediaLink, withoutShownLinks } from "./mediaLinks";

test("gif and picture links from Facebook imports show as pictures", () => {
  const giphy = "https://media3.giphy.com/media/v1.Y2lkPTEyMGMw/9WXyFIDv2PyBq/100.gif";
  assert.deepEqual(mediaLink(giphy), { kind: "image", url: giphy, src: "https://media.giphy.com/media/9WXyFIDv2PyBq/giphy.gif" });
  const tenor = "https://media1.tenor.co/m/XEPqeIqp7dYAAAAd/blinking-eyes-white-guy.gif?c=VjFfZmFjZWJvb2tfd2ViY29tbWVudHM";
  assert.equal(mediaLink(tenor)?.kind, "image");
  assert.equal(mediaLink("https://example.com/a/photo.JPG")?.kind, "image");
  assert.equal(mediaLink("https://giphy.com/gifs/cat-funny-9WXyFIDv2PyBq")?.src, "https://media.giphy.com/media/9WXyFIDv2PyBq/giphy.gif");
});

test("video files and video sites", () => {
  assert.equal(mediaLink("https://example.com/clip.mp4")?.kind, "video");
  assert.equal(mediaLink("https://i.imgur.com/abc123.gifv")?.src, "https://i.imgur.com/abc123.mp4");
  const yt = (u: string) => mediaLink(u)?.src;
  assert.equal(yt("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90");
  assert.equal(yt("https://youtu.be/dQw4w9WgXcQ?si=abc"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  const short = mediaLink("https://youtube.com/shorts/dQw4w9WgXcQ");
  assert.ok(short?.kind === "embed" && short.tall);
  assert.equal(yt("https://vimeo.com/76979871"), "https://player.vimeo.com/video/76979871");
});

test("Facebook's http:// video and gif links are moved to https", () => {
  assert.equal(mediaLink("http://www.youtube.com/watch?v=k0PduP7PXx0&feature=player_embedded")?.src, "https://www.youtube-nocookie.com/embed/k0PduP7PXx0");
  assert.equal(mediaLink("http://media1.tenor.co/m/abc/x.gif")?.src, "https://media1.tenor.co/m/abc/x.gif");
  assert.equal(mediaLink("http://example.com/a.gif"), null);
});

test("ordinary links and http links stay links", () => {
  for (const u of ["https://yeix.io/", "https://sprucy.org/juneau", "http://example.com/a.gif", "https://www.youtube.com/@channel", "https://vimeo.com/channels/staff", "https://commons.wikimedia.org/wiki/File:Aurora.jpg", "not a url"]) {
    assert.equal(mediaLink(u), null, u);
  }
});

test("a post's media links: each once, at most four, trailing punctuation left off", () => {
  const text = "Look! https://e.com/1.gif, https://e.com/1.gif https://e.com/2.png https://e.com/3.png https://e.com/4.png https://e.com/5.png";
  assert.deepEqual(linkedMedia(text).map((m) => m.src), ["https://e.com/1.gif", "https://e.com/2.png", "https://e.com/3.png", "https://e.com/4.png"]);
});

test("words that only repeat one video, as Facebook kept them, have nothing left", () => {
  const text = "http://www.youtube.com/watch?v=k0PduP7PXx0&feature=player_embedded#!\n\nhttp://www.youtube.com/watch?v=k0PduP7PXx0";
  const shown = linkedMedia(text);
  assert.equal(shown.length, 1);
  assert.equal(withoutShownLinks(text, shown), "");
  assert.equal(withoutShownLinks("Look https://e.com/1.gif and https://yeix.io/", linkedMedia("https://e.com/1.gif")), "Look  and https://yeix.io/");
});
