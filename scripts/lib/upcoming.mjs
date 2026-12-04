// Bills coming up for a vote, from the House floor schedule ("Bills This Week" at docs.house.gov).
// The House Majority Leader posts each week's list, usually the Friday before, and adds to it
// during the week. We read this week and next week, look each bill up on Congress.gov for its
// sponsor, cosponsor count and summary, and save site/data/upcoming.json for the Updates tab.
//
// "Popular" = how much backing a bill has: its number of cosponsors, with a boost for bills
// that get a full debate under a rule (the big ones) and ceremonial bills (post office names,
// coins, medals) moved to the bottom. Congress.gov's own "most viewed" list isn't available to
// scripts, so cosponsors are the best public signal.
import { get, log, readJSON, writeJSON, setBudget, OutOfBudget } from "./util.mjs";
import { congressOf } from "./votes.mjs";

const FLOOR = "https://docs.house.gov/floor/Download.aspx?file=/billsthisweek";
const API = "https://api.congress.gov/v3";
const LABEL = { hr: "H.R.", s: "S.", hres: "H.Res.", sres: "S.Res.", hjres: "H.J.Res.", sjres: "S.J.Res.", hconres: "H.Con.Res.", sconres: "S.Con.Res." };
const DETAIL_DAYS = 2; // re-check a bill's cosponsors and status every 2 days
const CEREMONIAL = /post office|postal service located|congressional gold medal|commemorative coin|\bmemorial\b|to designate the facility|to rename|redesignat/i;

