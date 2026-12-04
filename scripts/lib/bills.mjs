// Bills and member sponsorship stats from the Congress.gov API (uses the api.data.gov key).
import { get, log, readJSON, writeJSON, setBudget, budgetLeft, OutOfBudget } from "./util.mjs";
import { congressOf } from "./votes.mjs";

const API = "https://api.congress.gov/v3";
const HOST = "api.congress.gov";
const LABEL = { hr: "H.R.", s: "S.", hres: "H.Res.", sres: "S.Res.", hjres: "H.J.Res.", sjres: "S.J.Res.", hconres: "H.Con.Res.", sconres: "S.Con.Res." };
const split = id => { const m = id.match(/^([a-z]+)(\d+)$/); return m ? [m[1], m[2]] : null; };
const strip = h => String(h || "").replace(/<\/(p|li)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n{3,}/g, "\n\n").trim();

async function cg(path, key, params = {}) {
  const q = new URLSearchParams({ format: "json", ...params, api_key: key });
  return get(`${API}${path}?${q}`);
}

async function fetchBill(cong, id, key) {
  const [t, n] = split(id);
  const { bill: b } = await cg(`/bill/${cong}/${t}/${n}`, key);
  let summary = "";
  if (b.summaries?.count) {
    const s = await cg(`/bill/${cong}/${t}/${n}/summaries`, key);
    const last = (s.summaries || []).sort((a, c) => (a.updateDate || "").localeCompare(c.updateDate || "")).pop();
    summary = strip(last?.text);
  }
  return {
    id, num: `${LABEL[t] || t.toUpperCase()} ${n}`, t, n: +n,
    title: b.title,
    sponsor: b.sponsors?.[0]?.bioguideId || null,
    intro: b.introducedDate || null,
    latest: b.latestAction ? { d: b.latestAction.actionDate, t: b.latestAction.text } : null,
    area: b.policyArea?.name || null,
    law: (b.laws || []).map(l => l.number)[0] || null,
    upd: b.updateDateIncludingText || b.updateDate || null,
    summary: summary.slice(0, 6000),
    at: new Date().toISOString(),
  };
}

async function lawsThisCongress(cong, key) {
  const ids = [];
  for (let offset = 0; offset < 1000; offset += 250) {
    const r = await cg(`/law/${cong}`, key, { limit: 250, offset });
    for (const b of r.bills || []) ids.push(`${b.type.toLowerCase()}${b.number}`);
    if (!r.pagination?.next) break;
  }
  return ids;
}

export async function refreshBills(members, voteInfo, key, { budget = 2500 } = {}) {
  if (!key) { log("bills: no DATA_GOV_API_KEY set, skipping"); return; }
  setBudget(HOST, budget, 750);
  const cong = congressOf(new Date().getUTCFullYear());
  const bills = readJSON("bills.json", {});
  const lastVote = {};
  for (const v of voteInfo.index) if (v.bill && !(lastVote[v.bill] > v.date)) lastVote[v.bill] = v.date;

  let laws = [];
  try { laws = await lawsThisCongress(cong, key); } catch (e) { log(`bills: law list failed: ${e.message}`); }
  const wanted = [...new Set([...laws, ...voteInfo.billsWithVotes])].filter(split);
  const stale = id => {
    const b = bills[id]; if (!b) return true;
    if (lastVote[id] && lastVote[id] > (b.at || "").slice(0, 10)) return true;
    return Date.now() - new Date(b.at || 0) > 7 * 864e5; // weekly re-check otherwise
  };
  const queue = wanted.filter(stale).sort((a, b) => (lastVote[b] || "").localeCompare(lastVote[a] || ""));
  let done = 0;
  for (const id of queue) {
    if (budgetLeft(HOST) < 400) break; // keep room for member stats
    try {
      const b = await fetchBill(cong, id, key);
      writeJSON(`bills/${id}.json`, { summary: b.summary });
      delete b.summary; bills[id] = b; done++;
    } catch (e) {
      if (e instanceof OutOfBudget) break;
      if (/^(401|403)/.test(e.message)) { log("bills: the API key was rejected"); return; }
      log(`bills: ${id} failed: ${e.message}`);
    }
  }
  for (const id of laws) if (bills[id]) bills[id].lawThisCongress = 1;
  writeJSON("bills.json", bills);
  log(`bills: ${done} refreshed, ${Object.keys(bills).length} known, ${queue.length - done} still waiting`);

  // Member stats: bills sponsored this Congress and how many became law.
  const stats = readJSON("member_stats.json", {});
  const mq = [...members].sort((a, b) => (stats[a.id]?.at || "").localeCompare(stats[b.id]?.at || ""));
  let ms = 0;
  for (const m of mq) {
    if (budgetLeft(HOST) < 5) break;
    if (stats[m.id] && Date.now() - new Date(stats[m.id].at) < 3 * 864e5) continue;
    try {
      const r = await cg(`/member/${m.id}/sponsored-legislation`, key, { limit: 250 });
      const items = (r.sponsoredLegislation || []).filter(x => x.congress === cong && x.type);
      stats[m.id] = {
        sponsored: items.length,
        laws: items.filter(x => /became public law|signed by president/i.test(x.latestAction?.text || "")).length,
        at: new Date().toISOString(),
      };
      ms++;
    } catch (e) {
      if (e instanceof OutOfBudget) break;
      log(`stats: ${m.id} failed: ${e.message}`);
    }
  }
  writeJSON("member_stats.json", stats);
  log(`member stats: ${ms} refreshed`);
}

