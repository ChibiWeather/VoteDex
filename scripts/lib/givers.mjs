// "Who else do they fund?" Built from the donor files we already have, no extra API calls.
// For every PAC, outside group and employer that shows up in any member's money lists,
// list the members it gave to. Written in small shards: data/givers/<n>.json =
// { "<key>": { n: name, k: kind, pac: [[member, $, passedThrough]], for: [[member, $]], against: [[member, $]], emp: [[member, $, gifts]] } }
// Keys: "c:<FEC committee id>" for PACs and groups, "e:<normalized employer>" for employers.
// The site computes the same key and shard, so the two must stay in sync (see site/index.html giverKey).
import fs from "node:fs";
import path from "node:path";
import { DATA, log, readJSON, writeJSON } from "./util.mjs";
import { tagFor } from "./tags.mjs";

export const SHARDS = 64;
export const empKey = s => "e:" + s.toUpperCase().replace(/[.,'&]/g, " ").replace(/\b(INC|LLC|LLP|LP|PBC|CORP|CORPORATION|CO|COMPANY|LTD|PLLC|PC|THE)\b/g, "").replace(/\s+/g, " ").trim();
export function shard(key) { let h = 5381; for (let i = 0; i < key.length; i++) h = (h * 33 + key.charCodeAt(i)) >>> 0; return h % SHARDS; }

export function buildGivers(members) {
  const all = new Map();
  const at = (key, name, kind) => { let g = all.get(key); if (!g) all.set(key, g = { n: name, k: kind }); return g; };
  const push = (g, f, row) => (g[f] = g[f] || []).push(row);
  let files = 0;
  for (const m of members) {
    const d = readJSON(`donors/${m.id}.json`, null); if (!d) continue; files++;
    for (const [n, t, c, kind, id, pass] of d.pacs || []) if (id) push(at("c:" + id, n, kind), "pac", [m.id, t, pass ? 1 : 0]);
    for (const [n, t, id] of d.outside?.for || []) if (id) push(at("c:" + id, n, "group"), "for", [m.id, t]);
    for (const [n, t, id] of d.outside?.against || []) if (id) push(at("c:" + id, n, "group"), "against", [m.id, t]);
    for (const [n, t, c] of d.employers || []) push(at(empKey(n), n, "emp"), "emp", [m.id, t, c]);
  }
  // Public contact info from each committee's FEC registration (see contacts.mjs).
  const contacts = readJSON("donors/_contacts.json", {});
  for (const [k, g] of all) { const c = k.startsWith("c:") && contacts[k.slice(2)]; if (c?.w) g.w = c.w; if (c?.a) g.a = c.a; if (c?.f?.length) g.f = c.f; }
  // Tag and icon per group, also as one small index so member pages can show them in their lists.
  const index = {};
  for (const [k, g] of all) { if (!k.startsWith("c:")) continue; const id = k.slice(2), c = contacts[id] || {}; const t = tagFor(g.n, c.o, g.k); if (t) g.t = t; if (c.i) g.i = 1; if (t || c.i) index[id] = [t, c.i ? 1 : 0]; }
  writeJSON("givers/_tags.json", index);
  const shards = Array.from({ length: SHARDS }, () => ({}));
  for (const [k, g] of all) {
    for (const f of ["pac", "for", "against", "emp"]) if (g[f]) g[f].sort((a, b) => b[1] - a[1]);
    shards[shard(k)][k] = g;
  }
  const dir = path.join(DATA, "givers");
  fs.mkdirSync(dir, { recursive: true });
  shards.forEach((s, i) => writeJSON(`givers/${i}.json`, s));
  log(`givers: ${all.size} donors and groups across ${files} members`);
}
