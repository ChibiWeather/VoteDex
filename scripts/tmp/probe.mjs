const key = process.env.DATA_GOV_API_KEY, A = "https://api.open.fec.gov/v1";
try {
  for (const u of [`${A}/committees/?committee_id=C00797670&committee_id=C00053553&per_page=5&api_key=${key}`, `${A}/committee/C00797670/?api_key=${key}`, `${A}/committee/C00053553/?api_key=${key}`]) {
    const j = await (await fetch(u)).json(); const r = j.results?.[0] || {};
    console.log("QQ", u.split("?")[0].slice(-30), JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k, v]) => v != null && !/cycles|filing_years/.test(k)))).slice(0, 2500));
  }
} catch (e) { console.log("QQ err", e.message); }
