import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { makeZip } from "./fixtures/facebookExport";
import { buildGooglePhotosPlan } from "./googlePhotos";
import { buildInstagramPlan } from "./instagram";
import { readZip } from "./zip";

const jpg = (n: number) => Buffer.alloc(n, 7);

describe("Instagram export", () => {
  test("finds posts with captions, reels and stories", async () => {
    const zip = makeZip({
      "your_instagram_activity/media/posts_1.json": JSON.stringify([
        { media: [{ uri: "media/posts/202105/a.jpg", creation_timestamp: 1620000000, title: "Sunrise at the cafÃ©" }] },
        {
          title: "Two from the hike", creation_timestamp: 1630000000,
          media: [
            { uri: "media/posts/202108/b.jpg", creation_timestamp: 1630000000, title: "" },
            { uri: "media/posts/202108/c.mp4", creation_timestamp: 1630000001, title: "" },
            { uri: "media/posts/202108/gone.jpg", creation_timestamp: 1630000002 },
          ],
        },
      ]),
      "your_instagram_activity/media/stories.json": JSON.stringify({ ig_stories: [{ uri: "media/stories/202201/s.jpg", creation_timestamp: 1641000000, title: "" }] }),
      "your_instagram_activity/media/reels.json": JSON.stringify({ ig_reels_media: [{ media: [{ uri: "media/reels/202202/r.mp4", creation_timestamp: 1644000000, title: "Reel" }] }] }),
      "your_instagram_activity/messages/inbox/x/message_1.json": "{}",
      "media/posts/202105/a.jpg": jpg(10),
      "media/posts/202108/b.jpg": jpg(11),
      "media/posts/202108/c.mp4": jpg(12),
      "media/stories/202201/s.jpg": jpg(13),
      "media/reels/202202/r.mp4": jpg(14),
    });
    const plan = await buildInstagramPlan(await readZip(zip));
    assert.deepEqual(plan.albums.map((a) => [a.title, a.items.map((i) => i.name)]), [
      ["Instagram posts", ["a.jpg", "b.jpg", "c.mp4"]],
      ["Instagram reels", ["r.mp4"]],
      ["Instagram stories", ["s.jpg"]],
    ]);
    assert.deepEqual(plan.posts.map((p) => [p.content, p.created_at, p.items.map((i) => i.name)]), [
      ["Sunrise at the café", "2021-05-03T00:00:00.000Z", ["a.jpg"]],
      ["Two from the hike", "2021-08-26T17:46:40.000Z", ["b.jpg", "c.mp4"]],
    ]);
    assert.equal(plan.albums[0].items[0].caption, "Sunrise at the café");
    assert.deepEqual([plan.photos, plan.videos, plan.missing], [3, 2, 1]);
  });

  test("says so when the export is HTML or something else", async () => {
    await assert.rejects(buildInstagramPlan(await readZip(makeZip({ "content/posts_1.html": "<html>" }))), /JSON/);
    await assert.rejects(buildInstagramPlan(await readZip(makeZip({ "notes.json": "{}" }))), /Instagram export/);
  });
});

describe("Google Photos export", () => {
  test("folders become albums, with dates and descriptions from the files beside each photo", async () => {
    const long = "a_very_long_file_name_that_takeout_will_cut_short_x.jpg"; // its .json is cut to 46 characters + .json
    const zip = makeZip({
      "Takeout/Google Photos/Lofoten 2019/metadata.json": JSON.stringify({ title: "Lofoten trip" }),
      "Takeout/Google Photos/Lofoten 2019/IMG_1.jpg": jpg(21),
      "Takeout/Google Photos/Lofoten 2019/IMG_1.jpg.json": JSON.stringify({ description: "Midnight sun", photoTakenTime: { timestamp: "1561900000" } }),
      "Takeout/Google Photos/Lofoten 2019/IMG_2.mp4": jpg(22),
      "Takeout/Google Photos/Lofoten 2019/IMG_2.mp4.supplemental-metadata.json": JSON.stringify({ photoTakenTime: { timestamp: "1561800000" } }),
      [`Takeout/Google Photos/Lofoten 2019/${long}`]: jpg(23),
      [`Takeout/Google Photos/Lofoten 2019/${long.slice(0, 46)}.json`]: JSON.stringify({ photoTakenTime: { timestamp: "1561700000" } }),
      // The same photo again under its year, plus one that is only there.
      "Takeout/Google Photos/Photos from 2019/IMG_1.jpg": jpg(21),
      "Takeout/Google Photos/Photos from 2019/IMG_1.jpg.json": JSON.stringify({ photoTakenTime: { timestamp: "1561900000" } }),
      "Takeout/Google Photos/Photos from 2019/IMG_9.png": jpg(29),
      "Takeout/Google Photos/Trash/old.jpg": jpg(30),
      "Takeout/Google Photos/Photos from 2019/notes.txt": "x",
      "Takeout/archive_browser.html": "<html>",
    });
    const plan = await buildGooglePhotosPlan(await readZip(zip));
    assert.deepEqual(plan.albums.map((a) => [a.title, a.items.map((i) => i.name)]), [
      ["Lofoten trip", [long, "IMG_2.mp4", "IMG_1.jpg"]], // by date taken
      ["Photos from 2019", ["IMG_9.png"]],
    ]);
    const first = plan.albums[0].items.find((i) => i.name === "IMG_1.jpg")!;
    assert.equal(first.caption, "Midnight sun");
    assert.equal(first.created_at, "2019-06-30T13:06:40.000Z");
    assert.equal(plan.albums[0].items[0].created_at, "2019-06-28T05:33:20.000Z");
    assert.equal(plan.albums[1].items[0].created_at, null);
    assert.deepEqual([plan.photos, plan.videos, plan.unsupported, plan.posts.length], [3, 1, 1, 0]);
  });

  test("says so when it isn't a Google Photos export", async () => {
    await assert.rejects(buildGooglePhotosPlan(await readZip(makeZip({ "holiday/a.jpg": jpg(5) }))), /Google Photos export/);
    await assert.rejects(buildGooglePhotosPlan(await readZip(makeZip({ "Takeout/Drive/a.txt": "x" }))), /Google Photos export/);
  });
});