// ---------- New and moving bills ----------
// Asks Congress.gov for every bill changed since the last check (newly filed bills show up here
// within hours of being entered), saves the newest ones to new_bills.json for the Updates tab,
// and keeps any bill already in bills.json up to date with its latest action.
const KEEP_INTRO_DAYS = 60, KEEP_ACTION_DAYS = 30, KEEP_MAX = 1200;
const stamp = d => d.toISOString().replace(/\.\d+Z$/, "Z");

export async function refreshNewBills(voteInfo, key, { budget = 1500, details = 600 } = {}) {
  if (!key) { log("new bills: no DATA_GOV_API_KEY set, skipping"); return; }
  setBudget(HOST, budget, 750);
  const cong = congressOf(new Date().getUTCFullYear());
  const bills = readJSON("bills.json", {});
  const nb = readJSON("new_bills.json", { at: null, bills: [] });
  const byId = new Map(nb.bills.map(b => [b.id, b]));
  const seen = nb.seen || {}; // bills already looked up that were too old to list, so they aren't fetched again
  const started = new Date();
  // Look back from the last successful check, with an hour of overlap; 5 days on the first run.
  const since = nb.at ? new Date(new Date(nb.at) - 36e5) : new Date(Date.now() - 5 * 864e5);

  const changed = [];
  let complete = false;
  try {
    for (let offset = 0; offset < 5000; offset += 250) {
      const r = await cg(`/bill/${cong}`, key, { fromDateTime: stamp(since), toDateTime: stamp(started), sort: "updateDate desc", limit: 250, offset });
      for (const b of r.bills || []) {
        const id = `${String(b.type).toLowerCase()}${b.number}`;
        if (split(id)) changed.push({ id, title: b.title, latest: b.latestAction ? { d: b.latestAction.actionDate, t: b.latestAction.text } : null, upd: b.updateDateIncludingText || b.updateDate });
      }
      if (!r.pagination?.next || !(r.bills || []).length) { complete = true; break; }
    }
  } catch (e) {
    if (/^(401|403)/.test(e.message)) { log("new bills: the API key was rejected"); return; }
    log(`new bills: list stopped early: ${e.message}`);
  }

  // Bills that got a roll-call vote but aren't in bills.json yet (so today's votes have titles).
  const voted = (voteInfo.billsWithVotes || []).filter(id => split(id) && !bills[id]);
  let fetched = 0, moved = 0;
  // An older bill dropped from the list (kept in "seen") comes back as soon as it gets a new action.
  const actCut = new Date(Date.now() - KEEP_ACTION_DAYS * 864e5).toISOString().slice(0, 10);
  const movedAgain = c => seen[c.id] && (c.latest?.d || "") >= actCut;
  const need = [...new Set([...voted, ...changed.filter(c => !byId.get(c.id)?.intro && !bills[c.id]?.intro && (!seen[c.id] || movedAgain(c))).map(c => c.id)])];
  for (const id of need) {
    if (fetched >= details || budgetLeft(HOST) < 20) break;
    try {
      const b = await fetchBill(cong, id, key);
      writeJSON(`bills/${id}.json`, { summary: b.summary });
      delete b.summary; fetched++;
      if (voted.includes(id)) bills[id] = b;
      byId.set(id, { ...(byId.get(id) || {}), ...pick(b) });
    } catch (e) {
      if (e instanceof OutOfBudget) break;
      if (/^404/.test(e.message)) { seen[id] = started.toISOString().slice(0, 10); fetched++; continue; }
      log(`new bills: ${id} failed: ${e.message}`);
    }
  }
  for (const c of changed) {
    const cur = byId.get(c.id);
    if (cur) Object.assign(cur, { title: c.title || cur.title, latest: c.latest || cur.latest, upd: c.upd });
    if (bills[c.id] && c.latest && c.latest.d >= (bills[c.id].latest?.d || "")) {
      if (bills[c.id].latest?.t !== c.latest.t) moved++;
      bills[c.id].latest = c.latest; bills[c.id].title = c.title || bills[c.id].title;
    }
  }

  // Congress.gov can take a day to rename a bill used as a vehicle; the House Clerk's vote
  // description has the name it was voted on under, so prefer that when it's newer.
  for (const v of voteInfo.index || []) {
    const b = bills[v.bill];
    if (!b || v.ch !== "r" || !v.desc || v.desc === b.title) continue;
    if (v.date >= (b.latest?.d || "") && !(b.shortAt > v.date)) { b.short = v.desc; b.shortAt = v.date; }
  }
  // A roll-call vote newer than Congress.gov's latest action becomes the latest action.
  for (const v of voteInfo.index || []) {
    const b = bills[v.bill];
    if (b && v.date > (b.latest?.d || "")) b.latest = { d: v.date, t: `${v.ch === "s" ? "Senate" : "House"}: ${v.q}. ${v.result}.` };
  }
  const introCut = new Date(Date.now() - KEEP_INTRO_DAYS * 864e5).toISOString().slice(0, 10);
  const list = [...byId.values()]
    .filter(b => b.intro && (b.intro >= introCut || (b.latest?.d || "") >= actCut))
    .sort((a, b) => (b.intro || "").localeCompare(a.intro || "") || b.n - a.n)
    .slice(0, KEEP_MAX);
  const kept = new Set(list.map(b => b.id));
  for (const id of byId.keys()) if (!kept.has(id)) seen[id] = seen[id] || started.toISOString().slice(0, 10);
  for (const id in seen) if (kept.has(id) || Date.now() - new Date(seen[id]) > KEEP_INTRO_DAYS * 864e5) delete seen[id];
  // Only move the "last checked" mark forward when the whole list was read and every new bill fetched.
  const caughtUp = complete && need.length <= fetched;
  writeJSON("new_bills.json", { at: caughtUp ? stamp(started) : nb.at, bills: list, seen });
  writeJSON("bills.json", bills);
  try { await refreshBillIndex(cong, key, changed); } catch (e) { log(`bill index failed: ${e.message}`); }
  log(`new bills: ${changed.length} changed since ${stamp(since)}, ${fetched} looked up, ${moved} tracked bills moved, ${list.length} kept${caughtUp ? "" : " (not caught up yet, next run continues)"}`);
}
const pick = b => ({ id: b.id, num: b.num, t: b.t, n: b.n, title: b.title, sponsor: b.sponsor, intro: b.intro, latest: b.latest, area: b.area, law: b.law });

