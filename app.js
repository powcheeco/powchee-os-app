/* POWCHEE OS — sign-in, app shell, live updates, catalog (phase 1) and stock (phase 2).
 *
 * Every screen reads from one in-memory copy (S) of the database tables.
 * The copy is refreshed whenever the database reports a change (Supabase
 * Realtime), and again whenever the live connection (re)starts, because the
 * live service can miss changes while it is warming up. Writes go straight to
 * the database; the database enforces every rule and writes the change log.
 */
(function () {
  'use strict';
  var C = window.POWCHEE_CONFIG;
  var $ = function (s) { return document.querySelector(s); };
  var root = $('#root');
  if (!C || !C.url || !C.key) { root.innerHTML = '<p style="padding:24px">config.js is missing. Run app/web/make-config.sh.</p>'; return; }
  var sb = window.supabase.createClient(C.url, C.key, { auth: { persistSession: true, autoRefreshToken: true } });

  var TABLES = ['items', 'pack_sizes', 'recipes', 'recipe_lines', 'locations', 'vendors', 'vendor_items', 'customers', 'prices', 'external_ids', 'lots', 'print_list', 'machines', 'runs', 'plates', 'item_checks', 'lot_checks', 'documents', 'deals', 'recall_drills', 'purchase_orders', 'po_lines'];
  var VIEWS = ['costs', 'events', 'stock_on_hand', 'stock_by_item', 'stock_actions', 'price_watch', 'batch_results', 'item_allergens', 'lots_missing_coa', 'price_landed', 'deal_checks', 'what_to_make', 'what_to_buy'];
  var ALL = TABLES.concat(VIEWS);
  var S = {}; ALL.forEach(function (t) { S[t] = []; });
  var ui = { page: 'home', tab: {}, drawer: null, live: 'connecting', user: null, role: null, loaded: false, newRec: null };

  /* ---------------------------------------------------------------- helpers */
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var money = function (n, dp) { return n == null || isNaN(n) ? '—' : '$' + Number(n).toLocaleString(undefined, { minimumFractionDigits: dp || 2, maximumFractionDigits: dp || 2 }); };
  var num = function (n) { return n == null || n === '' ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 4 }); };
  var when = function (ts) { var d = new Date(ts), today = new Date().toDateString() === d.toDateString(); return today ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
  var R = function (h) { return { h: h }; };
  var by = function (t, id) { return S[t].find(function (r) { return r.id === id; }); };
  var item = function (id) { return by('items', id); };
  var TYPE_LABEL = { product: 'Products', stick: 'Sticks', toy: 'Toys', ingredient: 'Ingredients', packaging: 'Packaging', filament: 'Filament' };
  var ONE = { product: 'product', stick: 'stick', toy: 'toy', ingredient: 'ingredient', packaging: 'packaging item', filament: 'filament' };
  var UOMS = { ingredient: ['g'], filament: ['g'], packaging: ['each', 'impression', 'stick'], stick: ['stick'], toy: ['each'], product: ['pouch', 'kit'] };
  var UOM_LABEL = { g: 'Grams', each: 'Each (pieces)', stick: 'Sticks', pouch: 'Pouches', kit: 'Kits', impression: 'Impressions (1 per stick)' };
  var MAKES = { stick: ['ingredient', 'packaging'], toy: ['filament'], product: ['stick', 'toy', 'packaging'] };
  var TIERS = ['direct', 'wholesale', 'distributor', 'retail'];
  var cap = function (s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; };
  function pill(t, cls) { return t ? '<span class="pill ' + (cls || ({ Active: 'ok', Live: 'ok', Archived: '', 'Needs check': 'warn', Draft: 'warn', Retired: '', 'No recipe': 'warn', 'Missing cost': 'warn' }[t] || '')) + '">' + esc(t) + '</span>' : ''; }
  function btn(label, act, cls, off) { return '<button type="button" class="btn sm ' + (cls || '') + '" data-a="' + esc(act) + '"' + (off ? ' disabled' : '') + '>' + esc(label) + '</button>'; }
  function kpis(a) { return '<div class="kpis">' + a.map(function (k) { return '<div class="kpi"><div class="l">' + esc(k[0]) + '</div><div class="v">' + esc(k[1]) + '</div><div class="n">' + esc(k[2] || '') + '</div></div>'; }).join('') + '</div>'; }
  function card(t, s, body, o) { o = o || {}; return '<section class="card ' + (o.half ? 'half' : '') + '"><header><div><h2>' + esc(t) + '</h2><p>' + esc(s || '') + '</p></div>' + (o.tools ? '<div class="tools">' + o.tools + '</div>' : '') + '</header>' + body + '</section>'; }
  function tabs(key, names, labels) { var cur = ui.tab[key] || names[0]; return '<div class="tabs" role="tablist">' + names.map(function (n, i) { return '<button type="button" role="tab" aria-selected="' + (n === cur) + '" data-a="tab|' + key + '|' + esc(n) + '">' + esc(labels ? labels[i] : n) + '</button>'; }).join('') + '</div>'; }
  function tbl(cols, rows, o) {
    o = o || {};
    if (!rows.length) return '<div class="empty">' + esc(o.empty || 'Nothing here yet.') + '</div>';
    var isN = function (v) { return typeof v === 'number' || /^[−\-+]?\$?[\d,.]+( ?(%|g|sticks?))?$/.test(String(v)); };
    return '<div class="scroll"><table><thead><tr>' + cols.map(function (c, i) { return '<th class="' + (isN(rows[0][i]) ? 'num' : '') + '">' + esc(c) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (r, ri) { var k = o.open ? o.open(ri) : null, cls = (k ? 'click ' : '') + (o.dim && o.dim(ri) ? 'archived' : ''); return '<tr class="' + cls + '"' + (k ? ' data-a="open|' + esc(k) + '" tabindex="0"' : '') + '>' + r.map(function (v, i) { var h = v && v.h !== undefined ? v.h : (i === 0 ? '<span class="id">' + esc(v) + '</span>' : esc(v)); return '<td class="' + (isN(v) ? 'num' : '') + '">' + h + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
  }
  function toast(t, bad) { var el = $('#toast'); el.textContent = t; el.className = bad ? 'show bad' : 'show'; clearTimeout(toast.t); toast.t = setTimeout(function () { el.className = ''; }, bad ? 6000 : 2600); }
  function qrSvg(text) {
    var m = window.PowcheeQR.matrix(text), d = '';
    m.forEach(function (row, y) { row.forEach(function (on, x) { if (on) d += 'M' + x + ' ' + y + 'h1v1h-1z'; }); });
    return '<svg viewBox="-2 -2 29 29" class="qr" role="img" aria-label="QR code ' + esc(text) + '"><rect x="-2" y="-2" width="29" height="29" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
  }

  /* ---------------------------------------------------------------- derived */
  function activeRecipe(itemId) { return S.recipes.find(function (r) { return r.item_id === itemId && r.status === 'active'; }); }
  function draftRecipe(itemId) { return S.recipes.find(function (r) { return r.item_id === itemId && r.status === 'draft'; }); }
  function linesOf(recipeId) { return S.recipe_lines.filter(function (l) { return l.recipe_id === recipeId; }).sort(function (a, b) { return a.line_no - b.line_no; }); }
  function cost(itemId) { return S.costs.find(function (c) { return c.item_id === itemId; }); }
  function buyCost(itemId) { var v = S.vendor_items.filter(function (x) { return x.item_id === itemId && x.status === 'active'; }).sort(function (a, b) { return (b.preferred - a.preferred) || (a.unit_cost - b.unit_cost); })[0]; return v ? Number(v.unit_cost) : null; }
  function unitCost(it) { if (MAKES[it.type]) { var c = cost(it.id); return c ? Number(c.unit_cost) : null; } return buyCost(it.id); }
  function price(itemId, tier) { var p = S.prices.find(function (x) { return x.item_id === itemId && x.tier === tier; }); return p ? Number(p.price) : null; }
  function ext(itemId, system) { var e = S.external_ids.find(function (x) { return x.item_id === itemId && x.system === system; }); return e ? e.external_id : ''; }
  function compLabel(l) { if (l.component_any) return 'Any ' + l.component_any; var c = item(l.component_item_id); return c ? c.code + ' · ' + c.name : '?'; }
  function uomOf(l) { if (l.component_any) return l.component_any === 'toy' ? 'each' : 'g'; var c = item(l.component_item_id); return c ? c.uom : ''; }
  function needsCheck() {
    var out = [];
    S.items.forEach(function (i) { if (i.needs_check && i.status === 'active') out.push(['item:' + i.id, i.code + ' · ' + i.name, 'Item']); });
    S.vendors.forEach(function (v) { if (v.needs_check && v.status === 'active') out.push(['vendor:' + v.id, v.name, 'Vendor']); });
    S.vendor_items.forEach(function (v) { if (v.needs_check && v.status === 'active') { var i = item(v.item_id), vd = by('vendors', v.vendor_id); out.push(['vendor:' + v.vendor_id, (vd ? vd.name : '') + ' · ' + (i ? i.code : '') + ' cost', 'Vendor price']); } });
    S.prices.forEach(function (p) { if (p.needs_check) { var i = item(p.item_id); out.push(['item:' + p.item_id, (i ? i.code : '') + ' · ' + cap(p.tier) + ' price', 'Price']); } });
    S.items.forEach(function (i) { if (MAKES[i.type] && i.status === 'active' && !activeRecipe(i.id)) out.push(['recipe:' + i.id, i.code + ' has no active recipe', 'Recipe']); });
    return out;
  }
  function recordLabel(e) {
    var r = by(e.table_name, e.record_id) || e.after || e.before || {};
    var it = function (id) { var x = item(id); return x ? x.code : '?'; };
    switch (e.table_name) {
      case 'items': case 'locations': return r.code;
      case 'vendors': case 'customers': case 'machines': case 'plates': return r.name;
      case 'recipes': return it(r.item_id) + ' recipe v' + r.version;
      case 'recipe_lines': { var rc = by('recipes', r.recipe_id); return (rc ? it(rc.item_id) + ' v' + rc.version : 'recipe') + ' line ' + r.line_no; }
      case 'vendor_items': { var v = by('vendors', r.vendor_id); return (v ? v.name : '') + ' · ' + it(r.item_id); }
      case 'prices': return it(r.item_id) + ' ' + r.tier + ' price';
      case 'external_ids': return it(r.item_id) + ' ' + r.system + ' ID';
      case 'pack_sizes': return it(r.item_id) + ' · ' + r.name;
      case 'lots': return 'lot ' + r.code;
      case 'item_checks': return it(r.item_id) + ' check “' + r.name + '”';
      case 'purchase_orders': return 'order ' + r.code;
      case 'po_lines': { var po = by('purchase_orders', r.po_id); return 'order ' + (po ? po.code : '?') + ' line ' + it(r.item_id); }
      case 'documents': return 'document “' + r.title + '”';
      case 'deals': return 'deal “' + r.title + '”';
      case 'recall_drills': { var dl = by('lots', r.lot_id); return 'practice recall of lot ' + (dl ? dl.code : '?'); }
      case 'lot_checks': { var lt = by('lots', r.lot_id); return 'lot ' + (lt ? lt.code : '?') + ' check “' + r.name + '”'; }
      default: return e.table_name;
    }
  }
  function eventText(e) {
    var a = { insert: 'Added', update: e.after ? 'Changed' : 'Removed', archive: 'Archived', restore: 'Restored' }[e.action];
    if (e.table_name === 'recipes' && e.action === 'update' && (e.changed || []).indexOf('status') >= 0 && e.after) return (e.after.status === 'active' ? 'Activated ' : e.after.status === 'retired' ? 'Retired ' : 'Changed ') + recordLabel(e);
    if (e.table_name === 'purchase_orders' && e.action === 'update' && (e.changed || []).indexOf('status') >= 0 && e.after) return ({ sent: 'Approved and sent ', partly_received: 'Received part of ', received: 'Received all of ', cancelled: 'Cancelled ' }[e.after.status] || 'Changed ') + recordLabel(e);
    if (e.table_name === 'po_lines' && (e.changed || []).indexOf('cancelled_at') >= 0) return 'Cancelled ' + recordLabel(e) + (e.after && e.after.cancel_reason ? ': ' + e.after.cancel_reason : '');
    var f = (e.changed || []).filter(function (k) { return k !== 'status'; }).map(function (k) { return k.replace(/_/g, ' '); });
    return a + ' ' + recordLabel(e) + (e.action === 'update' && f.length ? ': ' + f.join(', ') : '');
  }

  /* ---------------------------------------------------------------- data: load and live updates */
  var pending = {}, timer = null;
  function queue(names) { names.forEach(function (n) { pending[n] = true; }); clearTimeout(timer); timer = setTimeout(flush, 150); }
  async function load(t) {
    var q;
    if (t === 'costs') q = sb.from('recipe_costs').select('*');
    else if (t === 'events') q = sb.from('events').select('*').order('id', { ascending: false }).limit(300);
    else if (t === 'stock_actions') q = sb.from('stock_actions').select('*').order('at', { ascending: false }).limit(300);
    else if (t === 'stock_on_hand' || t === 'stock_by_item' || t === 'price_watch' || t === 'item_allergens' || t === 'lots_missing_coa' || t === 'price_landed' || t === 'what_to_make' || t === 'what_to_buy') q = sb.from(t).select('*');
    else if (t === 'recall_drills') q = sb.from('recall_drills').select('*').order('started_at', { ascending: false }).limit(100);
    else if (t === 'purchase_orders') q = sb.from(t).select('*').order('created_at', { ascending: false }).limit(300);
    else if (t === 'po_lines') q = sb.from(t).select('*').order('created_at', { ascending: false }).limit(1000);
    else if (t === 'deal_checks') q = sb.from('deal_checks').select('*').order('checked_at', { ascending: false }).limit(100);
    else if (t === 'print_list') q = sb.from('print_list').select('*').order('added_at');
    else if (t === 'lot_checks') q = sb.from('lot_checks').select('*').order('line_no');
    else if (t === 'runs') q = sb.from('runs').select('*').order('created_at', { ascending: false }).limit(300);
    else if (t === 'batch_results') q = sb.from('batch_results').select('*').order('finished_at', { ascending: false, nullsFirst: false }).limit(300);
    else q = sb.from(t).select('*').order('created_at');
    var res = await q;
    if (res.error) { toast('Could not load ' + t + ': ' + res.error.message, true); return; }
    S[t] = res.data;
  }
  async function flush() {
    var names = Object.keys(pending); pending = {};
    await Promise.all(names.map(load));
    if (names.some(function (n) { return /^stock|^lots|^runs|^price/.test(n); })) extra = {};
    ui.loaded = true; saveCache(); render(); autoPrices(); autoDeals();
  }
  var DEPENDS = { items: ['costs', 'stock_by_item', 'item_allergens', 'what_to_make', 'what_to_buy'], recipes: ['costs', 'item_allergens', 'what_to_make', 'what_to_buy'], recipe_lines: ['costs', 'item_allergens', 'what_to_make', 'what_to_buy'], documents: ['lots_missing_coa'], vendor_items: ['costs', 'price_watch', 'price_landed', 'what_to_buy'], price_checks: ['price_watch', 'price_landed', 'what_to_buy'], vendors: ['price_landed', 'what_to_buy'], deals: ['price_landed', 'what_to_buy'], lots: ['stock_by_item', 'batch_results', 'lots_missing_coa', 'what_to_make', 'what_to_buy'], runs: ['batch_results', 'what_to_make', 'what_to_buy'], plates: ['what_to_make', 'what_to_buy'], purchase_orders: ['what_to_buy'], po_lines: ['what_to_buy'], stock_moves: ['stock_on_hand', 'stock_by_item', 'lots_missing_coa', 'what_to_make', 'what_to_buy'] };
  var LIVE = TABLES.concat(['events', 'stock_actions', 'stock_moves', 'price_checks', 'deal_checks']);
  var channel = null;
  function subscribe() {
    if (channel) sb.removeChannel(channel);
    channel = sb.channel('powchee-os');
    LIVE.forEach(function (t) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table: t }, function () { queue((ALL.indexOf(t) >= 0 ? [t] : []).concat(DEPENDS[t] || [])); });
    });
    channel.subscribe(function (status) {
      ui.live = status === 'SUBSCRIBED' ? 'live' : status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' ? 'offline' : 'connecting';
      // Re-read everything whenever the connection (re)starts, so nothing missed while it was down.
      if (status === 'SUBSCRIBED') { queue(ALL); sendOutbox(); }
      renderTop();
    });
  }
  window.addEventListener('online', function () { queue(ALL); sendOutbox(); });
  window.addEventListener('offline', function () { ui.live = 'offline'; renderTop(); });

  /* Writes. The cause names the screen, so the change log says where a change came from. */
  async function write(q, cause, after) {
    var res = await q.setHeader('x-cause', cause || 'POWCHEE OS app');
    if (res.error) { toast(res.error.message.replace(/^.*?: /, ''), true); return null; }
    if (after) queue(after);
    return res.data || true;
  }
  async function rpc(fn, args, after) {
    var res = await sb.rpc(fn, args).setHeader('x-cause', 'Catalog screen');
    if (res.error) { toast(res.error.message, true); return null; }
    if (after) queue(after);
    return res.data;
  }

  /* ---------------------------------------------------------------- pages */
  var LATER = [['Orders', 5], ['Fulfillment', 5], ['Finance', 6], ['Marketing', 7]];
  var PAGES = [
    { id: 'home', name: 'Home', title: 'Overview', eyebrow: 'POWCHEE OS', sub: 'What to make, what is running and what needs your attention. It updates on its own as work is recorded on any device.', view: function () {
      var nc = needsCheck(), prods = S.items.filter(function (i) { return i.type === 'product' && i.status === 'active'; });
      var mk = makeList().filter(function (w) { return w.status !== 'in_runs'; }), ready = mk.filter(function (w) { return w.status === 'ready'; }).length;
      var runs = openRuns(), held = heldLots(), docs = docAlerts().length + S.lots_missing_coa.length;
      return kpis([['To make', String(mk.length), mk.length ? ready + ' with all the parts' : 'All at their minimum'], ['Runs in progress', String(runs.length), runs.length ? 'Not finished yet' : 'None open'],
        ['Waiting for release', String(held.length), held.length ? 'Lots on hold' : 'Nothing on hold'], ['Documents', String(docs), docs ? 'Need attention' : 'All in order'], ['Needs a check', String(nc.length), nc.length ? 'Listed below' : 'All confirmed']]) +
        '<div class="grid">' + homeMakeCard() + homeRunsCard() + homeStockCards() + homeDocCard() + homeBuyCard() + card('Needs a check','Loaded data you haven’t confirmed yet, and items with no recipe', nc.length ? '<ul class="feed">' + nc.slice(0, 14).map(function (n) { return '<li><time>' + esc(n[2]) + '</time><span>' + esc(n[1]) + '</span><span>' + btn('Open', 'open|' + n[0]) + '</span></li>'; }).join('') + '</ul>' + (nc.length > 14 ? '<p class="note">and ' + (nc.length - 14) + ' more</p>' : '') : '<div class="empty">Nothing to check.</div>', { half: 1 }) +
        card('Recent changes', 'From the change log, newest first', feedEvents(S.events.slice(0, 10)), { half: 1, tools: btn('All history', 'go|history') }) +
        card('Products', 'Recipe cost per pouch against your direct price. “Missing cost” means part of the recipe has no cost yet, so the real cost is higher.', tbl(['Product', 'Name', 'Sticks', 'Recipe', 'Cost', 'Direct price', 'Margin'], prods.map(function (p) {
          var r = activeRecipe(p.id), c = unitCost(p), pr = price(p.id, 'direct'), st = r ? linesOf(r.id).reduce(function (a, l) { var x = item(l.component_item_id); return a + (x && x.type === 'stick' ? Number(l.quantity) : 0); }, 0) : 0;
          var miss = (cost(p.id) || {}).missing_cost, m = c != null && pr ? ((pr - c) / pr * 100).toFixed(1) + '%' : '—';
          // When part of the cost is unknown (e.g. a toy with no filament data), the margin is an upper bound.
          return [p.code, p.name, st || '—', R(r ? pill('v' + r.version, 'ok') : pill('No recipe')), R(esc(money(c)) + (miss ? ' ' + pill('Missing cost') : '')), money(pr), miss && m !== '—' ? 'under ' + m : m];
        }), { empty: 'No products yet. Add them under Items.', open: function (i) { return 'item:' + prods[i].id; } })) + '</div>';
    } },
    { id: 'items', name: 'Items', title: 'Items', eyebrow: 'Catalog', sub: 'Everything POWCHEE buys, makes or sells, each with one code. Codes go on labels and never change; archive an item instead of deleting it.', view: function () {
      var t = ui.tab.items || 'product', show = ui.tab.itemsArch === 'archived' ? 'archived' : 'active';
      var list = S.items.filter(function (i) { return i.type === t && i.status === show; }).sort(function (a, b) { return a.code < b.code ? -1 : 1; });
      var cols = ['Code', 'Name', 'Unit', 'Minimum'].concat(MAKES[t] ? ['Recipe'] : ['Vendor']).concat(['Unit cost', '']);
      return '<div class="grid">' + card(TYPE_LABEL[t], show === 'archived' ? 'Archived' : list.length + ' active', tbl(cols, list.map(function (i) {
        var r = activeRecipe(i.id), v = S.vendor_items.find(function (x) { return x.item_id === i.id && x.status === 'active' && x.preferred; }) || S.vendor_items.find(function (x) { return x.item_id === i.id && x.status === 'active'; });
        return [i.code, i.name + (i.character ? '' : ''), i.uom, num(i.min_level), MAKES[t] ? R(r ? pill('v' + r.version, 'ok') : pill('No recipe')) : (v ? (by('vendors', v.vendor_id) || {}).name : '—'), money(unitCost(i), i.uom === 'g' ? 4 : 2), R(i.needs_check ? pill('Needs check') : '')];
      }), { empty: 'None yet.', open: function (i) { return 'item:' + list[i].id; }, dim: function (i) { return list[i].status === 'archived'; } }),
      { tools: tabs('items', Object.keys(TYPE_LABEL), Object.values(TYPE_LABEL)) + tabs('itemsArch', ['active', 'archived'], ['Active', 'Archived']) + btn('+ New ' + ONE[t], 'new|item|' + t, 'primary') }) + '</div>';
    } },
    { id: 'recipes', name: 'Recipes', title: 'Recipes', eyebrow: 'Catalog', sub: 'What each stick, toy and product is made of. Changing a recipe makes a new version; old versions stay exactly as they were, so past batches always point at what they used.', view: function () {
      var t = ui.tab.recipes || 'product', list = S.items.filter(function (i) { return i.type === t && i.status === 'active'; }).sort(function (a, b) { return a.code < b.code ? -1 : 1; });
      return '<div class="grid">' + card('Recipes · ' + TYPE_LABEL[t], 'Click a row to see or change its recipe', tbl(['Code', 'Name', 'Active version', 'Lines', 'Cost per ' + (t === 'stick' ? 'stick' : t === 'toy' ? 'toy' : 'pouch'), 'Draft'], list.map(function (i) {
        var r = activeRecipe(i.id), d = draftRecipe(i.id), c = cost(i.id);
        return [i.code, i.name, R(r ? pill('v' + r.version, 'ok') : pill('No recipe')), r ? linesOf(r.id).length : '—', R(money(c ? c.unit_cost : null, t === 'stick' ? 4 : 2) + (c && c.missing_cost ? ' ' + pill('Missing cost') : '')), R(d ? pill('v' + d.version + ' draft', 'warn') : '')];
      }), { empty: 'Add ' + TYPE_LABEL[t].toLowerCase() + ' under Items first.', open: function (i) { return 'recipe:' + list[i].id; } }), { tools: tabs('recipes', ['product', 'stick', 'toy'], ['Products', 'Sticks', 'Toys']) }) + '</div>';
    } },
    { id: 'locations', name: 'Warehouses and bins', title: 'Warehouses and bins', eyebrow: 'Catalog', sub: 'A warehouse is a place you keep stock, like your home basement; bins sit inside a warehouse. A bin’s code is what its QR label carries, so it can’t be changed once printed.', view: function () {
      var sites = S.locations.filter(function (l) { return l.kind === 'site'; }), rows = [];
      var byCode = function (a, b) { return a.code < b.code ? -1 : 1; };
      sites.sort(byCode).forEach(function (s) { rows.push(s); S.locations.filter(function (b) { return b.parent_id === s.id; }).sort(byCode).forEach(function (b) { rows.push(b); }); });
      return '<div class="grid">' + card('Warehouses and bins', sites.length + (sites.length === 1 ? ' warehouse · ' : ' warehouses · ') + (S.locations.length - sites.length) + ' bins', tbl(['Code', 'Name', 'Kind', 'In', 'Holds', 'Status'], rows.map(function (l) {
        var p = by('locations', l.parent_id); return [l.code, (l.kind === 'bin' ? '↳ ' : '') + l.name, l.kind === 'site' ? 'Warehouse' : 'Bin', p ? p.name : '—', l.purpose || '—', R(pill(cap(l.status)))];
      }), { empty: 'No locations yet.', open: function (i) { return 'location:' + rows[i].id; }, dim: function (i) { return rows[i].status === 'archived'; } }), { tools: btn('+ New warehouse', 'new|location|site') + btn('+ New bin', 'new|location|bin', 'primary', !sites.length) }) + '</div>';
    } },
    { id: 'vendors', name: 'Vendors', title: 'Vendors', eyebrow: 'Catalog', sub: 'Who you buy from, what they supply and at what cost. The preferred vendor’s cost is what recipes use.', view: function () {
      var list = S.vendors.slice().sort(function (a, b) { return a.name < b.name ? -1 : 1; });
      return '<div class="grid">' + card('Vendors', list.filter(function (v) { return v.status === 'active'; }).length + ' active', tbl(['Vendor', 'Supplies', 'Ordering', 'Paying', 'Lead time', 'Approved', ''], list.map(function (v) {
        var sup = S.vendor_items.filter(function (x) { return x.vendor_id === v.id && x.status === 'active'; });
        return [v.name, sup.length + ' item' + (sup.length === 1 ? '' : 's'), v.order_method === 'online' ? 'Online' : v.order_method === 'email' ? 'Emailed PO' : '—',
          v.pay_method === 'card' ? 'Card' : v.pay_method === 'invoice' ? 'Invoice' + (v.terms ? ' · ' + v.terms : '') : '—', v.lead_time_days != null ? v.lead_time_days + ' days' : '—', R(v.approved ? pill('Approved', 'ok') : pill('Not yet', 'warn')), R(v.needs_check ? pill('Needs check') : v.status === 'archived' ? pill('Archived') : '')];
      }), { empty: 'No vendors yet.', open: function (i) { return 'vendor:' + list[i].id; }, dim: function (i) { return list[i].status === 'archived'; } }), { tools: btn('+ New vendor', 'new|vendor|', 'primary') }) + '</div>';
    } },
    { id: 'customers', name: 'Customers and prices', title: 'Customers and prices', eyebrow: 'Catalog', sub: 'Each customer has a price tier. Prices are per pouch, one per tier. Shopify customers come in automatically in phase 5.', view: function () {
      var prods = S.items.filter(function (i) { return i.type === 'product' && i.status === 'active'; }).sort(function (a, b) { return a.code < b.code ? -1 : 1; });
      var list = S.customers.slice().sort(function (a, b) { return a.name < b.name ? -1 : 1; });
      return '<div class="grid">' + card('Price list', 'Per pouch. Type a price and press Enter or leave the box to save it.', tbl(['Product', 'Name'].concat(TIERS.map(cap)), prods.map(function (p) {
        return [p.code, p.name].concat(TIERS.map(function (t) { var v = price(p.id, t), pr = S.prices.find(function (x) { return x.item_id === p.id && x.tier === t; }); return R('<input class="field qty" inputmode="decimal" aria-label="' + esc(cap(t) + ' price for ' + p.code) + '" data-price="' + p.id + '|' + t + '" value="' + (v == null ? '' : v.toFixed(2)) + '" placeholder="—">' + (pr && pr.needs_check ? ' ' + pill('Check', 'warn') : '')); }));
      }), { empty: 'Add products under Items first.' })) +
      card('Customers', list.length + ' customers', tbl(['Customer', 'Channel', 'Price tier', 'Terms', 'Email'], list.map(function (c) { return [c.name, cap(c.channel), cap(c.price_tier), c.terms || '—', c.email || '—']; }), { empty: 'No customers yet. Wholesale and distributor customers go here.', open: function (i) { return 'customer:' + list[i].id; }, dim: function (i) { return list[i].status === 'archived'; } }), { tools: btn('+ New customer', 'new|customer|', 'primary') }) + '</div>';
    } },
    { id: 'history', name: 'History', title: 'History', eyebrow: 'Change log', sub: 'Every change to the catalog, with who made it, from where, and what it was before. This log can’t be edited or deleted.', view: function () {
      var t = ui.tab.history || 'all', list = S.events.filter(function (e) { return t === 'all' || e.table_name === t || (t === 'recipes' && e.table_name === 'recipe_lines'); });
      return '<div class="grid">' + card('Changes', 'Newest first · last 300', tbl(['When', 'Change', 'By', 'From'], list.slice(0, 150).map(function (e) { return [when(e.at), eventText(e), e.actor_email || 'System', e.cause]; }), { empty: 'No changes yet.', open: function (i) { var e = list[i]; return 'event:' + e.id; } }), { tools: tabs('history', ['all', 'items', 'recipes', 'locations', 'vendors', 'customers', 'prices'], ['All', 'Items', 'Recipes', 'Locations', 'Vendors', 'Customers', 'Prices']) }) + '</div>';
    } }
  ];
  function feedEvents(list) { return list.length ? '<ul class="feed">' + list.map(function (e) { return '<li><time>' + esc(when(e.at)) + '</time><span>' + esc(eventText(e)) + '<small>' + esc((e.actor_email || 'System') + ' · ' + e.cause) + '</small></span><span></span></li>'; }).join('') + '</ul>' : '<div class="empty">No changes yet.</div>'; }

  /* ---------------------------------------------------------------- drawers and forms */
  function field(f, v) {
    var id = 'f_' + f.k, val = v == null ? '' : v, lab = esc(f.label) + (f.req ? ' *' : '');
    if (f.type === 'check') return '<label class="ck"><input type="checkbox" name="' + f.k + '"' + (v ? ' checked' : '') + '> ' + esc(f.label) + '</label>';
    if (f.type === 'select') return '<label for="' + id + '">' + lab + '<select class="field" id="' + id + '" name="' + f.k + '"' + (f.off ? ' disabled' : '') + '>' + f.opts.map(function (o) { var ov = Array.isArray(o) ? o[0] : o, ol = Array.isArray(o) ? o[1] : cap(o); return '<option value="' + esc(ov) + '"' + (String(ov) === String(val) ? ' selected' : '') + '>' + esc(ol) + '</option>'; }).join('') + '</select></label>';
    if (f.type === 'textarea') return '<label for="' + id + '">' + lab + '<textarea class="field" id="' + id + '" name="' + f.k + '" rows="3">' + esc(val) + '</textarea></label>';
    return '<label for="' + id + '">' + lab + '<input class="field" id="' + id + '" name="' + f.k + '" ' + (f.type === 'number' ? 'inputmode="decimal" ' : '') + (f.off ? 'disabled ' : '') + (f.upper ? 'data-upper="1" autocapitalize="characters" ' : '') + 'value="' + esc(val) + '" placeholder="' + esc(f.ph || '') + '"' + (f.type === 'email' ? ' type="email"' : '') + '></label>';
  }
  function form(fields, v, act) { return '<form class="f" data-form="' + esc(act) + '">' + fields.map(function (f) { return field(f, v[f.k]); }).join('') + '<div class="acts"><button class="btn primary" type="submit">Save</button></div></form>'; }
  function readForm(el, fields) {
    var out = {}, miss = [];
    fields.forEach(function (f) {
      if (f.off) return;
      var inp = el.querySelector('[name="' + f.k + '"]'); if (!inp) return;
      var v = f.type === 'check' ? inp.checked : inp.value.trim();
      if (f.type === 'number') v = v === '' ? null : Number(v.replace(/[$,]/g, ''));
      else if (f.type !== 'check' && v === '') v = null;
      if (f.upper && v) v = v.toUpperCase();
      if (f.req && (v == null || v === '')) miss.push(f.label);
      if (f.type === 'number' && v != null && isNaN(v)) miss.push(f.label + ' (must be a number)');
      out[f.k] = v;
    });
    return { values: out, missing: miss };
  }
  function head(title, st, sub) { return '<button type="button" class="x" data-a="close" aria-label="Close">×</button><h3>' + esc(title) + ' ' + st + '</h3><p class="dsub">' + esc(sub || '') + '</p>'; }
  function historyOf(table, id) { var ev = S.events.filter(function (e) { return e.record_id === id && e.table_name === table; }); return '<h4>History</h4>' + (ev.length ? ev.slice(0, 8).map(function (e) { return '<div class="item"><div><b>' + esc(eventText(e)) + '</b><span class="m">' + esc(when(e.at) + ' · ' + (e.actor_email || 'System') + ' · ' + e.cause) + '</span></div><span></span></div>'; }).join('') : '<p class="dsub">No changes recorded yet.</p>'); }
  function archiveBtn(table, r) { return r.status === 'archived' ? btn('Restore', 'status|' + table + '|' + r.id + '|active') : btn('Archive', 'status|' + table + '|' + r.id + '|archived', 'danger'); }

  var F = {
    item: function (type, isNew) {
      return [{ k: 'code', label: 'Code', req: true, upper: true, off: !isNew, ph: 'e.g. RM-FIBER' }, { k: 'name', label: 'Name', req: true },
        { k: 'uom', label: 'Counted in', type: 'select', opts: UOMS[type].map(function (u) { return [u, UOM_LABEL[u]]; }), off: !isNew }]
        .concat(type === 'toy' ? [{ k: 'character', label: 'Character', req: true }] : [])
        .concat([{ k: 'min_level', label: 'Minimum level (' + (type === 'product' ? 'pouches' : UOMS[type][0] === 'g' ? 'grams' : UOMS[type][0] + 's') + ')', type: 'number' }])
        .concat(type === 'stick' || type === 'product' ? [{ k: 'shelf_life_days', label: 'Shelf life (days)', type: 'number' }] : [])
        .concat(isNew && type === 'packaging' ? [{ k: 'lot_tracked', label: 'Track by lot (for packaging that touches food)', type: 'check' }] : [])
        .concat([{ k: 'notes', label: 'Notes', type: 'textarea' }, { k: 'needs_check', label: 'Needs a check', type: 'check' }]);
    },
    location: function (kind, isNew) { var sites = S.locations.filter(function (l) { return l.kind === 'site' && l.status === 'active'; }); return [{ k: 'code', label: 'Code (goes on the QR label)', req: true, upper: true, off: !isNew, ph: kind === 'bin' ? 'e.g. BIN-ROXY' : 'e.g. HOME' }, { k: 'name', label: 'Name', req: true }].concat(kind === 'bin' ? [{ k: 'parent_id', label: 'Warehouse', type: 'select', opts: sites.map(function (s) { return [s.id, s.name]; }) }] : []).concat([{ k: 'purpose', label: 'Holds', ph: 'e.g. Ingredients, Finished goods, Toys' }]).concat(kind === 'site' ? [{ k: 'address', label: 'Address (the ship-to on purchase orders)', type: 'textarea' }] : []); },
    vendor: function () { return [{ k: 'name', label: 'Name', req: true },
      { k: 'order_method', label: 'How you order', type: 'select', opts: [['', 'Not set'], ['online', 'Online checkout (their website or Amazon)'], ['email', 'Emailed purchase order']] },
      { k: 'pay_method', label: 'How you pay', type: 'select', opts: [['', 'Not set'], ['card', 'Card at checkout (the receipt is the bill)'], ['invoice', 'Invoice with payment terms']] },
      { k: 'website', label: 'Website', ph: 'e.g. www.example.com' }, { k: 'email', label: 'Order email', type: 'email' },
      { k: 'contact_name', label: 'Contact' }, { k: 'phone', label: 'Phone' },
      { k: 'lead_time_days', label: 'Lead time (days from order to arrival)', type: 'number' }, { k: 'terms', label: 'Payment terms (invoice vendors)', ph: 'e.g. Net 30' }, { k: 'notes', label: 'Notes', type: 'textarea' }, { k: 'needs_check', label: 'Needs a check', type: 'check' },
      { k: 'approved', label: 'Approved supplier (food safety)', type: 'check' }, { k: 'approval_note', label: 'Approval note', ph: 'e.g. Questionnaire, COA and allergen statement on file' }]; },
    customer: function () { return [{ k: 'name', label: 'Name', req: true }, { k: 'channel', label: 'Channel', type: 'select', opts: ['wholesale', 'distributor', 'retail', 'shopify', 'amazon'] }, { k: 'price_tier', label: 'Price tier', type: 'select', opts: TIERS }, { k: 'email', label: 'Email', type: 'email' }, { k: 'terms', label: 'Payment terms', ph: 'e.g. Net 30' }, { k: 'notes', label: 'Notes', type: 'textarea' }]; }
  };

  var D = {
    item: function (id) {
      var isNew = id === 'new', it = isNew ? { type: ui.newRec.type, uom: UOMS[ui.newRec.type][0], min_level: 0 } : item(id); if (!it) return '';
      var h = head(isNew ? 'New ' + ONE[it.type] : it.code, isNew ? '' : pill(it.status === 'archived' ? 'Archived' : it.needs_check ? 'Needs check' : 'Active'), isNew ? '' : it.name + ' · ' + ONE[it.type]);
      h += form(F.item(it.type, isNew), it, 'item|' + (isNew ? 'new' : it.id));
      if (isNew) return h;
      if (MAKES[it.type]) { var r = activeRecipe(it.id), c = cost(it.id); h += '<h4>Recipe</h4><div class="item"><div><b>' + (r ? 'Version ' + r.version : 'No active recipe') + '</b><span class="m">' + (c ? 'Cost ' + money(c.unit_cost, it.type === 'stick' ? 4 : 2) + ' per ' + (it.type === 'product' ? 'pouch' : it.type) : '') + '</span></div>' + btn('Open recipe', 'open|recipe:' + it.id) + '</div>'; }
      else { h += '<h4>Bought from</h4>' + (S.vendor_items.filter(function (v) { return v.item_id === it.id && v.status === 'active'; }).map(function (v) { var vd = by('vendors', v.vendor_id); return '<div class="item"><div><b>' + esc(vd ? vd.name : '?') + (v.preferred ? ' · preferred' : '') + '</b><span class="m">' + money(v.unit_cost, it.uom === 'g' ? 4 : 2) + ' per ' + esc(it.uom) + (v.min_order_qty ? ' · minimum order ' + num(v.min_order_qty) : '') + '</span></div>' + btn('Open', 'open|vendor:' + v.vendor_id) + '</div>'; }).join('') || '<p class="dsub">No vendor yet. Add one under Vendors.</p>'); }
      h += '<h4>Stock keeping</h4><div class="item"><div><b>' + (it.lot_tracked ? 'Tracked by lot' : 'Counted per bin, without lots') + '</b><span class="m">' +
        esc(it.lot_tracked ? (FOOD[it.type] ? 'Always, for food.' : it.type === 'filament' ? 'Each spool is its own lot.' : it.type === 'toy' ? 'Each print job is its own lot.' : 'Each delivery is its own lot.')
          : 'Switch on to trace each delivery separately. Stock on hand goes into one starting lot.') + '</span></div>' + (it.lot_tracked ? '<span></span>' : btn('Track by lot', 'lotstart|' + it.id)) + '</div>';
      if (it.type === 'ingredient') h += '<h4>Allergens</h4><div class="item"><div><b>' + esc(it.allergens == null ? 'Not recorded yet' : allergenText(it.allergens)) + '</b><span class="m">From its allergen statement. Sticks and products made with it follow.</span></div>' + btn(it.allergens == null ? 'Record' : 'Change', 'open|allergens:' + it.id) + '</div>';
      else if (it.type === 'stick' || it.type === 'product') { var al = S.item_allergens.find(function (a) { return a.item_id === it.id; }); if (al) h += '<h4>Allergens</h4><div class="item"><div><b>Contains: ' + esc(allergenText(al.allergens)) + '</b><span class="m">' + esc(al.unknown.length ? 'Not complete: no allergens recorded yet for ' + al.unknown.join(', ') + '.' : 'From the ingredients in its active recipe.') + '</span></div><span></span></div>'; }
      if (['ingredient', 'packaging', 'filament'].indexOf(it.type) >= 0) h += '<h4>Documents</h4>' + docRows(activeDocs('item_id', it.id)) + '<div class="acts">' + btn('+ Add document', 'open|docnew:' + (it.type === 'ingredient' ? 'spec' : 'other') + '~item~' + it.id) + '</div>';
      if (it.type === 'product') {
        h += '<h4>Outside IDs</h4><form class="f" data-form="ext|' + it.id + '">' + field({ k: 'shopify', label: 'Shopify variant ID' }, ext(it.id, 'shopify')) + field({ k: 'quickbooks', label: 'QuickBooks item ID' }, ext(it.id, 'quickbooks')) + '<div class="acts"><button class="btn" type="submit">Save IDs</button></div></form>';
        h += '<h4>Pack sizes</h4>' + S.pack_sizes.filter(function (p) { return p.item_id === it.id && p.status === 'active'; }).map(function (p) { return '<div class="item"><div><b>' + esc(p.name) + '</b><span class="m">' + num(p.quantity) + ' pouches</span></div><span></span></div>'; }).join('') +
          '<form class="f" data-form="pack|' + it.id + '"><div class="row"><input class="field" name="name" placeholder="e.g. Shipper box" aria-label="Pack name" style="flex:1"><input class="field qty" name="quantity" inputmode="decimal" placeholder="Pouches" aria-label="Pouches per pack"><button class="btn" type="submit">Add</button></div></form>';
      }
      return h + historyOf('items', it.id) + '<div class="acts">' + archiveBtn('items', it) + '</div>';
    },
    recipe: function (itemId) {
      var it = item(itemId); if (!it) return '';
      var vers = S.recipes.filter(function (r) { return r.item_id === itemId; }).sort(function (a, b) { return b.version - a.version; });
      var act = activeRecipe(itemId), dr = draftRecipe(itemId), c = cost(itemId);
      var h = head(it.code + ' recipe', act ? pill('v' + act.version, 'ok') : pill('No recipe'), it.name + (c ? ' · ' + money(c.unit_cost, it.type === 'stick' ? 4 : 2) + ' per ' + (it.type === 'product' ? 'pouch' : it.type) : ''));
      var lineRows = function (r, edit) {
        return linesOf(r.id).map(function (l) {
          var u = uomOf(l), cc = l.component_any ? null : unitCost(item(l.component_item_id) || {});
          return '<div class="item"><div><b>' + esc(compLabel(l)) + '</b><span class="m">' + (edit ? '' : esc(num(l.quantity) + ' ' + u)) + (cc != null ? (edit ? '' : ' · ') + esc(money(cc * l.quantity, 4)) : '') + '</span></div><span class="row">' +
            (edit ? '<input class="field qty" inputmode="decimal" aria-label="Quantity for ' + esc(compLabel(l)) + '" data-line="' + l.id + '" value="' + esc(Number(l.quantity)) + '"> <span class="muted">' + esc(u) + '</span>' + btn('Remove', 'rmline|' + l.id, 'danger') : '') + '</span></div>';
        }).join('') || '<p class="dsub">No lines yet.</p>';
      };
      if (dr) {
        var allowed = S.items.filter(function (x) { return x.status === 'active' && MAKES[it.type].indexOf(x.type) >= 0 && x.id !== it.id; }).sort(function (a, b) { return a.code < b.code ? -1 : 1; });
        var anyOpts = it.type === 'product' ? [['any:toy', 'Any toy (assorted)']] : it.type === 'toy' ? [['any:filament', 'Any filament']] : [];
        h += '<h4>Draft version ' + dr.version + ' — being edited</h4>' + lineRows(dr, true) +
          '<form class="f" data-form="addline|' + dr.id + '"><div class="row"><select class="field" name="component" aria-label="Component" style="flex:1;min-width:180px">' + anyOpts.concat(allowed.map(function (x) { return [x.id, x.code + ' · ' + x.name]; })).map(function (o) { return '<option value="' + esc(o[0]) + '">' + esc(o[1]) + '</option>'; }).join('') + '</select><input class="field qty" name="quantity" inputmode="decimal" placeholder="Qty" aria-label="Quantity"><button class="btn" type="submit">Add line</button></div></form>' +
          '<form class="f" data-form="labor|' + dr.id + '" style="margin-top:10px"><div class="row"><label style="flex:1">Labor cost per ' + (it.type === 'product' ? 'pouch' : it.type) + '<input class="field" name="labor_cost" inputmode="decimal" value="' + esc(Number(dr.labor_cost)) + '"></label><label style="flex:1">Scrap allowance (%)<input class="field" name="scrap_pct" inputmode="decimal" aria-label="Scrap allowance percent" value="' + esc(Number(dr.scrap_pct || 0)) + '"></label><button class="btn" type="submit" style="align-self:end">Save</button></div><p class="dsub" style="margin:4px 0 0">Scrap raises the cost of each unit by that percentage, for material lost while making it. It doesn’t take more out of stock.</p></form>' +
          '<div class="acts">' + btn('Make version ' + dr.version + ' active', 'activate|' + dr.id, 'primary') + '</div>';
      }
      if (act) h += '<h4>Active version ' + act.version + (act.effective_from ? ' · since ' + act.effective_from : '') + (Number(act.labor_cost) ? ' · labor ' + money(act.labor_cost, 4) : '') + (Number(act.scrap_pct) ? ' · scrap ' + Number(act.scrap_pct) + '%' : '') + '</h4>' + lineRows(act, false);
      if (!dr) h += '<div class="acts">' + btn(act ? 'Change recipe (new version)' : 'Start recipe', 'newversion|' + itemId, 'primary') + '</div>';
      var old = vers.filter(function (r) { return r.status === 'retired'; });
      if (old.length) h += '<h4>Earlier versions</h4>' + old.map(function (r) { return '<div class="item"><div><b>Version ' + r.version + '</b><span class="m">' + linesOf(r.id).map(function (l) { return num(l.quantity) + ' ' + compLabel(l).split(' · ')[0]; }).join(', ') + '</span></div>' + pill('Retired') + '</div>'; }).join('');
      return h + historyOf('recipes', (act || dr || {}).id);
    },
    location: function (id) {
      var isNew = id === 'new', l = isNew ? { kind: ui.newRec.type, parent_id: (S.locations.find(function (x) { return x.kind === 'site' && x.status === 'active'; }) || {}).id } : by('locations', id); if (!l) return '';
      var h = head(isNew ? (l.kind === 'site' ? 'New warehouse' : 'New bin') : l.code, isNew ? '' : pill(cap(l.status)), isNew ? '' : l.name);
      if (!isNew) h += '<div class="pw-label" style="display:flex;gap:14px;align-items:center;margin-bottom:8px">' + qrSvg(l.code) + '<div><span style="display:block;font-weight:700;font-size:16px">' + esc(l.name) + '</span><span style="display:block;font-family:ui-monospace,Menlo,monospace">' + esc(l.code) + '</span></div></div>';
      h += form(F.location(l.kind, isNew), l, 'location|' + (isNew ? 'new' : l.id));
      if (isNew) return h;
      return h + historyOf('locations', l.id) + '<div class="acts">' + btn('Print label', 'print') + archiveBtn('locations', l) + '</div>';
    },
    vendor: function (id) {
      var isNew = id === 'new', v = isNew ? {} : by('vendors', id); if (!v) return '';
      var h = head(isNew ? 'New vendor' : v.name, isNew ? '' : pill(v.status === 'archived' ? 'Archived' : v.needs_check ? 'Needs check' : 'Active'), isNew ? '' : vendorWays(v));
      h += form(F.vendor(), v, 'vendor|' + (isNew ? 'new' : v.id));
      if (isNew) return h;
      var sup = S.vendor_items.filter(function (x) { return x.vendor_id === v.id; }), buyable = S.items.filter(function (i) { return i.status === 'active' && ['ingredient', 'packaging', 'filament'].indexOf(i.type) >= 0 && !sup.some(function (s) { return s.item_id === i.id; }); }).sort(function (a, b) { return a.code < b.code ? -1 : 1; });
      h += '<h4>Supplies</h4>' + (sup.map(function (s) { var i = item(s.item_id) || {}; return '<div class="item"><div><b>' + esc(i.code + ' · ' + i.name) + '</b><span class="m">per ' + esc(i.uom) + (s.min_order_qty ? ' · minimum ' + num(s.min_order_qty) : '') + (s.needs_check ? ' · needs check' : '') + (s.status === 'archived' ? ' · archived' : '') + '</span></div><span class="row"><input class="field qty" inputmode="decimal" aria-label="Cost of ' + esc(i.code) + '" data-vcost="' + s.id + '" value="' + esc(Number(s.unit_cost)) + '">' + (s.preferred ? pill('Preferred', 'ok') : btn('Make preferred', 'prefer|' + s.id)) + '</span></div>'; }).join('') || '<p class="dsub">Nothing yet.</p>') +
        (buyable.length ? '<form class="f" data-form="vitem|' + v.id + '"><div class="row"><select class="field" name="item_id" aria-label="Item" style="flex:1;min-width:160px">' + buyable.map(function (i) { return '<option value="' + i.id + '">' + esc(i.code + ' · ' + i.name) + '</option>'; }).join('') + '</select><input class="field qty" name="unit_cost" inputmode="decimal" placeholder="Unit cost" aria-label="Unit cost"><input class="field qty" name="min_order_qty" inputmode="decimal" placeholder="Min order" aria-label="Minimum order"><button class="btn" type="submit">Add</button></div><p class="dsub" style="margin:4px 0 0">Cost is per the item’s unit: per gram for ingredients and filament, per piece for packaging.</p></form>' : '');
      h += '<h4>Approval</h4><p class="dsub">' + esc(v.approved ? 'Approved' + (v.approved_on ? ' on ' + v.approved_on : '') + (v.approval_note ? ': ' + v.approval_note : '.') : 'Not approved yet. Tick “Approved supplier” above once their documents are on file.') + '</p>' +
        '<h4>Purchase orders</h4>' + (S.purchase_orders.filter(function (o) { return o.vendor_id === v.id; }).slice(0, 6).map(function (o) { return '<div class="item"><div><b>' + esc(o.code) + '</b><span class="m">' + esc(money(poTotal(o.id)) + (o.expected_on ? ' · expected ' + o.expected_on : '')) + '</span></div><span class="row">' + poPill(o) + btn('Open', 'open|po:' + o.id) + '</span></div>'; }).join('') || '<p class="dsub">None yet.</p>') +
        (v.status === 'active' && !placeholderVendor(v) ? '<div class="acts">' + btn('+ New order', 'open|ponew:' + v.id) + '</div>' : '') +
        '<h4>Documents</h4>' + docRows(activeDocs('vendor_id', v.id)) + '<div class="acts">' + btn('+ Add document', 'open|docnew:other~vendor~' + v.id) + '</div>' +
        '<h4>Buying rules</h4><p class="dsub">Used for landed prices on Price watch. Bulk discounts as packs:percent, for example 4:10, 7:17, 10:20.</p><form class="f" data-form="vrules|' + esc(v.id) + '">' +
        lab('Bulk discounts', '<input class="field" name="tiers" value="' + esc((v.bulk_tiers || []).map(function (t) { return t.min_qty + ':' + Number(t.pct_off); }).join(', ')) + '" placeholder="none">') +
        '<div class="row"><label style="flex:1">Shipping per order<input class="field" name="ship_fee" aria-label="Shipping per order" inputmode="decimal" value="' + esc(v.ship_fee != null ? Number(v.ship_fee) : '') + '" placeholder="not known"></label>' +
        '<label style="flex:1">Free shipping from (order total)<input class="field" name="free_ship_over" aria-label="Free shipping from" inputmode="decimal" value="' + esc(v.free_ship_over != null ? Number(v.free_ship_over) : '') + '" placeholder="never"></label></div>' +
        '<label class="ck"><input type="checkbox" name="promo_stacks"' + (v.promo_stacks ? ' checked' : '') + '> A promo code adds on top of the bulk discount</label>' +
        lab('Deal page (read weekly for sales and codes)', '<input class="field" name="deal_url" value="' + esc(v.deal_url || '') + '" placeholder="https://…">') +
        '<div class="acts"><button class="btn" type="submit">Save buying rules</button></div></form>';
      return h + historyOf('vendors', v.id) + '<div class="acts">' + archiveBtn('vendors', v) + '</div>';
    },
    customer: function (id) {
      var isNew = id === 'new', c = isNew ? { channel: 'wholesale', price_tier: 'wholesale' } : by('customers', id); if (!c) return '';
      return head(isNew ? 'New customer' : c.name, isNew ? '' : pill(cap(c.status)), isNew ? '' : cap(c.channel) + ' · ' + cap(c.price_tier) + ' prices') + form(F.customer(), c, 'customer|' + (isNew ? 'new' : c.id)) + (isNew ? '' : historyOf('customers', c.id) + '<div class="acts">' + archiveBtn('customers', c) + '</div>');
    },
    event: function (id) {
      var e = S.events.find(function (x) { return String(x.id) === id; }); if (!e) return '';
      var rows = (e.changed && e.changed.length ? e.changed : Object.keys(e.after || e.before || {}).filter(function (k) { return ['id', 'created_at', 'updated_at', 'created_by', 'updated_by'].indexOf(k) < 0; }));
      return head(eventText(e), '', when(e.at) + ' · ' + (e.actor_email || 'System') + ' · ' + e.cause) + '<h4>Details</h4>' + rows.map(function (k) { var b = e.before ? e.before[k] : undefined, a = e.after ? e.after[k] : undefined; return '<div class="item"><div><b>' + esc(k.replace(/_/g, ' ')) + '</b><span class="m">' + (e.action === 'insert' ? esc(JSON.stringify(a)) : esc(JSON.stringify(b)) + ' → ' + esc(JSON.stringify(a))) + '</span></div><span></span></div>'; }).join('');
    }
  };

  /* ---------------------------------------------------------------- actions */
  var CAUSE = 'Catalog screen';
  var A = {
    go: function (p) { ui.page = p; ui.drawer = null; document.body.classList.remove('nav'); if (location.hash.slice(1) !== p) history.replaceState(null, '', '#' + p); render(); $('main') && ($('main').scrollTop = 0); },
    tab: function (k, v) { ui.tab[k] = v; render(); },
    open: function (k) { ui.drawer = k; render(); },
    close: function () { ui.drawer = null; render(); },
    new: function (kind, type) { ui.newRec = { type: type }; ui.drawer = kind + ':new'; render(); var f = $('#drawer input:not([disabled])'); if (f) f.focus(); },
    status: async function (table, id, st) { if (await write(sb.from(table).update({ status: st }).eq('id', id), CAUSE, [table])) toast(st === 'archived' ? 'Archived.' : 'Restored.'); },
    newversion: async function (itemId) { if (await rpc('new_recipe_version', { p_item_id: itemId }, ['recipes', 'recipe_lines'])) toast('Draft started. Change it, then make it active.'); },
    activate: async function (rid) { if (await rpc('activate_recipe', { p_recipe_id: rid }, ['recipes', 'costs'])) toast('New recipe version is active.'); },
    rmline: async function (id) { await write(sb.from('recipe_lines').delete().eq('id', id), CAUSE, ['recipe_lines', 'costs']); },
    prefer: async function (id) {
      var s = by('vendor_items', id), others = S.vendor_items.filter(function (x) { return x.item_id === s.item_id && x.preferred && x.id !== id; });
      for (var i = 0; i < others.length; i++) await write(sb.from('vendor_items').update({ preferred: false }).eq('id', others[i].id), CAUSE);
      await write(sb.from('vendor_items').update({ preferred: true }).eq('id', id), CAUSE, ['vendor_items', 'costs']);
    },
    print: function () { window.print(); },
    signout: async function () {
      if (outbox().some(function (a) { return !a.failed; })) return toast('Some stock changes haven’t been sent yet. Get a signal and open Stock activity first.', true);
      localStorage.removeItem(KEY + 'cache'); localStorage.removeItem(KEY + 'role'); await sb.auth.signOut();
    },
    menu: function () { document.body.classList.toggle('nav'); }
  };

  /* Form submissions */
  var SUBMIT = {
    item: async function (el, id) {
      var type = id === 'new' ? ui.newRec.type : item(id).type, r = readForm(el, F.item(type, id === 'new'));
      if (r.missing.length) return toast('Please fill in: ' + r.missing.join(', '), true);
      var v = r.values; if (id === 'new') { v.type = type; var res = await write(sb.from('items').insert(v).select().single(), CAUSE, ['items']); if (res) { toast(v.code + ' added.'); ui.drawer = 'item:' + res.id; } }
      else if (await write(sb.from('items').update(v).eq('id', id), CAUSE, ['items'])) toast('Saved.');
    },
    location: async function (el, id) {
      var kind = id === 'new' ? ui.newRec.type : by('locations', id).kind, r = readForm(el, F.location(kind, id === 'new'));
      if (r.missing.length) return toast('Please fill in: ' + r.missing.join(', '), true);
      var v = r.values; if (id === 'new') { v.kind = kind; var res = await write(sb.from('locations').insert(v).select().single(), CAUSE, ['locations']); if (res) { toast(v.code + ' added.'); ui.drawer = 'location:' + res.id; } }
      else if (await write(sb.from('locations').update(v).eq('id', id), CAUSE, ['locations'])) toast('Saved.');
    },
    vendor: async function (el, id) {
      var r = readForm(el, F.vendor()); if (r.missing.length) return toast('Please fill in: ' + r.missing.join(', '), true);
      if (r.values.lead_time_days != null && (r.values.lead_time_days < 0 || r.values.lead_time_days > 365)) return toast('Enter a lead time from 0 to 365 days.', true);
      if (r.values.pay_method === 'card') r.values.terms = null;
      // The approval date is the day the box is ticked; unticking clears it.
      var was = id === 'new' ? {} : by('vendors', id) || {};
      r.values.approved_on = r.values.approved ? (was.approved ? was.approved_on : localDate()) : null;
      if (id === 'new') { var res = await write(sb.from('vendors').insert(r.values).select().single(), CAUSE, ['vendors']); if (res) { toast(r.values.name + ' added.'); ui.drawer = 'vendor:' + res.id; } }
      else if (await write(sb.from('vendors').update(r.values).eq('id', id), CAUSE, ['vendors'])) toast('Saved.');
    },
    vrules: async function (el, id) {
      var tiers = [], bad = false;
      val(el, 'tiers').split(/[,;\s]+/).filter(Boolean).forEach(function (t) {
        var m = t.match(/^(\d+)\+?:(\d+(?:\.\d+)?)%?$/); if (!m) { bad = true; return; }
        tiers.push({ min_qty: Number(m[1]), pct_off: Number(m[2]) });
      });
      if (bad || tiers.some(function (t) { return t.min_qty < 2 || !(t.pct_off > 0 && t.pct_off < 100); })) return toast('Write bulk discounts as packs:percent, for example 4:10, 7:17, 10:20 (2 or more packs, under 100%).', true);
      var fee = numVal(el, 'ship_fee'), over = numVal(el, 'free_ship_over'), url = val(el, 'deal_url');
      if ((fee != null && (isNaN(fee) || fee < 0)) || (over != null && (isNaN(over) || over < 0))) return toast('Shipping amounts must be zero or more.', true);
      if (url && !/^https:\/\//.test(url)) return toast('The deal page must start with https://', true);
      if (await write(sb.from('vendors').update({ bulk_tiers: tiers, ship_fee: fee, free_ship_over: over, promo_stacks: !!val(el, 'promo_stacks'), deal_url: url || null }).eq('id', id), 'Price watch', ['vendors', 'price_landed'])) toast('Buying rules saved. Landed prices are updated.');
    },
    customer: async function (el, id) {
      var r = readForm(el, F.customer()); if (r.missing.length) return toast('Please fill in: ' + r.missing.join(', '), true);
      if (id === 'new') { var res = await write(sb.from('customers').insert(r.values).select().single(), CAUSE, ['customers']); if (res) { toast(r.values.name + ' added.'); ui.drawer = 'customer:' + res.id; } }
      else if (await write(sb.from('customers').update(r.values).eq('id', id), CAUSE, ['customers'])) toast('Saved.');
    },
    ext: async function (el, itemId) {
      for (var sys of ['shopify', 'quickbooks']) {
        var val = el.querySelector('[name="' + sys + '"]').value.trim(), cur = S.external_ids.find(function (x) { return x.item_id === itemId && x.system === sys; });
        if (val && cur && cur.external_id !== val) await write(sb.from('external_ids').update({ external_id: val }).eq('id', cur.id), CAUSE);
        else if (val && !cur) await write(sb.from('external_ids').insert({ item_id: itemId, system: sys, external_id: val }), CAUSE);
        else if (!val && cur) toast('Outside IDs can be changed but not removed.', true);
      }
      queue(['external_ids']); toast('IDs saved.');
    },
    pack: async function (el, itemId) {
      var name = el.querySelector('[name=name]').value.trim(), q = Number(el.querySelector('[name=quantity]').value);
      if (!name || !q) return toast('Give the pack a name and a number of pouches.', true);
      if (await write(sb.from('pack_sizes').insert({ item_id: itemId, name: name, quantity: q }), CAUSE, ['pack_sizes'])) toast('Pack size added.');
    },
    addline: async function (el, rid) {
      var comp = el.querySelector('[name=component]').value, q = Number(el.querySelector('[name=quantity]').value);
      if (!q || q <= 0) return toast('Enter a quantity above zero.', true);
      var nextNo = linesOf(rid).reduce(function (m, l) { return Math.max(m, l.line_no); }, 0) + 1;
      var row = { recipe_id: rid, line_no: nextNo, quantity: q };
      if (comp.indexOf('any:') === 0) row.component_any = comp.slice(4); else row.component_item_id = comp;
      await write(sb.from('recipe_lines').insert(row), CAUSE, ['recipe_lines', 'costs']);
    },
    labor: async function (el, rid) {
      var v = Number(el.querySelector('[name=labor_cost]').value); if (isNaN(v) || v < 0) return toast('Labor cost must be zero or more.', true);
      var sc = Number(el.querySelector('[name=scrap_pct]').value || 0); if (isNaN(sc) || sc < 0 || sc > 50) return toast('Scrap allowance must be between 0 and 50%.', true);
      if (await write(sb.from('recipes').update({ labor_cost: v, scrap_pct: sc }).eq('id', rid), CAUSE, ['recipes', 'costs'])) toast('Saved.');
    },
    vitem: async function (el, vid) {
      var iid = el.querySelector('[name=item_id]').value, c = Number(el.querySelector('[name=unit_cost]').value), m = el.querySelector('[name=min_order_qty]').value;
      if (el.querySelector('[name=unit_cost]').value === '' || isNaN(c) || c < 0) return toast('Enter the unit cost.', true);
      var first = !S.vendor_items.some(function (x) { return x.item_id === iid && x.status === 'active'; });
      await write(sb.from('vendor_items').insert({ vendor_id: vid, item_id: iid, unit_cost: c, min_order_qty: m ? Number(m) : null, preferred: first }), CAUSE, ['vendor_items', 'costs']);
    }
  };

  /* Inline edits that save when you leave the box or press Enter. Saves run one at a time, and
     buttons and forms wait for them, so "type a number, then click Make active" always saves the
     number first. */
  var saving = Promise.resolve();
  function inline(el) { saving = saving.then(function () { return inlineSave(el); }).catch(function () {}); return saving; }
  async function inlineSave(el) {
    var raw = el.value.trim().replace(/[$,]/g, ''), v = raw === '' ? null : Number(raw);
    if (v != null && (isNaN(v) || v < 0)) { toast('That isn’t a valid number.', true); return; }
    if (el.dataset.price) {
      var p = el.dataset.price.split('|'), cur = S.prices.find(function (x) { return x.item_id === p[0] && x.tier === p[1]; });
      if (v == null) { if (cur) toast('Prices can be changed but not removed.', true); return; }
      if (cur && Number(cur.price) === v && !cur.needs_check) return;
      var ok = cur ? await write(sb.from('prices').update({ price: v, needs_check: false }).eq('id', cur.id), 'Price list', ['prices'])
                   : await write(sb.from('prices').insert({ item_id: p[0], tier: p[1], price: v }), 'Price list', ['prices']);
      if (ok) toast(cap(p[1]) + ' price saved.');
    } else if (el.dataset.line) {
      var l = by('recipe_lines', el.dataset.line); if (!l || v == null || v <= 0 || Number(l.quantity) === v) return;
      await write(sb.from('recipe_lines').update({ quantity: v }).eq('id', l.id), CAUSE, ['recipe_lines', 'costs']);
    } else if (el.dataset.vcost) {
      var s = by('vendor_items', el.dataset.vcost); if (!s || v == null || (Number(s.unit_cost) === v && !s.needs_check)) return;
      if (await write(sb.from('vendor_items').update({ unit_cost: v, needs_check: false }).eq('id', s.id), CAUSE, ['vendor_items', 'costs'])) toast('Cost saved.');
    }
  }

  /* ================================================================ STOCK (phase 2)
   * Every stock change is a database action (receive_stock, move_stock, adjust_stock,
   * count_location, assemble). Each call carries an action ID made here, so a call that
   * is sent twice (for example after the phone loses signal) is only recorded once.
   * With no signal, actions wait in this device's outbox and are sent when it is back.
   */
  var KEY = 'powchee-os:' + C.url + ':';
  var FOOD = { ingredient: 1, stick: 1, product: 1 };   // always tracked by lot
  function usesLots(i) { return !!(i && i.lot_tracked); }
  var REASONS = [['damaged', 'Damaged'], ['expired', 'Expired'], ['found', 'Found'], ['lost', 'Lost'], ['sample', 'Sample given away'], ['other', 'Other (add a note)']];
  var extra = {};                       // stock details fetched when a panel opens (lot and action history)
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function localDate() { var d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function newId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function qtyText(q, u) {
    q = Number(q); var n = num(q);
    if (u === 'g') return n + ' g';
    if (u === 'each') return n + (q === 1 ? ' pc' : ' pcs');
    if (u === 'pouch') return n + (q === 1 ? ' pouch' : ' pouches');
    return n + ' ' + (q === 1 ? u : u + 's');
  }
  function isNetwork(err) { var m = String((err && (err.message || err)) || ''); return /Failed to fetch|Load failed|NetworkError|network|fetch failed|ERR_INTERNET/i.test(m) || (err && err.status === 0); }
  function causeName() { return (window.innerWidth < 700 ? 'Phone' : 'Stock screen'); }
  function loc(id) { return by('locations', id); }
  function lot(id) { return by('lots', id); }
  function activeLocations() { return S.locations.filter(function (l) { return l.status === 'active'; }).sort(function (a, b) { return a.kind === b.kind ? (a.code < b.code ? -1 : 1) : (a.kind === 'bin' ? -1 : 1); }); }
  function linesAt(locId) { return S.stock_on_hand.filter(function (s) { return s.location_id === locId && Number(s.qty) > 0; }); }
  function linesOfItem(itemId) { return S.stock_on_hand.filter(function (s) { return s.item_id === itemId && Number(s.qty) > 0; }); }
  function stockRow(itemId) { return S.stock_by_item.find(function (r) { return r.item_id === itemId; }); }
  function daysTo(d) { return d ? Math.round((new Date(d + 'T12:00:00') - new Date()) / 864e5) : null; }
  function expiryText(d) { if (!d) return '—'; var n = daysTo(d); return d + (n < 0 ? ' (expired)' : n <= 60 ? ' (' + n + ' days)' : ''); }
  function lineLabel(s) { var i = item(s.item_id) || {}, l = s.lot_id ? lot(s.lot_id) : null; return i.code + (l ? ' · lot ' + l.code : ''); }

  /* ---------------- offline cache: what the last load saw, so scanning and screens work with no signal */
  var CACHED = ['items', 'locations', 'lots', 'recipes', 'recipe_lines', 'stock_on_hand', 'stock_by_item', 'stock_actions', 'costs', 'vendor_items', 'machines', 'runs', 'plates', 'item_checks', 'lot_checks'];
  var cacheTimer = null;
  function saveCache() {
    clearTimeout(cacheTimer);
    cacheTimer = setTimeout(function () {
      try { var o = {}; CACHED.forEach(function (t) { o[t] = S[t]; }); localStorage.setItem(KEY + 'cache', JSON.stringify(o)); } catch (e) { /* storage full: skip */ }
    }, 1000);
  }
  function loadCache() {
    try { var o = JSON.parse(localStorage.getItem(KEY + 'cache') || 'null'); if (!o) return false; CACHED.forEach(function (t) { if (o[t]) S[t] = o[t]; }); ui.loaded = true; return true; } catch (e) { return false; }
  }

  /* ---------------- outbox */
  function outbox() { try { return JSON.parse(localStorage.getItem(KEY + 'outbox') || '[]'); } catch (e) { return []; } }
  function setOutbox(a) { localStorage.setItem(KEY + 'outbox', JSON.stringify(a)); renderTop(); }
  var sending = false;
  async function sendOutbox() {
    if (sending || !ui.role) return;
    var box = outbox(); if (!box.length) return;
    sending = true;
    try {
      for (var i = 0; i < box.length; i++) {
        var a = box[i]; if (a.failed) continue;
        var res; try { res = await sb.rpc(a.fn, a.args).setHeader('x-cause', a.cause + ' (sent after being offline)'); } catch (e) { res = { error: e }; }
        if (res.error && isNetwork(res.error)) break;                 // still offline: try again later
        if (res.error) { a.failed = res.error.message; toast('Couldn’t record “' + a.summary + '”: ' + res.error.message, true); }
        else a.done = true;
      }
      setOutbox(outbox().filter(function (x) { return !box.some(function (b) { return b.args.p_action === x.args.p_action && b.done; }); })
        .map(function (x) { var b = box.find(function (y) { return y.args.p_action === x.args.p_action; }); return b && b.failed ? b : x; }));
      if (box.some(function (b) { return b.done; })) { toast('Sent what was waiting.'); queue(['stock_on_hand', 'stock_by_item', 'stock_actions', 'lots']); }
    } finally { sending = false; }
  }
  setInterval(function () { if (outbox().some(function (a) { return !a.failed; })) sendOutbox(); }, 30000);

  /* One stock action. Returns the database's answer, {queued: true} if it waits in the outbox, or null on a refusal. */
  async function stockAction(fn, args, summary) {
    args.p_action = args.p_action || newId();
    var entry = { fn: fn, args: args, summary: summary, cause: causeName(), at: new Date().toISOString() };
    var res;
    if (navigator.onLine === false) res = { error: { message: 'offline', status: 0 } };
    else { try { res = await sb.rpc(fn, args).setHeader('x-cause', entry.cause); } catch (e) { res = { error: e }; } }
    if (res.error && isNetwork(res.error)) {
      setOutbox(outbox().concat([entry]));
      toast('No signal. Saved on this device; it will be sent when you are back online.');
      return { queued: true };
    }
    if (res.error) { toast(res.error.message, true); return null; }
    queue(['stock_on_hand', 'stock_by_item', 'stock_actions', 'lots', 'runs', 'batch_results']);
    return res.data || {};
  }

  function fetchOnce(key, q) {
    if (extra[key] !== undefined) return extra[key];
    extra[key] = null;
    q.then(function (res) { extra[key] = res.error ? [] : res.data; render(); });
    return null;
  }

  /* ---------------- form pieces */
  function opt(v, label, sel) { return '<option value="' + esc(v) + '"' + (sel ? ' selected' : '') + '>' + esc(label) + '</option>'; }
  function itemOptions(sel, filter) {
    var list = S.items.filter(function (i) { return i.status === 'active' && (!filter || filter(i)); }).sort(function (a, b) { return a.type === b.type ? (a.code < b.code ? -1 : 1) : (a.type < b.type ? -1 : 1); });
    return list.map(function (i) { return opt(i.id, i.code + ' · ' + i.name, i.id === sel); }).join('');
  }
  function locOptions(sel, except) { return activeLocations().filter(function (l) { return l.id !== except; }).map(function (l) { return opt(l.id, l.code + ' · ' + l.name, l.id === sel); }).join(''); }
  function lab(t, inner) { return '<label>' + esc(t) + inner.replace(/<(input|select|textarea)/, '<$1 aria-label="' + esc(t) + '"') + '</label>'; }
  function submitRow(t) { return '<div class="acts"><button class="btn primary" type="submit">' + esc(t) + '</button>' + btn('Cancel', 'close') + '</div>'; }
  function val(el, n) { var x = el.querySelector('[name="' + n + '"]'); return x ? (x.type === 'checkbox' ? x.checked : x.value.trim()) : ''; }
  function numVal(el, n) { var v = val(el, n).replace(/[$,]/g, ''); return v === '' ? null : Number(v); }

  /* ---------------- pages */
  var STOCK_PAGES = [
    { id: 'stock', grp: 'Stock', name: 'Stock', title: 'Stock', eyebrow: 'Inventory', sub: 'What you have, where it is and what it is worth. Every number comes from the stock movements below it; to change one, receive, move, adjust or count.', view: function () {
      var t = ui.tab.stock || 'all', rows = S.stock_by_item.filter(function (r) { return t === 'all' ? Number(r.on_hand) !== 0 || Number(r.min_level) > 0 : r.type === t; })
        .sort(function (a, b) { return a.code < b.code ? -1 : 1; });
      var total = S.stock_by_item.reduce(function (a, r) { return a + Number(r.value); }, 0);
      var below = S.stock_by_item.filter(function (r) { return r.below_min && Number(r.min_level) > 0; });
      var soon = S.lots.filter(function (l) { var n = daysTo(l.expires_on); return n != null && n <= 60 && linesOfLot(l.id).length; });
      var held = S.lots.filter(function (l) { return l.status === 'hold' && linesOfLot(l.id).length; });
      return kpis([['Inventory value', money(total), 'At cost'], ['Below minimum', String(below.length), below.length ? 'Listed on Home' : 'All above minimum'], ['Expiring in 60 days', String(soon.length), 'Lots with stock'], ['On hold', String(held.length), 'Lots not available']]) +
        '<div class="grid">' + card('Stock by item', t === 'all' ? 'Items with stock or a minimum level' : TYPE_LABEL[t], tbl(['Code', 'Name', 'On hand', 'Available', 'Value', 'Next expiry', ''], rows.map(function (r) {
          var it = item(r.item_id) || {}, n = daysTo(r.next_expiry);
          return [r.code, it.name || '', qtyText(r.on_hand, r.uom), qtyText(r.available, r.uom), money(r.value), r.next_expiry ? expiryText(r.next_expiry) : '—',
            R((r.below_min && Number(r.min_level) > 0 ? pill('Below minimum', 'warn') + ' ' : '') + (Number(r.on_hold) > 0 ? pill('Some on hold', 'warn') + ' ' : '') + (n != null && n <= 60 ? pill(n < 0 ? 'Expired' : 'Expiring', n < 0 ? 'bad' : 'warn') : ''))];
        }), { empty: 'No stock yet. Receive a delivery or enter starting stock.', open: function (i) { return 'stockitem:' + rows[i].item_id; } }),
        { tools: tabs('stock', ['all'].concat(Object.keys(TYPE_LABEL)), ['All'].concat(Object.values(TYPE_LABEL))) + btn('Count a bin', 'open|count:') + btn('Assemble', 'open|assemble:') + btn('+ Receive', 'open|receive:', 'primary') }) + '</div>';
    } },
    { id: 'activity', grp: 'Stock', name: 'Stock activity', title: 'Stock activity', eyebrow: 'Inventory', sub: 'Every receipt, move, adjustment, count and assembly, newest first. These records can’t be edited or deleted; a mistake is fixed with a new adjustment.', view: function () {
      var t = ui.tab.activity || 'all', list = S.stock_actions.filter(function (a) { return t === 'all' || a.kind === t || (t === 'produce' && (a.kind === 'assemble' || a.kind === 'undo')); });
      var box = outbox();
      return '<div class="grid">' + (box.length ? card('Waiting on this device', box.filter(function (a) { return !a.failed; }).length + ' waiting to send · ' + box.filter(function (a) { return a.failed; }).length + ' refused', '<ul class="feed">' + box.map(function (a) {
        return '<li><time>' + esc(when(a.at)) + '</time><span>' + esc(a.summary) + (a.failed ? '<small>Refused: ' + esc(a.failed) + '</small>' : '<small>Waiting for signal</small>') + '</span><span>' + (a.failed ? btn('Discard', 'discard|' + a.args.p_action, 'danger') : '') + '</span></li>';
      }).join('') + '</ul>', { tools: btn('Send now', 'sendnow') }) : '') +
        card('Activity', 'Last 300 actions', tbl(['When', 'What', 'Reason', 'By', 'From'], list.map(function (a) { return [when(a.at), a.summary, a.reason ? cap(a.reason) : '—', a.actor_email || '—', a.cause]; }),
          { empty: 'Nothing yet.', open: function (i) { return 'action:' + list[i].id; } }),
          { tools: tabs('activity', ['all', 'receive', 'opening', 'move', 'adjust', 'count', 'produce', 'revalue'], ['All', 'Received', 'Starting stock', 'Moves', 'Adjustments', 'Counts', 'Made', 'Cost fixes']) }) + '</div>';
    } }
  ];
  function linesOfLot(lotId) { return S.stock_on_hand.filter(function (s) { return s.lot_id === lotId && Number(s.qty) > 0; }); }
  function outboxChips() {
    var b = outbox(), w = b.filter(function (a) { return !a.failed; }).length, f = b.length - w;
    return (w ? '<button type="button" class="chip off" data-a="go|activity">' + w + ' waiting to send</button>' : '') +
      (f ? '<button type="button" class="chip off" data-a="go|activity">' + f + ' refused</button>' : '');
  }
  function homeStockCards() {
    // Sticks, toys and products below minimum are under What to make; this card is for what you buy.
    var below = S.stock_by_item.filter(function (r) { return r.below_min && Number(r.min_level) > 0 && !MAKES[r.type]; });
    var soon = S.lots.filter(function (l) { var n = daysTo(l.expires_on); return n != null && n <= 60 && linesOfLot(l.id).length; }).sort(function (a, b) { return a.expires_on < b.expires_on ? -1 : 1; });
    var held = heldLots();
    return card('Waiting for release', 'Lots on hold. They can’t be used or packed until they are released.', held.length ? '<ul class="feed">' + held.slice(0, 10).map(function (l) { var i = item(l.item_id) || {}, st = checkState(l.id); return '<li><time>' + esc(l.code) + '</time><span>' + esc(i.code + ' · ' + (st.ready ? 'ready to release' : st.text)) + '</span><span>' + btn('Open', 'open|lot:' + l.id) + '</span></li>'; }).join('') + '</ul>' + (held.length > 10 ? '<p class="note">and ' + (held.length - 10) + ' more</p>' : '') : '<div class="empty">Nothing on hold.</div>', { half: 1, tools: btn('Lot checks', 'go|quality') }) +
      card('Below minimum', 'Ingredients, packaging and filament with less on hand than their minimum', below.length ? '<ul class="feed">' + below.map(function (r) { return '<li><time>' + esc(qtyText(r.on_hand, r.uom)) + '</time><span>' + esc(r.code + ' · minimum ' + qtyText(r.min_level, r.uom)) + '</span><span>' + btn('Open', 'open|stockitem:' + r.item_id) + '</span></li>'; }).join('') + '</ul>' : '<div class="empty">Nothing below its minimum.</div>', { half: 1 }) +
      card('Expiring in 60 days', 'Lots with stock, soonest first', soon.length ? '<ul class="feed">' + soon.slice(0, 10).map(function (l) { var i = item(l.item_id) || {}; return '<li><time>' + esc(l.expires_on) + '</time><span>' + esc(i.code + ' · lot ' + l.code) + '</span><span>' + btn('Open', 'open|lot:' + l.id) + '</span></li>'; }).join('') + '</ul>' : '<div class="empty">Nothing expiring soon.</div>', { half: 1, tools: btn('Stock', 'go|stock') });
  }
  // Filament that is a good buy right now: well under its own 30-day average, or a deal is on.
  function homeBuyCard() {
    var buys = buyNow(), n = orderSize(); if (!buys.length) return '';
    return card('Good time to buy', 'Landed price per spool in an order of ' + n, '<ul class="feed">' + buys.slice(0, 8).map(function (x) {
      var st = stockRow(x.g.item.id), low = st && Number(st.min_level) > 0 && st.below_min;
      return '<li><time>' + esc(landedText(x.b, n)) + '</time><span>' + esc(x.g.item.code + ' · ' + vendorName(x.b) + ' · ' + priceVerdict(x.b)[0] + (vsAvg(x.b) ? ' · ' + vsAvg(x.b) : '') + (low ? ' · below minimum' : '')) + '</span><span>' + btn('Open', 'open|prices:' + x.g.item.id) + '</span></li>';
    }).join('') + '</ul>', { half: 1, tools: btn('Price watch', 'go|prices') });
  }
  // Documents expired or expiring soon, and ingredient lots still waiting for their certificate.
  function homeDocCard() {
    var al = docAlerts(), miss = S.lots_missing_coa, more = Math.max(0, al.length - 8) + Math.max(0, miss.length - 6);
    return card('Documents', 'Expired or expiring in 60 days, and lots without a certificate', al.length || miss.length ? '<ul class="feed">' +
      al.slice(0, 8).map(function (d) { return '<li><time>' + esc(d.expires_on) + '</time><span>' + esc(d.title + (daysTo(d.expires_on) < 0 ? ' · expired' : ' · expires soon')) + '</span><span>' + btn('Open', 'open|doc:' + d.id) + '</span></li>'; }).join('') +
      miss.slice(0, 6).map(function (l) { return '<li><time>' + esc(l.code) + '</time><span>' + esc(l.item_code + ' · no certificate of analysis') + '</span><span>' + btn('Attach', 'open|docnew:coa~lot~' + l.lot_id) + '</span></li>'; }).join('') + '</ul>' +
      (more ? '<p class="note">and ' + more + ' more</p>' : '') : '<div class="empty">Nothing needs attention.</div>',
      { half: 1, tools: btn('Documents', 'go|documents') });
  }

  /* ---------------- what to make and runs in progress (Home) */
  // From the what_to_make view: below minimum after open runs, and whether the parts are fit to use.
  var MAKE_STATUS = { ready: ['Parts ready', 'ok'], partial: ['Parts for some', 'warn'], no_parts: ['Short of parts', 'bad'], unknown: ['Parts unknown', ''], no_recipe: ['No recipe', ''], in_runs: ['Planned', 'ok'] };
  var MAKE_ORDER = ['ready', 'partial', 'no_parts', 'unknown', 'no_recipe', 'in_runs'];
  function makeList() {
    return S.what_to_make.slice().sort(function (a, b) { return MAKE_ORDER.indexOf(a.status) - MAKE_ORDER.indexOf(b.status) || (a.code < b.code ? -1 : 1); });
  }
  function openRuns() { return S.runs.filter(function (r) { return r.status === 'planned' || r.status === 'in_progress'; }).sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; }); }
  function makeDetail(w) {
    var u = w.uom, bits = [num(w.on_hand) + ' of ' + qtyText(w.min_level, u) + ' on hand'];
    if (Number(w.on_hold) > 0) bits.push(qtyText(w.on_hold, u) + ' on hold');
    if (Number(w.in_runs) > 0) bits.push(qtyText(w.in_runs, u) + ' in ' + (w.open_runs === 1 ? 'an open run' : w.open_runs + ' open runs'));
    if (w.status === 'ready') bits.push('parts for all of it');
    if (w.status === 'partial') bits.push('parts for ' + qtyText(w.can_make, u));
    if (w.status === 'partial' || w.status === 'no_parts') bits.push('short ' + (w.short || []).map(function (s) { return s.code + ' ' + qtyText(Number(s.need) - Number(s.have), s.uom); }).join(', '));
    if (w.status === 'no_recipe') bits.push(w.type === 'toy' ? 'no recipe or print plate' : 'no recipe');
    if (w.status === 'unknown') bits.push('plate ' + w.plate_name + ' lists no filament');
    if (w.way === 'plate' && w.status !== 'unknown') bits.push('on plate ' + w.plate_name);
    return bits.join(' · ');
  }
  function makeButton(w) {
    if (w.status === 'in_runs') return btn('Runs', 'go|runs');
    if (w.status === 'no_recipe') return btn('Recipe', 'open|recipe:' + w.item_id);
    if (w.way === 'plate') return btn('Print job', 'open|printjob:' + w.plate_id);
    // Plan what can be made now; when nothing can, plan all of it so the plan shows what is short.
    var q = Number(w.can_make) > 0 ? Math.min(Number(w.to_make), Number(w.can_make)) : Number(w.to_make);
    return btn(w.type === 'product' ? 'Plan pack-out' : 'Plan batch', 'make|' + (w.type === 'product' ? 'pack' : 'batch') + '|' + w.item_id + '|' + q);
  }
  function homeMakeCard() {
    var list = makeList(), mins = S.items.some(function (i) { return MAKES[i.type] && i.status === 'active' && Number(i.min_level) > 0; });
    return card('What to make', 'Sticks, toys and products below their minimum, after what open runs will make', list.length ? '<ul class="feed">' + list.map(function (w) {
      var st = MAKE_STATUS[w.status] || [w.status, ''];
      return '<li data-make="' + esc(w.code) + '"><time>' + (w.status === 'in_runs' ? 'Covered' : 'Make ' + esc(num(w.to_make))) + '</time><span>' + esc(w.code + ' · ' + w.name + ' · ' + makeDetail(w)) + '</span><span class="row">' + pill(st[0], st[1]) + makeButton(w) + '</span></li>';
    }).join('') + '</ul>' : '<div class="empty">' + (mins ? 'Everything is at or above its minimum.' : 'No stick, toy or product has a minimum yet. Set one on an item under Items to see what to make.') + '</div>', { half: 1 });
  }
  function homeRunsCard() {
    var list = openRuns();
    return card('Runs in progress', 'Planned or started, not finished yet', list.length ? '<ul class="feed">' + list.slice(0, 10).map(function (r) {
      return '<li data-run="' + esc(r.code) + '"><time>' + esc(r.code) + '</time><span>' + esc((RUN_KIND[r.kind] || r.kind) + ' · ' + (r.summary || '—')) + '</span><span class="row">' + runPill(r) + btn('Open', 'open|' + (runOpen(r) ? 'batch:' : 'run:') + r.id) + '</span></li>';
    }).join('') + '</ul>' + (list.length > 10 ? '<p class="note">and ' + (list.length - 10) + ' more</p>' : '') : '<div class="empty">No runs in progress.</div>', { half: 1, tools: btn('Runs', 'go|runs') });
  }
  PAGES.splice.apply(PAGES, [1, 0].concat(STOCK_PAGES));

  /* ================================================================ PURCHASING (phase 4) */
  // What to buy comes from the what_to_buy view: What to make and open runs, less fit stock, rounded to the vendor's packs.
  var SIGNAL = { buy: ['Good time to buy', 'ok'], wait: ['Wait if you can', 'warn'], learning: ['Learning prices', ''], usual: ['Usual price', ''] };
  function buyGroups() {
    var g = {};
    S.what_to_buy.forEach(function (r) { var k = r.vendor_id || ''; (g[k] = g[k] || []).push(r); });
    return Object.keys(g).map(function (k) { return { vendor: k ? by('vendors', k) || { id: k, name: g[k][0].vendor_name } : null, rows: g[k].sort(function (a, b) { return a.code < b.code ? -1 : 1; }) }; })
      .sort(function (a, b) { return !a.vendor ? 1 : !b.vendor ? -1 : a.vendor.name.localeCompare(b.vendor.name); });
  }
  function buyTotal(rows) { return rows.reduce(function (a, r) { return a + (Number(r.est_cost) || 0); }, 0); }
  function orderText(r) { return qtyText(r.order_qty, r.uom) + (r.packs ? ' (' + num(r.packs) + (Number(r.packs) === 1 ? ' pack' : ' packs') + ')' : ''); }
  function buyCard(gr) {
    var v = gr.vendor, rows = gr.rows, arrive = rows[0].arrive_by;
    var sub = v ? [vendorWays(v), arrive ? 'arrives about ' + arrive : 'lead time not set'].filter(Boolean).join(' · ') : 'Only a catalog price is on file. To order these, add the real supplier under Catalog → Vendors: open the vendor and add the item under Supplies.';
    var tools = v ? (v.website ? '<a class="btn sm" href="' + esc(v.website) + '" target="_blank" rel="noopener">Open website</a>' : '') + (v.email ? '<a class="btn sm" href="mailto:' + esc(v.email) + '">Email</a>' : '') + btn('Vendor', 'open|vendor:' + v.id) + (vendorDraft(v.id) ? btn('Open draft ' + vendorDraft(v.id).code, 'open|po:' + vendorDraft(v.id).id, 'primary') : btn('Draft order', 'podraft|' + v.id, 'primary')) : '';
    return card(v ? v.name : 'No vendor yet', sub, tbl(['Item', 'Needed for', 'Need', 'Fit to use', 'On order', 'Short', 'Order', 'Est. cost', ''], rows.map(function (r) {
      var sig = r.type === 'filament' && r.signal ? SIGNAL[r.signal] : null;
      // Whole units on screen: what is needed and short round up, what is on the shelf rounds down.
      return [r.code, r.for_codes || '—', qtyText(Math.ceil(r.need), r.uom), qtyText(Math.floor(r.fit), r.uom) + (Number(r.on_hold) > 0 ? ' (+' + qtyText(Math.floor(r.on_hold), r.uom) + ' on hold)' : ''), Number(r.on_order) > 0 ? qtyText(Math.floor(r.on_order), r.uom) : '—', qtyText(Math.ceil(r.short), r.uom), orderText(r), r.est_cost != null ? money(r.est_cost) : '—', R(sig ? pill(sig[0], sig[1]) : '')];
    }), { open: function (i) { return r0(rows[i]); } }) + '<p class="note">Estimated total ' + esc(money(buyTotal(rows))) + ' before shipping and tax.</p>', { tools: tools });
    function r0(r) { return r.type === 'filament' ? 'prices:' + r.item_id : 'item:' + r.item_id; }
  }
  PAGES.push({ id: 'purchasing', grp: 'Purchasing', name: 'To buy', title: 'What to buy', eyebrow: 'Purchasing', sub: 'Worked out from What to make and the runs already planned: what the sticks, pouches and toys need, less what is on the shelf and on order, rounded up to each vendor’s pack size and minimum order. It updates on its own.', view: function () {
    var groups = buyGroups(), total = buyTotal(S.what_to_buy), none = groups.filter(function (g) { return !g.vendor; }).reduce(function (a, g) { return a + g.rows.length; }, 0);
    return kpis([['Items to buy', String(S.what_to_buy.length), S.what_to_buy.length ? 'Below what you plan to make' : 'Nothing needed'], ['Vendors', String(groups.filter(function (g) { return g.vendor; }).length), ''],
      ['Estimated cost', money(total), 'Before shipping and tax'], ['No vendor yet', String(none), none ? 'Add their supplier' : 'All have a vendor']]) +
      '<div class="grid">' + (groups.length ? groups.map(buyCard).join('') : card('Nothing to buy', '', '<div class="empty">' + (S.what_to_make.some(function (w) { return w.status !== 'in_runs'; }) ? 'What to make is covered by what is on the shelf and on order.' : 'Nothing is below its minimum, so there is nothing to buy. Set minimums on sticks, toys and pouches to plan ahead.') + '</div>')) + '</div>';
  } });

  /* ---------------- purchase orders */
  // Written only by the database actions save_po, draft_po, send_po, update_sent_po, cancel_po and cancel_po_line.
  var PO_STATUS = { draft: ['Draft', 'warn'], sent: ['On order', 'ok'], partly_received: ['Partly received', 'warn'], received: ['Received', 'ok'], cancelled: ['Cancelled', ''] };
  var PO_CAUSE = 'Purchase orders', PO_AFTER = ['purchase_orders', 'po_lines', 'what_to_buy'];
  var poDraft = null;                    // the draft being edited, kept across redraws: {id, lines: [{item_id, pack, q, p}], expected, note, orderNo, paid, dirty}
  function poLines(id) { return S.po_lines.filter(function (l) { return l.po_id === id; }).sort(function (a, b) { return a.line_no - b.line_no; }); }
  function lineSum(l) { return Math.round(Number(l.qty) * Number(l.unit_price) * 100) / 100; }
  function poTotal(id) { return poLines(id).filter(function (l) { return !l.cancelled_at; }).reduce(function (a, l) { return a + lineSum(l); }, 0); }
  function poLate(o) { return (o.status === 'sent' || o.status === 'partly_received') && !!o.expected_on && o.expected_on < localDate(); }
  function poPill(o) { var x = PO_STATUS[o.status] || [o.status, '']; return pill(x[0], x[1]) + (poLate(o) ? ' ' + pill('Late', 'bad') : ''); }
  function vendorDraft(vendorId) { return S.purchase_orders.filter(function (o) { return o.vendor_id === vendorId && o.status === 'draft'; }).sort(function (a, b) { return a.created_at < b.created_at ? -1 : 1; })[0] || null; }
  function trimNum(x, d) { return String(Number(Number(x).toFixed(d))); }
  // Packs and the price per pack when the vendor sells packs; the item's own unit otherwise.
  function packText(l, uom) { return l.pack_qty ? num(Number(l.qty) / Number(l.pack_qty)) + ' × ' + qtyText(l.pack_qty, uom) : qtyText(l.qty, uom); }
  function eachText(l, uom) { return l.pack_qty ? money(Number(l.unit_price) * Number(l.pack_qty), 2) + ' a pack' : money(l.unit_price, 4) + ' per ' + (uom === 'each' ? 'piece' : uom); }
  function poSupply(vendorId, itemId) { return S.vendor_items.find(function (x) { return x.vendor_id === vendorId && x.item_id === itemId && x.status === 'active'; }) || null; }
  function poEditLine(itemId, qty, price, pack) {
    pack = Number(pack) > 0 ? Number(pack) : null;
    return { item_id: itemId, pack: pack, q: qty == null ? '' : trimNum(pack ? qty / pack : qty, 3), p: price == null ? '' : trimNum(pack ? price * pack : price, pack ? 4 : 6) };
  }
  function poOpenDraft(o) {
    if (poDraft && poDraft.id === o.id && poDraft.dirty) return poDraft;
    var keep = poDraft && poDraft.id === o.id ? poDraft : {};
    poDraft = { id: o.id, lines: poLines(o.id).map(function (l) { return poEditLine(l.item_id, Number(l.qty), Number(l.unit_price), l.pack_qty); }),
      expected: o.expected_on || '', note: o.notes || '', orderNo: keep.orderNo || '', paid: keep.paid || '', dirty: false };
    return poDraft;
  }
  function poN(s) { var v = String(s == null ? '' : s).replace(/[$,\s]/g, ''); return v === '' ? null : Number(v); }
  function poLineTotal(l) { var q = poN(l.q), p = poN(l.p); return q > 0 && p >= 0 && p !== null ? Math.round(q * p * 100) / 100 : null; }
  function poDraftTotal() { return poDraft.lines.reduce(function (a, l) { return a + (poLineTotal(l) || 0); }, 0); }
  function poRead(f) {
    if (!poDraft || !f) return;
    poDraft.lines.forEach(function (l, i) { var q = f.querySelector('[name=q' + i + ']'), p = f.querySelector('[name=p' + i + ']'); if (q) l.q = q.value; if (p) l.p = p.value; });
    ['expected', 'note', 'orderNo', 'paid'].forEach(function (k) { var x = f.querySelector('[name=' + k + ']'); if (x) poDraft[k] = x.value; });
  }
  async function poSave() {
    poRead($('form[data-po]'));
    var d = poDraft, bad = '';
    var lines = d.lines.map(function (l) {
      var q = poN(l.q), p = poN(l.p), code = (item(l.item_id) || {}).code;
      if (!(q > 0)) bad = bad || 'Enter how much ' + code + ' to order, or remove it.';
      if (p === null || !(p >= 0)) bad = bad || 'Enter the price of ' + code + '.';
      return { item_id: l.item_id, qty: l.pack ? q * l.pack : q, unit_price: l.pack ? Number((p / l.pack).toFixed(6)) : p };
    });
    if (bad) { toast(bad, true); return null; }
    var r = await write(sb.rpc('save_po', { p_po: d.id, p_vendor: null, p_lines: lines, p_expected: d.expected || null, p_note: d.note || null, p_ship_to: null, p_local_date: localDate() }), PO_CAUSE);
    if (!r) return null;
    await Promise.all(['purchase_orders', 'po_lines'].map(load)); queue(PO_AFTER); d.dirty = false;
    return r;
  }
  function shipSite() { return S.locations.filter(function (l) { return l.kind === 'site' && l.status === 'active'; }).sort(function (a, b) { return a.created_at < b.created_at ? -1 : 1; })[0] || null; }
  // The email says everything the order sheet does, so the order is complete with or without the PDF.
  function poMailto(o) {
    var v = by('vendors', o.vendor_id) || {}, L = poLines(o.id).filter(function (l) { return !l.cancelled_at; });
    var body = ['Hello' + (v.contact_name ? ' ' + v.contact_name.split(' ')[0] : '') + ',', '', 'Please send us the following, on purchase order ' + o.code + ':', ''].concat(L.map(function (l) {
      var i = item(l.item_id) || {}; return '- ' + i.name + (l.vendor_sku ? ' (your item ' + l.vendor_sku + ')' : '') + ': ' + packText(l, i.uom) + ', ' + eachText(l, i.uom) + ' = ' + money(lineSum(l));
    })).concat(['', 'Total before shipping and tax: ' + money(poTotal(o.id))]).concat(o.terms ? ['Terms: ' + o.terms] : []).concat(o.expected_on ? ['Needed by: ' + usDate(o.expected_on)] : [])
      .concat(['', 'Ship to:', 'POWCHEE', (o.ship_to || '').replace(/\r?\n/g, '\r\n'), '']).concat(o.notes ? [o.notes, ''] : []).concat(['Please confirm the prices and the delivery date, and include a certificate of analysis for each ingredient lot.', '', 'Thank you,', 'POWCHEE']);
    return 'mailto:' + encodeURIComponent(v.email || '').replace(/%40/g, '@') + '?subject=' + encodeURIComponent('Purchase order ' + o.code + ' from POWCHEE') + '&body=' + encodeURIComponent(body.join('\r\n'));
  }
  function poSheetHtml(o) {
    var e = esc, v = by('vendors', o.vendor_id) || {}, L = poLines(o.id).filter(function (l) { return !l.cancelled_at; }), nl = function (s) { return e(s || '').replace(/\n/g, '<br>'); };
    return '<!doctype html><html><head><meta charset="utf-8"><title>Purchase order ' + e(o.code) + '</title><style>' +
      'body{font:12px -apple-system,Helvetica,Arial,sans-serif;margin:28px;color:#111}header{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #111;padding-bottom:12px}header img{width:44px;height:44px;border-radius:9px}header .b{display:flex;gap:10px;align-items:center;font-size:20px;font-weight:700}' +
      'h1{font-size:18px;margin:0;text-align:right}.who{display:flex;gap:28px;margin:16px 0}.who div{flex:1}.who b{display:block;font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:#666;margin-bottom:3px}' +
      'table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #bbb;padding:6px;text-align:left;vertical-align:top}th{background:#f1f1f1}.n{text-align:right;white-space:nowrap}tfoot td{font-weight:700;border:0}' +
      '.draft{color:#a00;font-weight:700}.np{margin-bottom:16px}@media print{.np{display:none}body{margin:0}}@page{margin:14mm}</style></head><body>' +
      '<p class="np"><button onclick="window.print()">Print or save as PDF</button> In the print window, choose PDF, then Save as PDF.</p>' +
      '<header><div class="b"><img src="' + e(new URL('icon.png', location.href).href) + '" alt="">POWCHEE</div><div><h1>Purchase order ' + e(o.code) + '</h1><div class="n">' + (o.status === 'draft' ? '<span class="draft">DRAFT, NOT SENT</span>' : o.status === 'cancelled' ? '<span class="draft">CANCELLED</span>' : 'Date ' + e(new Date(o.sent_at).toLocaleDateString())) + '</div></div></header>' +
      '<div class="who"><div><b>Vendor</b>' + e(v.name) + (v.contact_name ? '<br>' + e(v.contact_name) : '') + (v.email ? '<br>' + e(v.email) : '') + (v.phone ? '<br>' + e(v.phone) : '') + '</div><div><b>Ship to</b>POWCHEE<br>' + nl(o.ship_to || (shipSite() || {}).address || '') + '</div>' +
      '<div><b>Details</b>' + (o.expected_on ? 'Needed by ' + e(usDate(o.expected_on)) + '<br>' : '') + (o.terms || (o.status === 'draft' && v.terms) ? 'Terms ' + e(o.terms || v.terms) + '<br>' : '') + (o.supplier_order_no ? 'Your order ' + e(o.supplier_order_no) : '') + '</div></div>' +
      '<table><thead><tr><th>Item</th><th>Your item no.</th><th class="n">Quantity</th><th class="n">Price</th><th class="n">Amount</th></tr></thead><tbody>' + L.map(function (l) {
        var i = item(l.item_id) || {}; return '<tr><td>' + e(i.name) + '<br><small>' + e(i.code) + '</small></td><td>' + e(l.vendor_sku || '') + '</td><td class="n">' + e(packText(l, i.uom)) + '</td><td class="n">' + e(eachText(l, i.uom)) + '</td><td class="n">' + e(money(lineSum(l))) + '</td></tr>';
      }).join('') + '</tbody><tfoot><tr><td colspan="4" class="n">Total before shipping and tax</td><td class="n">' + e(money(poTotal(o.id))) + '</td></tr></tfoot></table>' +
      (o.notes ? '<p>' + nl(o.notes) + '</p>' : '') + '<p>Please include a certificate of analysis for each ingredient lot, and put ' + e(o.code) + ' on the packing slip and the invoice.</p></body></html>';
  }
  PAGES.push({ id: 'pos', grp: 'Purchasing', name: 'Purchase orders', title: 'Purchase orders', eyebrow: 'Purchasing', sub: 'Every order to a vendor, from draft to delivery. A draft can be changed freely; once sent, its lines are fixed. What is on order counts against To buy.', view: function () {
    var t = ui.tab.pos || 'open', list = S.purchase_orders.filter(function (o) { return t === 'all' || (t === 'open' ? ['draft', 'sent', 'partly_received'].indexOf(o.status) >= 0 : o.status === t); });
    var on = S.purchase_orders.filter(function (o) { return o.status === 'sent' || o.status === 'partly_received'; }), late = on.filter(poLate).length, drafts = S.purchase_orders.filter(function (o) { return o.status === 'draft'; }).length;
    return kpis([['Drafts', String(drafts), drafts ? 'Waiting for you' : 'None'], ['On order', String(on.length), money(on.reduce(function (a, o) { return a + poTotal(o.id); }, 0)) + ' before shipping'], ['Late', String(late), late ? 'Past their expected date' : 'Nothing late']]) +
      '<div class="grid">' + card('Orders', 'Newest first', tbl(['Order', 'Vendor', 'Items', 'Total', 'Expected', 'Supplier order no.', ''], list.map(function (o) {
        return [o.code, (by('vendors', o.vendor_id) || {}).name || '?', String(poLines(o.id).filter(function (l) { return !l.cancelled_at; }).length), money(poTotal(o.id)), o.expected_on || '—', o.supplier_order_no || '—', R(poPill(o))];
      }), { empty: t === 'open' ? 'No open orders. Start one from To buy, or with + New order.' : 'None.', open: function (i) { return 'po:' + list[i].id; }, dim: function (i) { return list[i].status === 'cancelled'; } }),
      { tools: btn('+ New order', 'open|ponew', 'primary') + tabs('pos', ['open', 'cancelled', 'all'], ['Open', 'Cancelled', 'All']) }) + '</div>';
  } });
  D.ponew = function (vendorId) {
    return head('New purchase order', '', 'Starts an empty draft. To fill one in from what you need, use Draft order on To buy.') +
      (buyVendors().length ? '<form class="f" data-form="ponew|x">' + lab('Vendor', '<select class="field" name="vendor">' + buyVendors().map(function (v) { return opt(v.id, v.name, v.id === vendorId); }).join('') + '</select>') + submitRow('Start draft') + '</form>' : '<p class="dsub">Add a vendor first, under Catalog → Vendors.</p>');
  };
  D.po = function (id) {
    var o = by('purchase_orders', id); if (!o) return head('Purchase order', '', 'Not found.');
    var v = by('vendors', o.vendor_id) || {};
    var h = head(o.code, poPill(o), v.name + (vendorWays(v) ? ' · ' + vendorWays(v) : ''));
    return h + (o.status === 'draft' ? poDraftBody(o, v) : poSentBody(o, v)) + poHistory(o.id);
  };
  // The order's own changes and what happened to its lines, newest first.
  function poHistory(id) {
    var ids = poLines(id).map(function (l) { return l.id; });
    var ev = S.events.filter(function (e) { return e.record_id === id && e.table_name === 'purchase_orders' || e.table_name === 'po_lines' && ids.indexOf(e.record_id) >= 0; }).slice(0, 12);
    return '<h4>History</h4>' + (ev.length ? ev.map(function (e) { return '<div class="item"><div><b>' + esc(eventText(e)) + '</b><span class="m">' + esc(when(e.at) + ' · ' + (e.actor_email || 'System')) + '</span></div></div>'; }).join('') : '<p class="dsub">No changes yet.</p>');
  }
  function poDraftBody(o, v) {
    var d = poOpenDraft(o), on = d.lines.map(function (l) { return l.item_id; }), site = shipSite();
    var more = S.vendor_items.filter(function (x) { return x.vendor_id === v.id && x.status === 'active' && on.indexOf(x.item_id) < 0 && (item(x.item_id) || {}).status === 'active'; })
      .sort(function (a, b) { return item(a.item_id).code < item(b.item_id).code ? -1 : 1; });
    var toBuy = S.what_to_buy.some(function (r) { return r.vendor_id === v.id; });
    var h = '<form class="f" data-form="posave|' + o.id + '" data-po><h4>Items</h4>' + (d.lines.map(function (l, i) {
      var it = item(l.item_id) || {}, u = it.uom || 'each', t = poLineTotal(l);
      return '<div class="item" style="display:block"><div style="display:flex;gap:8px;align-items:center"><div style="flex:1;min-width:0"><b>' + esc(it.code) + '</b><span class="m">' + esc(it.name || '') + '</span></div><span data-pot="' + i + '">' + esc(t == null ? '—' : money(t)) + '</span>' +
        '<button type="button" class="btn sm" data-a="podrop|' + i + '" aria-label="Remove ' + esc(it.code) + '">×</button></div><div class="row" style="margin-top:6px">' +
        '<input class="field qty" style="width:72px" name="q' + i + '" inputmode="decimal" aria-label="' + esc((l.pack ? 'Packs of ' : 'Quantity of ') + it.code) + '" value="' + esc(l.q) + '"><span class="muted">' + esc(l.pack ? '× ' + qtyText(l.pack, u) : u === 'each' ? 'pcs' : u === 'g' ? 'g' : u + 's') + ' at $</span>' +
        '<input class="field qty" style="width:84px" name="p' + i + '" inputmode="decimal" aria-label="' + esc((l.pack ? 'Price per pack of ' : 'Price per unit of ') + it.code) + '" value="' + esc(l.p) + '"></div></div>';
    }).join('') || '<p class="dsub">No items yet.</p>') +
      '<p style="text-align:right;margin:8px 0"><b>Total <span id="po-total">' + esc(money(poDraftTotal())) + '</span></b> <span class="muted">before shipping and tax</span></p>' +
      (more.length ? '<div class="row"><select class="field" name="add" aria-label="Item to add" style="flex:1;min-width:0;width:0">' + more.map(function (x) { var i = item(x.item_id); return opt(x.item_id, i.code + ' · ' + i.name); }).join('') + '</select>' + btn('Add item', 'poadd') + '</div>'
        : '<p class="dsub">' + (d.lines.length ? 'Everything ' + esc(v.name) + ' supplies is on this order.' : esc(v.name) + ' has no items yet. Add what they sell on the vendor, under Supplies.') + '</p>') +
      '<div class="acts">' + (toBuy ? btn('Fill from To buy', 'porefill') : '') + btn('Edit vendor', 'open|vendor:' + v.id) + '</div>' +
      '<div class="row"><label style="flex:1">Needed by<input class="field" type="date" name="expected" aria-label="Needed by" value="' + esc(d.expected) + '"></label></div>' +
      '<p class="dsub" style="margin:0">' + esc(v.lead_time_days != null ? 'Left empty, it is ' + v.lead_time_days + ' days from the day you send it.' : 'This vendor has no lead time yet, so set the date if you know it.') + '</p>' +
      lab('Note to the vendor', '<textarea class="field" name="note" rows="2">' + esc(d.note) + '</textarea>');
    h += '<div class="acts"><button class="btn" type="submit">Save draft</button>' + btn('Order sheet', 'posheet|' + o.id) + '</div><h4>Approve and send</h4>';
    if (v.order_method === 'online') {
      h += '<p class="dsub">Place the order on their website, then enter the order number they give you.</p>' + (v.website ? '<div class="acts"><a class="btn" href="' + esc(v.website) + '" target="_blank" rel="noopener">Open website</a></div>' : '') +
        '<div class="row"><label style="flex:1">Their order number<input class="field" name="orderNo" aria-label="Their order number" value="' + esc(d.orderNo) + '"></label><label style="flex:1">Total you paid (optional)<input class="field" name="paid" inputmode="decimal" aria-label="Total you paid" value="' + esc(d.paid) + '"></label></div>' +
        '<div class="acts">' + btn('Approve, it’s ordered', 'posend|' + o.id, 'primary') + '</div>';
    } else if (v.order_method === 'email') {
      var miss = [!v.email ? ['Add the order email for ' + v.name + '.', btn('Add email', 'open|vendor:' + v.id)] : null, !site || !site.address ? ['Add your warehouse’s address, so the order says where to ship.', site ? btn('Add address', 'open|location:' + site.id) : ''] : null].filter(Boolean);
      h += miss.length ? miss.map(function (m) { return '<div class="item"><div>' + esc(m[0]) + '</div>' + m[1] + '</div>'; }).join('')
        : '<p class="dsub">Marks it as sent and opens an email to ' + esc(v.email) + ' with the whole order written out. You press send in your mail app. To attach the PDF, save it from Order sheet first.</p><div class="acts">' + btn('Approve and write the email', 'posend|' + o.id, 'primary') + '</div>';
    } else h += '<div class="item"><div>Set how you order from ' + esc(v.name) + ': online or by email.</div>' + btn('Set it', 'open|vendor:' + v.id) + '</div>';
    return h + '</form><h4>Not needed?</h4><div class="acts">' + btn('Cancel this draft', 'podraftcancel|' + o.id, 'danger') + '</div>';
  }
  function poSentBody(o, v) {
    var L = poLines(o.id), open = L.filter(function (l) { return !l.cancelled_at && Number(l.received_qty) < Number(l.qty); }), live = o.status === 'sent' || o.status === 'partly_received';
    var facts = [o.sent_at ? 'Sent ' + when(o.sent_at) + (o.approved_by_email ? ', approved by ' + o.approved_by_email : '') : '', o.supplier_order_no ? 'their order ' + o.supplier_order_no : '', o.paid_total != null ? 'paid ' + money(o.paid_total) : '', o.terms || '', live && o.expected_on ? 'expected ' + o.expected_on : ''].filter(Boolean).join(' · ');
    var h = '<p class="dsub">' + esc(facts) + '</p>' + (o.status === 'cancelled' ? '<p class="dsub"><b>Cancelled</b>' + esc((o.cancelled_at ? ' ' + when(o.cancelled_at) : '') + (o.cancelled_by_email ? ' by ' + o.cancelled_by_email : '') + (o.cancel_reason ? ': ' + o.cancel_reason : '')) + '</p>' : '') + '<h4>Items</h4>';
    h += L.map(function (l) {
      var i = item(l.item_id) || {};
      return '<div class="item"' + (l.cancelled_at ? ' style="opacity:.55"' : '') + '><div><b>' + esc(i.code + ' · ' + (i.name || '')) + '</b><span class="m">' + esc(packText(l, i.uom) + ' at ' + eachText(l, i.uom) + (Number(l.received_qty) > 0 ? ' · ' + qtyText(l.received_qty, i.uom) + ' received' : '')) + (l.cancelled_at ? ' · ' + esc('cancelled: ' + l.cancel_reason) : '') + '</span></div><span>' + esc(money(lineSum(l))) + '</span></div>';
    }).join('') + '<p style="text-align:right;margin:8px 0"><b>Total ' + esc(money(poTotal(o.id))) + '</b> <span class="muted">before shipping and tax</span></p>';
    h += '<div class="acts">' + btn('Order sheet', 'posheet|' + o.id) + (live && o.order_method === 'email' && v.email ? '<a class="btn sm" href="' + esc(poMailto(o)) + '">Write the email again</a>' : '') + (o.order_method === 'online' && v.website ? '<a class="btn sm" href="' + esc(v.website) + '" target="_blank" rel="noopener">Open website</a>' : '') + btn('Vendor', 'open|vendor:' + v.id) + '</div>';
    if (o.notes && !live) h += '<p class="dsub">' + esc(o.notes) + '</p>';
    if (!live) return h;
    return h + '<h4>Delivery details</h4><form class="f" data-form="podetails|' + o.id + '"><div class="row"><label style="flex:1">Expected<input class="field" type="date" name="expected" aria-label="Expected" value="' + esc(o.expected_on || '') + '"></label><label style="flex:1">Their order number<input class="field" name="orderNo" aria-label="Their order number" value="' + esc(o.supplier_order_no || '') + '"></label></div>' +
      '<div class="row"><label style="flex:1">Total you paid<input class="field" name="paid" inputmode="decimal" aria-label="Total you paid" value="' + esc(o.paid_total != null ? Number(o.paid_total) : '') + '"></label></div>' + lab('Note', '<textarea class="field" name="note" rows="2">' + esc(o.notes || '') + '</textarea>') + '<div class="acts"><button class="btn" type="submit">Save details</button></div></form>' +
      '<h4>Cancel</h4><p class="dsub">This only updates POWCHEE OS. Tell ' + esc(v.name) + ' yourself.</p><form class="f" data-form="pocancel|' + o.id + '">' +
      lab('What to cancel', '<select class="field" name="what">' + (open.length > 1 || open.length !== L.length ? open.map(function (l) { var i = item(l.item_id) || {}; return opt(l.id, 'Only ' + i.code); }).join('') : '') + (L.some(function (l) { return Number(l.received_qty) > 0; }) ? '' : opt('all', 'The whole order')) + '</select>') +
      lab('Why', '<input class="field" name="why" placeholder="e.g. Out of stock at the vendor">') + '<div class="acts"><button class="btn danger" type="submit">Cancel it</button></div></form>';
  }
  function poOpenMail(o) { var a = document.createElement('a'); a.href = poMailto(o); document.body.appendChild(a); a.click(); a.remove(); }
  Object.assign(A, {
    podraft: async function (vendorId) {
      var had = vendorDraft(vendorId); if (had) { ui.drawer = 'po:' + had.id; return render(); }
      var r = await write(sb.rpc('draft_po', { p_po: newId(), p_vendor: vendorId, p_local_date: localDate() }), PO_CAUSE); if (!r) return;
      await Promise.all(['purchase_orders', 'po_lines'].map(load)); queue(PO_AFTER);
      ui.drawer = 'po:' + r.po_id; render(); toast(r.code + ' drafted. Check it, then approve it.');
    },
    poadd: function () {
      var f = $('form[data-po]'); poRead(f); if (!poDraft || !f) return;
      var o = by('purchase_orders', poDraft.id), id = val(f, 'add'), s = poSupply(o.vendor_id, id); if (!id || !s) return;
      var b = S.what_to_buy.find(function (r) { return r.item_id === id && r.vendor_id === o.vendor_id; });
      poDraft.lines.push(poEditLine(id, b ? Number(b.order_qty) : null, Number(s.unit_cost), s.pack_qty)); poDraft.dirty = true; render();
    },
    podrop: function (i) { poRead($('form[data-po]')); if (!poDraft) return; poDraft.lines.splice(Number(i), 1); poDraft.dirty = true; render(); },
    porefill: function () {
      poRead($('form[data-po]')); if (!poDraft) return;
      var o = by('purchase_orders', poDraft.id), rows = S.what_to_buy.filter(function (r) { return r.vendor_id === o.vendor_id; }).sort(function (a, b) { return a.code < b.code ? -1 : 1; });
      // Quantities follow To buy; prices already typed stay, and items added by hand stay.
      rows.forEach(function (r) {
        var l = poDraft.lines.find(function (x) { return x.item_id === r.item_id; }), n = poEditLine(r.item_id, Number(r.order_qty), Number(r.unit_cost), r.pack_qty);
        if (l && l.pack === n.pack) l.q = n.q; else if (l) Object.assign(l, n); else poDraft.lines.push(n);
      });
      poDraft.dirty = true; render(); toast('Filled in from To buy. Save the draft to keep it.');
    },
    posheet: async function (id) {
      var o = by('purchase_orders', id); if (!o) return;
      var w = window.open('', '_blank'); if (!w) return toast('Allow pop-ups for POWCHEE OS to open the order sheet.', true);
      if (o.status === 'draft' && poDraft && poDraft.id === id) { poRead($('form[data-po]')); if (poDraft.dirty && !(await poSave())) { w.close(); return; } }
      w.document.write(poSheetHtml(by('purchase_orders', id))); w.document.close();
    },
    posend: async function (id) {
      poRead($('form[data-po]')); if (!poDraft || poDraft.id !== id) return;
      var o = by('purchase_orders', id), v = by('vendors', o.vendor_id) || {}, paid = poN(poDraft.paid);
      if (!poDraft.lines.length) return toast('Add at least one item first.', true);
      if (v.order_method === 'online' && !poDraft.orderNo.trim()) return toast('Enter the order number ' + v.name + ' gave you.', true);
      if (paid !== null && !(paid >= 0)) return toast('Enter the total you paid as a number, or leave it empty.', true);
      if (poDraft.dirty && !(await poSave())) return;
      if (!confirm('Approve ' + o.code + ' to ' + v.name + ' for ' + money(poTotal(id)) + '? Its items and prices can’t be changed after this.')) return;
      var r = await write(sb.rpc('send_po', { p_po: id, p_supplier_order_no: v.order_method === 'online' ? poDraft.orderNo : null, p_paid_total: v.order_method === 'online' ? paid : null, p_expected: null, p_local_date: localDate() }), PO_CAUSE); if (!r) return;
      poDraft = null;
      await Promise.all(['purchase_orders', 'po_lines'].map(load)); queue(PO_AFTER); render();
      toast(r.code + (r.order_method === 'email' ? ' approved. Send the email from your mail app.' : ' is on order.'));
      if (r.order_method === 'email') poOpenMail(by('purchase_orders', id));
    },
    podraftcancel: async function (id) {
      var o = by('purchase_orders', id); if (!o || !confirm('Cancel draft ' + o.code + '? Nothing was sent. It stays in the list as cancelled.')) return;
      if (await write(sb.rpc('cancel_po', { p_po: id, p_reason: null }), PO_CAUSE, PO_AFTER)) { poDraft = null; ui.drawer = null; render(); toast(o.code + ' cancelled.'); }
    }
  });
  Object.assign(SUBMIT, {
    ponew: async function (el) {
      var id = newId(), r = await write(sb.rpc('save_po', { p_po: id, p_vendor: val(el, 'vendor'), p_lines: [], p_expected: null, p_note: null, p_ship_to: null, p_local_date: localDate() }), PO_CAUSE); if (!r) return;
      await Promise.all(['purchase_orders', 'po_lines'].map(load)); queue(PO_AFTER); ui.drawer = 'po:' + id;
    },
    posave: async function () { var r = await poSave(); if (r) toast(r.code + ' saved.'); },
    podetails: async function (el, id) {
      var paid = numVal(el, 'paid'); if (paid !== null && !(paid >= 0)) return toast('Enter the total you paid as a number, or leave it empty.', true);
      if (await write(sb.rpc('update_sent_po', { p_po: id, p_expected: val(el, 'expected') || null, p_supplier_order_no: val(el, 'orderNo') || null, p_paid_total: paid, p_note: val(el, 'note') || null }), PO_CAUSE, PO_AFTER)) toast('Saved.');
    },
    pocancel: async function (el, id) {
      var what = val(el, 'what'), why = val(el, 'why'); if (!why) return toast('Say why it is cancelled.', true);
      var r = await write(what === 'all' ? sb.rpc('cancel_po', { p_po: id, p_reason: why }) : sb.rpc('cancel_po_line', { p_line: what, p_reason: why }), PO_CAUSE, PO_AFTER);
      if (r) toast(what === 'all' || r.status === 'cancelled' ? r.code + ' cancelled.' : 'Line cancelled. The rest of ' + r.code + ' stays on order.');
    }
  });
  document.addEventListener('input', function (e) {
    var f = e.target.form; if (!f || !f.hasAttribute('data-po') || !poDraft || e.target.name === 'add') return;
    poRead(f);
    if (e.target.name !== 'orderNo' && e.target.name !== 'paid') poDraft.dirty = true;
    poDraft.lines.forEach(function (l, i) { var t = poLineTotal(l), x = f.querySelector('[data-pot="' + i + '"]'); if (x) x.textContent = t == null ? '—' : money(t); });
    var tot = $('#po-total'); if (tot) tot.textContent = money(poDraftTotal());
  });

  /* ---------------- panels */
  function stockLines(lines, ctx) {
    if (!lines.length) return '<p class="dsub">Nothing here.</p>';
    return lines.map(function (s) {
      var i = item(s.item_id) || {}, l = s.lot_id ? lot(s.lot_id) : null, where = loc(s.location_id) || {};
      var title = ctx === 'loc' ? i.code + ' · ' + i.name : ctx === 'item' ? where.code + (l ? ' · lot ' + l.code : '') : where.code;
      var sub = [qtyText(s.qty, i.uom)].concat(l && ctx !== 'lot' ? ['lot ' + l.code] : []).concat(l && l.expires_on ? ['expires ' + l.expires_on] : []).concat(l && l.status === 'hold' ? ['on hold'] : []).concat([money(s.value)]);
      var key = s.item_id + '~' + (s.lot_id || '') + '~' + s.location_id;
      return '<div class="item"><div><b>' + esc(title) + '</b><span class="m">' + esc(sub.join(' · ')) + '</span></div><span class="row">' +
        (l && ctx !== 'lot' ? btn('Lot', 'open|lot:' + l.id) : '') + btn('Move', 'open|move:' + key) + btn('Adjust', 'open|adjust:' + key) + '</span></div>';
    }).join('');
  }
  function movesList(rows) {
    if (rows === null) return '<p class="dsub">Loading…</p>';
    if (!rows.length) return '<p class="dsub">No movements.</p>';
    return rows.map(function (m) {
      var i = item(m.item_id) || {}, a = S.stock_actions.find(function (x) { return x.id === m.action_id; });
      return '<div class="item"><div><b>' + esc((Number(m.qty) > 0 ? '+' : '−') + qtyText(Math.abs(m.qty), i.uom) + ' · ' + ((loc(m.location_id) || {}).code || '')) + '</b><span class="m">' + esc(when(m.at) + (a ? ' · ' + a.summary : '')) + '</span></div><span></span></div>';
    }).join('');
  }
  Object.assign(D, {
    stockitem: function (id) {
      var i = item(id); if (!i) return '';
      var r = stockRow(id) || { on_hand: 0, available: 0, on_hold: 0, value: 0 };
      return head(i.code, Number(r.on_hand) > 0 ? pill(qtyText(r.on_hand, i.uom), 'ok') : pill('None in stock'), i.name) +
        '<p class="dsub">Available ' + esc(qtyText(r.available, i.uom)) + (Number(r.on_hold) ? ' · on hold ' + esc(qtyText(r.on_hold, i.uom)) : '') + ' · value ' + esc(money(r.value)) + (Number(i.min_level) ? ' · minimum ' + esc(qtyText(i.min_level, i.uom)) : '') + '</p>' +
        '<h4>Where it is</h4>' + stockLines(linesOfItem(id), 'item') +
        '<div class="acts">' + btn('+ Receive', 'open|receive:' + id, 'primary') + (activeRecipe(id) && i.type === 'product' ? btn('Assemble', 'open|assemble:' + id) : '') +
        (!usesLots(i) && Number(r.on_hand) > 0 ? btn('Fix cost', 'open|revalue:' + id + '~') : '') + btn('Catalog details', 'open|item:' + id) + '</div>';
    },
    lot: function (id) {
      var l = lot(id); if (!l) return '';
      var i = item(l.item_id) || {}, here = linesOfLot(id), total = here.reduce(function (a, s) { return a + Number(s.qty); }, 0);
      var moves = fetchOnce('lot:' + id, sb.from('stock_moves').select('*').eq('lot_id', id).order('id', { ascending: false }).limit(100));
      var madeBy = fetchOnce('lotrun:' + id, sb.from('run_outputs').select('run_id').eq('lot_id', id).limit(1)), madeRun = madeBy && madeBy[0] ? by('runs', madeBy[0].run_id) : null;
      var rejected = l.status === 'rejected', checks = lotChecks(id), q = lotQuality(l);
      return head('Lot ' + l.code, lotPill(l), i.code + ' · ' + i.name) +
        '<div style="margin:4px 0 10px">' + labelImg('lot', id, 300) + '</div>' +
        '<p class="dsub">' + esc(qtyText(total, i.uom)) + ' in stock · cost ' + esc(money(l.unit_cost, i.uom === 'g' ? 4 : 2)) + ' per ' + esc(i.uom === 'each' ? 'piece' : i.uom) + (l.vendor_id ? ' · from ' + esc((by('vendors', l.vendor_id) || {}).name || '?') : '') + (l.supplier_lot ? ' · supplier lot ' + esc(l.supplier_lot) : '') + (l.expires_on ? ' · expires ' + esc(expiryText(l.expires_on)) : FOOD[i.type] ? ' · no expiry date' : '') + '</p>' +
        (q ? '<p class="dsub">' + esc(q) + '</p>' : '') +
        (i.type === 'stick' || i.type === 'product' ? '<div class="item"><div><b>Inkjet text</b><span class="m">Set the inkjet to this for the ' + (i.type === 'stick' ? 'sticks' : 'master pouches') + ' of this lot</span></div>' +
          '<span style="font-family:ui-monospace,Menlo,monospace;font-weight:600;white-space:pre">' + esc(inkjetText(l)) + '</span></div>' : '') +
        (checks.length ? '<h4>Checks</h4>' + checks.map(function (c) { return checkRow(c, lotOpen(l)); }).join('') : l.status === 'hold' ? '<p class="dsub">This item has no check list, so the lot can be released as it is.</p>' : '') +
        (l.status === 'hold' ? '<div class="acts">' + btn('Release', 'lotrelease|' + id, 'primary') + btn('Reject lot', 'open|lotreject:' + id, 'danger') + '</div>' : '') +
        (['ingredient', 'packaging', 'filament'].indexOf(i.type) >= 0 ? '<h4>Documents</h4>' + (i.type === 'ingredient' && !activeDocs('lot_id', id).some(function (d) { return d.kind === 'coa'; }) ? '<div class="item"><div><b>No certificate of analysis ' + pill('Missing', 'warn') + '</b><span class="m">Attach the supplier’s certificate for this lot.</span></div>' + btn('Attach', 'open|docnew:coa~lot~' + id, 'primary') + '</div>' : '') +
          (activeDocs('lot_id', id).length || i.type !== 'ingredient' ? docRows(activeDocs('lot_id', id)) : '') +
          (i.type !== 'ingredient' ? '<div class="acts">' + btn('+ Add document', 'open|docnew:coa~lot~' + id) + '</div>' : '') : '') +
        '<h4>Where it is</h4>' + stockLines(here, 'lot') +
        '<h4>Movements</h4>' + movesList(moves) +
        '<div class="acts">' + labelButtons('lot', id) + btn('Trace', 'open|trace:' + id) + (madeRun ? btn('Run ' + madeRun.code, 'open|run:' + madeRun.id) : '') + (caseSize(l.item_id) ? btn('Case label (4×6)', (dymoState.ok ? 'label' : 'printlist') + '|case|' + id) : '') + (total > 0 && !rejected ? btn('Fix cost', 'open|revalue:' + l.item_id + '~' + id) : '') +
        (l.status === 'available' ? btn('Put on hold', 'open|lothold:' + id) + btn('Reject lot', 'open|lotreject:' + id, 'danger') : '') + '</div>';
    },
    action: function (id) {
      var a = S.stock_actions.find(function (x) { return x.id === id; }); if (!a) return '';
      var moves = fetchOnce('action:' + id, sb.from('stock_moves').select('*').eq('action_id', id).order('id'));
      return head(a.summary, '', when(a.at) + ' · ' + (a.actor_email || '') + ' · ' + a.cause) + (a.reason ? '<p class="dsub">Reason: ' + esc(cap(a.reason)) + (a.note ? ' — ' + esc(a.note) : '') + '</p>' : a.note ? '<p class="dsub">' + esc(a.note) + '</p>' : '') +
        '<h4>Movements</h4>' + (moves === null ? '<p class="dsub">Loading…</p>' : moves.length ? moves.map(function (m) {
          var i = item(m.item_id) || {}, l = m.lot_id ? lot(m.lot_id) : null;
          return '<div class="item"><div><b>' + esc((Number(m.qty) > 0 ? '+' : '−') + qtyText(Math.abs(m.qty), i.uom) + ' ' + i.code + (l ? ' lot ' + l.code : '')) + '</b><span class="m">' + esc(((loc(m.location_id) || {}).code || '') + ' · ' + money(m.unit_cost, 4) + ' each') + '</span></div><span></span></div>';
        }).join('') : '<p class="dsub">No differences, so nothing moved.</p>');
    },
    receive: function (arg) {
      var parts = (arg || '').split('~'), itemId = parts[0] || '', locId = parts[1] || (activeLocations()[0] || {}).id;
      return head('Receive stock', '', 'A delivery, or stock you already have (starting stock).') +
        '<form class="f" data-form="receive|x">' +
        lab('Item', '<select class="field" name="item" data-recv-item>' + (itemId ? '' : opt('', 'Choose an item…')) + itemOptions(itemId) + '</select>') +
        lab('From vendor', '<select class="field" name="vendor" data-recv-vendor>' + vendorOptions(itemId ? defaultVendor(itemId) : '') + '</select>') +
        lab('Into', '<select class="field" name="loc">' + locOptions(locId) + '</select>') +
        '<div class="row"><label style="flex:1">Quantity <span data-unit>' + esc(itemId ? UOM_LABEL[(item(itemId) || {}).uom] || '' : '') + '</span><input class="field" name="qty" aria-label="Quantity" inputmode="decimal" required></label>' +
        '<label style="flex:1">Cost per unit<input class="field" name="cost" aria-label="Cost per unit" inputmode="decimal" placeholder="' + esc(itemId ? 'Catalog: ' + money(catalogCost(itemId), 4) : 'Catalog cost') + '"></label></div>' +
        '<div data-food' + (itemId && !usesLots(item(itemId)) ? ' hidden' : '') + '><div class="row"><label style="flex:1">Expiry date<input class="field" name="exp" type="date" aria-label="Expiry date"></label><label style="flex:1">Supplier lot no.<input class="field" name="slot" aria-label="Supplier lot number"></label></div>' +
        lab('POWCHEE lot code (leave empty for a new one)', '<input class="field" name="lot" data-upper="1" autocapitalize="characters" placeholder="e.g. L-261208-01 to add to an existing lot">') +
        lab('Certificate of analysis (optional, or attach it later)', '<input class="field" type="file" name="coa" accept="application/pdf,image/*">') + '</div>' +
        '<label class="ck"><input type="checkbox" name="opening" aria-label="Starting stock"> This is starting stock, not a new delivery</label>' +
        lab('Note', '<input class="field" name="note">') + submitRow('Receive') + '</form>';
    },
    move: function (arg) {
      var p = arg.split('~'), i = item(p[0]) || {}, l = p[1] ? lot(p[1]) : null, from = loc(p[2]) || {};
      var have = (S.stock_on_hand.find(function (s) { return s.item_id === p[0] && (s.lot_id || '') === p[1] && s.location_id === p[2]; }) || {}).qty || 0;
      return head('Move ' + i.code, '', (l ? 'Lot ' + l.code + ' · ' : '') + 'from ' + from.code + ' (' + qtyText(have, i.uom) + ' there)') +
        '<form class="f" data-form="move|' + esc(arg) + '">' + lab('To', '<select class="field" name="to">' + locOptions('', p[2]) + '</select>') +
        lab('Quantity (' + (UOM_LABEL[i.uom] || i.uom) + ')', '<input class="field" name="qty" inputmode="decimal" value="' + esc(Number(have)) + '">') + lab('Note', '<input class="field" name="note">') + submitRow('Move') + '</form>';
    },
    adjust: function (arg) {
      var p = arg.split('~'), i = item(p[0]) || {}, l = p[1] ? lot(p[1]) : null, at = loc(p[2]) || {};
      var have = (S.stock_on_hand.find(function (s) { return s.item_id === p[0] && (s.lot_id || '') === p[1] && s.location_id === p[2]; }) || {}).qty || 0;
      return head('Adjust ' + i.code, '', (l ? 'Lot ' + l.code + ' · ' : '') + at.code + ' (' + qtyText(have, i.uom) + ' there)') +
        '<form class="f" data-form="adjust|' + esc(arg) + '"><div class="row"><label style="flex:1">Change<select class="field" name="dir" aria-label="Change">' + opt('-1', 'Take away') + opt('1', 'Add') + '</select></label>' +
        '<label style="flex:1">Quantity (' + esc(UOM_LABEL[i.uom] || i.uom) + ')<input class="field" name="qty" aria-label="Quantity" inputmode="decimal" required></label></div>' +
        lab('Reason', '<select class="field" name="reason">' + REASONS.map(function (r) { return opt(r[0], r[1]); }).join('') + '</select>') + lab('Note', '<input class="field" name="note">') + submitRow('Save adjustment') + '</form>';
    },
    // Correct the cost of an item's stock (items without lots) or of one lot.
    revalue: function (arg) {
      var p = arg.split('~'), i = item(p[0]) || {}, l = p[1] ? lot(p[1]) : null;
      var lines = l ? linesOfLot(l.id) : linesOfItem(p[0]).filter(function (s) { return !s.lot_id; });
      var q = lines.reduce(function (a, s) { return a + Number(s.qty); }, 0), v = lines.reduce(function (a, s) { return a + Number(s.value); }, 0);
      var dp = i.uom === 'g' ? 4 : 2, cur = l ? Number(l.unit_cost) : q ? v / q : 0, per = i.uom === 'each' ? 'piece' : i.uom;
      return head('Fix cost of ' + i.code, '', (l ? 'Lot ' + l.code + ' · ' : '') + qtyText(q, i.uom) + ' at ' + money(cur, dp) + ' per ' + per + ' · worth ' + money(v)) +
        '<p class="dsub">Changes what the stock you have now is worth. The quantity stays the same. Past receipts, moves and assemblies keep the cost they had.</p>' +
        '<form class="f" data-form="revalue|' + esc(arg) + '">' +
        lab('New cost per ' + per, '<input class="field" name="cost" inputmode="decimal" required placeholder="' + esc(catalogCost(p[0]) ? 'Catalog: ' + money(catalogCost(p[0]), 4) : 'e.g. 0.12') + '">') +
        lab('Note', '<input class="field" name="note" placeholder="Why, e.g. real filament cost">') + submitRow('Save new cost') + '</form>';
    },
    count: function (locId) {
      if (!locId) return head('Count a bin', '', 'Pick the bin you are counting.') + '<div class="item-list">' + activeLocations().map(function (l) { return '<div class="item"><div><b>' + esc(l.code) + '</b><span class="m">' + esc(l.name + ' · ' + linesAt(l.id).length + ' lines') + '</span></div>' + btn('Count', 'open|count:' + l.id) + '</div>'; }).join('') + '</div>';
      var l = loc(locId) || {}, lines = linesAt(locId);
      return head('Count ' + l.code, '', l.name + '. Enter what you see. Only differences are recorded.') +
        (lines.length ? '<form class="f" data-form="count|' + esc(locId) + '">' + lines.map(function (s, k) {
          var i = item(s.item_id) || {}, lt = s.lot_id ? lot(s.lot_id) : null;
          return '<div class="item"><div><b>' + esc(i.code + (lt ? ' · lot ' + lt.code : '')) + '</b><span class="m">' + esc(i.name + ' · books say ' + qtyText(s.qty, i.uom)) + '</span></div><span class="row"><input class="field qty" inputmode="decimal" aria-label="Counted ' + esc(i.code) + '" name="c' + k + '" data-key="' + esc(s.item_id + '~' + (s.lot_id || '')) + '" value="' + esc(Number(s.qty)) + '"> <span class="muted">' + esc(i.uom) + '</span></span></div>';
        }).join('') + lab('Note', '<input class="field" name="note">') + submitRow('Save count') + '</form>' : '<p class="dsub">The books say this bin is empty.</p>') +
        '<div class="acts">' + btn('Found something not listed? Receive it as starting stock', 'open|receive:~' + locId) + '</div>';
    },
    assemble: function (itemId) {
      var prods = S.items.filter(function (i) { return i.type === 'product' && i.status === 'active' && activeRecipe(i.id); });
      var sel = itemId || (prods.find(function (i) { return i.uom === 'kit'; }) || prods[0] || {}).id;
      return head('Assemble', '', 'Build finished units from their recipe. Parts come out of stock, oldest-expiring first; lots on hold are skipped.') +
        '<form class="f" data-form="assemble|x">' + lab('Make', '<select class="field" name="item" data-asm>' + prods.map(function (i) { return opt(i.id, i.code + ' · ' + i.name, i.id === sel); }).join('') + '</select>') +
        '<div class="row"><label style="flex:1">How many<input class="field" name="qty" aria-label="How many" inputmode="numeric" value="1" data-asm></label><label style="flex:1">Put them in<select class="field" name="to" aria-label="Put them in">' + locOptions((S.locations.find(function (l) { return l.kind === 'site' && l.status === 'active'; }) || {}).id) + '</select></label></div>' +
        lab('Take parts from this bin first (optional)', '<select class="field" name="from">' + opt('', 'Anywhere') + locOptions('') + '</select>') +
        '<div id="asm-preview">' + assemblePreview(sel, 1) + '</div>' + lab('Note', '<input class="field" name="note">') + submitRow('Assemble') + '</form>';
    }
  });
  // Vendors: how you order and pay, in a few words; the vendor a receipt defaults to.
  var ORDER_WAY = { online: 'orders online', email: 'emailed POs' }, PAY_WAY = { card: 'card at checkout', invoice: 'invoice' };
  function vendorWays(v) {
    return [ORDER_WAY[v.order_method], v.pay_method === 'invoice' ? 'invoice' + (v.terms ? ' ' + v.terms : '') : PAY_WAY[v.pay_method],
      v.lead_time_days != null ? v.lead_time_days + ' days lead time' : ''].filter(Boolean).join(' · ');
  }
  function placeholderVendor(v) { return !!(v && (v.placeholder || /^Unassigned/i.test(v.name || ''))); }
  function buyVendors() { return S.vendors.filter(function (v) { return v.status === 'active' && !placeholderVendor(v); }).sort(function (a, b) { return a.name.localeCompare(b.name); }); }
  function defaultVendor(itemId) {
    var ok = buyVendors().map(function (v) { return v.id; });
    var vi = S.vendor_items.filter(function (x) { return x.item_id === itemId && x.status === 'active' && ok.indexOf(x.vendor_id) >= 0; });
    return ((vi.find(function (x) { return x.preferred; }) || vi[0]) || {}).vendor_id || '';
  }
  function vendorOptions(sel) { return opt('', 'Not recorded') + buyVendors().map(function (v) { return opt(v.id, v.name, v.id === sel); }).join(''); }
  function catalogCost(itemId) { var it = item(itemId); if (!it) return null; var c = unitCost(it); return c; }
  function availableOf(compId, anyType) {
    return S.stock_on_hand.filter(function (s) {
      var i = item(s.item_id), l = s.lot_id ? lot(s.lot_id) : null;
      return Number(s.qty) > 0 && (!l || l.status === 'available') && (compId ? s.item_id === compId : i && i.type === anyType && i.status === 'active');
    }).reduce(function (a, s) { return a + Number(s.qty); }, 0);
  }
  function assemblePreview(itemId, qty) {
    var r = itemId && activeRecipe(itemId); qty = Number(qty) || 0;
    if (!r) return '';
    return '<h4>Parts for ' + esc(qty) + '</h4>' + linesOf(r.id).map(function (l) {
      var need = Number(l.quantity) * qty, have = availableOf(l.component_item_id, l.component_any), u = uomOf(l);
      return '<div class="item"><div><b>' + esc(compLabel(l)) + '</b><span class="m">need ' + esc(qtyText(need, u)) + ' · available ' + esc(qtyText(have, u)) + '</span></div>' + (have >= need ? pill('OK', 'ok') : pill('Short ' + num(need - have), 'bad')) + '</div>';
    }).join('');
  }
  // Show a bin's contents in its panel.
  var locationPanel = D.location;
  D.location = function (id) {
    var h = locationPanel(id); if (id === 'new' || !h) return h;
    h = h.replace(/<div class="pw-label"[\s\S]*?<\/span><\/div><\/div>/, '<div style="margin:4px 0 10px">' + labelImg('bin', id, 300) + '</div>')
         .replace('<button type="button" class="btn sm " data-a="print">Print label</button>', labelButtons('bin', id));
    return h.replace('<h4>History</h4>', '<h4>In this ' + ((loc(id) || {}).kind === 'site' ? 'warehouse' : 'bin') + '</h4>' + stockLines(linesAt(id), 'loc') +
      '<div class="acts">' + btn('+ Receive here', 'open|receive:~' + id, 'primary') + btn('Count this bin', 'open|count:' + id) + '</div><h4>History</h4>');
  };

  /* ---------------- actions and forms */
  Object.assign(A, {
    lotstart: async function (id) {
      var it = item(id); if (!it) return;
      var have = Number((stockRow(id) || {}).on_hand) || 0;
      if (!confirm('Track ' + it.code + ' by lot?' + (have ? ' The ' + qtyText(have, it.uom) + ' on hand go into one starting lot.' : '') + ' Once it has stock, this can\u2019t be switched back.')) return;
      var r = await stockAction('start_lot_tracking', { p_item: id, p_local_date: localDate() }, 'Track ' + it.code + ' by lot');
      if (!r || r.queued) return;
      queue(['items']);
      toast(it.code + ' is now tracked by lot.' + (r.lot_code ? ' Its stock is in lot ' + r.lot_code + '.' : ''));
      if (r.lot_id) ui.drawer = 'lot:' + r.lot_id;
    },
    discard: function (actionId) { setOutbox(outbox().filter(function (a) { return a.args.p_action !== actionId; })); render(); },
    sendnow: function () { sendOutbox(); },
    scan: async function () {
      var text = await PowcheeScan.open({ accept: function (t) { return !!codeTarget(t); } });
      if (text) A.openCode(text);
    },
    openCode: function (text) {
      var k = codeTarget(text);
      if (!k) return toast('No bin, lot or item has the code ' + text + '.', true);
      ui.drawer = k; render();
    }
  });
  // What a scanned code opens: a bin or warehouse, a lot, or an item's stock.
  function codeTarget(text) {
    var c = String(text || '').trim().toUpperCase();
    var l = S.locations.find(function (x) { return x.code === c; }); if (l) return 'location:' + l.id;
    var lt = S.lots.find(function (x) { return x.code === c; }); if (lt) return 'lot:' + lt.id;
    var i = S.items.find(function (x) { return x.code === c; }); if (i) return 'stockitem:' + i.id;
    return null;
  }
  function done(r, msg, next) { if (!r) return; if (r.queued) { ui.drawer = null; return; } toast(msg + (r.lot_code ? ' Lot ' + r.lot_code + '.' : '')); ui.drawer = next || null; }
  Object.assign(SUBMIT, {
    receive: async function (el) {
      var itemId = val(el, 'item'), it = item(itemId), q = numVal(el, 'qty'), c = numVal(el, 'cost');
      if (!it) return toast('Choose an item.', true);
      if (!q || q <= 0) return toast('Enter a quantity above zero.', true);
      var r = await stockAction('receive_stock', { p_item: itemId, p_location: val(el, 'loc'), p_qty: q, p_unit_cost: c, p_lot_code: usesLots(it) ? (val(el, 'lot') || null) : null,
        p_supplier_lot: usesLots(it) ? (val(el, 'slot') || null) : null, p_expires_on: usesLots(it) ? (val(el, 'exp') || null) : null, p_note: val(el, 'note') || null,
        p_opening: !!val(el, 'opening'), p_local_date: localDate(), p_vendor: val(el, 'vendor') || null }, (val(el, 'opening') ? 'Starting stock ' : 'Receive ') + qtyText(q, it.uom) + ' ' + it.code);
      var coa = el.querySelector('[name=coa]'), coaFile = usesLots(it) && coa && coa.files ? coa.files[0] : null;
      if (r && !r.queued && r.lot_id && coaFile) await addDocument(coaFile, { kind: 'coa', title: 'Certificate of analysis · ' + it.code + ' lot ' + r.lot_code, item_id: itemId, lot_id: r.lot_id });
      done(r, 'Received ' + qtyText(q, it.uom) + ' ' + it.code + '.', r && r.lot_id ? 'lot:' + r.lot_id : 'stockitem:' + itemId);
    },
    move: async function (el, arg) {
      var p = arg.split('~'), it = item(p[0]), q = numVal(el, 'qty');
      if (!q || q <= 0) return toast('Enter a quantity above zero.', true);
      var r = await stockAction('move_stock', { p_item: p[0], p_lot: p[1] || null, p_from: p[2], p_to: val(el, 'to'), p_qty: q, p_note: val(el, 'note') || null }, 'Move ' + qtyText(q, it.uom) + ' ' + it.code);
      done(r, 'Moved.', 'stockitem:' + p[0]);
    },
    adjust: async function (el, arg) {
      var p = arg.split('~'), it = item(p[0]), q = numVal(el, 'qty'), dir = Number(val(el, 'dir'));
      if (!q || q <= 0) return toast('Enter a quantity above zero.', true);
      var r = await stockAction('adjust_stock', { p_item: p[0], p_lot: p[1] || null, p_location: p[2], p_qty: dir * q, p_reason: val(el, 'reason'), p_note: val(el, 'note') || null },
        'Adjust ' + it.code + ' ' + (dir > 0 ? '+' : '−') + qtyText(q, it.uom));
      done(r, 'Adjustment saved.', 'stockitem:' + p[0]);
    },
    revalue: async function (el, arg) {
      var p = arg.split('~'), it = item(p[0]), c = numVal(el, 'cost');
      if (c == null || isNaN(c) || c < 0) return toast('Enter a cost of zero or more.', true);
      var r = await stockAction('revalue_stock', { p_item: p[0], p_lot: p[1] || null, p_unit_cost: c, p_note: val(el, 'note') || null }, 'Fix cost of ' + it.code + ' to ' + money(c, 4));
      var ch = r && !r.queued ? Number(r.value_change) : 0;
      done(r, 'New cost saved. Stock value ' + (ch >= 0 ? 'up ' : 'down ') + money(Math.abs(ch)) + '.', p[1] ? 'lot:' + p[1] : 'stockitem:' + p[0]);
    },
    count: async function (el, locId) {
      var lines = [], bad = false;
      el.querySelectorAll('[data-key]').forEach(function (x) { var k = x.dataset.key.split('~'), v = x.value.trim() === '' ? null : Number(x.value.replace(/,/g, '')); if (v == null || isNaN(v) || v < 0) bad = true; lines.push({ item_id: k[0], lot_id: k[1] || null, qty: v }); });
      if (bad) return toast('Every count must be a number, zero or more.', true);
      var r = await stockAction('count_location', { p_location: locId, p_lines: lines, p_note: val(el, 'note') || null }, 'Count ' + ((loc(locId) || {}).code || ''));
      if (r && !r.queued) { toast(r.differences ? r.differences + (r.differences === 1 ? ' difference recorded.' : ' differences recorded.') : 'Count matches the books. Nothing changed.'); ui.drawer = 'location:' + locId; }
      else if (r) ui.drawer = null;
    },
    assemble: async function (el) {
      var itemId = val(el, 'item'), it = item(itemId), q = numVal(el, 'qty');
      if (!q || q <= 0 || q !== Math.floor(q)) return toast('Enter a whole number above zero.', true);
      var r = await stockAction('assemble', { p_item: itemId, p_qty: q, p_to: val(el, 'to'), p_from: val(el, 'from') || null, p_note: val(el, 'note') || null, p_local_date: localDate() }, 'Assemble ' + qtyText(q, it.uom) + ' ' + it.code);
      done(r, 'Assembled ' + qtyText(q, it.uom) + ' ' + it.code + '.' + (r && r.lot_id ? ' It is on hold until you release it.' : ''), r && r.lot_id ? 'lot:' + r.lot_id : 'stockitem:' + itemId);
    }
  });
  // Live form helpers: the receive form follows the chosen item; the assemble form shows its parts.
  document.addEventListener('change', function (e) {
    var f = e.target.form; if (!f) return;
    if (e.target.hasAttribute('data-recv-item')) {
      var it = item(e.target.value) || {}; f.querySelector('[data-unit]').textContent = UOM_LABEL[it.uom] || '';
      f.querySelector('[data-food]').hidden = !usesLots(it);
      f.querySelector('[name=cost]').placeholder = it.id ? 'Catalog: ' + money(catalogCost(it.id), 4) : 'Catalog cost';
      var vs = f.querySelector('[data-recv-vendor]'); if (vs && it.id) vs.value = defaultVendor(it.id);
    }
    if (e.target.hasAttribute('data-asm')) $('#asm-preview').innerHTML = assemblePreview(val(f, 'item'), val(f, 'qty'));
  });
  document.addEventListener('input', function (e) { if (e.target.hasAttribute && e.target.hasAttribute('data-asm') && e.target.form) $('#asm-preview').innerHTML = assemblePreview(val(e.target.form, 'item'), val(e.target.form, 'qty')); });


  /* ================================================================ LABELS AND THE PRINT LIST (phase 2, step 6) */
  var dymoState = { ok: false, printers: [] };
  function refreshDymo() { if (!window.PowcheeLabels) return; PowcheeLabels.refresh().then(function (st) { dymoState = st; render(); }); }
  function printerFor(sz) {
    var saved = localStorage.getItem(KEY + 'printer:' + sz);
    if (saved && dymoState.printers.some(function (p) { return p.name === saved; })) return saved;
    var want = sz === 'large' ? /4XL/i : /Wireless/i, p = dymoState.printers.find(function (x) { return want.test(x.model) && x.connected; }) || dymoState.printers.find(function (x) { return want.test(x.model); });
    return p ? p.name : (dymoState.printers[0] || {}).name;
  }
  function caseSize(itemId) { var p = S.pack_sizes.find(function (x) { return x.item_id === itemId && x.status === 'active' && /case/i.test(x.name); }); return p ? Number(p.quantity) : null; }
  function labelData(kind, refId) {
    if (kind === 'bin') { var l = loc(refId); if (!l) return null; var site = loc(l.parent_id); return { code: l.code, name: l.name, place: site ? site.name : '' }; }
    var lt = lot(refId); if (!lt) return null; var i = item(lt.item_id) || {};
    if (kind === 'case') { var n = caseSize(i.id); return { code: lt.code, lot: lt.code, name: i.name, itemCode: i.code, expires: lt.expires_on, caseText: n ? 'Case of ' + n + ' pouches' : 'Case' }; }
    return { code: lt.code, name: i.name, itemCode: i.code, expires: lt.expires_on };
  }
  function labelImg(kind, refId, width) {
    var d = labelData(kind, refId); if (!d || !window.PowcheeLabels) return '';
    return '<img class="label-preview" alt="Label preview" style="width:' + (width || 260) + 'px;border:1px solid var(--line);border-radius:6px;display:block" src="' + PowcheeLabels.draw(kind, d).toDataURL('image/png') + '">';
  }
  function labelButtons(kind, refId) {
    var mac = dymoState.ok;
    return mac ? btn('Print label', 'label|' + kind + '|' + refId, 'primary') + btn('Add to print list', 'printlist|' + kind + '|' + refId)
               : btn('Add to print list', 'printlist|' + kind + '|' + refId, 'primary');
  }
  async function printNow(kind, refId, copies) {
    var d = labelData(kind, refId); if (!d) return false;
    var sz = PowcheeLabels.size(kind), name = printerFor(sz);
    if (!name) { toast('No DYMO printer found.', true); return false; }
    try { await PowcheeLabels.print(name, kind, PowcheeLabels.draw(kind, d), copies || 1); toast('Printing on ' + name + '.'); return true; }
    catch (e) { toast(e.message || String(e), true); return false; }
  }
  Object.assign(A, {
    label: function (kind, refId) { printNow(kind, refId, 1); },
    printlist: async function (kind, refId) {
      if (await write(sb.from('print_list').insert({ label: kind, ref_id: refId }), causeName(), ['print_list'])) toast('Added to the print list. Print it from the Mac.');
    },
    plremove: async function (id) { await write(sb.from('print_list').delete().eq('id', id), causeName(), ['print_list']); },
    plprint: async function () {
      var open = S.print_list.filter(function (r) { return !r.printed_at; });
      for (var k = 0; k < open.length; k++) {
        if (!(await printNow(open[k].label, open[k].ref_id, open[k].copies))) break;
        await write(sb.from('print_list').update({ printed_at: new Date().toISOString() }).eq('id', open[k].id), causeName());
      }
      queue(['print_list']);
    },
    pldialog: function (sz) {
      var open = S.print_list.filter(function (r) { return !r.printed_at && PowcheeLabels.size(r.label) === sz; }), cs = [];
      open.forEach(function (r) { var d = labelData(r.label, r.ref_id); if (d) for (var c = 0; c < r.copies; c++) cs.push(PowcheeLabels.draw(r.label, d)); });
      if (!cs.length) return toast('Nothing of that size on the list.');
      if (!PowcheeLabels.dialog(cs, open[0].label)) toast('Allow pop-ups for POWCHEE OS to print this way.', true);
    },
    setprinter: function () {}, // set by the change handler below
    dymocheck: function () { refreshDymo(); toast('Checking for DYMO printers…'); }
  });
  document.addEventListener('change', function (e) {
    if (e.target.dataset && e.target.dataset.printer) { localStorage.setItem(KEY + 'printer:' + e.target.dataset.printer, e.target.value); toast('Printer saved for this computer.'); }
    if (e.target.dataset && e.target.dataset.copies) {
      var v = Math.max(1, Math.min(100, parseInt(e.target.value, 10) || 1));
      write(sb.from('print_list').update({ copies: v }).eq('id', e.target.dataset.copies), causeName(), ['print_list']);
    }
  });
  /* ================================================================ PRODUCTION (phase 3)
   * A run is one thing being made: a powder batch, a toy print job or a pack-out. Runs are
   * written only by database actions (plan_run, save_run, finish_run, undo_run, cancel_run).
   * The lines of a run (what it used, what it made) are fetched when its panel opens.
   */
  var RUN_KIND = { batch: 'Powder batch', print: 'Toy print job', pack: 'Pack-out' };
  var RUN_STATUS = { planned: ['Planned', 'warn'], in_progress: ['In progress', 'warn'], finished: ['Finished', 'ok'], undone: ['Undone', ''], cancelled: ['Cancelled', ''] };
  var MACHINE_KIND = { printer: '3D printer', filler: 'Stick filler', other: 'Other' };
  // A powder batch that isn't finished opens on its weigh screen.
  function runOpen(r) { return (r.kind === 'batch' || r.kind === 'pack') && (r.status === 'planned' || r.status === 'in_progress'); }
  // What a run used and made, read when its panel opens.
  function runLines(id) {
    return Promise.all([sb.from('run_outputs').select('*').eq('run_id', id).order('line_no'), sb.from('run_inputs').select('*').eq('run_id', id).order('line_no')])
      .then(function (a) { return a[0].error || a[1].error ? { error: a[0].error || a[1].error } : { data: { outputs: a[0].data, inputs: a[1].data } }; });
  }
  function runPill(r) { var x = RUN_STATUS[r.status] || [r.status, '']; return pill(x[0], x[1]); }
  F.machine = function () { return [{ k: 'name', label: 'Name', req: true, ph: 'e.g. Bambu A1 #1' }, { k: 'kind', label: 'Kind', type: 'select', opts: Object.keys(MACHINE_KIND).map(function (k) { return [k, MACHINE_KIND[k]]; }) }, { k: 'notes', label: 'Notes', type: 'textarea' }]; };
  PAGES.push(
    { id: 'runs', grp: 'Production', name: 'Runs', title: 'Production runs', eyebrow: 'Production', sub: 'Everything you make: powder batches, toy print jobs and pack-out. A finished run can’t be edited. It can be undone while what it made is still untouched.', view: function () {
      var t = ui.tab.runs || 'all', list = S.runs.filter(function (r) { return t === 'all' || (t === 'open' ? r.status === 'planned' || r.status === 'in_progress' : r.kind === t); });
      var open = S.runs.filter(function (r) { return r.status === 'planned' || r.status === 'in_progress'; }).length;
      return '<div class="grid">' + card('Runs', open ? open + ' not finished yet' : 'Newest first', tbl(['Run', 'Makes', 'Kind', 'Made on', 'Machine', ''], list.map(function (r) {
        return [r.code, r.summary || '—', RUN_KIND[r.kind] || r.kind, r.made_on || '—', (by('machines', r.machine_id) || {}).name || '—', R(runPill(r))];
      }), { empty: 'No runs yet. Plan a powder batch, record a print job, or assemble kits from Stock.', open: function (i) { return runOpen(list[i]) ? 'batch:' + list[i].id : 'run:' + list[i].id; }, dim: function (i) { return list[i].status === 'undone' || list[i].status === 'cancelled'; } }),
        { tools: btn('+ Powder batch', 'batchnew', 'primary') + btn('+ Pack-out', 'packnew', 'primary') + btn('+ Print job', 'printjob', 'primary') + tabs('runs', ['all', 'open', 'batch', 'print', 'pack'], ['All', 'Not finished', 'Batches', 'Print jobs', 'Pack-out']) }) +
        (t === 'batch' || t === 'all' ? batchResultsCard() : '') + '</div>';
    } },
    { id: 'machines', grp: 'Production', name: 'Machines', title: 'Machines', eyebrow: 'Production', sub: 'Your printers and your stick filler. A run records which machine made it.', view: function () {
      var list = S.machines.slice().sort(function (a, b) { return a.name < b.name ? -1 : 1; });
      return '<div class="grid">' + card('Machines', list.filter(function (m) { return m.status === 'active'; }).length + ' active', tbl(['Machine', 'Kind', 'Runs', ''], list.map(function (m) {
        return [m.name, MACHINE_KIND[m.kind] || m.kind, String(S.runs.filter(function (r) { return r.machine_id === m.id; }).length), R(m.status === 'archived' ? pill('Archived') : '')];
      }), { empty: 'No machines yet. Add your printers and your stick filler.', open: function (i) { return 'machine:' + list[i].id; }, dim: function (i) { return list[i].status === 'archived'; } }), { tools: btn('+ New machine', 'new|machine|', 'primary') }) + '</div>';
    } });
  Object.assign(D, {
    machine: function (id) {
      var isNew = id === 'new', m = isNew ? { kind: 'printer' } : by('machines', id); if (!m) return '';
      var h = head(isNew ? 'New machine' : m.name, isNew ? '' : pill(m.status === 'archived' ? 'Archived' : 'Active'), isNew ? '' : MACHINE_KIND[m.kind] || m.kind);
      h += form(F.machine(), m, 'machine|' + (isNew ? 'new' : m.id));
      if (isNew) return h;
      return h + historyOf('machines', m.id) + '<div class="acts">' + archiveBtn('machines', m) + '</div>';
    },
    run: function (id) {
      var r = by('runs', id); if (!r) return '';
      var d = fetchOnce('run:' + id, runLines(id));
      var m = by('machines', r.machine_id), done = r.status === 'finished' || r.status === 'undone';
      var h = head('Run ' + r.code, runPill(r), [RUN_KIND[r.kind] || r.kind, r.made_on ? 'made ' + r.made_on : 'not finished', m ? m.name : '', r.operator || ''].filter(Boolean).join(' · ')) +
        (r.plate_id && by('plates', r.plate_id) ? '<p class="dsub">Plate: ' + esc(by('plates', r.plate_id).name) + '</p>' : '') +
        (r.notes ? '<p class="dsub">' + esc(r.notes) + '</p>' : '');
      if (d === null) return h + '<p class="dsub">Loading…</p>';
      if (!d.outputs) return h + '<p class="dsub">Couldn’t load this run’s lines. Check the connection and open it again.</p>';
      h += '<h4>' + (done ? 'Made' : 'Making') + '</h4>' + (d.outputs.map(function (o) {
        var i = item(o.item_id) || {}, l = o.lot_id ? lot(o.lot_id) : null, where = loc(o.location_id) || {};
        var sub = [done ? qtyText(o.good_qty, i.uom) + ' good' : 'plan ' + qtyText(o.planned_qty, i.uom)].concat(Number(o.rejected_qty) ? [qtyText(o.rejected_qty, i.uom) + (r.kind === 'print' ? ' failed' : ' rejected')] : [])
          .concat(where.code ? ['into ' + where.code] : []).concat(l ? ['lot ' + l.code] : []).concat(o.unit_cost != null ? [money(o.unit_cost, 4) + ' each'] : []).concat(o.expires_on ? ['best by ' + o.expires_on] : []);
        return '<div class="item"><div><b>' + esc(i.code + ' · ' + i.name) + '</b><span class="m">' + esc(sub.join(' · ')) + '</span></div><span class="row">' + (l ? btn('Lot', 'open|lot:' + l.id) : '') + '</span></div>';
      }).join('') || '<p class="dsub">Nothing yet.</p>');
      h += '<h4>' + (done ? 'Used' : 'Will use') + '</h4>' + (d.inputs.map(function (n) {
        var i = n.item_id ? item(n.item_id) || {} : { code: 'Any ' + (ONE[n.component_any] || n.component_any), name: '' }, l = n.lot_id ? lot(n.lot_id) : null, where = loc(n.location_id) || {};
        var short = !n.location_id && Number(n.planned_qty) > 0;
        var sub = [done ? qtyText(n.actual_qty || 0, i.uom || 'each') : 'plan ' + qtyText(n.planned_qty, i.uom || 'each')].concat(done && Number(n.planned_qty) !== Number(n.actual_qty || 0) ? [Number(n.planned_qty) ? 'planned ' + qtyText(n.planned_qty, i.uom || 'each') : 'extra lot'] : [])
          .concat(where.code ? ['from ' + where.code] : []).concat(n.unit_cost != null ? [money(n.unit_cost, 4) + ' each'] : []);
        return '<div class="item"><div><b>' + esc(i.code + (l ? ' · lot ' + l.code : '')) + '</b><span class="m">' + esc(sub.join(' · ')) + '</span></div><span class="row">' + (short ? pill('Short', 'bad') : l ? btn('Lot', 'open|lot:' + l.id) : '') + '</span></div>';
      }).join('') || '<p class="dsub">Nothing yet.</p>');
      if (r.checks && r.checks.length) h += '<h4>Checks</h4>' + r.checks.map(function (c) { return '<div class="item"><div><b>' + esc(c.label) + '</b></div>' + pill(c.ok ? 'OK' : 'Not ticked', c.ok ? 'ok' : 'warn') + '</div>'; }).join('');
      if (r.input_cost != null) h += '<p class="dsub">Cost of what it used ' + esc(money(r.input_cost)) + ' · labor ' + esc(money(r.labor_cost)) + (r.waste_qty != null ? ' · waste ' + esc(num(r.waste_qty) + (r.kind === 'print' || r.kind === 'batch' ? ' g' : '')) + (r.waste_note ? ' (' + esc(r.waste_note) + ')' : '') : '') + '</p>';
      var br = r.kind === 'batch' && r.status === 'finished' ? S.batch_results.find(function (b) { return b.run_id === id; }) : null;
      if (br) h += '<p class="dsub">' + esc(batchYieldText(br)) + '</p>';
      return h + '<div class="acts">' + (runOpen(r) ? btn(r.kind === 'pack' ? 'Continue pack-out' : 'Continue batch', 'open|batch:' + id, 'primary') : '') +
        ((r.kind === 'batch' || r.kind === 'pack') && done ? btn(r.kind === 'pack' ? 'Pack-out record' : 'Batch record', 'batchrecord|' + id) : '') + (r.status === 'finished' ? btn('Undo run', 'runundo|' + id, 'danger') : '') + (r.status === 'planned' || r.status === 'in_progress' ? btn('Cancel run', 'runcancel|' + id, 'danger') : '') + (r.action_id ? btn('Stock movements', 'open|action:' + r.action_id) : '') + '</div>';
    }
  });
  Object.assign(A, {
    runundo: async function (id) {
      var r = by('runs', id); if (!r) return;
      if (!confirm('Undo run ' + r.code + '? What it made leaves stock and what it used comes back.')) return;
      var res = await stockAction('undo_run', { p_run: id, p_note: null }, 'Undo run ' + r.code);
      if (res && !res.queued) toast('Run ' + r.code + ' undone.');
    },
    runcancel: async function (id) {
      var r = by('runs', id); if (!r) return;
      var res; try { res = await sb.rpc('cancel_run', { p_run: id }).setHeader('x-cause', causeName()); } catch (e) { res = { error: e }; }
      if (res.error) return toast(res.error.message, true);
      queue(['runs']); toast('Run ' + r.code + ' cancelled.');
    }
  });
  SUBMIT.machine = async function (el, id) {
    var r = readForm(el, F.machine()); if (r.missing.length) return toast('Please fill in: ' + r.missing.join(', '), true);
    if (id === 'new') { var res = await write(sb.from('machines').insert(r.values).select().single(), CAUSE, ['machines']); if (res) { toast(r.values.name + ' added.'); ui.drawer = 'machine:' + res.id; } }
    else if (await write(sb.from('machines').update(r.values).eq('id', id), CAUSE, ['machines'])) toast('Saved.');
  };

  /* ================================================================ QUALITY (phase 3, step 4)
   * Each item can have a check list. A lot takes a copy of it when the lot is made. A lot on
   * hold is released only when every required check has passed; a lot can be put back on hold
   * with a reason, or rejected for good, which writes off its stock. All of it goes through
   * database actions (record_lot_check, release_lot, hold_lot, reject_lot).
   */
  var CHECK_KIND = { pass_fail: 'Pass or fail', number: 'Number', note: 'Note' };
  function itemChecks(itemId) { return S.item_checks.filter(function (c) { return c.item_id === itemId && c.status === 'active'; }).sort(function (a, b) { return a.line_no - b.line_no; }); }
  function lotChecks(lotId) { return S.lot_checks.filter(function (c) { return c.lot_id === lotId; }).sort(function (a, b) { return a.line_no - b.line_no; }); }
  function lotPill(l) { return l.status === 'hold' ? pill('On hold', 'warn') : l.status === 'rejected' ? pill('Rejected', 'bad') : pill('Available', 'ok'); }
  // Checks can be recorded while a lot is on hold, or on a lot that was never held and released.
  function lotOpen(l) { return l.status === 'hold' || (l.status === 'available' && !l.released_at); }
  function checkRule(c) {
    var u = c.unit ? ' ' + c.unit : '', r = CHECK_KIND[c.kind] || c.kind;
    if (c.kind === 'number') r += c.min_value != null && c.max_value != null ? ' from ' + num(c.min_value) + ' to ' + num(c.max_value) + u : c.min_value != null ? ', at least ' + num(c.min_value) + u : c.max_value != null ? ', at most ' + num(c.max_value) + u : ', any value' + (u ? ' in' + u : '');
    return r + (c.required ? ' · required' : ' · optional');
  }
  // Where a lot's required checks stand, in a few words.
  function checkState(lotId) {
    var req = lotChecks(lotId).filter(function (c) { return c.required; }), failed = req.filter(function (c) { return c.checked_at && !c.passed; }).length, done = req.filter(function (c) { return c.checked_at && c.passed; }).length;
    return { ready: failed === 0 && done === req.length, text: !req.length ? 'No required checks' : failed ? failed + ' failed' : done === req.length ? 'All ' + req.length + ' passed' : done + ' of ' + req.length + ' done' };
  }
  function lotQuality(l) {
    if (l.status === 'rejected') return 'Rejected' + (l.rejected_at ? ' ' + when(l.rejected_at) : '') + (l.rejected_by_email ? ' by ' + l.rejected_by_email : '') + ': ' + (l.reject_reason || 'no reason given') + '. It can’t be released or used.';
    if (l.status === 'hold') return 'On hold: ' + (l.hold_reason || 'waiting for its checks') + '. It can’t be used or packed until it is released.';
    return l.released_at ? 'Released ' + when(l.released_at) + (l.released_by_email ? ' by ' + l.released_by_email : '') + '.' : '';
  }
  function checkRow(c, open) {
    var done = c.checked_at != null, res = !done ? pill('Not checked', 'warn') : c.passed ? pill('Passed', 'ok') : pill('Failed', 'bad');
    var got = done ? [c.kind === 'number' ? num(c.value) + (c.unit ? ' ' + c.unit : '') : '', c.note || '', (c.checked_by_email ? c.checked_by_email + ' ' : '') + when(c.checked_at)].filter(Boolean).join(' · ') : '';
    var ctl = '';
    if (open && c.kind === 'pass_fail') ctl = btn('Pass', 'lotcheck|' + c.id + '|1', done && c.passed ? 'primary' : '') + btn('Fail', 'lotcheck|' + c.id + '|0', done && !c.passed ? 'danger' : '');
    else if (open) ctl = '<form class="row" data-form="lotcheckval|' + c.id + '" style="margin:0">' +
      (c.kind === 'number' ? '<input class="field qty" style="width:90px" inputmode="decimal" name="v" aria-label="' + esc(c.name) + '" placeholder="' + esc(c.unit || 'number') + '" value="' + esc(done && c.value != null ? Number(c.value) : '') + '">'
        : '<input class="field" style="flex:1;min-width:0" name="v" aria-label="' + esc(c.name) + '" placeholder="note" value="' + esc(c.note || '') + '">') + '<button class="btn sm" type="submit">Save</button></form>';
    return '<div class="item wide"><div><b>' + esc(c.name) + ' ' + res + '</b><span class="m">' + esc(checkRule(c) + (got ? ' · ' + got : '')) + '</span></div>' + (ctl ? '<span class="row">' + ctl + '</span>' : '') + '</div>';
  }
  function heldLots() { return S.lots.filter(function (l) { return l.status === 'hold' && linesOfLot(l.id).length; }).sort(function (a, b) { return a.code < b.code ? -1 : 1; }); }
  // One quality action. Returns the database's answer, or null when it refuses (the reason is shown).
  async function qcall(fn, args) {
    var res; try { res = await sb.rpc(fn, args).setHeader('x-cause', causeName()); } catch (e) { res = { error: e }; }
    if (res.error) { toast(isNetwork(res.error) ? 'No signal. Try again when you are back online.' : res.error.message, true); return null; }
    queue(['lots', 'lot_checks', 'stock_by_item']);
    return res.data || {};
  }
  PAGES.push({ id: 'quality', grp: 'Quality', name: 'Lot checks', title: 'Quality', eyebrow: 'Quality', sub: 'Lots waiting for their checks, and the check list each item follows. A lot on hold can’t be used or packed until it is released.', view: function () {
    var held = heldLots(), rej = S.lots.filter(function (l) { return l.status === 'rejected'; }).sort(function (a, b) { return (a.rejected_at || '') < (b.rejected_at || '') ? 1 : -1; });
    var t = ui.tab.quality || 'made', kinds = t === 'made' ? { stick: 1, product: 1, toy: 1 } : { ingredient: 1, packaging: 1, filament: 1 };
    var list = S.items.filter(function (i) { return i.status === 'active' && kinds[i.type] && (usesLots(i) || itemChecks(i.id).length); }).sort(function (a, b) { return a.type === b.type ? byCode(a, b) : a.type < b.type ? -1 : 1; });
    var withList = S.items.filter(function (i) { return i.status === 'active' && itemChecks(i.id).length; }).length;
    return kpis([['Waiting for release', String(held.length), held.length ? 'Lots on hold with stock' : 'Nothing on hold'], ['Ready to release', String(held.filter(function (l) { return checkState(l.id).ready; }).length), 'Every required check passed'], ['Rejected', String(rej.length), 'Lots written off'], ['Check lists', String(withList), 'Items with checks']]) +
      '<div class="grid">' + card('Waiting for release', 'Lots on hold, with what they still need', tbl(['Lot', 'Item', 'In stock', 'Checks', 'Why'], held.map(function (l) {
        var i = item(l.item_id) || {}, q = linesOfLot(l.id).reduce(function (a, s) { return a + Number(s.qty); }, 0), st = checkState(l.id);
        return [l.code, i.code + ' · ' + i.name, qtyText(q, i.uom), R(pill(st.text, st.ready ? 'ok' : /failed/.test(st.text) ? 'bad' : 'warn')), l.hold_reason || 'New, waiting for its checks'];
      }), { empty: 'Nothing is on hold.', open: function (k) { return 'lot:' + held[k].id; } })) +
      card('Check lists', 'What gets checked on each new lot of an item', tbl(['Item', 'Name', 'Checks'], list.map(function (i) {
        var cs = itemChecks(i.id);
        return [i.code, i.name, cs.length ? cs.map(function (c) { return c.name + (c.required ? '' : ' (optional)'); }).join(', ') : '—'];
      }), { empty: 'No items here are tracked by lot.', open: function (k) { return 'checklist:' + list[k].id; } }), { tools: tabs('quality', ['made', 'bought'], ['Made here', 'Bought']) }) +
      (rej.length ? card('Rejected lots', 'Written off for good, newest first', tbl(['Lot', 'Item', 'Rejected', 'Reason'], rej.slice(0, 30).map(function (l) {
        var i = item(l.item_id) || {}; return [l.code, i.code + ' · ' + i.name, l.rejected_at ? when(l.rejected_at) : '—', l.reject_reason || '—'];
      }), { open: function (k) { return 'lot:' + rej[k].id; } })) : '') + '</div>';
  } });
  Object.assign(D, {
    checklist: function (itemId) {
      var i = item(itemId); if (!i) return '';
      var cs = itemChecks(itemId);
      return head('Checks for ' + i.code, '', i.name + '. Each new lot of this item gets a copy of this list. Lots already made keep the checks they had.') +
        (cs.length ? cs.map(function (c) { return '<div class="item"><div><b>' + esc(c.name) + '</b><span class="m">' + esc(checkRule(c) + (c.notes ? ' · ' + c.notes : '')) + '</span></div>' + btn('Remove', 'status|item_checks|' + c.id + '|archived', 'danger') + '</div>'; }).join('') : '<p class="dsub">No checks yet. Without required checks, a lot of this item can be released straight away.</p>') +
        '<h4>Add a check</h4><form class="f" data-form="checkadd|' + esc(itemId) + '">' +
        lab('What to check', '<input class="field" name="name" required placeholder="e.g. Seal holds, no leaks">') +
        '<div class="row"><label style="flex:1">Answer<select class="field" name="kind" aria-label="Answer">' + Object.keys(CHECK_KIND).map(function (k) { return opt(k, CHECK_KIND[k]); }).join('') + '</select></label>' +
        '<label style="flex:1">Unit (for a number)<input class="field" name="unit" aria-label="Unit" placeholder="e.g. g"></label></div>' +
        '<div class="row"><label style="flex:1">Lowest that passes<input class="field" name="min" aria-label="Lowest that passes" inputmode="decimal" placeholder="number only"></label>' +
        '<label style="flex:1">Highest that passes<input class="field" name="max" aria-label="Highest that passes" inputmode="decimal" placeholder="number only"></label></div>' +
        '<label class="ck"><input type="checkbox" name="required" checked> Required before a lot can be released</label>' + submitRow('Add check') + '</form>';
    },
    lothold: function (id) {
      var l = lot(id); if (!l) return '';
      return head('Put lot ' + l.code + ' on hold', '', 'On hold, the lot can’t be used or packed. Its checks open again, and it needs releasing afterward.') +
        '<form class="f" data-form="lothold|' + esc(id) + '">' + lab('Why', '<input class="field" name="reason" required placeholder="e.g. customer complaint, recheck the seal">') + submitRow('Put on hold') + '</form>';
    },
    lotreject: function (id) {
      var l = lot(id); if (!l) return '';
      var i = item(l.item_id) || {}, here = linesOfLot(id), q = here.reduce(function (a, s) { return a + Number(s.qty); }, 0), v = here.reduce(function (a, s) { return a + Number(s.value); }, 0);
      return head('Reject lot ' + l.code, '', i.code + ' · ' + i.name) +
        '<p class="dsub">' + esc(q > 0 ? 'The ' + qtyText(q, i.uom) + ' in stock, worth ' + money(v) + ', will be written off.' : 'Nothing of this lot is in stock, so nothing is written off.') + ' A rejected lot can never be released, used or added to. This can’t be undone.</p>' +
        '<form class="f" data-form="lotreject|' + esc(id) + '">' + lab('Why', '<input class="field" name="reason" required placeholder="e.g. seals leaking, failed fill weight">') +
        '<div class="acts"><button class="btn danger" type="submit">Reject lot</button>' + btn('Cancel', 'open|lot:' + id) + '</div></form>';
    }
  });
  Object.assign(A, {
    lotcheck: async function (id, v) { await qcall('record_lot_check', { p_check: id, p_passed: v === '1' }); },
    lotrelease: async function (id) { var l = lot(id) || {}, r = await qcall('release_lot', { p_lot: id }); if (r) toast('Lot ' + l.code + ' released. It can be used now.'); }
  });
  Object.assign(SUBMIT, {
    lotcheckval: async function (el, id) {
      var c = by('lot_checks', id); if (!c) return;
      var v = val(el, 'v');
      if (c.kind === 'number') { var n = Number(v.replace(/,/g, '')); if (v === '' || isNaN(n)) return toast('Enter the number for “' + c.name + '”.', true); await qcall('record_lot_check', { p_check: id, p_value: n }); }
      else { if (!v) return toast('Write the note for “' + c.name + '”.', true); await qcall('record_lot_check', { p_check: id, p_note: v }); }
    },
    lothold: async function (el, id) {
      var reason = val(el, 'reason'); if (!reason) return toast('Say why the lot is going on hold.', true);
      var r = await qcall('hold_lot', { p_lot: id, p_reason: reason }); if (r) { toast('Lot ' + r.code + ' is on hold.'); ui.drawer = 'lot:' + id; }
    },
    lotreject: async function (el, id) {
      var l = lot(id) || {}, reason = val(el, 'reason'); if (!reason) return toast('Say why the lot is rejected.', true);
      if (!confirm('Reject lot ' + l.code + ' for good? This can’t be undone.')) return;
      var r = await stockAction('reject_lot', { p_lot: id, p_reason: reason }, 'Reject lot ' + l.code);
      if (!r) return;
      queue(['lot_checks']);
      if (!r.queued) toast('Lot ' + l.code + ' rejected.' + (Number(r.written_off) > 0 ? ' ' + money(r.value) + ' of stock written off.' : ''));
      ui.drawer = 'lot:' + id;
    },
    checkadd: async function (el, itemId) {
      var name = val(el, 'name'), kind = val(el, 'kind'), mn = numVal(el, 'min'), mx = numVal(el, 'max');
      if (!name) return toast('Say what to check.', true);
      if (kind !== 'number' && (mn != null || mx != null)) return toast('Only a number check has a lowest and highest.', true);
      if ((mn != null && isNaN(mn)) || (mx != null && isNaN(mx)) || (mn != null && mx != null && mn > mx)) return toast('The lowest must be a number no higher than the highest.', true);
      if (itemChecks(itemId).some(function (c) { return c.name.toLowerCase() === name.toLowerCase(); })) return toast('This item already has that check.', true);
      var row = { item_id: itemId, name: name, kind: kind, required: !!val(el, 'required'), min_value: mn, max_value: mx, unit: kind === 'number' ? (val(el, 'unit') || null) : null };
      if (await write(sb.from('item_checks').insert(row), CAUSE, ['item_checks', 'lot_checks'])) toast('Check added.');
    }
  });

  /* ================================================================ TOY PRINT JOBS (phase 3, step 3)
   * A print job is a run of kind 'print', recorded after the plate comes off the printer:
   * good and failed pieces per character, and the grams each spool really used. The database
   * action record_print_job writes and finishes it in one step: filament leaves the spools,
   * good toys arrive as one lot per character, and each toy gets its real cost.
   * Plates are saved print setups that fill the form in.
   */
  var PJ_CHECKS = ['No sharp edges', 'No loose parts', 'Colors correct'];
  var pjDraft = null;                    // what has been typed into the print job form, kept across redraws
  function byCode(a, b) { return a.code < b.code ? -1 : 1; }
  function toys() { return S.items.filter(function (i) { return i.type === 'toy' && i.status === 'active'; }).sort(byCode); }
  function filaments() { return S.items.filter(function (i) { return i.type === 'filament' && i.status === 'active'; }).sort(byCode); }
  function printers() { return S.machines.filter(function (m) { return m.status === 'active' && m.kind === 'printer'; }).sort(function (a, b) { return a.name < b.name ? -1 : 1; }); }
  // A spool is a lot of filament sitting in a bin.
  function spools() {
    return S.stock_on_hand.filter(function (s) { var i = item(s.item_id); return i && i.type === 'filament' && Number(s.qty) > 0; })
      .sort(function (a, b) { var x = item(a.item_id).code + ' ' + ((lot(a.lot_id) || {}).code || ''), y = item(b.item_id).code + ' ' + ((lot(b.lot_id) || {}).code || ''); return x < y ? -1 : 1; });
  }
  function spoolKey(s) { return s.item_id + '~' + (s.lot_id || '') + '~' + s.location_id; }
  function spoolCost(s) { var l = s.lot_id ? lot(s.lot_id) : null; return l && l.unit_cost != null ? Number(l.unit_cost) : Number(s.qty) ? Number(s.value) / Number(s.qty) : 0; }
  // Where a toy's good pieces go: the bin that already holds it, else the bin named after it.
  function toyBin(itemId) {
    var have = linesOfItem(itemId).sort(function (a, b) { return Number(b.qty) - Number(a.qty); })[0]; if (have) return have.location_id;
    var want = 'BIN-' + String((item(itemId) || {}).code || '').replace(/^(TOY|STK)-/, ''), all = activeLocations();
    var l = all.find(function (x) { return x.code === want; }) || all.find(function (x) { return x.kind === 'bin'; }) || all[0];
    return l ? l.id : '';
  }
  // Grams in one piece: the plate's figure, else the filament in the toy's recipe. It only shares cost on a mixed plate.
  function gramsEach(itemId, plate) {
    var p = plate && (plate.toys || []).find(function (t) { return t.item_id === itemId; });
    if (p && Number(p.grams_each) > 0) return Number(p.grams_each);
    var r = activeRecipe(itemId); if (!r) return null;
    var g = linesOf(r.id).reduce(function (a, l) { var c = item(l.component_item_id); return a + (c && c.type === 'filament' ? Number(l.quantity) : 0); }, 0);
    return g > 0 ? g : null;
  }
  function plateText(p) {
    return { toys: (p.toys || []).map(function (x) { return x.qty + ' ' + ((item(x.item_id) || {}).code || '?'); }).join(', ') || '—',
      filament: (p.filament || []).map(function (x) { return num(x.grams) + ' g ' + ((item(x.item_id) || {}).name || '?'); }).join(', ') || '—' };
  }
  PAGES.push({ id: 'plates', grp: 'Production', name: 'Plates', title: 'Plates', eyebrow: 'Production', sub: 'Saved print setups: which toys a plate prints and the filament it should use. Pick a plate when you record a print job and the form fills itself in.', view: function () {
    var list = S.plates.slice().sort(function (a, b) { return a.name < b.name ? -1 : 1; });
    return '<div class="grid">' + card('Plates', list.filter(function (p) { return p.status === 'active'; }).length + ' active', tbl(['Plate', 'Prints', 'Filament expected', 'Printer', ''], list.map(function (p) {
      var t = plateText(p);
      return [p.name, t.toys, t.filament, (by('machines', p.machine_id) || {}).name || '—', R(p.status === 'archived' ? pill('Archived') : '')];
    }), { empty: 'No plates yet. Add one for each print setup you repeat.', open: function (i) { return 'plate:' + list[i].id; }, dim: function (i) { return list[i].status === 'archived'; } }), { tools: btn('+ New plate', 'new|plate|', 'primary') }) + '</div>';
  } });
  // In the menu, Quality comes after Plates: make first, check after.
  PAGES.push(PAGES.splice(PAGES.findIndex(function (x) { return x.id === 'quality'; }), 1)[0]);
  D.plate = function (id) {
    var isNew = id === 'new', p = isNew ? { toys: [], filament: [] } : by('plates', id); if (!p) return '';
    var t = {}, f = {}; (p.toys || []).forEach(function (x) { t[x.item_id] = x; }); (p.filament || []).forEach(function (x) { f[x.item_id] = x; });
    var h = head(isNew ? 'New plate' : p.name, isNew ? '' : pill(p.status === 'archived' ? 'Archived' : 'Active'), isNew ? 'One print setup you repeat.' : 'Prints ' + plateText(p).toys);
    h += '<form class="f" data-form="plate|' + (isNew ? 'new' : p.id) + '">' +
      lab('Name', '<input class="field" name="name" required value="' + esc(p.name || '') + '" placeholder="e.g. Kelly x12">') +
      lab('Usual printer', '<select class="field" name="machine">' + opt('', 'Any printer') + printers().map(function (m) { return opt(m.id, m.name, m.id === p.machine_id); }).join('') + '</select>') +
      '<h4>What it prints</h4><p class="dsub">Pieces per plate. Grams per piece is optional: it only matters on a plate with more than one character, to share the filament cost between them.</p>' +
      toys().map(function (i) {
        var x = t[i.id] || {};
        return '<div class="item"><div><b>' + esc(i.code) + '</b><span class="m">' + esc(i.name) + '</span></div><span class="row"><input class="field qty" style="width:72px" inputmode="numeric" name="q_' + i.id + '" aria-label="Pieces of ' + esc(i.code) + '" placeholder="pcs" value="' + esc(x.qty == null ? '' : x.qty) + '"> ' +
          '<input class="field qty" style="width:72px" inputmode="decimal" name="g_' + i.id + '" aria-label="Grams per piece of ' + esc(i.code) + '" placeholder="g each" value="' + esc(x.grams_each == null ? '' : x.grams_each) + '"></span></div>';
      }).join('') +
      '<h4>Filament it should use</h4><p class="dsub">Grams per plate for each color, purge and supports included. The slicer shows this.</p>' +
      filaments().map(function (i) {
        var x = f[i.id] || {};
        return '<div class="item"><div><b>' + esc(i.name) + '</b><span class="m">' + esc(i.code) + '</span></div><span class="row"><input class="field qty" inputmode="decimal" name="f_' + i.id + '" aria-label="Grams of ' + esc(i.code) + '" placeholder="g" value="' + esc(x.grams == null ? '' : x.grams) + '"> <span class="muted">g</span></span></div>';
      }).join('') +
      lab('Notes', '<textarea class="field" name="notes" rows="2">' + esc(p.notes || '') + '</textarea>') + submitRow(isNew ? 'Add plate' : 'Save') + '</form>';
    if (isNew) return h;
    return h + historyOf('plates', p.id) + '<div class="acts">' + (p.status === 'active' ? btn('Record a print job', 'open|printjob:' + p.id, 'primary') : '') + archiveBtn('plates', p) + '</div>';
  };
  SUBMIT.plate = async function (el, id) {
    var name = val(el, 'name'); if (!name) return toast('Give the plate a name.', true);
    var bad = false, ts = [], fs = [];
    toys().forEach(function (i) {
      var q = numVal(el, 'q_' + i.id), g = numVal(el, 'g_' + i.id); if (q == null && g == null) return;
      if (!q || isNaN(q) || q <= 0 || q !== Math.floor(q) || (g != null && (isNaN(g) || g <= 0))) { bad = true; return; }
      ts.push({ item_id: i.id, qty: q, grams_each: g });
    });
    filaments().forEach(function (i) { var g = numVal(el, 'f_' + i.id); if (g == null) return; if (isNaN(g) || g <= 0) { bad = true; return; } fs.push({ item_id: i.id, grams: g }); });
    if (bad) return toast('Pieces must be whole numbers above zero, and grams above zero.', true);
    if (!ts.length) return toast('Enter how many of at least one toy the plate prints.', true);
    var row = { name: name, machine_id: val(el, 'machine') || null, toys: ts, filament: fs, notes: val(el, 'notes') || null };
    if (id === 'new') { var res = await write(sb.from('plates').insert(row).select().single(), CAUSE, ['plates']); if (res) { toast(name + ' added.'); ui.drawer = 'plate:' + res.id; } }
    else if (await write(sb.from('plates').update(row).eq('id', id), CAUSE, ['plates'])) toast('Saved.');
  };

  function pjVal(name, dflt) { return pjDraft && pjDraft.v[name] !== undefined ? pjDraft.v[name] : (dflt == null ? '' : dflt); }
  function pjKeep(t) { if (pjDraft && t.name) pjDraft.v[t.name] = t.type === 'checkbox' ? t.checked : t.value; }
  // What the form says right now: the toys printed and the grams each spool used.
  function pjRead(f) {
    var job = { toys: [], filament: [], bad: null }, plate = pjDraft && pjDraft.plate ? by('plates', pjDraft.plate) : null;
    toys().forEach(function (i) {
      var g = numVal(f, 'good_' + i.id), b = numVal(f, 'bad_' + i.id); if (g == null && b == null) return;
      g = g || 0; b = b || 0;
      if (isNaN(g) || isNaN(b) || g < 0 || b < 0 || g !== Math.floor(g) || b !== Math.floor(b)) { job.bad = 'Good and failed pieces of ' + i.code + ' must be whole numbers.'; return; }
      if (g + b === 0) return;
      job.toys.push({ item_id: i.id, good: g, failed: b, location_id: val(f, 'bin_' + i.id) || null, grams_each: gramsEach(i.id, plate) });
    });
    f.querySelectorAll('[data-spool]').forEach(function (x) {
      var v = x.value.trim().replace(/,/g, ''); if (v === '') return;
      var g = Number(v), k = x.dataset.spool.split('~');
      if (isNaN(g) || g < 0) { job.bad = 'Grams used must be a number, zero or more.'; return; }
      if (g === 0) return;
      job.filament.push({ item_id: k[0], lot_id: k[1] || null, location_id: k[2], grams: g, planned: x.dataset.plan === '' ? null : Number(x.dataset.plan) });
    });
    return job;
  }
  function pjSpool(x) { return spools().find(function (s) { return spoolKey(s) === x.item_id + '~' + (x.lot_id || '') + '~' + x.location_id; }); }
  // The running total under the form: grams, what they cost, and the cost of a good toy.
  function pjRefresh() {
    var f = $('form[data-pj]'), out = $('#pj-preview'); if (!f || !out) return;
    var job = pjRead(f);
    if (job.bad) { out.textContent = job.bad; return; }
    var grams = 0, cost = 0, good = 0, failed = 0;
    job.filament.forEach(function (x) { var s = pjSpool(x); grams += x.grams; cost += x.grams * (s ? spoolCost(s) : 0); });
    job.toys.forEach(function (t) { good += t.good; failed += t.failed; });
    if (!grams && !good && !failed) { out.textContent = 'Enter the pieces and the grams to see what each toy cost.'; return; }
    out.textContent = num(grams) + ' g of filament, ' + money(cost) + ' · ' + good + ' good' + (failed ? ', ' + failed + ' failed' : '') +
      (good && grams ? ' · ' + money(cost / good, 4) + ' per good toy' + (job.toys.filter(function (t) { return t.good; }).length > 1 ? ' on average' : '') : good ? '' : grams ? ' · no good pieces, so the filament is written off' : '');
  }
  D.printjob = function (plateId) {
    plateId = plateId || '';
    if (!pjDraft || pjDraft.plate !== plateId) pjDraft = { plate: plateId, v: {} };
    var plate = plateId ? by('plates', plateId) : null, pt = {}, pf = {}, seen = {};
    if (plate) { (plate.toys || []).forEach(function (x) { pt[x.item_id] = x; }); (plate.filament || []).forEach(function (x) { pf[x.item_id] = x; }); }
    var ps = printers(), sp = spools(), plates = S.plates.filter(function (p) { return p.status === 'active'; }).sort(function (a, b) { return a.name < b.name ? -1 : 1; });
    var mach = pjVal('machine', plate && plate.machine_id ? plate.machine_id : ps.length === 1 ? ps[0].id : '');
    var missing = Object.keys(pf).filter(function (id) { return !sp.some(function (s) { return s.item_id === id; }); }).map(function (id) { return (item(id) || {}).name || '?'; });
    setTimeout(pjRefresh, 0);
    return head('Record a print job', '', 'After the plate comes off the printer: what came out and what it used. Filament leaves the spools, good toys go into their bins as a lot, and each toy gets its real cost.') +
      '<form class="f" data-form="printjob|x" data-pj>' +
      '<div class="row"><label style="flex:1">Plate<select class="field" name="plate" aria-label="Plate" data-pj-plate>' + opt('', plates.length ? 'No plate' : 'No plates saved yet') + plates.map(function (p) { return opt(p.id, p.name, p.id === plateId); }).join('') + '</select></label>' +
      '<label style="flex:1">Printer<select class="field" name="machine" aria-label="Printer">' + opt('', ps.length ? 'Not recorded' : 'No printers added yet') + ps.map(function (m) { return opt(m.id, m.name, m.id === mach); }).join('') + '</select></label></div>' +
      '<h4>What came off the plate</h4><p class="dsub">Good and failed pieces of each character. Leave a character empty if it wasn’t on the plate.</p>' +
      toys().map(function (i) {
        var x = pt[i.id];
        return '<div class="item wide"><div><b>' + esc(i.code) + '</b><span class="m">' + esc(i.name + (x ? ' · plate prints ' + x.qty : '')) + '</span></div><span class="row">' +
          '<input class="field qty" style="width:64px" inputmode="numeric" name="good_' + i.id + '" aria-label="Good ' + esc(i.code) + '" placeholder="good" value="' + esc(pjVal('good_' + i.id, x ? x.qty : '')) + '"> ' +
          '<input class="field qty" style="width:64px" inputmode="numeric" name="bad_' + i.id + '" aria-label="Failed ' + esc(i.code) + '" placeholder="failed" value="' + esc(pjVal('bad_' + i.id, '')) + '"> ' +
          '<select class="field" style="width:auto" name="bin_' + i.id + '" aria-label="Bin for ' + esc(i.code) + '">' + locOptions(pjVal('bin_' + i.id, toyBin(i.id))) + '</select></span></div>';
      }).join('') +
      '<h4>Filament used</h4>' + (sp.length ? '<p class="dsub">Grams each spool really used, purge and supports included. Leave a spool empty if it wasn’t on this job.</p>' + sp.map(function (s) {
        var i = item(s.item_id), l = s.lot_id ? lot(s.lot_id) : null, k = spoolKey(s), exp = pf[s.item_id] && !seen[s.item_id] ? pf[s.item_id].grams : null; seen[s.item_id] = 1;
        return '<div class="item"><div><b>' + esc(i.name + (l ? ' · ' + l.code : '')) + '</b><span class="m">' + esc(i.code + ' · ' + num(s.qty) + ' g left · ' + ((loc(s.location_id) || {}).code || '') + ' · ' + money(spoolCost(s) * 1000) + '/kg') + '</span></div><span class="row">' +
          '<input class="field qty" inputmode="decimal" name="use_' + k + '" data-spool="' + esc(k) + '" data-plan="' + esc(exp == null ? '' : exp) + '" aria-label="Grams of ' + esc(i.code + (l ? ' lot ' + l.code : '')) + '" placeholder="' + esc(exp == null ? 'g' : 'plate: ' + num(exp)) + '" value="' + esc(pjVal('use_' + k, '')) + '"> <span class="muted">g</span></span></div>';
      }).join('') : '<p class="dsub">No filament in stock yet. Receive each spool first: it becomes a lot, and print jobs take grams off it.</p>') +
      (missing.length ? '<p class="dsub">This plate also uses ' + esc(missing.join(', ')) + ', but no spool of it is in stock.</p>' : '') +
      '<div class="acts">' + btn('Receive a spool', 'open|receive:') + '</div>' +
      '<p class="dsub" id="pj-preview"></p>' +
      lab('Waste and purge, out of the grams above (optional)', '<input class="field" name="waste" inputmode="decimal" placeholder="g" value="' + esc(pjVal('waste', '')) + '">') +
      '<h4>Checks on the good toys</h4>' + PJ_CHECKS.map(function (c, n) { return '<label class="ck"><input type="checkbox" name="ck' + n + '"' + (pjVal('ck' + n, false) ? ' checked' : '') + '> ' + esc(c) + '</label>'; }).join('') +
      lab('Note', '<input class="field" name="note" value="' + esc(pjVal('note', '')) + '">') + submitRow('Record print job') + '</form>';
  };
  SUBMIT.printjob = async function (el) {
    var job = pjRead(el); if (job.bad) return toast(job.bad, true);
    if (!job.toys.length) return toast('Enter how many pieces came off the plate, good or failed.', true);
    if (!job.filament.length) return toast('Enter the grams of filament the job used.', true);
    var over = job.filament.find(function (x) { var s = pjSpool(x); return !s || x.grams > Number(s.qty); });
    if (over) return toast('That is more ' + ((item(over.item_id) || {}).name || 'filament') + ' than the spool has left. Count the spool, or pick another.', true);
    var waste = numVal(el, 'waste'); if (waste != null && (isNaN(waste) || waste < 0)) return toast('Waste must be a number, zero or more.', true);
    var made = job.toys.map(function (t) { return t.good + ' ' + (item(t.item_id) || {}).code; }).join(', ');
    var r = await stockAction('record_print_job', { p_job: { machine_id: val(el, 'machine') || null, plate_id: val(el, 'plate') || null, notes: val(el, 'note') || null, waste_g: waste,
      checks: PJ_CHECKS.map(function (c, n) { return { label: c, ok: !!val(el, 'ck' + n) }; }), toys: job.toys, filament: job.filament }, p_local_date: localDate() }, 'Print job: ' + made);
    if (!r) return;
    pjDraft = null;
    if (r.queued) { ui.drawer = null; return; }
    var outs = (r.outputs || []).filter(function (o) { return o.lot_code; });
    toast('Print job ' + r.code + ' recorded. ' + (outs.length ? outs.map(function (o) { return (item(o.item_id) || {}).code + ' ' + money(o.unit_cost, 4) + ' each'; }).join(', ') + '.' : 'No good pieces, so no toys were added.'));
    ui.drawer = 'run:' + r.run_id;
  };
  // Opens the print job form where it was left: a job half typed in comes back as it was.
  A.printjob = function () { ui.drawer = 'printjob:' + (pjDraft ? pjDraft.plate : ''); render(); };
  // The print job form remembers what was typed, follows the chosen plate, and keeps its total current.
  document.addEventListener('change', function (e) {
    var t = e.target; if (!t.form || !t.form.hasAttribute('data-pj')) return;
    if (t.hasAttribute('data-pj-plate')) { t.blur(); pjDraft = null; ui.drawer = 'printjob:' + t.value; render(); return; }
    pjKeep(t); pjRefresh();
  });
  document.addEventListener('input', function (e) { var t = e.target; if (t.form && t.form.hasAttribute('data-pj') && !t.hasAttribute('data-pj-plate')) { pjKeep(t); pjRefresh(); } });

  /* ================================================================ POWDER BATCHES (phase 3, step 5)
   * A batch is a run of kind 'batch': powder filled into sticks from the flavor's recipe.
   * Planning (plan_run) suggests the lots to use, the oldest best-by first, and lists what is
   * short. On the weigh screen each line's lot is confirmed (picked or scanned) and its real
   * amount entered. save_run keeps the progress; finish_run makes it: the ingredients and film
   * leave stock, and the sticks arrive as one new lot, on hold for its checks, at its real cost.
   */
  var bnDraft = null;                    // the plan form, kept across redraws
  var bDraft = null;                     // the weigh screen of one batch: { run, out, lines, v }
  function sticks() { return S.items.filter(function (i) { return i.type === 'stick' && i.status === 'active' && activeRecipe(i.id); }).sort(byCode); }
  function fillers() { return S.machines.filter(function (m) { return m.status === 'active' && m.kind === 'filler'; }).sort(function (a, b) { return a.name < b.name ? -1 : 1; }); }
  // Stock that can go into a batch: available (not on hold or rejected) and not past its best-by.
  function fitLine(s) { var l = s.lot_id ? lot(s.lot_id) : null; return !l || (l.status === 'available' && (!l.expires_on || l.expires_on >= localDate())); }
  function lineWants(n, s) { if (n.item_id) return s.item_id === n.item_id; var i = item(s.item_id); return !!i && i.type === n.any && i.status === 'active'; }
  function fitStock(n) {
    return S.stock_on_hand.filter(function (s) { return Number(s.qty) > 0 && lineWants(n, s) && fitLine(s); }).sort(function (a, b) {
      var x = lot(a.lot_id) || {}, y = lot(b.lot_id) || {};
      return (x.expires_on || '9999') < (y.expires_on || '9999') ? -1 : (x.expires_on || '9999') > (y.expires_on || '9999') ? 1 : (x.code || '') < (y.code || '') ? -1 : 1;
    });
  }
  function stockLine(key) { return S.stock_on_hand.find(function (s) { return spoolKey(s) === key; }); }
  function keyText(key) {
    var k = key.split('~'), i = item(k[0]) || {}, l = k[1] ? lot(k[1]) : null, s = stockLine(key);
    return (l ? 'lot ' + l.code : i.code) + ' · ' + ((loc(k[2]) || {}).code || '?') + ' · ' + qtyText(s ? s.qty : 0, i.uom || 'each') + ' left' + (l && l.expires_on ? ' · best by ' + l.expires_on : '');
  }
  function lineItem(n) { var k = n.key ? n.key.split('~') : null; return item(k ? k[0] : n.item_id); }
  function lineUom(n) { var i = lineItem(n); return i ? i.uom : n.any === 'toy' ? 'each' : 'g'; }
  function lineName(n) { var i = n.item_id ? item(n.item_id) : null; return i ? i.code + ' · ' + i.name : 'Any ' + (ONE[n.any] || n.any); }

  /* ---------------- pack-out (phase 3, step 6)
   * A pack-out is a run of kind 'pack' and uses the same plan and finish screens as a batch:
   * released stick lots (the earliest best-by first), the pouch, and the toy characters you
   * choose. The packed lot starts on hold for its checks; its best-by is the earliest best-by
   * of the sticks inside, and its cost is what went in at real cost, plus labor.
   */
  function products() { return S.items.filter(function (i) { return i.type === 'product' && i.status === 'active' && activeRecipe(i.id); }).sort(byCode); }
  // Where packed goods go: where the product already is, else the home warehouse.
  function productBin(itemId) {
    var have = linesOfItem(itemId).sort(function (a, b) { return Number(b.qty) - Number(a.qty); })[0]; if (have) return have.location_id;
    var all = activeLocations(), l = all.find(function (x) { return x.code === 'HOME'; }) || all.find(function (x) { return x.kind === 'site'; }) || all[0];
    return l ? l.id : '';
  }
  function isToyLine(n) { return n.any === 'toy' || (item(n.item_id) || {}).type === 'toy'; }
  var UOM_ONE = { stick: 'stick', pouch: 'pouch', kit: 'kit', each: 'piece' }, UOM_MANY = { stick: 'sticks', pouch: 'pouches', kit: 'kits', each: 'pieces' };
  function many(u) { return UOM_MANY[u] || u + 's'; }
  // What differs between a powder batch and a pack-out on the shared screens.
  var MAKE = {
    batch: { name: 'Batch', plan: 'Plan a powder batch', what: 'Flavor', list: sticks, bin: toyBin, wait: 'Weigh each line, then finish it.',
      sub: 'Pick the flavor and how many sticks. POWCHEE OS picks the lots to use, the oldest best-by first, and shows anything you are short of before you start.',
      none: 'No stick has an active recipe yet. Give a stick a recipe under Recipes first.',
      lines: 'Weigh and scan', help: 'For each line, scan the bag or pick its lot, then enter what really went in. A lot that runs out mid-batch: use + Lot to add the next one.',
      inputs: 'Ingredients and film', finish: 'Finishing takes the ingredients and film out of stock and puts the sticks into their bin as a new lot, on hold until its checks pass.' },
    pack: { name: 'Pack-out', plan: 'Plan a pack-out', what: 'Product', list: products, bin: productBin, wait: 'Choose the toys, check the lots, then finish it.',
      sub: 'Pick the product and how many. POWCHEE OS picks released stick lots, the earliest best-by first, and the pouches. You choose the toy characters on the next screen.',
      none: 'No product has an active recipe yet. Give a product a recipe under Recipes first.',
      lines: 'Sticks and packaging', help: 'Scan or pick the lot of each line you use. Only released stick lots can be packed; the earliest best-by comes first. A lot that runs out: use + Lot to add the next one.',
      inputs: 'Sticks, toys and packaging', finish: 'Finishing takes the sticks, toys and packaging out of stock and puts the packed product into its bin as a new lot, on hold until its checks pass.' }
  };

  /* ---------------- planning */
  function bnNeeds(itemId, qty) {
    var r = activeRecipe(itemId); if (!r || !(qty > 0)) return [];
    return linesOf(r.id).map(function (l) {
      var n = { item_id: l.component_item_id, any: l.component_any }, need = Number(l.quantity) * qty;
      var have = fitStock(n).reduce(function (a, s) { return a + Number(s.qty); }, 0);
      var held = l.component_item_id ? linesOfItem(l.component_item_id).filter(function (s) { return (lot(s.lot_id) || {}).status === 'hold'; }).reduce(function (a, s) { return a + Number(s.qty); }, 0) : 0;
      return { name: compLabel(l), code: l.component_item_id ? (item(l.component_item_id) || {}).code : 'any ' + l.component_any, need: need, have: have, held: held, u: uomOf(l), short: Math.max(0, need - have) };
    });
  }
  function bnRefresh() {
    var f = $('form[data-bn]'), out = $('#bn-preview'); if (!f || !out) return;
    var it = val(f, 'item'), q = numVal(f, 'qty'), c = cost(it), u = (item(it) || {}).uom || 'stick';
    if (!q || isNaN(q) || q <= 0) { out.innerHTML = '<p class="dsub">Enter how many to see what it needs.</p>'; return; }
    out.innerHTML = '<h4>What it needs</h4><p class="dsub">Against what is in stock and fit to use: not on hold, not rejected, not past its best-by.</p>' + bnNeeds(it, q).map(function (n) {
      return '<div class="item"><div><b>' + esc(n.name) + '</b><span class="m">' + esc('needs ' + qtyText(n.need, n.u) + ' · ' + qtyText(n.have, n.u) + ' fit to use' + (n.held ? ' · ' + qtyText(n.held, n.u) + ' on hold, waiting for release' : '')) + '</span></div>' +
        (n.short > 0 ? pill('Short by ' + qtyText(n.short, n.u), 'bad') : pill('Enough', 'ok')) + '</div>';
    }).join('') + (c ? '<p class="dsub">Standard cost ' + esc(money(c.unit_cost, 4)) + ' a ' + esc(UOM_ONE[u] || u) + ', ' + esc(money(Number(c.unit_cost) * q)) + ' in all.</p>' : '');
  }
  D.batchnew = function (kind) {
    kind = kind === 'pack' ? 'pack' : 'batch';
    if (!bnDraft || bnDraft.kind !== kind) bnDraft = { kind: kind, v: {} };
    var K = MAKE[kind], list = K.list(), v = bnDraft.v, fs = fillers();
    var it = v.item && item(v.item) ? v.item : (list[0] || {}).id || '', u = (item(it) || {}).uom || 'stick';
    var mach = v.machine !== undefined ? v.machine : fs.length === 1 ? fs[0].id : '';
    var qLabel = kind === 'batch' ? 'Sticks to make' : cap(many(u)) + ' to pack';
    setTimeout(bnRefresh, 0);
    return head(K.plan, '', K.sub) +
      (list.length ? '<form class="f" data-form="batchnew|' + kind + '" data-bn>' +
        '<label>' + K.what + '<select class="field" name="item" aria-label="' + K.what + '" data-bn-item>' + list.map(function (i) { return opt(i.id, i.code + ' · ' + i.name, i.id === it); }).join('') + '</select></label>' +
        '<div class="row"><label style="flex:1">' + esc(qLabel) + '<input class="field" name="qty" inputmode="numeric" aria-label="' + esc(qLabel) + '" value="' + esc(v.qty || '') + '"></label>' +
        (kind === 'batch' ? '<label style="flex:1">Filler<select class="field" name="machine" aria-label="Filler">' + opt('', fs.length ? 'Not recorded' : 'No filler added yet') + fs.map(function (m) { return opt(m.id, m.name, m.id === mach); }).join('') + '</select></label>' : '') + '</div>' +
        lab(cap(many(u)) + ' go into', '<select class="field" name="to">' + locOptions(v.to || K.bin(it)) + '</select>') +
        '<div id="bn-preview"></div>' +
        lab('Note', '<input class="field" name="note" value="' + esc(v.note || '') + '">') + submitRow(kind === 'batch' ? 'Plan batch' : 'Plan pack-out') + '</form>'
        : '<p class="dsub">' + esc(K.none) + '</p>');
  };
  SUBMIT.batchnew = async function (el, kind) {
    kind = kind === 'pack' ? 'pack' : 'batch';
    var K = MAKE[kind], it = item(val(el, 'item')), q = numVal(el, 'qty');
    if (!it) return toast('Choose a ' + K.what.toLowerCase() + '.', true);
    if (!q || isNaN(q) || q <= 0 || q !== Math.floor(q)) return toast('Enter a whole number of ' + many(it.uom) + ' above zero.', true);
    var short = bnNeeds(it.id, q).filter(function (n) { return n.short > 0; });
    if (short.length && !confirm('Not enough for ' + qtyText(q, it.uom) + '. Short of ' + short.map(function (n) { return qtyText(n.short, n.u) + ' ' + n.code; }).join(', ') +
      '.\n\nPlan it anyway? It can’t be finished until the missing stock is in and chosen.')) return;
    var id = newId(), res;
    try {
      res = await sb.rpc('plan_run', { p_run: id, p_kind: kind, p_item: it.id, p_qty: q, p_to: val(el, 'to') || null, p_machine: val(el, 'machine') || null, p_note: val(el, 'note') || null, p_local_date: localDate() }).setHeader('x-cause', causeName());
    } catch (e) { res = { error: e }; }
    if (res.error) return toast(isNetwork(res.error) ? 'Planning needs a signal. Try again when you are back online.' : res.error.message, true);
    bnDraft = null; bDraft = null;
    queue(['runs']);
    var sh = res.data.short || [];
    toast(K.name + ' ' + res.data.code + ' planned.' + (sh.length ? ' Short of ' + sh.map(function (s) { return s.qty_text + ' ' + s.name; }).join(', ') + '.' : ' ' + K.wait), sh.length > 0);
    ui.drawer = 'batch:' + id;
  };
  A.batchnew = function () { ui.drawer = 'batchnew:batch'; render(); };
  A.packnew = function () { ui.drawer = 'batchnew:pack'; render(); };
  // From What to make on Home: the plan form with the item and amount filled in.
  A.make = function (kind, itemId, qty) { kind = kind === 'pack' ? 'pack' : 'batch'; bnDraft = { kind: kind, v: { item: itemId, qty: qty } }; ui.drawer = 'batchnew:' + kind; render(); };

  /* ---------------- the weigh screen */
  function bInit(r, d) {
    var o = d.outputs[0] || {}, pack = r.kind === 'pack', toys = {}, need = 0;
    // On a pack-out the toys are chosen by character, so their lines become counts per toy.
    if (pack) d.inputs.filter(isToyLine).forEach(function (n) {
      need += Number(n.planned_qty);
      // A new plan starts with no characters chosen; you pick them.
      if (n.item_id && n.location_id && r.status !== 'planned') toys[n.item_id] = (toys[n.item_id] || 0) + Number(n.actual_qty == null ? n.planned_qty : n.actual_qty);
    });
    return { run: r.id, kind: r.kind,
      out: { item_id: o.item_id, recipe_id: o.recipe_id, planned: Number(o.planned_qty) },
      lines: d.inputs.filter(function (n) { return !pack || !isToyLine(n); }).map(function (n) {
        return { item_id: n.item_id, any: n.component_any, key: n.location_id && n.item_id ? n.item_id + '~' + (n.lot_id || '') + '~' + n.location_id : '',
          planned: Number(n.planned_qty), actual: n.location_id && n.actual_qty != null ? String(Number(n.actual_qty)) : '' };
      }),
      toys: pack ? Object.keys(toys).reduce(function (a, k) { a[k] = toys[k] ? String(toys[k]) : ''; return a; }, {}) : null, toyNeed: need,
      // The good count starts empty on a new plan: the real count is typed in, never assumed.
      v: { good: r.status === 'planned' || o.good_qty == null ? '' : String(Number(o.good_qty)), rejected: Number(o.rejected_qty) ? String(Number(o.rejected_qty)) : '',
        waste: r.waste_qty == null ? '' : String(Number(r.waste_qty)), waste_note: r.waste_note || '', to: o.location_id || (pack ? productBin : toyBin)(o.item_id),
        expires: o.expires_on || '', machine: r.machine_id || '', notes: r.notes || '' } };
  }
  // Copies what the weigh screen says into the draft.
  function bRead(f) {
    if (!bDraft) return;
    bDraft.lines.forEach(function (n, k) {
      var s = f.querySelector('[name="lot_' + k + '"]'), q = f.querySelector('[name="qty_' + k + '"]');
      if (s) n.key = s.value; if (q) n.actual = q.value.trim();
    });
    if (bDraft.toys) f.querySelectorAll('[data-toy]').forEach(function (x) { bDraft.toys[x.dataset.toy] = x.value.trim(); });
    Object.keys(bDraft.v).forEach(function (k) { var x = f.querySelector('[name="' + k + '"]'); if (x) bDraft.v[k] = x.value.trim(); });
  }
  function toyFit(itemId) { return fitStock({ item_id: itemId }).reduce(function (a, s) { return a + Number(s.qty); }, 0); }
  function toyTotal() { var t = 0; Object.keys(bDraft.toys || {}).forEach(function (k) { t += Number(bDraft.toys[k]) || 0; }); return t; }
  // What stops the batch being finished, in words, or null when it can be.
  function bProblem(finishing) {
    var b = bDraft, use = {}, any = false;
    for (var k = 0; k < b.lines.length; k++) {
      var n = b.lines[k], q = n.actual === '' ? 0 : Number(n.actual.replace(/,/g, '')), nm = lineName(n);
      if (isNaN(q) || q < 0) return 'The amount used of ' + nm + ' must be a number, zero or more.';
      if (q > 0 && !n.key) return 'Choose the lot of ' + nm + ' you used.';
      if (q > 0) { any = true; use[n.key] = (use[n.key] || 0) + q; }
      if (finishing && !n.key && n.planned > 0 && n.actual === '') return 'Choose a lot for ' + nm + ' and enter what was used, or 0 if none was.';
    }
    for (var key in use) {
      var s = stockLine(key), kk = key.split('~'), l = kk[1] ? lot(kk[1]) : null, i = item(kk[0]) || {}, what = l ? 'lot ' + l.code : i.code;
      if (l && l.status === 'hold') return 'Lot ' + l.code + ' is on hold, so it can’t be used. Pick another lot.';
      if (l && l.status === 'rejected') return 'Lot ' + l.code + ' was rejected, so it can’t be used. Pick another lot.';
      if (l && l.expires_on && l.expires_on < localDate()) return 'Lot ' + l.code + ' expired on ' + l.expires_on + ', so it can’t be used. Pick another lot.';
      if (!s || use[key] > Number(s.qty)) return 'There is only ' + qtyText(s ? s.qty : 0, i.uom) + ' of ' + what + ' in ' + ((loc(kk[2]) || {}).code || 'that bin') + '. Split the line over another lot with + Lot.';
    }
    for (var t in (b.toys || {})) {
      var c = b.toys[t] === '' ? 0 : Number(b.toys[t]), ti = item(t) || {};
      if (isNaN(c) || c < 0 || c !== Math.floor(c)) return 'Toys of ' + ti.code + ' must be a whole number.';
      if (c > toyFit(t)) return 'There are only ' + toyFit(t) + ' ' + ti.code + ' toys in stock that can be used.';
    }
    var u = many((item(b.out.item_id) || {}).uom || 'stick');
    if (!finishing) return null;
    if (!any) return 'Enter what was used.';
    if (b.toys && b.toyNeed > 0 && toyTotal() === 0) return 'Enter how many of each toy character went in.';
    var g = b.v.good === '' ? NaN : Number(b.v.good), rj = b.v.rejected === '' ? 0 : Number(b.v.rejected);
    if (isNaN(g) || g < 0 || g !== Math.floor(g)) return 'Enter the good ' + u + ' as a whole number.';
    if (isNaN(rj) || rj < 0 || rj !== Math.floor(rj)) return 'Rejected ' + u + ' must be a whole number.';
    if (g + rj === 0) return 'Enter how many ' + u + ' came out, good or rejected.';
    if (!b.v.to) return 'Choose the bin the ' + u + ' go into.';
    var w = b.v.waste === '' ? 0 : Number(b.v.waste); if (isNaN(w) || w < 0) return 'Wasted powder must be a number, zero or more.';
    return null;
  }
  // Best-by when none is typed: made date plus the stick's shelf life, else the earliest best-by among the lots used.
  function bBestBy() {
    var it = item(bDraft.out.item_id) || {};
    if (it.shelf_life_days) { var d = new Date(localDate() + 'T12:00:00'); d.setDate(d.getDate() + Number(it.shelf_life_days)); return { date: d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()), why: it.shelf_life_days + ' days of shelf life from today' }; }
    var first = null;
    bDraft.lines.forEach(function (n) { var l = n.key && Number(n.actual) > 0 ? lot(n.key.split('~')[1]) : null; if (l && l.expires_on && (!first || l.expires_on < first)) first = l.expires_on; });
    return { date: first, why: 'the earliest best-by among the lots used' };
  }
  function bRefresh() {
    var f = $('form[data-b]'), out = $('#b-preview'), bb = $('#b-best'); if (!f || !out || !bDraft) return;
    bRead(f);
    var best = bBestBy();
    var ou = (item(bDraft.out.item_id) || {}).uom || 'stick';
    if (bb) bb.textContent = bDraft.v.expires ? '' : best.date ? 'Leave empty to use ' + best.date + ': ' + best.why + '.' : 'Leave empty and these ' + many(ou) + ' get no best-by date.';
    var tt = $('#b-toys'); if (tt && bDraft.toys) tt.textContent = toyTotal() + ' toys chosen' + (bDraft.toyNeed ? ' of ' + num(bDraft.toyNeed) + ' planned (one a ' + (UOM_ONE[ou] || ou) + ')' : '') + '.';
    var bad = bProblem(false); if (bad) { out.textContent = bad; return; }
    var spend = 0; bDraft.lines.concat(toyLines()).forEach(function (n) { var s = n.key ? stockLine(n.key) : null, q = Number(n.actual) || 0; if (s && q) spend += q * spoolCost(s); });
    var rc = by('recipes', bDraft.out.recipe_id) || activeRecipe(bDraft.out.item_id) || {}, g = Number(bDraft.v.good) || 0, labor = Number(rc.labor_cost || 0) * g, c = cost(bDraft.out.item_id);
    var yieldText = bDraft.kind === 'batch' && bDraft.out.planned ? ' · yield ' + num(Math.round(g / bDraft.out.planned * 1000) / 10) + '% (standard ' + num(100 - Number(rc.scrap_pct || 0)) + '%)' : '';
    out.textContent = MAKE[bDraft.kind === 'pack' ? 'pack' : 'batch'].inputs + ' ' + money(spend) + (g ? ' · labor ' + money(labor) + ' · ' + money((spend + labor) / g, 4) + ' a ' + (UOM_ONE[ou] || ou) + (c ? ' (standard ' + money(c.unit_cost, 4) + ')' : '') + yieldText : spend ? ' · no good ' + many(ou) + ' yet' : '');
  }
  // The toys chosen per character, spread over each character's fit lots, the earliest first.
  function toyLines() {
    var out = [];
    Object.keys((bDraft && bDraft.toys) || {}).forEach(function (t) {
      var left = Number(bDraft.toys[t]) || 0;
      fitStock({ item_id: t }).forEach(function (s) { if (left <= 0) return; var q = Math.min(left, Number(s.qty)); left -= q; out.push({ item_id: t, key: spoolKey(s), planned: q, actual: String(q) }); });
    });
    // Toys still to choose are kept as one open line, so the plan's count survives a save.
    var open = (bDraft && bDraft.toyNeed || 0) - out.reduce(function (a, n) { return a + n.planned; }, 0);
    if (open > 0) out.push({ item_id: null, any: 'toy', key: '', planned: open, actual: '0' });
    return out;
  }
  function bPayload(status) {
    var b = bDraft, n2 = function (x) { return x === '' ? null : Number(String(x).replace(/,/g, '')); };
    return { id: b.run, status: status, machine_id: b.v.machine || '', notes: b.v.notes, waste_qty: b.v.waste === '' ? '' : n2(b.v.waste), waste_note: b.v.waste_note,
      outputs: [{ item_id: b.out.item_id, recipe_id: b.out.recipe_id, location_id: b.v.to || null, planned_qty: b.out.planned, good_qty: n2(b.v.good), rejected_qty: n2(b.v.rejected) || 0, expires_on: b.v.expires || null }],
      inputs: b.lines.concat(toyLines()).map(function (n) {
        var k = n.key ? n.key.split('~') : null;
        return { item_id: k ? k[0] : n.item_id, component_any: k ? null : n.any, lot_id: k ? k[1] || null : null, location_id: k ? k[2] : null, planned_qty: n.planned, actual_qty: n2(n.actual) };
      }) };
  }
  async function bSave(status) {
    var res; try { res = await sb.rpc('save_run', { p_run: bPayload(status) }).setHeader('x-cause', causeName()); } catch (e) { res = { error: e }; }
    if (res.error) { toast(isNetwork(res.error) ? 'No signal. Your weights are kept on this screen; save again when you are back online.' : res.error.message, true); return null; }
    queue(['runs']); return res.data;
  }
  D.batch = function (id) {
    var r = by('runs', id); if (!r) return head('Powder batch', '', 'Loading…');
    if (!runOpen(r)) { if (bDraft && bDraft.run === id) bDraft = null; return D.run(id); }
    var d = fetchOnce('run:' + id, runLines(id));
    var nm = r.kind === 'pack' ? 'Pack-out ' : 'Batch ';
    if (d === null) return head(nm + r.code, runPill(r), 'Loading…');
    if (!d.outputs) return head(nm + r.code, runPill(r), 'Couldn’t load it. Check the connection and open it again.');
    if (!bDraft || bDraft.run !== id) bDraft = bInit(r, d);
    var b = bDraft, it = item(b.out.item_id) || {}, rc = by('recipes', b.out.recipe_id) || {}, fs = fillers(), pack = r.kind === 'pack', K = MAKE[pack ? 'pack' : 'batch'], U = many(it.uom || 'stick');
    setTimeout(bRefresh, 0);
    return head(K.name + ' ' + r.code, runPill(r), it.code + ' · ' + it.name + ' · ' + qtyText(b.out.planned, it.uom || 'stick') + ' planned' + (rc.version ? ' · recipe v' + rc.version : '')) +
      '<form class="f" data-form="batch|' + esc(id) + '" data-b>' +
      '<h4>' + K.lines + '</h4><p class="dsub">' + esc(K.help) + '</p>' +
      b.lines.map(function (n, k) {
        var fit = fitStock(n), has = fit.some(function (s) { return spoolKey(s) === n.key; }), u = lineUom(n);
        var opts = opt('', fit.length ? 'Choose a lot' : 'Nothing fit to use in stock') + (n.key && !has ? opt(n.key, keyText(n.key) + ' (can’t be used now)', true) : '') +
          fit.map(function (s) { return opt(spoolKey(s), keyText(spoolKey(s)), spoolKey(s) === n.key); }).join('');
        return '<div class="item wide"><div><b>' + esc(lineName(n)) + '</b><span class="m">' + esc(n.planned ? 'plan ' + qtyText(n.planned, u) : 'another lot') + '</span>' + (fit.length ? '' : ' ' + pill('None in stock', 'bad')) + '</div><span class="row" style="min-width:0">' +
          '<select class="field" style="flex:1 1 200px;min-width:0;width:0" name="lot_' + k + '" aria-label="Lot of ' + esc(lineName(n)) + '">' + opts + '</select> ' + btn('Scan', 'batchscan|' + k) +
          ' <input class="field qty" style="width:84px" inputmode="decimal" name="qty_' + k + '" aria-label="Used of ' + esc(lineName(n)) + '" placeholder="' + esc(u) + '" value="' + esc(n.actual) + '"> ' +
          btn('+ Lot', 'batchsplit|' + k) + (n.planned ? '' : btn('Remove', 'batchdrop|' + k)) + '</span></div>';
      }).join('') +
      (b.toys ? '<h4>Toys</h4><p class="dsub">Enter how many of each character went in.</p>' +
        toys().filter(function (t) { return toyFit(t.id) > 0 || Number(b.toys[t.id]) > 0; }).map(function (t) {
          return '<div class="item"><div><b>' + esc(t.code) + '</b><span class="m">' + esc(t.name + ' · ' + toyFit(t.id) + ' in stock') + '</span></div><span class="row">' +
            '<input class="field qty" style="width:84px" inputmode="numeric" data-toy="' + esc(t.id) + '" aria-label="Toys of ' + esc(t.code) + '" placeholder="0" value="' + esc(b.toys[t.id] || '') + '"></span></div>';
        }).join('') + (toys().some(function (t) { return toyFit(t.id) > 0; }) ? '' : '<p class="dsub">No toys in stock that can be used. Record a print job first.</p>') + '<p class="dsub" id="b-toys"></p>' : '') +
      '<h4>What came out</h4>' +
      '<div class="row"><label style="flex:1">Good ' + U + '<input class="field" name="good" inputmode="numeric" aria-label="Good ' + U + '" value="' + esc(b.v.good) + '"></label>' +
      '<label style="flex:1">Rejected ' + U + '<input class="field" name="rejected" inputmode="numeric" aria-label="Rejected ' + U + '" placeholder="0" value="' + esc(b.v.rejected) + '"></label></div>' +
      (pack ? '' : '<div class="row"><label style="flex:1">Powder wasted, in the weights above (g)<input class="field" name="waste" inputmode="decimal" aria-label="Powder wasted" placeholder="g" value="' + esc(b.v.waste) + '"></label>' +
      '<label style="flex:1">What happened to it<input class="field" name="waste_note" aria-label="What happened to it" placeholder="e.g. spilled at changeover" value="' + esc(b.v.waste_note) + '"></label></div>') +
      '<div class="row"><label style="flex:1">' + cap(U) + ' go into<select class="field" name="to" aria-label="' + cap(U) + ' go into">' + locOptions(b.v.to) + '</select></label>' +
      '<label style="flex:1">Best by<input class="field" type="date" name="expires" aria-label="Best by" value="' + esc(b.v.expires) + '"></label></div>' +
      '<p class="dsub" id="b-best"></p>' +
      '<div class="row">' + (pack ? '' : '<label style="flex:1">Filler<select class="field" name="machine" aria-label="Filler">' + opt('', fs.length ? 'Not recorded' : 'No filler added yet') + fs.map(function (m) { return opt(m.id, m.name, m.id === b.v.machine); }).join('') + '</select></label>') +
      '<label style="flex:1">Note<input class="field" name="notes" aria-label="Note" value="' + esc(b.v.notes) + '"></label></div>' +
      '<p class="dsub" id="b-preview"></p>' +
      '<p class="dsub">' + esc(K.finish) + '</p>' +
      '<div class="acts"><button class="btn primary" type="submit">Finish ' + K.name.toLowerCase() + '</button>' + btn('Save progress', 'batchsave|' + id) + btn('Cancel ' + K.name.toLowerCase(), 'runcancel|' + id, 'danger') + '</div></form>';
  };
  SUBMIT.batch = async function (el, id) {
    if (!bDraft || bDraft.run !== id) return;
    bRead(el);
    var bad = bProblem(true); if (bad) return toast(bad, true);
    var r = by('runs', id) || {}, K = MAKE[r.kind === 'pack' ? 'pack' : 'batch'], ou = (item(bDraft.out.item_id) || {}).uom || 'stick';
    if (!await bSave('in_progress')) return;
    var res = await stockAction('finish_run', { p_run: id, p_local_date: localDate() }, 'Finish ' + K.name.toLowerCase() + ' ' + r.code);
    if (!res) return;
    bDraft = null; queue(['lot_checks']);
    if (res.queued) { ui.drawer = null; return; }
    var o = (res.outputs || [])[0];
    toast(K.name + ' ' + r.code + ' finished.' + (o && o.lot_code ? ' ' + qtyText(o.good_qty, ou) + ' in lot ' + o.lot_code + ' at ' + money(o.unit_cost, 4) + ' each, on hold for its checks.' : ' No good ' + many(ou) + ', so nothing was added.'));
    ui.drawer = o && o.lot_id ? 'lot:' + o.lot_id : 'run:' + id;
  };
  Object.assign(A, {
    batchsave: async function (id) {
      var f = $('form[data-b]'); if (f) bRead(f);
      var bad = bDraft && bProblem(false); if (bad) return toast(bad, true);
      if (await bSave('in_progress')) toast('Saved. Pick it up any time from Runs.');
    },
    batchsplit: function (k) {
      var f = $('form[data-b]'); if (f) bRead(f);
      var n = bDraft && bDraft.lines[k]; if (!n) return;
      bDraft.lines.splice(Number(k) + 1, 0, { item_id: n.item_id, any: n.any, key: '', planned: 0, actual: '' }); render();
    },
    batchdrop: function (k) { var f = $('form[data-b]'); if (f) bRead(f); if (bDraft) { bDraft.lines.splice(Number(k), 1); render(); } },
    // Scanning a bag's lot label: the wrong item, or a lot that can't be used, is refused on the spot.
    batchscan: async function (k) {
      var f = $('form[data-b]'); if (f) bRead(f);
      var n = bDraft && bDraft.lines[k]; if (!n) return;
      var text = await PowcheeScan.open({ accept: function (t) { return (codeTarget(t) || '').indexOf('lot:') === 0; } });
      if (!text) return;
      var l = lot(codeTarget(text).slice(4)), i = item(l.item_id) || {};
      if (!lineWants(n, { item_id: l.item_id })) return toast('Lot ' + l.code + ' is ' + i.code + ', not ' + lineName(n).split(' · ')[0] + '. Check the bag.', true);
      if (l.status === 'rejected') return toast('Lot ' + l.code + ' was rejected. It can’t be used.', true);
      if (l.status === 'hold') return toast('Lot ' + l.code + ' is on hold. It can’t be used until it is released.', true);
      if (l.expires_on && l.expires_on < localDate()) return toast('Lot ' + l.code + ' expired on ' + l.expires_on + '. It can’t be used.', true);
      var here = linesOfLot(l.id).sort(function (a, b) { return Number(b.qty) - Number(a.qty); })[0];
      if (!here) return toast('No stock of lot ' + l.code + ' is on the books. Receive or count it first.', true);
      n.key = spoolKey(here); if (n.actual === '' && n.planned) n.actual = String(Math.min(n.planned, Number(here.qty)));
      render(); toast('Lot ' + l.code + ' chosen.');
    },
    batchrecord: async function (id) {
      var r = by('runs', id); if (!r) return;
      // The window opens straight away, while the click still counts, so it isn't blocked as a pop-up.
      var w = window.open('', '_blank'); if (!w) return toast('Allow pop-ups for POWCHEE OS to print the batch record.', true);
      var d = extra['run:' + id], res = d && d.outputs ? { data: d } : await runLines(id);
      if (res.error) { w.close(); return toast('Couldn’t load the batch: ' + (res.error.message || 'check the connection') + '. Try again.', true); }
      w.document.write(batchRecordHtml(r, res.data)); w.document.close();
    }
  });
  // The weigh screen keeps what was typed, and its totals current.
  document.addEventListener('change', function (e) {
    var t = e.target, f = t.form; if (!f) return;
    if (f.hasAttribute('data-bn')) {
      if (!bnDraft) bnDraft = { v: {} };
      if (t.hasAttribute('data-bn-item')) { t.blur(); bnDraft.v = { item: t.value, qty: val(f, 'qty'), machine: val(f, 'machine'), note: val(f, 'note') }; render(); return; }
      if (t.name) bnDraft.v[t.name] = t.value; bnRefresh();
    }
    if (f.hasAttribute('data-b')) bRefresh();
  });
  document.addEventListener('input', function (e) {
    var t = e.target, f = t.form; if (!f) return;
    if (f.hasAttribute('data-bn')) { if (!bnDraft) bnDraft = { v: {} }; if (t.name) bnDraft.v[t.name] = t.value; bnRefresh(); }
    if (f.hasAttribute('data-b')) bRefresh();
  });

  /* ---------------- results and the batch record */
  // What the inkjet prints on the sticks and the master pouches: the lot code and the best-by.
  function usDate(d) { var p = String(d).split('-'); return p.length === 3 ? p[1] + '/' + p[2] + '/' + p[0] : d; }
  function inkjetText(l) { return 'LOT ' + l.code + (l.expires_on ? '  BEST BY ' + usDate(l.expires_on) : ''); }
  function batchYieldText(b) {
    return (b.yield_pct != null ? 'Yield ' + num(b.yield_pct) + '% (standard ' + num(b.standard_yield) + '%)' : 'Yield not known') +
      ' · ' + money(b.unit_cost, 4) + ' a stick' + (b.standard_cost != null ? ' (standard ' + money(b.standard_cost, 4) + ')' : '');
  }
  function batchResultsCard() {
    var list = S.batch_results.filter(function (b) { return b.status === 'finished'; });
    if (!list.length) return '';
    return card('Batch results', 'Finished powder batches: yield and cost against the recipe', tbl(['Run', 'Flavor', 'Made on', 'Good', 'Yield', 'Standard', 'Cost a stick', 'Standard cost', 'Lot'], list.map(function (b) {
      var low = b.yield_pct != null && Number(b.yield_pct) < Number(b.standard_yield), dear = b.standard_cost != null && Number(b.unit_cost) > Number(b.standard_cost) * 1.05;
      return [b.code, b.item_code, b.made_on || '—', qtyText(b.good_qty, 'stick'), R(b.yield_pct != null ? pill(num(b.yield_pct) + '%', low ? 'warn' : 'ok') : '—'), num(b.standard_yield) + '%',
        R(pill(money(b.unit_cost, 4), dear ? 'warn' : '')), money(b.standard_cost, 4), R(b.lot_code ? esc(b.lot_code) + ' ' + (b.lot_status === 'hold' ? pill('On hold', 'warn') : b.lot_status === 'rejected' ? pill('Rejected', 'bad') : pill('Released', 'ok')) : '—')];
    }), { open: function (i) { return 'run:' + list[i].run_id; } }));
  }
  function batchRecordHtml(r, d) {
    var e = esc, m = by('machines', r.machine_id), o = d.outputs[0] || {}, it = item(o.item_id) || {}, rc = by('recipes', o.recipe_id) || {}, l = o.lot_id ? lot(o.lot_id) : null;
    var br = S.batch_results.find(function (b) { return b.run_id === r.id; }) || {}, at = function (ts) { return ts ? new Date(ts).toLocaleString() : '—'; };
    var used = d.inputs.filter(function (n) { return Number(n.actual_qty) > 0 || r.status !== 'finished'; });
    var rows = used.map(function (n) {
      var i = item(n.item_id) || {}, lt = n.lot_id ? lot(n.lot_id) : null, q = r.status === 'finished' || r.status === 'undone' ? n.actual_qty : n.actual_qty || n.planned_qty;
      return '<tr><td>' + e(i.code + ' · ' + (i.name || '')) + '</td><td>' + e(lt ? lt.code : '—') + '</td><td>' + e(lt && lt.supplier_lot || '—') + '</td><td>' + e(lt && lt.expires_on || '—') + '</td><td>' + e(((loc(n.location_id) || {}).code) || '—') +
        '</td><td class="n">' + e(qtyText(n.planned_qty, i.uom || 'each')) + '</td><td class="n">' + e(q == null ? '—' : qtyText(q, i.uom || 'each')) + '</td><td class="n">' + e(n.unit_cost != null ? money(n.unit_cost, 4) : '—') +
        '</td><td class="n">' + e(n.unit_cost != null && q != null ? money(Number(q) * Number(n.unit_cost)) : '—') + '</td></tr>';
    }).join('');
    var checks = l ? lotChecks(l.id) : [], pack = r.kind === 'pack', T = pack ? 'Pack-out record' : 'Batch record', u = it.uom || 'stick';
    return '<!doctype html><html><head><meta charset="utf-8"><title>' + T + ' ' + e(r.code) + '</title><style>' +
      'body{font:11px -apple-system,Helvetica,Arial,sans-serif;margin:24px;color:#111}h1{font-size:18px;margin:0}h2{font-size:13px;margin:18px 0 4px}' +
      'table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:4px 6px;text-align:left;vertical-align:top}th{background:#eee}td.n{text-align:right;white-space:nowrap}' +
      '.meta td{border:0;padding:2px 12px 2px 0}.sig{display:flex;gap:28px;margin-top:40px}.sig div{flex:1;border-top:1px solid #111;padding-top:4px}.st{font-weight:bold;color:#a00}@page{margin:12mm}</style></head><body>' +
      '<h1>POWCHEE · ' + T + ' ' + e(r.code) + (r.status === 'undone' ? ' <span class="st">UNDONE</span>' : r.status !== 'finished' ? ' <span class="st">NOT FINISHED</span>' : '') + '</h1>' +
      '<table class="meta"><tr><td><b>Product</b> ' + e(it.code + ' · ' + (it.name || '')) + '</td><td><b>Recipe</b> v' + e(rc.version || '?') + '</td><td><b>Made on</b> ' + e(r.made_on || '—') + '</td></tr>' +
      '<tr><td>' + (pack ? '' : '<b>Filler</b> ' + e(m ? m.name : 'not recorded')) + '</td><td><b>Operator</b> ' + e(r.operator || '—') + '</td><td><b>Started</b> ' + e(at(r.started_at)) + ' · <b>Finished</b> ' + e(at(r.finished_at)) + '</td></tr></table>' +
      '<h2>' + (pack ? 'What went in' : 'Ingredients and packaging used') + '</h2><table><tr><th>Item</th><th>Lot</th><th>Supplier lot</th><th>Best by</th><th>From</th><th>Planned</th><th>Used</th><th>Cost each</th><th>Cost</th></tr>' + rows + '</table>' +
      '<h2>What it made</h2><table><tr><th>Planned</th><th>Good</th><th>Rejected</th><th>Yield</th><th>Lot</th><th>Best by</th><th>Into</th><th>Cost each</th><th>Standard cost</th></tr><tr>' +
      '<td class="n">' + e(qtyText(o.planned_qty, u)) + '</td><td class="n">' + e(o.good_qty == null ? '—' : qtyText(o.good_qty, u)) + '</td><td class="n">' + e(qtyText(o.rejected_qty || 0, u)) + '</td>' +
      '<td class="n">' + e(br.yield_pct != null ? num(br.yield_pct) + '% (std ' + num(br.standard_yield) + '%)' : '—') + '</td><td>' + e(l ? l.code : '—') + '</td><td>' + e(o.expires_on || '—') + '</td><td>' + e((loc(o.location_id) || {}).code || '—') + '</td>' +
      '<td class="n">' + e(o.unit_cost != null ? money(o.unit_cost, 4) : '—') + '</td><td class="n">' + e(br.standard_cost != null ? money(br.standard_cost, 4) : cost(o.item_id) ? money(cost(o.item_id).unit_cost, 4) : '—') + '</td></tr></table>' +
      '<p>Cost of what it used ' + e(money(r.input_cost)) + ' · labor ' + e(money(r.labor_cost)) + (pack ? '' : ' · powder wasted ' + e(r.waste_qty != null ? num(r.waste_qty) + ' g' : '—') + (r.waste_note ? ' (' + e(r.waste_note) + ')' : '')) + '</p>' +
      (l ? '<p><b>Inkjet on the ' + e(pack ? 'pouches' : 'sticks') + ':</b> ' + e(inkjetText(l)) + '</p>' : '') +
      (r.notes ? '<p><b>Note</b> ' + e(r.notes) + '</p>' : '') +
      (l ? '<h2>Checks on lot ' + e(l.code) + '</h2>' + (checks.length ? '<table><tr><th>Check</th><th>Result</th><th>Value or note</th><th>By</th><th>When</th></tr>' + checks.map(function (c) {
        return '<tr><td>' + e(c.name) + (c.required ? '' : ' (optional)') + '</td><td>' + e(!c.checked_at ? 'Not checked' : c.passed ? 'Passed' : 'Failed') + '</td><td>' + e(c.kind === 'number' && c.value != null ? num(c.value) + (c.unit ? ' ' + c.unit : '') : c.note || '') + '</td><td>' + e(c.checked_by_email || '') + '</td><td>' + e(c.checked_at ? at(c.checked_at) : '') + '</td></tr>';
      }).join('') + '</table>' : '<p>No checks on this lot.</p>') + '<p>Lot status: ' + e(l.status === 'hold' ? 'on hold' : l.status) + (l.released_at ? ', released ' + e(at(l.released_at)) + (l.released_by_email ? ' by ' + e(l.released_by_email) : '') : '') + '</p>' : '') +
      '<div class="sig"><div>Made by and date</div><div>Checked by and date</div><div>Released by and date</div></div>' +
      '<p style="color:#666;margin-top:16px">Printed ' + e(new Date().toLocaleString()) + ' from POWCHEE OS.</p><script>onload=function(){print()}<\/script></body></html>';
  }

  /* ================================================================ SUPPLIER DOCUMENTS AND ALLERGENS (phase 3, step 7)
   * A document is a file (PDF or phone photo) kept in a private storage bucket only the owner
   * can open, with its kind, what it covers (vendor, item, lot) and its dates. Replacing one adds
   * the new file and archives the old one; files are never deleted from here. Allergens are
   * recorded on each ingredient and rolled up through the recipes by the item_allergens view.
   */
  var DOC_KIND = { coa: 'Certificate of analysis', allergen: 'Allergen statement', spec: 'Specification', sds: 'Safety data sheet',
    certificate: 'Certificate (organic, kosher, GFSI…)', insurance: 'Insurance', agreement: 'Agreement or letter', other: 'Other' };
  var ALLERGENS = [['milk', 'Milk'], ['eggs', 'Eggs'], ['fish', 'Fish'], ['shellfish', 'Crustacean shellfish'], ['tree_nuts', 'Tree nuts'],
    ['peanuts', 'Peanuts'], ['wheat', 'Wheat'], ['soy', 'Soy'], ['sesame', 'Sesame']];
  var DOC_TYPES = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif', webp: 'image/webp' };
  function allergenName(a) { var x = ALLERGENS.find(function (y) { return y[0] === a; }); return x ? x[1] : a; }
  function allergenText(list) { return list && list.length ? list.map(allergenName).join(', ') : 'None'; }
  function activeDocs(field, id) { return S.documents.filter(function (d) { return d.status === 'active' && d[field] === id; }).sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; }); }
  function docCovers(d) {
    var v = by('vendors', d.vendor_id), i = item(d.item_id), l = d.lot_id ? lot(d.lot_id) : null;
    return [v ? v.name : '', i ? i.code : '', l ? 'lot ' + l.code : ''].filter(Boolean).join(' · ') || 'POWCHEE';
  }
  // Where a document's dates stand: expired, expiring within 60 days, or fine.
  function docState(d) {
    if (d.status === 'archived') return { pill: pill('Archived'), soon: false };
    if (!d.expires_on) return { pill: '', soon: false };
    var n = daysTo(d.expires_on);
    return n < 0 ? { pill: pill('Expired', 'bad'), soon: true } : n <= 60 ? { pill: pill('Expires in ' + n + ' days', 'warn'), soon: true } : { pill: '', soon: false };
  }
  function docRows(list) {
    return list.length ? list.map(function (d) {
      return '<div class="item"><div><b>' + esc(d.title) + ' ' + docState(d).pill + '</b><span class="m">' + esc((DOC_KIND[d.kind] || d.kind) + (d.expires_on ? ' · expires ' + d.expires_on : '') + ' · ' + d.file_name) + '</span></div>' +
        '<span class="row">' + btn('Open', 'docopen|' + d.id) + btn('Details', 'open|doc:' + d.id) + '</span></div>';
    }).join('') : '<p class="dsub">No documents yet.</p>';
  }
  function docAlerts() {
    return S.documents.filter(function (d) { return d.status === 'active' && docState(d).soon; }).sort(function (a, b) { return a.expires_on < b.expires_on ? -1 : 1; });
  }
  // Adds a file to the private bucket, then records it. Returns the new document, or null.
  async function addDocument(file, meta) {
    if (!file) { toast('Choose the file: a PDF or a photo.', true); return null; }
    var ext = ((file.name.match(/\.([A-Za-z0-9]{1,5})$/) || [])[1] || '').toLowerCase(), type = file.type || DOC_TYPES[ext] || '';
    if (Object.values(DOC_TYPES).indexOf(type) < 0) { toast('That file type can’t be kept. Use a PDF or a photo (JPEG, PNG, HEIC).', true); return null; }
    if (file.size > 20 * 1024 * 1024) { toast('That file is over 20 MB. Use a smaller scan or photo.', true); return null; }
    var path = localDate().slice(0, 4) + '/' + newId() + (ext ? '.' + ext : '');
    var up; try { up = await sb.storage.from('documents').upload(path, file, { contentType: type, upsert: false }); } catch (e) { up = { error: e }; }
    if (up.error) { toast(isNetwork(up.error) ? 'Adding a file needs a signal. Try again when you are back online.' : 'Couldn’t add the file: ' + up.error.message, true); return null; }
    return await write(sb.from('documents').insert(Object.assign({ file_path: path, file_name: file.name, mime_type: type, size_bytes: file.size }, meta)).select().single(),
      causeName(), ['documents', 'lots_missing_coa']);
  }
  function lotOptions(sel) {
    var list = S.lots.filter(function (l) { var i = item(l.item_id); return i && ['ingredient', 'packaging', 'filament'].indexOf(i.type) >= 0; })
      .sort(function (a, b) { return a.code < b.code ? 1 : -1; }).slice(0, 300);
    return opt('', 'No lot') + list.map(function (l) { return opt(l.id, l.code + ' · ' + ((item(l.item_id) || {}).code || '') + (l.supplier_lot ? ' · supplier lot ' + l.supplier_lot : ''), l.id === sel); }).join('');
  }

  PAGES.push({ id: 'documents', grp: 'Quality', name: 'Documents', title: 'Supplier documents and allergens', eyebrow: 'Quality',
    sub: 'Certificates, allergen statements and other papers from your suppliers, kept privately: only you can open them. Allergens recorded on each ingredient carry through to every stick and product that contains it.', view: function () {
    var act = S.documents.filter(function (d) { return d.status === 'active'; }), alerts = docAlerts(), expired = alerts.filter(function (d) { return daysTo(d.expires_on) < 0; });
    var ing = S.items.filter(function (i) { return i.type === 'ingredient' && i.status === 'active'; }).sort(byCode), unknown = ing.filter(function (i) { return i.allergens == null; });
    var t = ui.tab.docs || 'all', list = (t === 'attention' ? alerts : t === 'archived' ? S.documents.filter(function (d) { return d.status === 'archived'; }) : act.slice().sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; }));
    var at = ui.tab.allergens || 'ingredient', made = S.item_allergens.filter(function (a) { var i = item(a.item_id); return i && i.status === 'active' && (at === 'stick' ? i.type === 'stick' : at === 'product' && i.type === 'product'); }).sort(function (a, b) { return a.code < b.code ? -1 : 1; });
    return kpis([['Documents', String(act.length), 'Active'], ['Expired', String(expired.length), expired.length ? 'Replace them' : 'None'], ['Expiring in 60 days', String(alerts.length - expired.length), ''],
        ['Lots without a certificate', String(S.lots_missing_coa.length), 'Ingredient lots in stock'], ['Allergens not recorded', String(unknown.length), 'Ingredients']]) +
      '<div class="grid">' + card('Documents', t === 'attention' ? 'Expired or expiring in 60 days' : t === 'archived' ? 'Replaced or archived' : 'Newest first', tbl(['Document', 'Kind', 'Covers', 'Issued', 'Expires', ''], list.map(function (d) {
        return [d.title, DOC_KIND[d.kind] || d.kind, docCovers(d), d.issued_on || '—', d.expires_on || '—', R(docState(d).pill)];
      }), { empty: t === 'all' ? 'No documents yet. Add a certificate, allergen statement or spec sheet.' : 'Nothing here.', open: function (i) { return 'doc:' + list[i].id; } }),
        { tools: tabs('docs', ['all', 'attention', 'archived'], ['All', 'Needs attention', 'Archived']) + btn('+ Add document', 'open|docnew:', 'primary') }) +
      card('Lots waiting for a certificate', 'Ingredient lots in stock with no certificate of analysis attached', tbl(['Lot', 'Item', 'Supplier lot', 'In stock', 'Best by'], S.lots_missing_coa.map(function (l) {
        var i = item(l.item_id) || {}; return [l.code, l.item_code + ' · ' + (i.name || ''), l.supplier_lot || '—', qtyText(l.qty, i.uom || 'g'), l.expires_on || '—'];
      }), { empty: 'Every ingredient lot in stock has its certificate.', open: function (i) { return 'docnew:coa~lot~' + S.lots_missing_coa[i].lot_id; } })) +
      card('Allergens', at === 'ingredient' ? 'Recorded on each ingredient. Click one to change it.' : 'Worked out from the ingredients inside, through the active recipes', at === 'ingredient' ? tbl(['Code', 'Name', 'Contains'], ing.map(function (i) {
        return [i.code, i.name, R(i.allergens == null ? pill('Not recorded', 'warn') : esc(allergenText(i.allergens)))];
      }), { empty: 'No ingredients yet.', open: function (k) { return 'allergens:' + ing[k].id; } }) : tbl(['Code', 'Name', 'Contains', 'Still unknown'], made.map(function (a) {
        var i = item(a.item_id) || {}; return [a.code, i.name, allergenText(a.allergens), R(a.unknown.length ? pill(a.unknown.join(', '), 'warn') : '—')];
      }), { empty: 'Nothing here yet.', open: function (k) { return 'item:' + made[k].item_id; } }), { tools: tabs('allergens', ['ingredient', 'stick', 'product'], ['Ingredients', 'Sticks', 'Products']) }) + '</div>';
  } });

  Object.assign(D, {
    // docnew:<kind>~<vendor|item|lot>~<id>, or docnew:replace~<document id>
    docnew: function (arg) {
      var p = (arg || '').split('~'), old = p[0] === 'replace' ? by('documents', p[1]) : null;
      var pre = old ? { kind: old.kind, vendor_id: old.vendor_id, item_id: old.item_id, lot_id: old.lot_id, title: old.title } : { kind: p[0] || 'coa' };
      if (!old && p[1]) pre[p[1] + '_id'] = p[2];
      if (pre.lot_id && !pre.item_id) pre.item_id = (lot(pre.lot_id) || {}).item_id;
      var vendors = S.vendors.filter(function (v) { return v.status === 'active'; }).sort(function (a, b) { return a.name < b.name ? -1 : 1; });
      return head(old ? 'Replace ' + old.title : 'Add a document', '', old ? 'The new file becomes the current one. The old one is kept, archived, and stays in History.' : 'A PDF or a photo. It is stored privately: only you can open it.') +
        '<form class="f" data-form="docnew|' + esc(old ? old.id : '') + '">' +
        lab('Kind', '<select class="field" name="kind">' + Object.keys(DOC_KIND).map(function (k) { return opt(k, DOC_KIND[k], k === pre.kind); }).join('') + '</select>') +
        lab('Title (leave empty to name it from what it covers)', '<input class="field" name="title" value="' + esc(old ? old.title : '') + '">') +
        lab('Vendor', '<select class="field" name="vendor_id">' + opt('', 'No vendor') + vendors.map(function (v) { return opt(v.id, v.name, v.id === pre.vendor_id); }).join('') + '</select>') +
        lab('Item', '<select class="field" name="item_id">' + opt('', 'No item') + itemOptions(pre.item_id) + '</select>') +
        lab('Lot', '<select class="field" name="lot_id">' + lotOptions(pre.lot_id) + '</select>') +
        '<div class="row"><label style="flex:1">Issued<input class="field" type="date" name="issued_on" aria-label="Issued"></label><label style="flex:1">Expires<input class="field" type="date" name="expires_on" aria-label="Expires"></label></div>' +
        lab('File', '<input class="field" type="file" name="file" accept="application/pdf,image/*">') +
        lab('Notes', '<input class="field" name="notes">') + submitRow(old ? 'Replace' : 'Add document') + '</form>';
    },
    doc: function (id) {
      var d = by('documents', id); if (!d) return '';
      var v = by('vendors', d.vendor_id), i = item(d.item_id), l = d.lot_id ? lot(d.lot_id) : null, newer = S.documents.find(function (x) { return x.replaces_id === id; }), older = d.replaces_id ? by('documents', d.replaces_id) : null;
      return head(d.title, docState(d).pill || pill(d.status === 'archived' ? 'Archived' : 'Current', d.status === 'archived' ? '' : 'ok'), (DOC_KIND[d.kind] || d.kind) + ' · ' + docCovers(d)) +
        '<div class="item"><div><b>' + esc(d.file_name) + '</b><span class="m">' + esc((d.size_bytes ? Math.max(1, Math.round(d.size_bytes / 1024)) + ' KB · ' : '') + 'added ' + when(d.created_at)) + '</span></div>' + btn('Open file', 'docopen|' + id, 'primary') + '</div>' +
        (newer ? '<p class="dsub">Replaced by ' + esc(newer.title) + '.</p>' : '') + (older ? '<p class="dsub">Replaces ' + esc(older.title) + '.</p>' : '') +
        '<div class="acts">' + (v ? btn(v.name, 'open|vendor:' + v.id) : '') + (i ? btn(i.code, 'open|item:' + i.id) : '') + (l ? btn('Lot ' + l.code, 'open|lot:' + l.id) : '') + '</div>' +
        '<form class="f" data-form="docedit|' + esc(id) + '">' + lab('Title', '<input class="field" name="title" value="' + esc(d.title) + '">') +
        '<div class="row"><label style="flex:1">Issued<input class="field" type="date" name="issued_on" aria-label="Issued" value="' + esc(d.issued_on || '') + '"></label><label style="flex:1">Expires<input class="field" type="date" name="expires_on" aria-label="Expires" value="' + esc(d.expires_on || '') + '"></label></div>' +
        lab('Notes', '<input class="field" name="notes" value="' + esc(d.notes || '') + '">') + '<div class="acts"><button class="btn" type="submit">Save</button></div></form>' +
        historyOf('documents', id) + '<div class="acts">' + (d.status === 'active' ? btn('Replace with a newer file', 'open|docnew:replace~' + id, 'primary') : '') + archiveBtn('documents', d) + '</div>';
    },
    allergens: function (itemId) {
      var i = item(itemId); if (!i) return '';
      var has = i.allergens || [];
      return head('Allergens in ' + i.code, '', i.name + '. Tick what it contains, from its allergen statement. Every stick and product made with it follows.') +
        '<form class="f" data-form="allergens|' + esc(itemId) + '">' + ALLERGENS.map(function (a) { return '<label class="ck"><input type="checkbox" name="a_' + a[0] + '"' + (has.indexOf(a[0]) >= 0 ? ' checked' : '') + '> ' + esc(a[1]) + '</label>'; }).join('') +
        '<label class="ck"><input type="checkbox" name="none"' + (i.allergens && !i.allergens.length ? ' checked' : '') + '> Contains none of these</label>' +
        submitRow('Save allergens') + '</form>' + '<h4>Documents</h4>' + docRows(activeDocs('item_id', itemId)) + '<div class="acts">' + btn('+ Add allergen statement', 'open|docnew:allergen~item~' + itemId) + '</div>';
    }
  });
  Object.assign(SUBMIT, {
    docnew: async function (el, replaceId) {
      var old = replaceId ? by('documents', replaceId) : null, kind = val(el, 'kind'), iss = val(el, 'issued_on') || null, exp = val(el, 'expires_on') || null;
      var meta = { kind: kind, vendor_id: val(el, 'vendor_id') || null, item_id: val(el, 'item_id') || null, lot_id: val(el, 'lot_id') || null, issued_on: iss, expires_on: exp, notes: val(el, 'notes') || null, replaces_id: old ? old.id : null };
      if (iss && exp && exp < iss) return toast('It can’t expire before it was issued.', true);
      if (meta.lot_id && meta.item_id && (lot(meta.lot_id) || {}).item_id !== meta.item_id) return toast('That lot belongs to another item.', true);
      var cover = meta.lot_id ? (item((lot(meta.lot_id) || {}).item_id) || {}).code + ' lot ' + (lot(meta.lot_id) || {}).code : meta.item_id ? (item(meta.item_id) || {}).code : meta.vendor_id ? (by('vendors', meta.vendor_id) || {}).name : '';
      meta.title = val(el, 'title') || ((DOC_KIND[kind] || 'Document').replace(/ \(.*\)$/, '') + (cover ? ' · ' + cover : ''));
      var d = await addDocument(el.querySelector('[name=file]').files[0], meta);
      if (!d) return;
      toast(old ? 'Replaced. The old file is kept, archived.' : 'Document added.'); ui.drawer = 'doc:' + d.id;
    },
    docedit: async function (el, id) {
      var iss = val(el, 'issued_on') || null, exp = val(el, 'expires_on') || null, title = val(el, 'title');
      if (!title) return toast('Give the document a title.', true);
      if (iss && exp && exp < iss) return toast('It can’t expire before it was issued.', true);
      if (await write(sb.from('documents').update({ title: title, issued_on: iss, expires_on: exp, notes: val(el, 'notes') || null }).eq('id', id), CAUSE, ['documents'])) toast('Saved.');
    },
    allergens: async function (el, itemId) {
      var list = ALLERGENS.filter(function (a) { return val(el, 'a_' + a[0]); }).map(function (a) { return a[0]; }), none = val(el, 'none');
      if (list.length && none) return toast('Untick “Contains none”, or untick the allergens.', true);
      if (!list.length && !none) return toast('Tick what it contains, or “Contains none of these”.', true);
      if (await write(sb.from('items').update({ allergens: list }).eq('id', itemId), CAUSE, ['items', 'item_allergens'])) toast('Allergens saved. Everything made with it is updated.');
    }
  });
  // Opens a file in its own window. The file is fetched by the signed-in app and shown from memory,
  // so no link to it exists outside this window. The window opens first, while the click still counts.
  A.docopen = async function (id) {
    var d = by('documents', id); if (!d) return;
    var w = window.open('', '_blank'); if (!w) return toast('Allow pop-ups for POWCHEE OS to open files.', true);
    var res; try { res = await sb.storage.from('documents').download(d.file_path); } catch (e) { res = { error: e }; }
    if (res.error || !res.data) { w.close(); return toast(isNetwork(res.error) ? 'Opening a file needs a signal.' : 'Couldn’t open the file: ' + ((res.error || {}).message || 'unknown error'), true); }
    var blob = d.mime_type && res.data.type !== d.mime_type ? new Blob([res.data], { type: d.mime_type }) : res.data;
    w.location.href = URL.createObjectURL(blob);
  };

  /* ================================================================ RECALL TRACE (phase 3, step 8)
   * From any lot: what went into it (back to the supplier lots) and everything made from it
   * (forward to the packed lots), through finished runs, from trace_lot. For each lot: how much
   * came in, what is in stock and where, and what left and why, from lot_flow. "Hold everything
   * affected" puts the lot and everything made from it on hold in one step. A practice recall
   * times how long a trace takes, on the database's clock.
   */
  function traceData(lotId) {
    return sb.rpc('trace_lot', { p_lot: lotId }).then(function (t) {
      if (t.error) return { error: t.error };
      var ids = {}; (t.data || []).forEach(function (r) { ids[r.lot_id] = 1; });
      return sb.from('lot_flow').select('*').in('lot_id', Object.keys(ids)).then(function (f) {
        return f.error ? { error: f.error } : { data: { rows: t.data || [], flow: f.data || [] } };
      });
    });
  }
  // One entry per lot reached (nearest step kept), with its flow and the runs that link it.
  function traceLots(d, dir) {
    var acc = {};
    d.rows.filter(function (r) { return r.direction === dir; }).forEach(function (r) {
      var x = acc[r.lot_id] || (acc[r.lot_id] = { lot_id: r.lot_id, depth: r.depth, runs: {}, qty: 0 });
      x.depth = Math.min(x.depth, r.depth); if (r.via_run) x.runs[r.via_run] = 1; x.qty += Number(r.qty) || 0;
    });
    return Object.keys(acc).map(function (k) { var x = acc[k]; x.flow = d.flow.find(function (f) { return f.lot_id === k; }) || {}; return x; })
      .sort(function (a, b) { return a.depth - b.depth || ((lot(a.lot_id) || {}).code < (lot(b.lot_id) || {}).code ? -1 : 1); });
  }
  function whereText(lotId) { return linesOfLot(lotId).map(function (s) { return ((loc(s.location_id) || {}).code || '?') + ' ' + num(s.qty); }).join(', '); }
  function leftText(f, u) {
    var parts = [];
    if (Number(f.used)) parts.push(qtyText(f.used, u) + ' used in runs');
    (f.adjusted_why || []).forEach(function (a) { if (Number(a.qty) > 0) parts.push(qtyText(a.qty, u) + ' ' + String(a.why).replace(/_/g, ' ')); else parts.push(qtyText(-a.qty, u) + ' found (' + a.why + ')'); });
    if (Number(f.undone) > 0) parts.push(qtyText(f.undone, u) + ' taken back by an undo');
    return parts.join(', ') || 'nothing';
  }
  function suppliersOf(itemId) { return S.vendor_items.filter(function (v) { return v.item_id === itemId && v.status === 'active'; }).map(function (v) { return (by('vendors', v.vendor_id) || {}).name; }).filter(function (n) { return n && !/^Unassigned/i.test(n); }).join(', '); }
  // The vendor a lot came from, as recorded when it was received; otherwise who usually supplies the item.
  function lotSupplier(lt) {
    if (!lt) return '';
    if (lt.vendor_id) return (by('vendors', lt.vendor_id) || {}).name || '?';
    var u = suppliersOf(lt.item_id); return u ? 'not recorded (usually ' + u + ')' : '';
  }
  function runCodes(x) { return Object.keys(x.runs).map(function (r) { return (by('runs', r) || {}).code; }).filter(Boolean).join(', '); }
  // Totals of what was made from the lot, per unit: made, in stock, used to make the lots that
  // follow (so already counted further down), and what left stock some other way.
  function traceTotals(fw) {
    var t = {};
    fw.forEach(function (x) { var i = item((lot(x.lot_id) || {}).item_id) || {}, k = i.type === 'product' || i.type === 'stick' ? i.uom : null; if (!k) return;
      var y = t[k] || (t[k] = { made: 0, stock: 0, used: 0 }); y.made += Number(x.flow.came_in) || 0; y.stock += Number(x.flow.on_hand) || 0; y.used += Number(x.flow.used) || 0; });
    return Object.keys(t).map(function (u) { return { u: u, made: t[u].made, stock: t[u].stock, used: t[u].used, gone: t[u].made - t[u].stock - t[u].used }; });
  }
  function totalsText(t) {
    return qtyText(t.made, t.u) + ' made: ' + [qtyText(t.stock, t.u) + ' in stock'].concat(t.used ? [qtyText(t.used, t.u) + ' packed into the lots listed'] : [])
      .concat([t.gone > 0 ? qtyText(t.gone, t.u) + ' left stock (see each lot)' : 'none left stock otherwise']).join(', ');
  }
  var drillClock = null;
  PAGES.push({ id: 'recall', grp: 'Quality', name: 'Recall', title: 'Recall trace', eyebrow: 'Quality', sub: 'Trace any lot both ways: what went into it, back to the supplier lots, and everything made from it, with where that stock is now. Put everything affected on hold in one step, print the report, and practice a recall to know how long it takes.', view: function () {
    var drills = S.recall_drills.slice(0, 30);
    return '<div class="grid">' + card('Trace a lot', 'Type or scan a lot code', '<form class="f pad" data-form="tracefind|x"><div class="row"><input class="field" name="code" data-upper="1" autocapitalize="characters" aria-label="Lot code" placeholder="e.g. L-261208-01" style="flex:1;min-width:160px">' +
        '<button class="btn primary" type="submit">Trace</button>' + btn('Scan', 'tracescan') + btn('Practice recall', 'drillstart') + '</div><p class="dsub">A practice recall starts a clock on the lot you enter, and stops it when you finish the trace.</p></form>') +
      card('Recalls on record', 'Practice recalls, newest first', tbl(['Started', 'Lot', 'Took', 'Lots reached', 'By', 'Notes'], drills.map(function (d) {
        var l = lot(d.lot_id) || {}, s = d.seconds;
        return [when(d.started_at), (l.code || '?') + ' · ' + ((item(l.item_id) || {}).code || ''), d.finished_at ? (s >= 60 ? Math.floor(s / 60) + ' min ' : '') + (s % 60) + ' s' : 'Not finished', d.affected_lots != null ? String(d.affected_lots) : '—', d.created_email || '—', d.notes || '—'];
      }), { empty: 'No practice recalls yet. Run one every few months, and before an audit.', open: function (i) { return 'trace:' + drills[i].lot_id + (drills[i].finished_at ? '' : '~' + drills[i].id); } })) + '</div>';
  } });
  D.trace = function (arg) {
    var p = (arg || '').split('~'), lotId = p[0], drill = p[1] ? by('recall_drills', p[1]) : null, l = lot(lotId); if (!l) return head('Trace', '', 'Lot not found.');
    var i = item(l.item_id) || {}, d = fetchOnce('trace:' + lotId, traceData(lotId));
    var h = head('Trace of lot ' + l.code, lotPill(l), i.code + ' · ' + i.name) +
      (drill && !drill.finished_at ? '<div class="item"><div><b>Practice recall running · <span id="drill-clock" data-start="' + esc(drill.started_at) + '"></span></b><span class="m">Started ' + esc(when(drill.started_at)) + '. Finish when you have everything you’d need to act.</span></div>' + btn('Finish practice recall', 'drillfinish|' + drill.id, 'primary') + '</div>' : '');
    if (d === null) return h + '<p class="dsub">Tracing…</p>';
    if (!d.rows) return h + '<p class="dsub">Couldn’t trace this lot. Check the connection and open it again.</p>';
    var fw = traceLots(d, 'forward'), bk = traceLots(d, 'back'), me = d.flow.find(function (f) { return f.lot_id === lotId; }) || {};
    clearInterval(drillClock); if (drill && !drill.finished_at) drillClock = setInterval(function () { var c = $('#drill-clock'); if (!c) return clearInterval(drillClock); var s = Math.max(0, Math.round((Date.now() - new Date(c.dataset.start)) / 1000)); c.textContent = Math.floor(s / 60) + ':' + pad2(s % 60); }, 1000);
    var totals = traceTotals(fw);
    h += '<p class="dsub">' + esc('This lot: ' + qtyText(me.came_in || 0, i.uom) + ' came in, ' + qtyText(me.on_hand || 0, i.uom) + ' in stock' + (whereText(lotId) ? ' (' + whereText(lotId) + ')' : '') + ', left: ' + leftText(me, i.uom) + '.') + '</p>' +
      (fw.length ? '<p class="dsub"><b>' + esc(fw.length + (fw.length === 1 ? ' lot was' : ' lots were') + ' made from it.') + '</b> ' + esc(totals.map(totalsText).join('; ') + '.') + '</p>' : '<p class="dsub">Nothing was made from this lot.</p>');
    h += '<h4>Made from it</h4>' + (fw.map(function (x) {
      var lt = lot(x.lot_id) || {}, it = item(lt.item_id) || {};
      return '<div class="item"><div><b>' + esc(lt.code + ' · ' + it.code) + ' ' + lotPill(lt) + '</b><span class="m">' + esc(qtyText(x.flow.came_in || 0, it.uom) + ' made · ' + qtyText(x.flow.on_hand || 0, it.uom) + ' in stock' + (whereText(x.lot_id) ? ' (' + whereText(x.lot_id) + ')' : '') + ' · left: ' + leftText(x.flow, it.uom) + (lt.expires_on ? ' · best by ' + lt.expires_on : '') + ' · via ' + runCodes(x)) + '</span></div>' + btn('Lot', 'open|lot:' + x.lot_id) + '</div>';
    }).join('') || '<p class="dsub">Nothing.</p>');
    h += '<h4>What went into it</h4>' + (bk.map(function (x) {
      var lt = lot(x.lot_id) || {}, it = item(lt.item_id) || {}, docs = activeDocs('lot_id', x.lot_id), sup = lotSupplier(lt);
      return '<div class="item"><div><b>' + esc(lt.code + ' · ' + it.code) + '</b><span class="m">' + esc([lt.supplier_lot ? 'supplier lot ' + lt.supplier_lot : '', sup ? 'from ' + sup : '', lt.expires_on ? 'best by ' + lt.expires_on : '', qtyText(x.qty, it.uom) + ' used', 'via ' + runCodes(x)].filter(Boolean).join(' · ')) + '</span>' +
        (it.type === 'ingredient' ? '<span class="m">' + esc(docs.length ? docs.map(function (d2) { return d2.title; }).join(', ') : 'No certificate on file') + '</span>' : '') + '</div>' + btn('Lot', 'open|lot:' + x.lot_id) + '</div>';
    }).join('') || '<p class="dsub">Nothing: this lot came ' + (l.vendor_id ? 'from ' + esc((by('vendors', l.vendor_id) || {}).name || '?') : 'from a supplier or starting stock') + (l.supplier_lot ? ' (supplier lot ' + esc(l.supplier_lot) + ')' : '') + '.</p>');
    var open = [lotId].concat(fw.map(function (x) { return x.lot_id; })).filter(function (id) { return (lot(id) || {}).status === 'available'; }).length;
    h += '<h4>Act</h4><form class="f" data-form="recallhold|' + esc(lotId) + '">' + lab('Hold this lot and everything made from it, because', '<input class="field" name="reason" placeholder="e.g. Supplier recall of lot SUP-123">') +
      '<div class="acts"><button class="btn danger" type="submit"' + (open ? '' : ' disabled') + '>' + (open ? 'Hold everything affected (' + open + (open === 1 ? ' lot' : ' lots') + ')' : 'Everything affected is already on hold') + '</button>' + btn('Print recall report', 'recallprint|' + lotId) + '</div></form>';
    return h;
  };
  Object.assign(SUBMIT, {
    tracefind: async function (el) {
      var c = val(el, 'code').toUpperCase(), l = S.lots.find(function (x) { return x.code === c || (x.supplier_lot && x.supplier_lot.toUpperCase() === c); });
      if (!l) return toast('No lot has the code ' + c + '.', true);
      if (el.dataset.drill === '1') return startDrill(l.id);
      extra['trace:' + l.id] = undefined; ui.drawer = 'trace:' + l.id;
    },
    recallhold: async function (el, lotId) {
      var reason = val(el, 'reason'), l = lot(lotId) || {}; if (!reason) return toast('Say why everything is going on hold.', true);
      if (!confirm('Put lot ' + l.code + ' and everything made from it on hold? They can’t be used, packed or shipped until each is released.')) return;
      var r; try { r = await sb.rpc('recall_hold', { p_lot: lotId, p_reason: reason }).setHeader('x-cause', causeName()); } catch (e) { r = { error: e }; }
      if (r.error) return toast(isNetwork(r.error) ? 'No signal. Try again when you are back online.' : r.error.message, true);
      queue(['lots', 'lot_checks', 'stock_by_item']); extra['trace:' + lotId] = undefined;
      var d = r.data || {}; toast((d.held || []).length + ' put on hold' + ((d.already || []).length ? ', ' + d.already.length + ' already on hold' : '') + ((d.rejected || []).length ? ', ' + d.rejected.length + ' rejected before' : '') + '.');
    }
  });
  async function startDrill(lotId) {
    var res = await write(sb.from('recall_drills').insert({ lot_id: lotId, kind: 'practice' }).select().single(), causeName(), ['recall_drills']);
    if (!res) return;
    S.recall_drills.unshift(res); extra['trace:' + lotId] = undefined; ui.drawer = 'trace:' + lotId + '~' + res.id; render();
    toast('Practice recall started. The clock is running.');
  }
  Object.assign(A, {
    tracescan: async function () {
      var text = await PowcheeScan.open({ accept: function (t) { return (codeTarget(t) || '').indexOf('lot:') === 0; } });
      if (text) { var id = codeTarget(text).slice(4); extra['trace:' + id] = undefined; ui.drawer = 'trace:' + id; render(); }
    },
    drillstart: function () {
      var f = document.querySelector('form[data-form="tracefind|x"]'), c = f ? val(f, 'code').toUpperCase() : '';
      var l = S.lots.find(function (x) { return x.code === c || (x.supplier_lot && x.supplier_lot.toUpperCase() === c); });
      if (!l) return toast('Type the lot code to practice on, then press Practice recall.', true);
      startDrill(l.id);
    },
    drillfinish: async function (id) {
      var dr = by('recall_drills', id); if (!dr) return;
      var d = extra['trace:' + dr.lot_id], fw = d && d.rows ? traceLots(d, 'forward') : [], totals = traceTotals(fw);
      var notes = prompt('Anything to note about this practice recall? (optional)') || null;
      var r; try { r = await sb.rpc('finish_recall_drill', { p_drill: id, p_summary: { lots_made_from_it: fw.length, totals: totals }, p_notes: notes }).setHeader('x-cause', causeName()); } catch (e) { r = { error: e }; }
      if (r.error) return toast(r.error.message, true);
      clearInterval(drillClock); queue(['recall_drills']);
      var s = r.data.seconds; toast('Practice recall finished in ' + (s >= 60 ? Math.floor(s / 60) + ' min ' : '') + (s % 60) + ' s. ' + r.data.affected_lots + ' lots reached.');
      ui.drawer = 'trace:' + dr.lot_id;
    },
    recallprint: async function (lotId) {
      var w = window.open('', '_blank'); if (!w) return toast('Allow pop-ups for POWCHEE OS to print the recall report.', true);
      var d = extra['trace:' + lotId], res = d && d.rows ? { data: d } : await traceData(lotId);
      if (res.error) { w.close(); return toast('Couldn’t trace the lot: ' + (res.error.message || 'check the connection'), true); }
      w.document.write(recallReportHtml(lotId, res.data)); w.document.close();
    }
  });
  function recallReportHtml(lotId, d) {
    var e = esc, l = lot(lotId) || {}, i = item(l.item_id) || {}, fw = traceLots(d, 'forward'), bk = traceLots(d, 'back'), me = d.flow.find(function (f) { return f.lot_id === lotId; }) || {};
    var row = function (x, back) {
      var lt = lot(x.lot_id) || {}, it = item(lt.item_id) || {}, f = x.flow;
      return '<tr><td>' + e(lt.code) + '</td><td>' + e(it.code + ' · ' + (it.name || '')) + '</td><td>' + e(lt.status === 'hold' ? 'on hold' : lt.status || '') + '</td><td>' + e(lt.expires_on || '—') + '</td>' +
        (back ? '<td>' + e(lt.supplier_lot || '—') + '</td><td>' + e(lotSupplier(lt) || '—') + '</td><td>' + e(activeDocs('lot_id', x.lot_id).map(function (d2) { return d2.title; }).join('; ') || '—') + '</td><td class="n">' + e(qtyText(x.qty, it.uom)) + '</td>'
              : '<td class="n">' + e(qtyText(f.came_in || 0, it.uom)) + '</td><td class="n">' + e(qtyText(f.on_hand || 0, it.uom)) + '</td><td>' + e(whereText(x.lot_id) || '—') + '</td><td>' + e(leftText(f, it.uom)) + '</td>') +
        '<td>' + e(runCodes(x)) + '</td></tr>';
    };
    return '<!doctype html><html><head><meta charset="utf-8"><title>Recall report ' + e(l.code) + '</title><style>' +
      'body{font:11px -apple-system,Helvetica,Arial,sans-serif;margin:24px;color:#111}h1{font-size:18px;margin:0}h2{font-size:13px;margin:18px 0 4px}' +
      'table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:4px 6px;text-align:left;vertical-align:top}th{background:#eee}td.n{text-align:right;white-space:nowrap}@page{margin:12mm}</style></head><body>' +
      '<h1>POWCHEE · Recall report for lot ' + e(l.code) + '</h1>' +
      '<p>' + e(i.code + ' · ' + (i.name || '')) + (l.supplier_lot ? ' · supplier lot ' + e(l.supplier_lot) : '') + (lotSupplier(l) ? ' · from ' + e(lotSupplier(l)) : '') +
      (activeDocs('lot_id', lotId).length ? ' · documents: ' + e(activeDocs('lot_id', lotId).map(function (d2) { return d2.title; }).join('; ')) : '') + (l.expires_on ? ' · best by ' + e(l.expires_on) : '') + ' · status ' + e(l.status === 'hold' ? 'on hold' : l.status) +
      '<br>' + e(qtyText(me.came_in || 0, i.uom) + ' came in, ' + qtyText(me.on_hand || 0, i.uom) + ' in stock, left: ' + leftText(me, i.uom)) + '</p>' +
      '<p><b>Made from it:</b> ' + e(fw.length + ' lots. ' + traceTotals(fw).map(totalsText).join('; ') + '.') + '</p>' +
      '<h2>Everything made from it</h2><table><tr><th>Lot</th><th>Item</th><th>Status</th><th>Best by</th><th>Made</th><th>In stock</th><th>Where</th><th>Left stock</th><th>Via run</th></tr>' + (fw.map(function (x) { return row(x, false); }).join('') || '<tr><td colspan="9">Nothing.</td></tr>') + '</table>' +
      '<h2>What went into it</h2><table><tr><th>Lot</th><th>Item</th><th>Status</th><th>Best by</th><th>Supplier lot</th><th>Supplier</th><th>Documents</th><th>Used</th><th>Via run</th></tr>' + (bk.map(function (x) { return row(x, true); }).join('') || '<tr><td colspan="9">Nothing: a supplier or starting-stock lot.</td></tr>') + '</table>' +
      '<p style="margin-top:24px">Shipped to customers: not tracked yet (orders arrive in phase 5). Units that left stock are listed above with the reason recorded.</p>' +
      '<p style="color:#666">Printed ' + e(new Date().toLocaleString()) + ' from POWCHEE OS.</p><script>onload=function(){print()}<\/script></body></html>';
  }

  /* ================================================================ PRICE WATCH
   * What each source charges for a bought item, read once a day so it can be bought where
   * and when it is cheapest. The reading is done by the POWCHEE OS app on the Mac: it opens
   * each source page in a hidden browser and runs readPrices() there, then hands the answers
   * back to this page, which saves them. A browser tab or the phone can show the prices and
   * take a typed-in price, but can't read another site's page.
   */

  // Runs inside a store page (not in this app), so it uses nothing from this file.
  async function readPrices(jobs) {
    var out = [], feed = null;
    for (var k = 0; k < jobs.length; k++) {
      var j = jobs[k], w = j.watch || {};
      try {
        if (w.kind === 'shopify_variant') {            // the store's own product feed
          if (!feed) {
            var r = await fetch(location.pathname.replace(/\/$/, '') + '.js', { credentials: 'omit' });
            if (!r.ok) throw new Error('the product feed answered ' + r.status);
            feed = await r.json();
          }
          var v = (feed.variants || []).filter(function (x) { return String(x.id) === String(w.variant_id); })[0];
          if (!v) throw new Error('this color is no longer listed');
          out.push({ id: j.id, ok: true, price: v.price / 100, list_price: v.compare_at_price ? v.compare_at_price / 100 : null, in_stock: !!v.available });
        } else if (w.kind === 'page_attr') {           // a price written into the page
          var el = document.querySelector(w.selector);
          var p = el ? Number(String(el.getAttribute(w.attr) || '').replace(/[^0-9.]/g, '')) : 0;
          if (!(p > 0)) throw new Error('price not found on the page');
          out.push({ id: j.id, ok: true, price: p, list_price: null, in_stock: null });
        } else if (w.kind === 'jsonld_offer') {        // listing data the page publishes for search engines
          var prod = null;
          document.querySelectorAll('script[type="application/ld+json"]').forEach(function (sc) {
            if (prod) return;
            try { var d = JSON.parse(sc.textContent); (Array.isArray(d) ? d : d['@graph'] || [d]).forEach(function (x) { if (!prod && x && x['@type'] === 'Product') prod = x; }); } catch (e) { /* not this one */ }
          });
          if (!prod) throw new Error('listing data not found on the page');
          if (w.expect && (String(prod.name) + ' ' + String(prod.description || '')).toLowerCase().indexOf(String(w.expect).toLowerCase()) < 0) throw new Error('the page no longer looks like ' + w.expect);
          var o = prod.offers || {}, offers = Array.isArray(o) ? o : o.offers ? [].concat(o.offers) : [o];
          if (offers.length !== 1) throw new Error('the page lists ' + offers.length + ' offers, so the price is unclear');
          var pr = Number(offers[0].price), av = String(offers[0].availability || '');
          if (!(pr > 0)) throw new Error('price not found on the page');
          out.push({ id: j.id, ok: true, price: pr, list_price: null, in_stock: /InStock/i.test(av) ? true : /OutOfStock|SoldOut|Discontinued/i.test(av) ? false : null });
        } else throw new Error('this page has no way to be read yet');
      } catch (e) { out.push({ id: j.id, ok: false, note: String((e && e.message) || e).slice(0, 200) }); }
    }
    return out;
  }

  var nativeFetch = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.powcheeFetch;
  var priceRun = null, autoPriceTimer = null;
  function watchedSources() { return S.price_watch.filter(function (w) { return w.watched && w.url && by('vendor_items', w.vendor_item_id); }); }
  function startPriceCheck(auto) {
    if (!nativeFetch) return auto ? null : toast('Prices are read by the POWCHEE OS app on the Mac. Open it there, or type a price in below.', true);
    if (priceRun) return;
    var src = watchedSources(), pages = {};
    if (!src.length) return auto ? null : toast('No price sources are set up yet.', true);
    src.forEach(function (w) { (pages[w.url] = pages[w.url] || []).push({ id: w.vendor_item_id, watch: by('vendor_items', w.vendor_item_id).watch }); });
    priceRun = { id: String(Date.now()), pages: pages };
    try { localStorage.setItem(KEY + 'pricecheck', localDate()); } catch (e) { /* storage full: the server's dates still stop repeats */ }
    nativeFetch.postMessage({ request: priceRun.id, script: readPrices.toString(), pages: Object.keys(pages).map(function (u) { return { url: u, jobs: pages[u] }; }) });
    var mine = priceRun.id;
    setTimeout(function () { if (priceRun && priceRun.id === mine) { priceRun = null; toast('The price check didn’t finish. Try again later.', true); render(); } }, 8 * 60000);
    render();
  }
  // Once a day, a little after the app opens, if nothing has checked today.
  function autoPrices() {
    if (!nativeFetch || autoPriceTimer || priceRun || !ui.role) return;
    var src = watchedSources(), today = localDate(), stored = null;
    try { stored = localStorage.getItem(KEY + 'pricecheck'); } catch (e) { /* ignore */ }
    if (!src.length || stored === today || src.every(function (w) { return w.tried_on === today; })) return;
    autoPriceTimer = setTimeout(function () { startPriceCheck(true); }, 8000);
  }
  window.PowcheeNative = {
    fetched: async function (res) {
      if (dealRun && res && String(res.request) === dealRun.id) return dealsFetched(res);
      if (!priceRun || !res || String(res.request) !== priceRun.id) return;
      var sent = priceRun.pages, checks = [];
      priceRun = null;
      Object.keys(sent).forEach(function (u) {
        var page = (res.pages || []).filter(function (x) { return x.url === u; })[0] || {}, answers = page.ok && Array.isArray(page.result) ? page.result : [];
        sent[u].forEach(function (job) {                   // only answers for what was asked, and only sane numbers
          var a = answers.filter(function (x) { return x && x.id === job.id; })[0], price = a ? Number(a.price) : NaN;
          if (a && a.ok && isFinite(price) && price > 0 && price < 100000) checks.push({ vendor_item_id: job.id, ok: true, price: price, list_price: isFinite(Number(a.list_price)) && Number(a.list_price) > 0 ? Number(a.list_price) : null, in_stock: a.in_stock === true ? true : a.in_stock === false ? false : null });
          else checks.push({ vendor_item_id: job.id, ok: false, note: String((a && a.note) || page.error || 'the page did not load').slice(0, 200) });
        });
      });
      var r; try { r = await sb.rpc('record_price_checks', { p_checks: checks, p_local_date: localDate() }).setHeader('x-cause', 'Price watch'); } catch (e) { r = { error: e }; }
      if (r.error) toast('Couldn’t save the prices: ' + r.error.message, true);
      else { toast('Prices checked: ' + checks.filter(function (c) { return c.ok; }).length + ' of ' + checks.length + ' read.'); queue(['price_watch', 'price_landed']); }
      render();
    }
  };

  function packLabel(w, i) { var q = Number(w.pack_qty) || 1; return i.uom === 'g' && q >= 1000 && q % 1000 === 0 ? (q / 1000) + ' kg spool' : q === 1 ? (i.uom === 'each' ? 'piece' : i.uom) : num(q) + ' ' + i.uom; }
  /* Buy on landed price: what a pack really costs in an order of the chosen size, after the store's
   * bulk discount (or a confirmed deal) and the order's shipping. Worked out by the price_landed view. */
  var ORDER_SIZES = [1, 4, 7, 10, 20];
  function orderSize() { var n = 10; try { n = Number(localStorage.getItem(KEY + 'ordersize')) || 10; } catch (e) { /* storage blocked: the default */ } return ORDER_SIZES.indexOf(n) >= 0 ? n : 10; }
  function landedOf(w, n) { return S.price_landed.find(function (l) { return l.vendor_item_id === w.vendor_item_id && l.qty === (n || orderSize()); }); }
  function priceGroups() {
    var g = {}, n = orderSize();
    S.price_watch.forEach(function (w) { (g[w.item_id] = g[w.item_id] || []).push(w); });
    var key = function (w) { var l = landedOf(w, n); return l ? Number(l.landed) : w.price != null ? Number(w.price) : Infinity; };
    return Object.keys(g).map(function (id) { return { item: item(id) || { code: '?', name: '' }, sources: g[id].sort(function (a, b) { return key(a) - key(b); }) }; })
      .sort(function (a, b) { return a.item.code < b.item.code ? -1 : 1; });
  }
  // The cheapest landed source that has the item in stock; if none says so, the cheapest of all.
  function bestSource(sources) { var p = sources.filter(function (w) { return w.price != null; }); return p.filter(function (w) { return w.in_stock !== false; })[0] || p[0] || null; }
  var SIGNAL = { buy: ['Buy now', 'ok'], wait: ['Wait', 'warn'], usual: ['Usual price', ''], learning: ['Learning', ''] };
  function priceVerdict(b) {
    if (!b) return ['No price yet', ''];
    var l = landedOf(b, 1), s = l ? SIGNAL[l.signal] || [l.signal, ''] : ['Usual price', ''];
    return l && l.signal === 'learning' ? ['Day ' + b.days + ' of history', ''] : l && l.deal_pct != null ? ['Deal: ' + num(l.deal_pct) + '% off', 'ok'] : s;
  }
  function vsAvg(w) {
    var l = landedOf(w, 1); if (!l || l.vs_avg_pct == null) return '';
    var p = Number(l.vs_avg_pct); return Math.abs(p) < 0.5 ? 'at its 30-day average' : (p > 0 ? '+' : '') + num(p) + '% vs 30-day avg';
  }
  function landedText(w, n) {
    var l = landedOf(w, n); if (!l) return w.price != null ? money(w.price) : '—';
    return money(l.landed) + (Number(l.total_pct) ? ' (' + num(l.total_pct) + '% off)' : '') + (l.shipping_known ? '' : ' + shipping?');
  }
  function vendorName(w) { return (by('vendors', w.vendor_id) || {}).name || '?'; }
  function tiersText(v) { var t = v.bulk_tiers || []; return t.length ? t.map(function (x) { return x.min_qty + '+: ' + num(x.pct_off) + '%'; }).join(', ') : 'None'; }
  function shipText(v) { return (v.ship_fee == null ? 'Shipping not known' : Number(v.ship_fee) ? money(v.ship_fee) + ' shipping' : 'Free shipping') + (v.free_ship_over != null ? ', free over ' + money(v.free_ship_over) : ''); }
  function dealLive(d) { var t = localDate(); return d.status === 'active' && d.confirmed && (!d.starts_on || d.starts_on <= t) && (!d.ends_on || d.ends_on >= t); }
  function openDeals() { var t = localDate(); return S.deals.filter(function (d) { return d.status === 'active' && (!d.ends_on || d.ends_on >= t); }).sort(function (a, b) { return (b.confirmed - a.confirmed) || (a.last_seen_at < b.last_seen_at ? 1 : -1); }); }
  function buyNow() {
    return priceGroups().map(function (g) { return { g: g, b: bestSource(g.sources) }; }).filter(function (x) { return x.b && priceVerdict(x.b)[1] === 'ok'; });
  }
  function lastDealCheck() { return S.deal_checks.reduce(function (a, c) { return !a || c.checked_at > a ? c.checked_at : a; }, null); }

  PAGES.push({ id: 'prices', name: 'Price watch', title: 'Price watch', eyebrow: 'Catalog', sub: 'What each place really charges for the things you buy, checked once a day: the landed price after the store’s bulk discount, any confirmed deal and shipping, for the order size you pick. Buy when a price is well under its own 30-day average, or a deal is on.', view: function () {
    var groups = priceGroups(), n = orderSize(), last = S.price_watch.reduce(function (a, w) { return w.tried_at && (!a || w.tried_at > a) ? w.tried_at : a; }, null);
    var buys = buyNow(), deals = openDeals(), live = deals.filter(dealLive), dc = lastDealCheck(), dealVendors = S.vendors.filter(function (v) { return v.status === 'active' && v.deal_url; });
    var vendors = S.vendors.filter(function (v) { return v.status === 'active' && S.price_watch.some(function (w) { return w.vendor_id === v.id; }); }).sort(function (a, b) { return a.name < b.name ? -1 : 1; });
    return kpis([['Buy now', String(buys.length), 'Well under the 30-day average, or a deal is on'], ['Deals on', String(live.length), deals.length - live.length ? (deals.length - live.length) + ' found, waiting for you to confirm' : 'Confirmed and in date'],
        ['Prices checked', last ? when(last) : 'Never', nativeFetch ? 'Daily, while this app is open on the Mac' : 'Done by the POWCHEE OS app on the Mac'],
        ['Deals checked', dc ? when(dc) : 'Never', 'Weekly: ' + dealVendors.map(function (v) { return v.name; }).join(', ')]]) +
      '<div class="grid">' + card('Prices', priceRun ? 'Checking now…' : 'Landed price per spool in an order of ' + n + ', cheapest in stock first', tbl(['Item', 'Name', 'Best landed', 'Where', 'Sticker', 'Elsewhere', ''], groups.map(function (g) {
        var b = bestSource(g.sources), v = priceVerdict(b);
        return [g.item.code, g.item.name, b ? landedText(b, n) : '—', b ? vendorName(b) + (b.in_stock === false ? ' (out of stock)' : '') : '—', b && b.price != null ? money(b.price) + (vsAvg(b) ? ' · ' + vsAvg(b) : '') : '—',
          g.sources.filter(function (w) { return w !== b; }).map(function (w) { return vendorName(w) + ' ' + (w.price != null ? landedText(w, n) + (w.in_stock === false ? ', out of stock' : '') : 'not read'); }).join(' · ') || '—',
          R(pill(v[0], v[1]))];
      }), { empty: 'Nothing is being watched yet.', open: function (i) { return 'prices:' + groups[i].item.id; } }),
      { tools: '<div class="tabs" role="tablist">' + ORDER_SIZES.map(function (s) { return '<button type="button" role="tab" aria-selected="' + (s === n) + '" data-a="ordersize|' + s + '">' + s + (s === 1 ? ' spool' : '') + '</button>'; }).join('') + '</div>' + (priceRun ? '' : btn('Check prices now', 'pricecheck', 'primary')) }) +
      card('Deals', 'Sales and promo codes. Found ones are suggestions: confirm a deal, with its percentage, to count it in landed prices.', tbl(['Vendor', 'Deal', 'Code', 'Off', 'Ends', 'From', ''], deals.map(function (d) {
        return [(by('vendors', d.vendor_id) || {}).name || '?', d.title, d.code || '—', d.pct_off != null ? num(d.pct_off) + '%' : '—', d.ends_on || '—', cap(d.source) + (d.source === 'banner' ? ' · seen ' + when(d.last_seen_at) : ''),
          R(dealLive(d) ? pill('Counting', 'ok') : d.confirmed ? pill('Not started') : pill('Suggested', 'warn'))];
      }), { empty: 'No deals right now. The weekly check reads the store banners; add newsletter codes by hand.', open: function (i) { return 'deal:' + deals[i].id; } }),
      { tools: (dealRun ? '' : btn('Check deals now', 'dealcheck')) + btn('+ Add a deal', 'open|deal:new', 'primary') }) +
      card('Buying rules', 'Each store’s bulk discounts and shipping. Click a store to change them.', tbl(['Store', 'Bulk discounts', 'Shipping', 'Codes add to bulk discounts', 'Deal page'], vendors.map(function (v) {
        return [v.name, tiersText(v), R(esc(shipText(v)) + (v.ship_fee == null && !(v.free_ship_over != null) ? ' ' + pill('Check', 'warn') : v.ship_fee == null ? ' ' + pill('Fee below free total not known', 'warn') : '')), v.promo_stacks ? 'Yes' : 'No', v.deal_url ? v.deal_url.replace(/^https:\/\/(www\.)?/, '') : '—'];
      }), { empty: 'No stores yet.', open: function (i) { return 'vendor:' + vendors[i].id; } })) + '</div>';
  } });
  D.prices = function (itemId) {
    var i = item(itemId); if (!i) return '';
    var n = orderSize(), sources = (priceGroups().filter(function (g) { return g.item.id === itemId; })[0] || { sources: [] }).sources, b = bestSource(sources), v = priceVerdict(b);
    var hist = fetchOnce('prices:' + itemId, sb.from('price_checks').select('vendor_item_id, checked_on, price, in_stock, source').in('vendor_item_id', sources.map(function (w) { return w.vendor_item_id; })).eq('ok', true).order('checked_at', { ascending: false }).limit(30));
    var h = head(i.code, pill(v[0], v[1]), i.name) + '<h4>Where to buy, landed per ' + esc(b ? packLabel(b, i) : 'pack') + '</h4>' +
      (sources.length ? '<div class="scroll"><table><thead><tr><th>Store</th>' + ORDER_SIZES.map(function (s) { return '<th class="num">' + s + (s === 1 ? ' spool' : '') + '</th>'; }).join('') + '</tr></thead><tbody>' + sources.map(function (w) {
        return '<tr><td>' + esc(vendorName(w)) + (w.in_stock === false ? ' (out)' : '') + '</td>' + ORDER_SIZES.map(function (s) {
          var l = landedOf(w, s); return '<td class="num"' + (s === n ? ' style="font-weight:600"' : '') + '>' + (l ? esc(money(l.landed)) + (l.shipping_known ? '' : '*') : '—') + '</td>';
        }).join('') + '</tr>';
      }).join('') + '</tbody></table></div>' + (sources.some(function (w) { var l = landedOf(w, 1); return l && !l.shipping_known; }) ? '<p class="dsub">* Shipping not known for this store yet, so it isn’t included. Set it under Buying rules.</p>' : '') : '') +
      (sources.map(function (w) {
        var sub = w.price != null ? ['sticker ' + money(w.price) + ' per ' + packLabel(w, i)].concat(w.list_price != null && Number(w.list_price) > Number(w.price) ? ['was ' + money(w.list_price)] : []).concat(w.in_stock === true ? ['in stock'] : w.in_stock === false ? ['out of stock'] : []).concat(['read ' + when(w.checked_at)]) : ['No price read yet'];
        var more = w.low_90 != null ? '90 days: ' + money(w.low_90) + ' to ' + money(w.high_90) + ' · 30-day average ' + money(w.avg_30) + (vsAvg(w) ? ' · today ' + vsAvg(w) : '') : '';
        var l = landedOf(w, n), unit = l ? Number(l.landed_unit) : w.price != null ? Number(w.price) / (Number(w.pack_qty) || 1) : null;
        return '<div class="item"><div><b>' + esc(vendorName(w) + (w === b ? ' · best now' : '')) + ' ' + pill(priceVerdict(w)[0], priceVerdict(w)[1]) + '</b><span class="m">' + esc(sub.join(' · ')) + '</span>' + (more ? '<span class="m">' + esc(more) + '</span>' : '') +
          (w.tried_ok === false ? '<span class="m">Last try failed: ' + esc(w.tried_note || 'no reason given') + '</span>' : '') + '</div><span class="row">' +
          (w.url ? '<a class="btn sm" href="' + esc(w.url) + '" target="_blank" rel="noopener">Open ' + esc(String(w.url).replace(/^https?:\/\/(www\.)?/, '').split('/')[0]) + '</a>' : '') +
          (unit != null && Math.abs(unit - Number(w.unit_cost)) > 1e-7 ? btn('Use landed for costs', 'pricecost|' + w.vendor_item_id) : '') + '</span></div>';
      }).join('') || '<p class="dsub">No sources yet. Add this item to a vendor first.</p>');
    h += '<h4>Type in a price</h4><form class="f" data-form="priceman|' + esc(itemId) + '"><div class="row"><label style="flex:2">Where<select class="field" name="src" aria-label="Where">' +
      sources.map(function (w) { return opt(w.vendor_item_id, vendorName(w)); }).join('') + '</select></label><label style="flex:1">Sticker price per pack<input class="field" name="price" aria-label="Price per pack" inputmode="decimal" required></label></div>' +
      '<label class="ck"><input type="checkbox" name="stock" aria-label="In stock" checked> In stock</label>' + submitRow('Save price') + '</form>';
    h += '<h4>Recent readings</h4>' + (hist === null ? '<p class="dsub">Loading…</p>' : hist.length ? hist.slice(0, 12).map(function (c) {
      var w = sources.filter(function (x) { return x.vendor_item_id === c.vendor_item_id; })[0];
      return '<div class="item"><div><b>' + esc(money(c.price) + ' · ' + (w ? vendorName(w) : '')) + '</b><span class="m">' + esc(c.checked_on + (c.in_stock === false ? ' · out of stock' : '') + (c.source === 'manual' ? ' · typed in' : '')) + '</span></div><span></span></div>';
    }).join('') : '<p class="dsub">None yet.</p>');
    return h;
  };
  D.deal = function (id) {
    var isNew = id === 'new', d = isNew ? { source: 'newsletter', confirmed: true } : by('deals', id); if (!d) return '';
    var vs = S.vendors.filter(function (v) { return v.status === 'active'; }).sort(function (a, b) { return a.name < b.name ? -1 : 1; });
    return head(isNew ? 'Add a deal' : d.title, isNew ? '' : dealLive(d) ? pill('Counting', 'ok') : d.status === 'archived' ? pill('Archived') : d.confirmed ? pill('Not started') : pill('Suggested', 'warn'),
        isNew ? 'A sale or promo code, for example from a newsletter. Once confirmed with its percentage, it counts in landed prices while it is in date.' : d.source === 'banner' ? 'Found on ' + ((by('vendors', d.vendor_id) || {}).name || 'the store') + '’s page, first ' + when(d.first_seen_at) + ', last ' + when(d.last_seen_at) + '.' : '') +
      '<form class="f" data-form="deal|' + esc(isNew ? 'new' : id) + '">' +
      lab('Store', '<select class="field" name="vendor_id">' + vs.map(function (v) { return opt(v.id, v.name, v.id === d.vendor_id); }).join('') + '</select>') +
      lab('What it says', '<input class="field" name="title" value="' + esc(d.title || '') + '" placeholder="e.g. Black Friday: 25% off all PLA">') +
      '<div class="row"><label style="flex:1">Code<input class="field" name="code" aria-label="Code" value="' + esc(d.code || '') + '" placeholder="none"></label><label style="flex:1">Percent off<input class="field" name="pct_off" aria-label="Percent off" inputmode="decimal" value="' + esc(d.pct_off != null ? Number(d.pct_off) : '') + '"></label></div>' +
      '<div class="row"><label style="flex:1">Starts<input class="field" type="date" name="starts_on" aria-label="Starts" value="' + esc(d.starts_on || '') + '"></label><label style="flex:1">Ends<input class="field" type="date" name="ends_on" aria-label="Ends" value="' + esc(d.ends_on || '') + '"></label></div>' +
      lab('From', '<select class="field" name="source">' + [['newsletter', 'Newsletter'], ['banner', 'Store banner'], ['manual', 'Other']].map(function (o) { return opt(o[0], o[1], o[0] === d.source); }).join('') + '</select>') +
      '<label class="ck"><input type="checkbox" name="confirmed"' + (d.confirmed ? ' checked' : '') + '> Confirmed: count it in landed prices (needs the percent)</label>' +
      lab('Notes', '<input class="field" name="notes" value="' + esc(d.notes || '') + '" placeholder="e.g. PLA only, not with bundles">') + submitRow(isNew ? 'Add deal' : 'Save') + '</form>' +
      (isNew ? '' : historyOf('deals', id) + '<div class="acts">' + archiveBtn('deals', d) + '</div>');
  };
  Object.assign(A, {
    pricecheck: function () { startPriceCheck(false); },
    dealcheck: function () { startDealCheck(false); },
    ordersize: function (n) { try { localStorage.setItem(KEY + 'ordersize', String(n)); } catch (e) { toast('This browser won’t keep the order size.', true); } render(); },
    pricecost: async function (id) {
      var w = S.price_watch.filter(function (x) { return x.vendor_item_id === id; })[0]; if (!w || w.price == null) return;
      var l = landedOf(w), unit = l ? Number(l.landed_unit) : Number(w.price) / (Number(w.pack_qty) || 1);
      if (await write(sb.from('vendor_items').update({ unit_cost: unit, needs_check: false }).eq('id', id), 'Price watch', ['vendor_items', 'costs', 'price_watch', 'price_landed']))
        toast('Catalog cost set to the landed price in an order of ' + orderSize() + (l && !l.shipping_known ? ' (shipping not included: not known yet).' : '.'));
    }
  });
  SUBMIT.priceman = async function (el, itemId) {
    var price = numVal(el, 'price'); if (price == null || isNaN(price) || price < 0) return toast('Enter a price of zero or more.', true);
    var r; try { r = await sb.rpc('record_price_checks', { p_checks: [{ vendor_item_id: val(el, 'src'), ok: true, price: price, in_stock: !!val(el, 'stock'), source: 'manual' }], p_local_date: localDate() }).setHeader('x-cause', causeName()); } catch (e) { r = { error: e }; }
    if (r.error) return toast(r.error.message, true);
    extra = {}; queue(['price_watch', 'price_landed']); toast('Price saved.');
  };
  SUBMIT.deal = async function (el, id) {
    var pct = numVal(el, 'pct_off'), title = val(el, 'title'), code = val(el, 'code').replace(/\s+/g, ''), conf = !!val(el, 'confirmed');
    if (!title) return toast('Say what the deal is.', true);
    if (pct != null && (isNaN(pct) || pct <= 0 || pct >= 100)) return toast('Percent off must be between 0 and 100.', true);
    if (conf && pct == null) return toast('A confirmed deal needs its percent off.', true);
    if (code && !/^[A-Za-z0-9_-]{2,40}$/.test(code)) return toast('A code is letters, numbers, - or _.', true);
    var s = val(el, 'starts_on') || null, e = val(el, 'ends_on') || null; if (s && e && e < s) return toast('It can’t end before it starts.', true);
    var row = { vendor_id: val(el, 'vendor_id'), title: title, code: code || null, pct_off: pct, starts_on: s, ends_on: e, source: val(el, 'source'), confirmed: conf, notes: val(el, 'notes') || null };
    if (id === 'new') { var res = await write(sb.from('deals').insert(row).select().single(), 'Price watch', ['deals', 'price_landed']); if (res) { toast('Deal added.' + (conf ? ' It counts in landed prices while it is in date.' : '')); ui.drawer = 'deal:' + res.id; } }
    else if (await write(sb.from('deals').update(row).eq('id', id), 'Price watch', ['deals', 'price_landed'])) toast(conf ? 'Saved. It counts in landed prices while it is in date.' : 'Saved.');
  };

  /* The weekly deal check: the Mac app opens each store's deal page in its hidden browser and runs
   * readDeals() there, which collects sale banners, announcement bars and promo codes. */
  async function readDeals(jobs) {
    var seen = {}, out = [];
    var add = function (t) {
      t = String(t || '').replace(/\s+/g, ' ').trim();
      if (t.length < 6 || t.length > 300 || seen[t.toLowerCase()]) return;
      if (!/(\d\s?%|\boff\b|sale|save|code|coupon|deal|free shipping|discount|bundle|promo)/i.test(t)) return;
      seen[t.toLowerCase()] = 1; out.push(t);
    };
    var sel = 'announcement-bar, .announcement-bar, [class*="announcement"], [id*="announcement"], [class*="promo"], [class*="notice-bar"], [class*="top-bar"], [class*="topbar"], [class*="marquee"]';
    document.querySelectorAll(sel).forEach(function (el) { String(el.innerText || '').split(/\n|\|/).forEach(add); });
    document.querySelectorAll('img[alt]').forEach(function (im) { if (/(\d\s?%\s?off|sale|code|coupon)/i.test(im.alt)) add(im.alt); });
    return jobs.map(function (j) { return { id: j.id, ok: true, found: out.slice(0, 12) }; });
  }
  var dealRun = null, autoDealTimer = null;
  function startDealCheck(auto) {
    if (!nativeFetch) return auto ? null : toast('Deals are read by the POWCHEE OS app on the Mac. Open it there, or add a deal by hand.', true);
    if (dealRun) return;
    if (priceRun) { if (!auto) toast('Prices are being checked. Try the deals in a minute.', true); return; }
    var vs = S.vendors.filter(function (v) { return v.status === 'active' && v.deal_url; });
    if (!vs.length) return auto ? null : toast('No store has a deal page set. Add one under Buying rules.', true);
    var pages = {}; vs.forEach(function (v) { (pages[v.deal_url] = pages[v.deal_url] || []).push({ id: v.id }); });
    dealRun = { id: 'deals-' + Date.now(), pages: pages };
    nativeFetch.postMessage({ request: dealRun.id, script: readDeals.toString(), pages: Object.keys(pages).map(function (u) { return { url: u, jobs: pages[u] }; }) });
    var mine = dealRun.id;
    setTimeout(function () { if (dealRun && dealRun.id === mine) { dealRun = null; if (!auto) toast('The deal check didn’t finish. Try again later.', true); render(); } }, 5 * 60000);
    render();
  }
  // Once a week, a while after the app opens and after the day's price check.
  function autoDeals() {
    if (!nativeFetch || autoDealTimer || dealRun || !ui.role) return;
    var last = lastDealCheck(), week = 7 * 864e5;
    if (last && Date.now() - new Date(last).getTime() < week) return;
    autoDealTimer = setTimeout(function () { autoDealTimer = null; if (priceRun) return autoDeals(); startDealCheck(true); }, 90000);
  }
  async function dealsFetched(res) {
    var sent = dealRun.pages, found = 0;
    dealRun = null;
    for (var u in sent) {
      var page = (res.pages || []).filter(function (x) { return x.url === u; })[0] || {}, answers = page.ok && Array.isArray(page.result) ? page.result : [];
      for (var k = 0; k < sent[u].length; k++) {
        var job = sent[u][k], a = answers.filter(function (x) { return x && x.id === job.id; })[0];
        var texts = a && a.ok && Array.isArray(a.found) ? a.found.filter(function (t) { return typeof t === 'string'; }).slice(0, 12).map(function (t) { return t.slice(0, 300); }) : [];
        var r; try { r = await sb.rpc('record_deal_check', { p_vendor: job.id, p_ok: !!(a && a.ok), p_found: texts, p_note: a && a.ok ? null : String(page.error || 'the page did not load').slice(0, 200), p_local_date: localDate() }).setHeader('x-cause', 'Deal check'); } catch (e) { r = { error: e }; }
        if (r.error) toast('Couldn’t save the deals: ' + r.error.message, true); else found += Number(r.data.new) || 0;
      }
    }
    queue(['deals', 'deal_checks']);
    toast(found ? found + ' new deal' + (found === 1 ? '' : 's') + ' found. Confirm the ones you can use.' : 'Deals checked. Nothing new.');
    render();
  }

  PAGES.splice(3, 0, { id: 'printlist', grp: 'Stock', name: 'Print list', title: 'Print list', eyebrow: 'Labels', sub: 'Labels waiting to print. Add them from any device; print them from the Mac with the DYMO printers attached.', view: function () {
    var open = S.print_list.filter(function (r) { return !r.printed_at; }), done = S.print_list.filter(function (r) { return r.printed_at; }).slice(-10).reverse();
    var printers = dymoState.printers;
    var pick = function (sz, label) { return '<label style="flex:1">' + esc(label) + '<select class="field" aria-label="' + esc(label) + '" data-printer="' + sz + '">' + printers.map(function (p) { return opt(p.name, p.name + (p.connected ? '' : ' (not connected)'), p.name === printerFor(sz)); }).join('') + '</select></label>'; };
    var row = function (r, dim) {
      var d = labelData(r.label, r.ref_id) || {};
      return '<div class="item"' + (dim ? ' style="opacity:.55"' : '') + '><div style="display:flex;gap:12px;align-items:center">' + labelImg(r.label, r.ref_id, 150) + '<div><b>' + esc(cap(r.label) + ' label · ' + (d.code || '?')) + '</b><span class="m">' + esc((d.name || '') + ' · ' + (PowcheeLabels.size(r.label) === 'large' ? '4 × 6 in' : '2.3 × 4 in') + (dim ? ' · printed ' + when(r.printed_at) : '')) + '</span></div></div>' +
        '<span class="row">' + (dim ? '' : '<input class="field qty" style="width:64px" inputmode="numeric" aria-label="Copies" data-copies="' + r.id + '" value="' + r.copies + '">') + btn('Remove', 'plremove|' + r.id, 'danger') + '</span></div>';
    };
    return '<div class="grid">' + card('Printers', dymoState.ok ? 'DYMO print service found on this computer' : 'No DYMO print service on this device. Add labels here and print them from the Mac.',
      dymoState.ok ? '<div class="pad"><div class="row">' + pick('small', 'Bin and lot labels (2.3 × 4 in)') + pick('large', 'Case labels (4 × 6 in)') + '</div></div>' : '<div class="empty">On the Mac, DYMO Connect must be installed and running.</div>', { tools: btn('Check again', 'dymocheck') }) +
      card('Waiting to print', open.length + (open.length === 1 ? ' label' : ' labels'), open.length ? '<div class="pad">' + open.map(function (r) { return row(r, false); }).join('') + '</div>' : '<div class="empty">Nothing waiting.</div>',
        { tools: (dymoState.ok && open.length ? btn('Print all', 'plprint', 'primary') : '') + (open.length ? btn('Print small with dialog', 'pldialog|small') + btn('Print 4×6 with dialog', 'pldialog|large') : '') }) +
      (done.length ? card('Printed recently', '', '<div class="pad">' + done.map(function (r) { return row(r, true); }).join('') + '</div>') : '') + '</div>';
  } });

  /* ================================================================ STARTING COUNT (phase 2, step 7) */
  // Walk the warehouse once with the phone: scan a bin, enter what is in it as starting stock, scan the next.
  function binsForCount() { return activeLocations().filter(function (l) { return l.kind !== 'site'; }).sort(function (a, b) { return a.code < b.code ? -1 : 1; }); }
  // The item a bin most likely holds: what is already in it, else the item whose code ends like the bin's (BIN-MILO → TOY-MILO).
  function guessItem(locId) {
    var here = linesAt(locId); if (here.length) return here[here.length - 1].item_id;
    var l = loc(locId) || {}, suf = (l.code || '').replace(/^BIN-/, '');
    var m = suf && S.items.find(function (i) { return i.status === 'active' && i.code.split('-').slice(1).join('-') === suf; });
    return m ? m.id : '';
  }
  PAGES.splice(3, 0, { id: 'startcount', grp: 'Stock', name: 'Starting count', title: 'Starting count', eyebrow: 'Inventory', sub: 'Walk the warehouse with your phone. Scan a bin, enter what is in it, then scan the next one. Everything here is saved as starting stock at catalog cost, so it doesn’t count as a delivery.', view: function () {
    var bins = binsForCount(), done = bins.filter(function (b) { return linesAt(b.id).length; }).length;
    return kpis([['Bins with stock', done + ' of ' + bins.length, done === bins.length ? 'Every bin has something in it' : (bins.length - done) + ' still empty in the books'], ['Starting stock entries', String(S.stock_actions.filter(function (a) { return a.kind === 'opening'; }).length), 'Last 300 actions']]) +
      '<div class="grid">' + card('Bins', 'Tap a bin, or scan its label', tbl(['Bin', 'Name', 'What is in it', ''], bins.map(function (b) {
        var lines = linesAt(b.id);
        return [b.code, b.name, lines.length ? lines.map(function (s) { var i = item(s.item_id) || {}; return qtyText(s.qty, i.uom) + ' ' + i.code; }).join(', ') : '—', R(lines.length ? pill('Entered', 'ok') : pill('Not started'))];
      }), { empty: 'No bins yet. Add them under Locations.', open: function (i) { return 'opening:' + bins[i].id; } }),
      { tools: (window.PowcheeScan && PowcheeScan.available() ? btn('Scan a bin', 'scanbin', 'primary') : '') + btn('Add a bin', 'go|locations') }) + '</div>';
  } });
  D.opening = function (locId) {
    var l = loc(locId); if (!l) return '';
    var sel = guessItem(locId), it = item(sel) || {};
    return head('Starting stock · ' + l.code, '', l.name + '. Enter each item in this bin. Add one line per item, or per lot for food.') +
      (ui.newLot && ui.newLot.loc === locId && lot(ui.newLot.id) ? '<div class="item"><div><b>New lot ' + esc(lot(ui.newLot.id).code) + '</b><span class="m">Label the stock with its lot code.</span></div><span class="row">' + labelButtons('lot', ui.newLot.id) + '</span></div>' : '') +
      '<h4>Add</h4><form class="f" data-form="opening|' + esc(locId) + '">' +
      lab('Item', '<select class="field" name="item" data-recv-item>' + (sel ? '' : opt('', 'Choose an item…')) + itemOptions(sel) + '</select>') +
      '<div class="row"><label style="flex:1">Quantity <span data-unit>' + esc(UOM_LABEL[it.uom] || '') + '</span><input class="field" name="qty" aria-label="Quantity" inputmode="decimal" required></label>' +
      '<label style="flex:1">Cost per unit<input class="field" name="cost" aria-label="Cost per unit" inputmode="decimal" placeholder="' + esc(sel ? 'Catalog: ' + money(catalogCost(sel), 4) : 'Catalog cost') + '"></label></div>' +
      '<div data-food' + (sel && !usesLots(it) ? ' hidden' : '') + '><div class="row"><label style="flex:1">Expiry date<input class="field" name="exp" type="date" aria-label="Expiry date"></label><label style="flex:1">Supplier lot no.<input class="field" name="slot" aria-label="Supplier lot number"></label></div></div>' +
      '<div class="acts"><button class="btn primary" type="submit">Add to ' + esc(l.code) + '</button>' + (window.PowcheeScan && PowcheeScan.available() ? btn('Scan next bin', 'scanbin') : '') + btn('Done', 'close') + '</div></form>' +
      '<h4>In this bin now</h4>' + stockLines(linesAt(locId), 'loc');
  };
  SUBMIT.opening = async function (el, locId) {
    var itemId = val(el, 'item'), it = item(itemId), q = numVal(el, 'qty'), c = numVal(el, 'cost'), l = loc(locId) || {};
    if (!it) return toast('Choose an item.', true);
    if (!q || q <= 0) return toast('Enter a quantity above zero.', true);
    var r = await stockAction('receive_stock', { p_item: itemId, p_location: locId, p_qty: q, p_unit_cost: c, p_lot_code: null,
      p_supplier_lot: usesLots(it) ? (val(el, 'slot') || null) : null, p_expires_on: usesLots(it) ? (val(el, 'exp') || null) : null, p_note: null,
      p_opening: true, p_local_date: localDate() }, 'Starting stock ' + qtyText(q, it.uom) + ' ' + it.code + ' in ' + l.code);
    if (!r) return;
    if (!r.queued) toast('Added ' + qtyText(q, it.uom) + ' ' + it.code + ' to ' + l.code + '.' + (r.lot_code ? ' Lot ' + r.lot_code + '.' : ''));
    ui.newLot = r.lot_id ? { id: r.lot_id, loc: locId } : null;
    el.querySelector('[name=qty]').value = ''; el.querySelector('[name=exp]').value = ''; el.querySelector('[name=slot]').value = ''; el.querySelector('[name=cost]').value = '';
    ui.drawer = 'opening:' + locId;
  };
  A.scanbin = async function () {
    var text = await PowcheeScan.open({ accept: function (t) { return (codeTarget(t) || '').indexOf('location:') === 0; } });
    if (!text) return;
    var k = codeTarget(text);
    if (!k || k.indexOf('location:') !== 0) return toast('That isn’t a bin label.', true);
    ui.drawer = 'opening:' + k.slice(9); render();
  };
  // On the Starting count page, the top-bar Scan opens a bin straight into starting stock.
  var openCodeBase = A.openCode;
  A.openCode = function (text) {
    var k = codeTarget(text);
    if (ui.page === 'startcount' && k && k.indexOf('location:') === 0) { ui.drawer = 'opening:' + k.slice(9); return render(); }
    openCodeBase(text);
  };

  /* ---------------------------------------------------------------- render */
  function renderTop() {
    var t = $('#top'); if (!t) return;
    var p = PAGES.find(function (x) { return x.id === ui.page; }) || PAGES[0];
    var live = { live: '<span class="chip live">● Live</span>', connecting: '<span class="chip">Connecting…</span>', offline: '<span class="chip off">Offline · changes will catch up</span>' }[ui.live];
    t.innerHTML = '<button type="button" class="btn" id="menu" data-a="menu">Menu</button><span id="crumb">' + esc(p.name) + '</span>' + (window.PowcheeScan && PowcheeScan.available() ? '<button type="button" class="btn primary" id="scanbtn" data-a="scan">Scan</button>' : '') + '<span class="chip">Phase 4 · Purchasing</span>' + live + outboxChips() + '<span class="sp"></span>' + (/local|Mac/i.test(C.label || '') ? '<span class="chip off">' + esc(C.label) + '</span>' : '') +
      (window.PowcheeAssistant && PowcheeAssistant.available ? '<button type="button" class="btn" id="aibtn" data-a="assistant" title="Assistant (⌘J)" aria-pressed="' + document.body.classList.contains('ai-open') + '">✦ Assistant</button>' : '');
  }
  function render() {
    if (!ui.user) return renderSignIn();
    if (!ui.role) return renderSetup();
    if (ui.pointer && $('#app')) { ui.deferred = true; return; }
    ui.deferred = false;
    if (!$('#app')) root.innerHTML = '<div id="app"><aside id="nav" aria-label="Modules"></aside><main><div id="top"></div><div id="page"></div></main></div>';
    var p = PAGES.find(function (x) { return x.id === ui.page; }) || PAGES[0], main = $('main'), y = main.scrollTop;
    var nc = needsCheck().length;
    // A count beside a menu item: what is waiting there.
    var badge = { home: nc, runs: openRuns().length, quality: heldLots().length, documents: docAlerts().length + S.lots_missing_coa.length, purchasing: S.what_to_buy.length, pos: S.purchase_orders.filter(function (o) { return o.status === 'draft' || poLate(o); }).length };
    var navBtn = function (x) { return '<button type="button" class="nav" data-a="go|' + x.id + '"' + (x.id === p.id ? ' aria-current="page"' : '') + '><i></i>' + esc(x.name) + (badge[x.id] ? '<b class="n">' + badge[x.id] + '</b>' : '') + '</button>'; };
    var grpOf = function (x) { return x.id === 'home' ? 'top' : x.id === 'history' ? 'end' : (x.grp || 'Catalog'); };
    $('#nav').innerHTML = '<div class="brand"><img src="icon.png" alt=""><div><b>POWCHEE OS</b><span>Operations</span></div></div>' +
      PAGES.filter(function (x) { return grpOf(x) === 'top'; }).map(navBtn).join('') +
      ['Stock', 'Production', 'Quality', 'Purchasing', 'Catalog'].map(function (g) { return '<div class="grp">' + g + '</div>' + PAGES.filter(function (x) { return grpOf(x) === g; }).map(navBtn).join(''); }).join('') +
      PAGES.filter(function (x) { return grpOf(x) === 'end'; }).map(navBtn).join('') +
      '<div class="grp">Coming in later phases</div>' + LATER.map(function (l) { return '<button type="button" class="nav" disabled><i></i>' + l[0] + '<small>Phase ' + l[1] + '</small></button>'; }).join('') +
      '<div class="who">' + esc(ui.user.email) + ' · Owner<br><button type="button" data-a="signout">Sign out</button></div>';
    renderTop();
    // Keep what you're typing: don't redraw a drawer form while one of its boxes has focus.
    var active = document.activeElement, typing = active && /INPUT|SELECT|TEXTAREA/.test(active.tagName);
    var inDrawer = typing && $('#drawer').contains(active), inPage = typing && $('#page').contains(active);
    if (inDrawer || inPage) ui.deferred = true;
    if (!inPage) $('#page').innerHTML = !ui.loaded ? '<p class="muted">Loading…</p>' : '<div class="eyebrow">' + esc(p.eyebrow) + '</div><h1>' + esc(p.title) + '</h1><p class="sub">' + esc(p.sub) + '</p>' + p.view();
    if (!inDrawer) {
      var dk = ui.drawer ? ui.drawer.split(':') : null, body = '';
      if (dk && D[dk[0]] && ui.loaded) body = D[dk[0]](dk.slice(1).join(':'));
      $('#drawer').innerHTML = body; document.body.classList.toggle('open', !!body);
    }
    main.scrollTop = y;
  }
  function renderSignIn() {
    document.body.classList.remove('open'); $('#drawer').innerHTML = '';
    root.innerHTML = '<div id="signin"><section class="card"><div class="brand" style="padding:0 0 10px"><img src="icon.png" alt=""><div><b>POWCHEE OS</b><span>' + esc(C.label || '') + '</span></div></div><h1>Sign in</h1><form class="f" id="signinForm"><label for="em">Email<input class="field" id="em" type="email" autocomplete="username" required></label><label for="pw">Password<input class="field" id="pw" type="password" autocomplete="current-password" required></label><div class="acts"><button class="btn primary" type="submit">Sign in</button></div></form></section></div>';
  }
  function renderSetup() {
    root.innerHTML = '<div id="signin"><section class="card"><h1>Finish setting up</h1><p class="sub">Signed in as ' + esc(ui.user.email) + '. The first person to finish setup becomes the owner of this POWCHEE OS. After that, nobody else can.</p><div class="acts"><button class="btn primary" type="button" data-a="claim">Become the owner</button><button class="btn" type="button" data-a="signout">Sign out</button></div></section></div>';
  }
  A.claim = async function () { var r = await rpc('claim_owner', {}); if (r) { ui.role = 'owner'; start(); } };

  /* ---------------------------------------------------------------- events */
  document.addEventListener('click', async function (e) {
    if (e.target.id === 'shade') return A.close();
    var el = e.target.closest('[data-a]'); if (!el || el.disabled) return;
    if (el.tagName === 'TR' && e.target.closest('button,input,select')) return;
    var parts = el.dataset.a.split('|'); if (!A[parts[0]]) return;
    e.preventDefault();
    await saving;
    A[parts[0]].apply(null, parts.slice(1));
  });
  document.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (e.target.id === 'signinForm') {
      var res = await sb.auth.signInWithPassword({ email: $('#em').value.trim(), password: $('#pw').value });
      if (res.error) toast(res.error.message === 'Invalid login credentials' ? 'That email and password don’t match an account.' : res.error.message, true);
      return;
    }
    var f = e.target.dataset.form; if (!f) return;
    var p = f.split('|'), b = e.target.querySelector('[type=submit]'); if (b) b.disabled = true;
    try { await saving; if (SUBMIT[p[0]]) { await SUBMIT[p[0]](e.target, p[1]); var a = document.activeElement; if (a && a.blur) a.blur(); render(); } } finally { if (b) b.disabled = false; }
  });
  document.addEventListener('change', function (e) { if (e.target.dataset && (e.target.dataset.price || e.target.dataset.line || e.target.dataset.vcost)) inline(e.target); });
  document.addEventListener('input', function (e) { if (e.target.dataset && e.target.dataset.upper) { var s = e.target.selectionStart; e.target.value = e.target.value.toUpperCase(); e.target.setSelectionRange(s, s); } });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && ui.drawer) A.close();
    if (e.key === 'Enter' && e.target.dataset && (e.target.dataset.price || e.target.dataset.line || e.target.dataset.vcost)) { e.preventDefault(); e.target.blur(); }
    if (e.key === 'Enter' && e.target.matches && e.target.matches('tr[data-a]')) e.target.click();
  });
  // A redraw that was held back (you were typing, or a mouse button was down) runs once that ends.
  // Redrawing mid-click would replace the button under the pointer and lose the click.
  function catchUp() { if (ui.deferred && !ui.pointer) { var a = document.activeElement; if (!(a && /INPUT|SELECT|TEXTAREA/.test(a.tagName))) render(); } }
  document.addEventListener('pointerdown', function () { ui.pointer = true; }, true);
  document.addEventListener('pointerup', function () { ui.pointer = false; setTimeout(catchUp, 0); }, true);
  document.addEventListener('pointercancel', function () { ui.pointer = false; setTimeout(catchUp, 0); }, true);
  document.addEventListener('focusout', function () { setTimeout(catchUp, 0); });
  window.addEventListener('hashchange', function () { var h = location.hash.slice(1); if (h && h !== ui.page && PAGES.some(function (p) { return p.id === h; })) A.go(h); });

  /* ---------------------------------------------------------------- start */
  async function start() {
    var r; try { r = await sb.rpc('my_role'); } catch (e) { r = { error: e }; }
    // With no signal, use the role this device saw last, and the data it saw last.
    if (r.error && isNetwork(r.error)) ui.role = localStorage.getItem(KEY + 'role');
    else { ui.role = r.data || null; if (ui.role) localStorage.setItem(KEY + 'role', ui.role); else localStorage.removeItem(KEY + 'role'); }
    if (!ui.role) return render();
    loadCache();
    refreshDymo();
    ui.page = location.hash.slice(1) || ui.page;
    render();
    subscribe();
    queue(ALL);
    sendOutbox();
  }
  sb.auth.onAuthStateChange(function (event, session) {
    var was = ui.user && ui.user.id;
    ui.user = session ? session.user : null;
    if (session) sb.realtime.setAuth(session.access_token);
    if (!ui.user) { ui.role = null; if (channel) { sb.removeChannel(channel); channel = null; } root.innerHTML = ''; render(); return; }
    if (was !== ui.user.id) { root.innerHTML = ''; setTimeout(start, 0); }
  });
  window.POWCHEE = { S: S, ui: ui, A: A, sb: sb, render: render, queue: queue };
})();
