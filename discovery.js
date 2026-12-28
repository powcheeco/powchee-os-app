// Creator discovery, independent of the DOM and Supabase. Search one account at a time:
// followers on Instagram must not satisfy a TikTok views threshold.
var PowcheeDiscovery = (function () {
  'use strict';
  const metrics = { fmin: 'followers', fmax: 'followers', mv: 'median_views', er: 'follower_er', aus: 'audience_us' };
  const labels = { followers: 'followers', median_views: 'median views', follower_er: 'engagement', audience_us: 'US audience' };
  function parse(text, platform) {
    let handle = text.trim().toLowerCase();
    if (handle.includes('/')) {
      let u;
      try { u = new URL(/^https?:\/\//.test(handle) ? handle : 'https://' + handle); } catch (_) { return null; }
      const sites = { 'instagram.com': 'instagram', 'tiktok.com': 'tiktok', 'youtube.com': 'youtube', 'facebook.com': 'facebook', 'fb.com': 'facebook' };
      platform = sites[u.hostname.replace(/^(www|m)\./, '')];
      if (!platform || u.username || u.password || u.port) return null;
      handle = u.pathname.slice(1).replace(/\/$/, '');
      if (platform === 'youtube') handle = handle.replace(/^(user|c)\//, '');
      if (platform === 'tiktok') {
        const match = handle.match(/^@([\w.]{1,24})(?:\/video\/\d+)?$/);
        if (!match) return null;
        handle = match[1];
      }
      if (platform === 'instagram' && /^(accounts|about|direct|directory|legal|tv|tags|challenge|shop|web)$/.test(handle)) return null;
    }
    handle = handle.replace(/^@/, '');
    if (!/^[a-z0-9_][a-z0-9_.-]{0,99}$/.test(handle) || /^(reel|reels|p|stories|watch|video|explore|shorts)$/.test(handle)) return null;
    return { platform, handle, key: platform + ':' + handle };
  }
  function preview(text, platform, accounts, skipped) {
    const seen = new Set();
    return text.split(/[\s,;]+/).filter(Boolean).map(raw => {
      const a = parse(raw, platform);
      if (!a) return { raw, state: 'Check the profile link' };
      const state = accounts.get(a.key) || (skipped.has(a.key) ? 'Skipped' : seen.has(a.key) ? 'Duplicate' : 'New');
      seen.add(a.key);
      return { ...a, raw, state };
    });
  }
  function evaluate(row, q) {
    const missing = new Set(), matched = [];
    if (q.pf && row.platform !== q.pf || q.stg && row.stage !== q.stg) return null;
    if (q.st && !row.location.toLowerCase().includes(q.st.toLowerCase())) return null;
    const groups = (q.q || '').toLowerCase().split('+').map(g => g.split(/[,|]/).map(s => s.trim()).filter(Boolean)).filter(g => g.length);
    const evidence = (row.evidence || '').toLowerCase();
    const bio = (row.bio || '').toLowerCase();
    const text = [row.name, '@' + row.handle, row.location, row.tag].join(' ').toLowerCase();
    let direct = 0;
    for (const alternatives of groups) {
      const hit = alternatives.find(t => evidence.includes(t));
      const term = hit || alternatives.find(t => bio.includes(t) || text.includes(t));
      if (!term) return null;
      if (hit) direct++;
      matched.push((hit ? 'Post' : bio.includes(term) ? 'Bio' : 'Profile') + ' · ' + term);
    }
    for (const [key, metric] of Object.entries(metrics)) {
      if (q[key] == null || q[key] === '') continue;
      const v = row[metric];
      if (v == null) missing.add(labels[metric]);
      else if (key === 'fmax' ? Number(v) > Number(q[key]) : Number(v) < Number(q[key])) return null;
      else matched.push(labels[metric] + (key === 'fmax' ? ' ≤ ' : ' ≥ ') + q[key]);
    }
    return { ...row, direct: groups.length ? direct : Number(!!evidence), missing: [...missing], matched };
  }
  function search(records, q) {
    const found = [], unknown = [];
    for (const r of records) {
      const row = evaluate(r, q);
      if (row) (row.missing.length ? unknown : found).push(row);
    }
    const confidence = { high: 3, medium: 2, low: 1 };
    function rank(a, b) {
      if (q.sort && Object.values(metrics).includes(q.sort)) {
        const d = (b[q.sort] ?? -1) - (a[q.sort] ?? -1);
        if (d) return d;
      }
      return (b.score?.value ?? -1) - (a.score?.value ?? -1) ||
        (confidence[b.score?.confidence] || 0) - (confidence[a.score?.confidence] || 0) ||
        b.direct - a.direct || b.matched.length - a.matched.length ||
        b.date.localeCompare(a.date) || a.key.localeCompare(b.key);
    }
    const selected = new Map();
    for (const row of found.sort(rank).concat(q.unknown ? unknown.sort(rank) : [])) {
      const id = row.creator || row.key;
      if (!selected.has(id)) selected.set(id, row);
    }
    return { rows: [...selected.values()], unknown: unknown.length, excluded: records.length - found.length - unknown.length };
  }
  // Literal title matches only. Keep the search hit out of the sample unless it
  // appears in the uploads page itself. Never count a playlist duplicate twice.
  const childWords = /\b(kids?|children|child|toddlers?|preschoolers?|babies|baby|little ones|pediatric|paediatric|parenting|parents?)\b/i;
  const pickyWords = /\b(picky|fussy|selective)[ -]+(eat(ing|ers?)|feed(ing|ers?)|kids?|toddlers?|child(ren)?)\b|\bfood (refusal|aversion|neophobia)\b/i;
  const refusedFoods = /\b(?:won't|wouldn't|doesn't|don't|will not|will never|refuses? to)\s+(?:eat|try|taste|touch)\s+(?:(?:any|the|their|a|new)\s+){0,2}(?:veggies|vegetables?|fruits?|foods?|meals?|dinner|lunch|breakfast)\b/i;
  const newFoods = /\b(?:introduc(?:e|ing) new foods|refus(?:e|es|ing) (?:new )?(?:foods?|veggies|vegetables?|fruits?))\b/i;
  const nutritionWords = /\b(nutrition(al)?|nutrients?|dietitians?|dieticians?|protein|iron[ -]rich|vitamins?|vegetables?|veggies|feeding|balanced meals?|healthy (meals?|snacks?|eating)|lunch ?box(es)?)\b/i;
  function titleHistory(uploads, at) {
    if (!Array.isArray(uploads)) return null;
    const day = 86400000, end = Date.parse((at || '').slice(0,10));
    if (!Number.isFinite(end)) return null;
    const seen = new Set(), matches = [];
    for (const item of uploads) {
      const age = (end - Date.parse(item.date)) / day;
      if (!(age >= 0 && age < 180) || seen.has(item.id)) continue;
      seen.add(item.id);
      const title = item.title.replace(/[\u2018\u2019]|&#(?:0*39|x0*27);|&apos;/gi, "'");
      if (!childWords.test(title)) continue;
      const picky = pickyWords.test(title) || refusedFoods.test(title) || newFoods.test(title);
      const nutrition = nutritionWords.test(title);
      if (picky || nutrition) matches.push({...item,picky,nutrition});
    }
    matches.sort((a,b) => b.date.localeCompare(a.date));
    const picky = matches.filter(m => m.picky), nutrition = matches.filter(m => m.nutrition);
    const spansMonth = rows => rows.length >= 2 && Date.parse(rows[0].date) - Date.parse(rows[rows.length-1].date) >= 30*day;
    return {sample:seen.size, matches, picky:picky.length, nutrition:nutrition.length,
      repeated:spansMonth(picky), repeatedNutrition:spansMonth(nutrition)};
  }
  function byTitleHistory(a,b) {
    const x = a.history, y = b.history;
    if (!x?.sample || !y?.sample) return Number(!!y?.sample) - Number(!!x?.sample) || a.rank - b.rank;
    return Number(y.repeated) - Number(x.repeated) ||
      Number(!!(y.picky && y.nutrition)) - Number(!!(x.picky && x.nutrition)) ||
      Number(y.repeatedNutrition) - Number(x.repeatedNutrition) ||
      y.picky - x.picky || y.nutrition - x.nutrition ||
      (y.matches[0]?.date || '').localeCompare(x.matches[0]?.date || '') || a.rank - b.rank;
  }
  let gradientId = 0;
  const icons={
  Other:'<circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4.5" ry="10"/><path d="M2 12h20"/>',
  Pinterest:'<circle cx="12" cy="12" r="11" fill="#bd081c" stroke="none"/><path d="M9 21l3-11m-4 4a6 6 0 1 1 6 2q-3 0-3-3" stroke="white"/>',
  YouTube:'<rect x="1" y="5" width="22" height="14" rx="4" fill="#e00" stroke="none"/><path d="M10 9v6l5-3z" fill="white" stroke="none"/>',
  Facebook:'<circle cx="12" cy="12" r="11" fill="#1877f2" stroke="none"/><path d="M11 22V9q0-4 5-3M7 13h9" stroke="white" stroke-width="3"/>',
  Discover:'<circle cx="12" cy="12" r="9.5"/><path d="M16 8l-2.4 5.6L8 16l2.4-5.6z"/>',
  Library:'<path d="M6 3h12a1 1 0 011 1v17l-7-4-7 4V4a1 1 0 011-1z"/>',
  Outreach:'<path d="M21 3L3 10l8 3 3 8zM11 13L21 3"/>',
  Samples:'<path d="M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',x:'<path d="M6 6l12 12M6 18L18 6"/>',arrow:'<path d="M5 19L19 5M6 5h13v13"/>',
  search:'<circle cx="10.5" cy="10.5" r="7.5"/><path d="M16 16l5 5"/>',down:'<path d="M6 9l6 6 6-6"/>',
  filter:'<path d="M3 7h4m4 0h10M3 17h10m4 0h4"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/>',
  grid:[3,14].flatMap(x=>[3,14].map(y=>'<rect x="'+x+'" y="'+y+'" width="7" height="7" rx="1"/>')).join(''),
  list:'<path d="M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1"/>',
  compare:'<rect x="2" y="5" width="8" height="14" rx="1.5"/><rect x="14" y="5" width="8" height="14" rx="1.5"/>',
  check:'<path d="M4 12l5 5L20 6"/>',rays:'<path stroke-width="3.1" d="M5 11l2-8m3 11l9-8m-5 13l7-1"/>',
  play:'<path d="M5 3v18l15-9z" fill="white" stroke-width="1"/>',
  Instagram:'<defs><linearGradient id="ig" x1="0" y1="1" x2=".8" y2="0"><stop stop-color="#ff9d12"/><stop offset=".5" stop-color="#f41553"/><stop offset="1" stop-color="#9538e9"/></linearGradient></defs><g stroke="url(#ig)" stroke-width="2.5"><rect x="2.5" y="2.5" width="19" height="19" rx="5.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="17.7" cy="6.5" r=".35"/></g>',
  TikTok:'<g stroke="none">'+['#05cbd2','#fe2455','#101015'].map((c,i)=>'<path transform="translate('+[-1,1,0][i]+' '+[-.6,.7,0][i]+')" fill="'+c+'" d="M13 2h3.5c0 3.4 2.1 5.4 5 5.5V11a9 9 0 01-5-1.7v6.3a6.5 6.5 0 11-6.1-6.5v3.7a2.9 2.9 0 102.6 2.9z"/>').join('')+'</g>',
  lunch:'<g stroke="#cb4b10"><rect fill="#ffe1bf" x="2" y="7" width="20" height="14" rx="3"/><path d="M8 7V4h8v3M2 13h20M11 13v2h2v-2"/></g>',
  apple:'<g stroke="#a93246"><path fill="#ffb3bb" d="M12 8c-8-4-12 3-6 12 2 3 4 1 6 1s4 2 6-1c6-9 2-16-6-12Z"/><path stroke="#32814d" d="M12 8c0-4-1-5-3-6m4 4 4-3"/></g>',
  sun:'<g stroke="#ae7200"><circle fill="#ffdc32" cx="12" cy="12" r="5"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"/></g>',
  leaf:'<g stroke="#257756"><path fill="#c2edc6" d="M5 18C-1 3 15 7 21 2c0 12-4 21-16 16Z"/><path d="M2 22l12-12"/></g>'}
  function icon(key,fill=false){
    let mark = icons[key] || icons.Other;
    if (key === 'Instagram') mark = mark.replace(/\big\b/g,'ig'+(++gradientId));
    return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="'+(fill?'currentColor':'none')+'" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+mark+'</svg>'}
  return { parse, preview, search, icon, titleHistory, byTitleHistory };
})();
if (typeof module !== 'undefined') module.exports = PowcheeDiscovery;
