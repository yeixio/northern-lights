import assert from "node:assert/strict";
import { test } from "node:test";
import { collectKeys, dictionaryOf, languages, marks } from "./i18n.js";

// Every language has every text the app can show, and nothing left over.
// When this fails, `npm run i18n -- <language>` prints the lines to add.

const { plain, counted } = collectKeys();

test("the texts are found", () => {
  assert.ok(plain.size > 500);
  assert.ok(plain.has("Sign in"));
  assert.ok(counted.has("{n} people"));
  // A server message, which the app translates when it shows it.
  assert.ok(plain.has("Wrong email or password"));
});

for (const code of languages()) {
  test(`${code} is complete`, async () => {
    const dictionary = await dictionaryOf(code);
    const missing = [...plain, ...counted].filter((k) => !(k in dictionary));
    assert.deepEqual(missing, [], `texts without a translation in src/locales/${code}.ts`);
    const stale = Object.keys(dictionary).filter((k) => !plain.has(k) && !counted.has(k));
    assert.deepEqual(stale, [], `translations in src/locales/${code}.ts that nothing uses any more`);
  });

  test(`${code} keeps the {0} and <0> marks of each text`, async () => {
    const dictionary = await dictionaryOf(code);
    for (const [key, value] of Object.entries(dictionary)) {
      if (typeof value === "string") {
        assert.ok(!counted.has(key), `${key}: needs { one, other } forms`);
        assert.ok(value.trim(), `${key}: empty`);
        assert.equal(marks(value), marks(key), key);
      } else {
        assert.ok(counted.has(key), `${key}: has plural forms but is not used with tn()`);
        assert.ok(value.other, `${key}: needs an "other" form`);
        // "one" may spell the number out, the rest must carry {n}.
        for (const [form, text] of Object.entries(value)) if (form !== "one") assert.equal(marks(text), marks(key), key);
      }
    }
  });
}
