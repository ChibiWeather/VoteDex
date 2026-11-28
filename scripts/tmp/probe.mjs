const key = process.env.DATA_GOV_API_KEY, A = "https://api.open.fec.gov/v1";
try {
  for (const q of ["govern", "Israel", "AIPAC", "United Democracy", "pro-Israel", "Democratic Majority for Israel", "Republican Jewish"]) {
    const j = await (await fetch(`${A}/committees/?q=${encodeURIComponent(q)}&per_page=40&sort=-last_file_date&api_key=${key}`)).json();
    for (const r of j.results || []) console.log("QQ", q, "|", r.committee_id, "|", r.name, "|", r.committee_type, r.designation, "|", r.affiliated_committee_name || "", "|", r.first_file_date, r.last_file_date);
  }
} catch (e) { console.log("QQ err", e.message); }
