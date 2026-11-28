// Public contact info for PACs and outside groups, from their own FEC registration (Form 1):
// the committee's official website and mailing address. Organizations only. We never show
// treasurers', custodians' or individual donors' names, phones or emails.
// Cached in data/donors/_contacts.json and refreshed every 6 months, biggest givers first.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { ROOT, get, log, readJSON, writeJSON, setBudget, budgetLeft, OutOfBudget } from "./util.mjs";

const API = "https://api.open.fec.gov/v1", HOST = "api.open.fec.gov";
const MAX_AGE = 180 * 864e5;
const cap = s => (s || "").toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/\b(Po|Nw|Ne|Sw|Se|Llc|Inc)\b/g, w => w.toUpperCase());

export function cleanSite(w) {
  w = (w || "").trim().split(/[;\s,]+/)[0].toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/.test(w) || /^(n\/?a|none)$/.test(w)) return "";
  return "https://" + w;
}

const cycleNow = () => { const y = new Date().getUTCFullYear(); return y % 2 ? y + 1 : y; };
async function funders(id, key) {
  const by = new Map();
  for (const cy of [cycleNow(), cycleNow() - 2]) {
    if (budgetLeft(HOST) < 1) break;
    const r = await get(`${API}/schedules/schedule_a/?committee_id=${id}&two_year_transaction_period=${cy}&sort=-contribution_receipt_amount&per_page=100&api_key=${key}`);
    for (const x of r.results || []) {
      // Only real contributions (Form 3X lines 11a-11d), not loans, refunds or transfers.
      if (x.memo_code === "X" || !(x.contribution_receipt_amount > 0) || !/^11/.test(x.line_number || "")) continue;
      const n = (x.contributor_name || "").trim(); if (!n) continue;
      const k = n.toUpperCase().replace(/[^A-Z0-9 ]/g, "").replace(/\s+/g, " ");
      const e = by.get(k) || [x.entity_type === "IND" ? n : cap(n), 0, x.entity_type === "IND" ? 1 : 0];
      e[1] += x.contribution_receipt_amount; by.set(k, e);
    }
  }
  return [...by.values()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([n, t, ind]) => [ind ? n.replace(/^([^,]+),\s*(.+)$/, (m, l, f) => cap(f) + " " + cap(l)) : n, Math.round(t), ind]);
}

export async function refreshContacts(members, key, { budget = 150 } = {}) {
  if (!key) return;
  // Total each committee gave or spent around members, so the biggest are looked up first.
  const total = new Map(), outside = new Set();
  for (const m of members) {
    const d = readJSON(`donors/${m.id}.json`, null); if (!d) continue;
    for (const p of d.pacs || []) if (p[4]) total.set(p[4], (total.get(p[4]) || 0) + p[1]);
    for (const p of [...(d.outside?.for || []), ...(d.outside?.against || [])]) if (p[2]) { total.set(p[2], (total.get(p[2]) || 0) + p[1]); outside.add(p[2]); }
  }
  const cache = readJSON("donors/_contacts.json", {});
  const due = [...total].filter(([id]) => !cache[id] || Date.now() - new Date(cache[id].at) > MAX_AGE || (outside.has(id) && cache[id].fv !== 2)).sort((a, b) => b[1] - a[1]).map(([id]) => id);
  setBudget(HOST, budget, 1200);
  let done = 0;
  const reserve = Math.ceil(total.size / 100) + 1; // keep enough for the organization-type lookups below
  for (const id of due) {
    if (budgetLeft(HOST) < reserve + 2) break;
    try {
      const r = (await get(`${API}/committee/${id}/?api_key=${key}`)).results?.[0] || {};
      const zip = (r.zip || "").slice(0, 5);
      const addr = [cap(r.street_1), cap(r.street_2), [cap(r.city), r.state].filter(Boolean).join(", ") + (zip ? " " + zip : "")].filter(s => s && s.trim()).join(", ");
      cache[id] = { at: new Date().toISOString(), w: cleanSite(r.website), a: addr };
      // Outside groups: who funds them (largest receipts this cycle and last), so a super PAC's backers are visible.
      if (outside.has(id)) { cache[id].f = await funders(id, key); cache[id].fv = 2; }
      done++;
    } catch (e) {
      if (e instanceof OutOfBudget) break;
      cache[id] = { at: new Date().toISOString(), w: "", a: "", err: e.message.slice(0, 200) };
    }
  }
  // Organization type (union, business, trade group) for every group: 100 per request.
  const need = [...total.keys()].filter(id => cache[id] && cache[id].o === undefined);
  for (let i = 0; i < need.length && budgetLeft(HOST) > 0; i += 100) {
    try {
      const r = await get(`${API}/committees/?${need.slice(i, i + 100).map(id => "committee_id=" + id).join("&")}&per_page=100&api_key=${key}`);
      for (const c of r.results || []) if (cache[c.committee_id]) cache[c.committee_id].o = c.organization_type || "";
      for (const id of need.slice(i, i + 100)) if (cache[id].o === undefined) cache[id].o = "";
    } catch (e) { if (e instanceof OutOfBudget) break; }
  }
  writeJSON("donors/_contacts.json", cache);
  await refreshIcons(cache);
  log(`contacts: +${done}, ${Object.keys(cache).length} groups known, ${Math.max(0, due.length - done)} still to look up`);
}

// Small icon per group: its own website's favicon, saved locally at 64px (site/img/g/<id>.png).
// Groups without a website, or whose site has no icon, get a plain lettered badge on the site.
const ICONS = path.join(ROOT, "site", "img", "g");
async function refreshIcons(cache, max = 400) {
  fs.mkdirSync(ICONS, { recursive: true });
  let added = 0, tried = 0;
  for (const [id, c] of Object.entries(cache)) {
    if (!c.w || c.i !== undefined || tried >= max) continue;
    tried++;
    try {
      const host = new URL(c.w).hostname;
      const res = await fetch(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) { c.i = 0; continue; }
      const buf = Buffer.from(await res.arrayBuffer());
      const meta = await sharp(buf).metadata();
      if ((meta.width || 0) < 32) { c.i = 0; continue; } // the service's generic globe means "no icon"
      await sharp(buf).resize(64, 64, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toFile(path.join(ICONS, `${id}.png`));
      c.i = 1; added++;
    } catch { c.i = 0; }
  }
  writeJSON("donors/_contacts.json", cache);
  log(`icons: +${added} of ${tried} tried`);
}