const ent = s => String(s || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
const attr = (tag, name) => (tag.match(new RegExp(`${name}="([^"]*)"`)) || [])[1] || "";
const inner = (xml, name) => ent((xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`)) || [])[1]);

// "Senate Amendment to H.R. 4624 " -> { id: "hr4624", senateAmendment: true }
export function billFromLegisNum(s) {
  const m = String(s).match(/\b(H\.?\s*R|S|H\.?\s*Res|S\.?\s*Res|H\.?\s*J\.?\s*Res|S\.?\s*J\.?\s*Res|H\.?\s*Con\.?\s*Res|S\.?\s*Con\.?\s*Res)\.?\s*(\d+)/i);
  if (!m) return null;
  const t = m[1].toLowerCase().replace(/[.\s]/g, "");
  if (!LABEL[t]) return null;
  return { id: `${t}${m[2]}`, t, n: +m[2], senateAmendment: /senate amendment/i.test(s) };
}

// Every item on one week's schedule (removed items left out).
export function parseFloorWeek(xml) {
  const week = attr((xml.match(/<floorschedule[^>]*>/) || [""])[0], "week-date");
  const items = [];
  for (const cat of xml.matchAll(/<category\b([^>]*)>([\s\S]*?)<\/category>/g)) {
    const type = attr(cat[1], "type");
    const rule = /pursuant to a rule/i.test(type), special = /special rule/i.test(type);
    for (const it of cat[2].matchAll(/<floor-item\b([^>]*)>([\s\S]*?)<\/floor-item>/g)) {
      if (attr(it[1], "remove-date")) continue;
      const num = inner(it[2], "legis-num"), text = inner(it[2], "floor-text").replace(/,? as amended\.?$/i, "").trim();
      const b = billFromLegisNum(num);
      // The resolutions that set debate rules ("Providing for consideration of...") aren't bills people follow.
      if (!b || special || /^providing for consideration/i.test(text)) continue;
      items.push({ ...b, legis: num.trim(), text, rule: rule ? 1 : 0, added: attr(it[1], "add-date").slice(0, 10) });
    }
  }
  return { week, items };
}

// Monday of the week (Eastern time is close enough to UTC for picking the week).
const monday = d => { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x; };
const ymd = d => d.toISOString().slice(0, 10);

export async function refreshUpcoming(voteInfo, key, { budget = 400 } = {}) {
  const cong = congressOf(new Date().getUTCFullYear());
  const thisMon = monday(new Date()), nextMon = new Date(thisMon.getTime() + 7 * 864e5);
  const weeks = [];
  for (const mon of [thisMon, nextMon]) {
    const d = ymd(mon).replace(/-/g, "");
    try {
      const xml = await get(`${FLOOR}/${d}/${d}.xml`, { type: "text", okMissing: true, tries: 3 });
      if (xml && /<floorschedule/.test(xml)) weeks.push(parseFloorWeek(xml));
    } catch (e) { log(`upcoming: week of ${ymd(mon)} not read: ${e.message}`); }
  }
  const old = readJSON("upcoming.json", { bills: [] });
  if (!weeks.length) { log("upcoming: no floor schedule found, keeping the old list"); return; }

  // A bill can be listed both weeks; keep the earliest week.
  const byId = new Map();
  for (const w of weeks) for (const it of w.items) if (!byId.has(it.id)) byId.set(it.id, { ...it, week: w.week });

  // Already voted on in the House since the week started: it's not "coming up" any more.
  const voted = new Set((voteInfo.index || []).filter(v => v.ch === "r" && v.bill && v.date >= ymd(thisMon)).map(v => v.bill));

  const prev = new Map((old.bills || []).map(b => [b.id, b]));
  const bills = readJSON("bills.json", {});
  setBudget("api.congress.gov", budget, 750);
  let looked = 0;
  for (const it of byId.values()) {
    const p = prev.get(it.id);
    if (p && p.at && Date.now() - new Date(p.at) < DETAIL_DAYS * 864e5) { Object.assign(it, pick(p)); continue; }
    if (!key) { if (p) Object.assign(it, pick(p)); continue; }
    try {
      const q = `format=json&api_key=${key}`;
      const { bill: b } = await get(`${API}/bill/${cong}/${it.t}/${it.n}?${q}`);
      Object.assign(it, {
        title: b.title, sponsor: b.sponsors?.[0]?.bioguideId || null, cos: b.cosponsors?.count || 0,
        intro: b.introducedDate || null, area: b.policyArea?.name || null,
        latest: b.latestAction ? { d: b.latestAction.actionDate, t: b.latestAction.text } : null, at: new Date().toISOString(),
      });
      // Save the summary so the bill page can show "What it does", unless we already have one.
      if (b.summaries?.count && !readJSON(`bills/${it.id}.json`, null)?.summary) {
        const s = await get(`${API}/bill/${cong}/${it.t}/${it.n}/summaries?${q}`);
        const last = (s.summaries || []).sort((a, c) => (a.updateDate || "").localeCompare(c.updateDate || "")).pop();
        const text = String(last?.text || "").replace(/<\/(p|li)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n{3,}/g, "\n\n").trim();
        if (text) writeJSON(`bills/${it.id}.json`, { summary: text.slice(0, 6000) });
      }
      looked++;
    } catch (e) {
      if (p) Object.assign(it, pick(p));
      if (e instanceof OutOfBudget) continue;
      if (/^(401|403)/.test(e.message)) { log("upcoming: the API key was rejected"); key = ""; continue; }
      log(`upcoming: ${it.id} failed: ${e.message}`);
    }
  }

  const list = [...byId.values()].map(it => {
    const known = bills[it.id];
    const latest = it.latest || known?.latest || null;
    // Passed or failed by voice vote this week (no roll call), per Congress.gov's latest action.
    const doneLatest = latest && latest.d >= ymd(thisMon) && /agreed to|passed|failed|on passage|motion to suspend/i.test(latest.t);
    const ceremonial = CEREMONIAL.test(`${it.text} ${it.title || ""}`) ? 1 : 0;
    const score = (it.cos || 0) + (it.rule ? 100 : 0) + (it.senateAmendment ? 20 : 0) - (ceremonial ? 10000 : 0);
    return {
      id: it.id, num: `${LABEL[it.t]} ${it.n}`, t: it.t, n: it.n,
      name: it.text, title: it.title || it.text, week: it.week, rule: it.rule, samdt: it.senateAmendment ? 1 : 0,
      sponsor: it.sponsor || known?.sponsor || null, cos: it.cos ?? null, intro: it.intro || known?.intro || null, area: it.area || known?.area || null,
      latest, ceremonial, score, done: voted.has(it.id) || doneLatest ? 1 : 0, at: it.at || null,
    };
  }).sort((a, b) => a.done - b.done || b.score - a.score || a.week.localeCompare(b.week) || a.n - b.n);

  writeJSON("upcoming.json", { at: new Date().toISOString(), weeks: weeks.map(w => w.week), bills: list });
  log(`upcoming: ${list.length} bills on the House schedule (${weeks.map(w => w.week).join(", ")}), ${list.filter(b => b.done).length} already voted on, ${looked} looked up`);
}
const pick = p => ({ title: p.title, sponsor: p.sponsor, cos: p.cos, intro: p.intro, area: p.area, latest: p.latest, at: p.at });