// ---------- Every bill in this Congress, for search ----------
// A small list of every bill filed this Congress (number, title, latest action), so search finds
// any bill, not only ones that are new, voted on, or became law. Rebuilt from scratch once a week
// (about 80 requests); in between, bills that changed since the last check are updated in place.
// Bills that have a Congress.gov summary on file also carry its opening lines, so a search like
// "china cars" finds a bill titled "Connected Vehicle Security Act" whose summary names China.
const INDEX_FULL_DAYS = 7;
async function refreshBillIndex(cong, key, changed) {
  const idx = readJSON("bill_index.json", { cong, full: null, rows: [] });
  const rows = new Map((idx.cong === cong ? idx.rows : []).map(r => [r[0], r]));
  const row = (id, title, latest) => {
    const old = rows.get(id) || [];
    const l = latest || (old[2] ? { d: old[2], t: old[3] } : null);
    return [id, String(title || old[1] || "").slice(0, 240), l?.d || "", String(l?.t || "").slice(0, 90)];
  };
  let full = idx.cong === cong ? idx.full : null;
  if (!full || Date.now() - new Date(full) > INDEX_FULL_DAYS * 864e5) {
    const started = new Date();
    let done = false;
    try {
      for (let offset = 0; offset < 40000; offset += 250) {
        if (budgetLeft(HOST) < 10) break;
        const r = await cg(`/bill/${cong}`, key, { sort: "updateDate desc", limit: 250, offset });
        for (const b of r.bills || []) {
          const id = `${String(b.type).toLowerCase()}${b.number}`;
          if (split(id)) rows.set(id, row(id, b.title, b.latestAction ? { d: b.latestAction.actionDate, t: b.latestAction.text } : null));
        }
        if (!r.pagination?.next || !(r.bills || []).length) { done = true; break; }
      }
    } catch (e) {
      if (!(e instanceof OutOfBudget)) log(`bill index: list stopped early: ${e.message}`);
    }
    if (done) full = started.toISOString();
  }
  for (const c of changed) rows.set(c.id, row(c.id, c.title, c.latest));
  // Opening lines of the summary (skipping the first line, which repeats the title).
  for (const r of rows.values()) {
    const s = readJSON(`bills/${r[0]}.json`, null)?.summary || "";
    const words = s.split("\n").slice(1).join(" ").replace(/\s+/g, " ").trim().slice(0, 220);
    r.length = 4; if (words) r.push(words);
  }
  const list = [...rows.values()].sort((a, b) => b[2].localeCompare(a[2]) || a[0].localeCompare(b[0]));
  writeJSON("bill_index.json", { cong, full, rows: list });
  log(`bill index: ${list.length} bills${full ? "" : " (full list not finished yet, next run continues)"}`);
}
