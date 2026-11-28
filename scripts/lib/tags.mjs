// Plain-English issue tags for PACs and outside groups, applied the same way to every group.
// 1) A short list of name rules for groups whose name states their cause.
// 2) Otherwise the organization type the group itself reports to the FEC (union, business, trade group).
// Untagged when neither says anything clear. Keep rules narrow: a wrong tag is worse than none.
const RULES = [
  [/\b(AGAINST|REJECT)\b.*\bAIPAC\b/, "Opposes AIPAC"],
  [/\bJ STREET\b/, "Pro-Israel, pro-peace group"],
  [/AMERICAN ISRAEL PUBLIC AFFAIRS|UNITED DEMOCRACY PROJECT|\bNORPAC\b|PRO-ISRAEL|FRIENDS OF ISRAEL|MAJORITY FOR ISRAEL|\bU\.?\s?S\.? ISRAEL\b|AMERICANS FOR ISRAEL|DEFENDERS OF ISRAEL|ALLIES (OF|FOR) ISRAEL|CHRISTIANS FOR ISRAEL|DEMOCRATS FOR ISRAEL/, "Pro-Israel group"],
  [/NATIONAL RIFLE ASSOCIATION|GUN OWNERS OF AMERICA|SECOND AMENDMENT|NATIONAL SHOOTING SPORTS|SAFARI CLUB/, "Gun rights"],
  [/EVERYTOWN|GIFFORDS|\bBRADY\b|MOMS DEMAND/, "Gun safety"],
  [/EMILY'?S LIST|PLANNED PARENTHOOD|REPRODUCTIVE FREEDOM|\bNARAL\b/, "Abortion rights"],
  [/SUSAN B\.? ANTHONY|\bSBA\b.*LIFE|NATIONAL RIGHT TO LIFE|WOMEN SPEAK OUT/, "Anti-abortion"],
  [/LEAGUE OF CONSERVATION VOTERS|SIERRA CLUB|CLIMATE|ENVIRONMENT(AL)? (DEFENSE|ACTION|AMERICA)|NRDC/, "Environment"],
  [/FAIRSHAKE|PROTECT PROGRESS|DEFEND AMERICAN JOBS|CRYPTO|BLOCKCHAIN|DIGITAL ASSET/, "Crypto industry"],
  [/CLUB FOR GROWTH|AMERICANS FOR PROSPERITY/, "Tax cuts and smaller government"],
  [/AFL-CIO|TEAMSTERS|\bSEIU\b|\bUAW\b|\bIBEW\b|\bAFSCME\b|BROTHERHOOD OF|MACHINISTS|LABORERS|UNITED STEELWORKERS|CARPENTERS|OPERATING ENGINEERS|UNITED AUTO WORKERS|INTERNATIONAL UNION OF|UNITED FOOD AND COMMERCIAL WORKERS|COMMUNICATIONS WORKERS|AMERICAN FEDERATION OF/, "Labor union"],
];
const ORG = { L: "Labor union", C: "Business", W: "Business", V: "Cooperative", T: "Trade or industry group" };

export function tagFor(name, orgType, kind) {
  const n = (name || "").toUpperCase();
  for (const [re, t] of RULES) if (re.test(n)) return t;
  if (kind === "party") return "Party committee";
  if (kind === "lead") return "Politician's PAC";
  return ORG[orgType] || "";
}
