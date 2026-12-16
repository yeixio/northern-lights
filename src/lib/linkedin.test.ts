import assert from "node:assert/strict";
import { test } from "node:test";
import { applyLinkedIn, parseCsv, partsIn, readLinkedIn } from "./linkedin.js";
import { starterProfessional, type Section } from "./home.js";

// Shaped like the files in LinkedIn's "Get a copy of your data" export.
const files = {
  "Basic_LinkedInDataExport_12-16-2026/Profile.csv":
    "﻿First Name,Last Name,Maiden Name,Address,Birth Date,Headline,Summary,Industry,Zip Code,Geo Location,Twitter Handles,Websites,Instant Messengers\r\n" +
    'Ada,Lovelace,,,,"Analyst, writer","I write notes on engines.\nAnd poems.",Computing,,"London, United Kingdom",,"[PORTFOLIO:https://ada.example.com],[OTHER:https://github.com/ada]",\r\n',
  "Positions.csv":
    "Company Name,Title,Description,Location,Started On,Finished On\n" +
    'Engine Co.,Analyst,"Wrote the ""first"" program",London,Jan 1842,\n' +
    "Royal Society,Translator,,,1840,1841\n",
  "Education.csv": "School Name,Start Date,End Date,Notes,Degree Name,Activities\nHome school,1820,,,,\nUniversity of London,1835,1838,,Mathematics,Chess\n",
  "Skills.csv": "Name\nMathematics\nPoetry\nMathematics\n",
  "Email Addresses.csv": "Email Address,Confirmed,Primary,Updated On\nold@example.com,Yes,No,\nada@example.com,Yes,Yes,\n",
  "PhoneNumbers.csv": "Extension,Number,Type\n,+44 20 7946 0000,Mobile\n",
  "Connections.csv": "Notes:\n\"When exporting your connection data...\"\n\nFirst Name,Last Name\nCharles,Babbage\n",
};

test("CSV fields with commas, quotes and line breaks", () => {
  assert.deepEqual(parseCsv('a,"b, c","say ""hi""","two\nlines"\r\nx,,z'), [["a", "b, c", 'say "hi"', "two\nlines"], ["x", "", "z"]]);
});

test("reads a LinkedIn export", () => {
  const p = readLinkedIn(files);
  assert.equal(p.name, "Ada Lovelace");
  assert.equal(p.headline, "Analyst, writer");
  assert.equal(p.location, "London, United Kingdom");
  assert.equal(p.summary, "I write notes on engines.\nAnd poems.");
  assert.deepEqual(p.positions[0], { title: "Analyst", org: "Engine Co.", place: "London", dates: "Jan 1842 – now", body: 'Wrote the "first" program' });
  assert.equal(p.positions[1].dates, "1840 – 1841");
  assert.deepEqual(p.education.map((e) => [e.title, e.org, e.dates, e.body]), [
    ["Home school", "", "1820", ""],
    ["Mathematics", "University of London", "1835 – 1838", "Chess"],
  ]);
  assert.deepEqual(p.skills, ["Mathematics", "Poetry"]);
  assert.deepEqual(p.websites, [{ label: "Portfolio", href: "https://ada.example.com" }, { label: "", href: "https://github.com/ada" }]);
  assert.equal(p.email, "ada@example.com");
  assert.equal(p.phone, "+44 20 7946 0000");
  assert.deepEqual(partsIn(p), ["profile", "about", "experience", "education", "skills", "links", "email", "phone"]);
});

test("fills the starter page, keeping each section's look and leaving the rest alone", () => {
  const p = readLinkedIn(files);
  const before = starterProfessional(null, "Someone");
  const after = applyLinkedIn(before, p, new Set(["profile", "about", "experience", "education", "skills", "links"] as const));
  assert.equal(after.length, before.length);
  const of = <T extends Section["type"]>(type: T) => after.find((s) => s.type === type) as Extract<Section, { type: T }>;
  assert.equal(of("profile").name, "Ada Lovelace");
  assert.equal((after.find((s) => s.id === "about") as Extract<Section, { type: "text" }>).body, p.summary);
  const school = after.find((s) => s.id === "education") as Extract<Section, { type: "timeline" }>;
  assert.equal(school.bg, "muted");
  assert.equal(school.items.length, 2);
  assert.deepEqual(of("skills").items, [{ title: "Mathematics" }, { title: "Poetry" }]);
  // Email and phone only when asked for.
  assert.equal(of("contact").phone, "");
  assert.equal(of("contact").items.length, 2);
});

test("adds sections a page doesn't have, before the contact details", () => {
  const p = readLinkedIn({ ...files, "Certifications.csv": "Name,Url,Authority,Started On,Finished On,License Number\nEngines 101,,Royal Society,Mar 1843,,\n" });
  const page: Section[] = [{ id: "c", type: "contact", heading: "Hi", body: "", email: "", phone: "", items: [] }];
  const after = applyLinkedIn(page, p, new Set(["profile", "certifications", "email"] as const));
  assert.deepEqual(after.map((s) => s.type), ["profile", "timeline", "contact"]);
  assert.equal((after[2] as Extract<Section, { type: "contact" }>).email, "ada@example.com");
});
