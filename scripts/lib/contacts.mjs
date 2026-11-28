// Public contact info for PACs and outside groups, from their own FEC registration (Form 1):
// the committee's official website and mailing address. Organizations only. We never show
// treasurers', custodians' or individual donors' names, phones or emails.
// Cached in data/donors/_contacts.json and refreshed every 6 months, biggest givers first.
import { get, log, readJSON, writeJSON, setBudget, budgetLeft, OutOfBudget } from "./util.mjs";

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
      if (x.memo_code === "X" || !(x.contribution_receipt_amount > 0)) continue;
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
  const due = [...total].filter(([id]) => !cache[id] || Date.now() - new Date(cache[id].at) > MAX_AGE).sort((a, b) => b[1] - a[1]).map(([id]) => id);
  setBudget(HOST, budget, 1200);
  let done = 0;
  for (const id of due) {
    if (budgetLeft(HOST) < 1) break;
    try {
      const r = (await get(`${API}/committee/${id}/?api_key=${key}`)).results?.[0] || {};
      const zip = (r.zip || "").slice(0, 5);
      const addr = [cap(r.street_1), cap(r.street_2), [cap(r.city), r.state].filter(Boolean).join(", ") + (zip ? " " + zip : "")].filter(s => s && s.trim()).join(", ");
      cache[id] = { at: new Date().toISOString(), w: cleanSite(r.website), a: addr };
      // Outside groups: who funds them (largest receipts this cycle and last), so a super PAC's backers are visible.
      if (outside.has(id)) cache[id].f = await funders(id, key);
      done++;
    } catch (e) {
      if (e instanceof OutOfBudget) break;
      cache[id] = { at: new Date().toISOString(), w: "", a: "", err: e.message.slice(0, 200) };
    }
  }
  writeJSON("donors/_contacts.json", cache);
  log(`contacts: +${done}, ${Object.keys(cache).length} groups known, ${Math.max(0, due.length - done)} still to look up`);
}
