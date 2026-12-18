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

  var TABLES = ['items', 'pack_sizes', 'recipes', 'recipe_lines', 'locations', 'vendors', 'vendor_items', 'customers', 'prices', 'external_ids', 'lots', 'print_list', 'machines', 'runs', 'plates', 'item_checks', 'lot_checks', 'documents', 'deals', 'recall_drills', 'purchase_orders', 'po_lines', 'po_receipts', 'bills', 'bill_lines', 'bill_cost_changes', 'orders', 'order_lines', 'shipments', 'shipment_lines', 'shopify_connection', 'shopify_orders', 'shopify_messages', 'returns', 'return_lines', 'complaints',
    'labels', 'sendings', 'shipping_boxes', 'shipping_settings', 'finance_settings', 'carrier_costs', 'payment_fees', 'box_supplies', 'shipment_supplies', 'finance_accounts', 'month_closes', 'creators', 'creator_accounts', 'creator_posts', 'creator_metrics', 'creator_score_versions', 'creator_score_parts', 'creator_reviews', 'creator_checks', 'creator_saved_views', 'outreach_drafts', 'contact_attempts', 'creator_messages', 'creator_follow_ups', 'creator_sample_notes', 'creator_terms', 'creator_media', 'creator_lookups', 'creator_skips', 'content_pillars', 'content_strategy', 'content_channels', 'content_campaigns', 'idea_columns', 'idea_tags', 'content_ideas', 'idea_pictures', 'content_pieces', 'piece_pictures', 'content_posts', 'piece_versions'];
  // Shopify (phase 5 step 3) goes live together with step 4. Until then its tables aren't on Live, so they aren't loaded,
  // the Connections page is hidden and every Shopify list stays empty. Turn this on, here and in assistant.js, at that go-live.
  var SHOPIFY = window.POWCHEE_SHOPIFY = false;
  var SHOPIFY_TABLES = ['shopify_connection', 'shopify_orders', 'shopify_messages', 'shopify_stock_list'];
  if (!SHOPIFY) TABLES = TABLES.filter(function (t) { return SHOPIFY_TABLES.indexOf(t) < 0; });
  var VIEWS = ['costs', 'events', 'stock_on_hand', 'stock_by_item', 'stock_actions', 'price_watch', 'batch_results', 'item_allergens', 'lots_missing_coa', 'price_landed', 'deal_checks', 'what_to_make', 'what_to_buy', 'bill_flags', 'bill_line_costs', 'order_line_status', 'pick_list', 'lot_complaints', 'box_costs', 'order_margin', 'finance_months', 'finance_by_product', 'finance_by_channel', 'run_costs', 'stock_rollforward', 'creator_latest', 'creator_scores', 'creator_explorer', 'creator_account_stats', 'creator_outreach', 'creator_sample_list', 'creator_rights'];
  VIEWS.push('content_piece_status');
  if (SHOPIFY) VIEWS.push('shopify_stock_list');
  var ALL = TABLES.concat(VIEWS);
  var S = {}; ALL.concat(SHOPIFY_TABLES).forEach(function (t) { S[t] = []; });
  var ui = { page: 'home', tab: {}, drawer: null, live: 'connecting', user: null, role: null, loaded: false, newRec: null };

  /* ---------------------------------------------------------------- helpers */
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var money = function (n, dp) { return n == null || isNaN(n) ? '—' : '$' + Number(n).toLocaleString(undefined, { minimumFractionDigits: dp || 2, maximumFractionDigits: dp || 2 }); };
  var num = function (n) { return n == null || n === '' ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 4 }); };
  var when = function (ts) { var d = new Date(ts), today = new Date().toDateString() === d.toDateString(); return today ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
  var R = function (h) { return { h: h }; };
  var by = function (t, id) { return (S[t] || []).find(function (r) { return r.id === id; }); };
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
  // A catalog stand-in price nobody uses any more, because the item has a real supplier now.
  function standInCovered(v) {
    return placeholderVendor(by('vendors', v.vendor_id)) && S.vendor_items.some(function (x) { return x.item_id === v.item_id && x.status === 'active' && !placeholderVendor(by('vendors', x.vendor_id)); });
  }
  function needsCheck() {
    var out = [];
    S.items.forEach(function (i) { if (i.needs_check && i.status === 'active') out.push(['item:' + i.id, i.code + ' · ' + i.name, 'Item']); });
    S.vendors.forEach(function (v) { if (v.needs_check && v.status === 'active') out.push(['vendor:' + v.id, v.name, 'Vendor']); });
    S.vendor_items.forEach(function (v) { if (v.needs_check && v.status === 'active' && !standInCovered(v)) { var i = item(v.item_id), vd = by('vendors', v.vendor_id); out.push(['supply:' + v.id, (vd ? vd.name : '') + ' · ' + (i ? i.code : '') + ' cost', 'Vendor price']); } });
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
      case 'purchase_orders': case 'orders': return 'order ' + r.code;
      case 'shipments': { var sx = by('orders', r.order_id); return (r.box_no > 1 ? 'box ' + r.box_no + ' of ' : '') + 'order ' + (sx ? sx.code : '?'); }
      case 'order_lines': { var so = by('orders', r.order_id); return 'order ' + (so ? so.code : '?') + ' line ' + it(r.item_id); }
      case 'shopify_connection': return 'Shopify (' + (r.shop_name || r.shop) + ')';
      case 'shopify_stock': { var ks = e.after || r; return it(ks.item_id) + ' stock in Shopify: ' + (ks.sending ? 'sent, ' + ks.buffer + ' kept back' : 'not sent'); }
      case 'bills': { var bv = by('vendors', r.vendor_id); return 'invoice ' + r.number + (bv ? ' from ' + bv.name : ''); }
      case 'po_lines': { var po = by('purchase_orders', r.po_id); return 'order ' + (po ? po.code : '?') + ' line ' + it(r.item_id); }
      case 'documents': return 'document “' + r.title + '”';
      case 'deals': return 'deal “' + r.title + '”';
      case 'recall_drills': { var dl = by('lots', r.lot_id); return 'practice recall of lot ' + (dl ? dl.code : '?'); }
      case 'lot_checks': { var lt = by('lots', r.lot_id); return 'lot ' + (lt ? lt.code : '?') + ' check “' + r.name + '”'; }
      case 'returns': { var ro = by('orders', r.order_id); return 'return ' + r.code + ' on order ' + (ro ? ro.code : '?'); }
      case 'complaints': return 'complaint ' + r.code;
      case 'content_ideas': return 'idea “' + String(r.title || '').slice(0, 60) + '”';
      case 'idea_pictures': { var pi = by('content_ideas', r.idea_id); return 'picture on idea “' + (pi ? pi.title.slice(0, 60) : '?') + '”'; }
      case 'idea_columns': return 'ideas column ' + r.name;
      case 'idea_tags': return 'idea tag ' + r.name;
      case 'content_pillars': return 'pillar ' + r.name;
      case 'content_campaigns': return 'campaign ' + r.name;
      case 'content_channels': return CT_PLATFORM[r.platform] + ' posting plan';
      case 'content_strategy': return 'content strategy version ' + r.version;
      case 'content_pieces': return 'piece “' + String(r.title || '').slice(0, 60) + '”';
      case 'content_posts': case 'piece_pictures': { var pq = by('content_pieces', r.piece_id); return (e.table_name === 'content_posts' ? CT_PLATFORM[r.platform] + ' post of' : 'picture on') + ' piece “' + (pq ? pq.title.slice(0, 60) : '?') + '”'; }
      default: return e.table_name;
    }
  }
  // What Shopify changed says Shopify, even when a match or an unpacked box let it through.
  function whoDid(e) { return e.cause === 'Shopify' ? 'Shopify' : e.actor_email || 'System'; }
  function eventText(e) {
    var a = { insert: 'Added', update: e.after ? 'Changed' : 'Removed', archive: 'Archived', restore: 'Restored' }[e.action];
    if (e.table_name === 'recipes' && e.action === 'update' && (e.changed || []).indexOf('status') >= 0 && e.after) return (e.after.status === 'active' ? 'Activated ' : e.after.status === 'retired' ? 'Retired ' : 'Changed ') + recordLabel(e);
    if (e.table_name === 'purchase_orders' && e.action === 'update' && (e.changed || []).indexOf('status') >= 0 && e.after) return ({ sent: 'Approved and sent ', partly_received: 'Received part of ', received: 'Received all of ', cancelled: 'Cancelled ' }[e.after.status] || 'Changed ') + recordLabel(e);
    if (e.table_name === 'orders' && e.action === 'update' && e.after && (e.changed || []).indexOf('status') >= 0) return ({ packed: 'Packed ', shipped: 'Shipped ', cancelled: 'Cancelled ' }[e.after.status] || 'Changed ') + recordLabel(e) + (e.after.status === 'cancelled' ? ': ' + e.after.cancel_reason : '');
    if (e.table_name === 'orders' && e.action === 'update' && e.after && (e.changed || []).indexOf('paid_on') >= 0) return 'Marked ' + recordLabel(e) + (e.after.paid_on ? ' paid' : ' not paid');
    if (e.table_name === 'orders' && e.action === 'update' && e.after && (e.changed || []).indexOf('rest_cancelled_at') >= 0) return 'Cancelled the rest of ' + recordLabel(e) + ': ' + e.after.rest_reason;
    if (e.table_name === 'complaints' && e.action === 'update' && e.after && (e.changed || []).indexOf('status') >= 0 && e.after.status === 'closed') return 'Closed ' + recordLabel(e) + ': ' + e.after.resolution;
    if (e.table_name === 'shopify_connection' && e.after) return (e.after.connected_at ? 'Connected ' : 'Disconnected ') + recordLabel(e);
    if (e.table_name === 'shipments' && e.after) {
      var sc = e.changed || [];
      if (e.action === 'insert') return 'Packed ' + recordLabel(e);
      if (sc.indexOf('undone_at') >= 0) return 'Unpacked ' + recordLabel(e) + ': ' + e.after.undo_reason;
      if (sc.indexOf('shipped_on') >= 0) return e.after.shipped_on ? 'Shipped ' + recordLabel(e) + ' with ' + e.after.carrier + (e.after.tracking ? ' ' + e.after.tracking : '') : 'Marked ' + recordLabel(e) + ' not shipped';
      return 'Changed the shipping of ' + recordLabel(e) + (e.after.tracking ? ': ' + e.after.carrier + ' ' + e.after.tracking : '');
    }
    if (e.table_name === 'order_lines' && e.action === 'update' && e.after && (e.changed || []).indexOf('qty') >= 0) return cap(recordLabel(e)) + ': ' + num(e.before.qty) + ' changed to ' + num(e.after.qty);
    if (e.table_name === 'bills' && e.action === 'update' && (e.changed || []).indexOf('status') >= 0 && e.after) return ({ approved: 'Approved ', void: 'Voided ' }[e.after.status] || 'Changed ') + recordLabel(e) + (e.after.status === 'void' && e.after.void_reason ? ': ' + e.after.void_reason : '');
    if (e.table_name === 'po_lines' && (e.changed || []).indexOf('cancelled_at') >= 0) return (e.after && Number(e.after.received_qty) > 0 ? 'Closed the rest of ' : 'Cancelled ') + recordLabel(e) + (e.after && e.after.cancel_reason ? ': ' + e.after.cancel_reason : '');
    if (e.table_name === 'po_lines' && (e.changed || []).indexOf('received_qty') >= 0 && e.after) { var pu = (item(e.after.item_id) || {}).uom; return cap(recordLabel(e)) + ': ' + qtyText(e.after.received_qty, pu) + ' of ' + qtyText(e.after.qty, pu) + ' received'; }
    if (e.table_name === 'shopify_stock') return 'Set ' + recordLabel(e);
    if (e.table_name === 'content_strategy') return 'Saved ' + recordLabel(e) + (e.after && e.after.reason ? ': ' + e.after.reason : '');
    if (e.table_name === 'content_ideas' && e.action === 'update' && e.after && (e.changed || []).indexOf('column_id') >= 0) return 'Moved ' + recordLabel(e) + ' to ' + ((by('idea_columns', e.after.column_id) || {}).name || 'another column');
    if (e.table_name === 'content_posts' && e.action !== 'update') return (e.action === 'archive' ? 'Undid the ' : 'Recorded the ') + recordLabel(e);
    if (e.table_name === 'content_pieces' && e.action === 'update' && e.after && (e.changed || []).indexOf('stage') >= 0) return e.after.stage === 'approved' && e.before.stage !== 'live' ? 'Approved ' + recordLabel(e) : e.before.stage === 'approved' && e.after.stage === 'review' && e.changed.length > 3 ? 'Changed ' + recordLabel(e) + ', so it needs approval again' : 'Moved ' + recordLabel(e) + ' to ' + PL_STAGE[e.after.stage][0];
    if (/^(content_|idea_|piece_)/.test(e.table_name) && (e.action === 'archive' || e.action === 'restore')) return (e.action === 'restore' ? 'Brought back ' : /^content_(ideas|pieces)$/.test(e.table_name) ? 'Put away ' : 'Removed ') + recordLabel(e);
    var f = (e.changed || []).filter(function (k) { return k !== 'status'; }).map(function (k) { return { tag_ids: 'tags', likes: 'what we like', dislikes: 'what we don’t like', pillar_id: 'pillar', goes_out_on: 'date', goes_out_at: 'time', item_id: 'product', cover_picture_id: 'cover picture' }[k] || k.replace(/_/g, ' '); });
    return a + ' ' + recordLabel(e) + (e.action === 'update' && f.length ? ': ' + f.join(', ') : '');
  }

  /* ---------------------------------------------------------------- data: load and live updates */
  // Lists are read a few at a time. All of them at once swamps a small database: each one then takes seconds instead of
  // a tenth of one, and the heavy ones run out of time. First come the lists someone is waiting for, then the ones most
  // screens use, then the rest. A list that is asked for twice before its turn is read once.
  var LANES = 6, NOW = 0, MAIN = 1, REST = 2;
  var pending = {}, reading = {}, waiters = {}, slow = {}, timer = null, level = 9;
  function queue(names) { names.forEach(function (n) { pending[n] = NOW; }); clearTimeout(timer); timer = setTimeout(pump, 150); }
  function queueAll() { ALL.forEach(function (n) { if (!(n in pending)) pending[n] = CACHED.indexOf(n) >= 0 ? MAIN : REST; }); clearTimeout(timer); pump(); }
  // Read one list now. Done once an answer asked for after this call is in.
  function load(t) { return new Promise(function (done) { (waiters[t] = waiters[t] || []).push(done); pending[t] = NOW; pump(); }); }
  function pump() {
    while (Object.keys(reading).length < LANES) {
      var next = null;
      // Never the same list twice at once: the older answer could land last.
      Object.keys(pending).forEach(function (n) { if (!(n in reading) && (next === null || pending[n] < pending[next])) next = n; });
      if (next === null) break;
      readOne(next);
    }
  }
  async function readOne(t) {
    var done = waiters[t] || [];
    reading[t] = pending[t]; level = Math.min(level, pending[t]); delete pending[t]; delete waiters[t];
    try { await readList(t); } catch (e) { toast('Could not load ' + t + '.', true); }
    delete reading[t]; touched[t] = true;
    done.forEach(function (f) { f(); });
    pump(); settle();
  }
  // Draw when everything at one level is in, not after every list.
  var touched = {};
  function settle() {
    var left = 9; [pending, reading].forEach(function (m) { Object.keys(m).forEach(function (n) { left = Math.min(left, m[n]); }); });
    if (left <= level) return;
    level = left;
    if (left === 9) ui.loaded = true;
    if (!ui.loaded) return;                                // nothing saved on this device yet: wait for all of it
    var names = Object.keys(touched); touched = {}; finCache = {}; orCache = {};
    if (names.some(function (n) { return /^stock|^lots|^runs|^price|^bill|^shipment/.test(n); })) extra = {};
    saveCache(); render(); fcPaint();
    if (left === 9) { autoPrices(); autoDeals(); }
  }
  async function readList(t) {
    var q;
    if (!SHOPIFY && SHOPIFY_TABLES.indexOf(t) >= 0) return;
    if (t === 'costs') q = sb.from('recipe_costs').select('*');
    else if (t === 'events') q = sb.from('events').select('*').order('id', { ascending: false }).limit(300);
    else if (t === 'stock_actions') q = sb.from('stock_actions').select('*').order('at', { ascending: false }).limit(300);
    else if (t === 'stock_on_hand' || t === 'stock_by_item' || t === 'price_watch' || t === 'item_allergens' || t === 'lots_missing_coa' || t === 'price_landed' || t === 'what_to_make' || t === 'what_to_buy' || t === 'bill_flags' || t === 'bill_line_costs' || t === 'order_line_status' || t === 'pick_list' || t === 'lot_complaints' || t === 'box_costs' || t === 'finance_months' || t === 'finance_by_product' || t === 'finance_by_channel' || t === 'stock_rollforward' || t === 'creator_latest' || t === 'creator_scores' || t === 'creator_explorer' || t === 'creator_account_stats' || t === 'creator_outreach' || t === 'creator_sample_list' || t === 'creator_rights' || t === 'content_piece_status') q = sb.from(t).select('*');
    else if (t === 'creator_messages') q = sb.from(t).select('*').order('at').limit(2000);
    else if (t === 'creator_score_parts') q = sb.from(t).select('*').order('version').order('score').order('sort');
    else if (t === 'run_costs') q = sb.from(t).select('*').order('finished_at', { ascending: false }).limit(1000);
    else if (t === 'month_closes') q = sb.from(t).select('*').order('month');
    else if (t === 'order_margin') q = sb.from(t).select('*').order('first_shipped', { ascending: false }).limit(1000);
    else if (t === 'shipment_supplies') q = sb.from(t).select('*').order('created_at', { ascending: false }).limit(1000);
    else if (t === 'recall_drills') q = sb.from('recall_drills').select('*').order('started_at', { ascending: false }).limit(100);
    else if (OPEN_TOO[t]) return loadWithOpen(t);
    else if (t === 'shopify_stock_list') q = sb.from(t).select('*').order('code');
    else if (t === 'shopify_messages') q = sb.from(t).select('*').is('done_at', null).order('received_at').limit(200);
    else if (t === 'purchase_orders' || t === 'bills') q = sb.from(t).select('*').order('created_at', { ascending: false }).limit(300);
    else if (t === 'po_lines' || t === 'po_receipts' || t === 'bill_lines' || t === 'bill_cost_changes') q = sb.from(t).select('*').order('created_at', { ascending: false }).limit(1000);
    else if (t === 'deal_checks') q = sb.from('deal_checks').select('*').order('checked_at', { ascending: false }).limit(100);
    else if (t === 'print_list') q = sb.from('print_list').select('*').order('added_at');
    else if (t === 'creator_lookups') q = sb.from('creator_lookups').select('*').order('looked_up_at', { ascending: false }).limit(300);
    else if (t === 'lot_checks') q = sb.from('lot_checks').select('*').order('line_no');
    else if (t === 'runs') q = sb.from('runs').select('*').order('created_at', { ascending: false }).limit(300);
    else if (t === 'batch_results') q = sb.from('batch_results').select('*').order('finished_at', { ascending: false, nullsFirst: false }).limit(300);
    else q = sb.from(t).select('*').order('created_at');
    var res = await q;
    if (res.error && tooSlow(t, res.error)) return;
    if (res.error) { toast('Could not load ' + t + ': ' + res.error.message, true); return; }
    S[t] = res.data; delete slow[t];
  }
  // The database was too busy. One more try at the end of the line before anyone is told.
  function tooSlow(t, err) { if (err.code !== '57014' || slow[t]) { delete slow[t]; return false; } slow[t] = true; if (!(t in pending)) pending[t] = REST; return true; }
  // Online orders add up fast. The newest ones are loaded, and everything that is still open however old it is.
  var OPEN_TOO = {
    orders: { by: 'created_at', max: 500, open: function (q) { return q.in('status', ['open', 'packed']); } },
    order_lines: { by: 'created_at', max: 1000, embed: '*, orders!inner(status)', open: function (q) { return q.in('orders.status', ['open', 'packed']); } },
    shipments: { by: 'created_at', max: 500, embed: '*, orders!inner(status)', open: function (q) { return q.in('orders.status', ['open', 'packed']); } },
    shipment_lines: { by: 'created_at', max: 1000, embed: '*, shipments!inner(shipped_on)', open: function (q) { return q.is('shipments.shipped_on', null); } },
    shopify_orders: { by: 'placed_at', max: 500, open: function (q) { return q.or('state.eq.held,flag_kind.not.is.null,sent_note.not.is.null'); } }
  };
  async function loadWithOpen(t) {
    var c = OPEN_TOO[t], key = t === 'shopify_orders' ? 'shopify_id' : 'id';
    var both = await Promise.all([sb.from(t).select('*').order(c.by, { ascending: false }).limit(c.max), c.open(sb.from(t).select(c.embed || '*')).order(c.by, { ascending: false }).limit(1000)]);
    var bad = both[0].error || both[1].error; if (bad && tooSlow(t, bad)) return; if (bad) { toast('Could not load ' + t + ': ' + bad.message, true); return; }
    var seen = {}, rows = both[0].data.slice(); rows.forEach(function (r) { seen[r[key]] = true; });
    both[1].data.forEach(function (r) { if (seen[r[key]]) return; if (c.embed) { delete r.orders; delete r.shipments; } rows.push(r); });
    S[t] = rows; delete slow[t];
  }
  var DEPENDS = { items: ['costs', 'stock_by_item', 'item_allergens', 'what_to_make', 'what_to_buy'], recipes: ['costs', 'item_allergens', 'what_to_make', 'what_to_buy'], recipe_lines: ['costs', 'item_allergens', 'what_to_make', 'what_to_buy'], documents: ['lots_missing_coa'], vendor_items: ['costs', 'price_watch', 'price_landed', 'what_to_buy'], price_checks: ['price_watch', 'price_landed', 'what_to_buy'], vendors: ['price_landed', 'what_to_buy'], deals: ['price_landed', 'what_to_buy'], orders: ['stock_by_item', 'order_line_status', 'pick_list', 'what_to_make', 'what_to_buy', 'order_margin'], shipments: ['box_costs', 'order_margin'], shipment_lines: ['box_costs', 'order_margin'], shipment_supplies: ['box_costs', 'order_margin'], labels: ['box_costs', 'order_margin'], returns: ['order_margin'], carrier_costs: ['box_costs', 'order_margin'], finance_settings: ['order_margin'], order_lines: ['stock_by_item', 'order_line_status', 'pick_list', 'what_to_make', 'what_to_buy'], lots: ['stock_by_item', 'order_line_status', 'pick_list', 'batch_results', 'lots_missing_coa', 'what_to_make', 'what_to_buy', 'lot_complaints'], complaints: ['lot_complaints'], runs: ['batch_results', 'what_to_make', 'what_to_buy'], plates: ['what_to_make', 'what_to_buy'], purchase_orders: ['what_to_buy', 'bill_flags'], po_lines: ['what_to_buy', 'bill_flags'], po_receipts: ['bill_flags'], bills: ['bill_flags', 'bill_line_costs'], bill_lines: ['bill_flags', 'bill_line_costs'], stock_moves: ['stock_on_hand', 'stock_by_item', 'order_line_status', 'pick_list', 'lots_missing_coa', 'what_to_make', 'what_to_buy', 'order_margin'] };
  // The Finance page's month views follow everything that moves money.
  ['shipments', 'shipment_lines', 'shipment_supplies', 'labels', 'sendings', 'returns', 'orders', 'carrier_costs', 'finance_settings', 'stock_moves', 'bill_cost_changes'].forEach(function (t) { DEPENDS[t] = (DEPENDS[t] || []).concat(['finance_months', 'finance_by_product', 'finance_by_channel']); });
  DEPENDS.content_pieces = DEPENDS.content_posts = ['content_piece_status'];
  DEPENDS.creator_metrics = ['creator_latest']; DEPENDS.creator_accounts = ['creator_latest'];
  ['creators', 'creator_accounts', 'creator_posts', 'creator_metrics', 'creator_reviews', 'creator_checks', 'creator_score_parts', 'creator_score_versions'].forEach(function (t) { DEPENDS[t] = (DEPENDS[t] || []).concat(['creator_scores', 'creator_explorer', 'creator_account_stats']); });
  ['creators', 'creator_accounts', 'outreach_drafts', 'contact_attempts', 'creator_messages', 'creator_follow_ups'].forEach(function (t) { DEPENDS[t] = (DEPENDS[t] || []).concat(['creator_outreach']); });
  ['orders', 'shipments', 'shipment_lines', 'labels', 'returns', 'creators', 'creator_checks', 'creator_sample_notes', 'creator_terms'].forEach(function (t) { DEPENDS[t] = (DEPENDS[t] || []).concat(['creator_sample_list', 'creator_rights', 'creator_outreach']); });
  DEPENDS.stock_moves.push('stock_rollforward'); DEPENDS.runs = (DEPENDS.runs || []).concat(['run_costs']); DEPENDS.finance_settings.push('run_costs');
  if (SHOPIFY) ['shopify_stock', 'shopify_levels', 'shopify_orders', 'external_ids', 'items', 'prices', 'lots', 'orders', 'order_lines', 'stock_moves'].forEach(function (t) { DEPENDS[t] = (DEPENDS[t] || []).concat(['shopify_stock_list']); });
  var LIVE = TABLES.concat(['events', 'stock_actions', 'stock_moves', 'price_checks', 'deal_checks'], SHOPIFY ? ['shopify_stock', 'shopify_levels'] : []);
  var channel = null, opening = null;
  // Opening, or back after a break: read everything once, from the moment live updates are listening, so a change in
  // between can't be missed. If that takes long, start anyway; whatever was read too early is then read again.
  function refreshAll(wait) { clearTimeout(opening); opening = setTimeout(queueAll, wait); }
  function subscribe() {
    if (channel) sb.removeChannel(channel);
    channel = sb.channel('powchee-os');
    // One sign-up for every table. One per table cost the database 68 queries each time the app opened.
    channel.on('postgres_changes', { event: '*', schema: 'public' }, function (m) {
      var t = m.table; if (LIVE.indexOf(t) >= 0) queue((ALL.indexOf(t) >= 0 ? [t] : []).concat(DEPENDS[t] || []));
    });
    channel.on('system', {}, function (m) { if (m.extension === 'postgres_changes' && m.status === 'ok') refreshAll(0); });
    channel.subscribe(function (status) {
      ui.live = status === 'SUBSCRIBED' ? 'live' : status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' ? 'offline' : 'connecting';
      // Re-read everything whenever the connection (re)starts, so nothing missed while it was down.
      if (status === 'SUBSCRIBED') { refreshAll(2000); sendOutbox(); }
      renderTop();
    });
  }
  window.addEventListener('online', function () { refreshAll(2000); sendOutbox(); });
  window.addEventListener('offline', function () { ui.live = 'offline'; renderTop(); });

  /* Writes. The cause names the screen, so the change log says where a change came from. */
  async function write(q, cause, after) {
    var res = await q.setHeader('x-cause', cause || 'POWCHEE OS app');
    if (res.error) { toast(isNetwork(res.error) ? 'No connection, so this may not have been saved. Check the signal, look again, then retry.' : res.error.message.replace(/^.*?: /, ''), true); return null; }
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
  var LATER = [];
  var PAGES = [
    { id: 'home', name: 'Home', title: 'Overview', eyebrow: 'POWCHEE OS', sub: 'What to pack, what to make, what to buy, what is on the way and what needs your attention. It updates on its own as work is recorded on any device.', view: function () {
      var nc = needsCheck(), prods = S.items.filter(function (i) { return i.type === 'product' && i.status === 'active'; });
      var mk = makeList().filter(function (w) { return w.status !== 'in_runs'; }), ready = mk.filter(function (w) { return w.status === 'ready'; }).length;
      var runs = openRuns(), held = heldLots(), docs = docAlerts().length + S.lots_missing_coa.length, way = ordersOnTheWay(), late = way.filter(poLate).length, bl = billsForYou();
      var so = openOrders(), soBad = so.filter(function (o) { return soShort(o.id) > 0; }).length;
      return kpis([['Orders to pack', String(so.length), soBad ? soBad + ' short of stock' : so.length ? 'All covered by stock' : 'None open'], ['To make', String(mk.length), mk.length ? ready + ' with all the parts' : 'All at their minimum'], ['Runs in progress', String(runs.length), runs.length ? 'Not finished yet' : 'None open'],
        ['To buy', String(S.what_to_buy.length), S.what_to_buy.length ? 'About ' + money(buyTotal(S.what_to_buy)) : 'Nothing needed'], ['Orders on the way', String(way.length), late ? late + ' late' : way.length ? 'None late' : 'None open'],
        ['Bills that need you', String(bl.length), bl.some(function (x) { return x.late; }) ? 'Some are overdue' : bl.length ? 'To approve, pay or enter' : 'All up to date'],
        ['Waiting for release', String(held.length), held.length ? 'Lots on hold' : 'Nothing on hold'], ['Documents', String(docs), docs ? 'Need attention' : 'All in order'], ['Needs a check', String(nc.length), nc.length ? 'Listed below' : 'All confirmed']]) +
        '<div class="grid">' + homeCloseCard() + homeContentCard() + homeFollowCard() + homeTermsCard() + homeOrdersCard() + homeComplaintsCard() + homeMakeCard() + homeRunsCard() + homePurchasingCards() + homeStockCards() + homeDocCard() + homeBuyCard() + card('Needs a check','Loaded data you haven’t confirmed yet, and items with no recipe', nc.length ? '<ul class="feed">' + nc.slice(0, 14).map(function (n) { return '<li><time>' + esc(n[2]) + '</time><span>' + esc(n[1]) + '</span><span>' + btn('Open', 'open|' + n[0]) + '</span></li>'; }).join('') + '</ul>' + (nc.length > 14 ? '<p class="note">and ' + (nc.length - 14) + ' more</p>' : '') : '<div class="empty">Nothing to check.</div>', { half: 1 }) +
        card('Recent changes', 'From the change log, newest first', feedEvents(S.events.slice(0, 10)), { half: 1, tools: btn('All history', 'go|history') }) +
        card('Products', 'Recipe cost per pouch against your direct price. “Missing cost” means part of the recipe has no cost yet, so the real cost is higher.', tbl(['Product', 'Name', 'Available', 'Sticks', 'Recipe', 'Cost', 'Direct price', 'Margin'], prods.map(function (p) {
          var r = activeRecipe(p.id), c = unitCost(p), pr = price(p.id, 'direct'), st = r ? linesOf(r.id).reduce(function (a, l) { var x = item(l.component_item_id); return a + (x && x.type === 'stick' ? Number(l.quantity) : 0); }, 0) : 0;
          var miss = (cost(p.id) || {}).missing_cost, m = c != null && pr ? ((pr - c) / pr * 100).toFixed(1) + '%' : '—';
          // When part of the cost is unknown (e.g. a toy with no filament data), the margin is an upper bound.
          return [p.code, p.name, num((stockRow(p.id) || { available: 0 }).available), st || '—', R(r ? pill('v' + r.version, 'ok') : pill('No recipe')), R(esc(money(c)) + (miss ? ' ' + pill('Missing cost') : '')), money(pr), miss && m !== '—' ? 'under ' + m : m];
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
      }), { empty: 'No vendors yet.', open: function (i) { return 'vendor:' + list[i].id; }, dim: function (i) { return list[i].status === 'archived'; } }), { tools: btn('+ New vendor', 'new|vendor|', 'primary') }) + supplyCheckCard() + '</div>';
    } },
    { id: 'customers', name: 'Customers and prices', title: 'Customers and prices', eyebrow: 'Catalog', sub: 'Each customer has a price tier. Prices are per pouch, one per tier. People who buy online stay in Shopify.', view: function () {
      var prods = S.items.filter(function (i) { return i.type === 'product' && i.status === 'active'; }).sort(function (a, b) { return a.code < b.code ? -1 : 1; });
      var list = S.customers.slice().sort(function (a, b) { return a.name < b.name ? -1 : 1; });
      return '<div class="grid">' + card('Price list', 'Per pouch. Type a price and press Enter or leave the box to save it.', tbl(['Product', 'Name'].concat(TIERS.map(cap)), prods.map(function (p) {
        return [p.code, p.name].concat(TIERS.map(function (t) { var v = price(p.id, t), pr = S.prices.find(function (x) { return x.item_id === p.id && x.tier === t; }); return R('<input class="field qty" inputmode="decimal" aria-label="' + esc(cap(t) + ' price for ' + p.code) + '" data-price="' + p.id + '|' + t + '" value="' + (v == null ? '' : v.toFixed(2)) + '" placeholder="—">' + (pr && pr.needs_check ? ' ' + pill('Check', 'warn') : '')); }));
      }), { empty: 'Add products under Items first.' })) +
      card('Customers', list.length + ' customers', tbl(['Customer', 'Channel', 'Price tier', 'Terms', 'Email'], list.map(function (c) { return [c.name, chan(c.channel), cap(c.price_tier), c.terms || '—', c.email || '—']; }), { empty: 'No customers yet. Practices, wholesale and distributor customers go here.', open: function (i) { return 'customer:' + list[i].id; }, dim: function (i) { return list[i].status === 'archived'; } }), { tools: btn('+ New customer', 'new|customer|', 'primary') }) + '</div>';
    } },
    { id: 'history', name: 'History', title: 'History', eyebrow: 'Change log', sub: 'Every change to the catalog, with who made it, from where, and what it was before. This log can’t be edited or deleted.', view: function () {
      var t = ui.tab.history || 'all', list = S.events.filter(function (e) { return t === 'all' || e.table_name === t || (t === 'recipes' && e.table_name === 'recipe_lines') || (t === 'orders' && (e.table_name === 'order_lines' || e.table_name === 'shipments')); });
      return '<div class="grid">' + card('Changes', 'Newest first · last 300', tbl(['When', 'Change', 'By', 'From'], list.slice(0, 150).map(function (e) { return [when(e.at), eventText(e), whoDid(e), e.cause]; }), { empty: 'No changes yet.', open: function (i) { var e = list[i]; return 'event:' + e.id; } }), { tools: tabs('history', ['all', 'orders', 'items', 'recipes', 'locations', 'vendors', 'customers', 'prices'], ['All', 'Orders', 'Items', 'Recipes', 'Locations', 'Vendors', 'Customers', 'Prices']) }) + '</div>';
    } }
  ];
  function feedEvents(list) { return list.length ? '<ul class="feed">' + list.map(function (e) { return '<li><time>' + esc(when(e.at)) + '</time><span>' + esc(eventText(e)) + '<small>' + esc(e.cause === 'Shopify' ? 'Shopify' : whoDid(e) + ' · ' + e.cause) + '</small></span><span></span></li>'; }).join('') + '</ul>' : '<div class="empty">No changes yet.</div>'; }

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
  function historyOf(table, id) { var ev = S.events.filter(function (e) { return e.record_id === id && e.table_name === table; }); return '<h4>History</h4>' + (ev.length ? ev.slice(0, 8).map(function (e) { return '<div class="item"><div><b>' + esc(eventText(e)) + '</b><span class="m">' + esc(when(e.at) + ' · ' + whoDid(e) + (e.cause === 'Shopify' ? '' : ' · ' + e.cause)) + '</span></div><span></span></div>'; }).join('') : '<p class="dsub">No changes recorded yet.</p>'); }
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
    customer: function (old) { return [{ k: 'name', label: 'Name', req: true }, { k: 'channel', label: 'Channel', type: 'select', opts: [['wholesale', 'Wholesale'], ['practitioner', 'Practice'], ['distributor', 'Distributor'], ['retail', 'Retail']].concat(old && ['shopify', 'amazon'].indexOf(old) >= 0 ? [[old, chan(old)]] : []) }, { k: 'price_tier', label: 'Price tier', type: 'select', opts: TIERS }, { k: 'email', label: 'Email', type: 'email' }, { k: 'terms', label: 'Payment terms', ph: 'e.g. Net 30' }, { k: 'notes', label: 'Notes', type: 'textarea' },
      { k: 'ship_company', label: 'Ship to: business name' }, { k: 'ship_name', label: 'Ship to: attention (optional)' }, { k: 'ship_street1', label: 'Ship to: street' }, { k: 'ship_street2', label: 'Ship to: suite or unit (optional)' },
      { k: 'ship_city', label: 'Ship to: city' }, { k: 'ship_state', label: 'Ship to: state (2 letters)', upper: true, ph: 'e.g. TX' }, { k: 'ship_zip', label: 'Ship to: ZIP' }, { k: 'ship_phone', label: 'Ship to: phone (optional)' }]; }
  };

  var D = {
    item: function (id) {
      var isNew = id === 'new', it = isNew ? { type: ui.newRec.type, uom: UOMS[ui.newRec.type][0], min_level: 0 } : item(id); if (!it) return '';
      var h = head(isNew ? 'New ' + ONE[it.type] : it.code, isNew ? '' : pill(it.status === 'archived' ? 'Archived' : it.needs_check ? 'Needs check' : 'Active'), isNew ? '' : it.name + ' · ' + ONE[it.type]);
      h += form(F.item(it.type, isNew), it, 'item|' + (isNew ? 'new' : it.id));
      if (isNew) return h;
      if (MAKES[it.type]) { var r = activeRecipe(it.id), c = cost(it.id); h += '<h4>Recipe</h4><div class="item"><div><b>' + (r ? 'Version ' + r.version : 'No active recipe') + '</b><span class="m">' + (c ? 'Cost ' + money(c.unit_cost, it.type === 'stick' ? 4 : 2) + ' per ' + (it.type === 'product' ? 'pouch' : it.type) : '') + '</span></div>' + btn('Open recipe', 'open|recipe:' + it.id) + '</div>'; }
      else { h += '<h4>Bought from</h4>' + (S.vendor_items.filter(function (v) { return v.item_id === it.id && v.status === 'active'; }).map(function (v) { var vd = by('vendors', v.vendor_id); return '<div class="item"><div><b>' + esc(vd ? vd.name : '?') + (v.preferred ? ' · preferred' : '') + (v.needs_check ? ' ' + pill('Needs check') : '') + '</b><span class="m">' + esc(supplyText(v)) + '</span></div>' + btn('Edit', 'open|supply:' + v.id) + '</div>'; }).join('') || '<p class="dsub">No vendor yet. Add one under Vendors.</p>'); }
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
      h += '<h4>Supplies</h4>' + (sup.sort(function (a, b) { return (item(a.item_id) || {}).code < (item(b.item_id) || {}).code ? -1 : 1; }).map(function (s) { var i = item(s.item_id) || {}; return '<div class="item"' + (s.status === 'archived' ? ' style="opacity:.55"' : '') + '><div><b>' + esc(i.code + ' · ' + i.name) + ' ' + (s.status === 'archived' ? pill('Archived') : (s.needs_check ? pill('Needs check') : '') + (s.preferred ? ' ' + pill('Preferred', 'ok') : '')) + '</b><span class="m">' + esc(supplyText(s)) + '</span></div>' + btn('Edit', 'open|supply:' + s.id) + '</div>'; }).join('') || '<p class="dsub">Nothing yet.</p>') +
        (buyable.length ? '<form class="f" data-form="supplyadd|' + v.id + '"><div class="row"><select class="field" name="item_id" aria-label="Item" style="flex:1;width:0;min-width:160px">' + buyable.map(function (i) { return '<option value="' + i.id + '">' + esc(i.code + ' · ' + i.name) + '</option>'; }).join('') + '</select><button class="btn" type="submit">Add a price</button></div></form>' : '');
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
      return head(isNew ? 'New customer' : c.name, isNew ? '' : pill(cap(c.status)), isNew ? '' : chan(c.channel) + ' · ' + cap(c.price_tier) + ' prices') + (isNew && soDraft && soDraft.waiting ? '<div class="acts">' + btn('Back to the order', 'soagain') + '</div>' : '') + form(F.customer(c.channel), c, 'customer|' + (isNew ? 'new' : c.id)) + (isNew ? '' : (c.status === 'active' ? '<div class="acts">' + btn('+ New order', 'socustorder|' + c.id) + '</div>' : '') + soForCustomer(c.id) + historyOf('customers', c.id) + '<div class="acts">' + archiveBtn('customers', c) + '</div>');
    },
    event: function (id) {
      var e = S.events.find(function (x) { return String(x.id) === id; }); if (!e) return '';
      var rows = (e.changed && e.changed.length ? e.changed : Object.keys(e.after || e.before || {}).filter(function (k) { return ['id', 'created_at', 'updated_at', 'created_by', 'updated_by'].indexOf(k) < 0; }));
      return head(eventText(e), '', when(e.at) + ' · ' + whoDid(e) + (e.cause === 'Shopify' ? '' : ' · ' + e.cause)) + '<h4>Details</h4>' + rows.map(function (k) { var b = e.before ? e.before[k] : undefined, a = e.after ? e.after[k] : undefined; return '<div class="item"><div><b>' + esc(k.replace(/_/g, ' ')) + '</b><span class="m">' + (e.action === 'insert' ? esc(JSON.stringify(a)) : esc(JSON.stringify(b)) + ' → ' + esc(JSON.stringify(a))) + '</span></div><span></span></div>'; }).join('');
    }
  };

  /* ---------------------------------------------------------------- actions */
  var CAUSE = 'Catalog screen';
  var A = {
    go: function (p) { ui.page = p; ui.drawer = null; document.body.classList.remove('nav'); if (location.hash.slice(1).split('?')[0] !== p) history.replaceState(null, '', '#' + p); render(); $('main') && ($('main').scrollTop = 0); },
    tab: function (k, v) { ui.tab[k] = v; render(); },
    open: function (k) { ui.drawer = k; render(); },
    close: function () { var a = document.activeElement; if (a && a.blur && $('#drawer').contains(a)) a.blur(); ui.drawer = null; render(); },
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
      if (id === 'new') { var res = await write(sb.from('customers').insert(r.values).select().single(), CAUSE, ['customers']); if (res) { toast(r.values.name + ' added.'); ui.drawer = 'customer:' + res.id; if (soDraft && soDraft.waiting) { await load('customers'); soDraft.customer = res.id; soDraft.waiting = false; soDraft.lines.forEach(function (l) { l.p = ''; l.why = ''; }); ui.drawer = 'order:' + (soDraft.isNew ? 'new' : soDraft.id); } } }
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
  var CACHED = ['items', 'locations', 'vendors', 'purchase_orders', 'po_lines', 'lots', 'recipes', 'recipe_lines', 'stock_on_hand', 'stock_by_item', 'stock_actions', 'costs', 'vendor_items', 'machines', 'runs', 'plates', 'item_checks', 'lot_checks',
    'what_to_make', 'what_to_buy', 'orders', 'order_lines', 'order_line_status', 'pick_list', 'shipments', 'shipment_lines', 'customers', 'prices', 'bills', 'bill_flags', 'documents', 'lots_missing_coa'].concat(SHOPIFY ? ['shopify_connection', 'shopify_orders'] : []);
  var cacheTimer = null;
  function saveCache() {
    clearTimeout(cacheTimer);
    cacheTimer = setTimeout(function () {
      try { var o = {}; CACHED.forEach(function (t) { o[t] = S[t]; }); localStorage.setItem(KEY + 'cache', JSON.stringify(o)); } catch (e) { /* storage full: skip */ }
    }, 1000);
  }
  function loadCache() {
    try { var o = JSON.parse(localStorage.getItem(KEY + 'cache') || 'null'); if (!o) return false;
      // A copy saved by an older version lacks some lists. With a connection, wait for the real ones instead.
      if (navigator.onLine && !CACHED.every(function (t) { return o[t]; })) return false;
      CACHED.forEach(function (t) { if (o[t]) S[t] = o[t]; }); ui.loaded = true; return true; } catch (e) { return false; }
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
        '<div class="grid">' + card('Stock by item', t === 'all' ? 'Items with stock or a minimum level' : TYPE_LABEL[t], tbl(['Code', 'Name', 'On hand', 'On orders', 'Available', 'Value', 'Next expiry', ''], rows.map(function (r) {
          var it = item(r.item_id) || {}, n = daysTo(r.next_expiry);
          return [r.code, it.name || '', qtyText(r.on_hand, r.uom), Number(r.committed) ? qtyText(r.committed, r.uom) : '—', qtyText(r.available, r.uom), money(r.value), r.next_expiry ? expiryText(r.next_expiry) : '—',
            R((Number(r.short) > 0 ? pill('Short ' + num(r.short), 'bad') + ' ' : '') + (r.below_min && Number(r.min_level) > 0 ? pill('Below minimum', 'warn') + ' ' : '') + (Number(r.on_hold) > 0 ? pill('Some on hold', 'warn') + ' ' : '') + (n != null && n <= 60 ? pill(n < 0 ? 'Expired' : 'Expiring', n < 0 ? 'bad' : 'warn') : ''))];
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
          { tools: tabs('activity', ['all', 'receive', 'opening', 'move', 'adjust', 'count', 'produce', 'order', 'revalue'], ['All', 'Received', 'Starting stock', 'Moves', 'Adjustments', 'Counts', 'Made', 'Packed', 'Cost fixes']) }) + '</div>';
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
  /* ---------------- purchasing (Home): what to buy, what is coming, and the bills that need a decision */
  function ordersOnTheWay() { return S.purchase_orders.filter(poIsOpen).sort(function (a, b) { return (a.expected_on || '9') + a.code < (b.expected_on || '9') + b.code ? -1 : 1; }); }
  // Something arrived and no bill is entered for it, so its cost is still only the order's price.
  function ordersNoBill() { return S.purchase_orders.filter(function (o) { return (o.status === 'partly_received' || o.status === 'received') && !S.bills.some(function (b) { return b.po_id === o.id && b.status !== 'void'; }); }); }
  // Most urgent first: overdue, to approve, due within 7 days, no due date, then arrived with no bill.
  function billsForYou() {
    var out = [], soon = addDays(localDate(), 7), v = function (id) { return (by('vendors', id) || {}).name || '?'; };
    S.bills.forEach(function (b) {
      var t = b.number + ' · ' + v(b.vendor_id) + ' · ' + money(b.total), k = 'bill:' + b.id;
      if (b.status === 'draft') out.push({ o: '2', when: 'Approve', text: t, pill: billFlags(b.id).some(function (f) { return f.needs_note; }) ? pill('Doesn’t match', 'bad') : pill('Draft', 'warn'), open: k });
      else if (billLate(b)) out.push({ o: '1' + b.due_on, when: b.due_on, text: t, pill: pill('Overdue', 'bad'), open: k, late: true });
      else if (billOwed(b) && b.due_on && b.due_on <= soon) out.push({ o: '3' + b.due_on, when: b.due_on, text: t, pill: pill(b.due_on === localDate() ? 'Due today' : 'Due soon', 'warn'), open: k });
      else if (billOwed(b) && !b.due_on) out.push({ o: '4', when: 'Owed', text: t, pill: pill('No due date', 'warn'), open: k });
    });
    ordersNoBill().forEach(function (o) { out.push({ o: '5', when: 'No bill', text: o.code + ' · ' + v(o.vendor_id) + ' · arrived, its invoice or receipt isn’t entered', pill: '', open: 'bill:new~' + o.id, act: 'Enter' }); });
    return out.sort(function (a, b) { return a.o + a.text < b.o + b.text ? -1 : 1; });
  }
  function homeFeed(list, max, row, page) {
    return '<ul class="feed">' + list.slice(0, max).map(function (x) { var r = row(x); return '<li' + (r[3] ? ' data-home="' + esc(r[3]) + '"' : '') + '><time>' + esc(r[0]) + '</time><span>' + esc(r[1]) + '</span><span class="row">' + r[2] + '</span></li>'; }).join('') + '</ul>' + (list.length > max ? '<p class="note">and ' + (list.length - max) + ' more on ' + page + '</p>' : '');
  }
  function homePurchasingCards() {
    var groups = buyGroups(), way = ordersOnTheWay(), drafts = S.purchase_orders.filter(function (o) { return o.status === 'draft'; }), bills = billsForYou();
    return card('To buy', groups.length ? 'By supplier, about ' + money(buyTotal(S.what_to_buy)) + ' before shipping and tax' : 'What your sticks, toys and pouches need', groups.length ? homeFeed(groups, 8, function (g) {
        var d = g.vendor && vendorDraft(g.vendor.id), codes = g.rows.map(function (r) { return r.code; });
        return [money(buyTotal(g.rows)), (g.vendor ? g.vendor.name : 'No vendor yet') + ' · ' + codes.slice(0, 3).join(', ') + (codes.length > 3 ? ' and ' + (codes.length - 3) + ' more' : ''),
          !g.vendor ? btn('Open', 'go|purchasing') : d ? btn('Open draft', 'open|po:' + d.id) : btn('Draft order', 'podraft|' + g.vendor.id), 'buy:' + (g.vendor ? g.vendor.name : '')];
      }, 'To buy') : '<div class="empty">Nothing to buy right now.</div>', { half: 1, tools: btn('To buy', 'go|purchasing') }) +
      card('Orders on the way', 'Drafts waiting for you, then what is expected first', way.length || drafts.length ? homeFeed(drafts.concat(way), 8, function (o) {
        var left = poLines(o.id).filter(function (l) { return lineLeft(l) > 0; }), n = poLate(o) ? -daysTo(o.expected_on) : 0;
        return [o.status === 'draft' ? 'Draft' : o.expected_on || 'No date', o.code + ' · ' + ((by('vendors', o.vendor_id) || {}).name || '?') + ' · ' + (o.status === 'draft' ? money(poTotal(o.id)) + ', not sent' : left.map(function (l) { var i = item(l.item_id) || {}; return packText({ qty: lineLeft(l), pack_qty: l.pack_qty }, i.uom) + ' ' + i.code; }).slice(0, 2).join(', ') + (left.length > 2 ? ' and ' + (left.length - 2) + ' more' : '') + ' to come'),
          (n > 0 ? pill(n + (n === 1 ? ' day late' : ' days late'), 'bad') : o.status === 'partly_received' ? pill('Partly here', 'warn') : '') + btn('Open', 'open|po:' + o.id), 'po:' + o.code];
      }, 'Purchase orders') : '<div class="empty">No open orders.</div>', { half: 1, tools: btn('Purchase orders', 'go|pos') }) +
      card('Bills that need you', 'Overdue, to approve, due in 7 days, and deliveries with no bill yet', bills.length ? homeFeed(bills, 8, function (b) { return [b.when, b.text, b.pill + btn(b.act || 'Open', 'open|' + b.open), 'bill:' + b.text.split(' · ')[0]]; }, 'Bills') : '<div class="empty">Nothing to approve or pay this week.</div>', { half: 1, tools: btn('Bills', 'go|bills') });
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
    var u = w.uom, bits = [Number(w.min_level) > 0 ? num(w.on_hand) + ' of ' + qtyText(w.min_level, u) + ' on hand' : qtyText(w.on_hand, u) + ' on hand, no minimum'];
    if (Number(w.committed) > 0) bits.push(qtyText(w.committed, u) + ' on open orders');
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
    return card('What to make', 'Enough for your open orders and your minimums, after what open runs will make', list.length ? '<ul class="feed">' + list.map(function (w) {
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
  var PO_CAUSE = 'Purchase orders', PO_AFTER = ['purchase_orders', 'po_lines', 'po_receipts', 'what_to_buy'];
  var poDraft = null;                    // the draft being edited, kept across redraws: {id, lines: [{item_id, pack, q, p}], expected, note, orderNo, paid, dirty}
  function poLines(id) { return S.po_lines.filter(function (l) { return l.po_id === id; }).sort(function (a, b) { return a.line_no - b.line_no; }); }
  function lineSum(l) { return Math.round(Number(l.qty) * Number(l.unit_price) * 100) / 100; }
  // What an order still stands for: its lines, and of a line closed short only the part that arrived.
  function liveLines(id) { return poLines(id).map(function (l) { return l.cancelled_at ? Object.assign({}, l, { qty: l.received_qty }) : l; }).filter(function (l) { return Number(l.qty) > 0; }); }
  function poTotal(id) { return liveLines(id).reduce(function (a, l) { return a + lineSum(l); }, 0); }
  function poLate(o) { return (o.status === 'sent' || o.status === 'partly_received') && !!o.expected_on && o.expected_on < localDate(); }
  function poPill(o) { var x = PO_STATUS[o.status] || [o.status, '']; return pill(x[0], x[1]) + (poLate(o) ? ' ' + pill('Late', 'bad') : ''); }
  function vendorDraft(vendorId) { return S.purchase_orders.filter(function (o) { return o.vendor_id === vendorId && o.status === 'draft'; }).sort(function (a, b) { return a.created_at < b.created_at ? -1 : 1; })[0] || null; }
  function poIsOpen(o) { return !!o && (o.status === 'sent' || o.status === 'partly_received'); }
  function lineLeft(l) { return l.cancelled_at ? 0 : Math.max(0, Math.round((Number(l.qty) - Number(l.received_qty)) * 1000) / 1000); }
  // Open order lines for an item, the one expected first on top.
  function openLinesFor(itemId) {
    return S.po_lines.filter(function (l) { return l.item_id === itemId && lineLeft(l) > 0 && poIsOpen(by('purchase_orders', l.po_id)); }).sort(function (a, b) {
      var x = by('purchase_orders', a.po_id), y = by('purchase_orders', b.po_id), k = (x.expected_on || '9') + x.code, m = (y.expected_on || '9') + y.code; return k < m ? -1 : 1; });
  }
  // The order a lot came on, or '' when it came without one.
  function lotOrder(lt) { var l = lt && lt.po_line_id ? by('po_lines', lt.po_line_id) : null, o = l ? by('purchase_orders', l.po_id) : null; return o ? o.code : lt && lt.po_line_id ? 'an older order' : ''; }
  function lotOrderId(lt) { var l = lt && lt.po_line_id ? by('po_lines', lt.po_line_id) : null; return l ? l.po_id : null; }
  function poReceived(id) {
    var ids = poLines(id).map(function (l) { return l.id; }), list = S.po_receipts.filter(function (r) { return ids.indexOf(r.po_line_id) >= 0; }).sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; });
    return !list.length ? '' : '<h4>Arrived</h4>' + list.map(function (r) {
      var l = by('po_lines', r.po_line_id) || {}, i = item(l.item_id) || {}, lt = r.lot_id ? lot(r.lot_id) : null;
      return '<div class="item"' + (r.undone_at ? ' style="opacity:.55"' : '') + '><div><b>' + esc(qtyText(r.qty, i.uom) + ' ' + i.code) + '</b><span class="m">' + esc([usDate(r.received_on), lt ? 'lot ' + lt.code : '', lt && lt.supplier_lot ? 'supplier lot ' + lt.supplier_lot : '', 'into ' + ((loc(r.location_id) || {}).code || '?'), r.undone_at ? 'undone' : ''].filter(Boolean).join(' · ')) + '</span></div><span class="row">' +
        (lt ? btn('Lot', 'open|lot:' + lt.id) : '') + (r.undone_at ? '' : btn('Undo', 'recvundo|' + r.id)) + '</span></div>';
    }).join('');
  }
  function poMade(id) {
    if (!S.lots.some(function (l) { return lotOrderId(l) === id; })) return '';
    var rows = fetchOnce('poused:' + id, sb.rpc('po_used_in', { p_po: id }).then(function (r) { return r.error ? { data: { error: true } } : r; }));
    if (rows === null) return '<h4>Went into</h4><p class="dsub">Looking…</p>';
    if (rows.error) return '<h4>Went into</h4><p class="dsub">Couldn’t look this up. Check the connection and open the order again.</p>';
    return '<h4>Went into</h4>' + madeRows(rows);
  }
  function madeRows(rows) {
    if (!rows.length) return '<p class="dsub">Nothing has been made with it yet.</p>';
    var acc = {}; rows.forEach(function (r) { (acc[r.made_lot_id] = acc[r.made_lot_id] || []).push(r); });
    return Object.keys(acc).sort(function (a, b) { var x = (lot(a) || {}).code, y = (lot(b) || {}).code; return x < y ? 1 : -1; }).map(function (k) {
      var lt = lot(k) || {}, it = item(lt.item_id) || {}, parts = {};
      acc[k].forEach(function (r) { var c = item((by('po_lines', r.po_line_id) || {}).item_id) || {}; (parts[c.code] = parts[c.code] || { u: c.uom, q: 0 }).q += Number(r.qty) || 0; });
      return '<div class="item"><div><b>' + esc(it.code + ' · lot ' + lt.code) + '</b><span class="m">' + esc(Object.keys(parts).sort().map(function (c) { return roundQty(parts[c].q, parts[c].u) + ' ' + c; }).join(', ')) + '</span></div>' + btn('As built', 'open|built:' + k) + '</div>';
    }).join('');
  }
  function trimNum(x, d) { return String(Number(Number(x).toFixed(d))); }
  // Packs and the price per pack when the vendor sells packs; the item's own unit otherwise.
  // A pack as the supplier names it: 22,679.6 g is a 50 lb bag, 25,000 g is 25 kg.
  function packSize(q, uom) {
    q = Number(q); if (uom !== 'g') return qtyText(q, uom);
    var lb = q / 453.59237, n = Math.round(lb);
    if (q >= 1000 && q % 1000 === 0) return num(q / 1000) + ' kg';
    return n >= 1 && q % 100 !== 0 && Math.abs(lb - n) < 0.005 ? num(n) + ' lb' : qtyText(q, uom);
  }
  // A price kept per gram is rounded (older ones to six decimals, newer to ten); put it back to the cent it came from.
  function packPrice(unit, pack) {
    unit = Number(unit); var c = unit * pack, r = Math.round(c * 100) / 100, six = Math.abs(unit * 1e6 - Math.round(unit * 1e6)) < 1e-5;
    return Math.abs(c - r) <= pack * (six ? 0.0000005 : 0.0000000001) + 1e-9 ? r : c;
  }
  function packText(l, uom) { return l.pack_qty ? trimNum(Number(l.qty) / Number(l.pack_qty), 3) + ' × ' + packSize(l.pack_qty, uom) : qtyText(l.qty, uom); }
  function eachText(l, uom) { return l.pack_qty ? money(Number(l.unit_price) * Number(l.pack_qty), 2) + ' a pack' : money(l.unit_price, 4) + ' per ' + (uom === 'each' ? 'piece' : uom); }
  function poSupply(vendorId, itemId) { return S.vendor_items.find(function (x) { return x.vendor_id === vendorId && x.item_id === itemId && x.status === 'active'; }) || null; }
  function poEditLine(itemId, qty, price, pack) {
    pack = Number(pack) > 0 ? Number(pack) : null;
    return { item_id: itemId, pack: pack, q: qty == null ? '' : trimNum(pack ? qty / pack : qty, 3), p: price == null ? '' : trimNum(pack ? packPrice(price, pack) : price, pack ? 4 : 6) };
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
      return { item_id: l.item_id, qty: l.pack ? q * l.pack : q, unit_price: l.pack ? Number((p / l.pack).toFixed(10)) : p };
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
    var v = by('vendors', o.vendor_id) || {}, L = liveLines(o.id);
    var body = ['Hello' + (v.contact_name ? ' ' + v.contact_name.split(' ')[0] : '') + ',', '', 'Please send us the following, on purchase order ' + o.code + ':', ''].concat(L.map(function (l) {
      var i = item(l.item_id) || {}; return '- ' + i.name + (l.vendor_sku ? ' (your item ' + l.vendor_sku + ')' : '') + ': ' + packText(l, i.uom) + ', ' + eachText(l, i.uom) + ' = ' + money(lineSum(l));
    })).concat(['', 'Total before shipping and tax: ' + money(poTotal(o.id))]).concat(o.terms ? ['Terms: ' + o.terms] : []).concat(o.expected_on ? ['Needed by: ' + usDate(o.expected_on)] : [])
      .concat(['', 'Ship to:', 'POWCHEE', (o.ship_to || '').replace(/\r?\n/g, '\r\n'), '']).concat(o.notes ? [o.notes, ''] : []).concat(['Please confirm the prices and the delivery date, and include a certificate of analysis for each ingredient lot.', '', 'Thank you,', 'POWCHEE']);
    return 'mailto:' + encodeURIComponent(v.email || '').replace(/%40/g, '@') + '?subject=' + encodeURIComponent('Purchase order ' + o.code + ' from POWCHEE') + '&body=' + encodeURIComponent(body.join('\r\n'));
  }
  function poSheetHtml(o) {
    var e = esc, v = by('vendors', o.vendor_id) || {}, L = liveLines(o.id), nl = function (s) { return e(s || '').replace(/\n/g, '<br>'); };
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
        return [o.code, (by('vendors', o.vendor_id) || {}).name || '?', String(liveLines(o.id).length), money(poTotal(o.id)), o.expected_on || '—', o.supplier_order_no || '—', R(poPill(o))];
      }), { empty: t === 'open' ? 'No open orders. Start one from To buy, or with + New order.' : 'None.', open: function (i) { return 'po:' + list[i].id; }, dim: function (i) { return list[i].status === 'cancelled'; } }),
      { tools: btn('+ New order', 'open|ponew', 'primary') + tabs('pos', ['open', 'received', 'cancelled', 'all'], ['Open', 'Received', 'Cancelled', 'All']) }) + '</div>';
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
    return '<h4>History</h4>' + (ev.length ? ev.map(function (e) { return '<div class="item"><div><b>' + esc(eventText(e)) + '</b><span class="m">' + esc(when(e.at) + ' · ' + whoDid(e)) + '</span></div></div>'; }).join('') : '<p class="dsub">No changes yet.</p>');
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
        '<input class="field qty" style="width:72px" name="q' + i + '" inputmode="decimal" aria-label="' + esc((l.pack ? 'Packs of ' : 'Quantity of ') + it.code) + '" value="' + esc(l.q) + '"><span class="muted">' + esc(l.pack ? '× ' + packSize(l.pack, u) : u === 'each' ? 'pcs' : u === 'g' ? 'g' : u + 's') + ' at $</span>' +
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
      return '<div class="item"' + (l.cancelled_at ? ' style="opacity:.55"' : '') + '><div><b>' + esc(i.code + ' · ' + (i.name || '')) + '</b><span class="m">' + esc(packText(l, i.uom) + ' at ' + eachText(l, i.uom) + (Number(l.received_qty) > 0 ? ' · ' + qtyText(l.received_qty, i.uom) + ' received' + (lineLeft(l) ? ', ' + qtyText(lineLeft(l), i.uom) + ' to come' : '') : '')) + (l.cancelled_at ? ' · ' + esc((Number(l.received_qty) > 0 ? 'the rest cancelled: ' : 'cancelled: ') + l.cancel_reason) : '') + '</span></div><span class="row"><span>' + esc(money(lineSum(l.cancelled_at && Number(l.received_qty) > 0 ? Object.assign({}, l, { qty: l.received_qty }) : l))) + '</span>' +
        (live && lineLeft(l) ? btn('Receive', 'open|receive:' + l.item_id + '~~' + l.id, 'primary') : '') + '</span></div>';
    }).join('') + '<p style="text-align:right;margin:8px 0"><b>Total ' + esc(money(poTotal(o.id))) + '</b> <span class="muted">before shipping and tax</span></p>';
    h += '<div class="acts">' + btn('Order sheet', 'posheet|' + o.id) + (live && o.order_method === 'email' && v.email ? '<a class="btn sm" href="' + esc(poMailto(o)) + '">Write the email again</a>' : '') + (o.order_method === 'online' && v.website ? '<a class="btn sm" href="' + esc(v.website) + '" target="_blank" rel="noopener">Open website</a>' : '') + btn('Vendor', 'open|vendor:' + v.id) + '</div>';
    h += poReceived(o.id) + poBills(o) + poMade(o.id);
    if (o.notes && !live) h += '<p class="dsub">' + esc(o.notes) + '</p>';
    if (!live) return h;
    return h + '<h4>Delivery details</h4><form class="f" data-form="podetails|' + o.id + '"><div class="row"><label style="flex:1">Expected<input class="field" type="date" name="expected" aria-label="Expected" value="' + esc(o.expected_on || '') + '"></label><label style="flex:1">Their order number<input class="field" name="orderNo" aria-label="Their order number" value="' + esc(o.supplier_order_no || '') + '"></label></div>' +
      '<div class="row"><label style="flex:1">Total you paid<input class="field" name="paid" inputmode="decimal" aria-label="Total you paid" value="' + esc(o.paid_total != null ? Number(o.paid_total) : '') + '"></label></div>' + lab('Note', '<textarea class="field" name="note" rows="2">' + esc(o.notes || '') + '</textarea>') + '<div class="acts"><button class="btn" type="submit">Save details</button></div></form>' +
      '<h4>Cancel</h4><p class="dsub">This only updates POWCHEE OS. Tell ' + esc(v.name) + ' yourself.</p><form class="f" data-form="pocancel|' + o.id + '">' +
      lab('What to cancel', '<select class="field" name="what">' + (open.length > 1 || open.length !== L.length || open.some(function (l) { return Number(l.received_qty) > 0; }) ? open.map(function (l) { var i = item(l.item_id) || {}; return opt(l.id, Number(l.received_qty) > 0 ? 'The rest of ' + i.code + ' (' + qtyText(lineLeft(l), i.uom) + ')' : 'Only ' + i.code); }).join('') : '') + (L.some(function (l) { return Number(l.received_qty) > 0; }) ? '' : opt('all', 'The whole order')) + '</select>') +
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
      if (r) toast(what === 'all' || r.status === 'cancelled' ? r.code + ' cancelled.' : r.status === 'received' ? 'Line closed. ' + r.code + ' is complete.' : 'Line cancelled. The rest of ' + r.code + ' stays on order.');
    }
  });
  document.addEventListener('input', function (e) {
    var f = e.target.form; if (!f || !f.hasAttribute('data-po') || !poDraft || e.target.name === 'add') return;
    poRead(f);
    if (e.target.name !== 'orderNo' && e.target.name !== 'paid') poDraft.dirty = true;
    poDraft.lines.forEach(function (l, i) { var t = poLineTotal(l), x = f.querySelector('[data-pot="' + i + '"]'); if (x) x.textContent = t == null ? '—' : money(t); });
    var tot = $('#po-total'); if (tot) tot.textContent = money(poDraftTotal());
  });

  /* ---------------------------------------------------------------- orders (phase 5) */
  // Written only by the database actions save_order, set_order_paid and cancel_order. Saving an order commits its stock.
  var SO_CAUSE = 'Orders', SO_AFTER = ['orders', 'order_lines', 'order_line_status', 'pick_list', 'stock_by_item'];
  var CHANNELS = { wholesale: 'Wholesale', practitioner: 'Practice', distributor: 'Distributor', retail: 'Retail', direct: 'Direct', shopify: 'Shopify', amazon: 'Amazon' };
  var SAMPLES = [['seed_box', 'Practice seed box'], ['event', 'Event'], ['influencer', 'Influencer'], ['replacement', 'Replacement'], ['other', 'Other']];
  var soDraft = null;                    // the order being entered or changed, kept across redraws
  function chan(c) { return CHANNELS[c] || cap(c || ''); }
  function sampleName(k) { var s = SAMPLES.find(function (x) { return x[0] === k; }); return s ? s[1] : 'Sample'; }
  function soLines(id) { return S.order_lines.filter(function (l) { return l.order_id === id; }).sort(function (a, b) { return a.line_no - b.line_no; }); }
  function soTotal(o) { var x = shOf(o.id); return x ? Number(x.total) : soLines(o.id).reduce(function (a, l) { return a + Math.round(Number(l.qty) * Number(l.unit_price) * 100) / 100; }, Number(o.shipping_charge) || 0); }
  function soWho(o) { var c = by('customers', o.customer_id), cr = o.creator_id && by('creators', o.creator_id); return c ? c.name : cr ? cr.name + ' (creator sample)' : o.kind === 'sample' ? sampleName(o.sample_for) : o.source === 'shopify' ? 'Online order' + ((shOf(o.id) || {}).subscription ? ' · Subscription' : '') : 'Direct sale'; }
  function soShort(id) { return S.order_line_status.filter(function (s) { return s.order_id === id; }).reduce(function (a, s) { return a + Number(s.short); }, 0); }
  function soUnpaid(o) { return o.kind === 'sale' && !o.paid_on && o.status !== 'cancelled'; }
  function onTerms(t) { return /\bnet\s*\d+/i.test(t || ''); }
  function soLate(o) { return o.status === 'open' && !!o.ship_by && o.ship_by < localDate(); }
  function soPill(o) {
    var x = shOf(o.id); if (o.status === 'cancelled') return pill('Cancelled', '') + (x && x.flag ? ' ' + pill('Check it', 'warn') : '');
    if (x && shStop(x)) return pill(x.flag_kind === 'cancelled' ? 'Cancelled in Shopify' : 'Changed in Shopify', 'bad');
    if (o.status === 'packed') return boxesOf(o.id).some(function (b) { return !b.shipped_on && boxBad(b).length; }) ? pill('Don’t send', 'bad') : pill('Packed, not shipped', 'warn');
    if (o.status !== 'open') return pill(cap(o.status), 'ok');
    if (x && x.fulfillment === 'FULFILLED' && !boxesOf(o.id).length) return pill('Shipped in Shopify, lot missing', 'warn');
    var s = soShort(o.id); return (x && x.flag ? pill('Check it', 'warn') + ' ' : '') + (boxesOf(o.id).length ? pill('Part packed', 'warn') + ' ' : '') + (s ? pill('Short ' + num(s), 'bad') : pill('Ready to pack', 'ok')) + (soLate(o) ? ' ' + pill('Late', 'bad') : '');
  }
  function soItems(o) { return soLines(o.id).map(function (l) { return num(l.qty) + ' × ' + ((item(l.item_id) || {}).code || '?'); }).join(', '); }
  // Open orders in the order they get stock: paid or on terms first, then oldest. Same rule as the database.
  function soTurn(o) { return o.kind === 'sale' && (o.paid_on || onTerms(o.terms)) ? 1 : 2; }
  function openOrders() { return S.orders.filter(function (o) { return o.status === 'open'; }).sort(function (a, b) { return soTurn(a) - soTurn(b) || (a.ordered_at < b.ordered_at ? -1 : a.ordered_at > b.ordered_at ? 1 : a.seq - b.seq); }); }
  function sellable() { return S.items.filter(function (i) { return i.type === 'product' && i.status === 'active'; }).sort(function (a, b) { return a.code < b.code ? -1 : 1; }); }

  function soStart(o) {
    if (!o) return { id: newId(), isNew: true, customer: '', kind: 'sale', sampleFor: 'seed_box', lines: [], ref: '', shipBy: '', ship: '', note: '', dirty: false };
    return { id: o.id, isNew: false, customer: o.customer_id || '', kind: o.kind, sampleFor: o.sample_for || 'seed_box', ref: o.reference || '', shipBy: o.ship_by || '', ship: Number(o.shipping_charge) ? Number(o.shipping_charge).toFixed(2) : '', note: o.notes || '', dirty: false,
      lines: soLines(o.id).map(function (l) { var own = l.list_price == null || Number(l.unit_price) !== Number(l.list_price); return { item_id: l.item_id, q: trimNum(l.qty, 0), p: own && o.kind === 'sale' ? Number(l.unit_price).toFixed(2) : '', why: l.price_reason || '' }; }) };
  }
  // What the price list says for a line. An order keeps the prices it was made at until its customer changes.
  function soList(d, l) {
    var o = d.isNew ? null : by('orders', d.id), c = by('customers', d.customer);
    var was = o && (o.customer_id || '') === d.customer && o.kind === d.kind ? soLines(o.id).find(function (x) { return x.item_id === l.item_id; }) : null;
    if (was) return was.list_price == null ? null : Number(was.list_price);
    return price(l.item_id, o && (o.customer_id || '') === d.customer ? o.price_tier : c ? c.price_tier : 'direct');
  }
  function soPrice(d, l) { if (d.kind === 'sample') return 0; var p = poN(l.p); return p === null ? soList(d, l) : p; }
  function soLineSum(d, l) { var q = poN(l.q), p = soPrice(d, l); return q > 0 && p !== null && p >= 0 ? Math.round(q * p * 100) / 100 : null; }
  function soSum(d) { return d.lines.reduce(function (a, l) { return a + (soLineSum(d, l) || 0); }, d.kind === 'sample' ? 0 : Math.max(0, poN(d.ship) || 0)); }
  function soOffList(d, l) { var p = poN(l.p), s = soList(d, l); return d.kind === 'sale' && p !== null && s !== null && Math.round(p * 100) !== Math.round(s * 100); }
  // How many are free for this order: what other open orders haven't taken.
  function soFree(d, itemId) {
    var r = stockRow(itemId) || {}, o = d.isNew ? null : by('orders', d.id), own = o && o.status === 'open' ? soLines(o.id).find(function (x) { return x.item_id === itemId; }) : null;
    return Math.max(0, Number(r.fit || 0) - Number(r.committed || 0) + (own ? Number(own.qty) - Number(own.packed_qty) : 0));
  }
  function soStockText(d, l) {
    var free = soFree(d, l.item_id), q = poN(l.q) || 0;
    return q > free ? num(free) + ' free to sell, ' + num(q - free) + ' more than you have' : num(free) + ' free to sell';
  }
  function soRead(f) {
    if (!soDraft || !f) return;
    soDraft.lines.forEach(function (l, i) { ['q', 'p', 'why'].forEach(function (k) { var x = f.querySelector('[name=' + k + i + ']'); if (x) l[k] = x.value; }); });
    ['customer', 'kind', 'sampleFor', 'ref', 'shipBy', 'ship', 'note'].forEach(function (k) { var x = f.querySelector('[name=' + k + ']'); if (x) soDraft[k] = x.value; });
  }
  function soForm(d) {
    var sample = d.kind === 'sample', c = by('customers', d.customer), on = d.lines.map(function (l) { return l.item_id; });
    var custs = S.customers.filter(function (x) { return x.status === 'active' || x.id === d.customer; }).sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
    var more = sellable().filter(function (i) { return on.indexOf(i.id) < 0; });
    var h = '<form class="f" data-form="sosave|' + d.id + '" data-so>' +
      '<div class="row"><label style="flex:1">Type<select class="field" name="kind" aria-label="Type">' + opt('sale', 'Sale', !sample) + opt('sample', 'Sample or giveaway', sample) + '</select></label>' +
      (sample ? '<label style="flex:1">What it’s for<select class="field" name="sampleFor" aria-label="What it’s for">' + SAMPLES.map(function (s) { return opt(s[0], s[1], s[0] === d.sampleFor); }).join('') + '</select></label>' : '') + '</div>' +
      '<div class="row" style="align-items:flex-end"><label style="flex:1;min-width:0">Customer<select class="field" name="customer" aria-label="Customer" style="width:100%">' + opt('', sample ? 'No account' : 'Direct sale, no account', !d.customer) + custs.map(function (x) { return opt(x.id, x.name + ' · ' + chan(x.channel), x.id === d.customer); }).join('') + '</select></label>' + btn('+ New', 'socust') + '</div>' +
      (sample ? '' : '<p class="dsub" style="margin:0">' + esc(cap(c ? c.price_tier : 'direct') + ' prices' + (c && c.terms ? ' · ' + c.terms : '')) + '</p>') + '<h4>Products</h4>';
    h += d.lines.map(function (l, i) {
      var it = item(l.item_id) || {}, list = soList(d, l), t = soLineSum(d, l), over = (poN(l.q) || 0) > soFree(d, l.item_id);
      return '<div class="item" style="display:block"><div style="display:flex;gap:8px;align-items:center"><div style="flex:1;min-width:0"><b>' + esc(it.code) + '</b><span class="m">' + esc(it.name || '') + '</span></div><span data-sot="' + i + '">' + esc(t == null ? '—' : money(t)) + '</span>' +
        '<button type="button" class="btn sm" data-a="sodrop|' + i + '" aria-label="Remove ' + esc(it.code) + '">×</button></div><div class="row" style="margin-top:6px">' +
        '<input class="field qty" style="width:64px" name="q' + i + '" inputmode="numeric" aria-label="How many ' + esc(it.code) + '" value="' + esc(l.q) + '">' +
        (sample ? '<span class="muted">free</span>' : '<span class="muted">at $</span><input class="field qty" style="width:84px" name="p' + i + '" inputmode="decimal" aria-label="Price of ' + esc(it.code) + '" placeholder="' + esc(list == null ? 'price' : list.toFixed(2)) + '" value="' + esc(l.p) + '">') +
        '<span class="m" data-sos="' + i + '"' + (over ? ' style="color:var(--bad,#b42318)"' : '') + '>' + esc(soStockText(d, l)) + '</span></div>' +
        (sample ? '' : '<div data-sow="' + i + '"' + (soOffList(d, l) ? '' : ' hidden') + ' style="margin-top:6px"><input class="field" name="why' + i + '" aria-label="Why the price of ' + esc(it.code) + ' is different" placeholder="Why not ' + esc(money(list)) + '?" value="' + esc(l.why) + '"></div>') + '</div>';
    }).join('') || '<p class="dsub">No products yet.</p>';
    h += more.length ? '<div class="row"><select class="field" name="add" aria-label="Product to add" style="flex:1;min-width:0;width:0">' + more.map(function (i) { return opt(i.id, i.code + ' · ' + i.name); }).join('') + '</select>' + btn('Add product', 'soadd') + '</div>' : '';
    h += (sample ? '' : '<div class="row"><label style="flex:1">Shipping you charge<input class="field" name="ship" inputmode="decimal" aria-label="Shipping you charge" placeholder="0.00" value="' + esc(d.ship) + '"></label></div>') +
      '<p style="text-align:right;margin:8px 0"><b>Total <span id="so-total">' + esc(money(soSum(d))) + '</span></b>' + (sample ? '' : ' <span class="muted">before tax</span>') + '</p>' +
      '<div class="row"><label style="flex:1">Ship by<input class="field" type="date" name="shipBy" aria-label="Ship by" value="' + esc(d.shipBy) + '"></label><label style="flex:1">' + (sample ? 'Reference' : 'Their order number') + '<input class="field" name="ref" aria-label="Reference" value="' + esc(d.ref) + '"></label></div>' +
      lab('Note', '<textarea class="field" name="note" rows="2">' + esc(d.note) + '</textarea>');
    return h + '<div class="acts"><button class="btn primary" type="submit">' + (d.isNew ? 'Save order' : 'Save changes') + '</button>' + (d.isNew ? btn('Start over', 'soreset') : '') + '</div></form>';
  }
  async function soSave() {
    var d = soDraft, bad = ''; if (!d) return null;
    if (!d.lines.length) { toast('Add at least one product.', true); return null; }
    var ship = d.kind === 'sample' ? 0 : poN(d.ship) || 0;
    var lines = d.lines.map(function (l) {
      var q = poN(l.q), p = poN(l.p), code = (item(l.item_id) || {}).code;
      if (!(q > 0) || q !== Math.floor(q)) bad = bad || 'Enter a whole number of ' + code + '.';
      if (d.kind === 'sale') {
        if (soPrice(d, l) === null) bad = bad || 'Enter the price of ' + code + '.';
        if (p !== null && !(p >= 0)) bad = bad || 'Enter the price of ' + code + ' as a number.';
        if (soOffList(d, l) && !l.why.trim()) bad = bad || 'Say why the price of ' + code + ' is different.';
      }
      return { item_id: l.item_id, qty: q, unit_price: d.kind === 'sample' ? 0 : soPrice(d, l), price_reason: l.why.trim() || null };
    });
    if (!(ship >= 0)) bad = bad || 'Enter the shipping as a number, or leave it empty.';
    if (bad) { toast(bad, true); return null; }
    var r = await write(sb.rpc('save_order', { p_order: d.id, p_lines: lines, p_customer: d.customer || null, p_kind: d.kind, p_sample_for: d.kind === 'sample' ? d.sampleFor : null,
      p_reference: d.ref || null, p_ship_by: d.shipBy || null, p_shipping: ship, p_note: d.note || null, p_local_date: localDate() }), SO_CAUSE);
    if (!r) return null;
    soDraft = null;
    await Promise.all(SO_AFTER.map(load));
    return r;
  }
  PAGES.push({ id: 'orders', grp: 'Orders', name: 'Orders', title: 'Orders', eyebrow: 'Orders', sub: 'Every sale and sample, from any channel. Saving an order sets its stock aside, so what’s available is always what you can still sell.', view: function () {
    var open = openOrders(), short = open.filter(function (o) { return soShort(o.id) > 0; }), unpaid = S.orders.filter(soUnpaid), t = ui.tab.orders || 'open';
    var list = t === 'open' ? open : t === 'short' ? short : t === 'unpaid' ? unpaid : S.orders.filter(function (o) { return t === 'all' || o.status === t; });
    var pouches = open.reduce(function (a, o) { return a + soLines(o.id).reduce(function (b, l) { return b + Number(l.qty) - Number(l.packed_qty); }, 0); }, 0);
    return kpis([['To pack', String(open.length), open.length ? num(pouches) + (pouches === 1 ? ' pouch ordered' : ' pouches ordered') : 'No open orders'], ['Short of stock', String(short.length), short.length ? 'Not enough on the shelf' : 'All covered'],
      ['Not paid yet', String(unpaid.length), unpaid.length ? money(unpaid.reduce(function (a, o) { return a + soTotal(o); }, 0)) : 'Nothing owed']]) +
      '<div class="grid">' + shWaitingCard() + card('Orders', t === 'open' ? 'In the order they get stock: paid or on terms first, then oldest' : 'Newest first', tbl(['Order', 'Customer', 'Channel', 'Products', 'Total', 'Ship by', 'Paid', ''], list.map(function (o) {
        return [o.code, soWho(o), o.kind === 'sample' ? 'Sample' : chan(o.channel), soItems(o), money(soTotal(o)), o.ship_by || '—', R(o.kind === 'sample' || o.status === 'cancelled' && !o.paid_on ? '—' : o.paid_on ? pill('Paid', 'ok') : soDue(o) ? pill(soDue(o) < localDate() ? 'Overdue' : 'Due ' + usDate(soDue(o)), soDue(o) < localDate() ? 'bad' : '') : onTerms(o.terms) ? pill(o.terms) : pill('Not paid', 'warn')), R(soPill(o))];
      }), { empty: t === 'open' ? 'No open orders. Enter one with + New order.' : 'None.', open: function (i) { return 'order:' + list[i].id; }, dim: function (i) { return list[i].status === 'cancelled'; } }),
      { tools: btn('+ New order', 'open|order:new', 'primary') + btn('Pick and pack', 'go|packing') + tabs('orders', ['open', 'short', 'packed', 'shipped', 'unpaid', 'cancelled', 'all'], ['To pack', 'Short', 'Packed', 'Shipped', 'Not paid', 'Cancelled', 'All']) }) + sellCard() + '</div>';
  } });
  function sellCard() {
    var rows = sellable().map(function (i) { return stockRow(i.id); }).filter(Boolean);
    return card('What you can sell', 'Available = on the shelf, released and in date, less what is on open orders', tbl(['Product', 'On hand', 'On hold', 'On orders', 'Available', ''], rows.map(function (r) {
      return [r.code, num(r.on_hand), num(r.on_hold), num(r.committed || 0), num(r.available), R(Number(r.short) > 0 ? pill('Short ' + num(r.short), 'bad') : Number(r.unfit) > 0 ? pill(num(r.unfit) + ' expired', 'warn') : '')];
    }), { empty: 'No products yet.', open: function (i) { return 'stockitem:' + rows[i].item_id; } }));
  }
  // On an item's stock panel: which orders its pouches are set aside for.
  function soForItem(itemId) {
    var st = S.order_line_status.filter(function (s) { return s.item_id === itemId; }); if (!st.length) return '';
    return '<h4>On orders</h4>' + openOrders().map(function (o) {
      var s = st.find(function (x) { return x.order_id === o.id; }); if (!s) return '';
      return '<div class="item"><div><b>' + esc(o.code + ' · ' + soWho(o)) + '</b><span class="m">' + esc(num(s.to_pack) + ' to pack' + (Number(s.short) ? ', ' + num(s.short) + ' short' : '')) + '</span></div>' + btn('Open', 'open|order:' + o.id) + '</div>';
    }).join('');
  }
  // On a customer: their orders, newest first.
  function soForCustomer(id) {
    var list = S.orders.filter(function (o) { return o.customer_id === id; });
    return '<h4>Orders</h4>' + (list.length ? list.slice(0, 12).map(function (o) {
      return '<div class="item"><div><b>' + esc(o.code + ' · ' + (o.kind === 'sample' ? sampleName(o.sample_for) : money(soTotal(o)))) + '</b><span class="m">' + esc(when(o.ordered_at) + ' · ' + soItems(o)) + '</span></div><span class="row">' + soPill(o) + btn('Open', 'open|order:' + o.id) + '</span></div>';
    }).join('') + (list.length > 12 ? '<p class="note">and ' + (list.length - 12) + ' more on Orders</p>' : '') : '<p class="dsub">No orders yet.</p>');
  }
  function homeOrdersCard() {
    var list = openOrders().sort(function (a, b) { return (soShort(b.id) > 0) - (soShort(a.id) > 0); }).concat(S.orders.filter(function (o) { return o.status === 'packed'; }));
    return card('Orders to pack', 'Short ones first, then ready ones, then boxes waiting to ship', list.length ? homeFeed(list, 8, function (o) { return [o.ship_by || when(o.ordered_at), o.code + ' · ' + soWho(o) + ' · ' + soItems(o), soPill(o) + btn('Open', 'open|order:' + o.id), 'order:' + o.code]; }, 'Orders') : '<div class="empty">No open orders.</div>', { half: 1, tools: btn('Pick and pack', 'go|packing') + btn('Orders', 'go|orders') });
  }
  D.order = function (id) {
    if (id === 'new') {
      if (!soDraft || !soDraft.isNew) soDraft = soStart(null);
      return head('New order', '', 'For wholesale, practices, direct sales and samples. Online orders come in from Shopify on their own.') + (sellable().length ? soForm(soDraft) : '<p class="dsub">Add a product first, under Catalog → Items.</p>');
    }
    var o = by('orders', id); if (!o) return head('Order', '', 'Not found.');
    var sx = shOf(o.id);
    var facts = [o.kind === 'sample' ? 'Sample: ' + sampleName(o.sample_for).toLowerCase() : chan(o.channel), (sx ? 'placed ' : 'entered ') + when(o.ordered_at), sx ? sx.shipping_method : '', sx && sx.test ? 'test order' : '', o.reference ? 'their order ' + o.reference : ''].filter(Boolean).join(' · ');
    var h = head(o.code + ' · ' + soWho(o), soPill(o), facts);
    if (o.status !== 'open' || o.source !== 'app' || boxesOf(o.id).length) return h + shOrder(o) + soRest(o) + soBoxes(o) + soMargin(o) + soFixed(o) + (o.status === 'cancelled' || o.source !== 'app' ? '' : soPaid(o)) + soCancelPacked(o) + soUnsentRefund(o) + soReturns(o) + soComplaints(o) + soHistory(o);
    if (!soDraft || soDraft.id !== o.id || !soDraft.dirty) soDraft = soStart(o);
    var s = soShort(o.id);
    if (s) h += '<p class="dsub"><b>' + esc(num(s) + (s === 1 ? ' pouch short.' : ' pouches short.')) + '</b> ' + esc(soTurn(o) === 1 ? 'This order gets the next ones released, after older paid orders.' : 'Paid orders and orders on terms get stock first.') + '</p>';
    if (soReady(o.id) && !soDraft.dirty) h += '<div class="acts">' + btn('Pack this order', 'open|pack:' + o.id, 'primary') + '</div>';
    if (soDraft.dirty) h += '<div class="item"><div><b>Changes not saved yet</b></div>' + btn('Discard them', 'sodiscard') + '</div>';
    return h + soForm(soDraft) + soPaid(o) + '<h4>Cancel</h4><p class="dsub">The stock goes back to available. ' + (o.paid_on ? 'It’s marked paid, so refund it yourself.' : 'Tell the customer yourself.') + '</p><form class="f" data-form="socancel|' + o.id + '">' + lab('Why', '<input class="field" name="why" placeholder="e.g. Changed their mind">') + '<div class="acts"><button class="btn danger" type="submit">Cancel this order</button></div></form>' + soHistory(o);
  };
  function soPaid(o) {
    if (o.kind === 'sample') return '';
    if (o.paid_on) return '<h4>Paid</h4><div class="item"><div><b>' + esc(money(soTotal(o)) + ' on ' + usDate(o.paid_on)) + '</b><span class="m">' + esc(o.paid_note || '') + '</span></div>' + btn('Not paid', 'sounpaid|' + o.id) + '</div>';
    return '<h4>Payment</h4><p class="dsub">' + esc(soDue(o) ? o.terms + ': due ' + usDate(soDue(o)) + (soDue(o) < localDate() ? ', which has passed.' : '.') : onTerms(o.terms) ? 'On terms: ' + o.terms + '.' + (o.status === 'open' ? ' It gets stock ahead of unpaid orders.' : '') : 'Not paid yet.' + (o.status === 'open' ? ' Paid orders get stock first.' : '')) + ' This only records a payment you already have.</p><form class="f" data-form="sopaid|' + o.id + '"><div class="row"><label style="flex:1">Paid on<input class="field" type="date" name="on" aria-label="Paid on" value="' + esc(localDate()) + '"></label><label style="flex:1">How<input class="field" name="how" aria-label="How" placeholder="e.g. Check 1042"></label></div><div class="acts"><button class="btn" type="submit">Mark paid</button></div></form>';
  }
  function soFixed(o) {
    return (o.status === 'cancelled' ? '<p class="dsub"><b>Cancelled</b>' + esc((o.cancelled_at ? ' ' + when(o.cancelled_at) : '') + (o.cancelled_by_email ? ' by ' + o.cancelled_by_email : '') + ': ' + o.cancel_reason) + '</p>' : '') + '<h4>Products</h4>' + soLines(o.id).map(function (l) {
      var i = item(l.item_id) || {}; return '<div class="item"><div><b>' + esc(i.code + ' · ' + (i.name || '')) + '</b><span class="m">' + esc(num(l.qty) + ' at ' + money(l.unit_price) + (l.price_reason ? ' · ' + l.price_reason : '')) + '</span></div><span>' + esc(money(Number(l.qty) * Number(l.unit_price))) + '</span></div>';
    }).join('') + '<p style="text-align:right;margin:8px 0"><b>Total ' + esc(money(soTotal(o))) + '</b>' + (shOf(o.id) ? ' <span class="muted">in Shopify, with shipping and tax</span>' : Number(o.shipping_charge) ? ' <span class="muted">with ' + esc(money(o.shipping_charge)) + ' shipping</span>' : '') + '</p>' +
      (o.rest_cancelled_at ? '<p class="dsub"><b>The rest was cancelled</b> ' + esc(when(o.rest_cancelled_at) + ': ' + o.rest_reason + '. It was worth ' + money(o.rest_value) + (o.paid_on ? ', to refund if you haven’t.' : '.')) + '</p>' : '') +
      (o.paid_on && o.status === 'cancelled' ? '<p class="dsub">' + esc('Paid ' + usDate(o.paid_on) + (o.paid_note ? ' · ' + o.paid_note : '') + (o.status === 'cancelled' ? '. Make sure it was refunded.' : '')) + '</p>' : '') + (o.notes ? '<p class="dsub">' + esc(o.notes) + '</p>' : '');
  }
  function soHistory(o) {
    var ids = soLines(o.id).map(function (l) { return l.id; });
    var ev = S.events.filter(function (e) { return e.table_name === 'orders' && e.record_id === o.id || e.table_name === 'shipments' && (e.after || {}).order_id === o.id || e.table_name === 'order_lines' && (ids.indexOf(e.record_id) >= 0 || (e.before || {}).order_id === o.id); }).slice(0, 12);
    return '<h4>History</h4>' + (ev.length ? ev.map(function (e) { return '<div class="item"><div><b>' + esc(eventText(e)) + '</b><span class="m">' + esc(when(e.at) + ' · ' + whoDid(e)) + '</span></div></div>'; }).join('') : '<p class="dsub">No changes yet.</p>');
  }
  Object.assign(A, {
    soadd: function () {
      var f = $('form[data-so]'); soRead(f); if (!soDraft || !f) return;
      var id = val(f, 'add'); if (!id) return;
      soDraft.lines.push({ item_id: id, q: '1', p: '', why: '' }); soDraft.dirty = true; render();
    },
    sodrop: function (i) { soRead($('form[data-so]')); if (!soDraft) return; soDraft.lines.splice(Number(i), 1); soDraft.dirty = true; render(); },
    sodiscard: function () { soDraft = null; render(); },
    soreset: function () { if (soDraft && soDraft.dirty && !confirm('Clear this order and start over?')) return; soDraft = soStart(null); render(); },
    // A new customer in the middle of an order: the order waits, and picks the customer up once they're saved.
    socust: function () { soRead($('form[data-so]')); if (!soDraft) return; soDraft.waiting = true; soDraft.dirty = true; A.new('customer', ''); },
    soagain: function () { ui.drawer = 'order:' + (soDraft && !soDraft.isNew ? soDraft.id : 'new'); if (soDraft) soDraft.waiting = false; render(); },
    socustorder: function (id) {
      if (soDraft && soDraft.isNew && soDraft.lines.length && !confirm('You have an unsaved new order. Clear it and start one for this customer?')) { ui.drawer = 'order:new'; return render(); }
      soDraft = soStart(null); soDraft.customer = id; ui.drawer = 'order:new'; render();
    },
    sounpaid: async function (id) {
      var o = by('orders', id); if (!o || !confirm('Mark ' + o.code + ' as not paid?')) return;
      if (await write(sb.rpc('set_order_paid', { p_order: id, p_paid_on: null, p_note: null }), SO_CAUSE, SO_AFTER)) toast(o.code + ' is marked not paid.');
    }
  });
  Object.assign(SUBMIT, {
    sosave: async function (el) {
      soRead(el); var isNew = soDraft && soDraft.isNew, r = await soSave(); if (!r) return;
      ui.drawer = 'order:' + r.order_id;
      toast(r.code + (isNew ? ' saved. ' : ' updated. ') + (Number(r.short) ? num(r.short) + ' short of stock.' : 'Its stock is set aside.'));
    },
    sopaid: async function (el, id) {
      var on = val(el, 'on'); if (!on) return toast('Enter the day it was paid.', true);
      var r = await write(sb.rpc('set_order_paid', { p_order: id, p_paid_on: on, p_note: val(el, 'how') || null }), SO_CAUSE, SO_AFTER); if (r) toast(r.code + ' is marked paid.');
    },
    socancel: async function (el, id) {
      var why = val(el, 'why'); if (!why) return toast('Say why it is cancelled.', true);
      var r = await write(sb.rpc('cancel_order', { p_order: id, p_reason: why }), SO_CAUSE, SO_AFTER); if (!r) return;
      soDraft = null; toast(r.code + ' cancelled.' + (r.was_paid ? ' It was paid, so refund the customer.' : ' Its stock is available again.'));
    }
  });
  document.addEventListener('input', function (e) {
    var f = e.target.form; if (!f || !f.hasAttribute('data-so') || !soDraft || e.target.name === 'add' || e.target.tagName === 'SELECT') return;
    soRead(f); soDraft.dirty = true;
    soDraft.lines.forEach(function (l, i) {
      var t = soLineSum(soDraft, l), x = f.querySelector('[data-sot="' + i + '"]'), s = f.querySelector('[data-sos="' + i + '"]'), w = f.querySelector('[data-sow="' + i + '"]');
      if (x) x.textContent = t == null ? '—' : money(t);
      if (s) { s.textContent = soStockText(soDraft, l); s.style.color = (poN(l.q) || 0) > soFree(soDraft, l.item_id) ? 'var(--bad,#b42318)' : ''; }
      if (w) w.hidden = !soOffList(soDraft, l);
    });
    var tot = $('#so-total'); if (tot) tot.textContent = money(soSum(soDraft));
  });
  // A different customer or type means different prices, so prices typed for the old one are dropped.
  document.addEventListener('change', function (e) {
    var f = e.target.form; if (!f || !f.hasAttribute('data-so') || !soDraft || e.target.tagName !== 'SELECT' || e.target.name === 'add') return;
    var name = e.target.name; soRead(f); soDraft.dirty = true;
    if (name === 'customer' || name === 'kind') soDraft.lines.forEach(function (l) { l.p = ''; l.why = ''; });
    e.target.blur(); render();
  });

  /* ---------------------------------------------------------------- pick, pack and ship (phase 5, step 2) */
  // Written only by the database actions pack_order, ship_box, unpack_box and cancel_order_rest.
  var PK_AFTER = SO_AFTER.concat(['shopify_orders', 'shipments', 'shipment_lines', 'shipment_supplies', 'pick_list', 'stock_on_hand', 'stock_actions', 'box_costs', 'order_margin']);
  var CARRIERS = ['USPS', 'UPS', 'FedEx', 'DHL', 'Hand delivered', 'Other'];
  var TRACK = { USPS: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=', UPS: 'https://www.ups.com/track?tracknum=', FedEx: 'https://www.fedex.com/fedextrack/?trknbr=', DHL: 'https://www.dhl.com/us-en/home/tracking.html?tracking-id=' };
  var pkDraft = null;                    // the box being packed: {order, action, rows: [{item_id, lot_id, loc, q, ok}], note, dirty}
  var pickOff = {};                      // orders taken off the pick list on this device
  function boxesOf(orderId) { return S.shipments.filter(function (b) { return b.order_id === orderId && !b.undone_at; }).sort(function (a, b) { return a.box_no - b.box_no; }); }
  function boxLines(id) { return S.shipment_lines.filter(function (l) { return l.shipment_id === id; }); }
  function boxesToShip() { return S.shipments.filter(function (b) { return !b.undone_at && !b.shipped_on; }).sort(function (a, b) { return a.packed_at < b.packed_at ? -1 : 1; }); }
  function boxText(b) { return boxLines(b.id).map(function (l) { return num(l.qty) + ' × ' + ((item(l.item_id) || {}).code || '?') + (l.lot_id ? ' (' + ((lot(l.lot_id) || {}).code || '?') + ')' : ''); }).join(', '); }
  function boxBad(b) { return boxLines(b.id).map(function (l) { return l.lot_id ? lot(l.lot_id) : null; }).filter(function (l) { return l && l.status !== 'available'; }).map(function (l) { return l.code; }).filter(function (c, i, a) { return a.indexOf(c) === i; }); }
  function trackLink(b) { return TRACK[b.carrier] && b.tracking ? '<a href="' + esc(TRACK[b.carrier] + encodeURIComponent(b.tracking)) + '" target="_blank" rel="noopener">' + esc(b.tracking) + '</a>' : esc(b.tracking || ''); }
  function soReady(id) { return S.pick_list.filter(function (p) { return p.order_id === id; }).reduce(function (a, p) { return a + Number(p.qty); }, 0); }
  // When an order on "Net 30" is due: 30 days after its last box left.
  function soDue(o) {
    var n = /\bnet\s*(\d+)/i.exec(o.terms || ''), last = boxesOf(o.id).map(function (b) { return b.shipped_on; }).filter(Boolean).sort().pop();
    return n && last && soUnpaid(o) && o.status === 'shipped' ? addDays(last, Number(n[1])) : null;
  }
  // Every bin and lot of a product that can be packed, earliest best-by first.
  function pkFit(itemId) {
    var today = localDate();
    return linesOfItem(itemId).filter(function (s) { var l = s.lot_id ? lot(s.lot_id) : null; return !s.lot_id || l && l.status === 'available' && (!l.expires_on || l.expires_on >= today); })
      .sort(function (a, b) { var x = lot(a.lot_id) || {}, y = lot(b.lot_id) || {}, k = (x.expires_on || '9') + (x.created_at || ''), m = (y.expires_on || '9') + (y.created_at || ''); return k < m ? -1 : k > m ? 1 : 0; });
  }
  function pkKey(r) { return (r.lot_id || '') + '~' + (r.loc || r.location_id); }
  function pkNeed(orderId, itemId) { var l = soLines(orderId).find(function (x) { return x.item_id === itemId; }); return l ? Number(l.qty) - Number(l.packed_qty) : 0; }
  function pkStart(o) {
    return { order: o.id, action: newId(), note: '', dirty: false, sup: {}, rows: S.pick_list.filter(function (p) { return p.order_id === o.id; }).sort(function (a, b) { return (a.expires_on || '9') < (b.expires_on || '9') ? -1 : 1; })
      .map(function (p) { return { item_id: p.item_id, lot_id: p.lot_id, loc: p.location_id, q: trimNum(p.qty, 0), ok: false }; }) };
  }
  function pkSum(itemId, okOnly) { return pkDraft.rows.reduce(function (a, r) { return a + (r.item_id === itemId && (r.ok || !okOnly) ? poN(r.q) || 0 : 0); }, 0); }
  function pkWhere(r) { var l = r.lot_id ? lot(r.lot_id) || {} : null; return (l ? 'Lot ' + l.code + (l.expires_on ? ' · best by ' + usDate(l.expires_on) : '') + ' · ' : '') + ((loc(r.loc || r.location_id) || {}).code || '?'); }
  function pkRead() {
    var f = $('form[data-pk]'); if (!f || !pkDraft) return;
    pkDraft.rows.forEach(function (r, i) { var q = f.querySelector('[name=q' + i + ']'), w = f.querySelector('[name=w' + i + ']'); if (q) r.q = q.value; if (w && w.value) { var p = w.value.split('~'); r.lot_id = p[0] || null; r.loc = p[1]; } });
    var n = f.querySelector('[name=note]'); if (n) pkDraft.note = n.value;
    Array.prototype.forEach.call(f.querySelectorAll('[name^="sup_"]'), function (x) { pkDraft.sup[x.name.slice(4)] = x.value; });
  }
  // What is wrong with a row, or '' when it can be ticked.
  function pkCheck(i) {
    var r = pkDraft.rows[i], it = item(r.item_id) || {}, q = poN(r.q), s = pkFit(r.item_id).find(function (x) { return pkKey(x) === pkKey(r); });
    if (!(q > 0) || q !== Math.floor(q)) return 'Enter a whole number of ' + it.code + '.';
    if (!s) return 'That lot isn’t there any more. Choose another.';
    var same = pkDraft.rows.reduce(function (a, x, n) { return a + (n !== i && x.item_id === r.item_id && x.ok && pkKey(x) === pkKey(r) ? poN(x.q) || 0 : 0); }, 0);
    if (q + same > Number(s.qty)) return 'There are only ' + num(s.qty) + ' of them in ' + ((loc(r.loc) || {}).code || 'that bin') + '.';
    if (q + pkSum(r.item_id, true) - (r.ok ? q : 0) > pkNeed(pkDraft.order, r.item_id)) return 'The order only needs ' + num(pkNeed(pkDraft.order, r.item_id)) + ' ' + it.code + '.';
    return '';
  }
  // A scanned lot: tick its row, or swap it in for the suggested one.
  function pkTake(lotId) {
    pkRead();
    var l = lot(lotId) || {}, it = item(l.item_id) || {}, o = by('orders', pkDraft.order) || {}, need = pkNeed(pkDraft.order, l.item_id), got = pkSum(l.item_id, true);
    if (!need) return toast('Wrong product: ' + it.code + ' isn’t on ' + o.code + '.', true);
    if (l.status === 'hold') return toast('Lot ' + l.code + ' is on hold. Don’t pack it.', true);
    if (l.status === 'rejected') return toast('Lot ' + l.code + ' was rejected. Don’t pack it.', true);
    if (l.expires_on && l.expires_on < localDate()) return toast('Lot ' + l.code + ' is past its best-by. Don’t pack it.', true);
    if (got >= need) return toast('All the ' + it.code + ' is already picked.');
    var rows = pkDraft.rows, i = rows.findIndex(function (r) { return !r.ok && r.lot_id === lotId; });
    if (i < 0) {
      var s = pkFit(l.item_id).find(function (x) { return x.lot_id === lotId; }); if (!s) return toast('Lot ' + l.code + ' has none in stock.', true);
      i = rows.findIndex(function (r) { return !r.ok && r.item_id === l.item_id; });
      var want = i < 0 ? need - got : poN(rows[i].q) || 1, q = Math.min(want, Math.floor(Number(s.qty))), row = { item_id: l.item_id, lot_id: lotId, loc: s.location_id, q: String(q), ok: false };
      if (i < 0) { rows.push(row); i = rows.length - 1; } else if (q < want) { rows[i].q = String(want - q); rows.splice(i, 0, row); } else rows[i] = row;
    }
    var bad = pkCheck(i); pkDraft.dirty = true;
    if (bad) toast(bad, true); else { rows[i].ok = true; toast('Got it: ' + rows[i].q + ' × ' + it.code + ' from lot ' + l.code + '.'); }
    render(); return !bad;
  }
  function pkLeft() { return soLines(pkDraft.order).filter(function (l) { return Number(l.qty) > Number(l.packed_qty); }).map(function (l) {
    var st = S.order_line_status.find(function (s) { return s.order_line_id === l.id; }) || { short: 0, ready: 0 }, need = Number(l.qty) - Number(l.packed_qty);
    return { l: l, need: need, got: pkSum(l.item_id, true), short: Number(st.short), ready: Number(st.ready) }; }); }
  // What goes in every box besides the products (Orders → Shipping), and what the pack drawer shows of it.
  function bsActive() { return S.box_supplies.filter(function (b) { return b.status === 'active'; }).sort(function (a, b) { return ((item(a.item_id) || {}).code || '') < ((item(b.item_id) || {}).code || '') ? -1 : 1; }); }
  function inStock(itemId) { return linesOfItem(itemId).filter(function (s) { var l = s.lot_id ? lot(s.lot_id) : null; return !l || l.status === 'available'; }).reduce(function (a, s) { return a + Number(s.qty); }, 0); }
  function pkSupplies() {
    var list = bsActive();
    if (!list.length) return '<h4>Also in the box</h4><p class="dsub">Nothing else is taken out of stock. To count the mailer, add it under Orders → Shipping → What goes in every box.</p>';
    return '<h4>Also in the box</h4>' + list.map(function (b) {
      var it = item(b.item_id) || {}, q = pkDraft.sup[b.item_id] != null ? pkDraft.sup[b.item_id] : trimNum(b.qty, 0), have = inStock(b.item_id), short = (poN(q) || 0) > have;
      return '<div class="row" style="margin-top:6px"><input class="field qty" style="width:56px" name="sup_' + esc(b.item_id) + '" inputmode="numeric" aria-label="How many ' + esc(it.code) + '" value="' + esc(q) + '"><span style="flex:1;min-width:0"><b>' + esc(it.code) + '</b> ' + esc(it.name || '') + '</span><span class="m"' + (short ? ' style="color:var(--bad,#b42318)"' : '') + '>' + esc(num(have) + ' in stock') + '</span></div>';
    }).join('') + '<p class="dsub">Taken out of stock with the pouches, as shipping cost. Enter 0 to leave one out of this box.</p>';
  }
  D.pack = function (id) {
    var o = by('orders', id); if (!o) return head('Pack', '', 'Order not found.');
    if (o.status !== 'open') return head('Pack ' + o.code, soPill(o), soWho(o)) + '<p class="dsub">This order is ' + esc(o.status) + '.</p><div class="acts">' + btn('Open the order', 'open|order:' + id, 'primary') + '</div>';
    var stop = shStop(shOf(id)); if (stop) return head('Pack ' + o.code, soPill(o), soWho(o)) + '<p class="dsub"><b>Don’t pack this yet.</b> ' + esc(stop) + '</p><div class="acts">' + btn('Open the order', 'open|order:' + id, 'primary') + '</div>';
    if (!pkDraft || pkDraft.order !== id || !pkDraft.dirty) pkDraft = pkStart(o);
    var L = pkLeft(), can = window.PowcheeScan && PowcheeScan.available(), all = L.every(function (x) { return x.got >= x.need; }), some = L.some(function (x) { return x.got > 0; });
    var fine = some && L.every(function (x) { return x.need - x.got <= x.short; }) && pkDraft.rows.every(function (r) { return r.ok; });
    var h = head('Pack ' + o.code, boxesOf(id).length ? pill('Box ' + (Math.max.apply(null, S.shipments.filter(function (b) { return b.order_id === id; }).map(function (b) { return b.box_no; })) + 1)) : '', soWho(o) + (o.ship_by ? ' · ship by ' + usDate(o.ship_by) : '')) + (o.notes ? '<p class="dsub"><b>Note:</b> ' + esc(o.notes) + '</p>' : '') +
      (can ? '<div class="acts">' + btn('Scan a lot', 'pkscan', 'primary') + '</div>' : '') + '<p class="dsub">' + (can ? 'Scan each lot’s label, or press Got it' : 'Press Got it') + ' as it goes in the box.</p><form class="f" data-form="pkpack|' + id + '" data-pk>';
    h += L.map(function (x) {
      var it = item(x.l.item_id) || {}, fit = pkFit(it.id), rows = '';
      pkDraft.rows.forEach(function (r, i) {
        if (r.item_id !== it.id) return;
        rows += r.ok ? '<div class="row" style="margin-top:6px"><span style="flex:1;min-width:0">✓ <b>' + esc(r.q) + '</b> · ' + esc(pkWhere(r)) + '</span>' + btn('Change', 'pkundo|' + i) + '</div>'
          : '<div style="margin-top:8px"><b>' + esc((loc(r.loc) || {}).code || '?') + '</b> · ' + esc(pkWhere(r).replace(/ · [^·]*$/, '')) + '</div><div class="row" style="margin-top:4px"><input class="field qty" style="width:56px" name="q' + i + '" inputmode="numeric" aria-label="How many ' + esc(it.code) + '" value="' + esc(r.q) + '"><select class="field" name="w' + i + '" aria-label="Lot and bin of ' + esc(it.code) + '" style="flex:1;min-width:0;width:0">' +
            fit.map(function (s) { return opt(pkKey(s), pkWhere(s) + ' · ' + num(s.qty) + ' there', pkKey(s) === pkKey(r)); }).join('') + '</select>' + btn('Got it', 'pkok|' + i, 'primary') + '</div>';
      });
      var listed = pkSum(it.id), here = fit.reduce(function (a, s) { return a + Number(s.qty); }, 0), gone = Math.max(0, x.need - here);
      return '<div class="item" style="display:block"><div style="display:flex;gap:8px"><div style="flex:1;min-width:0"><b>' + esc(it.code) + '</b><span class="m">' + esc(it.name || '') + '</span></div><span>' + (x.got >= x.need ? pill('All ' + num(x.need), 'ok') : esc(num(x.got) + ' of ' + num(x.need))) + '</span></div>' + rows +
        (!fit.length ? '<p class="dsub">None in stock that can be packed.</p>' : listed < x.need && here > listed ? '<div class="acts">' + btn('Add a lot', 'pkadd|' + it.id) + '</div>' : '') +
        (gone && fit.length ? '<p class="dsub">' + esc(num(gone) + ' short. Pack what there is; the rest can go in a second box.') + '</p>' : '') +
        (fit.length && x.need - gone > x.ready ? '<p class="dsub"><b>' + esc((x.ready ? num(x.need - gone - x.ready) + ' of these are' : 'These are') + ' promised to orders ahead of this one.') + '</b> Packing them here leaves those orders short.</p>' : '') + '</div>';
    }).join('');
    h += pkSupplies() + lab('Note', '<input class="field" name="note" value="' + esc(pkDraft.note) + '">');
    return h + '<div class="acts"><button class="btn primary" type="submit"' + (fine ? '' : ' disabled') + '>' + (!all && fine ? 'Pack what there is' : 'Mark packed') + '</button>' + btn('Back to the order', 'open|order:' + id) + (pkDraft.dirty ? btn('Start over', 'pkreset') : '') + '</div>' +
      '<p class="dsub">The stock leaves the shelf when you press this.</p></form>';
  };
  // A box's supplies, and its label cost with where the number came from.
  function boxSupText(b) {
    var sp = S.shipment_supplies.filter(function (x) { return x.shipment_id === b.id; }), by_ = {};
    sp.forEach(function (x) { by_[x.item_id] = (by_[x.item_id] || 0) + Number(x.qty); });
    var t = Object.keys(by_).map(function (k) { return num(by_[k]) + ' × ' + ((item(k) || {}).code || '?'); }).join(', ');
    return t ? '<p class="dsub">Also in the box: ' + esc(t) + '</p>' : '';
  }
  function boxCost(b) { return S.box_costs.find(function (x) { return x.shipment_id === b.id; }) || null; }
  function boxLabelText(b) {
    var c = boxCost(b); if (!c || !c.label_source) return '';
    return c.label_source === 'shippo' ? 'label ' + money(c.label_cost) + ' (Shippo)' : c.label_source === 'typed' ? 'label ' + money(c.label_cost) :
      c.label_source === 'usual' ? 'label about ' + money(c.label_cost) + ' (your usual ' + b.carrier + ' cost)' : 'label cost not entered';
  }
  function boxRealLabel(b) { return lbFor('box_id', b.id).some(function (l) { return lbLive(l) && !l.test; }); }
  function boxCostField(b) {
    if (boxRealLabel(b)) return '';
    var usual = S.carrier_costs.filter(function (c) { return c.usual_cost != null; }).map(function (c) { return c.carrier + ' ' + money(c.usual_cost); }).join(', ');
    return lab('What the label cost (optional)', '<input class="field" name="cost" inputmode="decimal" placeholder="' + esc(usual ? 'Empty: your usual cost (' + usual + ')' : 'e.g. 5.40') + '" value="' + esc(b.label_cost != null ? trimNum(b.label_cost, 2) : '') + '">');
  }
  // The boxes of an order: what went in, and how it was sent.
  function soBoxes(o) {
    return boxesOf(o.id).map(function (b) {
      var bad = !b.shipped_on ? boxBad(b) : [], edit = ui.shipEdit === b.id || !b.shipped_on;
      return '<h4>' + (boxesOf(o.id).length > 1 || b.box_no > 1 ? 'Box ' + b.box_no : 'The box') + '</h4><p class="dsub">Packed ' + esc(when(b.packed_at) + (b.packed_by_email ? ' by ' + b.packed_by_email : '')) + '</p>' +
        boxLines(b.id).map(function (l) { var i = item(l.item_id) || {}, lt = l.lot_id ? lot(l.lot_id) : null; return '<div class="item"><div><b>' + esc(num(l.qty) + ' × ' + i.code) + '</b><span class="m">' + esc((lt ? 'lot ' + lt.code + (lt.expires_on ? ' · best by ' + usDate(lt.expires_on) : '') + ' · ' : '') + 'from ' + ((loc(l.location_id) || {}).code || '?')) + '</span></div><span class="row">' + (lt && lt.status !== 'available' ? lotPill(lt) : '') + (lt ? btn('Lot', 'open|lot:' + lt.id) : '') + '</span></div>'; }).join('') +
        boxSupText(b) + (bad.length ? '<p class="dsub"><b>Don’t send this box.</b> Lot ' + esc(bad.join(', ')) + ' can’t be used any more. Unpack it and pack another lot.</p>' : '') +
        (b.shipped_on ? '<div class="item"><div><b>' + esc('Shipped ' + usDate(b.shipped_on) + ' · ' + b.carrier) + '</b><span class="m">' + (b.tracking ? trackLink(b) : 'No tracking number') + esc(' · ' + boxLabelText(b)) + '</span></div>' + (edit ? '' : btn('Change', 'shipedit|' + b.id)) + '</div>' : '') +
        (edit ? '<form class="f" data-form="pkship|' + b.id + '"><div class="row"><label style="flex:1">Sent with<select class="field" name="carrier" aria-label="Sent with">' + CARRIERS.map(function (c) { return opt(c, c, c === (b.carrier || 'USPS')); }).join('') + '</select></label><label style="flex:1">Shipped on<input class="field" type="date" name="on" aria-label="Shipped on" value="' + esc(b.shipped_on || localDate()) + '"></label></div>' +
          lab('Tracking number', '<input class="field" name="tracking" autocapitalize="characters" autocomplete="off" value="' + esc(b.tracking || '') + '">') + boxCostField(b) + '<div class="acts"><button class="btn primary" type="submit">' + (b.shipped_on ? 'Save' : 'Mark shipped') + '</button>' + (b.shipped_on ? btn('It hasn’t shipped', 'shipundo|' + b.id) + btn('Cancel', 'shipedit|') : '') + '</div></form>' : '') +
        lbBoxPart(o, b) +
        (b.shipped_on || o.rest_cancelled_at ? '' : '<form class="f" data-form="pkunpack|' + b.id + '">' + lab('Packed by mistake? Say why, and the stock goes back', '<input class="field" name="why" placeholder="e.g. Wrong lot">') + '<div class="acts"><button class="btn" type="submit">Unpack</button></div></form>');
    }).join('');
  }
  function soRest(o) {
    var st = S.order_line_status.filter(function (s) { return s.order_id === o.id; }); if (o.status !== 'open' || !st.length) return '';
    return '<h4>Still to send</h4>' + st.map(function (s) { var i = item(s.item_id) || {}; return '<div class="item"><div><b>' + esc(num(s.to_pack) + ' × ' + i.code) + '</b><span class="m">' + esc(Number(s.ready) ? num(s.ready) + ' ready to pack' + (Number(s.short) ? ', ' + num(s.short) + ' short' : '') : 'None in stock yet') + '</span></div></div>'; }).join('') +
      '<div class="acts">' + btn(boxesOf(o.id).length ? 'Pack the rest' : 'Pack this order', 'open|pack:' + o.id, 'primary', !soReady(o.id) || !!shStop(shOf(o.id))) + '</div>' + (o.source !== 'app' ? '' : '<form class="f" data-form="sorest|' + o.id + '">' + lab('Not sending the rest? Say why', '<input class="field" name="why" placeholder="e.g. Customer took what we had">') + '<div class="acts"><button class="btn danger" type="submit">Cancel the rest</button></div></form>');
  }
  PAGES.push({ id: 'packing', grp: 'Orders', name: 'Pick and pack', title: 'Pick and pack', eyebrow: 'Orders', sub: 'What to take from which bin, then pack each order by its lot. Packing takes the stock off the shelf and remembers which lot each order got.', view: function () {
    var open = openOrders(), ready = open.filter(function (o) { return soReady(o.id) > 0; }), on = ready.filter(function (o) { return !pickOff[o.id]; }), wait = boxesToShip(), week = addDays(localDate(), -7);
    var sent = S.shipments.filter(function (b) { return b.shipped_on; }).sort(function (a, b) { return a.shipped_on + a.packed_at < b.shipped_on + b.packed_at ? 1 : -1; });
    var acc = {}; S.pick_list.forEach(function (p) { if (!on.some(function (o) { return o.id === p.order_id; })) return; var k = p.location_id + '~' + p.item_id + '~' + (p.lot_id || ''), x = acc[k] || (acc[k] = { p: p, q: 0, orders: [] }); x.q += Number(p.qty); x.orders.push((by('orders', p.order_id) || {}).code); });
    var picks = Object.keys(acc).map(function (k) { return acc[k]; }).sort(function (a, b) { var x = (loc(a.p.location_id) || {}).code + (item(a.p.item_id) || {}).code + (a.p.expires_on || '9'), y = (loc(b.p.location_id) || {}).code + (item(b.p.item_id) || {}).code + (b.p.expires_on || '9'); return x < y ? -1 : 1; });
    return kpis([['Ready to pack', String(ready.length), ready.length < open.length ? (open.length - ready.length) + ' waiting for stock' : open.length ? 'All open orders' : 'No open orders'], ['Packed, not shipped', String(wait.length), wait.length ? 'Waiting to go out' : 'Nothing waiting'], ['Shipped', String(sent.filter(function (b) { return b.shipped_on > week; }).length), 'In the last 7 days']]) +
      '<div class="grid">' + card('Pick list', on.length ? 'For ' + on.length + (on.length === 1 ? ' order' : ' orders') + '. Earliest best-by first.' : 'What to take from each bin', tbl(['Bin', 'Take', 'Product', 'Lot', 'Best by', 'For'], picks.map(function (x) {
        return [(loc(x.p.location_id) || {}).code || '?', num(x.q), (item(x.p.item_id) || {}).code || '?', x.p.lot_id ? (lot(x.p.lot_id) || {}).code || '?' : '—', x.p.expires_on ? usDate(x.p.expires_on) : '—', x.orders.filter(function (c, i, a) { return a.indexOf(c) === i; }).join(', ')];
      }), { empty: ready.length ? 'Every order is off the list.' : 'Nothing to pick. Orders show up here when there is stock for them.' })) +
      card('Orders to pack', 'In the order they get stock', tbl(['Order', 'Customer', 'Products', 'Ship by', '', ''], ready.map(function (o) {
        return [o.code, soWho(o), S.order_line_status.filter(function (s) { return s.order_id === o.id; }).map(function (s) { return num(s.to_pack) + ' × ' + (item(s.item_id) || {}).code; }).join(', '), o.ship_by ? usDate(o.ship_by) : '—', R(soPill(o)), R('<span class="row">' + btn(pickOff[o.id] ? 'Add to list' : 'Skip for now', 'picktoggle|' + o.id) + btn('Pack', 'open|pack:' + o.id, 'primary') + '</span>')];
      }), { empty: 'No orders ready to pack.', open: function (i) { return 'pack:' + ready[i].id; }, dim: function (i) { return !!pickOff[ready[i].id]; } })) +
      card('Packed, not shipped', 'Add the tracking number when the box goes out', tbl(['Order', 'Customer', 'In the box', 'Packed', ''], wait.map(function (b) {
        var o = by('orders', b.order_id) || {}; return [o.code || '?', o.id ? soWho(o) : '?', boxText(b), when(b.packed_at), R(boxBad(b).length || shStop(shOf(b.order_id)) ? pill('Don’t send', 'bad') : btn('Ship', 'open|order:' + b.order_id, 'primary'))];
      }), { empty: 'No boxes waiting.', open: function (i) { return 'order:' + wait[i].order_id; } })) +
      card('Shipped', 'Newest first', tbl(['Order', 'Customer', 'In the box', 'Shipped', 'Tracking'], sent.slice(0, 40).map(function (b) {
        var o = by('orders', b.order_id) || {}; return [o.code || '?', o.id ? soWho(o) : '?', boxText(b), usDate(b.shipped_on), R(esc(b.carrier + ' ') + trackLink(b))];
      }), { empty: 'Nothing shipped yet.', open: function (i) { return 'order:' + sent[i].order_id; } })) + '</div>';
  } });
  async function pkDone(r, msg) { await Promise.all(PK_AFTER.map(load)); queue(PK_AFTER); extra = {}; ui.drawer = 'order:' + r.order_id; toast(msg); }
  Object.assign(A, {
    picktoggle: function (id) { if (pickOff[id]) delete pickOff[id]; else pickOff[id] = true; render(); },
    pkok: function (i) { pkRead(); var bad = pkCheck(Number(i)); pkDraft.dirty = true; if (bad) toast(bad, true); else pkDraft.rows[i].ok = true; render(); },
    pkundo: function (i) { pkRead(); pkDraft.rows[i].ok = false; pkDraft.dirty = true; render(); },
    pkreset: function () { pkDraft = null; render(); },
    // Another lot for what isn't listed yet: the next one that has any left.
    pkadd: function (itemId) {
      pkRead(); var left = pkNeed(pkDraft.order, itemId) - pkSum(itemId), used = pkDraft.rows.filter(function (r) { return r.item_id === itemId; }).map(pkKey);
      var s = pkFit(itemId).find(function (x) { return used.indexOf(pkKey(x)) < 0; }) || pkFit(itemId)[0]; if (!s || left <= 0) return;
      pkDraft.rows.push({ item_id: itemId, lot_id: s.lot_id, loc: s.location_id, q: String(Math.min(left, Math.floor(Number(s.qty)))), ok: false }); pkDraft.dirty = true; render();
    },
    // Keeps scanning until everything is picked or the camera is closed.
    pkscan: async function () {
      for (;;) {
        var text = await PowcheeScan.open({ accept: function (t) { return (codeTarget(t) || '').indexOf('lot:') === 0; } });
        if (!text || !pkDraft) return;
        pkTake(codeTarget(text).slice(4));
        if (pkLeft().every(function (x) { return x.got >= x.need - x.short; })) return;
      }
    },
    shipedit: function (id) { ui.shipEdit = id || null; render(); },
    shipundo: async function (id) {
      var b = by('shipments', id); if (!b || !confirm('Mark this box as not shipped? Its tracking number stays until you change it.')) return;
      var r = await write(sb.rpc('ship_box', { p_shipment: id, p_carrier: b.carrier, p_tracking: b.tracking, p_shipped_on: null }), SO_CAUSE); if (r) { ui.shipEdit = null; await pkDone(r, r.code + ' is marked not shipped.'); render(); }
    }
  });
  Object.assign(SUBMIT, {
    pkpack: async function (el, id) {
      pkRead(); if (!pkDraft || pkDraft.order !== id) return;
      var o = by('orders', id) || {}, picks = pkDraft.rows.filter(function (r) { return r.ok; }).map(function (r) { return { item_id: r.item_id, lot_id: r.lot_id, location_id: r.loc, qty: poN(r.q) }; });
      var sup = bsActive().map(function (b) { var q = pkDraft.sup[b.item_id]; return { item_id: b.item_id, qty: q == null || q === '' ? Number(b.qty) : poN(q) }; });
      if (sup.some(function (x) { return !(x.qty >= 0) || x.qty !== Math.floor(x.qty); })) return toast('Enter whole numbers for what else goes in the box (0 to leave it out).', true);
      // The action id stays with the draft, so pressing again after a lost connection packs the box once.
      var r = await write(sb.rpc('pack_order', { p_action: pkDraft.action, p_order: id, p_picks: picks, p_note: pkDraft.note || null, p_local_date: localDate(), p_supplies: sup }), SO_CAUSE);
      if (!r) { queue(PK_AFTER); return; }
      pkDraft = null; delete pickOff[id];
      await pkDone(r, (o.code || 'Order') + (r.status === 'open' ? ': box ' + r.box_no + ' packed. The rest is still open.' : ' packed. Add the tracking number when it goes out.'));
    },
    pkship: async function (el, id) {
      var on = val(el, 'on'), args = { p_shipment: id, p_carrier: val(el, 'carrier'), p_tracking: val(el, 'tracking') || null, p_shipped_on: on }; if (!on) return toast('Enter the day it shipped.', true);
      var b = by('shipments', id), bad = b && !b.shipped_on ? boxBad(b) : [];
      if (bad.length) { if (!confirm('Lot ' + bad.join(', ') + ' went on hold or was rejected after this was packed, so this box shouldn’t be sent. Has it already left?')) return; args.p_anyway = true; }
      else if (b && !b.shipped_on && shStop(shOf(b.order_id))) { if (!confirm(shStop(shOf(b.order_id)) + '\n\nThis box shouldn’t be sent. Has it already left?')) return; args.p_anyway = true; }
      else if (!args.p_tracking && args.p_carrier !== 'Hand delivered' && args.p_carrier !== 'Other' && !confirm('Mark it shipped without a tracking number? You can add it later.')) return;
      var cf = el.querySelector('[name=cost]'), cost = cf ? cf.value.trim().replace(/[$,]/g, '') : null;
      if (cf && cost !== '' && !(Number(cost) >= 0)) return toast('Enter the label cost in dollars, like 5.40, or leave it empty.', true);
      var r = await write(sb.rpc('ship_box', args), SO_CAUSE); if (!r) return;
      if (cf && (cost === '' ? null : Number(cost)) !== (b && b.label_cost != null ? Number(b.label_cost) : null) && !await write(sb.rpc('set_box_label_cost', { p_shipment: id, p_cost: cost === '' ? null : Number(cost) }), SO_CAUSE)) return;
      ui.shipEdit = null; await pkDone(r, r.code + (b && b.shipped_on ? ' saved.' : r.status === 'open' ? ': this box is shipped. The rest is still open.' : ' is shipped.'));
    },
    pkunpack: async function (el, id) {
      var why = val(el, 'why'); if (!why) return toast('Say why it is being unpacked.', true);
      var r = await write(sb.rpc('unpack_box', { p_action: newId(), p_shipment: id, p_reason: why }), SO_CAUSE); if (r) await pkDone(r, r.code + ' unpacked. Its stock is back on the shelf.');
    },
    sorest: async function (el, id) {
      var why = val(el, 'why'); if (!why) return toast('Say why the rest isn’t going out.', true);
      var r = await write(sb.rpc('cancel_order_rest', { p_order: id, p_reason: why }), SO_CAUSE); if (r) await pkDone(r, 'The rest of ' + r.code + ' is cancelled.' + (r.was_paid && Number(r.value) ? ' Refund ' + money(r.value) + ' to the customer.' : ''));
    }
  });
  document.addEventListener('input', function (e) { var f = e.target.form; if (f && f.hasAttribute('data-pk') && pkDraft) { pkRead(); pkDraft.dirty = true; } });
  document.addEventListener('change', function (e) { var f = e.target.form; if (f && f.hasAttribute('data-pk') && pkDraft && e.target.tagName === 'SELECT') { pkRead(); pkDraft.dirty = true; e.target.blur(); render(); } });

  /* ---------------------------------------------------------------- shipping labels through Shippo (phase 6, step 2b) */
  // Labels are bought by the shippo server function, which holds the key and reads every price from Shippo itself.
  // For boxes of orders entered here, and for packages that aren't orders. Shopify orders keep Shopify's labels.
  var LB_AFTER = PK_AFTER.concat(['labels', 'sendings']);
  var LB_ACCOUNTS = [['shipping_other', 'Shipping: other packages'], ['samples', 'Samples and giveaways'], ['cogs_shipping', 'Cost of goods sold: shipping'], ['write_offs', 'Write-offs']];
  var TRACK_NAMES = { UNKNOWN: ['No scans yet', ''], PRE_TRANSIT: ['Label made', ''], TRANSIT: ['In transit', 'warn'], DELIVERED: ['Delivered', 'ok'], RETURNED: ['Returned to sender', 'bad'], FAILURE: ['Delivery problem', 'bad'] };
  var lbState = { setup: null, asking: false, busy: '' }, lbDraft = null;
  function lbLive(l) { return l.status === 'buying' || l.status === 'bought' || l.status === 'void_requested'; }
  function lbFor(field, id) { return S.labels.filter(function (l) { return l[field] === id; }).sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; }); }
  function lbPill(l) {
    if (l.status === 'void_requested') return pill('Void requested', 'warn'); if (l.status === 'voided') return pill('Voided', ''); if (l.status === 'failed') return pill('Failed', 'bad');
    if (l.status === 'buying') return pill('Buying…', 'warn');
    var t = TRACK_NAMES[l.track_status || 'UNKNOWN'] || [l.track_status, '']; return (l.test ? pill('Test label', 'warn') + ' ' : '') + pill(t[0], t[1]);
  }
  function lbTitle(l) { return (l.carrier_name || l.carrier || '') + ' ' + (l.service || '') + (l.cost != null ? ' · ' + money(l.cost) : ''); }
  function lbLine(l) {
    var moving = l.track_status && l.track_status !== 'UNKNOWN' && l.track_status !== 'PRE_TRANSIT';
    return '<div class="item"><div><b>' + esc(lbTitle(l)) + ' ' + lbPill(l) + '</b><span class="m">' + (l.tracking ? (l.tracking_url ? '<a href="' + esc(l.tracking_url) + '" target="_blank" rel="noopener">' + esc(l.tracking) + '</a>' : esc(l.tracking)) + ' · ' : '') +
      esc([l.to_place ? 'to ' + l.to_place : '', l.track_detail || '', l.bought_at ? 'bought ' + when(l.bought_at) : '', l.error || ''].filter(Boolean).join(' · ')) + '</span></div><span class="row">' +
      (l.label_url && l.status === 'bought' ? '<a class="btn sm primary" href="' + esc(l.label_url) + '" target="_blank" rel="noopener">Print label</a>' : '') +
      (l.status === 'bought' || l.status === 'void_requested' ? btn('Refresh', 'lbrefresh|' + l.id) : '') + (l.status === 'bought' && !moving ? btn('Void', 'lbvoid|' + l.id) : '') + '</span></div>';
  }
  // On a box of an order entered here: its label, or the button to buy one.
  function lbBoxPart(o, b) {
    if (o.source !== 'app') return '';
    var ls = lbFor('box_id', b.id), live = ls.filter(lbLive), old = ls.filter(function (l) { return !lbLive(l); }).slice(0, 2);
    var h = live.map(lbLine).join('') + old.map(lbLine).join('');
    if (!live.length && !b.shipped_on && o.status !== 'cancelled') h += '<div class="acts">' + btn('Buy label', 'open|buylabel:box~' + b.id, 'primary') + '</div>';
    return h;
  }
  // A sign-in token that is still good for at least a minute. A window left open, or a Mac waking from sleep, can still
  // hold an expired one, and the server functions refuse it. force: get a new one even if this one looks fine.
  async function freshToken(force) {
    var ses = (await sb.auth.getSession()).data.session;
    if (ses && (force || !ses.expires_at || ses.expires_at * 1000 < Date.now() + 60000)) { var n = await sb.auth.refreshSession(); if (n.data && n.data.session) ses = n.data.session; }
    return ses ? ses.access_token : C.key;
  }
  async function fnFetch(name, path, body, get) {
    var go = async function (force) { return fetch(C.url + '/functions/v1/' + name + '/' + path, { method: get ? 'GET' : 'POST', headers: { authorization: 'Bearer ' + await freshToken(force), apikey: C.key, 'content-type': 'application/json' }, body: get ? undefined : JSON.stringify(body || {}) }); };
    var r = await go(false);
    return r.status === 401 ? go(true) : r;
  }
  async function lbCall(path, body, get) {
    var r, j = {};
    try { r = await fnFetch('shippo', path, body, get); }
    catch (e) { return { error: 'No connection to the label service. Check the signal and try again.' }; }
    try { j = await r.json(); } catch (e) { /* not JSON */ }
    if (r.status === 404 && !j.error) return { error: 'The label service isn’t installed yet.', none: true };
    return r.ok ? j : { error: j.error || 'That didn’t work (' + r.status + ').' };
  }
  async function lbAsk() { if (lbState.asking) return; lbState.asking = true; lbState.setup = await lbCall('status', null, true); lbState.asking = false; render(); }
  function lbSettings() { return S.shipping_settings[0] || {}; }
  function lbSenderReady() { var s = lbSettings(); return !!(s.street1 && s.city && s.state && s.zip && s.phone && s.email && (s.from_name || s.from_company)); }
  function lbBoxes() { return S.shipping_boxes.filter(function (x) { return x.status === 'active'; }).sort(function (a, b) { return a.name < b.name ? -1 : 1; }); }
  function lbSaved(cust) { return cust && cust.ship_street1 ? [cust.ship_company || cust.name, cust.ship_name, cust.ship_street1, cust.ship_street2, cust.ship_city + ', ' + cust.ship_state + ' ' + cust.ship_zip].filter(Boolean).join(', ') : ''; }

  // The scale: the POWCHEE OS Mac app reads a USB postal scale and answers with ounces.
  function scaleThere() { return !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.powcheeScale); }
  function weigh() {
    return new Promise(function (done) {
      var t = setTimeout(function () { done({ error: 'The scale didn’t answer. Is it plugged in and on?' }); }, 4000);
      window.PowcheeNative = window.PowcheeNative || {};
      window.PowcheeNative.weighed = function (res) { clearTimeout(t); done(res || { error: 'No reading.' }); };
      window.webkit.messageHandlers.powcheeScale.postMessage(1);
    });
  }

  // Buying a label: arg is "box~<shipment id>" or "pkg~<package id>".
  function lbTarget(arg) {
    var p = (arg || '').split('~'), kind = p[0], id = p[1];
    if (kind === 'box') { var b = by('shipments', id), o = b ? by('orders', b.order_id) : null; return b && o ? { kind: kind, id: id, box: b, order: o, cust: by('customers', o.customer_id), name: o.code + (boxesOf(o.id).length > 1 ? ' box ' + b.box_no : ''), back: 'order:' + o.id } : null; }
    var s = by('sendings', id); return s ? { kind: kind, id: id, sending: s, cust: by('customers', s.customer_id), name: s.code + ' · ' + s.what, back: 'shipping' } : null;
  }
  function lbStart(t) {
    var bx = lbBoxes()[0];
    return { key: t.kind + '~' + t.id, label: newId(), useSaved: !!lbSaved(t.cust), to: { name: '', company: '', street1: '', street2: '', city: '', state: '', zip: '', phone: '' },
      boxId: bx ? bx.id : '', l: '', w: '', h: '', lb: '', oz: '', rates: null, shipment: null, picked: '', to_place: '', busy: '' };
  }
  function lbOz(d) { var lb = Number(d.lb) || 0, oz = Number(d.oz) || 0; return Math.round((lb * 16 + oz) * 100) / 100; }
  D.buylabel = function (arg) {
    var t = lbTarget(arg); if (!t) return head('Buy label', '', 'Not found.');
    if (!lbDraft || lbDraft.key !== t.kind + '~' + t.id) lbDraft = lbStart(t);
    var d = lbDraft, set = lbState.setup, saved = lbSaved(t.cust), live = lbFor(t.kind === 'box' ? 'box_id' : 'sending_id', t.id).filter(lbLive);
    if (set === null && !lbState.asking) lbAsk();
    var h = head('Label for ' + t.name, set && set.ready ? (set.test ? pill('Test key: labels aren’t real', 'warn') : pill('Live', 'ok')) : '', t.cust ? t.cust.name : t.kind === 'box' ? soWho(t.order) : 'Not an order');
    if (live.length) return h + live.map(lbLine).join('') + '<div class="acts">' + btn('Back', 'open|' + t.back) + '</div>';
    if (set && set.error) return h + '<p class="dsub"><b>' + esc(set.error) + '</b></p>';
    if (set && !set.ready) return h + '<p class="dsub"><b>Shippo isn’t set up yet.</b> Keys still to add in Supabase: ' + esc((set.missing || []).join(', ')) + '. See Orders → Shipping.</p>';
    if (!lbSenderReady()) return h + '<p class="dsub"><b>Add who the label comes from first:</b> the address, a phone and an email (USPS needs both).</p><div class="acts">' + btn('Shipping settings', 'go|shipping', 'primary') + '</div>';
    h += '<form class="f" data-form="lbrates|' + esc(arg) + '" data-lb><h4>Going to</h4>';
    if (saved) h += '<label class="ck"><input type="checkbox" name="useSaved"' + (d.useSaved ? ' checked' : '') + '> ' + esc(saved) + '</label>';
    if (!saved || !d.useSaved) {
      h += '<p class="dsub" style="margin:0">' + (t.kind === 'box' && t.order.kind === 'sample' ? 'A person’s address goes to Shippo for the label and isn’t kept here.' : 'Typed for this label only.' + (t.cust ? ' Save it on the customer to reuse it.' : '')) + '</p>' +
        '<div class="row"><label style="flex:1">Name<input class="field" name="to_name" value="' + esc(d.to.name) + '"></label><label style="flex:1">Business (optional)<input class="field" name="to_company" value="' + esc(d.to.company) + '"></label></div>' +
        lab('Street', '<input class="field" name="to_street1" value="' + esc(d.to.street1) + '">') + lab('Suite or unit (optional)', '<input class="field" name="to_street2" value="' + esc(d.to.street2) + '">') +
        '<div class="row"><label style="flex:2">City<input class="field" name="to_city" value="' + esc(d.to.city) + '"></label><label style="flex:1">State<input class="field" name="to_state" maxlength="2" autocapitalize="characters" value="' + esc(d.to.state) + '"></label><label style="flex:1">ZIP<input class="field" name="to_zip" inputmode="numeric" value="' + esc(d.to.zip) + '"></label></div>' +
        lab('Phone (optional)', '<input class="field" name="to_phone" inputmode="tel" value="' + esc(d.to.phone) + '">');
    }
    h += '<h4>Package</h4><div class="row"><label style="flex:2">Box<select class="field" name="boxId" aria-label="Box">' + lbBoxes().map(function (x) { return opt(x.id, x.name + ' · ' + trimNum(x.length_in, 2) + '×' + trimNum(x.width_in, 2) + '×' + trimNum(x.height_in, 2) + ' in', x.id === d.boxId); }).join('') + opt('', 'Another size…', !d.boxId) + '</select></label></div>';
    if (!d.boxId) h += '<div class="row"><label style="flex:1">Length (in)<input class="field" name="l" inputmode="decimal" value="' + esc(d.l) + '"></label><label style="flex:1">Width (in)<input class="field" name="w" inputmode="decimal" value="' + esc(d.w) + '"></label><label style="flex:1">Height (in)<input class="field" name="h" inputmode="decimal" value="' + esc(d.h) + '"></label></div>';
    h += '<div class="row" style="align-items:flex-end"><label style="flex:1">Weight (lb)<input class="field" name="lb" inputmode="decimal" value="' + esc(d.lb) + '"></label><label style="flex:1">and oz<input class="field" name="oz" inputmode="decimal" value="' + esc(d.oz) + '"></label>' + (scaleThere() ? btn('Weigh', 'lbweigh') : '') + '</div>' +
      '<div class="acts"><button class="btn' + (d.rates ? '' : ' primary') + '" type="submit"' + (d.busy ? ' disabled' : '') + '>' + (d.busy === 'rates' ? 'Getting prices…' : d.rates ? 'Get prices again' : 'Get prices') + '</button>' + btn('Back', 'open|' + t.back) + '</div></form>';
    if (d.rates) {
      h += '<h4>Prices to ' + esc(d.to_place) + '</h4>' + d.rates.map(function (r) {
        return '<label class="item" style="cursor:pointer"><div><b><input type="radio" name="lbpick" value="' + esc(r.rate_id) + '"' + (d.picked === r.rate_id ? ' checked' : '') + ' data-a="lbpick|' + esc(r.rate_id) + '"> ' + esc(r.carrier + ' ' + r.service) + '</b><span class="m">' + esc(r.days ? r.days + (r.days === 1 ? ' day' : ' days') : r.terms || '') + '</span></div><span>' + esc(money(r.amount)) + '</span></label>';
      }).join('') + (d.notes && d.notes.length ? '<p class="dsub">' + esc(d.notes.join(' ')) + '</p>' : '') +
        '<div class="acts">' + btn(d.busy === 'buy' ? 'Buying…' : 'Buy label', 'lbbuy|' + arg, 'primary', !d.picked || !!d.busy) + '</div><p class="dsub">Buying charges the Shippo account' + (set && set.test ? ' (test key: nothing is charged)' : '') + '. ' + (t.kind === 'box' ? 'The box is marked shipped today with its tracking number.' : '') + '</p>';
    }
    return h;
  };
  function lbRead(f) {
    var d = lbDraft; if (!d || !f) return;
    var u = f.querySelector('[name=useSaved]'); if (u) d.useSaved = u.checked;
    ['name', 'company', 'street1', 'street2', 'city', 'state', 'zip', 'phone'].forEach(function (k) { var x = f.querySelector('[name=to_' + k + ']'); if (x) d.to[k] = x.value.trim(); });
    ['boxId', 'l', 'w', 'h', 'lb', 'oz'].forEach(function (k) { var x = f.querySelector('[name=' + k + ']'); if (x) d[k] = x.value.trim(); });
  }
  document.addEventListener('input', function (e) { var f = e.target.form; if (f && f.hasAttribute('data-lb')) { lbRead(f); if (lbDraft) { lbDraft.rates = null; lbDraft.picked = ''; } } });
  document.addEventListener('change', function (e) { var f = e.target.form; if (f && f.hasAttribute('data-lb') && (e.target.tagName === 'SELECT' || e.target.type === 'checkbox')) { lbRead(f); lbDraft.rates = null; lbDraft.picked = ''; e.target.blur(); render(); } });

  // What a box costs besides the pouches (phase 6, step 2): supplies in every box, usual label costs, payment fees.
  var FEE_CHANNELS = ['direct', 'wholesale', 'practitioner', 'distributor', 'retail', 'shopify', 'amazon'];
  function costCards() {
    var list = bsActive(), pk = S.items.filter(function (i) { return i.type === 'packaging' && i.status === 'active' && !list.some(function (b) { return b.item_id === i.id; }); }).sort(function (a, b) { return a.code < b.code ? -1 : 1; });
    var fs = S.finance_settings[0] || {}, fee = function (c) { return S.payment_fees.find(function (x) { return x.channel === c; }) || {}; }, cc = function (c) { return S.carrier_costs.find(function (x) { return x.carrier === c; }) || {}; };
    return card('What goes in every box', 'Besides the pouches. Taken out of stock when a box is packed, as shipping cost', (list.length ? '<ul class="feed">' + list.map(function (b) { var it = item(b.item_id) || {}; return '<li><time>' + esc(num(b.qty) + ' ×') + '</time><span>' + esc(it.code + ' · ' + (it.name || '') + ' · ' + num(inStock(b.item_id)) + ' in stock') + '</span><span>' + btn('Remove', 'bsoff|' + b.id) + '</span></li>'; }).join('') + '</ul>' : '<div class="empty">Nothing yet. Add the mailer so each box counts it.</div>') +
        (pk.length ? '<form class="f" data-form="bsadd|x"><div class="row"><select class="field" name="item" aria-label="Packaging item" style="flex:2">' + pk.map(function (i) { return opt(i.id, i.code + ' · ' + i.name); }).join('') + '</select><input class="field qty" name="qty" inputmode="numeric" value="1" aria-label="How many per box"><button class="btn" type="submit">Add</button></div></form>' : '<p class="dsub">Add the mailer as a packaging item under Catalog → Items first.</p>'), { half: 1 }) +
      card('Label and payment costs', 'For the margin on each order', '<form class="f" data-form="costs|x"><h4>Usual label cost</h4><p class="dsub" style="margin:0">Used, marked as an estimate, when a box ships without a Shippo label or a typed cost.</p>' +
        CARRIERS.map(function (c) { var x = cc(c); return '<div class="row"><span style="flex:1">' + esc(c) + '</span><input class="field qty" style="width:90px" name="cc_' + esc(c) + '" inputmode="decimal" placeholder="—" aria-label="Usual ' + esc(c) + ' label cost" value="' + esc(x.usual_cost != null ? trimNum(x.usual_cost, 2) : '') + '"></div>'; }).join('') +
        '<h4>Payment fees</h4><p class="dsub" style="margin:0">Percent of the order plus a fixed amount, per channel. Shopify Payments’ rate is in Shopify under Settings → Payments. New orders take the rate in force when they’re entered.</p>' +
        FEE_CHANNELS.map(function (c) { var x = fee(c); return '<div class="row"><span style="flex:1">' + esc(chan(c)) + '</span><input class="field qty" style="width:70px" name="fp_' + c + '" inputmode="decimal" aria-label="' + esc(chan(c)) + ' fee percent" value="' + esc(x.percent != null ? trimNum(x.percent, 3) : '0') + '"><span>% +</span><input class="field qty" style="width:70px" name="ff_' + c + '" inputmode="decimal" aria-label="' + esc(chan(c)) + ' fixed fee" value="' + esc(x.fixed != null ? trimNum(x.fixed, 2) : '0') + '"><span>$</span></div>'; }).join('') +
        '<h4>Margin flag</h4><div class="row"><span style="flex:1">Flag orders with a margin under</span><input class="field qty" style="width:70px" name="floor" inputmode="decimal" aria-label="Margin flag percent" value="' + esc(fs.margin_floor != null ? trimNum(fs.margin_floor, 1) : '40') + '"><span>%</span></div>' +
        '<div class="acts"><button class="btn primary" type="submit">Save</button></div></form>', { half: 1 });
  }
  Object.assign(A, {
    bsoff: async function (id) { if (await write(sb.from('box_supplies').update({ status: 'archived' }).eq('id', id), 'Shipping', ['box_supplies'])) toast('Removed. New boxes won’t take it.'); }
  });
  Object.assign(SUBMIT, {
    bsadd: async function (el) {
      var itemId = val(el, 'item'), q = poN(val(el, 'qty')); if (!itemId) return;
      if (!(q > 0) || q !== Math.floor(q)) return toast('Enter how many go in each box.', true);
      var was = S.box_supplies.find(function (b) { return b.item_id === itemId; });
      var r = await write(was ? sb.from('box_supplies').update({ qty: q, status: 'active' }).eq('id', was.id) : sb.from('box_supplies').insert({ item_id: itemId, qty: q }), 'Shipping', ['box_supplies']);
      if (r) toast(((item(itemId) || {}).code || 'It') + ' goes in every box now.');
    },
    costs: async function (el) {
      var jobs = [], bad = '';
      CARRIERS.forEach(function (c) { var x = S.carrier_costs.find(function (y) { return y.carrier === c; }); if (!x) return; var v = val(el, 'cc_' + c), n = v === '' ? null : poN(v);
        if (v !== '' && !(n >= 0 && n < 1000)) bad = bad || 'Check the usual ' + c + ' cost.'; else if (n !== (x.usual_cost != null ? Number(x.usual_cost) : null)) jobs.push(sb.from('carrier_costs').update({ usual_cost: n }).eq('carrier', c)); });
      FEE_CHANNELS.forEach(function (c) { var x = S.payment_fees.find(function (y) { return y.channel === c; }); if (!x) return; var pc = poN(val(el, 'fp_' + c)) || 0, fx = poN(val(el, 'ff_' + c)) || 0;
        if (!(pc >= 0 && pc < 20) || !(fx >= 0 && fx < 10)) bad = bad || 'Check the ' + chan(c) + ' fee: under 20% and under $10.'; else if (pc !== Number(x.percent) || fx !== Number(x.fixed)) jobs.push(sb.from('payment_fees').update({ percent: pc, fixed: fx }).eq('channel', c)); });
      var fl = poN(val(el, 'floor')), fs = S.finance_settings[0];
      if (!(fl >= 0 && fl <= 100)) bad = bad || 'The margin flag is a percent from 0 to 100.'; else if (fs && fl !== Number(fs.margin_floor)) jobs.push(sb.from('finance_settings').update({ margin_floor: fl }).eq('id', fs.id));
      if (bad) return toast(bad, true); if (!jobs.length) return toast('Nothing changed.');
      for (var i = 0; i < jobs.length; i++) if (!await write(jobs[i], 'Shipping')) return;
      await Promise.all(['carrier_costs', 'payment_fees', 'finance_settings', 'box_costs', 'order_margin'].map(load)); render(); toast('Saved.');
    }
  });
  // Shipping settings, box sizes and every label: Orders → Shipping.
  PAGES.push({ id: 'shipping', grp: 'Orders', name: 'Shipping', title: 'Shipping', eyebrow: 'Orders', sub: 'Labels through Shippo for orders entered here, samples and anything else you send. Shopify orders keep Shopify’s own labels.', view: function () {
    var set = lbState.setup; if (set === null && !lbState.asking) lbAsk();
    var month = localDate().slice(0, 7), bought = S.labels.filter(function (l) { return l.status === 'bought' || l.status === 'void_requested'; });
    var thisMonth = bought.filter(function (l) { return (l.bought_at || '').slice(0, 7) === month && !l.test; }), moving = bought.filter(function (l) { return l.track_status === 'TRANSIT'; });
    var s = lbSettings(), list = S.labels.slice().sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; }).slice(0, 40);
    var what = function (l) { if (l.box_id) { var b = by('shipments', l.box_id), o = b ? by('orders', b.order_id) : null; return o ? o.code : 'Box'; } var p = by('sendings', l.sending_id); return p ? p.code + ' · ' + p.what : 'Package'; };
    var open = function (l) { if (l.box_id) { var b = by('shipments', l.box_id); return b ? 'order:' + b.order_id : null; } return 'buylabel:pkg~' + l.sending_id; };
    return kpis([['Labels this month', String(thisMonth.length), thisMonth.length ? money(thisMonth.reduce(function (a, l) { return a + Number(l.cost || 0); }, 0)) : 'None yet'], ['In transit', String(moving.length), moving.length ? 'On the way' : 'Nothing moving'],
      ['Shippo', set ? (set.ready ? (set.test ? 'Test' : 'Live') : set.error ? '?' : 'Not set up') : '…', set ? (set.ready ? (set.test ? 'Labels aren’t real yet' : 'Labels are charged') : set.error || 'Keys to add in Supabase') : 'Checking…']]) +
      '<div class="grid">' + card('Labels', 'Newest first', tbl(['For', 'Carrier', 'Cost', 'To', 'Tracking', ''], list.map(function (l) { return [what(l), (l.carrier_name || '') + ' ' + (l.service || ''), l.cost != null ? money(l.cost) : '—', l.to_place || '—', l.tracking || '—', R(lbPill(l))]; }),
          { empty: 'No labels yet. Buy one from a packed box, or press Ship something.', open: function (i) { return open(list[i]); } }), { tools: btn('Ship something', 'open|sendnew', 'primary') + btn('Get tracking updates', 'lbconnect', '', !set || !set.ready) }) +
      card('Sent from', lbSenderReady() ? 'On every label' : 'USPS needs a phone and an email for the sender', '<form class="f" data-form="lbsender|x">' +
        '<div class="row"><label style="flex:1">Business<input class="field" name="from_company" value="' + esc(s.from_company || '') + '"></label><label style="flex:1">Name (optional)<input class="field" name="from_name" value="' + esc(s.from_name || '') + '"></label></div>' +
        lab('Street', '<input class="field" name="street1" value="' + esc(s.street1 || '') + '">') + lab('Suite or unit (optional)', '<input class="field" name="street2" value="' + esc(s.street2 || '') + '">') +
        '<div class="row"><label style="flex:2">City<input class="field" name="city" value="' + esc(s.city || '') + '"></label><label style="flex:1">State<input class="field" name="state" maxlength="2" autocapitalize="characters" value="' + esc(s.state || '') + '"></label><label style="flex:1">ZIP<input class="field" name="zip" inputmode="numeric" value="' + esc(s.zip || '') + '"></label></div>' +
        '<div class="row"><label style="flex:1">Phone<input class="field" name="phone" inputmode="tel" value="' + esc(s.phone || '') + '"></label><label style="flex:1">Email<input class="field" name="email" type="email" value="' + esc(s.email || '') + '"></label></div>' +
        '<div class="row"><label style="flex:1">Label size<select class="field" name="label_format" aria-label="Label size">' + [['PDF_4x6', '4×6 (DYMO 4XL)'], ['PDF_4x8', '4×8'], ['PDF', 'Letter page']].map(function (x) { return opt(x[0], x[1], (s.label_format || 'PDF_4x6') === x[0]); }).join('') + '</select></label></div>' +
        '<div class="acts"><button class="btn primary" type="submit">Save</button></div></form>', { half: 1 }) +
      card('Box sizes', 'Outside size, in inches', (lbBoxes().length ? '<ul class="feed">' + lbBoxes().map(function (x) { return '<li><time>' + esc(trimNum(x.length_in, 2) + '×' + trimNum(x.width_in, 2) + '×' + trimNum(x.height_in, 2)) + '</time><span>' + esc(x.name) + '</span><span>' + btn('Remove', 'lbboxoff|' + x.id) + '</span></li>'; }).join('') + '</ul>' : '<div class="empty">No boxes yet.</div>') +
        '<form class="f" data-form="lbbox|x"><div class="row"><input class="field" name="name" placeholder="e.g. Pouch mailer" aria-label="Box name" style="flex:2"><input class="field qty" name="l" inputmode="decimal" placeholder="L" aria-label="Length in inches"><input class="field qty" name="w" inputmode="decimal" placeholder="W" aria-label="Width in inches"><input class="field qty" name="h" inputmode="decimal" placeholder="H" aria-label="Height in inches"><button class="btn" type="submit">Add</button></div></form>', { half: 1 }) + costCards() +
      (set && !set.ready && !set.error ? card('Connect Shippo', 'Keys still to add in Supabase: ' + (set.missing || []).join(', '), '<p class="dsub">Add them in the Supabase dashboard under Edge Functions → Secrets: SHIPPO_API_TOKEN (from Shippo → Settings → API; a test token starts with shippo_test_) and SHIPPO_HOOK_KEY (any long random text). Type them there yourself; never paste them in a chat.</p>') : '') + '</div>';
  } });
  D.sendnew = function () {
    var cs = S.customers.filter(function (c) { return c.status === 'active'; }).sort(function (a, b) { return a.name < b.name ? -1 : 1; });
    return head('Ship something', '', 'A package that isn’t an order: a lab sample, something for a co-packer, a return to a supplier.') + '<form class="f" data-form="sendsave|' + newId() + '">' +
      lab('What’s in it', '<input class="field" name="what" placeholder="e.g. Lab sample: 2 lemonade sticks">') +
      lab('Customer (optional)', '<select class="field" name="customer">' + opt('', 'None', true) + cs.map(function (c) { return opt(c.id, c.name); }).join('') + '</select>') +
      lab('Label cost goes to', '<select class="field" name="account">' + LB_ACCOUNTS.map(function (a) { return opt(a[0], a[1], a[0] === 'shipping_other'); }).join('') + '</select>') +
      lab('Note', '<input class="field" name="note">') + '<div class="acts"><button class="btn primary" type="submit">Next: the label</button></div></form>';
  };
  Object.assign(A, {
    lbpick: function (id) { if (lbDraft) { lbDraft.picked = id; render(); } },
    lbweigh: async function () {
      lbRead($('form[data-lb]')); var r = await weigh(); if (r.error) return toast(r.error, true);
      var oz = Number(r.oz); if (!(oz > 0)) return toast('The scale reads zero. Put the box on it and press Weigh again.', true);
      lbDraft.lb = String(Math.floor(oz / 16)); lbDraft.oz = String(Math.round((oz % 16) * 10) / 10); lbDraft.rates = null; lbDraft.picked = ''; render(); toast('Weighed: ' + trimNum(oz, 1) + ' oz.');
    },
    lbbuy: async function (arg) {
      var t = lbTarget(arg), d = lbDraft; if (!t || !d || !d.picked) return;
      d.busy = 'buy'; render();
      var body = { label_id: d.label, rate_id: d.picked, shipment_id: d.shipment, weight_oz: lbOz(d), to_place: d.to_place, box_name: (by('shipping_boxes', d.boxId) || {}).name || null,
        dims: d.boxId ? null : [d.l, d.w, d.h].join('×') + ' in' };
      body[t.kind === 'box' ? 'box_id' : 'sending_id'] = t.id;
      var r = await lbCall('buy', body); d.busy = '';
      await Promise.all(LB_AFTER.map(load)); queue(LB_AFTER);
      if (r.error) { toast(r.error, true); if (/failed|try again|Get prices/i.test(r.error)) { d.label = newId(); d.rates = null; d.picked = ''; } render(); return; }
      lbDraft = null; toast('Label bought: ' + lbTitle(r) + '. Press Print label.' + (r.test ? ' (Test label: don’t use it to ship.)' : '')); render();
    },
    lbvoid: async function (id) {
      var l = by('labels', id); if (!l || !confirm('Void this ' + lbTitle(l) + ' label? Use this only if the package hasn’t been sent with it. Shippo refunds it once the carrier confirms.')) return;
      var r = await lbCall('void', { label_id: id }); await Promise.all(LB_AFTER.map(load)); queue(LB_AFTER);
      if (r.error) return toast(r.error, true); toast(r.status === 'voided' ? 'Voided and refunded.' : 'Void requested. Shippo refunds it once the carrier confirms.'); render();
    },
    lbrefresh: async function (id) { var r = await lbCall('refresh', { label_id: id }); await load('labels'); if (r.error) return toast(r.error, true); render(); toast('Up to date.'); },
    lbconnect: async function () { var r = await lbCall('connect', {}); if (r.error) return toast(r.error, true); toast(r.already ? 'Tracking updates were already on.' : 'Tracking updates are on. Packages update by themselves now.'); },
    lbboxoff: async function (id) { if (await write(sb.from('shipping_boxes').update({ status: 'archived' }).eq('id', id), 'Shipping', ['shipping_boxes'])) toast('Removed from the list.'); }
  });
  Object.assign(SUBMIT, {
    lbrates: async function (el, arg) {
      lbRead(el); var t = lbTarget(arg), d = lbDraft; if (!t || !d) return;
      var oz = lbOz(d); if (!(oz > 0)) return toast('Enter the weight.', true);
      var body = { weight_oz: oz }; body[t.kind === 'box' ? 'box_id' : 'sending_id'] = t.id;
      if (d.boxId) body.shipping_box_id = d.boxId; else { body.length_in = Number(d.l); body.width_in = Number(d.w); body.height_in = Number(d.h); }
      if (!(lbSaved(t.cust) && d.useSaved)) body.to = d.to;
      d.busy = 'rates'; render();
      var r = await lbCall('rates', body); d.busy = '';
      if (r.error) { render(); return toast(r.error, true); }
      d.rates = r.rates; d.shipment = r.shipment_id; d.to_place = r.to_place; d.notes = r.notes; d.picked = r.rates[0] ? r.rates[0].rate_id : ''; render();
    },
    lbsender: async function (el) {
      var v = {}; ['from_company', 'from_name', 'street1', 'street2', 'city', 'state', 'zip', 'phone', 'email', 'label_format'].forEach(function (k) { var x = val(el, k); v[k] = x === '' ? null : x; });
      if (v.state) v.state = v.state.toUpperCase();
      if (v.state && !/^[A-Z]{2}$/.test(v.state)) return toast('Use the 2-letter state, like TX.', true);
      if (v.zip && !/^\d{5}(-\d{4})?$/.test(v.zip)) return toast('The ZIP is 5 digits.', true);
      var s = lbSettings(); if (!s.id) return;
      if (await write(sb.from('shipping_settings').update(v).eq('id', s.id), 'Shipping', ['shipping_settings'])) toast('Saved.');
    },
    lbbox: async function (el) {
      var name = val(el, 'name'), l = Number(val(el, 'l')), w = Number(val(el, 'w')), h = Number(val(el, 'h'));
      if (!name) return toast('Name the box.', true); if (!(l > 0 && w > 0 && h > 0)) return toast('Enter its length, width and height in inches.', true);
      if (await write(sb.from('shipping_boxes').insert({ name: name, length_in: l, width_in: w, height_in: h }), 'Shipping', ['shipping_boxes'])) { el.reset(); toast(name + ' added.'); }
    },
    sendsave: async function (el, id) {
      var what = val(el, 'what'); if (!what) return toast('Say what’s in the package.', true);
      var r = await write(sb.rpc('save_sending', { p_sending: id, p_what: what, p_customer: val(el, 'customer') || null, p_account: val(el, 'account'), p_note: val(el, 'note') || null, p_local_date: localDate() }), 'Shipping', ['sendings']);
      if (!r) return; await load('sendings'); ui.drawer = 'buylabel:pkg~' + r.sending_id; render();
    }
  });

  /* ---------------------------------------------------------------- the Finance page (phase 6, step 4) */
  // Read-only. Every number is a sum of finance_lines in the database, and opens the orders or movements behind it.
  var finCache = {};                     // month -> its finance_lines, fetched when a number is opened
  var FIN_ZERO = { sales: 0, refunds: 0, product_cost: 0, gross_margin: 0, supplies_cost: 0, label_cost: 0, fees: 0, margin_after_shipping: 0, samples_cost: 0, write_offs: 0, other_shipping: 0, cost_differences: 0, pouches_sold: 0, orders: 0, labels_estimated: 0, labels_missing: 0 };
  var FIN_KEYS = {
    sales: ['Sales', function (l) { return Number(l.sales); }], refunds: ['Refunds', function (l) { return l.line === 'returned' ? -Number(l.sales) : 0; }],
    product: ['Cost of the pouches', function (l) { return Number(l.product_cost); }], supplies: ['Box supplies', function (l) { return Number(l.supplies_cost); }],
    label: ['Labels', function (l) { return Number(l.label_cost); }], fee: ['Payment fees', function (l) { return Number(l.fee); }],
    samples: ['Samples and giveaways', function (l) { return Number(l.samples_cost); }], writeoff: ['Write-offs', function (l) { return Number(l.write_off); }],
    other: ['Labels for other packages', function (l) { return Number(l.other_shipping); }], costdiff: ['Cost differences', function (l) { return Number(l.cost_difference); }]
  };
  var FIN_LINE = { sold: 'Sold', sample: 'Sample', shipping_charged: 'Shipping charged', supplies: 'Box supplies', label: 'Label', fee: 'Payment fee', returned: 'Return', sample_adjust: 'Given away', written_off: 'Written off', package: 'Package label', cost_difference: 'Bill after use' };
  // Closing a month (phase 6, step 5): the numbers and journal are saved for good; nothing can be dated into it after.
  function inMacApp() { return !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.powcheePrint); }
  function finClosed(m) { return S.month_closes.find(function (c) { return c.month === m; }) || null; }
  function finData(m) {
    var c = finClosed(m);
    if (c) { var n = c.numbers || {}; return { f: Object.assign({}, FIN_ZERO, n.summary || {}), roll: (n.stock || []).slice().sort(function (a, b) { return a.account < b.account ? -1 : 1; }), prods: n.products || [], chans: n.channels || [], runs: n.runs || [] }; }
    return { f: S.finance_months.find(function (x) { return x.month === m; }) || FIN_ZERO, roll: S.stock_rollforward.filter(function (r) { return r.month === m; }).sort(function (a, b) { return a.account < b.account ? -1 : 1; }),
      prods: S.finance_by_product.filter(function (x) { return x.month === m; }), chans: S.finance_by_channel.filter(function (x) { return x.month === m; }), runs: S.run_costs.filter(function (x) { return x.month === m; }) };
  }
  function prevMonth(m) { var p = m.split('-').map(Number), d = new Date(p[0], p[1] - 2, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-01'; }
  function nextMonth(m) { var p = m.split('-').map(Number), d = new Date(p[0], p[1], 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-01'; }
  // Months with money or stock movements that aren't closed yet, oldest first, before this month.
  function openPastMonths() {
    var seen = {}; S.finance_months.forEach(function (x) { seen[x.month] = 1; });
    S.stock_rollforward.forEach(function (r) { if (['starting', 'bought', 'landed', 'made', 'used', 'run_undone', 'sold', 'samples', 'written_off', 'cost_fix', 'moved', 'unclassified'].some(function (k) { return Number(r[k]); })) seen[r.month] = 1; });
    return Object.keys(seen).filter(function (m) { return m < thisMonth() && !finClosed(m); }).sort();
  }
  function lastDay(m) { var p = m.split('-').map(Number); return new Date(p[0], p[1], 0); }
  function usDay(d) { return String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0') + '/' + d.getFullYear(); }
  function journalCsv(c) {
    var q = function (v) { v = String(v == null ? '' : v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }, no = 'POWCHEE-' + c.month.slice(0, 7), day = usDay(lastDay(c.month));
    return ['Journal No,Journal Date,Account Name,Debits,Credits,Description'].concat((c.journal || []).map(function (j) {
      return [no, day, j.name, Number(j.debit) ? Number(j.debit).toFixed(2) : '', Number(j.credit) ? Number(j.credit).toFixed(2) : '', 'POWCHEE OS month close: ' + monthName(c.month)].map(q).join(',');
    })).join('\r\n') + '\r\n';
  }
  function closeCard(m) {
    var c = finClosed(m);
    if (c) {
      var j = c.journal || [], dr = j.reduce(function (a, x) { return a + Number(x.debit); }, 0), cr = j.reduce(function (a, x) { return a + Number(x.credit); }, 0);
      return card('Journal', 'Closed ' + when(c.closed_at) + (c.closed_by_email ? ' by ' + c.closed_by_email : '') + (c.note ? ' · ' + c.note : ''), tbl(['Account', 'Debit', 'Credit'], j.map(function (x) { return [x.name, Number(x.debit) ? money(x.debit) : '', Number(x.credit) ? money(x.credit) : '']; }).concat([['Total', money(dr), money(cr)]]), { empty: 'Nothing moved this month.' }) +
        '<p class="dsub">One line per account, dated ' + esc(usDay(lastDay(m))) + '. QuickBooks Online can import it as a journal entry, or give it to your accountant. “Payments to match” is money from sales less refunds, labels and fees: match it to the bank, card and Shopify payout statements.</p>' +
        '<div class="acts">' + btn('Print summary', 'finprint|' + m, 'primary') + (inMacApp() ? '' : btn('Download journal (CSV)', 'fincsv|' + m)) + btn('Copy journal', 'fincopy|' + m) + '</div>' +
        (inMacApp() ? '<p class="dsub">Copy journal puts it on the clipboard as CSV: paste it into Numbers, Excel or an email. To get the file itself, open POWCHEE OS in a browser.</p>' : ''), { half: 1 });
    }
    if (m >= thisMonth()) return '';
    var first = openPastMonths()[0], f = finData(m).f, missing = Number(f.labels_missing);
    var h = '<p class="dsub">Closing saves this month’s numbers and its journal for good. After that nothing can be dated into ' + esc(monthName(m)) + ': a late correction is recorded today, with a note saying which month it belongs to.</p>';
    if (first && first < m) return card('Close ' + monthName(m), 'Months close in order', h + '<p class="dsub"><b>Close ' + esc(monthName(first)) + ' first.</b></p><div class="acts">' + btn('Go to ' + monthName(first), 'finmonthgo|' + first) + '</div>', { half: 1 });
    if (missing) h += '<p class="dsub"><b>' + esc(missing + (missing === 1 ? ' box has' : ' boxes have') + ' no label cost.') + '</b> Type it on the box under Orders, or set your usual cost for that carrier on the Shipping page. ' + btn('Labels', 'open|fin:' + m + '~label') + '</p>';
    if (Number(f.labels_estimated)) h += '<p class="dsub">' + esc(f.labels_estimated + (Number(f.labels_estimated) === 1 ? ' label uses' : ' labels use') + ' your usual carrier cost. That’s fine to close with; type the real cost on the box first if you have it.') + '</p>';
    return card('Close ' + monthName(m), missing ? 'Not ready yet' : 'Ready when you are', h + '<form class="f" data-form="finclose|' + m + '">' + lab('Note (optional)', '<input class="field" name="note" placeholder="e.g. Checked against the bank statement">') +
      '<div class="acts"><button class="btn primary" type="submit"' + (missing ? ' disabled' : '') + '>Close ' + esc(monthName(m)) + '</button></div></form>', { half: 1 });
  }
  function homeCloseCard() {
    var list = openPastMonths(); if (!list.length) return '';
    var m = list[0];
    return card('Close ' + monthName(m), monthName(m) + ' is over', '<p class="dsub">Check its numbers on the Finance page, then close it. Closing saves them for good and makes the journal for your accountant or QuickBooks.' + (list.length > 1 ? ' ' + esc((list.length - 1) + ' more ' + (list.length === 2 ? 'month waits' : 'months wait') + ' after it.') : '') + '</p><div class="acts">' + btn('Open ' + monthName(m), 'finmonthgo|' + m, 'primary') + '</div>', { half: 1 });
  }
  function finSheetHtml(c) {
    var e = esc, n = c.numbers || {}, f = Object.assign({}, FIN_ZERO, n.summary || {}), j = c.journal || [];
    var tr = function (a, b, strong) { return '<tr' + (strong ? ' class="b"' : '') + '><td>' + e(a) + '</td><td class="n">' + e(b) + '</td></tr>'; };
    var dr = j.reduce(function (a, x) { return a + Number(x.debit); }, 0), cr = j.reduce(function (a, x) { return a + Number(x.credit); }, 0);
    return '<!doctype html><html><head><meta charset="utf-8"><title>POWCHEE ' + e(monthName(c.month)) + '</title><style>' +
      'body{font:11px -apple-system,Helvetica,Arial,sans-serif;margin:24px;color:#111}h1{font-size:18px;margin:0 0 2px}h2{font-size:12px;margin:14px 0 4px;text-transform:uppercase;letter-spacing:.05em;color:#555}' +
      '.cols{display:flex;gap:24px}.cols>div{flex:1}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ccc;padding:3px 5px;text-align:left}th{background:#f1f1f1}.n{text-align:right;white-space:nowrap}tr.b td{font-weight:700}' +
      '.np{margin-bottom:12px}@media print{.np{display:none}body{margin:0}}@page{margin:12mm}</style></head><body>' +
      '<p class="np"><button onclick="window.print()">Print or save as PDF</button></p>' +
      '<h1>POWCHEE · ' + e(monthName(c.month)) + '</h1><div>Closed ' + e(new Date(c.closed_at).toLocaleString()) + (c.closed_by_email ? ' by ' + e(c.closed_by_email) : '') + (c.note ? ' · ' + e(c.note) : '') + '</div>' +
      '<div class="cols"><div><h2>The month</h2><table>' + tr('Sales (after ' + money(f.refunds) + ' refunded)', money(f.sales)) + tr('Cost of the pouches', money(f.product_cost)) + tr('Gross margin · ' + pct(f.gross_margin, f.sales), money(f.gross_margin), true) +
        tr('Box supplies', money(f.supplies_cost)) + tr('Labels', money(f.label_cost)) + tr('Payment fees', money(f.fees)) + tr('After shipping and fees · ' + pct(f.margin_after_shipping, f.sales), money(f.margin_after_shipping), true) +
        tr('Samples and giveaways', money(f.samples_cost)) + tr('Write-offs', money(f.write_offs)) + tr('Labels for other packages', money(f.other_shipping)) + tr('Cost differences', money(f.cost_differences)) +
        tr('Pouches sold · orders', num(f.pouches_sold) + ' · ' + f.orders) + '</table>' +
        '<h2>Stock value</h2><table><tr><th>Account</th><th class="n">Start</th><th class="n">End</th></tr>' + (n.stock || []).map(function (r) { return '<tr><td>' + e(acctName(r.account)) + '</td><td class="n">' + e(money(r.start_value)) + '</td><td class="n">' + e(money(r.end_value)) + '</td></tr>'; }).join('') +
        (Number(n.packed_not_shipped) ? '<tr><td>Packed, not shipped</td><td></td><td class="n">' + e(money(n.packed_not_shipped)) + '</td></tr>' : '') + '</table></div>' +
      '<div><h2>Journal · ' + e(usDay(lastDay(c.month))) + '</h2><table><tr><th>Account</th><th class="n">Debit</th><th class="n">Credit</th></tr>' + j.map(function (x) { return '<tr><td>' + e(x.name) + '</td><td class="n">' + (Number(x.debit) ? e(money(x.debit)) : '') + '</td><td class="n">' + (Number(x.credit) ? e(money(x.credit)) : '') + '</td></tr>'; }).join('') +
        '<tr class="b"><td>Total</td><td class="n">' + e(money(dr)) + '</td><td class="n">' + e(money(cr)) + '</td></tr></table>' +
        '<h2>By product</h2><table><tr><th>Product</th><th class="n">Pouches</th><th class="n">Sales</th><th class="n">Margin</th></tr>' + (n.products || []).map(function (x) { return '<tr><td>' + e((item(x.item_id) || {}).code || '?') + '</td><td class="n">' + e(num(x.pouches)) + '</td><td class="n">' + e(money(x.sales)) + '</td><td class="n">' + e(x.margin_pct != null ? trimNum(x.margin_pct, 1) + '%' : '—') + '</td></tr>'; }).join('') + '</table>' +
        '<h2>By channel</h2><table><tr><th>Channel</th><th class="n">Sales</th><th class="n">Margin</th></tr>' + (n.channels || []).map(function (x) { return '<tr><td>' + e(chan(x.channel)) + '</td><td class="n">' + e(money(x.sales)) + '</td><td class="n">' + e(signed(x.margin)) + '</td></tr>'; }).join('') + '</table></div></div></body></html>';
  }
  Object.assign(A, {
    finmonthgo: function (m) { ui.finMonth = m; A.go('finance'); },
    finprint: function (m) {
      var c = finClosed(m); if (!c) return;
      var w = window.open('', '_blank'); if (!w) return toast('Allow pop-ups for POWCHEE OS to open the summary.', true);
      w.document.write(finSheetHtml(c)); w.document.close();
    },
    fincsv: function (m) {
      var c = finClosed(m); if (!c) return;
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([journalCsv(c)], { type: 'text/csv' })); a.download = 'POWCHEE-journal-' + m.slice(0, 7) + '.csv';
      document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    },
    fincopy: async function (m) {
      var c = finClosed(m); if (!c) return;
      try { await navigator.clipboard.writeText(journalCsv(c)); toast('Journal copied. Paste it into a spreadsheet or an email to your accountant.'); } catch (e) { toast('Couldn’t copy. Use Download journal instead.', true); }
    }
  });
  Object.assign(SUBMIT, {
    finclose: async function (el, m) {
      if (!confirm('Close ' + monthName(m) + '? Its numbers and journal are saved for good, and nothing can be dated into it afterwards. This can’t be undone.')) return;
      var r = await write(sb.rpc('close_month', { p_month: m, p_note: val(el, 'note') || null }), 'Finance', ['month_closes']);
      if (r) toast(monthName(m) + ' is closed. Its journal is ' + money(r.debits) + ' each side.');
    }
  });
  function thisMonth() { return localDate().slice(0, 7) + '-01'; }
  function finMonth() { return ui.finMonth || thisMonth(); }
  function monthName(m) { var p = m.split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, 1).toLocaleDateString([], { month: 'long', year: 'numeric' }); }
  function finMonthList() {
    var seen = {}; [thisMonth()].concat(S.finance_months.map(function (x) { return x.month; }), S.stock_rollforward.map(function (x) { return x.month; })).forEach(function (m) { if (m) seen[m] = 1; });
    return Object.keys(seen).sort().reverse();
  }
  function pct(a, b) { return Number(b) > 0 ? trimNum(100 * Number(a) / Number(b), 1) + '%' : '—'; }
  function signed(n) { n = Number(n) || 0; return Math.abs(n) < 0.005 ? money(0) : n < 0 ? '−' + money(-n) : money(n); }
  function acctName(code) { var a = S.finance_accounts.find(function (x) { return x.code === code; }); return a ? a.name : code; }
  async function finLoad(m) {
    if (finCache[m]) return finCache[m];
    var r = await sb.from('finance_lines').select('*').eq('month', m).limit(5000);
    if (r.error) { toast('Could not load the month: ' + r.error.message, true); return []; }
    finCache[m] = r.data; return r.data;
  }
  PAGES.push({ id: 'finance', grp: 'Finance', name: 'Finance', title: 'Finance', eyebrow: 'Finance', sub: 'What each month earned and what it cost. A sale counts when its box ships, at the cost of the lots in the box. Samples, write-offs and other packages are kept out of the product margin. Press a number to see what is behind it.', view: function () {
    var m = finMonth(), cl = finClosed(m), fd = finData(m), f = fd.f, now = m === thisMonth();
    var roll = fd.roll;
    var endValue = roll.reduce(function (a, r) { return a + Number(r.end_value); }, 0), stockNow = S.stock_on_hand.reduce(function (a, s) { return a + Number(s.value); }, 0);
    var pick = '<select class="field" data-fin aria-label="Month">' + finMonthList().map(function (x) { return opt(x, monthName(x), x === m); }).join('') + '</select>';
    var row = function (label, value, key, note, strong) {
      var v = (strong ? '<b>' : '') + esc(value) + (strong ? '</b>' : '');
      return '<div class="item"' + (key ? ' data-a="open|fin:' + m + '~' + key + '" style="cursor:pointer"' : '') + '><div>' + (strong ? '<b>' + esc(label) + '</b>' : esc(label)) + (note ? '<span class="m">' + esc(note) + '</span>' : '') + '</div><span>' + v + '</span></div>';
    };
    var lbl = [Number(f.labels_estimated) ? f.labels_estimated + ' estimated from your usual cost' : '', Number(f.labels_missing) ? f.labels_missing + ' with no cost yet' : ''].filter(Boolean).join(', ');
    var summary = row('Sales', money(f.sales), 'sales', num(f.pouches_sold) + ' pouches on ' + f.orders + (f.orders === 1 ? ' order' : ' orders') + ', with shipping charged' + (Number(f.refunds) ? ', after ' + money(f.refunds) + ' refunded' : '')) +
      (Number(f.refunds) ? row('Refunds', money(f.refunds), 'refunds', 'Already taken off sales') : '') +
      row('Cost of the pouches', signed(-f.product_cost), 'product', 'From the lots that went in the boxes, less pouches that came back and were kept') +
      row('Gross margin', money(f.gross_margin) + ' · ' + pct(f.gross_margin, f.sales), null, '', true) +
      row('Box supplies', signed(-f.supplies_cost), 'supplies') + row('Labels', signed(-f.label_cost), 'label', lbl) + row('Payment fees', signed(-f.fees), 'fee') +
      row('Margin after shipping and fees', signed(f.margin_after_shipping) + ' · ' + pct(f.margin_after_shipping, f.sales), null, '', true) +
      '<h4>Not in the margin above</h4>' + row('Samples and giveaways', money(f.samples_cost), 'samples', 'Sample orders with their mailers and labels, and stock given away') +
      row('Write-offs', money(f.write_offs), 'writeoff', 'Damage, rejected lots, expiry and count differences') + row('Labels for other packages', money(f.other_shipping), 'other', 'Ship something: lab samples, supplier returns') +
      (Number(f.cost_differences) ? row('Cost differences', signed(f.cost_differences), 'costdiff', 'Bills that changed the cost of stock already used') : '');
    var prods = fd.prods.slice().sort(function (a, b) { return Number(b.sales) - Number(a.sales); });
    var chans = fd.chans.slice().sort(function (a, b) { return Number(b.sales) - Number(a.sales); });
    var runs = fd.runs, made = {};
    runs.forEach(function (r) { var x = made[r.item_id] || (made[r.item_id] = { qty: 0, value: 0, recipe: r.recipe_cost, missing: r.recipe_missing_cost, over: [] }); x.qty += Number(r.good_qty); x.value += Number(r.good_qty) * Number(r.unit_cost || 0); if (r.over) x.over.push(r.code + ' +' + trimNum(r.over_pct, 1) + '%'); });
    var madeIds = Object.keys(made).sort(function (a, b) { return ((item(a) || {}).code || '') < ((item(b) || {}).code || '') ? -1 : 1; });
    var packed = S.box_costs.filter(function (b) { return !b.shipped_on; }).reduce(function (a, b) { return a + Number(b.product_cost) + Number(b.supplies_cost); }, 0);
    var other = function (r) { return Number(r.starting) + Number(r.landed) + Number(r.run_undone) + Number(r.cost_fix) + Number(r.moved) + Number(r.unclassified); };
    var flagRuns = runs.filter(function (r) { return r.over; }).length;
    return '<div class="row" style="margin-bottom:12px"><label style="max-width:260px">Month ' + pick + '</label></div>' +
      kpis([['Sales', money(f.sales), Number(f.refunds) ? 'After ' + money(f.refunds) + ' refunded' : num(f.pouches_sold) + ' pouches'], ['Gross margin', pct(f.gross_margin, f.sales), money(f.gross_margin) + ' after the pouches'],
        ['After shipping and fees', pct(f.margin_after_shipping, f.sales), signed(f.margin_after_shipping)], ['Stock value', money(endValue), now ? 'Now' : 'At the end of ' + monthName(m).split(' ')[0]]]) +
      '<div class="grid">' + card(monthName(m) + (cl ? ' · closed' : ''), cl ? 'Saved when the month was closed. Press a line to see what is behind it today' : 'Press a line to see the orders and movements behind it', summary, { half: 1, tools: cl ? pill('Closed', 'ok') : '' }) + closeCard(m) +
      card('Stock value', now ? 'This month so far, by account' : 'Start of the month to the end, by account', tbl(['Account', 'Start', 'Bought', 'Made and used', 'Sold', 'Samples', 'Written off', 'Other', 'End'], roll.map(function (r) {
        return [acctName(r.account), money(r.start_value), signed(r.bought), signed(Number(r.made) + Number(r.used)), signed(r.sold), signed(r.samples), signed(r.written_off), signed(other(r)), money(r.end_value)];
      }), { empty: 'No stock movements yet.' }) + (now ? '<p class="dsub">' + esc((Math.abs(endValue - stockNow) < 0.005 ? 'Ties to the Stock page: ' : 'The Stock page shows ') + money(stockNow) + '. ' + (packed ? money(packed) + ' is packed in boxes that haven’t shipped: off the shelf, not sold yet.' : '')) + '</p>' : cl && Number(cl.numbers.packed_not_shipped) ? '<p class="dsub">' + esc(money(cl.numbers.packed_not_shipped) + ' was packed in boxes that hadn’t shipped at the end of the month.') + '</p>' : '') +
        '<p class="dsub">Other: starting stock, freight added by bills, cost fixes and undone runs. Moving stock between bins changes nothing.</p>', { half: 1 }) +
      card('By product', 'Before shipping, supplies and fees, which are per box', tbl(['Product', 'Pouches', 'Sales', 'Cost', 'Margin per pouch', 'Margin'], prods.map(function (x) {
        var i = item(x.item_id) || {}; return [i.code || '?', num(x.pouches), money(x.sales), money(x.product_cost), x.margin_per_pouch != null ? money(x.margin_per_pouch) : '—', x.margin_pct != null ? trimNum(x.margin_pct, 1) + '%' : '—'];
      }), { empty: 'Nothing sold this month.', open: function (k) { return 'item:' + prods[k].item_id; } }), { half: 1 }) +
      card('By channel', 'After the pouches, shipping, supplies and fees', tbl(['Channel', 'Orders', 'Pouches', 'Sales', 'Pouches cost', 'Shipping and fees', 'Margin'], chans.map(function (x) {
        return [chan(x.channel), String(x.orders), num(x.pouches), money(x.sales), money(x.product_cost), money(x.shipping_and_fees), signed(x.margin) + ' · ' + (x.margin_pct != null ? trimNum(x.margin_pct, 1) + '%' : '—')];
      }), { empty: 'Nothing sold this month.' }), { half: 1 }) +
      card('Cost to make', flagRuns ? flagRuns + (flagRuns === 1 ? ' run' : ' runs') + ' cost more than ' + trimNum((S.finance_settings[0] || {}).batch_over_pct || 10, 1) + '% over the recipe' : 'What this month’s runs really cost per unit, beside the recipe', tbl(['Made', 'Units', 'Actual each', 'Recipe each', 'Difference', ''], madeIds.map(function (id) {
        var x = made[id], i = item(id) || {}, avg = x.qty ? x.value / x.qty : null;
        return [i.code || '?', num(x.qty), avg != null ? money(avg, 4) : '—', x.recipe != null ? money(x.recipe, 4) + (x.missing ? ' *' : '') : '—', avg != null && Number(x.recipe) > 0 ? (avg >= Number(x.recipe) ? '+' : '−') + trimNum(Math.abs(100 * (avg / Number(x.recipe) - 1)), 1) + '%' : '—', R(x.over.length ? pill(x.over.join(', '), 'warn') : '')];
      }), { empty: 'No runs finished this month.' }) + (madeIds.some(function (id) { return made[id].missing; }) ? '<p class="dsub">* Part of the recipe has no cost yet, so the recipe figure is low.</p>' : '') +
        '<p class="dsub">The recipe cost is today’s. A run far over it usually means lower yield, more waste or a price change.</p>', { half: 1 }) + '</div>';
  } });
  // What is behind one number: the lines of that month, newest order first.
  D.fin = function (arg) {
    var p = (arg || '').split('~'), m = p[0], key = p[1], k = FIN_KEYS[key]; if (!k) return head('Finance', '', 'Not found.');
    var lines = finCache[m];
    if (!lines) { finLoad(m).then(render); return head(k[0] + ' · ' + monthName(m), '', 'Loading…'); }
    var rows = lines.map(function (l) { return { l: l, v: k[1](l) }; }).filter(function (x) { return Math.abs(x.v) >= 0.005; }).sort(function (a, b) { return (a.l.ref || '') < (b.l.ref || '') ? -1 : (a.l.ref || '') > (b.l.ref || '') ? 1 : 0; });
    var total = rows.reduce(function (a, x) { return a + x.v; }, 0);
    return head(k[0] + ' · ' + monthName(m), '', money(total) + ' from ' + rows.length + (rows.length === 1 ? ' line' : ' lines')) +
      tbl(['What', 'Kind', 'Product', 'Qty', 'Amount'], rows.map(function (x) {
        var l = x.l, i = l.item_id ? item(l.item_id) : null;
        return [l.ref || '—', FIN_LINE[l.line] + (l.line === 'label' && l.note === 'usual' ? ' (estimate)' : l.line === 'label' && l.note === 'missing' ? ' (no cost yet)' : ''), i ? i.code : '—', Number(l.qty) ? num(l.qty) : '—', signed(x.v)];
      }), { empty: 'Nothing this month.', open: function (n) { var l = rows[n].l; return l.order_id ? 'order:' + l.order_id : null; } });
  };
  document.addEventListener('change', function (e) { if (e.target.hasAttribute && e.target.hasAttribute('data-fin')) { ui.finMonth = e.target.value; e.target.blur(); render(); } });

  /* ---------------------------------------------------------------- creators (phase 7a, step 1) */
  // Records only: who they are, their accounts, and numbers someone saw, each with where it came from. Nothing is sent
  // to anyone from here. Two accounts become one creator only when Adam says so.
  var CR_AFTER = ['creators', 'creator_accounts', 'creator_posts', 'creator_metrics', 'creator_latest', 'creator_scores', 'creator_explorer', 'creator_account_stats', 'creator_outreach'];
  var CR_PLATFORMS = [['instagram', 'Instagram', 'IG'], ['tiktok', 'TikTok', 'TT'], ['youtube', 'YouTube', 'YT'], ['facebook', 'Facebook', 'FB'], ['pinterest', 'Pinterest', 'PIN'], ['other', 'Other', '']];
  var CR_METRICS = [['followers', 'Followers', 'count'], ['median_views', 'Median views', 'count'], ['avg_views', 'Average views', 'count'], ['median_likes', 'Median likes', 'count'], ['avg_likes', 'Average likes', 'count'],
    ['median_comments', 'Median comments', 'count'], ['avg_comments', 'Average comments', 'count'], ['follower_er', 'Engagement per follower', 'percent'], ['view_er', 'Engagement per view', 'percent'],
    ['substantive_comment_rate', 'Real comments (share)', 'percent'], ['posts_per_week', 'Posts per week', 'per_week'], ['audience_in_us', 'Audience in the US', 'percent'], ['audience_adult', 'Audience 18 and over', 'percent']];
  var CR_SOURCES = [['public_observation', 'Seen on their public profile or posts'], ['screenshot', 'From a screenshot you took'], ['creator_report', 'From the creator (media kit, screenshot)'], ['manual', 'Typed in, source in the note'], ['licensed_estimate', 'A licensed tool’s estimate'], ['connected', 'A connected account']];
  var CR_FORMATS = [['reel', 'Reel'], ['video', 'Video'], ['short', 'Short'], ['long_video', 'Long video'], ['carousel', 'Carousel'], ['photo', 'Photo'], ['story', 'Story'], ['other', 'Other']];
  var crDraft = null, ciDraft = null;
  function crActive() { return S.creators.filter(function (c) { return !c.merged_into && c.status === 'active'; }).sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; }); }
  function crAccounts(id) { return S.creator_accounts.filter(function (a) { return a.creator_id === id && a.status === 'active'; }).sort(function (a, b) { return a.platform < b.platform ? -1 : 1; }); }
  function crPf(p, i) { var x = CR_PLATFORMS.find(function (y) { return y[0] === p; }); return x ? x[i || 1] : p; }
  function crLatest(accountId, metric) { return S.creator_latest.find(function (m) { return m.account_id === accountId && m.metric === metric; }) || null; }
  function crMetricName(k) { var x = CR_METRICS.find(function (y) { return y[0] === k; }); return x ? x[1] : k; }
  function crValue(m) { return m.unit === 'percent' ? trimNum(m.value, 2) + '%' : num(m.value); }
  function crFollowers(c) { return crAccounts(c.id).map(function (a) { var m = crLatest(a.id, 'followers'); return crPf(a.platform, 2) + ' ' + (m ? Number(m.value).toLocaleString() : '—'); }).join(' · '); }
  function crWhere(c) { return [c.lives_city, c.lives_state].filter(Boolean).join(', ') || '—'; }
  // "https://…" or "tiktok @handle" or "@handle" (with the default platform), one per line.
  function crReadLines(text, dflt) {
    return String(text || '').split(/\r?\n|,(?=\s*(?:https?:|@|instagram|tiktok|youtube|facebook|pinterest))/).map(function (s) { return s.trim(); }).filter(Boolean).map(function (s) {
      var m = /^(instagram|tiktok|youtube|facebook|pinterest|ig|tt|yt|fb)\s+@?(\S+)$/i.exec(s);
      if (m) return { platform: { ig: 'instagram', tt: 'tiktok', yt: 'youtube', fb: 'facebook' }[m[1].toLowerCase()] || m[1].toLowerCase(), handle: m[2] };
      if (/^@/.test(s) && dflt) return { platform: dflt, handle: s };
      return { link: s };
    });
  }
  // The Explorer: filters and sort live in the link (#creators?goal=ugc&pf=tiktok…), so saved views and the back button work.
  var CR_SCORE_AFTER = ['creator_scores', 'creator_explorer', 'creator_account_stats'];
  var CR_GOALS = [['ugc', 'Content (UGC)', 'UGC', 'Making content for ads and posts'], ['distribution', 'Reach', 'Reach', 'Showing POWCHEE to their audience'], ['endorsement', 'Endorsement', 'Endorse', 'A genuine recommendation']];
  var CR_CONF = { high: 3, medium: 2, low: 1 };
  var CR_KNOWN = { collaboration: 'known after working together', trial: 'known after they try POWCHEE' };
  var CR_CHECKS = [['brand_safety', 'Brand safety', 'Pass: nothing in their content or deals that makes them a poor fit for POWCHEE.'], ['child_content', 'Children in their content', 'Pass: no children shown without clear consent. Record nothing about the children themselves.'], ['adult', 'An adult running their own account', 'Pass: they present as an adult and run the account themselves. Never an account run for or centred on a child.']];
  var CR_BLOCKS = { do_not_contact: 'Do not contact', brand_safety: 'Brand safety isn’t a pass', child_content: 'Children check isn’t a pass', adult: 'No evidence the audience is adults' };
  var CR_SORTS = [['score', 'Score for the goal'], ['followers', 'Followers'], ['views', 'Median views'], ['avgviews', 'Average views'], ['likes', 'Average likes'], ['comments', 'Average comments'], ['er', 'Engagement per follower'], ['name', 'Name']];
  var CR_SRC = { creator_report: 'from the creator', licensed_estimate: 'licensed estimate', connected: 'connected', public_observation: 'seen publicly', manual: 'typed in', official_lookup: 'official look-up', screenshot: 'from a screenshot' };
  function crK(n) { if (n == null || n === '') return '—'; n = Number(n); return n >= 1e6 ? trimNum(n / 1e6, 1) + 'M' : n >= 1e4 ? trimNum(n / 1e3, 0) + 'k' : n >= 1e3 ? trimNum(n / 1e3, 1) + 'k' : String(Math.round(n)); }
  function crParse(s) { var o = {}; new URLSearchParams(s || '').forEach(function (v, k) { if (v !== '') o[k] = v; }); return o; }
  function crQ() { var h = location.hash.slice(1), i = h.indexOf('?'); return crParse(i >= 0 ? h.slice(i + 1) : ''); }
  function crQs(o) { var p = new URLSearchParams(); Object.keys(o).sort().forEach(function (k) { if (o[k] !== '' && o[k] != null) p.set(k, o[k]); }); return p.toString(); }
  function crSetQ(o, push) { var s = crQs(o), url = '#creators' + (s ? '?' + s : ''); if (location.hash !== url) history[push ? 'pushState' : 'replaceState'](null, '', url); render(); }
  function crEx(id) { return S.creator_explorer.find(function (e) { return e.creator_id === id; }) || {}; }
  function crScore(id, g) { return S.creator_scores.find(function (s) { return s.creator_id === id && s.score === g; }) || null; }
  // The numbers for a creator: from their account with the most median views (on one platform, when one is chosen).
  function crNums(id, pf) {
    var a = S.creator_account_stats.filter(function (s) { return s.creator_id === id && (!pf || s.platform === pf); });
    a.sort(function (x, y) { return (y.median_views == null ? -1 : Number(y.median_views)) - (x.median_views == null ? -1 : Number(x.median_views)) || (y.followers == null ? -1 : Number(y.followers)) - (x.followers == null ? -1 : Number(x.followers)); });
    var f = a.filter(function (s) { return s.followers != null; }).map(function (s) { return Number(s.followers); });
    return { acct: a[0] || {}, followers: f.length ? Math.max.apply(null, f) : null, all: a };
  }
  function crBlocks(e, goal) { var b = (e.blocks || []).slice(); if (goal === 'distribution' && e.audience_adult == null) b.push('adult'); return b; }
  function crRows(q) {
    var goal = q.goal || 'ugc', pf = q.pf || '', text = (q.q || '').toLowerCase(), states = (q.st || '').toUpperCase().split(/[\s,]+/).filter(Boolean);
    var n = function (k) { return q[k] == null || q[k] === '' ? null : poN(q[k]); };
    var pass = function (v, min, max, unk) { if (min == null && max == null) return true; if (v == null) return !!unk; v = Number(v); return (min == null || v >= min) && (max == null || v <= max); };
    return crActive().map(function (c) {
      var x = crNums(c.id, pf), s = crScore(c.id, goal);
      return { c: c, a: x.acct, all: x.all, followers: x.followers, e: crEx(c.id), s: s, score: s && s.value != null ? Number(s.value) : null };
    }).filter(function (r) {
      var c = r.c, a = r.a, dnc = q.dnc || 'hide';
      if (pf && !crAccounts(c.id).some(function (x) { return x.platform === pf; })) return false;
      if (text && (c.name + ' ' + crAccounts(c.id).map(function (x) { return x.handle; }).join(' ') + ' ' + crWhere(c)).toLowerCase().indexOf(text) < 0) return false;
      if (states.length && states.indexOf(c.lives_state || '') < 0) return false;
      if ((dnc === 'hide' && c.do_not_contact) || (dnc === 'only' && !c.do_not_contact)) return false;
      if (q.rdy && crBlocks(r.e, goal).length) return false;
      if (q.stg && ((orRow(c.id) || {}).stage || 'never_contacted') !== q.stg) return false;
      return pass(r.e.audience_us, n('aus'), null, q.ausu) && pass(r.followers, n('fmin'), n('fmax'), q.fu) && pass(a.median_views, n('mv'), null, q.mvu) && pass(a.avg_views, n('av'), null, q.avu) &&
        pass(a.avg_likes, n('al'), null, q.alu) && pass(a.avg_comments, n('ac'), null, q.acu) && pass(r.score, n('smin'), null, q.su);
    });
  }
  function crSort(rows, q) {
    var k = q.sort || 'score';
    var v = function (r) { return k === 'score' ? r.score : k === 'followers' ? r.followers : k === 'views' ? r.a.median_views : k === 'avgviews' ? r.a.avg_views : k === 'likes' ? r.a.avg_likes : k === 'comments' ? r.a.avg_comments : k === 'er' ? r.a.follower_er : null; };
    var nm = function (x, y) { return x.c.name.toLowerCase() < y.c.name.toLowerCase() ? -1 : x.c.name.toLowerCase() > y.c.name.toLowerCase() ? 1 : 0; };
    return rows.sort(function (x, y) {
      if (k === 'name') return nm(x, y);
      var vx = v(x), vy = v(y);
      if (vx == null && vy != null) return 1;
      if (vy == null && vx != null) return -1;
      if (vx != null && vy != null && Number(vx) !== Number(vy)) return Number(vy) - Number(vx);
      var cx = x.s ? CR_CONF[x.s.confidence] || 0 : 0, cy = y.s ? CR_CONF[y.s.confidence] || 0 : 0;
      return cy - cx || nm(x, y);
    });
  }
  function crScoreCell(s) {
    if (!s || s.value == null) return R('<span class="m" title="Not enough data">—</span>');
    return R('<b>' + esc(String(Math.round(s.value))) + '</b> <span class="m" title="' + esc(s.coverage + '% of the weight is known' + (s.provisional ? '; provisional' : '')) + '">' + esc(s.confidence) + (s.provisional ? '*' : '') + '</span>');
  }
  function crReadyCell(e, goal) {
    var b = crBlocks(e, goal);
    if (!b.length) return R(pill('Ready', 'ok'));
    var bad = b.indexOf('do_not_contact') >= 0 || e.brand_safety === 'fail' || e.child_content === 'fail';
    return R('<span title="' + esc(b.map(function (k) { return CR_BLOCKS[k]; }).join('; ')) + '">' + pill(b.indexOf('do_not_contact') >= 0 ? 'Do not contact' : bad ? 'Failed a check' : 'Not checked yet', bad ? 'bad' : 'warn') + '</span>');
  }
  function crFollowersText(r, pf) {
    if (pf) return crK(r.followers);
    var by = {}; r.all.forEach(function (s) { if (s.followers != null) by[s.platform] = Math.max(by[s.platform] || 0, Number(s.followers)); });
    var t = Object.keys(by).sort().map(function (p) { return crPf(p, 2) + ' ' + crK(by[p]); }).join(' · ');
    return t || '—';
  }
  PAGES.push({ id: 'creators', grp: 'Marketing', name: 'Creators', title: 'Creators', eyebrow: 'Marketing', sub: 'Find creators by what you’ve seen and rated. Three scores, one per job: making content, reaching people and a genuine recommendation. Unknown numbers stay unknown. Nothing is sent to anyone from here.', view: function () {
    var q = crQ(), goal = q.goal || 'ugc', g = CR_GOALS.find(function (x) { return x[0] === goal; }) || CR_GOALS[0], pf = q.pf || '';
    var all = crActive(), rows = crSort(crRows(q), q);
    var views = S.creator_saved_views.filter(function (v) { return v.status === 'active'; }).sort(function (a, b) { return a.sort - b.sort || (a.name < b.name ? -1 : 1); });
    var cur = crQs(q), on = views.find(function (v) { return crQs(crParse(v.query)) === cur; });
    var last = ui.crView && views.find(function (v) { return v.id === ui.crView; });
    var dnc = all.filter(function (c) { return c.do_not_contact; }).length, ready = rows.filter(function (r) { return !crBlocks(r.e, goal).length; }).length;
    var sel = function (k, list, dflt) { return '<select class="field" data-crf="' + k + '" aria-label="' + esc(k) + '">' + list.map(function (x) { return opt(x[0], x[1], (q[k] || dflt) === x[0]); }).join('') + '</select>'; };
    var numf = function (k, label, unk, ph) {
      return '<div style="flex:1;min-width:130px"><label>' + esc(label) + '<input class="field" data-crf="' + k + '" inputmode="decimal" placeholder="' + esc(ph || 'Any') + '" value="' + esc(q[k] || '') + '"></label>' +
        (unk ? '<label class="ck" style="font-weight:400"><input type="checkbox" data-crf="' + unk + '"' + (q[unk] ? ' checked' : '') + '> or unknown</label>' : '') + '</div>';
    };
    var filters = '<div class="f"><div class="row" style="flex-wrap:wrap;gap:6px">' + views.map(function (v) { return btn(v.name, 'crview|' + v.id, on && on.id === v.id ? 'primary' : ''); }).join('') + btn('Clear filters', 'crclear') + '</div>' +
      '<div class="row" style="flex-wrap:wrap">' +
      '<label style="flex:1;min-width:150px">Goal' + sel('goal', CR_GOALS.map(function (x) { return [x[0], x[1]]; }), 'ugc') + '</label>' +
      '<label style="flex:1;min-width:120px">Platform' + sel('pf', [['', 'Any']].concat(CR_PLATFORMS.map(function (p) { return [p[0], p[1]]; })), '') + '</label>' +
      '<label style="flex:1;min-width:150px">Sort by' + sel('sort', CR_SORTS, 'score') + '</label>' +
      '<label style="flex:2;min-width:180px">Find<input class="field" data-crf="q" data-crlive placeholder="A name, handle or place" value="' + esc(q.q || '') + '"></label></div>' +
      '<div class="row" style="flex-wrap:wrap">' +
      '<label style="flex:1;min-width:130px">Creator lives in<input class="field" data-crf="st" placeholder="States, e.g. IL, WI" value="' + esc(q.st || '') + '"></label>' +
      numf('aus', 'Audience in the US, at least %', 'ausu') +
      '<label style="flex:1;min-width:130px">Do not contact' + sel('dnc', [['hide', 'Hide them'], ['show', 'Show them too'], ['only', 'Only them']], 'hide') + '</label>' +
      '<label style="flex:1;min-width:130px">Outreach' + sel('stg', [['', 'Any']].concat(OR_STAGES.map(function (x) { return [x[0], x[1]]; })), '') + '</label>' +
      '<div style="flex:1;min-width:130px;align-self:end"><label class="ck"><input type="checkbox" data-crf="rdy"' + (q.rdy ? ' checked' : '') + '> Only ready for this goal</label></div></div>' +
      '<div class="row" style="flex-wrap:wrap">' + numf('fmin', 'Followers from', '', '') + numf('fmax', 'Followers up to', 'fu') + numf('mv', 'Median views, at least', 'mvu') + numf('av', 'Average views, at least', 'avu') +
      numf('al', 'Average likes, at least', 'alu') + numf('ac', 'Average comments, at least', 'acu') + numf('smin', g[2] + ' score, at least', 'su') + '</div>' +
      '<form class="f" data-form="crviewsave|x"><div class="row" style="margin-top:6px">' + (last && !on ? btn('Update “' + last.name + '” with these filters', 'crviewupd|' + last.id) : '') +
      (on ? btn('Remove “' + on.name + '”', 'crviewdel|' + on.id) : '<input class="field" name="name" placeholder="Name for these filters" aria-label="Name for these filters" style="flex:1"><button class="btn sm" type="submit">Save as a view</button>') + '</div></form></div>';
    var cols = ['Creator', 'Accounts', 'Lives in', 'Followers', 'Median views', 'Avg views', 'Avg likes / comments', 'Engagement', 'Audience in US'].concat(CR_GOALS.map(function (x) { return x[2] + (x[0] === goal ? ' ●' : ''); })).concat(['Outreach', '']);
    var table = tbl(cols, rows.map(function (r) {
      var a = r.a, e = r.e;
      return [r.c.name, crAccounts(r.c.id).map(function (x) { return crPf(x.platform, 2) || x.platform; }).join(' ') || '—', crWhere(r.c), crFollowersText(r, pf),
        R(a.median_views == null ? '—' : esc(crK(a.median_views)) + ' <span class="m">' + esc(a.views_posts ? a.views_posts + ' posts' : 'reading') + '</span>'),
        R(a.avg_views == null ? '—' : esc(crK(a.avg_views))),
        R(a.avg_likes == null && a.avg_comments == null ? '—' : esc(crK(a.avg_likes) + ' / ' + crK(a.avg_comments)) + ' <span class="m">median ' + esc(crK(a.median_likes) + ' / ' + crK(a.median_comments)) + (a.likes_posts ? ', ' + a.likes_posts + ' posts' : '') + '</span>'),
        a.follower_er == null ? '—' : trimNum(a.follower_er, 1) + '%',
        R(e.audience_us == null ? '—' : esc(trimNum(e.audience_us, 0) + '%') + ' <span class="m">' + esc(CR_SRC[e.audience_us_source] || '') + '</span>')]
        .concat(CR_GOALS.map(function (x) { return crScoreCell(crScore(r.c.id, x[0])); })).concat([R(orStage(orRow(r.c.id))), crReadyCell(e, goal)]);
    }), { empty: all.length ? 'No one matches these filters.' : 'No creators yet. Add one from a profile link, or import your list.', open: function (i) { return 'creator:' + rows[i].c.id; } });
    return kpis([['Shown', rows.length + ' of ' + all.length, g[1] + ' goal'], ['Ready for ' + g[1].toLowerCase(), String(ready), 'Nothing blocks them for this goal'], ['Do not contact', String(dnc), dnc ? 'Locked: no drafts for them' : 'Nobody']]) +
      '<div class="grid">' + card('Find creators', 'Filters are part of the link, so a saved view or the back button brings them back.', filters) +
      card('Creators', 'Sorted by ' + nameOf(CR_SORTS, q.sort || 'score').toLowerCase() + (q.sort && q.sort !== 'score' ? '' : ' (' + g[1].toLowerCase() + '), then confidence'),
        (q.view === 'cards' ? crGrid(rows, pf) : table) + '<p class="dsub">Scores run 0–100 from the parts that are known, with their confidence; * means provisional (reliability or product use isn’t known yet); — means not enough data. Numbers come from the account with the most median views' + (pf ? ' on ' + crPf(pf) : '') + ': up to 12 posts of one kind from the last 90 days, not counting posts marked not typical. Engagement = median (likes + comments) ÷ followers.</p>',
        { tools: '<span class="tabs" role="group" aria-label="Show as">' + ['table', 'cards'].map(function (v) { return '<button type="button" aria-pressed="' + ((q.view || 'table') === v) + '" aria-selected="' + ((q.view || 'table') === v) + '" data-a="crshow|' + v + '">' + (v === 'cards' ? 'Cards' : 'Table') + '</button>'; }).join('') + '</span>' + btn('Find creators', 'go|findcreators') + btn('Compare', 'crcmpopen') + btn('Score settings', 'open|crweights') + btn('+ Add creator', 'open|creator:new', 'primary') + btn('Import a list', 'open|creatorimport') }) + '</div>';
  } });
  document.addEventListener('change', function (e) {
    var t = e.target; if (!t || !t.hasAttribute) return;
    if (t.hasAttribute('data-crcmp')) { var i = Number(t.getAttribute('data-crcmp')); ui.crCmp = (ui.crCmp || []).slice(); ui.crCmp[i] = t.value || null; render(); return; }
    if (!t.hasAttribute('data-crf')) return;
    var q = crQ(), k = t.getAttribute('data-crf'); q[k] = t.type === 'checkbox' ? (t.checked ? '1' : '') : t.value.trim(); if (!q[k]) delete q[k];
    crSetQ(q, true);
  });
  document.addEventListener('input', function (e) {
    var t = e.target; if (!t.hasAttribute || !t.hasAttribute('data-crlive')) return;
    var q = crQ(), pos = t.selectionStart; q.q = t.value; if (!q.q) delete q.q; crSetQ(q, false);
    var f = $('[data-crlive]'); if (f) { f.focus(); f.setSelectionRange(pos, pos); }
  });
  window.addEventListener('popstate', function () { if (location.hash.slice(1).split('?')[0] === 'creators' && ui.page === 'creators') render(); });

  // A creator's three scores, with every part, its points and what it rests on.
  function crPartText(p) {
    var e = p.evidence;
    if (!e) return p.known_after ? 'Not known yet (' + CR_KNOWN[p.known_after] + ')' : 'Not known yet';
    if (p.kind === 'rating') return 'Rated ' + e.rating + ' of 5' + (e.note ? ': ' + e.note : '');
    if (e.source) return trimNum(e.value, 0) + '% (' + (CR_SRC[e.source] || e.source) + (e.on ? ', ' + usDate(e.on) : '') + ')';
    var v = p.part === 'engagement' ? trimNum(e.value, 2) + '%' : num(Math.round(e.value));
    return v + ' (' + (e.from === 'posts' ? e.posts + ' posts' : 'reading' + (e.posts ? ' of ' + e.posts + ' posts' : '')) + ', ' + crPf(e.platform, 2) + ' @' + e.handle + ')';
  }
  function crScoresHtml(c) {
    var e = crEx(c.id);
    return '<h4>Scores</h4>' + CR_GOALS.map(function (g) {
      var s = crScore(c.id, g[0]); if (!s) return '';
      var blocks = crBlocks(e, g[0]);
      var top = s.value == null ? 'Not enough data' : Math.round(s.value) + ' · ' + s.confidence + ' confidence · ' + s.coverage + '% of the weight known' + (s.provisional ? ' · provisional' : '');
      return '<details class="item" style="display:block"><summary><b>' + esc(g[1]) + '</b> <span class="m">' + esc(top) + '</span> ' + (blocks.length ? pill(blocks.indexOf('do_not_contact') >= 0 ? 'Do not contact' : 'Not ready', 'warn') : pill('Ready', 'ok')) + '</summary>' +
        '<p class="dsub" style="margin:4px 0">' + esc(g[3]) + '. ' + (blocks.length ? 'Not ready: ' + blocks.map(function (k) { return CR_BLOCKS[k].toLowerCase(); }).join('; ') + '. ' : '') + 'Weights version ' + s.version + '.</p>' +
        (s.parts || []).map(function (p) {
          return '<div style="display:flex;gap:8px;font-size:13px;padding:2px 0"><span style="flex:1">' + esc(p.label) + ' <span class="m">(' + esc(trimNum(p.weight, 1)) + ')</span><br><span class="m">' + esc(crPartText(p)) +
            (p.evidence && p.evidence.evidence ? '</span> <a href="' + esc(p.evidence.evidence) + '" target="_blank" rel="noopener">evidence</a><span>' : '') + '</span></span><b>' + (p.points == null ? '—' : esc(String(p.points))) + '</b></div>';
        }).join('') + '</details>';
    }).join('');
  }
  // Rating form: every rated part, grouped by score. Only the parts that change are saved, each as a new rating.
  function crRateHtml(c) {
    var ver = Math.max.apply(null, S.creator_score_parts.map(function (p) { return p.version; }).concat([0]));
    var parts = S.creator_score_parts.filter(function (p) { return p.version === ver && p.kind === 'rating'; });
    var cur = function (part) { var r = S.creator_reviews.filter(function (x) { return x.creator_id === c.id && x.part === part; }).sort(function (a, b) { return b.seq - a.seq; })[0]; return r ? r.rating : null; };
    return '<h4>Rate them</h4><form class="f" data-form="crrate|' + c.id + '">' + CR_GOALS.map(function (g) {
      return '<p class="dsub" style="margin:6px 0 2px"><b>' + esc(g[1]) + '</b></p>' + parts.filter(function (p) { return p.score === g[0]; }).sort(function (a, b) { return a.sort - b.sort; }).map(function (p) {
        var v = cur(p.part);
        return '<div class="row" style="align-items:center"><span style="flex:2;font-size:13px">' + esc(p.label) + (p.known_after ? ' <span class="m">(' + esc(CR_KNOWN[p.known_after]) + ')</span>' : '') + '</span>' +
          '<select class="field" name="r_' + esc(p.part) + '" data-was="' + (v == null ? '' : v) + '" aria-label="' + esc(p.label) + '" style="flex:1">' + opt('', 'Not rated', v == null) + [0, 1, 2, 3, 4, 5].map(function (n) { return opt(String(n), n + (n === 0 ? ' (none)' : n === 5 ? ' (excellent)' : ''), v === n); }).join('') + '</select></div>';
      }).join('');
    }).join('') + lab('What you looked at (note)', '<input class="field" name="note" placeholder="For example: 6 recent reels, lunchbox routine">') + lab('Link to it (optional)', '<input class="field" name="evidence" placeholder="https://…">') +
      '<p class="dsub" style="margin:0">Each change is kept as a new rating with this note. Rate reliability only after working together, and product use only after they’ve tried POWCHEE.</p><div class="acts"><button class="btn" type="submit">Save ratings</button></div></form>';
  }
  function crChecksHtml(c) {
    var cur = function (k) { return S.creator_checks.filter(function (x) { return x.creator_id === c.id && x.check === k; }).sort(function (a, b) { return b.seq - a.seq; })[0] || null; };
    return '<h4>Checks before working together</h4><form class="f" data-form="crcheck|' + c.id + '">' + CR_CHECKS.map(function (k) {
      var x = cur(k[0]);
      return '<div class="row" style="align-items:center"><span style="flex:2;font-size:13px"><b>' + esc(k[1]) + '</b><br><span class="m">' + esc(k[2]) + (x ? ' Last: ' + x.result + (x.note ? ' (' + x.note + ')' : '') + ', ' + when(x.created_at) : '') + '</span></span>' +
        '<select class="field" name="k_' + k[0] + '" data-was="' + (x ? x.result : '') + '" aria-label="' + esc(k[1]) + '" style="flex:1">' + opt('', 'Not checked', !x) + opt('pass', 'Pass', x && x.result === 'pass') + opt('fail', 'Fail', x && x.result === 'fail') + '</select></div>';
    }).join('') + lab('Note (needed for a fail)', '<input class="field" name="note">') + lab('Link (optional)', '<input class="field" name="evidence" placeholder="https://…">') +
      '<div class="acts"><button class="btn" type="submit">Save checks</button></div></form>';
  }
  function crStatsText(s) {
    if (!s || !s.sample_posts) return '';
    var grp = { short_video: 'short videos', image: 'photo posts', long_video: 'long videos', story: 'stories' }[s.format_group] || 'posts';
    return 'From ' + s.sample_posts + ' recent ' + grp + (s.left_out ? ' (' + s.left_out + ' not typical, left out)' : '') + ': median views ' + crK(s.median_views) + ' (average ' + crK(s.avg_views) + ')' +
      (s.median_likes != null ? ' · likes median ' + crK(s.median_likes) + ', average ' + crK(s.avg_likes) : '') + (s.median_comments != null ? ' · comments median ' + crK(s.median_comments) + ', average ' + crK(s.avg_comments) : '') +
      (s.follower_er != null && s.er_from === 'posts' ? ' · engagement ' + trimNum(s.follower_er, 2) + '% of followers' : '') + (s.view_er != null ? ', ' + trimNum(s.view_er, 2) + '% of views' : '');
  }

  // Score settings: the weights, in versions.
  D.crweights = function () {
    var ver = Math.max.apply(null, S.creator_score_parts.map(function (p) { return p.version; }).concat([0]));
    var parts = S.creator_score_parts.filter(function (p) { return p.version === ver; });
    var h = head('Score settings', pill('Version ' + ver), 'These weights are POWCHEE’s choice, not industry facts. Saving makes a new version; earlier versions stay as they were.');
    h += '<form class="f" data-form="crweights|' + ver + '">' + CR_GOALS.map(function (g) {
      var ps = parts.filter(function (p) { return p.score === g[0]; }).sort(function (a, b) { return a.sort - b.sort; });
      return '<p class="dsub" style="margin:8px 0 2px"><b>' + esc(g[1]) + '</b> · weights add up to ' + trimNum(ps.reduce(function (t, p) { return t + Number(p.weight); }, 0), 1) + '</p>' + ps.map(function (p) {
        return '<div class="row" style="align-items:center"><span style="flex:2;font-size:13px">' + esc(p.label) + (p.kind === 'metric' ? ' <span class="m">(' + (p.scale === 'log' ? 'full points at ' + num(p.full_at) + ', none at 100' : 'full points at ' + trimNum(p.full_at, 2) + (p.metric === 'median_views' ? '' : '%')) + ')</span>' : '') + '</span>' +
          '<input class="field qty" name="w_' + g[0] + '_' + p.part + '" value="' + esc(trimNum(p.weight, 2)) + '" inputmode="decimal" aria-label="Weight: ' + esc(p.label) + '" style="width:70px">' +
          (p.kind === 'metric' ? '<input class="field qty" name="f_' + g[0] + '_' + p.part + '" value="' + esc(trimNum(p.full_at, 2)) + '" inputmode="decimal" aria-label="Full points at: ' + esc(p.label) + '" style="width:90px">' : '<span style="width:90px"></span>') + '</div>';
      }).join('');
    }).join('') + lab('Why are they changing?', '<input class="field" name="note">') + '<div class="acts"><button class="btn primary" type="submit">Save as a new version</button></div></form>';
    h += '<h4>Versions</h4>' + S.creator_score_versions.slice().sort(function (a, b) { return b.version - a.version; }).map(function (v) {
      return '<div class="item"><div><b>Version ' + v.version + '</b><span class="m">' + esc(v.note + ' · ' + (v.created_by_email || 'set up') + ', ' + when(v.created_at)) + '</span></div></div>';
    }).join('');
    return h;
  };

  // Compare up to five creators side by side.
  D.crcompare = function () {
    var q = crQ(), goal = q.goal || 'ugc';
    if (!ui.crCmp) ui.crCmp = crSort(crRows(q), q).slice(0, 5).map(function (r) { return r.c.id; });
    var list = crActive(), ids = ui.crCmp.filter(function (id) { return id && by('creators', id); }), cs = ids.map(function (id) { return by('creators', id); });
    var h = head('Compare creators', '', 'Up to five side by side, starting with the top of your list. Unknown numbers show as —, never 0.');
    h += '<div class="row" style="flex-wrap:wrap">' + [0, 1, 2, 3, 4].map(function (i) { return '<select class="field" data-crcmp="' + i + '" aria-label="Creator ' + (i + 1) + '" style="flex:1;min-width:120px">' + opt('', '—', !ui.crCmp[i]) + list.map(function (c) { return opt(c.id, c.name, c.id === ui.crCmp[i]); }).join('') + '</select>'; }).join('') + '</div>';
    if (!cs.length) return h + '<p class="dsub">Choose creators above.</p>';
    var N = function (c) { return crNums(c.id, '').acct; }, E = function (c) { return crEx(c.id); };
    var rows = [['Lives in', function (c) { return crWhere(c); }], ['Accounts', function (c) { return crAccounts(c.id).map(function (a) { return crPf(a.platform, 2) + ' @' + a.handle; }).join(', ') || '—'; }],
      ['Followers', function (c) { return crFollowersText({ all: crNums(c.id, '').all }, ''); }],
      ['Median views', function (c) { var a = N(c); return a.median_views == null ? '—' : crK(a.median_views) + (a.views_posts ? ' (' + a.views_posts + ' posts)' : ' (reading)'); }],
      ['Average views', function (c) { return crK(N(c).avg_views); }],
      ['Likes: average / median', function (c) { var a = N(c); return a.avg_likes == null && a.median_likes == null ? '—' : crK(a.avg_likes) + ' / ' + crK(a.median_likes); }],
      ['Comments: average / median', function (c) { var a = N(c); return a.avg_comments == null && a.median_comments == null ? '—' : crK(a.avg_comments) + ' / ' + crK(a.median_comments); }],
      ['Engagement per follower', function (c) { var a = N(c); return a.follower_er == null ? '—' : trimNum(a.follower_er, 2) + '%'; }],
      ['Engagement per view', function (c) { var a = N(c); return a.view_er == null ? '—' : trimNum(a.view_er, 2) + '%'; }],
      ['Audience in the US', function (c) { var e = E(c); return e.audience_us == null ? '—' : trimNum(e.audience_us, 0) + '% (' + (CR_SRC[e.audience_us_source] || '') + ')'; }],
      ['Audience 18 and over', function (c) { var e = E(c); return e.audience_adult == null ? '—' : trimNum(e.audience_adult, 0) + '% (' + (CR_SRC[e.audience_adult_source] || '') + ')'; }]];
    CR_GOALS.forEach(function (g) {
      rows.push(['<b>' + g[1] + '</b>', function (c) { var s = crScore(c.id, g[0]); return !s || s.value == null ? 'Not enough data' : Math.round(s.value) + ' · ' + s.confidence + ' · ' + s.coverage + '% known' + (s.provisional ? ' · provisional' : ''); }, true]);
      var ps = (crScore(cs[0].id, g[0]) || {}).parts || [];
      ps.forEach(function (p) { rows.push(['  ' + p.label, function (c) { var s = crScore(c.id, g[0]), x = s && (s.parts || []).find(function (y) { return y.part === p.part; }); return !x || x.points == null ? '—' : String(x.points); }]); });
    });
    rows.push(['Ready for ' + (CR_GOALS.find(function (x) { return x[0] === goal; }) || CR_GOALS[0])[1].toLowerCase(), function (c) { var b = crBlocks(E(c), goal); return b.length ? 'No: ' + b.map(function (k) { return CR_BLOCKS[k].toLowerCase(); }).join('; ') : 'Yes'; }]);
    return h + '<div class="scroll"><table><thead><tr><th></th>' + cs.map(function (c) { return '<th>' + esc(c.name) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (r) { return '<tr><td>' + (r[2] ? r[0] : esc(r[0])) + '</td>' + cs.map(function (c) { return '<td>' + esc(r[1](c)) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
  };
  Object.assign(A, {
    crview: function (id) { var v = by('creator_saved_views', id); if (!v) return; ui.crView = id; crSetQ(crParse(v.query), true); },
    crclear: function () { var v = crQ().view; ui.crView = null; crSetQ(v ? { view: v } : {}, true); },
    crshow: function (v) { var q = crQ(); if (v === 'cards') q.view = 'cards'; else delete q.view; crSetQ(q, false); render(); },
    crcmpopen: function () { ui.crCmp = null; A.open('crcompare'); },
    crviewupd: async function (id) { var v = by('creator_saved_views', id); if (!v) return; if (await write(sb.from('creator_saved_views').update({ query: crQs(crQ()) }).eq('id', id), 'Creators', ['creator_saved_views'])) toast('“' + v.name + '” now uses these filters.'); },
    crviewdel: async function (id) { var v = by('creator_saved_views', id); if (!v || !confirm('Remove the view “' + v.name + '”? The creators stay; only the saved filters go.')) return; if (await write(sb.from('creator_saved_views').update({ status: 'archived' }).eq('id', id), 'Creators', ['creator_saved_views'])) { ui.crView = null; toast('View removed.'); } },
    crboost: async function (id) { var p = by('creator_posts', id); if (!p) return; if (await write(sb.from('creator_posts').update({ boosted: !p.boosted }).eq('id', id), 'Creators', ['creator_posts'].concat(CR_SCORE_AFTER))) toast(p.boosted ? 'Counted again.' : 'Left out of the numbers.'); }
  });
  Object.assign(SUBMIT, {
    crviewsave: async function (el) {
      var name = val(el, 'name'); if (!name) return toast('Give the view a name.', true);
      var r = await write(sb.from('creator_saved_views').insert({ name: name, query: crQs(crQ()), sort: S.creator_saved_views.length + 1 }).select().single(), 'Creators', ['creator_saved_views']);
      if (r) { ui.crView = r.id; toast('Saved “' + name + '”.'); }
    },
    crrate: async function (el, id) {
      var note = val(el, 'note') || null, ev = val(el, 'evidence') || null, rows = [];
      el.querySelectorAll('select[name^="r_"]').forEach(function (s) { if (s.value !== '' && s.value !== s.getAttribute('data-was')) rows.push({ creator_id: id, part: s.name.slice(2), rating: Number(s.value), note: note, evidence: ev }); });
      if (!rows.length) return toast('Nothing changed. Choose a rating first.', true);
      if (await write(sb.from('creator_reviews').insert(rows), 'Creators', ['creator_reviews'].concat(CR_SCORE_AFTER))) toast(rows.length + (rows.length === 1 ? ' rating' : ' ratings') + ' saved.');
    },
    crcheck: async function (el, id) {
      var note = val(el, 'note') || null, ev = val(el, 'evidence') || null, rows = [];
      el.querySelectorAll('select[name^="k_"]').forEach(function (s) { if (s.value !== '' && s.value !== s.getAttribute('data-was')) rows.push({ creator_id: id, check: s.name.slice(2), result: s.value, note: note, evidence: ev }); });
      if (!rows.length) return toast('Nothing changed.', true);
      if (rows.some(function (r) { return r.result === 'fail'; }) && !note) return toast('Say why it fails.', true);
      if (await write(sb.from('creator_checks').insert(rows), 'Creators', ['creator_checks'].concat(CR_SCORE_AFTER))) toast('Checks saved.');
    },
    crweights: async function (el, ver) {
      var parts = [], note = val(el, 'note');
      S.creator_score_parts.filter(function (p) { return p.version === Number(ver); }).forEach(function (p) {
        var w = poN(val(el, 'w_' + p.score + '_' + p.part)), f = p.kind === 'metric' ? poN(val(el, 'f_' + p.score + '_' + p.part)) : null;
        if (w == null || isNaN(w)) return;
        if (w !== Number(p.weight) || (p.kind === 'metric' && f != null && f !== Number(p.full_at))) parts.push(Object.assign({ score: p.score, part: p.part, weight: w }, p.kind === 'metric' && f != null ? { full_at: f } : {}));
      });
      if (!parts.length) return toast('Nothing changed.', true);
      if (!note) return toast('Say why the weights change.', true);
      var r = await write(sb.rpc('save_score_weights', { p_parts: parts, p_note: note }), 'Creators', ['creator_score_versions', 'creator_score_parts'].concat(CR_SCORE_AFTER));
      if (r) toast('Saved as version ' + r.version + '.');
    }
  });

  function crForm(c) {
    var d = crDraft;
    return '<form class="f" data-form="crsave|' + d.id + '" data-cr>' + lab('Name', '<input class="field" name="name" value="' + esc(d.name) + '">') +
      lab(c ? 'Add accounts (optional): profile links, one per line' : 'Profile links, one per line', '<textarea class="field" name="links" rows="3" placeholder="https://www.instagram.com/handle/&#10;tiktok @handle">' + esc(d.links) + '</textarea>') +
      '<p class="dsub" style="margin:0">Paste the link to their profile, not to a post. For just a handle, write the platform first: tiktok @handle.</p>' +
      '<div class="row"><label style="flex:2">Lives in (city)<input class="field" name="city" value="' + esc(d.city) + '"></label><label style="flex:1">State<input class="field" name="state" maxlength="2" autocapitalize="characters" value="' + esc(d.state) + '"></label></div>' +
      '<div class="row"><label style="flex:1">Who<select class="field" name="talent" aria-label="Who">' + [['creator', 'A creator'], ['founder', 'Founder'], ['staff', 'Staff']].map(function (t) { return opt(t[0], t[1], t[0] === d.talent); }).join('') + '</select></label>' +
      '<label style="flex:1">Also a customer<select class="field" name="customer" aria-label="Also a customer">' + opt('', 'No', !d.customer) + S.customers.filter(function (x) { return x.status === 'active'; }).map(function (x) { return opt(x.id, x.name, x.id === d.customer); }).join('') + '</select></label></div>' +
      lab('Notes', '<textarea class="field" name="notes" rows="2" placeholder="Business details only. Nothing about their children.">' + esc(d.notes) + '</textarea>') +
      '<div class="acts"><button class="btn primary" type="submit">' + (c ? 'Save' : 'Add creator') + '</button></div></form>';
  }
  function crStart(c) { return { id: c ? c.id : newId(), name: c ? c.name : '', links: '', city: c ? c.lives_city || '' : '', state: c ? c.lives_state || '' : '', talent: c ? c.talent : 'creator', customer: c ? c.customer_id || '' : '', notes: c ? c.notes || '' : '' }; }
  function crRead(f) { if (!crDraft || !f) return; ['name', 'links', 'city', 'state', 'talent', 'customer', 'notes'].forEach(function (k) { var x = f.querySelector('[name="' + k + '"]'); if (x) crDraft[k] = x.value; }); }
  D.creator = function (id) {
    if (id === 'new') { if (!crDraft || by('creators', crDraft.id)) crDraft = crStart(null); return head('New creator', '', 'Who they are and where to find them. Numbers come next, each with where you saw it.') + crForm(null); }
    var c = by('creators', id); if (!c) return head('Creator', '', 'Not found.');
    if (c.merged_into) { var k = by('creators', c.merged_into); return head(c.name, pill('Joined'), 'Joined into ' + (k ? k.name : 'another creator') + '.') + (k ? '<div class="acts">' + btn('Open ' + k.name, 'open|creator:' + k.id, 'primary') + '</div>' : ''); }
    if (!crDraft || crDraft.id !== id) crDraft = crStart(c);
    var accts = crAccounts(id), posts = S.creator_posts.filter(function (p) { return accts.some(function (a) { return a.id === p.account_id; }); }).sort(function (a, b) { return (b.posted_on || '') < (a.posted_on || '') ? -1 : 1; });
    var h = head(c.name, c.do_not_contact ? pill('Do not contact', 'bad') : '', [crWhere(c) !== '—' ? 'Lives in ' + crWhere(c) : '', c.talent !== 'creator' ? cap(c.talent) : ''].filter(Boolean).join(' · '));
    if (c.do_not_contact) h += '<p class="dsub"><b>Do not contact.</b> ' + esc(c.dnc_reason + (c.dnc_at ? ' (' + when(c.dnc_at) + (c.dnc_by_email ? ', ' + c.dnc_by_email : '') + ')' : '')) + '</p>';
    h += crLookHtml(c) + orSummaryHtml(c) + smHtml(c) + crScoresHtml(c);
    h += '<h4>Accounts</h4>' + (accts.length ? accts.map(function (a) {
      var ms = S.creator_latest.filter(function (m) { return m.account_id === a.id; });
      return '<div class="item" style="display:block"><div style="display:flex;gap:8px"><div style="flex:1;min-width:0"><b>' + esc(crPf(a.platform) + ' @' + a.handle) + '</b>' + (a.profile_url ? ' <a href="' + esc(a.profile_url) + '" target="_blank" rel="noopener">Open profile</a>' : '') + '</div></div>' +
        (ms.length ? '<span class="m">' + esc(ms.map(function (m) { return crMetricName(m.metric) + ' ' + crValue(m) + ' (' + usDate(m.observed_on) + ', ' + nameOf(CR_SOURCES, m.source_kind).split(' (')[0].toLowerCase() + (m.posts_counted ? ', ' + m.posts_counted + ' posts' : '') + ')'; }).join(' · ')) + '</span>' : '<span class="m">No readings yet</span>') +
        (function () { var st = crStatsText(S.creator_account_stats.find(function (x) { return x.account_id === a.id; })); return st ? '<br><span class="m">' + esc(st) + '</span>' : ''; })() + '</div>';
    }).join('') : '<p class="dsub">No accounts yet.</p>');
    if (accts.length) h += '<h4>Add a number you saw</h4><form class="f" data-form="crmetric|' + id + '"><div class="row"><select class="field" name="account" aria-label="Account" style="flex:1">' + accts.map(function (a) { return opt(a.id, crPf(a.platform, 2) + ' @' + a.handle); }).join('') + '</select>' +
      '<select class="field" name="metric" aria-label="Which number" style="flex:1">' + CR_METRICS.map(function (m) { return opt(m[0], m[1]); }).join('') + '</select><input class="field qty" name="value" inputmode="decimal" aria-label="Value" placeholder="Value" style="width:90px"></div>' +
      '<div class="row"><select class="field" name="source" aria-label="Where it came from" style="flex:2">' + CR_SOURCES.map(function (s) { return opt(s[0], s[1]); }).join('') + '</select><label style="flex:1">Seen on<input class="field" type="date" name="on" aria-label="Seen on" value="' + esc(localDate()) + '"></label></div>' +
      '<div class="row"><input class="field" name="ref" placeholder="Link or what you looked at" aria-label="Link or what you looked at" style="flex:2"><input class="field qty" name="posts" inputmode="numeric" placeholder="Posts" aria-label="How many posts it covers" style="width:70px"></div>' +
      '<p class="dsub" style="margin:0">Leave out what you don’t know: an empty number is shown as unknown, never as zero.</p><div class="acts"><button class="btn" type="submit">Add</button></div></form>' +
      '<h4>Posts</h4>' + (posts.length ? posts.slice(0, 12).map(function (p) { var a = by('creator_accounts', p.account_id) || {}; return '<div class="item"><div><b><a href="' + esc(p.url) + '" target="_blank" rel="noopener">' + esc(nameOf(CR_FORMATS, p.format) + (p.posted_on ? ' · ' + usDate(p.posted_on) : '')) + '</a></b><span class="m">' + esc(crPf(a.platform, 2) + ' @' + a.handle + ' · ' + [p.views != null ? num(p.views) + ' views' : '', p.likes != null ? num(p.likes) + ' likes' : '', p.comments != null ? num(p.comments) + ' comments' : '', p.boosted ? 'not typical, left out' : ''].filter(Boolean).join(', ')) + '</span></div>' + btn(p.boosted ? 'Count it' : 'Not typical', 'crboost|' + p.id) + '</div>'; }).join('') : '<p class="dsub">None yet.</p>') +
      '<form class="f" data-form="crpost|' + id + '"><div class="row"><select class="field" name="account" aria-label="Account" style="flex:1">' + accts.map(function (a) { return opt(a.id, crPf(a.platform, 2) + ' @' + a.handle); }).join('') + '</select><input class="field" name="url" placeholder="Link to the post" aria-label="Link to the post" style="flex:2"></div>' +
      '<div class="row"><select class="field" name="format" aria-label="Format">' + CR_FORMATS.map(function (x) { return opt(x[0], x[1]); }).join('') + '</select><input class="field" type="date" name="posted" aria-label="Posted on"><input class="field qty" name="views" inputmode="numeric" placeholder="Views" aria-label="Views"><input class="field qty" name="likes" inputmode="numeric" placeholder="Likes" aria-label="Likes"><input class="field qty" name="comments" inputmode="numeric" placeholder="Comments" aria-label="Comments"></div>' +
      '<label class="ck"><input type="checkbox" name="boosted"> Not typical (paid, a giveaway or one viral post)</label><div class="acts"><button class="btn" type="submit">Add post</button></div></form>';
    h += crRateHtml(c) + crChecksHtml(c);
    h += '<h4>Details</h4>' + crForm(c);
    h += '<h4>Do not contact</h4><form class="f" data-form="crdnc|' + id + '">' + lab(c.do_not_contact ? 'Lift it: why?' : 'Lock it: why? (for example, they declined or asked not to be contacted)', '<input class="field" name="why">') +
      '<div class="acts"><button class="btn ' + (c.do_not_contact ? '' : 'danger') + '" type="submit">' + (c.do_not_contact ? 'Lift do not contact' : 'Set do not contact') + '</button></div></form>';
    if (c.name !== 'Erased creator') h += '<h4>Erase them</h4><form class="f" data-form="crerase|' + id + '">' + lab('If they ask to be removed: why?', '<input class="field" name="why">') +
      '<p class="dsub" style="margin:0">Removes their pictures, details, posts, numbers, ratings, checks, messages and contact log. Orders, samples and agreed terms stay. A do-not-contact marker with their handles stays so they aren’t added again. This can’t be undone.</p>' +
      '<div class="acts"><button class="btn danger" type="submit">Erase</button></div></form>';
    var others = crActive().filter(function (x) { return x.id !== id; });
    if (others.length) h += '<h4>The same person as someone else?</h4><form class="f" data-form="crmerge|' + id + '"><div class="row"><select class="field" name="other" aria-label="Same person as" style="flex:1">' + opt('', 'Choose…', true) + others.map(function (x) { return opt(x.id, x.name + ' · ' + crAccounts(x.id).map(function (a) { return crPf(a.platform, 2) + ' @' + a.handle; }).join(', ')); }).join('') + '</select><button class="btn" type="submit">Join into ' + esc(c.name) + '</button></div></form><p class="dsub">Their accounts, posts and numbers move here. Only join people you know are the same.</p>';
    return h;
  };
  // Import a list: paste or open a CSV with a name column and any columns of profile links (or handles under a platform's name).
  function csvRows(text) {
    var rows = [], row = [], f = '', q = false, i, ch;
    for (i = 0; i < text.length; i++) {
      ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
      else if (ch === '"') q = true; else if (ch === ',' || ch === '\t') { row.push(f); f = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; } else f += ch;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (x) { return x.trim(); }); });
  }
  function ciParse(text) {
    var rows = csvRows(text); if (rows.length < 2) return { error: 'Put the column names on the first line: name, then instagram, tiktok, youtube, city, state (any you have).' };
    var headRow = rows[0].map(function (h) { return h.trim().toLowerCase(); }), col = function (re) { return headRow.findIndex(function (h) { return re.test(h); }); };
    var iName = col(/^(name|creator|full name)$/), iCity = col(/^city$/), iState = col(/^state$/);
    if (iName < 0) return { error: 'There is no "name" column on the first line.' };
    var pf = headRow.map(function (h) { return /instagram|^ig$/.test(h) ? 'instagram' : /tiktok|^tt$/.test(h) ? 'tiktok' : /youtube|^yt$/.test(h) ? 'youtube' : /facebook|^fb$/.test(h) ? 'facebook' : /pinterest/.test(h) ? 'pinterest' : /link|url|profile/.test(h) ? '' : null; });
    return { rows: rows.slice(1).map(function (r) {
      var acc = []; r.forEach(function (v, i) { v = (v || '').trim(); if (!v || pf[i] === null || pf[i] === undefined) return; acc.push(/^https?:|\.com\//i.test(v) ? { link: v } : { platform: pf[i] || 'other', handle: v }); });
      return { name: (r[iName] || '').trim(), city: iCity >= 0 ? (r[iCity] || '').trim() : '', state: iState >= 0 ? (r[iState] || '').trim() : '', accounts: acc };
    }) };
  }
  var CI_OUT = { new: ['New', 'ok'], matched: ['Already here', ''], maybe: ['Same name as someone here', 'warn'], conflict: ['Accounts on different creators', 'bad'], skip: ['Skipped', 'bad'] };
  D.creatorimport = function () {
    if (!ciDraft) ciDraft = { text: '', rows: null, preview: null, joins: {}, error: '' };
    var d = ciDraft, h = head('Import a list', '', 'A spreadsheet saved as CSV: a name column, and columns of profile links or handles (instagram, tiktok, youtube…), plus city and state if you have them. Nothing is added until you press Import.');
    h += '<form class="f" data-form="cipreview|x" data-ci><label>Open a CSV file<input class="field" type="file" accept=".csv,text/csv,text/plain" name="file"></label>' + lab('Or paste it here', '<textarea class="field" name="text" rows="6" placeholder="name,instagram,tiktok,city,state&#10;Jane Doe,https://www.instagram.com/jane.doe/,@janedoeeats,Naperville,IL">' + esc(d.text) + '</textarea>') +
      (d.error ? '<p class="dsub"><b>' + esc(d.error) + '</b></p>' : '') + '<div class="acts"><button class="btn' + (d.preview ? '' : ' primary') + '" type="submit">Check the list</button></div></form>';
    if (d.preview) {
      var counts = {}; d.preview.forEach(function (p) { counts[p.outcome] = (counts[p.outcome] || 0) + 1; });
      h += '<h4>What will happen</h4><p class="dsub">' + esc(Object.keys(counts).map(function (k) { return counts[k] + ' ' + CI_OUT[k][0].toLowerCase(); }).join(' · ')) + '. Rows already here only fill in what was empty.</p>' +
        d.preview.map(function (p) {
          var acc = (p.accounts || []).map(function (a) { return crPf(a.platform, 2) + ' @' + a.handle; }).join(', ');
          return '<div class="item" style="display:block"><div style="display:flex;gap:8px"><div style="flex:1;min-width:0"><b>' + esc(p.n + '. ' + (p.name || '(no name)')) + '</b><span class="m">' + esc(acc || '—') + (p.problem ? ' · ' + esc(p.problem) : '') + (p.outcome === 'matched' ? ' · ' + esc(p.creator_name) : '') + '</span></div>' + pill(CI_OUT[p.outcome][0], CI_OUT[p.outcome][1]) + '</div>' +
            (p.outcome === 'maybe' ? '<div class="row" style="margin-top:6px"><select class="field" data-cijoin="' + p.n + '" aria-label="Row ' + p.n + ': same person?" style="flex:1">' + opt('', 'Someone new with the same name', !d.joins[p.n]) + opt(p.creator_id, 'The same person as ' + p.creator_name + ' here', d.joins[p.n] === p.creator_id) + '</select></div>' : '') + '</div>';
        }).join('') + '<div class="acts">' + btn('Import', 'ciimport', 'primary', !d.preview.some(function (p) { return p.outcome !== 'skip' && p.outcome !== 'conflict'; })) + btn('Start over', 'cireset') + '</div>';
    }
    return h;
  };
  document.addEventListener('change', function (e) {
    var t = e.target; if (!t || !t.closest) return;
    if (t.hasAttribute('data-cijoin') && ciDraft) { ciDraft.joins[t.getAttribute('data-cijoin')] = t.value; return; }
    if (t.name === 'file' && t.closest('form[data-ci]') && t.files && t.files[0]) {
      var rd = new FileReader(); rd.onload = function () { ciDraft.text = String(rd.result || ''); ciDraft.preview = null; ciDraft.error = ''; render(); }; rd.readAsText(t.files[0]);
    }
  });
  document.addEventListener('input', function (e) { var f = e.target.form; if (!f) return; if (f.hasAttribute('data-cr')) crRead(f); if (f.hasAttribute('data-ci') && e.target.name === 'text' && ciDraft) { ciDraft.text = e.target.value; ciDraft.preview = null; } });
  Object.assign(A, {
    cireset: function () { ciDraft = null; render(); },
    ciimport: async function () {
      var d = ciDraft; if (!d || !d.rows) return;
      var rows = d.rows.map(function (r, i) { return Object.assign({}, r, d.joins[i + 1] ? { join: d.joins[i + 1] } : {}); });
      var r = await write(sb.rpc('import_creators', { p_rows: rows }), 'Creators', CR_AFTER); if (!r) return;
      ciDraft = null; ui.drawer = null; render();
      toast('Imported: ' + r.new + ' new, ' + (r.matched + r.joined) + ' already here' + (r.skipped ? ', ' + r.skipped + ' skipped' : '') + '. ' + r.accounts_added + (r.accounts_added === 1 ? ' account' : ' accounts') + ' added.');
    }
  });
  Object.assign(SUBMIT, {
    cipreview: async function (el) {
      var d = ciDraft; d.text = val(el, 'text') || d.text; var p = ciParse(d.text || '');
      if (p.error) { d.error = p.error; d.preview = null; return render(); }
      d.error = ''; d.rows = p.rows; d.joins = {};
      var r = await sb.rpc('preview_creator_import', { p_rows: p.rows });
      if (r.error) { d.error = r.error.message; return render(); }
      d.preview = r.data; render();
    },
    crsave: async function (el, id) {
      crRead(el); var d = crDraft; if (!d) return;
      if (!d.name.trim()) return toast('Enter their name.', true);
      var isNew = !by('creators', id), acc = crReadLines(d.links);
      if (isNew && !acc.length) return toast('Paste at least one profile link.', true);
      var r = await write(sb.rpc('save_creator', { p_creator: id, p_name: d.name, p_accounts: acc, p_talent: d.talent, p_city: d.city || null, p_state: d.state || null, p_country: 'US', p_customer: d.customer || null, p_notes: d.notes || null }), 'Creators', CR_AFTER);
      if (!r) return; crDraft = null; ui.drawer = 'creator:' + r.creator_id; render(); toast(r.name + (isNew ? ' added.' : ' saved.') + (r.accounts_added && !isNew ? ' ' + r.accounts_added + (r.accounts_added === 1 ? ' account' : ' accounts') + ' added.' : ''));
    },
    crmetric: async function (el, id) {
      var v = poN(val(el, 'value')), m = CR_METRICS.find(function (x) { return x[0] === val(el, 'metric'); }) || CR_METRICS[0], posts = val(el, 'posts');
      if (!(v >= 0)) return toast('Enter the number you saw. Leave it out if you don’t know it.', true);
      var row = { account_id: val(el, 'account'), metric: m[0], value: v, unit: m[2], source_kind: val(el, 'source'), source_ref: val(el, 'ref') || null, observed_on: val(el, 'on') || localDate(), posts_counted: posts ? Math.round(poN(posts)) : null };
      if (await write(sb.from('creator_metrics').insert(row), 'Creators', ['creator_metrics', 'creator_latest', 'creator_scores', 'creator_explorer', 'creator_account_stats'])) { el.reset(); toast(m[1] + ' added.'); }
    },
    crpost: async function (el, id) {
      var url = val(el, 'url'); if (!/^https?:\/\//.test(url)) return toast('Paste the link to the post.', true);
      var n = function (k) { var x = val(el, k); return x === '' ? null : poN(x); };
      var row = { account_id: val(el, 'account'), url: url, format: val(el, 'format'), posted_on: val(el, 'posted') || null, views: n('views'), likes: n('likes'), comments: n('comments'), boosted: !!el.querySelector('[name=boosted]:checked') };
      if (await write(sb.from('creator_posts').insert(row), 'Creators', ['creator_posts', 'creator_scores', 'creator_explorer', 'creator_account_stats'])) { el.reset(); toast('Post added.'); }
    },
    crdnc: async function (el, id) {
      var c = by('creators', id); if (!c) return; var why = val(el, 'why'); if (!why) return toast('Say why.', true);
      var r = await write(sb.rpc('set_do_not_contact', { p_creator: id, p_on: !c.do_not_contact, p_reason: why }), 'Creators', ['creators', 'creator_explorer']); if (r) toast(r.do_not_contact ? r.name + ' is locked: do not contact.' : 'Do not contact lifted for ' + r.name + '.');
    },
    crmerge: async function (el, id) {
      var other = val(el, 'other'), o = by('creators', other), c = by('creators', id); if (!o || !c) return toast('Choose who they are the same as.', true);
      if (!confirm('Join ' + o.name + ' into ' + c.name + '? Their accounts, posts and numbers move to ' + c.name + '. Only do this if they are the same person.')) return;
      var r = await write(sb.rpc('merge_creators', { p_keep: id, p_from: other }), 'Creators', CR_AFTER); if (r) toast(o.name + ' joined into ' + c.name + '.');
    }
  });


  /* ---------------------------------------------------------------- outreach (phase 7a, step 3) */
  // POWCHEE OS sends nothing. Adam sends each message himself in the Instagram or TikTok app, then says "I sent it" with the
  // time. Copying a message or opening a profile is not a contact. Written only by the database actions save_outreach_draft,
  // approve_outreach_draft, discard_outreach_draft, record_contact, record_reply, retag_reply, set_follow_up and close_follow_up.
  var OR_AFTER = ['outreach_drafts', 'contact_attempts', 'creator_messages', 'creator_follow_ups', 'creator_outreach'];
  var OR_STAGES = [['never_contacted', 'Never contacted', ''], ['draft', 'Draft', 'warn'], ['awaiting_reply', 'Sent, awaiting reply', ''], ['replied', 'Replied', 'ok'],
    ['interested', 'Interested', 'ok'], ['sample_sent', 'Sample sent', ''], ['sample_delivered', 'Sample delivered', 'ok'], ['active_partner', 'Active partner', 'ok'], ['declined', 'Declined', 'bad'], ['no_contact', 'Do not contact', 'bad']];
  var OR_QUEUES = [['needs_first_contact', 'Needs first contact'], ['replies', 'Replies'], ['follow_up_due', 'Follow-up due'], ['interested', 'Interested'],
    ['waiting_for_sample', 'Waiting for sample'], ['sampled', 'Sampled, awaiting feedback'], ['partner', 'Partners'], ['waiting', 'Sent, waiting'], ['closed', 'Closed'], ['all', 'Everyone']];
  var OR_TAGS = [['interested', 'Interested'], ['question', 'A question'], ['rate_requested', 'Asked about pay'], ['sample_requested', 'Asked for a sample'], ['declined', 'Declined'], ['needs_review', 'Needs a look']];
  var OR_KINDS = [['first', 'First message'], ['follow_up', 'Follow-up'], ['reply', 'Answer to their reply']];
  var OR_CHANNELS = [['dm', 'Direct message'], ['comment', 'A comment'], ['email', 'Email'], ['other', 'Other']];
  var orCache = {}, orDraft = null, orClaimsTimer = null;
  function orRow(id) { return S.creator_outreach.find(function (o) { return o.creator_id === id; }) || null; }
  function orStage(o) { var s = OR_STAGES.find(function (x) { return x[0] === (o && o.stage); }) || OR_STAGES[0]; return pill(s[1], s[2]); }
  function orWhen(ts) { if (!ts) return '—'; var d = new Date(ts); return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + (d.getFullYear() !== new Date().getFullYear() ? ', ' + d.getFullYear() : ''); }
  function orAt(ts) { var d = new Date(ts); return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  function orNowLocal() { var d = new Date(); d.setSeconds(0, 0); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
  function orTag(t) { return nameOf(OR_TAGS, t); }
  function orQuote(t, n) { t = String(t || '').replace(/\s+/g, ' ').trim(); return '“' + (t.length > (n || 120) ? t.slice(0, n || 120) + '…' : t) + '”'; }
  function orAddDays(n) { var d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  // The seven answers for one creator: have we reached out, on which account, when, what was said, did they reply, what's next, should we stop.
  function orSummary(c) {
    var o = orRow(c.id) || {}, lines = [];
    lines.push(['Reached out', o.first_contact_at ? 'Yes, first on ' + orWhen(o.first_contact_at) + (o.contacts > 1 ? ' (' + o.contacts + ' messages sent)' : '') : 'Not yet' + (o.open_draft_id ? ' (a draft is ' + (o.open_draft_status === 'approved' ? 'approved and ready to send' : 'waiting') + ')' : '')]);
    if (o.last_contact_at) lines.push(['Last message', orWhen(o.last_contact_at) + ' on ' + crPf(o.last_platform) + ' @' + o.last_handle + (o.last_from ? ', from ' + o.last_from : '') + ': ' + orQuote(o.last_said)]);
    lines.push(['Their reply', o.replies ? orTag(o.last_reply_tag) + ', ' + orWhen(o.last_reply_at) + ': ' + orQuote(o.last_reply) : o.first_contact_at ? 'No reply yet' : '—']);
    lines.push(['Next', c.do_not_contact ? 'Nothing: do not contact' : o.queue === 'replies' ? 'Answer their reply' : o.queue === 'waiting_for_sample' ? (o.sample_order_id ? 'Pack and ship their sample' : 'They asked for a sample: send one and tell them it’s on the way') : o.queue === 'sampled' ? (o.sample_delivered_at ? 'Ask how they liked the sample' : 'Wait for the sample to arrive') : o.queue === 'partner' ? 'Working together: check deliverables and dates' : o.queue === 'closed' ? 'Nothing: they declined' : o.follow_up_due ? 'Follow up ' + (o.follow_up_due <= localDate() ? 'now' : 'on ' + usDate(o.follow_up_due)) + ' (' + o.follow_up_reason + ')' :
      o.open_draft_id ? (o.open_draft_status === 'approved' ? 'Send the approved message, then say “I sent it”' : 'Finish and approve the draft') : o.last_reply_tag === 'interested' ? 'Agree the next step with them' : o.first_contact_at ? 'Wait for a reply' : 'Write a first message']);
    lines.push(['Stop?', c.do_not_contact ? 'Yes: ' + c.dnc_reason : o.last_reply_tag === 'declined' ? 'They declined. Consider do not contact.' : 'No']);
    return lines;
  }
  function orSummaryHtml(c) {
    var o = orRow(c.id);
    return '<h4>Outreach ' + orStage(o) + '</h4>' + orSummary(c).map(function (l) { return '<div style="display:flex;gap:8px;font-size:13px;padding:2px 0"><span class="m" style="width:96px;flex:none">' + esc(l[0]) + '</span><span>' + esc(l[1]) + '</span></div>'; }).join('') +
      '<div class="acts">' + btn('Open the conversation', 'open|crchat:' + c.id, 'primary') + '</div>';
  }

  /* ---------------------------------------------------------------- Find creators (phase 7d step 1)
   * Adam finds people by hand (Meta's creator marketplace, TikTok One, the apps) and pastes their handles or profile
   * links here. The creator-lookup function asks Instagram's and YouTube's official services; everything else comes in
   * by screenshots. Nothing is scraped and nothing is sent to anyone. Pictures are shrunk here and kept privately. */
  var FC = { queue: [], busy: false, batch: null, setup: null, asking: false, yt: null, shots: [], shotPhoto: null, shotKey: null,
    cleared: (function () { try { return localStorage.getItem(KEY + 'fccleared') || ''; } catch (e) { return ''; } })() };
  var FC_PF = [['instagram', 'Instagram'], ['tiktok', 'TikTok'], ['youtube', 'YouTube'], ['facebook', 'Facebook']];
  var FC_SKIP = ['Not our style', 'Wrong audience', 'Too big for us', 'Too expensive', 'Content isn’t right for kids’ products'];
  async function fcCall(path, body, get, raw) {
    var r, j = {};
    try { r = await fnFetch('creator-lookup', path, body, get); }
    catch (e) { return raw ? null : { error: 'No connection to the look-up service. Check the signal and try again.' }; }
    if (raw) return r;
    try { j = await r.json(); } catch (e) { /* not JSON */ }
    if (r.status === 404 && !j.error) return { error: 'The look-up service isn’t installed yet.', none: true };
    return r.ok ? j : { error: j.error || 'That didn’t work (' + r.status + ').' };
  }
  async function fcAsk() { if (FC.asking) return; FC.asking = true; FC.askedAt = Date.now(); FC.setup = await fcCall('status', null, true); FC.asking = false; render(); fcPaint(); }

  // Pictures kept in the private folder are shown through short-lived signed links, asked for in one batch.
  var PIC = { url: {}, want: {}, timer: null };
  function picUrl(path, bucket) {
    var k = (bucket || 'creator-media') + '|' + path, u = PIC.url[k]; if (u && u.exp > Date.now()) return u.href;
    PIC.want[k] = 1; clearTimeout(PIC.timer); PIC.timer = setTimeout(picFetch, 40); return '';
  }
  async function picFetch() {
    var groups = {}; Object.keys(PIC.want).forEach(function (k) { var i = k.indexOf('|'); (groups[k.slice(0, i)] = groups[k.slice(0, i)] || []).push(k.slice(i + 1)); }); PIC.want = {};
    for (var b in groups) {
      var r; try { r = await sb.storage.from(b).createSignedUrls(groups[b], 3600); } catch (e) { r = { error: e }; } if (r.error) continue;
      groups[b].forEach(function (p) { PIC.url[b + '|' + p] = { href: '', exp: Date.now() + 600000 }; });
      (r.data || []).forEach(function (x) { if (x.signedUrl && x.path) PIC.url[b + '|' + x.path] = { href: x.signedUrl, exp: Date.now() + 3300000 }; });
    }
    render();
  }
  function crMedia(id, kind) { return S.creator_media.filter(function (m) { return m.creator_id === id && m.status === 'active' && (!kind || m.kind === kind); }).sort(function (a, b) { return a.sort - b.sort || (a.created_at < b.created_at ? -1 : 1); }); }
  function crPhoto(id) { return crMedia(id, 'photo')[0] || null; }
  function crCovers(id) { var c = crMedia(id, 'cover'); return c.length ? c : crMedia(id, 'screenshot'); }
  function picImg(m, alt) { var u = m ? picUrl(m.file_path) : ''; return u ? '<img src="' + esc(u) + '" alt="' + esc(alt) + '" loading="lazy">' : '<span class="ph" aria-hidden="true"></span>'; }
  function avatar(name, src, size) {
    var st = ' style="width:' + size + 'px;height:' + size + 'px"';
    return src ? '<img class="av"' + st + ' src="' + esc(src) + '" alt="' + esc(name) + '" referrerpolicy="no-referrer">' : '<span class="av"' + st + ' aria-hidden="true">' + esc(String(name || '?').replace(/^@/, '').charAt(0).toUpperCase()) + '</span>';
  }
  function crAvatar(c, size) { var m = crPhoto(c.id); return avatar(c.name, m ? picUrl(m.file_path) : '', size); }

  // A picture, shrunk here (a photo to 400 px, a cover to 640 px, a screenshot to 1200 px), with its main colours.
  function palette(cx, w, h) {
    var d = cx.getImageData(0, 0, w, h).data, bins = {}, step = Math.max(1, Math.floor(w * h / 5000)) * 4;
    for (var i = 0; i < d.length; i += step) { if (d[i + 3] < 200) continue; var k = (d[i] >> 5) + ',' + (d[i + 1] >> 5) + ',' + (d[i + 2] >> 5); bins[k] = (bins[k] || 0) + 1; }
    return Object.keys(bins).sort(function (a, b) { return bins[b] - bins[a]; }).slice(0, 5).map(function (k) {
      return '#' + k.split(',').map(function (v) { return ('0' + ((Number(v) << 5) + 16).toString(16)).slice(-2); }).join('').toUpperCase();
    });
  }
  async function shrink(blob, max) {
    var bmp = await createImageBitmap(blob), s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    var w = Math.max(1, Math.round(bmp.width * s)), h = Math.max(1, Math.round(bmp.height * s)), cv = document.createElement('canvas');
    cv.width = w; cv.height = h; var cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, w, h); cx.drawImage(bmp, 0, 0, w, h);
    var colours = palette(cx, w, h);
    for (var q = 0.82; q >= 0.4; q -= 0.14) {
      var out = await new Promise(function (r) { cv.toBlob(r, 'image/jpeg', q); });
      if (out && out.size <= 380000) return { blob: out, w: w, h: h, colours: colours };
    }
    throw new Error('too large');
  }
  async function addPicture(cid, blob, o) {
    var s;
    try { s = await shrink(blob, o.kind === 'photo' ? 400 : o.kind === 'cover' ? 640 : 1200); } catch (e) { return { error: 'That isn’t a picture this app can read. Use a JPEG, a PNG or a screenshot.' }; }
    var path = cid + '/' + newId() + '.jpg', up;
    try { up = await sb.storage.from('creator-media').upload(path, s.blob, { contentType: 'image/jpeg', upsert: false }); } catch (e) { up = { error: e }; }
    if (up.error) return { error: isNetwork(up.error) ? 'Adding a picture needs a signal. Try again when you are back online.' : 'Couldn’t keep the picture: ' + up.error.message };
    var r = await sb.from('creator_media').insert({ creator_id: cid, account_id: o.account || null, post_id: o.post || null, kind: o.kind, file_path: path, mime_type: 'image/jpeg',
      size_bytes: s.blob.size, width: s.w, height: s.h, colours: s.colours.length ? s.colours : null, source: o.source, source_url: o.url || null, sort: o.sort || 0 }).setHeader('x-cause', 'Find creators');
    if (r.error) { await sb.storage.from('creator-media').remove([path]); return { error: r.error.message }; }
    return { ok: true };
  }
  async function fcKeepPictures(lookupId, saved) {
    var pics = saved.pictures || [], kept = 0;
    for (var i = 0; i < pics.length; i++) {
      var p = pics[i], res = await fcCall('picture', { lookup: lookupId, n: p.n }, false, true);
      if (!res || !res.ok) continue;
      var r = await addPicture(saved.creator_id, await res.blob(), { kind: p.kind, source: 'official_lookup', account: saved.account_id, post: p.post_id || null, url: p.source_url, sort: p.n });
      if (r.ok) kept++;
    }
    return kept;
  }

  // What a look-up found, in numbers. Typical views is the median of the recent posts that show views.
  function fcMedian(a) { a = a.filter(function (x) { return x != null; }).sort(function (x, y) { return x - y; }); if (!a.length) return null; var m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; }
  function fcNumbers(d) {
    var ps = (d && d.posts) || [], vs = ps.map(function (p) { return p.views; }).filter(function (v) { return v != null; }), views = fcMedian(vs), avg = vs.length ? vs.reduce(function (t, v) { return t + v; }, 0) / vs.length : null, inter = fcMedian(ps.map(function (p) { return p.likes == null && p.comments == null ? null : (p.likes || 0) + (p.comments || 0); }));
    return { followers: d && d.followers, views: views, avg: avg, videos: vs.length, er: d && d.followers && inter != null ? inter / d.followers * 100 : null, posts: ps.length };
  }
  function fcRecent() {
    var seen = {}, out = [];
    S.creator_lookups.filter(function (l) { return !FC.cleared || l.looked_up_at > FC.cleared; }).sort(function (a, b) { return a.looked_up_at < b.looked_up_at ? 1 : -1; }).forEach(function (l) {
      var k = l.handle ? l.platform + ':' + l.handle : 'raw:' + l.input.toLowerCase(); if (seen[k]) return; seen[k] = 1; out.push(l);
    });
    return out.slice(0, 60);
  }
  function fcWho(l) {
    var a = l.handle && S.creator_accounts.find(function (x) { return x.platform === l.platform && x.handle === l.handle; }), c = a ? by('creators', a.creator_id) : l.creator_id ? by('creators', l.creator_id) : null;
    if (c && c.merged_into) c = by('creators', c.merged_into) || c;
    var sk = l.handle && S.creator_skips.find(function (x) { return x.platform === l.platform && x.handle === l.handle; });
    return { c: c, skip: sk ? sk.reason : null };
  }
  function fcCard(l) {
    var w = fcWho(l), pfn = crPf(l.platform), who = l.handle ? '@' + l.handle : l.input;
    var mark = w.c ? (w.c.do_not_contact ? pill('Do not contact', 'bad') : pill('In your library', 'ok')) : w.skip ? pill('Skipped: ' + w.skip) : '';
    if (l.result === 'found') {
      var d = l.data || {}, n = fcNumbers(d), covers = (d.posts || []).filter(function (p) { return p.cover_url; }).slice(0, 3);
      var acts = w.c ? btn('Open', 'open|creator:' + w.c.id, 'primary') + (l.source === 'instagram_lookup' ? btn('Refresh numbers', 'fcsave|' + l.id) : '')
        : btn('Save', 'fcsave|' + l.id, 'primary') + (w.skip ? btn('Unskip', 'fcunskip|' + l.platform + '|' + l.handle) : btn('Skip', 'open|fcskip:' + l.id));
      return '<article class="cc' + (w.c && w.c.do_not_contact ? ' lock' : '') + '"><div class="cv3">' + [0, 1, 2].map(function (i) { var p = covers[i]; return p ? '<a href="' + esc(p.url) + '" target="_blank" rel="noopener"><img src="' + esc(p.cover_url) + '" alt="Recent post' + (p.views != null ? ', ' + num(p.views) + ' views' : '') + '" loading="lazy" referrerpolicy="no-referrer"></a>' : '<span class="ph" aria-hidden="true"></span>'; }).join('') + '</div>' +
        '<div class="cb"><div class="who">' + avatar(d.name || who, d.photo_url, 54) + '<span>' + mark + '</span></div><b class="nm">' + esc(d.name || who) + '</b><span class="m">' + esc(who + ' · ' + pfn) + '</span>' +
        '<div class="st"><div><b>' + esc(n.followers == null ? '?' : crK(n.followers)) + '</b><span>' + (l.platform === 'youtube' ? 'Subscribers' : 'Followers') + '</span></div><div><b>' + esc(n.avg == null ? '?' : crK(n.avg)) + '</b><span>Avg views' + (n.videos ? ', ' + n.videos + ' videos' : '') + '</span></div><div><b>' + esc(n.views == null ? '?' : crK(n.views)) + '</b><span>Typical views</span></div><div><b>' + esc(n.er == null ? '?' : trimNum(n.er, 1) + '%') + '</b><span>Engagement</span></div></div>' +
        '<span class="m">' + esc((l.source === 'youtube' ? 'YouTube, kept 30 days and never scored' : 'Instagram look-up') + ' · ' + when(l.looked_up_at)) + '</span><div class="acts">' + acts + '</div></div></article>';
    }
    var shots = l.result === 'needs_screenshots' || l.result === 'not_set_up';
    return '<article class="cc pend"><div class="cv3 none"><span>' + pill((FC_RESULT[l.result] || [l.result])[0], (FC_RESULT[l.result] || [])[1]) + '</span></div><div class="cb"><b class="nm" style="overflow-wrap:anywhere">' + esc(who) + '</b><span class="m">' + esc(pfn) + '</span>' + (mark ? '<span>' + mark + '</span>' : '') +
      '<p class="dsub" style="margin:0">' + esc(l.message || '') + '</p><div class="acts">' + (shots && !(w.c && w.c.do_not_contact) ? btn('Add screenshots', 'open|crshots:' + l.id, 'primary') : '') + (w.c ? btn('Open', 'open|creator:' + w.c.id) : '') + btn('Remove', 'fcdrop|' + l.id) + '</div></div></article>';
  }
  var FC_RESULT = { found: ['Found', 'ok'], needs_screenshots: ['Needs screenshots', 'warn'], not_found: ['Not found', ''], post_link: ['That’s a post', 'warn'], slowed_down: ['Try again later', 'warn'], not_set_up: ['Not connected yet', 'warn'], failed: ['Didn’t work', 'bad'] };

  PAGES.push({ id: 'findcreators', grp: 'Marketing', name: 'Find creators', title: 'Who should we meet?', eyebrow: 'Marketing',
    sub: 'Search Meta’s creator marketplace or TikTok One by hand, then paste the handles or profile links here. Instagram and YouTube fill in through their own official services. TikTok, Facebook and personal Instagram accounts need screenshots. Nothing is scraped and nothing is sent to anyone.', view: function () {
    if ((!FC.setup || FC.setup.error) && !FC.asking && Date.now() - (FC.askedAt || 0) > 8000) fcAsk();
    var st = FC.setup || {}, list = fcRecent();
    var paste = '<form class="f pad" data-form="fclook"><textarea class="field paste" name="t" rows="4" aria-label="Handles or profile links" placeholder="Paste handles or profile links, one per line&#10;@creatorhandle&#10;https://www.tiktok.com/@creatorhandle"></textarea>' +
      '<div class="row"><label class="row" style="gap:6px;font-weight:400">Plain handles are on <select class="field" name="pf" aria-label="Plain handles are on">' + FC_PF.map(function (p) { return opt(p[0], p[1], p[0] === (ui.fcPf || 'instagram')); }).join('') + '</select></label>' +
      '<span class="tools">' + btn('Add screenshots', 'open|crshots:new') + '<button class="btn primary" type="submit" id="fcgo"' + (FC.busy ? ' disabled' : '') + '>' + (FC.busy ? 'Looking up…' : 'Look them up') + '</button></span></div>' +
      '<p class="dsub" style="margin:0" id="fcstate">' + esc(fcStateText()) + '</p></form>';
    var byHand = '<div class="pad"><p class="dsub" style="margin-top:0">Search by hand, then copy the handles you like into the box.</p><div class="acts" style="margin-top:0">' +
      '<a class="btn sm" href="https://business.facebook.com/" target="_blank" rel="noopener">Meta Business Suite ↗</a><a class="btn sm" href="https://ads.tiktok.com/" target="_blank" rel="noopener">TikTok for Business ↗</a></div>' +
      '<p class="dsub">Meta’s creator marketplace is inside Meta Business Suite. TikTok One is inside TikTok for Business.</p></div>';
    var ytForm = '<form class="f pad" data-form="fcyt"><div class="row" style="flex-wrap:nowrap"><input class="field" name="q" placeholder="dietitian, lunch ideas…" aria-label="Search YouTube" style="flex:1"><button class="btn" type="submit">Search</button></div>' +
      '<p class="dsub" style="margin:0">Google’s official search, up to 100 searches a day. ' + (st.youtube ? '' : 'Not connected yet.') + '</p></form>';
    var yt = FC.yt ? card('YouTube results for “' + FC.yt.q + '”', FC.yt.rows.length + (FC.yt.rows.length === 1 ? ' channel' : ' channels'), FC.yt.rows.length ? '<div class="cgrid">' + FC.yt.rows.map(fcCard).join('') + '</div>' : '<div class="empty">No channels found. Try fewer words.</div>', { tools: btn('Close', 'fcytclose') }) : '';
    return '<div class="grid">' + card('Paste handles or profile links', 'Instagram and YouTube fill in by themselves', paste) +
      card('Find people by hand', 'The platforms’ own creator search', byHand, { half: 1 }) + card('Search YouTube', 'Channels, with their recent videos', ytForm, { half: 1 }) + yt +
      card('Looked up', 'Newest first', '<div id="fclist">' + fcListHtml() + '</div>', { tools: list.length ? btn('Clear list', 'fcclear') : '' }) + '</div>';
  } });
  function fcStateText() {
    var st = FC.setup || {};
    var t = FC.setup && !st.error ? 'Instagram look-up: ' + (st.instagram ? 'connected' : 'not connected yet') + ' · YouTube: ' + (st.youtube ? 'connected' : 'not connected yet') : FC.setup ? st.error : 'Checking the connections…';
    return String(t).replace(/\.$/, '') + '. Up to 25 at a time, looked up one by one.';
  }
  function fcListHtml() {
    var list = fcRecent(), cnt = function (r) { return list.filter(function (l) { return l.result === r; }).length; };
    var pending = FC.queue.map(function (q) { return '<article class="cc pend" aria-busy="true"><div class="cv3 none wait"></div><div class="cb"><b class="nm" style="overflow-wrap:anywhere">' + esc(q.text) + '</b><span class="m">Looking up…</span></div></article>'; }).join('');
    var sum = list.length ? cnt('found') + ' found · ' + (cnt('needs_screenshots') + cnt('not_set_up')) + ' need screenshots · ' + (list.length - cnt('found') - cnt('needs_screenshots') - cnt('not_set_up')) + ' other' : '';
    return (sum ? '<p class="note" style="padding-top:0">' + esc(sum) + '</p>' : '') + (pending || list.length ? '<div class="cgrid">' + pending + list.map(fcCard).join('') + '</div>' : '<div class="empty">Paste a few handles above to start. Each one shows up here as it is looked up.</div>');
  }
  // Updates the status line, the button and the results in place. A full redraw waits while you are typing in the box.
  function fcPaint() {
    if (ui.page !== 'findcreators') return;
    var l = $('#fclist'), s = $('#fcstate'), g = $('#fcgo');
    if (l) l.innerHTML = fcListHtml();
    if (s) s.textContent = fcStateText();
    if (g) { g.disabled = FC.busy; g.textContent = FC.busy ? 'Looking up…' : 'Look them up'; }
  }
  async function fcRun() {
    if (FC.busy) return; FC.busy = true;
    while (FC.queue.length) {
      render(); fcPaint();
      var it = FC.queue[0], r = await fcCall('look', { text: it.text, platform: it.platform, batch: FC.batch });
      FC.queue.shift();
      if (r.error) { toast(r.error, true); if (r.none || /sign in/i.test(r.error)) FC.queue = []; }
      else if (r.result === 'slowed_down') {
        var left = FC.queue.filter(function (q) { return /instagram|^@?[a-z0-9._]+$/i.test(q.text) && it.platform === q.platform; }).length;
        FC.queue = FC.queue.filter(function (q) { return q.platform !== it.platform; });
        toast(r.message + (left ? ' ' + left + ' not looked up yet.' : ''), true);
      }
      await new Promise(function (res) { queue(['creator_lookups']); setTimeout(res, FC.queue.length ? 800 : 0); });
    }
    FC.busy = false; queue(['creator_lookups']); render(); fcPaint();
  }
  Object.assign(SUBMIT, {
    fclook: async function (el) {
      var parts = val(el, 't').split(/[\s,;]+/).filter(Boolean), pf = val(el, 'pf') || 'instagram'; ui.fcPf = pf;
      if (!parts.length) return toast('Paste at least one handle or profile link.', true);
      if (parts.length > 25) { parts = parts.slice(0, 25); toast('Looking up the first 25. Paste the rest after.'); }
      var seen = {}; parts = parts.filter(function (t) { var k = t.toLowerCase(); if (seen[k]) return false; seen[k] = 1; return true; });
      FC.batch = newId(); FC.queue = FC.queue.concat(parts.map(function (t) { return { text: t, platform: pf }; }));
      var box = el.querySelector('[name=t]'); if (box) box.value = '';
      fcRun();
    },
    fcyt: async function (el) {
      var q = val(el, 'q'); if (!q) return toast('Type what to search for.', true);
      var r = await fcCall('youtube-search', { q: q }); if (r.error) return toast(r.error, true);
      FC.yt = { q: q, rows: r }; queue(['creator_lookups']);
    }
  });
  Object.assign(A, {
    fcsave: async function (id) {
      var l = by('creator_lookups', id) || (FC.yt && FC.yt.rows.find(function (x) { return x.id === id; })); if (!l) return;
      var r = await write(sb.rpc('save_creator_lookup', { p_lookup: id }), 'Find creators', ['creator_lookups', 'creator_skips', 'creator_media'].concat(CR_AFTER)); if (!r) return;
      toast('Saved ' + r.name + (r.pictures && r.pictures.length ? '. Keeping their pictures…' : '.'));
      if (r.pictures && r.pictures.length) { var kept = await fcKeepPictures(id, r); queue(['creator_media']); toast(r.name + ' is in your library with ' + kept + (kept === 1 ? ' picture.' : ' pictures.')); }
    },
    fcskipok: async function (id, why) {
      var l = by('creator_lookups', id); if (!l || !l.handle) return;
      if (await write(sb.from('creator_skips').insert({ platform: l.platform, handle: l.handle, reason: why }), 'Find creators', ['creator_skips'])) { A.close(); toast('Skipped @' + l.handle + ': ' + why.toLowerCase() + '.'); }
    },
    fcunskip: async function (pf, h) { if (await write(sb.from('creator_skips').delete().eq('platform', pf).eq('handle', h), 'Find creators', ['creator_skips'])) toast('Back in the list.'); },
    fcdrop: async function (id) { await write(sb.from('creator_lookups').delete().eq('id', id), 'Find creators', ['creator_lookups']); },
    fcclear: function () { FC.cleared = new Date().toISOString(); try { localStorage.setItem(KEY + 'fccleared', FC.cleared); } catch (e) { /* storage blocked */ } render(); },
    fcytclose: function () { FC.yt = null; render(); }
  });
  D.fcskip = function (id) {
    var l = by('creator_lookups', id); if (!l) return head('Skip', '', 'Not found.');
    return head('Skip @' + l.handle + '?', '', 'They’ll be marked as skipped if they turn up again. Why?') + '<div class="acts">' + FC_SKIP.map(function (x) { return btn(x, 'fcskipok|' + id + '|' + x); }).join('') + '</div>';
  };

  // Screenshots: for TikTok, Facebook and personal Instagram accounts, and for anyone whose numbers you want to add.
  // arg: "new", a look-up id, or "c~<creator id>".
  function fcNum(s) { s = String(s || '').trim().toLowerCase().replace(/[,%\s]/g, ''); var m = s.match(/^(\d+(?:\.\d+)?)([km]?)$/); return m ? Math.round(Number(m[1]) * ({ k: 1e3, m: 1e6 }[m[2]] || 1) * 100) / 100 : null; }
  function fcShotList() {
    var list = FC.shots.map(function (f, i) { return '<span class="shot"><img src="' + esc(f.url) + '" alt="Screenshot ' + (i + 1) + '"><button type="button" class="x2" data-a="fcshotdel|' + i + '" aria-label="Remove screenshot ' + (i + 1) + '">×</button></span>'; }).join('');
    return list || '<span class="dsub">No screenshots yet. Choose them, or paste one with ⌘V.</span>';
  }
  function fcShotAdd(files) {
    Array.prototype.forEach.call(files || [], function (f) { if (/^image\//.test(f.type) && FC.shots.length < 12) FC.shots.push({ file: f, url: URL.createObjectURL(f) }); });
    var el = $('#fcshots'); if (el) el.innerHTML = fcShotList();
  }
  D.crshots = function (arg) {
    if (FC.shotKey !== arg) { FC.shots.forEach(function (s) { URL.revokeObjectURL(s.url); }); FC.shots = []; FC.shotPhoto = null; FC.shotKey = arg; }
    var l = by('creator_lookups', arg), c = /^c~/.test(arg) ? by('creators', arg.slice(2)) : null, a = c ? crAccounts(c.id)[0] : null;
    var pf = l ? l.platform : a ? a.platform : 'tiktok', h = l ? l.handle || '' : a ? a.handle : '', inLib = l && fcWho(l).c;
    if (inLib && !c) { c = inLib; }
    var n = function (k, label, ph) { return '<label style="flex:1;min-width:120px">' + esc(label) + '<input class="field" name="' + k + '" inputmode="decimal" placeholder="' + esc(ph || 'Unknown') + '"></label>'; };
    return head('Add screenshots', '', 'Take screenshots of their profile and a few posts in the app, then add them here with the numbers you see. Leave out what you can’t see: unknown stays unknown.') +
      '<form class="f" data-form="crshots|' + esc(arg) + '">' +
      '<div class="row"><label style="flex:1">Platform<select class="field" name="pf"' + (c ? ' disabled' : '') + '>' + FC_PF.map(function (p) { return opt(p[0], p[1], p[0] === pf); }).join('') + '</select></label>' +
      '<label style="flex:2">Handle<input class="field" name="h" value="' + esc(h) + '" placeholder="@handle"' + (c ? ' readonly' : '') + '></label></div>' +
      (c ? '<p class="dsub" style="margin:0">Adding to ' + esc(c.name) + '.</p>' : lab('Name', '<input class="field" name="name">') +
        '<div class="row"><label style="flex:2">Lives in (city)<input class="field" name="city"></label><label style="flex:1">State<input class="field" name="state" maxlength="2" data-upper="1"></label></div>') +
      '<label>Screenshots<input class="field" type="file" name="files" accept="image/*" multiple data-fcfiles="1"></label><div id="fcshots" class="shotlist">' + fcShotList() + '</div>' +
      '<label>Their profile photo (optional)<input class="field" type="file" name="photo" accept="image/*" data-fcphoto="1"></label>' +
      '<div class="row">' + n('followers', 'Followers', 'e.g. 12.4K') + n('avg_views', 'Average views per video', 'e.g. 8.1K') + n('median_views', 'Typical views (middle video)', 'e.g. 6,800') + '</div>' +
      '<div class="row">' + n('avg_likes', 'Average likes') + n('avg_comments', 'Average comments') + n('follower_er', 'Engagement %') + '</div>' +
      lab('Bio (optional)', '<textarea class="field" name="bio" rows="2" placeholder="As it reads on their profile"></textarea>') +
      '<p class="dsub" style="margin:0">Saved numbers are marked “from a screenshot”, with today’s date.</p><div class="acts"><button class="btn primary" type="submit">Save</button></div></form>';
  };
  document.addEventListener('change', function (e) {
    var t = e.target; if (!t || !t.dataset) return;
    if (t.dataset.fcfiles) { fcShotAdd(t.files); t.value = ''; }
    if (t.dataset.fcphoto) FC.shotPhoto = t.files && t.files[0] || null;
    if (t.dataset.crpics) { ui.crPicFiles = t.files; }
  });
  document.addEventListener('paste', function (e) {
    if (!ui.drawer || ui.drawer.indexOf('crshots:') !== 0) return;
    var files = Array.prototype.filter.call((e.clipboardData && e.clipboardData.files) || [], function (f) { return /^image\//.test(f.type); });
    if (files.length) { e.preventDefault(); fcShotAdd(files); toast(files.length + (files.length === 1 ? ' screenshot added.' : ' screenshots added.')); }
  });
  A.fcshotdel = function (i) { var s = FC.shots.splice(Number(i), 1)[0]; if (s) URL.revokeObjectURL(s.url); var el = $('#fcshots'); if (el) el.innerHTML = fcShotList(); };
  SUBMIT.crshots = async function (el, arg) {
    var l = by('creator_lookups', arg), c0 = /^c~/.test(arg) ? by('creators', arg.slice(2)) : l ? fcWho(l).c : null, nums = {}, bad = [];
    ['followers', 'avg_views', 'median_views', 'avg_likes', 'avg_comments', 'follower_er'].forEach(function (k) { var raw = val(el, k); if (!raw) return; var v = fcNum(raw); if (v == null) bad.push(raw); else nums[k] = v; });
    if (bad.length) return toast('Couldn’t read “' + bad[0] + '” as a number. Use digits, like 12400 or 12.4K.', true);
    if (!FC.shots.length && !FC.shotPhoto && !Object.keys(nums).length) return toast('Add at least one screenshot or number.', true);
    var a0 = c0 && crAccounts(c0.id)[0];
    var r = await write(sb.rpc('save_creator_from_screenshots', { p_platform: a0 ? a0.platform : val(el, 'pf'), p_handle: a0 ? a0.handle : val(el, 'h'), p_name: c0 ? c0.name : val(el, 'name'),
      p_city: c0 ? null : val(el, 'city') || null, p_state: c0 ? null : val(el, 'state') || null, p_numbers: nums, p_bio: val(el, 'bio') || null }), 'Find creators', ['creator_lookups', 'creator_skips'].concat(CR_AFTER));
    if (!r) return;
    var problems = 0, kept = 0;
    if (FC.shotPhoto) { var p = await addPicture(r.creator_id, FC.shotPhoto, { kind: 'photo', source: 'upload', account: r.account_id }); if (p.ok) kept++; else problems++; }
    for (var i = 0; i < FC.shots.length; i++) { var s = await addPicture(r.creator_id, FC.shots[i].file, { kind: 'screenshot', source: 'screenshot', account: r.account_id, sort: i + 1 }); if (s.ok) kept++; else problems++; }
    FC.shots.forEach(function (x) { URL.revokeObjectURL(x.url); }); FC.shots = []; FC.shotPhoto = null; FC.shotKey = null;
    queue(['creator_media']);
    toast('Saved ' + r.name + ': ' + r.readings + (r.readings === 1 ? ' number' : ' numbers') + ' and ' + kept + (kept === 1 ? ' picture' : ' pictures') + (problems ? '. ' + problems + ' couldn’t be kept.' : '.'), problems > 0);
    A.open('creator:' + r.creator_id);
  };

  // Pictures on a creator's page: add, or remove one.
  D.crpics = function (id) {
    var c = by('creators', id); if (!c) return head('Pictures', '', 'Not found.');
    var all = crMedia(id);
    return head('Pictures of ' + c.name, '', 'Their photo, covers of their posts and screenshots. Kept privately: only you can open them.') +
      '<form class="f" data-form="crpics|' + id + '"><div class="row"><select class="field" name="kind" aria-label="What they are" style="flex:1">' + opt('cover', 'Post covers') + opt('photo', 'Their profile photo') + opt('screenshot', 'Screenshots') + '</select>' +
      '<input class="field" type="file" name="files" accept="image/*" multiple aria-label="Pictures" data-crpics="1" style="flex:2"></div><div class="acts"><button class="btn primary" type="submit">Add</button></div></form>' +
      '<h4>Kept</h4>' + (all.length ? '<div class="shotlist">' + all.map(function (m) { return '<span class="shot">' + picImg(m, m.kind) + '<button type="button" class="x2" data-a="crpicdel|' + m.id + '" aria-label="Remove this picture">×</button></span>'; }).join('') + '</div>' : '<p class="dsub">None yet.</p>');
  };
  SUBMIT.crpics = async function (el, id) {
    var files = ui.crPicFiles || [], kind = val(el, 'kind'), kept = 0, last = null;
    if (!files.length) return toast('Choose one or more pictures.', true);
    var base = crMedia(id, kind).length;
    for (var i = 0; i < files.length; i++) { var r = await addPicture(id, files[i], { kind: kind, source: kind === 'screenshot' ? 'screenshot' : 'upload', sort: base + i + 1 }); if (r.ok) kept++; else last = r.error; }
    ui.crPicFiles = null; queue(['creator_media']);
    toast(kept + (kept === 1 ? ' picture kept.' : ' pictures kept.') + (last ? ' ' + last : ''), !!last);
  };
  A.crpicdel = async function (mid) {
    var m = by('creator_media', mid); if (!m || !confirm('Remove this picture?')) return;
    if (await write(sb.from('creator_media').update({ status: 'archived' }).eq('id', mid), 'Creators', ['creator_media'])) await sb.storage.from('creator-media').remove([m.file_path]);
  };
  SUBMIT.crerase = async function (el, id) {
    var c = by('creators', id), why = val(el, 'why'); if (!c) return; if (!why) return toast('Say why.', true);
    if (!confirm('Erase everything POWCHEE OS holds about ' + c.name + '? Their pictures, details, posts, numbers, ratings, messages and contact log go. Orders, samples and agreed terms stay. This can’t be undone.')) return;
    var r = await write(sb.rpc('erase_creator', { p_creator: id, p_reason: why }), 'Creators', ['creator_media', 'creator_lookups', 'creator_messages', 'contact_attempts', 'outreach_drafts', 'creator_follow_ups', 'creator_reviews', 'creator_checks'].concat(CR_AFTER));
    if (!r) return;
    if (r.files && r.files.length) await sb.storage.from('creator-media').remove(r.files);
    toast('Erased. A do-not-contact marker with their handles stays.');
  };
  function crLookHtml(c) {
    var accts = crAccounts(c.id), covers = crCovers(c.id), photo = crPhoto(c.id), bioA = accts.find(function (a) { return a.bio; }), cols = [];
    crMedia(c.id).forEach(function (m) { (m.colours || []).slice(0, 2).forEach(function (x) { if (cols.indexOf(x) < 0 && /^#[0-9A-F]{6}$/.test(x)) cols.push(x); }); });
    var yt = S.creator_lookups.filter(function (l) { return l.source === 'youtube' && l.result === 'found' && accts.some(function (a) { return a.platform === 'youtube' && a.handle === l.handle; }); }).sort(function (a, b) { return a.looked_up_at < b.looked_up_at ? 1 : -1; })[0];
    var ytN = yt ? fcNumbers(yt.data) : null;
    return '<h4>Look and feel</h4><div class="row" style="flex-wrap:nowrap;align-items:flex-start">' + crAvatar(c, 64) + '<div style="min-width:0">' +
      (bioA ? '<p style="margin:0 0 2px">' + esc(bioA.bio) + '</p><span class="m">' + esc(crPf(bioA.platform) + ' bio' + (bioA.details_on ? ', ' + usDate(bioA.details_on) : '')) + '</span>' : '<span class="m">No bio yet.</span>') +
      (ytN ? '<br><span class="m">' + esc('YouTube: ' + (ytN.followers == null ? 'subscribers hidden' : crK(ytN.followers) + ' subscribers') + (ytN.views != null ? ', typical views ' + crK(ytN.views) : '') + '. Looked up ' + when(yt.looked_up_at) + '; kept 30 days, never scored.') + '</span>' : '') + '</div></div>' +
      (covers.length ? '<div class="wall">' + covers.slice(0, 9).map(function (m) { var im = picImg(m, m.kind === 'cover' ? 'Post cover' : 'Screenshot'); return m.source_url ? '<a href="' + esc(m.source_url) + '" target="_blank" rel="noopener">' + im + '</a>' : im; }).join('') + '</div>' : '') +
      (cols.length ? '<div class="colours" role="img" aria-label="Main colours in their pictures">' + cols.slice(0, 6).map(function (x) { return '<i style="background:' + x + '"></i>'; }).join('') + '</div>' : '') +
      (!photo && !covers.length ? '<p class="dsub">No pictures yet. Add their photo and a few post covers or screenshots to see their style.</p>' : '') +
      '<div class="acts" style="margin-top:6px">' + btn('Add pictures', 'open|crpics:' + c.id) + btn('Add screenshots', 'open|crshots:c~' + c.id) + '</div>';
  }
  // Cards for the creators list: photo, three covers and the main numbers.
  function crGrid(rows, pf) {
    if (!rows.length) return '<div class="empty">No one matches these filters.</div>';
    return '<div class="cgrid">' + rows.map(function (r) {
      var c = r.c, a = r.a || {}, covers = crCovers(c.id).slice(0, 3), accts = crAccounts(c.id), fol = Math.max.apply(null, accts.map(function (x) { var m = crLatest(x.id, 'followers'); return m ? Number(m.value) : -1; }).concat([-1]));
      return '<article class="cc' + (c.do_not_contact ? ' lock' : '') + '" data-a="open|creator:' + c.id + '" tabindex="0" role="button" aria-label="' + esc(c.name) + '"><div class="cv3">' + [0, 1, 2].map(function (i) { return covers[i] ? picImg(covers[i], 'Post') : '<span class="ph" aria-hidden="true"></span>'; }).join('') + '</div>' +
        '<div class="cb"><div class="who">' + crAvatar(c, 54) + '<span>' + orStage(orRow(c.id)) + (c.do_not_contact ? ' ' + pill('Do not contact', 'bad') : '') + '</span></div><b class="nm">' + esc(c.name) + '</b>' +
        '<span class="m">' + esc((accts.map(function (x) { return crPf(x.platform, 2) + ' @' + x.handle; }).join(' · ') || 'No accounts') + (crWhere(c) !== '—' ? ' · ' + crWhere(c) : '')) + '</span>' +
        '<div class="st"><div><b>' + esc(fol < 0 ? '?' : crK(fol)) + '</b><span>Followers</span></div><div><b>' + esc(a.avg_views == null ? '?' : crK(a.avg_views)) + '</b><span>Avg views</span></div><div><b>' + esc(a.median_views == null ? '?' : crK(a.median_views)) + '</b><span>Typical views</span></div><div><b>' + esc(a.follower_er == null ? '?' : trimNum(a.follower_er, 1) + '%') + '</b><span>Engagement</span></div></div></div></article>';
    }).join('') + '</div>';
  }

  PAGES.push({ id: 'outreach', grp: 'Marketing', name: 'Outreach', title: 'Outreach', eyebrow: 'Marketing', sub: 'Who to contact, who answered and who needs a follow-up. You send every message yourself in Instagram or TikTok; a contact counts only once you say “I sent it”.', view: function () {
    var days = Number(ui.orDays || 30), to = localDate(), from = orAddDays(-(days - 1)), key = from + '|' + to, n = orCache[key];
    if (!n) { orCache[key] = { loading: true }; sb.rpc('outreach_numbers', { p_from: from, p_to: to }).then(function (r) { orCache[key] = r.error ? { error: r.error.message } : (r.data || [])[0] || {}; render(); }); n = orCache[key]; }
    var per = usDate(from) + '–' + usDate(to), fc = n.first_contacts || 0;
    var rate = function (x, r) { return n.loading ? '…' : fc ? r + '%' : 'N/A'; };
    var q = ui.orQ || 'needs_first_contact', rows = S.creator_outreach.filter(function (o) { return q === 'all' || o.queue === q; });
    var count = function (k) { return S.creator_outreach.filter(function (o) { return k === 'all' || o.queue === k; }).length; };
    rows.sort(function (a, b) { return (a.follow_up_due || '9') < (b.follow_up_due || '9') ? -1 : (a.follow_up_due || '9') > (b.follow_up_due || '9') ? 1 : String(b.last_reply_at || b.last_contact_at || '') < String(a.last_reply_at || a.last_contact_at || '') ? -1 : 1; });
    return kpis([['Confirmed first contacts', n.loading ? '…' : String(fc), per],
      ['Replied', rate(0, n.reply_rate), n.loading ? '' : fc ? n.replied + ' of ' + fc + ' creators' : 'No first contacts in this period'],
      ['Positive replies', rate(0, n.positive_rate), n.loading ? '' : fc ? n.positive + ' of ' + fc + ' (interested or asked for a sample)' : 'No first contacts in this period'],
      ['Time to first reply', n.median_hours_to_reply == null ? '—' : trimNum(n.median_hours_to_reply, 1) + ' h', 'Median, of those who replied']]) +
      '<div class="row" style="margin:-4px 0 10px;gap:6px;flex-wrap:wrap"><span class="m">Period</span>' + [[7, '7 days'], [30, '30 days'], [90, '90 days'], [365, 'A year']].map(function (p) { return btn(p[1], 'ordays|' + p[0], p[0] === days ? 'primary' : ''); }).join('') +
      '<span class="m">' + esc(n.loading ? '' : (n.drafts_approved || 0) + ' drafts approved, ' + (n.not_sent || 0) + ' not sent in this period. The rates count creators whose first confirmed contact falls in the period.') + '</span></div>' +
      '<div class="grid">' + card('Queues', 'Each creator is in one queue, by what needs doing next.',
        '<div class="row" style="flex-wrap:wrap;gap:6px;margin-bottom:8px">' + OR_QUEUES.map(function (x) { return btn(x[1] + ' ' + count(x[0]), 'orq|' + x[0], x[0] === q ? 'primary' : ''); }).join('') + '</div>' +
        tbl(['Creator', 'Stage', 'Last message', 'Their reply', 'Next'], rows.map(function (o) {
          var c = by('creators', o.creator_id) || { id: o.creator_id, name: o.name };
          return [o.name, R(orStage(o)), o.last_contact_at ? orWhen(o.last_contact_at) + ' · ' + crPf(o.last_platform, 2) + ' @' + o.last_handle : '—', o.replies ? orTag(o.last_reply_tag) + ' · ' + orWhen(o.last_reply_at) : '—', orSummary(c)[orSummary(c).length - 2][1]];
        }), { empty: 'No one in this queue.', open: function (i) { return 'crchat:' + rows[i].creator_id; } }), { tools: btn('Creators', 'go|creators') }) + '</div>';
  } });

  // Follow-ups on Home. They never send anything.
  function homeFollowCard() {
    var due = S.creator_outreach.filter(function (o) { return o.queue === 'follow_up_due' || o.queue === 'replies' || o.queue === 'waiting_for_sample'; });
    if (!due.length) return '';
    return card('Creators waiting on you', 'Replies to answer and follow-ups that are due. Nothing is sent until you send it yourself.', '<ul class="feed">' + due.slice(0, 8).map(function (o) {
      return '<li><time>' + esc(o.queue === 'follow_up_due' ? usDate(o.follow_up_due) : orWhen(o.last_reply_at)) + '</time><span>' + esc(o.name + ': ' + (o.queue === 'follow_up_due' ? o.follow_up_reason : o.queue === 'waiting_for_sample' ? 'asked for a sample' : 'replied (' + orTag(o.last_reply_tag).toLowerCase() + ')') + (o.open_draft_id ? ' · draft ready' : '')) + '</span><span>' + btn('Open', 'open|crchat:' + o.creator_id) + '</span></li>';
    }).join('') + '</ul>' + (due.length > 8 ? '<p class="note">and ' + (due.length - 8) + ' more on the Outreach page</p>' : ''), { half: 1 });
  }

  // The conversation: everything sent and received on every platform, then the composer, a reply and a reminder.
  function orStartDraft(c) {
    var o = orRow(c.id) || {}, open = o.open_draft_id && by('outreach_drafts', o.open_draft_id), accts = crAccounts(c.id);
    if (open && ['draft', 'approved'].indexOf(open.status) >= 0) return { creator: c.id, id: open.id, account: open.account_id, kind: open.kind, body: open.body, claims: open.claims || [], saved: open.body };
    var acct = accts.find(function (a) { return a.platform === o.last_platform; }) || accts[0] || {};
    var sentHere = S.contact_attempts.some(function (x) { return x.creator_id === c.id && x.result === 'sent' && (by('creator_accounts', x.account_id) || {}).platform === acct.platform; });
    return { creator: c.id, id: newId(), account: acct.id || '', kind: o.queue === 'replies' ? 'reply' : sentHere ? 'follow_up' : 'first', body: '', claims: [], saved: null };
  }
  function orClaimsHtml(cl) {
    if (!cl || !cl.length) return '<p class="dsub" style="margin:0">Claims check: nothing to check.</p>';
    var label = { banned: ['Not allowed', 'bad'], missing: ['Missing', 'bad'], check: ['Check it', 'warn'], approved: ['Approved wording', 'ok'] };
    return '<div style="font-size:13px">' + cl.map(function (x) { return '<div style="padding:2px 0">' + pill(label[x.kind][0], label[x.kind][1]) + ' <b>' + esc(x.phrase) + '</b> <span class="m">' + esc(x.why) + '</span></div>'; }).join('') + '</div>';
  }
  D.crchat = function (id) {
    var c = by('creators', id); if (!c) return head('Conversation', '', 'Not found.');
    if (!orDraft || orDraft.creator !== id || (orDraft.saved != null && ['draft', 'approved'].indexOf((by('outreach_drafts', orDraft.id) || {}).status) < 0) || (orDraft.saved == null && !orDraft.body && (orRow(id) || {}).open_draft_id)) orDraft = orStartDraft(c);
    var d = orDraft, saved = by('outreach_drafts', d.id), accts = crAccounts(id), o = orRow(id) || {};
    var h = head(c.name, orStage(o), 'Everything sent and received, on every platform. POWCHEE OS sends nothing: you send it yourself, then say “I sent it”.');
    h += orSummary(c).map(function (l) { return '<div style="display:flex;gap:8px;font-size:13px;padding:2px 0"><span class="m" style="width:96px;flex:none">' + esc(l[0]) + '</span><span>' + esc(l[1]) + '</span></div>'; }).join('');
    // Timeline
    var items = S.creator_messages.filter(function (m) { return m.creator_id === id; }).map(function (m) { return { at: m.at, m: m }; })
      .concat(S.contact_attempts.filter(function (x) { return x.creator_id === id && x.result === 'not_sent'; }).map(function (x) { return { at: x.created_at, x: x }; }))
      .sort(function (a, b) { return a.at < b.at ? -1 : 1; });
    h += '<h4>Conversation</h4>' + (items.length ? items.map(function (it) {
      if (it.x) { var dd = by('outreach_drafts', it.x.draft_id) || {}; return '<div class="item" style="display:block"><span class="m">' + esc(orAt(it.at) + ' · not sent' + (it.x.note ? ': ' + it.x.note : '')) + '</span><div style="font-size:13px;color:var(--muted)">' + esc(orQuote(dd.body, 200)) + '</div></div>'; }
      var m = it.m, a = by('creator_accounts', m.account_id) || {}, at = m.attempt_id && by('contact_attempts', m.attempt_id);
      return '<div class="item" style="display:block' + (m.direction === 'in' ? ';background:var(--soft, #f6f6f6)' : '') + '"><span class="m">' + esc(orAt(m.at) + ' · ' + (m.direction === 'out' ? 'You' + (at && at.from_account ? ' (' + at.from_account + ')' : '') + ' → ' + (a.platform ? crPf(a.platform) + ' @' + a.handle : 'them') : c.name + (a.platform ? ' on ' + crPf(a.platform) + ' @' + a.handle : '') + ' → you') + (m.source !== 'manual' ? ' · ' + m.source : '')) + '</span>' +
        (m.direction === 'in' ? ' <select class="field" data-orretag="' + m.id + '" aria-label="Tag" style="width:auto;display:inline-block;padding:2px 6px;font-size:12px">' + OR_TAGS.map(function (t) { return opt(t[0], t[1], t[0] === m.tag); }).join('') + '</select>' : '') +
        '<div style="font-size:13px;white-space:pre-wrap">' + esc(m.body) + '</div></div>';
    }).join('') : '<p class="dsub">Nothing yet.</p>');
    // Composer
    if (c.do_not_contact) h += '<h4>Write a message</h4><p class="dsub"><b>Locked: do not contact.</b> ' + esc(String(c.dnc_reason || '').replace(/[.\s]+$/, '')) + '. Lift it on the creator page if that changes.</p>';
    else if (!accts.length) h += '<h4>Write a message</h4><p class="dsub">Add one of their accounts first.</p>';
    else if (saved && saved.status === 'approved' && !d.editing) {
      var acc = by('creator_accounts', saved.account_id) || {};
      h += '<h4>Approved message ' + pill('Not sent yet', 'warn') + '</h4><p class="dsub" style="margin:0">To ' + esc(crPf(acc.platform) + ' @' + acc.handle) + '. Copy it, send it yourself in the app, then come back and say so. Copying is not a contact.</p>' +
        '<div class="item" style="display:block;font-size:13px;white-space:pre-wrap">' + esc(saved.body) + '</div>' +
        '<div class="acts">' + btn('Copy message', 'orcopy|' + saved.id, 'primary') + (acc.profile_url ? '<a class="btn sm" href="' + esc(acc.profile_url) + '" target="_blank" rel="noopener">Open profile</a>' : '') + btn('Change it', 'oredit|' + saved.id) + btn('Drop it', 'ordrop|' + saved.id) + '</div>' +
        '<form class="f" data-form="orsent|' + saved.id + '"><div class="row"><label style="flex:2">When you sent it<input class="field" type="datetime-local" name="at" value="' + esc(orNowLocal()) + '"></label>' +
        '<label style="flex:1">How<select class="field" name="channel">' + OR_CHANNELS.map(function (x) { return opt(x[0], x[1]); }).join('') + '</select></label></div>' +
        '<div class="row"><label style="flex:2">From our account (optional)<input class="field" name="from" placeholder="@powchee" value="' + esc(ui.orFrom || '') + '"></label><label style="flex:1">Remind me in (days)<input class="field qty" name="days" inputmode="numeric" value="5"></label></div>' +
        '<div class="acts"><button class="btn primary" type="submit">I sent it</button>' + btn('I didn’t send it', 'ornotsent|' + saved.id) + '</div></form>';
    } else {
      h += '<h4>Write a message</h4><form class="f" data-form="orsave|' + id + '" data-ordraft><div class="row"><label style="flex:1">To<select class="field" name="account">' + accts.map(function (a) { return opt(a.id, crPf(a.platform) + ' @' + a.handle, a.id === d.account); }).join('') + '</select></label>' +
        '<label style="flex:1">Kind<select class="field" name="kind">' + OR_KINDS.map(function (k) { return opt(k[0], k[1], k[0] === d.kind); }).join('') + '</select></label></div>' +
        '<label>Message<textarea class="field" name="body" rows="7" data-orbody placeholder="Short and personal: something you liked in their posts, why POWCHEE might fit, and (if you offer a sample) that there is no obligation to post.">' + esc(d.body) + '</textarea></label>' +
        '<div id="or-claims">' + orClaimsHtml(d.claims) + '</div>' +
        '<div class="acts"><button class="btn" type="submit">Save draft</button>' + (window.PowcheeAssistant && window.PowcheeAssistant.available && window.PowcheeAssistant.draftFor ? btn('Draft with assistant', 'orassist|' + id) : '') + (saved ? btn('Drop it', 'ordrop|' + saved.id) : '') + '</div></form>';
      if (saved && saved.status === 'draft') {
        var checks = (saved.claims || []).some(function (x) { return x.kind === 'check'; }), blocked = (saved.claims || []).some(function (x) { return x.kind === 'banned' || x.kind === 'missing'; });
        h += '<form class="f" data-form="orapprove|' + saved.id + '">' + (d.body !== saved.body ? '<p class="dsub" style="margin:0">Save your changes before approving.</p>' : '') +
          (checks ? '<label class="ck"><input type="checkbox" name="checked"> I checked these claims against products.md</label>' : '') +
          '<div class="acts"><button class="btn primary" type="submit"' + (blocked || d.body !== saved.body ? ' disabled' : '') + '>Approve</button></div>' + (blocked ? '<p class="dsub" style="margin:0">Fix what isn’t allowed first.</p>' : '') + '</form>';
      }
    }
    // A reply
    h += '<h4>They replied</h4><form class="f" data-form="orreply|' + id + '"><label>Their reply (paste it, or sum it up)<textarea class="field" name="body" rows="3"></textarea></label>' +
      '<div class="row"><label style="flex:1">What it is<select class="field" name="tag">' + OR_TAGS.map(function (t) { return opt(t[0], t[1], t[0] === 'needs_review'); }).join('') + '</select></label>' +
      '<label style="flex:1">On<select class="field" name="account">' + opt('', 'Somewhere else') + accts.map(function (a) { return opt(a.id, crPf(a.platform) + ' @' + a.handle, a.platform === o.last_platform); }).join('') + '</select></label>' +
      '<label style="flex:1">When<input class="field" type="datetime-local" name="at" value="' + esc(orNowLocal()) + '"></label></div><div class="acts"><button class="btn" type="submit">Add reply</button></div></form>';
    // A reminder
    var fu = S.creator_follow_ups.filter(function (f) { return f.creator_id === id && f.status === 'open'; })[0];
    if (!c.do_not_contact) h += '<h4>Reminder</h4>' + (fu ? '<p class="dsub" style="margin:0">Follow up on ' + esc(usDate(fu.due_on) + ': ' + fu.reason) + '. ' + '</p><div class="acts">' + btn('Done', 'orfudone|' + fu.id) + btn('Cancel it', 'orfucancel|' + fu.id) + '</div>' : '') +
      '<form class="f" data-form="orfollow|' + id + '"><div class="row"><input class="field" type="date" name="due" aria-label="Follow up on" value="' + esc(orAddDays(5)) + '" style="flex:1"><input class="field" name="reason" placeholder="Why" aria-label="Why" style="flex:2"><button class="btn sm" type="submit">' + (fu ? 'Move it' : 'Remind me') + '</button></div></form>' +
      '<p class="dsub" style="margin:0">Reminders show on Home. They never send anything, and a reply closes them.</p>';
    return h;
  };
  function orReadForm(f) { if (!orDraft || !f) return; ['account', 'kind', 'body'].forEach(function (k) { var x = f.querySelector('[name="' + k + '"]'); if (x) orDraft[k] = x.value; }); }
  document.addEventListener('input', function (e) {
    var f = e.target.form; if (!f || !f.hasAttribute('data-ordraft')) return; orReadForm(f);
    if (!e.target.hasAttribute('data-orbody')) return;
    clearTimeout(orClaimsTimer);
    orClaimsTimer = setTimeout(async function () {
      var body = orDraft.body, r = await sb.rpc('outreach_claims', { p_body: body });
      if (r.error || !orDraft || orDraft.body !== body) return;
      orDraft.claims = r.data; var el = $('#or-claims'); if (el) el.innerHTML = orClaimsHtml(r.data);
    }, 350);
  });
  document.addEventListener('change', async function (e) {
    var t = e.target; if (!t || !t.hasAttribute) return;
    if (t.form && t.form.hasAttribute('data-ordraft')) orReadForm(t.form);
    if (t.hasAttribute('data-orretag')) { if (await write(sb.rpc('retag_reply', { p_message: t.getAttribute('data-orretag'), p_tag: t.value }), 'Outreach', OR_AFTER)) toast('Tag changed.'); }
  });
  async function orSaveDraft(id, second) {
    var d = orDraft; if (!d) return null;
    var r = await sb.rpc('save_outreach_draft', { p_draft: d.id, p_creator: id, p_account: d.account, p_body: d.body, p_kind: d.kind, p_written_by: 'adam', p_second_first: !!second }).setHeader('x-cause', 'Outreach');
    if (r.error && r.error.code === 'PW001') { if (confirm(r.error.message + '\n\nSave it as another first message anyway?')) return orSaveDraft(id, true); return null; }
    if (r.error) { toast(r.error.message, true); return null; }
    queue(OR_AFTER); d.saved = d.body; d.claims = r.data.claims; d.editing = false; return r.data;
  }
  Object.assign(A, {
    ordays: function (n) { ui.orDays = Number(n); render(); },
    orq: function (k) { ui.orQ = k; render(); },
    orcopy: async function (id) {
      var d = by('outreach_drafts', id); if (!d) return;
      var ok = false; try { await navigator.clipboard.writeText(d.body); ok = true; } catch (e) {
        var t = document.createElement('textarea'); t.value = d.body; document.body.appendChild(t); t.select(); try { ok = document.execCommand('copy'); } catch (e2) { ok = false; } t.remove();
      }
      toast(ok ? 'Copied. It isn’t a contact until you say you sent it.' : 'Couldn’t copy. Select the message and copy it yourself.', !ok);
    },
    // Saving a change takes the approval away; until then it stays approved.
    oredit: function (id) { var d = by('outreach_drafts', id); if (!d) return; orDraft = { creator: d.creator_id, id: d.id, account: d.account_id, kind: d.kind, body: d.body, claims: d.claims || [], saved: d.body, editing: true }; render(); },
    ordrop: async function (id) { if (!confirm('Drop this message? It stays in History.')) return; if (await write(sb.rpc('discard_outreach_draft', { p_draft: id }), 'Outreach', OR_AFTER)) { orDraft = null; toast('Dropped.'); } },
    ornotsent: async function (id) { var why = prompt('Not sent. Why? (optional)') ; if (why === null) return; if (await write(sb.rpc('record_contact', { p_draft: id, p_sent: false, p_note: why || null }), 'Outreach', OR_AFTER.concat(['creator_explorer']))) { orDraft = null; toast('Recorded as not sent.'); } },
    orassist: function (id) { var d = orDraft || {}; window.PowcheeAssistant.draftFor(id, d.account, d.kind); },
    orfudone: async function (id) { if (await write(sb.rpc('close_follow_up', { p_follow_up: id, p_status: 'done' }), 'Outreach', OR_AFTER)) toast('Reminder done.'); },
    orfucancel: async function (id) { if (await write(sb.rpc('close_follow_up', { p_follow_up: id, p_status: 'cancelled' }), 'Outreach', OR_AFTER)) toast('Reminder cancelled.'); }
  });
  Object.assign(SUBMIT, {
    orsave: async function (el, id) {
      orReadForm(el); if (!orDraft.body.trim()) return toast('Write the message first.', true);
      var r = await orSaveDraft(id); if (r) { toast('Draft saved.'); render(); }
    },
    orapprove: async function (el, id) {
      var r = await write(sb.rpc('approve_outreach_draft', { p_draft: id, p_claims_checked: !!val(el, 'checked') }), 'Outreach', OR_AFTER);
      if (r) toast('Approved. Copy it and send it yourself, then say “I sent it”.');
    },
    orsent: async function (el, id) {
      var at = val(el, 'at'); if (!at) return toast('Say when you sent it.', true);
      var days = poN(val(el, 'days')); ui.orFrom = val(el, 'from');
      var r = await write(sb.rpc('record_contact', { p_draft: id, p_sent: true, p_sent_at: new Date(at).toISOString(), p_channel: val(el, 'channel'), p_from: val(el, 'from') || null, p_follow_up_days: days > 0 ? Math.round(days) : null }), 'Outreach', OR_AFTER.concat(['creator_explorer']));
      if (r) { orDraft = null; toast('Recorded: sent ' + orAt(new Date(at).toISOString()) + (days > 0 ? '. Reminder in ' + Math.round(days) + ' days.' : '.')); }
    },
    orreply: async function (el, id) {
      var body = val(el, 'body'); if (!body) return toast('Paste the reply or sum it up.', true);
      var at = val(el, 'at');
      var r = await write(sb.rpc('record_reply', { p_creator: id, p_account: val(el, 'account') || null, p_body: body, p_tag: val(el, 'tag'), p_at: at ? new Date(at).toISOString() : null }), 'Outreach', OR_AFTER);
      if (!r) return; el.reset(); toast('Reply added.');
      var c = by('creators', id);
      if (r.offer_do_not_contact && confirm(c.name + ' declined. Turn on do not contact, so no more drafts can be written for them?')) {
        var s = await write(sb.rpc('set_do_not_contact', { p_creator: id, p_on: true, p_reason: 'Declined: ' + body.slice(0, 120) }), 'Outreach', ['creators', 'creator_explorer', 'creator_outreach']);
        if (s) toast(c.name + ' is locked: do not contact.');
      }
    },
    orfollow: async function (el, id) {
      var due = val(el, 'due'); if (!due) return toast('Choose a date.', true);
      if (await write(sb.rpc('set_follow_up', { p_creator: id, p_due: due, p_reason: val(el, 'reason') || null }), 'Outreach', OR_AFTER)) toast('Reminder set for ' + usDate(due) + '.');
    }
  });


  /* ---------------------------------------------------------------- creator samples, disclosure, terms and rights (phase 7a, step 4) */
  // A creator sample is an ordinary sample order tied to the creator: it is packed by lot (cost to Samples), its label is
  // bought on the order, and tracking says when it arrived. Terms are Adam's checklist for his own contract review.
  var SM_AFTER = ['orders', 'order_lines', 'creator_sample_list', 'creator_sample_notes', 'creator_rights', 'creator_outreach', 'creator_explorer'];
  var SM_FEEDBACK = [['loved', 'Loved it'], ['liked', 'Liked it'], ['mixed', 'Mixed'], ['disliked', 'Didn’t like it'], ['no_reply', 'No feedback']];
  var DISCLOSURE = [['not_discussed', 'Not discussed yet'], ['agreed', 'They agreed to disclose'], ['posted_with_disclosure', 'Posted, with disclosure'], ['posted_without_disclosure', 'Posted WITHOUT disclosure']];
  var MATERIAL = { none: 'None', sample: 'Sample sent', paid: 'Paid', sample_and_paid: 'Sample and paid' };
  var TERMS_YN = [['raw_footage', 'Raw footage included'], ['organic_posting', 'They post it on their account'], ['brand_reuse', 'POWCHEE may repost it'], ['editing_allowed', 'POWCHEE may edit it'],
    ['paid_usage', 'POWCHEE may run it as ads (paid use)'], ['partnership_ads', 'Ads through their handle (partnership / Spark ads)']];
  var TERMS_TEXT = [['deliverables', 'Deliverables', 'e.g. 2 TikToks and 3 raw clips'], ['territory', 'Territory', 'e.g. US'], ['channels', 'Channels POWCHEE may use it on', 'e.g. Instagram, TikTok, Meta ads'],
    ['exclusivity', 'Exclusivity', 'e.g. None, or no other drink mix for 60 days'], ['revocation', 'How either side can end it', 'e.g. 30 days notice by email'], ['contract_ref', 'Signed contract (link or file name)', '']];
  var crTermsDraft = null, smDraft = null;
  function smRights(id) { return S.creator_rights.find(function (r) { return r.creator_id === id; }) || {}; }
  function smList(id) { return S.creator_sample_list.filter(function (s) { return s.creator_id === id; }).sort(function (a, b) { return a.ordered_at < b.ordered_at ? 1 : -1; }); }
  function smStatus(s) {
    if (s.status === 'cancelled') return ['Cancelled', ''];
    if (s.delivered_at) return ['Delivered ' + orWhen(s.delivered_at), 'ok'];
    if (s.shipped_on) return ['Shipped ' + usDate(s.shipped_on) + (s.track_status && s.track_status !== 'DELIVERED' ? ' · ' + cap(s.track_status.toLowerCase().replace('_', ' ')) : ''), ''];
    return [s.status === 'packed' ? 'Packed, not shipped' : 'Waiting to be packed', 'warn'];
  }
  function smTermsLabel(t) {
    var d = [t.starts_on ? usDate(t.starts_on) : '?', t.ends_on ? usDate(t.ends_on) : '?'].join('–');
    return (t.deliverables || 'Terms') + ' · ' + (t.fee == null ? 'fee not set' : money(t.fee)) + ' · ' + d;
  }
  function smHtml(c) {
    var r = smRights(c.id), list = smList(c.id), terms = S.creator_terms.filter(function (t) { return t.creator_id === c.id; }).sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; });
    var h = '<h4>Samples and terms</h4>';
    // Material connection and disclosure
    var mc = r.material_connection || 'none', warnDisc = mc !== 'none' && (c.disclosure === 'not_discussed' || c.disclosure === 'posted_without_disclosure');
    h += '<div style="display:flex;gap:8px;font-size:13px;padding:2px 0"><span class="m" style="width:96px;flex:none">Connection</span><span>' + esc(MATERIAL[mc]) + (mc !== 'none' ? ' · disclosure: ' : '') + '</span>' +
      (mc !== 'none' ? pill(nameOf(DISCLOSURE, c.disclosure), warnDisc ? 'warn' : 'ok') : '') + '</div>';
    if (mc !== 'none') h += '<p class="dsub" style="margin:2px 0">A sample or a fee is a material connection: their posts about POWCHEE need a clear disclosure (#ad, the paid partnership label). A sample never buys a post or a review.</p>' +
      '<form class="f" data-form="smdisc|' + c.id + '"><div class="row"><select class="field" name="disclosure" aria-label="Disclosure" style="flex:1">' + DISCLOSURE.map(function (x) { return opt(x[0], x[1], x[0] === c.disclosure); }).join('') + '</select>' +
      '<input class="field" name="note" aria-label="Note" placeholder="Note (optional)" value="' + esc(c.disclosure_note || '') + '" style="flex:2"><button class="btn sm" type="submit">Save</button></div></form>';
    // Paid use
    var blocks = r.paid_use_blocks || [];
    h += '<div style="display:flex;gap:8px;font-size:13px;padding:2px 0"><span class="m" style="width:96px;flex:none">Paid use</span><span>' + esc(!blocks.length ? 'Ready: allowed until ' + usDate(r.paid_use_until) :
      'Not ready: ' + blocks.map(function (k) { return { do_not_contact: 'do not contact', brand_safety: 'brand safety isn’t a pass', child_content: 'children check isn’t a pass', no_paid_use_right: r.paid_use_revoked ? 'their paid-use right was revoked' : r.paid_use_expired_on ? 'their paid-use right ended ' + usDate(r.paid_use_expired_on) : 'no agreed paid-use right' }[k]; }).join('; ')) + '</span></div>';
    // Samples
    h += list.length ? list.map(function (s) {
      var st = smStatus(s), costs = s.product_cost == null ? 'Cost known once it ships' : 'Product ' + money(s.product_cost) + (Number(s.supplies_cost) ? ' · box ' + money(s.supplies_cost) : '') + ' · label ' + money(s.label_cost) + (s.label_estimated ? ' (usual cost, an estimate)' : s.label_missing ? ' (not known yet)' : '') + ' · total ' + money(s.giveaway_cost);
      return '<div class="item" style="display:block"><div style="display:flex;gap:8px;align-items:center"><b style="flex:1">' + esc(s.code + ' · ' + (s.products || '')) + '</b>' + pill(st[0], st[1]) + btn('Open order', 'open|order:' + s.order_id) + '</div>' +
        '<span class="m">' + esc([s.lots ? 'Lots ' + s.lots : '', costs, s.tracking ? (s.carrier_name || '') + ' ' + s.tracking : '', s.delivered_from === 'adam' ? 'arrival from you' : ''].filter(Boolean).join(' · ')) + '</span>' +
        (s.feedback_tag ? '<div style="font-size:13px">' + esc(nameOf(SM_FEEDBACK, s.feedback_tag) + (s.feedback ? ': ' + s.feedback : '')) + '</div>' : '') +
        (s.status !== 'cancelled' && s.shipped_on ? '<form class="f" data-form="smnote|' + s.order_id + '" style="margin-top:6px"><div class="row">' + (s.delivered_at ? '' : btn('It arrived', 'smarrived|' + s.order_id)) +
          '<select class="field" name="tag" aria-label="Their feedback" style="flex:1">' + opt('', 'Their feedback…', !s.feedback_tag) + SM_FEEDBACK.map(function (x) { return opt(x[0], x[1], x[0] === s.feedback_tag); }).join('') + '</select>' +
          '<input class="field" name="text" aria-label="What they said" placeholder="What they said" style="flex:2"><button class="btn sm" type="submit">Save</button></div></form>' : '') + '</div>';
    }).join('') : '<p class="dsub" style="margin:2px 0">No samples yet.</p>';
    if (!c.do_not_contact) {
      if (!smDraft || smDraft.creator !== c.id) smDraft = { creator: c.id, id: newId(), item: (sellable()[0] || {}).id || '', qty: 1 };
      h += '<form class="f" data-form="smsend|' + c.id + '"><div class="row"><select class="field" name="item" aria-label="Product" style="flex:2">' + sellable().map(function (i) { return opt(i.id, i.code + ' · ' + i.name, i.id === smDraft.item); }).join('') + '</select>' +
        '<input class="field qty" name="qty" inputmode="numeric" aria-label="How many" value="' + esc(smDraft.qty) + '" style="width:70px"><button class="btn" type="submit">Send a sample</button></div>' +
        '<p class="dsub" style="margin:0">Makes a sample order for them. Then pack it and buy the label on the order, as for any sample. Their address goes to Shippo for the label and isn’t kept.</p></form>';
    }
    // Terms
    h += terms.map(function (t) {
      var stc = { draft: ['Draft', 'warn'], agreed: ['Agreed', 'ok'], ended: ['Ended', ''], revoked: ['Revoked', 'bad'] }[t.status];
      return '<div class="item"><div><b>' + esc(smTermsLabel(t)) + '</b><span class="m">' + esc([t.paid_usage ? 'paid use until ' + usDate(t.paid_usage_until || t.ends_on) : 'no paid use', t.end_reason ? t.status + ': ' + t.end_reason : ''].filter(Boolean).join(' · ')) + '</span></div>' + pill(stc[0], stc[1]) + btn('Open', 'open|crterms:' + t.id) + '</div>';
    }).join('') + (c.do_not_contact ? '' : '<div class="acts">' + btn('New terms', 'open|crterms:new-' + c.id) + '</div>');
    return h;
  }

  // The terms checklist, for Adam's own contract review.
  D.crterms = function (arg) {
    var isNew = /^new-/.test(arg), t = isNew ? null : by('creator_terms', arg), cid = isNew ? arg.slice(4) : t && t.creator_id, c = by('creators', cid);
    if (!c) return head('Terms', '', 'Not found.');
    if (isNew && (!crTermsDraft || crTermsDraft.creator !== cid || by('creator_terms', crTermsDraft.id))) crTermsDraft = { creator: cid, id: newId() };
    var id = isNew ? crTermsDraft.id : t.id, v = t || {}, locked = t && t.status !== 'draft';
    var h = head('Terms with ' + c.name, t ? pill(cap(t.status), t.status === 'agreed' ? 'ok' : t.status === 'draft' ? 'warn' : '') : pill('New', 'warn'),
      'A checklist for your own contract review. Nothing is signed or sent from here. Every item needs an answer before you mark the terms agreed; agreed terms can only be ended or revoked.');
    var yn = function (k, label) { var x = v[k]; return '<label style="flex:1;min-width:200px">' + esc(label) + '<select class="field" name="' + k + '"' + (locked ? ' disabled' : '') + '>' + opt('', 'Not decided', x == null) + opt('true', 'Yes', x === true) + opt('false', 'No', x === false) + '</select></label>'; };
    var tx = function (k, label, ph) { return '<label>' + esc(label) + '<input class="field" name="' + k + '" placeholder="' + esc(ph) + '" value="' + esc(v[k] || '') + '"' + (locked ? ' disabled' : '') + '></label>'; };
    var dt = function (k, label) { return '<label style="flex:1">' + esc(label) + '<input class="field" type="date" name="' + k + '" value="' + esc(v[k] || '') + '"' + (locked ? ' disabled' : '') + '></label>'; };
    h += '<form class="f" data-form="crtermsave|' + cid + ':' + id + '">' + tx('deliverables', 'Deliverables', TERMS_TEXT[0][2]) +
      '<div class="row"><label style="flex:1">Fee ($, 0 = product only)<input class="field" name="fee" inputmode="decimal" value="' + esc(v.fee == null ? '' : v.fee) + '"' + (locked ? ' disabled' : '') + '></label>' +
      '<label style="flex:1">Rounds of changes<input class="field" name="revisions" inputmode="numeric" value="' + esc(v.revisions == null ? '' : v.revisions) + '"' + (locked ? ' disabled' : '') + '></label></div>' +
      '<div class="row" style="flex-wrap:wrap">' + TERMS_YN.map(function (x) { return yn(x[0], x[1]); }).join('') + '</div>' +
      TERMS_TEXT.slice(1).map(function (x) { return tx(x[0], x[1], x[2]); }).join('') +
      '<div class="row">' + dt('starts_on', 'Starts') + dt('ends_on', 'Ends') + dt('paid_usage_until', 'Paid use until (empty = until it ends)') + '</div>' +
      '<label>Notes<textarea class="field" name="notes" rows="2"' + (locked ? ' disabled' : '') + '>' + esc(v.notes || '') + '</textarea></label>' +
      (locked ? '' : '<div class="acts"><button class="btn" type="submit">Save draft</button>' + (t ? btn('Mark agreed', 'crtermsagree|' + t.id, 'primary') : '') + '</div>') + '</form>';
    if (t && t.status === 'agreed') h += '<p class="dsub">Agreed ' + esc(when(t.agreed_at) + (t.agreed_by_email ? ' by ' + t.agreed_by_email : '')) + '.</p><h4>End them</h4><div class="f">' + lab('Why', '<input class="field" data-termwhy="' + t.id + '">') +
      '<div class="acts">' + btn('They ended', 'crtermsend|' + t.id + '|ended') + btn('Revoke them', 'crtermsend|' + t.id + '|revoked', 'danger') + '</div></div>';
    if (t && t.end_reason) h += '<p class="dsub"><b>' + esc(cap(t.status)) + '</b> ' + esc(when(t.ended_at) + ': ' + t.end_reason) + '</p>';
    return h;
  };
  function crTermsRead(el) {
    var j = {}, g = function (k) { var x = el.querySelector('[name="' + k + '"]'); return x ? x.value.trim() : ''; };
    TERMS_TEXT.forEach(function (x) { j[x[0]] = g(x[0]) || null; });
    TERMS_YN.forEach(function (x) { var v = g(x[0]); j[x[0]] = v === '' ? null : v === 'true'; });
    ['fee', 'revisions', 'starts_on', 'ends_on', 'paid_usage_until', 'notes'].forEach(function (k) { j[k] = g(k) === '' ? null : g(k); });
    if (j.fee != null) j.fee = poN(j.fee);
    return j;
  }

  // Home: agreements and paid use that end within 30 days.
  function homeTermsCard() {
    var today = localDate(), soon = orAddDays(30), list = [];
    S.creator_terms.filter(function (t) { return t.status === 'agreed'; }).forEach(function (t) {
      var c = by('creators', t.creator_id); if (!c) return;
      if (t.paid_usage && (t.paid_usage_until || t.ends_on) && (t.paid_usage_until || t.ends_on) >= today && (t.paid_usage_until || t.ends_on) <= soon) list.push([t.paid_usage_until || t.ends_on, c.name + ': paid use ends', t.id]);
      if (t.ends_on && t.ends_on >= today && t.ends_on <= soon && t.ends_on !== (t.paid_usage ? t.paid_usage_until || t.ends_on : null)) list.push([t.ends_on, c.name + ': agreement ends', t.id]);
    });
    if (!list.length) return '';
    list.sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });
    return card('Creator terms ending', 'Within 30 days. Stop ads on the last day unless the terms are renewed.', '<ul class="feed">' + list.map(function (x) {
      return '<li><time>' + esc(usDate(x[0])) + '</time><span>' + esc(x[1]) + '</span><span>' + btn('Open', 'open|crterms:' + x[2]) + '</span></li>';
    }).join('') + '</ul>', { half: 1 });
  }

  Object.assign(A, {
    smarrived: async function (orderId) { if (await write(sb.rpc('save_sample_note', { p_order: orderId, p_delivered_at: new Date().toISOString() }), 'Creators', SM_AFTER)) toast('Marked as arrived.'); },
    crtermsagree: async function (id) {
      var t = by('creator_terms', id), c = t && by('creators', t.creator_id); if (!t) return;
      if (!confirm('Mark these terms with ' + (c ? c.name : 'them') + ' as agreed? Do this after your contract review. Agreed terms can only be ended or revoked afterwards.')) return;
      if (await write(sb.rpc('agree_creator_terms', { p_id: id }), 'Creators', ['creator_terms', 'creator_rights', 'creator_outreach'])) toast('Terms agreed.');
    },
    crtermsend: async function (id, how) {
      var w = $('[data-termwhy="' + id + '"]'), why = w ? w.value.trim() : ''; if (!why) return toast('Say why.', true);
      if (how === 'revoked' && !confirm('Revoke these terms? Paid use stops counting today.')) return;
      if (await write(sb.rpc('end_creator_terms', { p_id: id, p_status: how, p_reason: why }), 'Creators', ['creator_terms', 'creator_rights', 'creator_outreach'])) toast(how === 'revoked' ? 'Terms revoked.' : 'Terms ended.');
    }
  });
  Object.assign(SUBMIT, {
    smdisc: async function (el, id) { if (await write(sb.rpc('set_disclosure', { p_creator: id, p_disclosure: val(el, 'disclosure'), p_note: val(el, 'note') || null }), 'Creators', ['creators', 'creator_rights'])) toast('Disclosure saved.'); },
    smsend: async function (el, id) {
      var item = val(el, 'item'), qty = Math.round(poN(val(el, 'qty')) || 0); if (!item || !(qty > 0)) return toast('Choose a product and how many.', true);
      var c = by('creators', id); if (!confirm('Make a sample order for ' + c.name + ': ' + qty + ' × ' + ((S.items.find(function (i) { return i.id === item; }) || {}).code || '') + '?')) return;
      var oid = smDraft.id;
      var r = await write(sb.rpc('send_creator_sample', { p_order: oid, p_creator: id, p_lines: [{ item_id: item, qty: qty }], p_note: null, p_local_date: localDate() }), 'Creators', SM_AFTER.concat(['order_line_status', 'pick_list', 'stock_by_item', 'what_to_make', 'what_to_buy']));
      if (!r) return; smDraft = null; toast('Sample order ' + (r.code || '') + ' made. Pack it, then buy the label.'); ui.drawer = 'order:' + oid; render();
    },
    smnote: async function (el, orderId) {
      var tag = val(el, 'tag'), text = val(el, 'text'); if (!tag && !text) return toast('Choose their feedback or write what they said.', true);
      if (await write(sb.rpc('save_sample_note', { p_order: orderId, p_feedback_tag: tag || 'mixed', p_feedback: text || null }), 'Creators', SM_AFTER)) toast('Feedback saved.');
    },
    crtermsave: async function (el, arg) {
      var p = arg.split(':'), cid = p[0], id = p[1];
      var r = await write(sb.rpc('save_creator_terms', { p_id: id, p_creator: cid, p_terms: crTermsRead(el) }), 'Creators', ['creator_terms', 'creator_rights', 'creator_outreach']);
      if (r) { crTermsDraft = null; ui.drawer = 'crterms:' + id; render(); toast('Terms saved as a draft.'); }
    }
  });

  /* ---------------------------------------------------------------- cancellations, returns and complaints (phase 5, step 7) */
  // Written only by the database actions cancel_packed_order, record_return, save_complaint and close_complaint.
  // A returned pouch never goes straight back on sale: kept ones go into a new lot on hold until checked and released.
  var RT_AFTER = PK_AFTER.concat(['returns', 'return_lines', 'lots', 'lot_checks', 'what_to_make', 'what_to_buy']), CP_AFTER = ['complaints', 'lot_complaints'];
  var RT_REASONS = [['damaged', 'Damaged on the way'], ['wrong_item', 'Wrong product sent'], ['not_wanted', 'Didn’t want it'], ['quality', 'Something wrong with it'], ['past_best_by', 'Past its best-by'], ['other', 'Other (say what in the note)']];
  var RT_FATES = [['hold', 'Back on the shelf, on hold'], ['discard', 'Thrown away'], ['not_back', 'Customer kept or tossed it']];
  var CP_KINDS = [['taste', 'Taste or smell'], ['texture', 'Texture or clumping'], ['packaging', 'Packaging or seal'], ['foreign_object', 'Something in it that shouldn’t be'], ['toy', 'The toy'], ['reaction', 'A reaction after eating it'], ['other', 'Other']];
  var CP_STATES = [['customer_has_it', 'The customer still has it'], ['returned', 'It came back to us'], ['thrown_away', 'Thrown away'], ['unknown', 'Not known']];
  var rtDraft = null, cpDraft = null;
  function nameOf(list, k) { var x = list.find(function (y) { return y[0] === k; }); return x ? x[1] : k; }
  function rtOf(orderId) { return S.returns.filter(function (r) { return r.order_id === orderId; }).sort(function (a, b) { return a.seq - b.seq; }); }
  function rtLines(id) { return S.return_lines.filter(function (l) { return l.return_id === id; }); }
  function rtBack(slId) { return S.return_lines.filter(function (l) { return l.shipment_line_id === slId; }).reduce(function (a, l) { return a + Number(l.qty); }, 0); }
  // What went out in shipped boxes, with how many can still come back.
  function rtCan(orderId) {
    var out = []; boxesOf(orderId).filter(function (b) { return b.shipped_on; }).forEach(function (b) { boxLines(b.id).forEach(function (l) { var left = Number(l.qty) - rtBack(l.id); if (left > 0) out.push({ l: l, left: left, box: b }); }); }); return out;
  }
  function rtLineText(x) {
    var i = item(x.item_id) || {}, l = x.lot_id ? lot(x.lot_id) : null, h = x.held_lot_id ? lot(x.held_lot_id) : null;
    return num(x.qty) + ' × ' + i.code + (l ? ' (lot ' + l.code + ')' : '') + ': ' + (x.fate === 'hold' ? 'on hold in lot ' + (h ? h.code : '?') : x.fate === 'discard' ? 'thrown away' : 'not sent back');
  }
  function cpOf(orderId) { return S.complaints.filter(function (c) { return c.order_id === orderId; }).sort(function (a, b) { return a.seq - b.seq; }); }
  function cpLot(lotId) { return S.lot_complaints.find(function (x) { return x.lot_id === lotId; }) || null; }
  function cpOpen() { return S.complaints.filter(function (c) { return c.status === 'open'; }).sort(function (a, b) { return a.received_on < b.received_on ? 1 : -1; }); }
  function cpPatterns() { return S.lot_complaints.filter(function (x) { return x.pattern; }).sort(function (a, b) { return b.complaints - a.complaints || (a.last_on < b.last_on ? 1 : -1); }); }
  function cpPill(c) { return pill(c.status === 'open' ? 'Open' : 'Closed', c.status === 'open' ? 'warn' : ''); }

  // On the order: cancel a packed box, returns, complaints.
  function soCancelPacked(o) {
    var bx = boxesOf(o.id);
    if (o.source !== 'app' || o.status === 'cancelled' || o.status === 'shipped' || !bx.length || o.rest_cancelled_at || bx.some(function (b) { return b.shipped_on; })) return '';
    return '<h4>Cancel</h4><p class="dsub">' + (bx.length > 1 ? 'The boxes are' : 'The box is') + ' unpacked and the stock goes back on the shelf. ' + (o.paid_on ? 'It’s marked paid, so refund it yourself.' : 'Tell the customer yourself.') + '</p>' +
      '<form class="f" data-form="socancelpacked|' + o.id + '">' + lab('Why', '<input class="field" name="why" placeholder="e.g. Changed their mind">') + '<div class="acts"><button class="btn danger" type="submit">Unpack and cancel</button></div></form>';
  }
  // What an order earned once a box shipped: sales, the cost of the pouches from their lots, supplies, label and fee.
  function soMargin(o) {
    var m = S.order_margin.find(function (x) { return x.order_id === o.id; }); if (!m) return '';
    var row = function (t, v, note, strong) { return '<div class="item"><div>' + (strong ? '<b>' + esc(t) + '</b>' : esc(t)) + (note ? '<span class="m">' + esc(note) + '</span>' : '') + '</div><span>' + (strong ? '<b>' + esc(v) + '</b>' : esc(v)) + '</span></div>'; };
    var neg = function (n) { return Number(n) ? '−' + money(n) : money(0); };
    var lbl = m.label_missing ? 'Not entered for every box yet' + (Number(m.label_cost) ? '; the rest: ' + money(m.label_cost) : '') : m.label_estimated ? 'Estimate: your usual carrier cost' : m.test_label ? 'A Shippo test label isn’t a real cost' : '';
    var lots = {}; boxesOf(o.id).filter(function (b) { return b.shipped_on; }).forEach(function (b) { boxLines(b.id).forEach(function (l) { if (l.lot_id) lots[(lot(l.lot_id) || {}).code || '?'] = 1; }); });
    var h = '<h4>' + (m.kind === 'sample' ? 'What this sample cost' : 'Margin') + '</h4>';
    if (m.kind === 'sample') {
      return h + row('Pouches', neg(m.product_cost), Object.keys(lots).length ? 'At the cost of lot ' + Object.keys(lots).join(', ') : '') + row('Box supplies', neg(m.supplies_cost)) + row('Label', neg(m.label_cost), lbl) +
        row('Giveaway cost', money(m.giveaway_cost), 'Counted under Samples and giveaways, not in product margin', true);
    }
    var fee = m.fee_percent != null && (Number(m.fee_percent) || Number(m.fee_fixed)) ? trimNum(m.fee_percent, 3) + '% + ' + money(m.fee_fixed) + ' on ' + money(m.gross_sales) : 'No fee rule for ' + chan(o.channel) + ' orders';
    return h + row('Sales', money(m.sales), 'What shipped, with shipping charged' + (Number(m.refunded) ? ', less ' + money(m.refunded) + ' refunded' : '')) +
      row('Pouches', neg(m.product_cost), Object.keys(lots).length ? 'At the cost of lot ' + Object.keys(lots).join(', ') + (Number(m.refunded) || S.returns.some(function (r) { return r.order_id === o.id; }) ? ', less pouches that came back and were kept' : '') : '') +
      row('Box supplies', neg(m.supplies_cost)) + row('Label', neg(m.label_cost), lbl) + row('Payment fee', neg(m.payment_fee), fee) +
      '<div class="item"><div><b>Margin</b>' + (m.low_margin ? ' ' + pill('Under ' + trimNum((S.finance_settings[0] || {}).margin_floor || 40, 1) + '%', 'warn') : '') + '</div><span><b>' + esc((Number(m.margin) < 0 ? '−' + money(-m.margin) : money(m.margin)) + (m.margin_pct != null ? ' · ' + (Number(m.margin_pct) < 0 ? '−' + trimNum(-m.margin_pct, 1) : trimNum(m.margin_pct, 1)) + '%' : '')) + '</b></span></div>';
  }
  // Money given back for what never went out: a cancelled order, or the cancelled rest of one.
  function soUnsentRefund(o) {
    if (o.kind !== 'sale' || o.source !== 'app' || (o.status !== 'cancelled' && !o.rest_cancelled_at)) return '';
    var max = o.status === 'cancelled' ? soTotal(o) : Number(o.rest_value || 0); if (!max && o.unsent_refunded == null) return '';
    return '<h4>Refund for what wasn’t sent</h4><p class="dsub">' + esc((o.status === 'cancelled' ? 'The order came to ' : 'The cancelled rest came to ') + money(max) + '. ' + (o.paid_on ? 'It was paid, so record what you refunded.' : 'It isn’t marked paid.') + ' This records a refund you made; it doesn’t change sales, because none of it shipped.') + '</p>' +
      '<form class="f" data-form="sorefund|' + o.id + '"><div class="row"><label style="flex:1">What you refunded<input class="field" name="amount" inputmode="decimal" value="' + esc(o.unsent_refunded != null ? trimNum(o.unsent_refunded, 2) : '') + '" placeholder="' + esc(trimNum(max, 2)) + '"></label><label style="flex:2">How<input class="field" name="how" value="' + esc(o.refund_note || '') + '" placeholder="e.g. Card refund"></label></div><div class="acts"><button class="btn" type="submit">Save</button></div></form>';
  }
  function soReturns(o) {
    var list = rtOf(o.id), can = rtCan(o.id); if (!list.length && !can.length) return '';
    return '<h4>Returns</h4>' + list.map(function (r) {
      return '<div class="item"><div><b>' + esc(r.code + ' · ' + usDate(r.received_on) + ' · ' + nameOf(RT_REASONS, r.reason).replace(/ \(.*\)$/, '')) + '</b><span class="m">' + esc(rtLines(r.id).map(rtLineText).join('; ') + (r.note ? ' · ' + r.note : '') + (r.refunded != null ? ' · refunded ' + money(r.refunded) : '')) + '</span></div><span>' + esc(Number(r.value) ? money(r.value) : '') + '</span></div>' +
        (o.kind === 'sale' && o.source === 'app' ? '<form class="f" data-form="rtrefund|' + r.id + '"><div class="row" style="align-items:flex-end"><label style="flex:1">What you refunded for ' + esc(r.code) + '<input class="field" name="amount" inputmode="decimal" placeholder="e.g. 41.99" value="' + esc(r.refunded != null ? trimNum(r.refunded, 2) : '') + '"></label><button class="btn" type="submit">Save</button></div></form>' : '');
    }).join('') + (can.length ? '<div class="acts">' + btn('Record a return', 'open|orderreturn:' + o.id) + '</div>' : '');
  }
  function soComplaints(o) {
    var list = cpOf(o.id); if (!list.length && !boxesOf(o.id).some(function (b) { return b.shipped_on; })) return '';
    return '<h4>Complaints</h4>' + list.map(cpRow).join('') + '<div class="acts">' + btn('+ Complaint', 'open|complaint:new~' + o.id) + '</div>';
  }
  function cpRow(c) {
    var i = item(c.item_id) || {}, l = c.lot_id ? lot(c.lot_id) : null;
    return '<div class="item"><div><b>' + esc(c.code + ' · ' + nameOf(CP_KINDS, c.kind)) + '</b><span class="m">' + esc(usDate(c.received_on) + ' · ' + i.code + (l ? ' · lot ' + l.code : ' · lot not known') + ' · ' + c.what_happened) + '</span></div><span class="row">' + cpPill(c) + btn('Open', 'open|complaint:' + c.id) + '</span></div>';
  }
  // On a lot: where returned pouches came from, and its complaints.
  function lotReturnNote(l) {
    var from = l.returned_from_lot ? lot(l.returned_from_lot) : null, lc = cpLot(l.id);
    return (l.returned_from_lot ? '<p class="dsub"><b>Came back from a customer.</b> ' + esc('Packed from lot ' + (from ? from.code : '?') + '. ' + (l.status === 'hold' ? 'Check the pouches, then release the lot to sell them again, or reject it.' : '')) + '</p>' : '') +
      (lc ? '<p class="dsub"><b>' + esc(lc.complaints + (lc.complaints === 1 ? ' complaint' : ' complaints') + ' about this lot.') + '</b> ' + btn('Complaints', 'go|complaints') + '</p>' : '');
  }

  D.orderreturn = function (orderId) {
    var o = by('orders', orderId); if (!o) return head('Return', '', 'Order not found.');
    var can = rtCan(orderId), bins = activeLocations();
    if (!rtDraft || rtDraft.order !== orderId) rtDraft = { order: orderId, id: newId(), rows: {}, reason: 'damaged', note: '', on: localDate() };
    var h = head('Return on ' + o.code, '', soWho(o)) + '<p class="dsub">What came back, and what happened to each pouch. Kept pouches go into a new lot on hold, named after the lot they left on, until you check and release them. No money moves from here.</p>';
    if (!can.length) return h + '<p class="dsub">Everything sent on this order has already been returned.</p><div class="acts">' + btn('Back to the order', 'open|order:' + orderId) + '</div>';
    h += '<form class="f" data-form="rtsave|' + orderId + '" data-rt>' + can.map(function (x) {
      var i = item(x.l.item_id) || {}, lt = x.l.lot_id ? lot(x.l.lot_id) : null, d = rtDraft.rows[x.l.id] || { q: '', fate: lt ? 'hold' : 'discard', loc: x.l.location_id };
      return '<div class="item" style="display:block"><div><b>' + esc(i.code + (lt ? ' · lot ' + lt.code : '')) + '</b><span class="m">' + esc(num(x.left) + ' can come back' + (boxesOf(orderId).length > 1 ? ' · box ' + x.box.box_no : '')) + '</span></div>' +
        '<div class="row" style="margin-top:6px"><input class="field qty" style="width:64px" name="q_' + x.l.id + '" inputmode="numeric" placeholder="0" aria-label="How many ' + esc(i.code) + ' came back" value="' + esc(d.q) + '">' +
        '<select class="field" name="f_' + x.l.id + '" aria-label="What happened to the returned ' + esc(i.code) + '" style="flex:1;min-width:0;width:0">' + RT_FATES.filter(function (f) { return lt || f[0] !== 'hold'; }).map(function (f) { return opt(f[0], f[1], f[0] === d.fate); }).join('') + '</select>' +
        (lt && d.fate === 'hold' ? '<select class="field" name="l_' + x.l.id + '" aria-label="Which bin it goes in" style="width:110px">' + bins.map(function (b) { return opt(b.id, b.code, b.id === d.loc); }).join('') + '</select>' : '') + '</div></div>';
    }).join('');
    return h + '<div class="row"><label style="flex:1">Why it came back<select class="field" name="reason" aria-label="Why it came back">' + RT_REASONS.map(function (r) { return opt(r[0], r[1], r[0] === rtDraft.reason); }).join('') + '</select></label>' +
      '<label style="flex:1">Came back on<input class="field" type="date" name="on" aria-label="Came back on" value="' + esc(rtDraft.on) + '"></label></div>' +
      lab('Note', '<input class="field" name="note" value="' + esc(rtDraft.note) + '">') +
      (o.kind === 'sale' && o.source === 'app' ? lab('What you refunded (optional; you can add it later)', '<input class="field" name="refund" inputmode="decimal" placeholder="e.g. 41.99" value="' + esc(rtDraft.refund || '') + '">') : '') +
      '<div class="acts"><button class="btn primary" type="submit">Record the return</button>' + btn('Back to the order', 'open|order:' + orderId) + '</div></form>';
  };
  function rtRead(f) {
    if (!rtDraft || !f) return;
    Array.prototype.forEach.call(f.querySelectorAll('[name^="q_"]'), function (x) {
      var k = x.name.slice(2), d = rtDraft.rows[k] || (rtDraft.rows[k] = {}), fs = f.querySelector('[name="f_' + k + '"]'), ls = f.querySelector('[name="l_' + k + '"]');
      d.q = x.value.trim(); d.fate = fs ? fs.value : 'discard'; if (ls) d.loc = ls.value; else if (!d.loc) d.loc = (S.shipment_lines.find(function (l) { return l.id === k; }) || {}).location_id;
    });
    rtDraft.reason = val(f, 'reason'); rtDraft.note = val(f, 'note'); rtDraft.on = val(f, 'on'); var rf = f.querySelector('[name=refund]'); if (rf) rtDraft.refund = rf.value.trim();
  }

  // A complaint: what happened to the product, tied to the order and the lot.
  function cpItemsOf(orderId) {
    var ids = soLines(orderId).map(function (l) { return l.item_id; });
    boxesOf(orderId).forEach(function (b) { boxLines(b.id).forEach(function (l) { if (ids.indexOf(l.item_id) < 0) ids.push(l.item_id); }); });
    return ids;
  }
  function cpStart(c, orderId) {
    if (c) return { id: c.id, isNew: false, order: c.order_id || '', item: c.item_id, lot: c.lot_id || '', kind: c.kind, what: c.what_happened, state: c.product_state, on: c.received_on };
    var its = orderId ? cpItemsOf(orderId) : [];
    return { id: newId(), isNew: true, order: orderId || '', item: its.length === 1 ? its[0] : '', lot: '', kind: 'taste', what: '', state: 'customer_has_it', on: localDate() };
  }
  // Lots to choose from: what went out on the order, or every lot of the product.
  function cpLots(d) {
    if (!d.item) return [];
    if (d.order) { var ids = []; boxesOf(d.order).forEach(function (b) { boxLines(b.id).forEach(function (l) { if (l.item_id === d.item && l.lot_id && ids.indexOf(l.lot_id) < 0) ids.push(l.lot_id); }); }); return ids.map(lot).filter(Boolean); }
    return S.lots.filter(function (l) { return l.item_id === d.item; }).sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; });
  }
  function cpForm(d, existing) {
    var o = d.order ? by('orders', d.order) : null, its = o ? cpItemsOf(o.id).map(item).filter(Boolean) : sellable(), lots = cpLots(d);
    var h = '<form class="f" data-form="cpsave|' + d.id + '" data-cp>';
    if (!o || existing) {
      var sent = S.orders.filter(function (x) { return x.status !== 'cancelled' && boxesOf(x.id).some(function (b) { return b.shipped_on; }); }).sort(function (a, b) { return a.ordered_at < b.ordered_at ? 1 : -1; }).slice(0, 200);
      h += lab('Order', '<select class="field" name="order">' + opt('', 'No order (a shop shelf, an event, or not known)', !d.order) + (o && sent.indexOf(o) < 0 ? opt(o.id, o.code + ' · ' + soWho(o), true) : '') + sent.map(function (x) { return opt(x.id, x.code + ' · ' + soWho(x), x.id === d.order); }).join('') + '</select>');
    }
    h += lab('Product', '<select class="field" name="item">' + (d.item ? '' : opt('', 'Choose…', true)) + its.map(function (i) { return opt(i.id, i.code + ' · ' + i.name, i.id === d.item); }).join('') + '</select>');
    h += lab('Lot', '<select class="field" name="lot">' + opt('', d.order && lots.length === 1 ? 'The one on the order (' + lots[0].code + ')' : 'Not known yet', !d.lot) + lots.map(function (l) { return opt(l.id, l.code + (l.expires_on ? ' · best by ' + usDate(l.expires_on) : ''), l.id === d.lot); }).join('') + '</select>');
    h += '<div class="row"><label style="flex:1">What kind<select class="field" name="kind" aria-label="What kind">' + CP_KINDS.map(function (k) { return opt(k[0], k[1], k[0] === d.kind); }).join('') + '</select></label>' +
      '<label style="flex:1">Came in on<input class="field" type="date" name="on" aria-label="Came in on" value="' + esc(d.on) + '"></label></div>';
    h += lab('What happened to the product', '<textarea class="field" name="what" rows="3" placeholder="e.g. Two sticks were hard and clumped">' + esc(d.what) + '</textarea>') +
      '<p class="dsub" style="margin:0">Describe the product, not the person. Leave out names, contact details and health details.' + (d.kind === 'reaction' ? ' Ask your food-safety adviser what else to record for a reaction, and who must be told.' : '') + '</p>';
    h += lab('Where the product is now', '<select class="field" name="state">' + CP_STATES.map(function (s) { return opt(s[0], s[1], s[0] === d.state); }).join('') + '</select>');
    return h + '<div class="acts"><button class="btn primary" type="submit">' + (existing ? 'Save changes' : 'Save complaint') + '</button>' + (o && !existing ? btn('Back to the order', 'open|order:' + o.id) : '') + '</div></form>';
  }
  function cpRead(f) {
    if (!cpDraft || !f) return;
    ['order', 'item', 'lot', 'kind', 'on', 'what', 'state'].forEach(function (k) { var x = f.querySelector('[name="' + k + '"]'); if (x) cpDraft[k] = x.value; });
  }
  D.complaint = function (arg) {
    var p = (arg || '').split('~'), c = p[0] === 'new' ? null : by('complaints', p[0]);
    if (p[0] !== 'new' && !c) return head('Complaint', '', 'Not found.');
    if (!cpDraft || cpDraft.key !== arg) { cpDraft = cpStart(c, p[1]); cpDraft.key = arg; }
    var d = cpDraft, o = d.order ? by('orders', d.order) : null, lt = c && c.lot_id ? lot(c.lot_id) : null, lc = lt ? cpLot(lt.id) : null;
    var h = head(c ? c.code + ' · ' + nameOf(CP_KINDS, c.kind) : 'New complaint', c ? cpPill(c) : '', o ? o.code + ' · ' + soWho(o) : c ? 'No order' : 'About a product you sold. Tie it to the order if there is one, so the lot is found.');
    if (c) {
      h += lt ? '<div class="item"><div><b>Lot ' + esc(lt.code) + ' ' + lotPill(lt) + '</b><span class="m">' + esc(lc && lc.complaints > 1 ? lc.complaints + ' complaints about this lot' : 'The only complaint about this lot so far') + '</span></div><span class="row">' + btn('Trace', 'open|trace:' + lt.id) + (lt.status === 'available' ? btn('Put on hold', 'open|lothold:' + lt.id, lc && lc.pattern ? 'danger' : '') : '') + '</span></div>' +
        (lc && lc.pattern && lt.status === 'available' ? '<p class="dsub"><b>' + esc(lc.complaints + ' complaints about one lot.') + '</b> Think about holding it, then trace the orders that got it.</p>' : '')
        : '<p class="dsub"><b>Lot not known yet.</b> Ask for the lot code printed on the pouch, then choose it below.</p>';
      if (c.status === 'closed') {
        var ci = item(c.item_id) || {};
        return h + '<p class="dsub"><b>Closed</b> ' + esc(when(c.closed_at) + (c.closed_by_email ? ' by ' + c.closed_by_email : '') + ': ' + c.resolution) + '</p><h4>What happened</h4><p class="dsub">' + esc(usDate(c.received_on) + ' · ' + ci.code + ' · ' + nameOf(CP_STATES, c.product_state).toLowerCase()) + '</p><p class="dsub">' + esc(c.what_happened) + '</p>';
      }
    }
    h += cpForm(d, !!c);
    if (c) h += '<h4>Close</h4><form class="f" data-form="cpclose|' + c.id + '">' + lab('How it was settled', '<input class="field" name="how" placeholder="e.g. Sent a replacement pouch">') + '<div class="acts"><button class="btn" type="submit">Close complaint</button></div></form>';
    return h;
  };
  function cpPatternCard(pats) {
    return card('Lots with more than one complaint', 'Hold the lot so it isn’t packed again, then trace the orders that got it', '<ul class="feed">' + pats.map(function (x) {
      var l = lot(x.lot_id) || {}, i = item(x.item_id) || {};
      return '<li><time>' + esc(x.complaints + ' complaints') + '</time><span>' + esc(i.code + ' · lot ' + x.code + ' · last ' + usDate(x.last_on) + (x.open ? ' · ' + x.open + ' open' : '')) + '</span><span class="row">' + lotPill(l) + btn('Trace', 'open|trace:' + x.lot_id) + (l.status === 'available' ? btn('Put on hold', 'open|lothold:' + x.lot_id, 'danger') : '') + '</span></li>';
    }).join('') + '</ul>', { half: 1, tools: btn('Complaints', 'go|complaints') });
  }
  function homeComplaintsCard() {
    var open = cpOpen(), pats = cpPatterns().filter(function (x) { return (lot(x.lot_id) || {}).status === 'available'; });
    if (pats.length) return cpPatternCard(pats);
    if (!open.length) return '';
    return card('Open complaints', 'Not settled yet, newest first', '<ul class="feed">' + open.slice(0, 6).map(function (c) { var i = item(c.item_id) || {}; return '<li><time>' + esc(usDate(c.received_on)) + '</time><span>' + esc(c.code + ' · ' + i.code + ' · ' + nameOf(CP_KINDS, c.kind)) + '</span><span>' + btn('Open', 'open|complaint:' + c.id) + '</span></li>'; }).join('') + '</ul>', { half: 1, tools: btn('Complaints', 'go|complaints') });
  }
  PAGES.push({ id: 'complaints', grp: 'Orders', name: 'Complaints', title: 'Complaints', eyebrow: 'Orders', sub: 'Every complaint, tied to the product, the order and the lot. Two or more about one lot stand out, so you can hold it and trace where the rest went.', view: function () {
    var open = cpOpen(), pats = cpPatterns(), t = ui.tab.complaints || 'open', since = addDays(localDate(), -30);
    var list = S.complaints.filter(function (c) { return t === 'all' || c.status === t; }).sort(function (a, b) { return a.received_on < b.received_on ? 1 : a.received_on > b.received_on ? -1 : b.seq - a.seq; });
    var month = S.complaints.filter(function (c) { return c.received_on >= since; }).length;
    return kpis([['Open', String(open.length), open.length ? 'Not settled yet' : 'None open'], ['Lots with 2 or more', String(pats.length), pats.length ? 'Look at these first' : 'No pattern'], ['Last 30 days', String(month), month === 1 ? 'complaint' : 'complaints']]) +
      '<div class="grid">' + (pats.length ? cpPatternCard(pats) : '') + card('Complaints', t === 'open' ? 'Not settled yet, newest first' : 'Newest first', tbl(['Complaint', 'Came in', 'Product', 'Lot', 'Order', 'What', ''], list.map(function (c) {
        var i = item(c.item_id) || {}, l = c.lot_id ? lot(c.lot_id) : null, o = c.order_id ? by('orders', c.order_id) : null, lc = c.lot_id ? cpLot(c.lot_id) : null;
        return [c.code, usDate(c.received_on), i.code || '?', l ? l.code : '—', o ? o.code : '—', nameOf(CP_KINDS, c.kind), R((lc && lc.pattern ? pill(lc.complaints + ' on this lot', 'bad') + ' ' : '') + cpPill(c))];
      }), { empty: t === 'open' ? 'No open complaints.' : 'None yet.', open: function (i) { return 'complaint:' + list[i].id; } }), { tools: btn('+ New complaint', 'open|complaint:new', 'primary') + tabs('complaints', ['open', 'closed', 'all'], ['Open', 'Closed', 'All']) }) + '</div>';
  } });
  Object.assign(SUBMIT, {
    socancelpacked: async function (el, id) {
      var why = val(el, 'why'); if (!why) return toast('Say why it is cancelled.', true);
      var r = await write(sb.rpc('cancel_packed_order', { p_order: id, p_reason: why }), SO_CAUSE); if (!r) return;
      soDraft = null; await pkDone(r, r.code + ' cancelled.' + (r.boxes_unpacked ? ' Its stock is back on the shelf.' : '') + (r.was_paid ? ' It was paid, so refund the customer.' : ''));
    },
    rtrefund: async function (el, id) {
      var r0 = by('returns', id); if (!r0) return; var a = val(el, 'amount'), n = a === '' ? null : poN(a);
      if (a !== '' && !(n >= 0)) return toast('Enter the refund in dollars, like 41.99, or leave it empty.', true);
      var r = await write(sb.rpc('set_refund', { p_order: r0.order_id, p_amount: n, p_return: id }), SO_CAUSE, ['returns', 'order_margin']); if (r) toast(n == null ? 'Refund cleared.' : 'Refund of ' + money(n) + ' recorded on ' + r0.code + '.');
    },
    sorefund: async function (el, id) {
      var a = val(el, 'amount'), n = a === '' ? null : poN(a);
      if (a !== '' && !(n >= 0)) return toast('Enter the refund in dollars, like 41.99, or leave it empty.', true);
      var r = await write(sb.rpc('set_refund', { p_order: id, p_amount: n, p_return: null, p_note: val(el, 'how') || null }), SO_CAUSE, ['orders']); if (r) toast(n == null ? 'Refund cleared.' : 'Refund of ' + money(n) + ' recorded on ' + r.code + '.');
    },
    rtsave: async function (el, orderId) {
      rtRead(el); var d = rtDraft; if (!d || d.order !== orderId) return;
      var lines = [], bad = '';
      Object.keys(d.rows).forEach(function (k) { var x = d.rows[k], q = poN(x.q); if (!x.q) return; if (!(q > 0) || q !== Math.floor(q)) bad = bad || 'Enter whole numbers of pouches.'; lines.push({ shipment_line_id: k, qty: q, fate: x.fate, location_id: x.fate === 'hold' ? x.loc : null }); });
      if (bad) return toast(bad, true);
      if (!lines.length) return toast('Enter how many came back.', true);
      if (d.reason === 'other' && !d.note) return toast('Say why it came back, in the note.', true);
      var refund = d.refund ? poN(d.refund) : null; if (d.refund && !(refund >= 0)) return toast('Enter the refund in dollars, like 41.99, or leave it empty.', true);
      // The return id stays with the draft, so pressing again after a lost connection records it once.
      var r = await write(sb.rpc('record_return', { p_return: d.id, p_order: orderId, p_lines: lines, p_reason: d.reason, p_note: d.note || null, p_received_on: d.on || null }), SO_CAUSE);
      if (!r) return;
      var rf = refund != null ? await write(sb.rpc('set_refund', { p_order: orderId, p_amount: refund, p_return: r.return_id }), SO_CAUSE) : null;
      rtDraft = null; await Promise.all(RT_AFTER.map(load)); queue(RT_AFTER); extra = {}; ui.drawer = 'order:' + orderId;
      toast(r.code + ' recorded: ' + (r.what || 'the return') + ' came back.' + (r.held_lots && r.held_lots.length ? ' On hold in ' + r.held_lots.join(', ') + ' until checked.' : '') +
        (rf ? ' Refund of ' + money(rf.refunded) + ' recorded.' : Number(r.value) && r.was_paid ? (r.shopify ? ' Refund it in Shopify if you haven’t.' : ' Refund ' + money(r.value) + ' yourself if you haven’t, then add it on the return.') : ''));
    },
    cpsave: async function (el) {
      cpRead(el); var d = cpDraft; if (!d) return;
      if (!d.item) return toast('Choose the product it was about.', true);
      if (!d.what.trim()) return toast('Say what happened to the product.', true);
      var r = await write(sb.rpc('save_complaint', { p_complaint: d.id, p_item: d.item, p_kind: d.kind, p_what: d.what, p_state: d.state, p_order: d.order || null, p_lot: d.lot || null, p_received_on: d.on || null }), 'Complaints');
      if (!r) return;
      cpDraft = null; await Promise.all(CP_AFTER.map(load)); ui.drawer = 'complaint:' + r.complaint_id;
      toast(r.code + ' saved.' + (Number(r.lot_complaints) > 1 ? ' That lot has had ' + r.lot_complaints + ' complaints.' : r.lot_id ? '' : ' Add the lot when you know it.'));
    },
    cpclose: async function (el, id) {
      var how = val(el, 'how'); if (!how) return toast('Say how it was settled.', true);
      var r = await write(sb.rpc('close_complaint', { p_complaint: id, p_resolution: how }), 'Complaints', CP_AFTER); if (r) { cpDraft = null; toast(r.code + ' closed.'); }
    }
  });
  document.addEventListener('input', function (e) { var f = e.target.form; if (!f) return; if (f.hasAttribute('data-rt')) rtRead(f); if (f.hasAttribute('data-cp')) cpRead(f); });
  document.addEventListener('change', function (e) {
    var f = e.target.form; if (!f || e.target.tagName !== 'SELECT') return;
    if (f.hasAttribute('data-rt')) { rtRead(f); if (/^f_/.test(e.target.name)) { e.target.blur(); render(); } }
    if (f.hasAttribute('data-cp')) {
      var was = cpDraft && { order: cpDraft.order, item: cpDraft.item }; cpRead(f); if (!cpDraft) return;
      if (e.target.name === 'order' && was.order !== cpDraft.order) { var its = cpDraft.order ? cpItemsOf(cpDraft.order) : []; if (cpDraft.order && its.indexOf(cpDraft.item) < 0) cpDraft.item = its.length === 1 ? its[0] : ''; cpDraft.lot = ''; }
      if (e.target.name === 'item' && was.item !== cpDraft.item) cpDraft.lot = '';
      if (['order', 'item', 'kind'].indexOf(e.target.name) >= 0) { e.target.blur(); render(); }
    }
  });

  /* ---------------------------------------------------------------- Shopify (phase 5, step 3) */
  // Orders arrive through the shopify function in Supabase. The app reads what came in, and asks the function to
  // connect, check now or disconnect. The keys stay in Supabase; the app never sees them.
  function shOf(orderId) { return S.shopify_orders.find(function (x) { return x.order_id === orderId; }) || null; }
  function shConn() { var c = S.shopify_connection[0]; return c && c.connected_at ? c : null; }
  // Why a Shopify order can't be packed or sent right now. The database refuses it for the same reasons.
  function shStop(x) { return !x ? '' : x.flag_kind === 'cancelled' || x.flag_kind === 'changed' ? x.flag : x.state === 'held' && x.order_id ? x.name + ' changed in Shopify and is waiting: ' + x.reason + '.' : ''; }
  function shHeld() { return S.shopify_orders.filter(function (x) { return x.state === 'held'; }).sort(function (a, b) { return a.placed_at < b.placed_at ? -1 : 1; }); }
  function shFlags() { return S.shopify_orders.filter(function (x) { return x.flag; }); }
  function shStuck() { var seen = {}; return S.shopify_messages.filter(function (m) { if (!m.error || seen[m.shopify_id]) return false; seen[m.shopify_id] = true; return true; }); }
  function shLate() { var c = shConn(); return !!c && Date.now() - new Date(c.last_check_at || c.connected_at) > 20 * 6e4; }
  // Shipped in Shopify, and the lots that went out aren't recorded here yet.
  function shLotless() { return S.shopify_orders.filter(function (x) { return x.sent_note; }); }
  function shStockBad() { return S.shopify_stock_list.filter(function (k) { return k.state === 'problem'; }); }
  function shNeeds() { var c = shConn() || {}; return shHeld().concat(shFlags(), shLotless(), shStuck(), shStockBad(), shLate() || c.last_error || c.stock_error ? [1] : []); }
  function shMatch(variant) { return S.external_ids.find(function (x) { return x.system === 'shopify' && x.external_id === String(variant); }); }
  // Products on held orders that still need a match, each once.
  function shUnmatched() {
    var out = {}; shHeld().forEach(function (o) { o.lines.forEach(function (l) { if (l.qty > 0 && l.ships && l.variant_id && !shMatch(l.variant_id)) (out[l.variant_id] = out[l.variant_id] || { l: l, orders: [] }).orders.push(o.name); }); });
    return Object.keys(out).map(function (k) { return out[k]; });
  }
  function shAdmin(id) { var c = S.shopify_connection[0]; return c ? 'https://admin.shopify.com/store/' + encodeURIComponent(c.shop.replace(/\.myshopify\.com$/, '')) + '/orders/' + id : ''; }
  function shLink(x, text) { return shAdmin(x.shopify_id) ? '<a class="btn sm" style="text-decoration:none;color:inherit;white-space:nowrap" href="' + esc(shAdmin(x.shopify_id)) + '" target="_blank" rel="noopener">' + esc(text || 'Open in Shopify') + '</a>' : ''; }
  function shItems(x) { return x.lines.filter(function (l) { return l.qty > 0; }).map(function (l) { var m = l.variant_id && shMatch(l.variant_id); return l.qty + ' × ' + (m ? (item(m.item_id) || {}).code : l.title); }).join(', ') || 'Nothing'; }
  function ago(t) { if (!t) return 'Never'; var m = Math.round((Date.now() - new Date(t)) / 6e4); return m < 1 ? 'Just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + (m < 90 ? ' hour ago' : ' hours ago') : when(t); }
  // On the order itself: what Shopify says, and what doesn't agree with the box.
  function shOrder(o) {
    var x = shOf(o.id); if (!x) return '';
    var pay = { PAID: 'Paid', PENDING: 'Payment pending', AUTHORIZED: 'Payment not captured yet', PARTIALLY_PAID: 'Partly paid', PARTIALLY_REFUNDED: 'Partly refunded', REFUNDED: 'Refunded', VOIDED: 'Payment voided', EXPIRED: 'Payment expired' }[x.financial] || 'Payment unknown';
    var ship = { FULFILLED: 'marked shipped', PARTIALLY_FULFILLED: 'partly marked shipped', UNFULFILLED: 'not shipped yet' }[x.fulfillment] || '';
    return (shStop(x) ? '<p class="dsub"><b>Stop.</b> ' + esc(shStop(x)) + '</p>' : x.flag ? '<p class="dsub"><b>Check this.</b> ' + esc(x.flag) + '</p><div class="acts">' + btn('I’ve dealt with it', 'shseen|' + o.id) + '</div>' : '') +
      (x.sent_note ? '<p class="dsub"><b>Lots missing.</b> ' + esc(x.sent_note) + '</p>' : o.status === 'packed' && !shStop(x) && x.fulfillment === 'UNFULFILLED' ? '<p class="dsub">Buy the label in Shopify. The tracking number comes here by itself and marks the box shipped.</p>' : '') +
      '<div class="item"><div><b>' + esc(pay + (ship ? ', ' + ship : '')) + '</b><span class="m">' + esc((Number(x.refunded) ? money(x.refunded) + ' refunded · ' : '') + 'In Shopify, ' + ago(x.saved_at).toLowerCase() + '. The customer’s name and address are there.') + '</span></div>' + shLink(x) + '</div>';
  }
  function shWaitingCard() {
    var held = shHeld(), n = held.length, gone = shLotless();
    var h = gone.length ? card(gone.length + (gone.length === 1 ? ' order has' : ' orders have') + ' shipped with no lots recorded', 'Record what went out while you still know, so a recall can find it', '<ul class="feed">' + gone.slice(0, 10).map(function (x) { return '<li><time>' + esc(x.name) + '</time><span>' + esc(x.sent_note) + '</span><span class="row">' + btn('Record lots', 'open|pack:' + x.order_id, 'primary') + '</span></li>'; }).join('') + '</ul>') : '';
    if (!n && !shLate()) return h;
    return h + card(n ? n + (n === 1 ? ' Shopify order is waiting' : ' Shopify orders are waiting') : 'Shopify hasn’t been checked lately', n ? 'They have no stock set aside until this is sorted out' : 'New orders may be missing', (n ? '<ul class="feed">' + held.slice(0, 6).map(function (x) { return '<li><time>' + esc(x.name) + '</time><span>' + esc(x.reason) + '</span><span></span></li>'; }).join('') + '</ul>' : ''), { tools: btn('Sort it out', 'go|connections', 'primary') });
  }

  // ---- talking to the function
  var shState = { busy: '', setup: null };   // setup: what the function says about its keys, asked when the page opens
  async function shCall(path, get) {
    var r, j = {};
    try { r = await fnFetch('shopify', path, {}, get); } catch (e) { return { error: 'No connection. Check the signal and try again.' }; }
    try { j = await r.json(); } catch (e) { /* not JSON */ }
    if (r.status === 404 || r.status === 503 && !j.error) return { error: 'The Shopify receiver isn’t installed yet.', none: true };
    return r.ok ? j : { error: j.error || 'That didn’t work (' + r.status + ').' };
  }
  async function shAsk() { if (shState.asking) return; shState.asking = true; shState.setup = await shCall('status', true); shState.asking = false; render(); }
  async function shDo(path, busy) {
    shState.busy = busy; render();
    var r = await shCall(path); shState.busy = '';
    await Promise.all(PK_AFTER.concat(['shopify_connection', 'shopify_messages', 'external_ids', 'shopify_stock_list']).map(load)); render();
    if (r.error) { toast(r.error, true); return null; }
    return r;
  }
  (SHOPIFY ? PAGES : []).push({ id: 'connections', grp: 'Orders', name: 'Connections', title: 'Connections', eyebrow: 'Orders', sub: 'Online orders come in from Shopify by themselves, within seconds. Your stock numbers go back to it for the products you switch on. POWCHEE OS never sees who an order is for: names and addresses stay in Shopify.', view: function () {
    var c = shConn(), was = S.shopify_connection[0], held = shHeld(), flags = shFlags().concat(shLotless().filter(function (x) { return !x.flag; }).map(function (x) { return { name: x.name, order_id: x.order_id, flag: x.sent_note }; })), stuck = shStuck(), un = shUnmatched(), busy = shState.busy, set = shState.setup, bad = shStockBad();
    if (!c && !set) setTimeout(shAsk, 0);
    var h = kpis([['Shopify', c ? 'Connected' : 'Not connected', c ? (c.shop_name || c.shop) + (c.test_store ? ' · test store' : '') : was ? 'Last: ' + (was.shop_name || was.shop) : 'No store yet'],
      ['Last message', was ? ago(was.last_heard_at) : 'Never', c ? 'Shopify sends one for every change' : ''], ['Last check', was ? ago(was.last_check_at) : 'Never', c ? shLate() ? 'Should be every 5 minutes' : 'Looks for anything missed, every 5 minutes' : ''],
      ['Needs you', String(held.length + flags.length + stuck.length + bad.length), held.length + flags.length + stuck.length + bad.length ? 'Listed below' : 'Nothing waiting']]) + '<div class="grid">';
    // What needs you comes first, so it's on the first screen of a phone.
    if (un.length) h += card('Products to match', 'Which of your products is each one? The orders come in as soon as you choose.', tbl(['In Shopify', 'Product code there', 'Price paid', 'On', ''], un.map(function (u) {
      return [u.l.title, u.l.sku || '—', money(u.l.unit), u.orders.filter(function (n, i, a) { return a.indexOf(n) === i; }).join(', '), R(btn('Match', 'open|shmatch:' + u.l.variant_id, 'primary'))];
    }), { open: function (i) { return 'shmatch:' + un[i].l.variant_id; } }));
    if (held.length || flags.length) h += card('Orders that need you', 'An order waits here instead of being guessed at', '<ul class="feed">' + held.map(function (x) { return '<li><time>' + esc(x.name) + '</time><span>' + esc(x.reason) + '</span><span class="row">' + (x.order_id ? btn('Open', 'open|order:' + x.order_id) : '') + shLink(x) + '</span></li>'; }).join('') +
      flags.map(function (x) { return '<li><time>' + esc(x.name) + '</time><span>' + esc(x.flag) + '</span><span class="row">' + btn('Open', 'open|order:' + x.order_id, 'primary') + '</span></li>'; }).join('') + '</ul>');
    if (stuck.length) h += card('Stuck', 'POWCHEE OS keeps trying these by itself', '<ul class="feed">' + stuck.slice(0, 20).map(function (m) { var x = S.shopify_orders.find(function (o) { return String(o.shopify_id) === String(m.shopify_id); }); return '<li><time>' + esc(x ? x.name : 'New order') + '</time><span>' + esc(m.error + ' Tried ' + m.tries + (m.tries === 1 ? ' time' : ' times') + ', next ' + when(m.next_try_at) + '.') + '</span><span></span></li>'; }).join('') + '</ul>', { tools: btn(busy || 'Try again now', 'shsync', 'primary', !!busy) });
    if (!c) {
      h += card('Connect your Shopify store', set ? set.error || (set.ready ? 'The keys are in place for ' + set.shop : 'Keys still to add in Supabase: ' + set.missing.join(', ')) : 'Checking…',
        '<p class="note">' + (set && set.none ? 'It goes in with the next update of POWCHEE OS. Nothing is missing from your orders until then, because the store isn’t connected.' : 'The keys are typed into Supabase by you. They are never shown here. ' + (was && (set || {}).shop === was.shop ? 'Connecting again also brings in what was ordered in between.' : 'Connecting brings in orders placed from now on; older ones are left out.')) + '</p>',
        { tools: btn(busy || 'Check again', 'shagain', '', !!busy) + btn(busy || 'Connect', 'shconnect', 'primary', !!busy || !set || !set.ready) });
    } else {
      h += card((c.shop_name || c.shop) + (c.test_store ? ' (test store)' : ''), c.shop + ' · connected since ' + when(c.connected_at), (c.last_error ? '<p class="note"><b>Something is wrong:</b> ' + esc(c.last_error) + ' ' + esc('(' + ago(c.last_error_at).toLowerCase() + ')') + '</p>' : shLate() ? '<p class="note"><b>It hasn’t been checked since ' + esc(when(c.last_check_at || c.connected_at)) + '.</b> New orders may be missing. Press Check now.</p>' : '<p class="note">Working. Orders placed while something is down come in at the next check.</p>'),
        { tools: btn(busy || 'Check now', 'shsync', 'primary', !!busy) + btn('Disconnect', 'shoff', 'danger', !!busy) });
      h += shStockCard(c, busy);
    }
    var list = S.shopify_orders.slice().sort(function (a, b) { return a.placed_at < b.placed_at ? 1 : -1; }).slice(0, 40);
    return h + card('Latest from Shopify', 'Newest first', tbl(['Order', 'Placed', 'Products', 'Total', ''], list.map(function (x) {
      var o = x.order_id ? by('orders', x.order_id) : null; return [x.name + (x.test ? ' (test)' : ''), when(x.placed_at), shItems(x) + (x.subscription ? ' · Subscription' : ''), money(x.total), R(o ? soPill(o) : x.state === 'held' ? pill('Waiting', 'warn') : pill('Left out') + ' <span class="muted">' + esc(x.reason || '') + '</span>')];
    }), { empty: 'No online orders yet.', open: function (i) { return list[i].order_id ? 'order:' + list[i].order_id : null; } })) + '</div>';
  } });
  // ---- stock in Shopify
  var SH_STATE = { off: ['Not sent', ''], 'new': ['Checking', 'warn'], agrees: ['Matches', 'ok'], sending: ['Updating', 'warn'], waiting: ['Checking orders', 'warn'], problem: ['Needs you', 'bad'] };
  function shRow(id) { return S.shopify_stock_list.find(function (k) { return k.item_id === id; }); }
  function shPriceOff(k) { return k.shop_price != null && k.price != null && Number(k.shop_price) !== Number(k.price); }
  function shWhy(k) {
    return k.state === 'problem' ? k.error
      : k.state === 'waiting' ? 'Shopify’s number changed and no order here explains it yet. It could be a sale that’s still on its way, so the number isn’t raised until every order has been checked. That takes a few minutes.'
      : k.state === 'sending' || k.state === 'new' ? 'The new number goes out within a minute.' : k.state === 'agrees' ? (k.sending ? 'Both sides agree.' : '') : 'Shopify keeps its own number until you switch this on.';
  }
  function shStockCard(c, busy) {
    var list = S.shopify_stock_list, on = list.filter(function (k) { return k.sending; }).length;
    var tools = btn(busy || 'Update now', 'shstocknow', '', !!busy || !on);
    if (!list.length) return card('Stock in Shopify', 'Your products appear here once they’re matched', '<p class="note">Match a product when an order for it comes in, or add its Shopify ID under Items.</p>');
    return card('Stock in Shopify', on ? on + ' of ' + list.length + ' sent' + (c.location_name ? ' to ' + c.location_name : '') + ' · compared ' + ago(c.stock_checked_at).toLowerCase() : 'Nothing is sent yet. Switch on one product first, then the rest.',
      (c.stock_error ? '<p class="note"><b>The last update didn’t work:</b> ' + esc(c.stock_error) + ' ' + esc('(' + ago(c.stock_error_at).toLowerCase() + ')') + '</p>' : '') +
      (!c.location_id ? '<p class="note"><b>Choose where Shopify keeps this stock.</b> ' + btn('Choose location', 'open|shplace', 'primary') + '</p>' : '') +
      tbl(['Product', '', 'Shopify shows', 'Should show', 'Available here', 'Kept back'], list.map(function (k) {
        return [k.code, R(pill(SH_STATE[k.state][0], SH_STATE[k.state][1]) + (shPriceOff(k) ? ' ' + pill('Price differs', 'warn') : '') + (k.product_status === 'DRAFT' ? ' ' + pill('Draft in Shopify') : '')),
          k.seen == null ? '—' : num(k.seen), num(k.target), num(k.available) + (k.waiting ? ' · ' + k.waiting + ' on waiting orders' : ''), num(k.buffer)];
      }), { open: function (i) { return 'shstock:' + list[i].item_id; } }), { tools: tools });
  }
  D.shstock = function (id) {
    var k = shRow(id), c = shConn(); if (!k) return head('Stock in Shopify', '', 'This product isn’t matched to Shopify.');
    var will = Math.max(Math.floor(Number(k.available) - k.waiting - k.buffer), 0);
    return head(k.code, pill(SH_STATE[k.state][0], SH_STATE[k.state][1]), k.name + (k.title ? ' · in Shopify: ' + k.title : '')) + (shWhy(k) ? '<p class="dsub">' + esc(shWhy(k)) + '</p>' : '') +
      '<div class="item"><div><b>Shopify should show ' + esc(num(will)) + '</b><span class="m">' + esc(num(k.available) + ' available here' + (k.waiting ? ', less ' + k.waiting + ' on orders that are waiting' : '') + ', less ' + k.buffer + ' kept back') + '</span></div></div>' +
      '<div class="item"><div><b>Shopify shows ' + esc(k.seen == null ? 'nothing yet' : num(k.seen)) + '</b><span class="m">' + esc((k.seen_at ? 'Checked ' + ago(k.seen_at).toLowerCase() : 'Not checked yet') + (k.sent_at ? ' · last sent ' + num(k.sent) + ', ' + ago(k.sent_at).toLowerCase() : '')) + '</span></div></div>' +
      (k.shop_price != null ? '<div class="item"><div><b>' + esc(shPriceOff(k) ? 'The prices differ' : 'Same price, ' + money(k.price)) + '</b><span class="m">' + esc(shPriceOff(k) ? money(k.shop_price) + ' in Shopify, ' + money(k.price) + ' here. POWCHEE OS doesn’t change prices in Shopify.' : 'In Shopify and here') + '</span></div></div>' : '') +
      (c && c.location_id ? '<form class="f" data-form="shstock|' + esc(id) + '">' + lab('Send this stock to Shopify', '<select class="field" name="sending">' + opt('yes', 'Yes, keep Shopify up to date', k.sending) + opt('no', 'No, Shopify keeps its own number', !k.sending) + '</select>') +
        lab('Keep back (safety buffer)', '<input class="field" name="buffer" type="number" inputmode="numeric" min="0" max="1000" step="1" value="' + esc(k.buffer) + '">') +
        '<p class="dsub">' + esc(k.sending ? 'Shopify shows this many fewer than you have, in case two sales land at once.' : k.seen != null && k.seen !== will ? 'Switching it on changes the number shoppers can buy from ' + num(k.seen) + ' to ' + num(will) + '.' : 'Shoppers can buy this many fewer than you have, in case two sales land at once.') + '</p>' +
        '<div class="acts"><button class="btn primary" type="submit">Save</button></div></form>' : '<div class="acts">' + btn('Choose the Shopify location first', 'open|shplace', 'primary') + '</div>');
  };
  SUBMIT.shstock = async function (el, id) {
    var b = val(el, 'buffer'), on = val(el, 'sending') === 'yes'; if (!/^\d+$/.test(b)) return toast('Enter how many to keep back, as a whole number. 0 is fine.', true);
    var r = await write(sb.rpc('set_shopify_stock', { p_item: id, p_sending: on, p_buffer: Number(b) }), 'Connections'); if (!r) return;
    ui.drawer = null; await load('shopify_stock_list'); render();
    if (!on) return toast(r.code + ' isn’t sent any more. Shopify keeps the number it shows now.');
    shStockSend(r.code);
  };
  async function shStockSend(code) {
    var r = await shDo('stock', 'Updating…'); if (!r) return; await load('shopify_stock_list'); render();
    var k = code && S.shopify_stock_list.find(function (x) { return x.code === code; });
    if (k) toast(k.state === 'agrees' ? 'Shopify shows ' + num(k.seen) + ' for ' + code + '.' : k.state === 'problem' ? k.error : code + ' is switched on. ' + shWhy(k), k.state === 'problem');
    else toast(r.failed || shStockBad().length ? 'Some products need you.' : r.sent ? r.sent + (r.sent === 1 ? ' number' : ' numbers') + ' updated in Shopify.' : S.shopify_stock_list.some(function (x) { return x.state === 'waiting'; }) ? 'Some numbers wait until every order is checked.' : 'Every number matches already.');
  }
  D.shplace = function () {
    if (!shState.places && !shState.placing) { shState.placing = true; shCall('places', true).then(function (r) { shState.placing = false; shState.places = r.error ? { error: r.error } : r.places; render(); }); }
    var ps = shState.places, c = shConn() || {};
    return head('Where Shopify keeps this stock', '', 'The location your online orders ship from.') + (!ps ? '<p class="dsub">Asking Shopify…</p>' : ps.error ? '<p class="dsub">' + esc(ps.error) + '</p>' :
      '<form class="f" data-form="shplace|x">' + lab('Location in Shopify', '<select class="field" name="place">' + opt('', 'Choose one', !c.location_id) + ps.map(function (l) { return opt(l.id, l.name, l.id === c.location_id); }).join('') + '</select>') + '<div class="acts"><button class="btn primary" type="submit">Save</button></div></form>');
  };
  SUBMIT.shplace = async function (el) {
    var id = val(el, 'place'), l = (shState.places || []).find(function (x) { return x.id === id; }); if (!l) return toast('Choose a location.', true);
    if (await write(sb.rpc('set_shopify_place', { p_id: l.id, p_name: l.name }), 'Connections', ['shopify_connection', 'shopify_stock_list'])) { ui.drawer = null; shState.places = null; toast('Stock goes to ' + l.name + '.'); render(); }
  };
  A.shstocknow = function () { shStockSend(); };
  D.shmatch = function (variant) {
    var u = shUnmatched().find(function (x) { return String(x.l.variant_id) === variant; }), m = shMatch(variant);
    if (!u) return head('Match a product', '', m ? 'Matched to ' + (item(m.item_id) || {}).code + '.' : 'Nothing to match here any more.');
    var free = sellable().filter(function (i) { return !ext(i.id, 'shopify'); }), taken = sellable().filter(function (i) { return ext(i.id, 'shopify'); });
    var like = free.find(function (i) { return u.l.sku && i.code.toLowerCase() === u.l.sku.toLowerCase(); });
    return head('Match a product', '', 'On ' + u.orders.join(', ')) + '<div class="item"><div><b>' + esc(u.l.title) + '</b><span class="m">' + esc('In Shopify · sold at ' + money(u.l.unit) + (u.l.sku ? ' · code ' + u.l.sku : '')) + '</span></div></div>' +
      (free.length ? '<form class="f" data-form="shmatch|' + esc(variant) + '">' + lab('Which of your products is it?', '<select class="field" name="item" aria-label="Your product">' + opt('', 'Choose one', !like) + free.map(function (i) { var pr = price(i.id, 'direct'); return opt(i.id, i.code + ' · ' + i.name + (pr != null ? ' · ' + money(pr) : ''), like && like.id === i.id); }).join('') + '</select>') +
        (like ? '<p class="dsub">' + esc(like.code) + ' has the same code, so it’s picked already. Check that the pouch count is the same too.</p>' : '<p class="dsub">Check that the flavor and the pouch count are the same.</p>') + '<div class="acts"><button class="btn primary" type="submit">Match</button></div></form>' : '<p class="dsub">All your products are matched already. Add this one under Catalog → Items first.</p>') +
      (taken.length ? '<p class="dsub">Already matched: ' + esc(taken.map(function (i) { return i.code; }).join(', ')) + '. To change one, open it under Items and edit its Shopify ID.</p>' : '');
  };
  SUBMIT.shmatch = async function (el, variant) {
    var id = val(el, 'item'); if (!id) return toast('Choose one of your products.', true);
    var u = shUnmatched().find(function (x) { return String(x.l.variant_id) === variant; });
    if (!await write(sb.from('external_ids').insert({ item_id: id, system: 'shopify', external_id: variant, external_sku: u && u.l.sku || null }), 'Connections')) return;
    await Promise.all(PK_AFTER.concat(['external_ids']).map(load)); ui.drawer = null;
    var left = shHeld().length; toast((item(id) || {}).code + ' is matched. ' + (left ? left + (left === 1 ? ' order is' : ' orders are') + ' still waiting.' : 'The orders that waited for it are in.'));
  };
  Object.assign(A, {
    shagain: function () { shState.setup = null; render(); },
    shconnect: async function () { var r = await shDo('connect', 'Connecting…'); if (r) toast('Connected to ' + r.name + '. New orders come in by themselves.'); },
    shsync: async function () {
      shState.busy = 'Checking…'; render();
      await write(sb.rpc('shopify_retry'), 'Connections');
      var r = await shDo('sync', 'Checking…'); if (!r) return;
      var bad = shNeeds().length; toast(r.found ? r.found + (r.found === 1 ? ' change' : ' changes') + ' found.' + (bad ? ' Some need you.' : '') : bad ? 'Nothing new. Some orders still need you.' : 'Nothing new. Everything is in.');
    },
    shoff: async function () {
      var c = shConn(); if (!c || !confirm('Disconnect ' + (c.shop_name || c.shop) + '? New online orders stop coming in until you connect again. The orders already here stay.')) return;
      var r = await shDo('disconnect', 'Disconnecting…'); if (!r) return; shState.setup = null; render();
      toast('Disconnected.' + (r.left ? ' Shopify couldn’t be told (' + r.left + '), but its messages are ignored from now on.' : ''));
    },
    shseen: async function (id) { if (await write(sb.rpc('shopify_flag_seen', { p_order: id }), 'Connections', ['shopify_orders'])) toast('Marked as dealt with.'); }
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
        '<p class="dsub">Available ' + esc(qtyText(r.available, i.uom)) + (Number(r.committed) ? ' · on orders ' + esc(qtyText(r.committed, i.uom)) : '') + (Number(r.short) ? ' · short ' + esc(qtyText(r.short, i.uom)) : '') + (Number(r.unfit) ? ' · past best-by ' + esc(qtyText(r.unfit, i.uom)) : '') + (Number(r.on_hold) ? ' · on hold ' + esc(qtyText(r.on_hold, i.uom)) : '') + ' · value ' + esc(money(r.value)) + (Number(i.min_level) ? ' · minimum ' + esc(qtyText(i.min_level, i.uom)) : '') + '</p>' +
        '<h4>Where it is</h4>' + stockLines(linesOfItem(id), 'item') + soForItem(id) +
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
        '<p class="dsub">' + esc(qtyText(total, i.uom)) + ' in stock · cost ' + esc(money(l.unit_cost, i.uom === 'g' ? 4 : 2)) + ' per ' + esc(i.uom === 'each' ? 'piece' : i.uom) + (l.vendor_id ? ' · from ' + esc((by('vendors', l.vendor_id) || {}).name || '?') : '') + (l.po_line_id ? ' · on ' + esc(lotOrder(l)) : '') + (lotInvoices(l) ? ' · invoice ' + esc(lotInvoices(l)) : '') + (l.supplier_lot ? ' · supplier lot ' + esc(l.supplier_lot) : '') + (l.expires_on ? ' · expires ' + esc(expiryText(l.expires_on)) : FOOD[i.type] ? ' · no expiry date' : '') + '</p>' +
        (q ? '<p class="dsub">' + esc(q) + '</p>' : '') + lotReturnNote(l) +
        (i.type === 'stick' || i.type === 'product' ? '<div class="item"><div><b>Inkjet text</b><span class="m">Set the inkjet to this for the ' + (i.type === 'stick' ? 'sticks' : 'master pouches') + ' of this lot</span></div>' +
          '<span style="font-family:ui-monospace,Menlo,monospace;font-weight:600;white-space:pre">' + esc(inkjetText(l)) + '</span></div>' : '') +
        (checks.length ? '<h4>Checks</h4>' + checks.map(function (c) { return checkRow(c, lotOpen(l)); }).join('') : l.status === 'hold' ? '<p class="dsub">This item has no check list, so the lot can be released as it is.</p>' : '') +
        (l.status === 'hold' ? '<div class="acts">' + btn('Release', 'lotrelease|' + id, 'primary') + btn('Reject lot', 'open|lotreject:' + id, 'danger') + '</div>' : '') +
        (['ingredient', 'packaging', 'filament'].indexOf(i.type) >= 0 ? '<h4>Documents</h4>' + (i.type === 'ingredient' && !activeDocs('lot_id', id).some(function (d) { return d.kind === 'coa'; }) ? '<div class="item"><div><b>No certificate of analysis ' + pill('Missing', 'warn') + '</b><span class="m">Attach the supplier’s certificate for this lot.</span></div>' + btn('Attach', 'open|docnew:coa~lot~' + id, 'primary') + '</div>' : '') +
          (activeDocs('lot_id', id).length || i.type !== 'ingredient' ? docRows(activeDocs('lot_id', id)) : '') +
          (i.type !== 'ingredient' ? '<div class="acts">' + btn('+ Add document', 'open|docnew:coa~lot~' + id) + '</div>' : '') : '') +
        '<h4>Where it is</h4>' + stockLines(here, 'lot') +
        '<h4>Movements</h4>' + movesList(moves) +
        '<div class="acts">' + labelButtons('lot', id) + (madeRun ? btn('As built', 'open|built:' + id) : '') + btn('Trace', 'open|trace:' + id) + (lotOrderId(l) ? btn('Order ' + lotOrder(l), 'open|po:' + lotOrderId(l)) : '') + (madeRun ? btn('Run ' + madeRun.code, 'open|run:' + madeRun.id) : '') + (caseSize(l.item_id) ? btn('Case label (4×6)', (dymoState.ok ? 'label' : 'printlist') + '|case|' + id) : '') + (total > 0 && !rejected ? btn('Fix cost', 'open|revalue:' + l.item_id + '~' + id) : '') +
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
    // receive:<item>~<bin>~<order line>
    receive: function (arg) {
      var parts = (arg || '').split('~'), itemId = parts[0] || '', it = item(itemId) || {}, pre = parts[2] ? by('po_lines', parts[2]) : null, open = itemId ? openLinesFor(itemId) : [];
      var ln = pre || open[0] || null, po = ln ? by('purchase_orders', ln.po_id) : null;
      var locId = parts[1] || recvBin(itemId);
      return head('Receive stock', '', pre ? it.code + ' · ' + it.name + ', on ' + po.code : 'A delivery, or stock you already have (starting stock).') +
        '<form class="f" data-form="receive|x">' +
        lab('Item', '<select class="field" name="item" data-recv-item>' + (itemId ? '' : opt('', 'Choose an item…')) + itemOptions(itemId) + '</select>') +
        '<div data-recv-orders' + (open.length || pre ? '' : ' hidden') + '>' + lab('On order', '<select class="field" name="poline" data-recv-po>' + orderLineOptions(itemId, ln && ln.id) + '</select>') + '</div>' +
        lab('From vendor', '<select class="field" name="vendor" data-recv-vendor' + (po ? ' disabled' : '') + '>' + vendorOptions(po ? po.vendor_id : itemId ? defaultVendor(itemId) : '') + '</select>') +
        lab('Into', '<select class="field" name="loc"' + (parts[1] ? '' : ' data-recv-auto') + '>' + locOptions(locId) + '</select>') +
        '<div class="row"><label style="flex:1">Quantity<input class="field" name="qty" aria-label="Quantity" inputmode="decimal" required value="' + esc(ln ? recvQty(ln) : '') + '"></label>' +
        '<label style="flex:1">Counted in<select class="field" name="unit" aria-label="Counted in">' + unitOptions(it, ln) + '</select></label></div>' +
        lab('Cost per unit (leave empty for the usual one)', '<input class="field" name="cost" inputmode="decimal" placeholder="' + esc(recvCostHint(it, ln)) + '">') +
        '<div data-food' + (itemId && !usesLots(it) ? ' hidden' : '') + '><div class="row"><label style="flex:1">Expiry date<input class="field" name="exp" type="date" aria-label="Expiry date"></label><label style="flex:1">Supplier lot no.<input class="field" name="slot" aria-label="Supplier lot number"></label></div>' +
        lab('POWCHEE lot code (leave empty for a new one)', '<input class="field" name="lot" data-upper="1" autocapitalize="characters" placeholder="e.g. L-261208-01 to add to an existing lot">') +
        lab('Certificate of analysis (optional, or attach it later)', '<input class="field" type="file" name="coa" accept="application/pdf,image/*">') + '</div>' +
        '<label class="ck"><input type="checkbox" name="opening" data-recv-opening aria-label="Starting stock"> This is starting stock, not a new delivery</label>' +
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
  /* ---------------- a supplier's price for one item
   * Stored per gram or per piece; shown and typed the way suppliers quote it (per lb, per kg, per 50 lb bag).
   * A box left as it was is not saved again, so opening and saving never shifts a price by a rounding.
   */
  var LB = 453.59237, WEIGHTS = { lb: LB, kg: 1000, g: 1, oz: LB / 16 };
  var supEdit = null;                    // what is typed in the open price panel, kept across redraws: {key, v}
  function pieceWord(u) { return u === 'each' ? 'piece' : u; }
  function sizeFactor(k) { return WEIGHTS[k] || Number(k) || 1; }
  function sizeUnits(uom) { return uom === 'g' ? [['lb', 'lb'], ['kg', 'kg'], ['g', 'g'], ['oz', 'oz']] : [['1', pieceWord(uom) + 's']]; }
  function priceBases(uom) { return (uom === 'g' ? [['lb', 'per lb'], ['kg', 'per kg'], ['g', 'per g'], ['oz', 'per oz']] : [['1', 'per ' + pieceWord(uom)], ['100', 'per 100'], ['1000', 'per 1,000']]).concat([['pack', 'per pack']]); }
  function toSize(q, uom) {
    q = Number(q); if (uom !== 'g') return [trimNum(q, 3), '1'];
    var t = packSize(q, uom).split(' '); return t[1] === 'g' ? [trimNum(q, 3), 'g'] : [t[0].replace(/,/g, ''), t[1]];
  }
  function priceBasis(s, uom) {
    var u = Number(s.unit_cost); if (uom !== 'g') return u >= 0.01 || !u ? '1' : '1000';
    if (s.pack_qty) return toSize(s.pack_qty, uom)[1] === 'lb' ? 'lb' : 'kg';
    var even = function (f) { var c = packPrice(u, f); return Math.abs(c * 100 - Math.round(c * 100)) < 1e-6; };
    return !even(1000) && even(LB) ? 'lb' : 'kg';
  }
  function supplyInit(s, uom) {
    if (!s) return { price: '', basis: uom === 'g' ? 'lb' : '1', pack: '', packu: uom === 'g' ? 'lb' : '1', min: '', minu: uom === 'g' ? 'lb' : '1', sku: '', chk: false };
    var b = priceBasis(s, uom), pk = s.pack_qty ? toSize(s.pack_qty, uom) : ['', uom === 'g' ? b : '1'], n = s.pack_qty && s.min_order_qty ? Number(s.min_order_qty) / Number(s.pack_qty) : null;
    var mn = !s.min_order_qty ? ['', s.pack_qty ? 'pack' : uom === 'g' ? b : '1'] : n && Math.abs(n - Math.round(n)) < 0.001 ? [String(Math.round(n)), 'pack'] : toSize(s.min_order_qty, uom);
    return { price: trimNum(packPrice(Number(s.unit_cost), sizeFactor(b)), b === 'g' || b === '1' ? 6 : 4), basis: b, pack: pk[0], packu: pk[1], min: mn[0], minu: mn[1], sku: s.vendor_sku || '', chk: !s.needs_check };
  }
  // The typed boxes as what is stored; anything not touched keeps the stored number exactly.
  function supplyParse(v, s, uom) {
    var i0 = supplyInit(s, uom), same = function (ks) { return !!s && ks.every(function (k) { return String(v[k]).trim() === String(i0[k]); }); }, o = {};
    var price = poN(v.price), pack = poN(v.pack), min = poN(v.min);
    if (price === null || !(price >= 0)) return { bad: 'Enter the price.' };
    if (pack !== null && !(pack > 0)) return { bad: 'The pack size must be above zero, or empty if they sell any amount.' };
    if (min !== null && !(min > 0)) return { bad: 'The minimum must be above zero, or empty if there is none.' };
    o.pack = same(['pack', 'packu']) ? (s.pack_qty == null ? null : Number(s.pack_qty)) : pack === null ? null : Number((pack * sizeFactor(v.packu)).toFixed(3));
    if (o.pack === null && v.basis === 'pack') return { bad: 'Enter the pack size, so the price per pack can be worked out.' };
    if (o.pack === null && min !== null && v.minu === 'pack') return { bad: 'Enter the pack size, or give the minimum as an amount.' };
    o.unit = same(['price', 'basis'].concat(v.basis === 'pack' ? ['pack', 'packu'] : [])) ? Number(s.unit_cost) : Number((price / (v.basis === 'pack' ? o.pack : sizeFactor(v.basis))).toFixed(10));
    if (price > 0 && !(o.unit > 0)) return { bad: 'That price is too small per ' + pieceWord(uom) + ' to keep. Check what it is per.' };
    o.min = same(['min', 'minu'].concat(v.minu === 'pack' ? ['pack', 'packu'] : [])) ? (s.min_order_qty == null ? null : Number(s.min_order_qty)) : min === null ? null : Number((min * (v.minu === 'pack' ? o.pack : sizeFactor(v.minu))).toFixed(3));
    return o;
  }
  // The smallest order, the way What to buy rounds it: at least the minimum, in whole packs.
  function smallestOrder(o) { return o.pack ? Math.max(1, Math.ceil((o.min || 0) / o.pack - 1e-9)) * o.pack : o.min; }
  function perText(unit, uom) {
    if (uom !== 'g') return money(unit, 4) + ' per ' + pieceWord(uom);
    return money(packPrice(unit, LB)) + ' per lb, ' + money(packPrice(unit, 1000)) + ' per kg';
  }
  function supplyText(s) {
    var uom = (item(s.item_id) || {}).uom, o = { pack: Number(s.pack_qty) || null, min: Number(s.min_order_qty) || null }, b = priceBasis(s, uom), small = smallestOrder(o);
    var first = uom === 'g' ? money(packPrice(Number(s.unit_cost), sizeFactor(b))) + ' per ' + b : b === '1000' ? money(Number(s.unit_cost) * 1000) + ' per 1,000' : money(s.unit_cost, 4) + ' per ' + pieceWord(uom);
    return [first, o.pack ? 'packs of ' + packSize(o.pack, uom) + ' (' + money(packPrice(Number(s.unit_cost), o.pack)) + ')' : '', small && o.min ? 'smallest order ' + packSize(small, uom) : 'no minimum on file'].filter(Boolean).join(' · ');
  }
  function supplyPreview(v, s, uom) {
    var o = supplyParse(v, s, uom); if (o.bad) return v.price === '' && !s ? '' : o.bad;
    var small = smallestOrder(o), was = s ? Number(s.unit_cost) : null, ch = was ? (o.unit - was) / was * 100 : 0; if (Math.abs(ch) < 0.05) ch = 0;
    return perText(o.unit, uom) + '.' + (o.pack ? ' A pack of ' + packSize(o.pack, uom) + ' is ' + money(packPrice(o.unit, o.pack)) + '.' : '') + (small ? ' Smallest order: ' + packSize(small, uom) + ', ' + money(small * o.unit) + '.' : ' No minimum.') +
      (ch ? ' ' + (ch > 0 ? 'Up ' : 'Down ') + trimNum(Math.abs(ch), Math.abs(ch) < 10 ? 1 : 0) + '% from ' + (uom === 'g' ? money(packPrice(was, sizeFactor(priceBasis(s, uom)))) + ' per ' + priceBasis(s, uom) : money(was, 4)) + '.' : '');
  }
  function supplyToCheck() {
    return S.vendor_items.filter(function (x) { var v = by('vendors', x.vendor_id), i = item(x.item_id); return x.needs_check && x.status === 'active' && v && v.status === 'active' && i && i.status === 'active' && !placeholderVendor(v); })
      .sort(function (a, b) { return supplyOrder(a) < supplyOrder(b) ? -1 : 1; });
  }
  // By supplier, so one call covers all they sell you. Filament last: price watch reads those every day.
  function supplyOrder(x) { return (item(x.item_id).type === 'filament' ? '2 ' : '1 ') + by('vendors', x.vendor_id).name + ' ' + item(x.item_id).code; }
  function supplyCheckCard() {
    var list = supplyToCheck(); if (!list.length) return '';
    return card('Supplier prices to check', list.length + (list.length === 1 ? ' price' : ' prices') + ' you haven’t confirmed yet, by supplier. Open one, correct it, and tick that you checked it.', tbl(['Item', 'Name', 'Supplier', 'On file'], list.map(function (x) {
      var i = item(x.item_id); return [i.code, i.name, by('vendors', x.vendor_id).name, supplyText(x)];
    }), { open: function (k) { return 'supply:' + list[k].id; } }), { tools: btn('Start checking', 'open|supply:' + list[0].id, 'primary') });
  }
  // supply:<price id>, or supply:new~<vendor>~<item>
  D.supply = function (arg) {
    var n = arg.split('~'), isNew = n[0] === 'new', s = isNew ? null : by('vendor_items', n[0]), v = by('vendors', isNew ? n[1] : (s || {}).vendor_id), i = item(isNew ? n[2] : (s || {}).item_id);
    if (!v || !i) return head('Supplier price', '', 'Not found.');
    if (isNew) { var had = S.vendor_items.find(function (x) { return x.vendor_id === v.id && x.item_id === i.id; }); if (had) return D.supply(had.id); }
    var u = i.uom, x = supEdit && supEdit.key === arg ? supEdit.v : supplyInit(s, u);
    var sel = function (name, list, label) { return '<select class="field" name="' + name + '" aria-label="' + esc(label) + '" style="width:112px">' + list.map(function (o) { return opt(o[0], o[1], o[0] === x[name]); }).join('') + '</select>'; };
    var box = function (name, label, ph) { return '<input class="field" name="' + name + '" inputmode="decimal" aria-label="' + esc(label) + '" placeholder="' + esc(ph || '') + '" value="' + esc(x[name]) + '" style="flex:1;min-width:0;width:0">'; };
    var left = supplyToCheck().filter(function (y) { return !s || y.id !== s.id; }), next = left.find(function (y) { return s && supplyOrder(y) > supplyOrder(s); }) || left[0];
    var others = S.vendor_items.filter(function (y) { return y.item_id === i.id && y.status === 'active' && (!s || y.id !== s.id) && !placeholderVendor(by('vendors', y.vendor_id)); });
    var watched = s && S.price_watch.some(function (w) { return w.vendor_item_id === s.id && w.watched; });
    return head(i.code + ' from ' + v.name, (s && s.status === 'archived' ? pill('Archived') : (s && s.needs_check ? pill('Needs check') : '') + (s && s.preferred ? ' ' + pill('Preferred', 'ok') : '')), i.name) +
      '<form class="f" data-form="supply|' + esc(arg) + '" data-supply="' + esc(arg) + '">' +
      '<label>Price<div class="row" style="flex-wrap:nowrap"><span class="muted">$</span>' + box('price', 'Price', 'e.g. 1.98') + sel('basis', priceBases(u), 'Price is per') + '</div></label>' +
      '<label>Pack size they sell (empty if any amount)<div class="row" style="flex-wrap:nowrap">' + box('pack', 'Pack size', u === 'g' ? 'e.g. 50' : 'e.g. 500') + sel('packu', sizeUnits(u), 'Pack size in') + '</div></label>' +
      '<label>Minimum order (empty if none)<div class="row" style="flex-wrap:nowrap">' + box('min', 'Minimum order', 'e.g. 1') + sel('minu', [['pack', 'packs']].concat(sizeUnits(u)), 'Minimum order in') + '</div></label>' +
      '<p class="dsub" data-supply-preview style="margin:0">' + esc(supplyPreview(x, s, u)) + '</p>' +
      lab('Their item number (printed on orders)', '<input class="field" name="sku" value="' + esc(x.sku) + '">') +
      '<label class="ck"><input type="checkbox" name="chk"' + (x.chk ? ' checked' : '') + '> I’ve checked this price, pack size and minimum with them</label>' +
      (watched ? '<p class="dsub" style="margin:0">Price watch reads this one daily. Recipes use the price saved here until you take a new one from Price watch.</p>' : '') +
      '<div class="acts"><button class="btn primary" type="submit">Save</button>' + (next && s ? btn('Next to check: ' + item(next.item_id).code, 'open|supply:' + next.id) : '') + '</div></form>' +
      (s ? '<p class="dsub">' + esc(s.status === 'archived' ? 'You don’t buy it here any more, so this price isn’t used.' : s.preferred ? 'Recipes use this price, and To buy orders it from here.' : 'Recipes use the preferred supplier’s price, not this one.') + ' Orders already drafted or sent keep their own price.</p>' : '') +
      '<h4>Other suppliers of ' + esc(i.code) + '</h4>' + (others.map(function (y) { return '<div class="item"><div><b>' + esc(by('vendors', y.vendor_id).name) + (y.preferred ? ' ' + pill('Preferred', 'ok') : '') + (y.needs_check ? ' ' + pill('Needs check') : '') + '</b><span class="m">' + esc(supplyText(y)) + '</span></div>' + btn('Open', 'open|supply:' + y.id) + '</div>'; }).join('') || '<p class="dsub">None on file.</p>') +
      (s ? historyOf('vendor_items', s.id) : '') + '<div class="acts">' + (s && s.status === 'active' && !s.preferred ? btn('Make preferred', 'prefer|' + s.id) : '') + btn('Vendor', 'open|vendor:' + v.id) + btn('Item', 'open|item:' + i.id) +
      (s ? s.status === 'archived' ? btn('Buy it here again', 'supplystatus|' + s.id + '|active') : btn('Stop buying it here', 'supplystatus|' + s.id + '|archived', 'danger') : '') + '</div>';
  };
  function supplyRead(f) { var v = {}; ['price', 'basis', 'pack', 'packu', 'min', 'minu', 'sku', 'chk'].forEach(function (k) { v[k] = val(f, k); }); return v; }
  var SUPPLY_AFTER = ['vendor_items', 'costs', 'what_to_buy', 'price_watch', 'price_landed'];
  SUBMIT.supplyadd = async function (el, vid) { ui.drawer = 'supply:new~' + vid + '~' + val(el, 'item_id'); };
  SUBMIT.supply = async function (el, arg) {
    var n = arg.split('~'), isNew = n[0] === 'new', s = isNew ? null : by('vendor_items', n[0]), i = item(isNew ? n[2] : (s || {}).item_id); if (!i) return;
    var v = supplyRead(el), o = supplyParse(v, s, i.uom); if (o.bad) return toast(o.bad, true);
    var was = s ? Number(s.unit_cost) : 0, times = was && o.unit ? Math.max(o.unit / was, was / o.unit) : 1;
    if (times >= 2 && !confirm('The new price is ' + trimNum(times, 1) + ' times ' + (o.unit > was ? 'higher' : 'lower') + ' than the one on file: ' + perText(o.unit, i.uom) + ', against ' + perText(was, i.uom) + '. Is it per the right amount?')) return;
    var row = { unit_cost: o.unit, pack_qty: o.pack, min_order_qty: o.min, vendor_sku: v.sku || null, needs_check: !v.chk };
    var res = await write(isNew ? sb.from('vendor_items').insert(Object.assign({ vendor_id: n[1], item_id: n[2] }, row)).select().single() : sb.from('vendor_items').update(row).eq('id', s.id).select().single(), CAUSE);
    if (!res) return;
    supEdit = null;
    await load('vendor_items');
    if (isNew) await supplySettle(i.id);
    queue(SUPPLY_AFTER); ui.drawer = 'supply:' + res.id;
    var left = supplyToCheck().length; toast('Saved.' + (left ? ' ' + left + (left === 1 ? ' price' : ' prices') + ' left to check.' : s && s.needs_check && v.chk ? ' Every supplier price is checked.' : ''));
  };
  // An item always has a preferred real supplier when it has any: if none is marked, the cheapest one is. Recipes and
  // To buy then never fall back to a catalog stand-in price.
  function realSuppliers(itemId) {
    return S.vendor_items.filter(function (x) { var v = by('vendors', x.vendor_id); return x.item_id === itemId && x.status === 'active' && v && v.status === 'active' && !placeholderVendor(v); }).sort(function (a, b) { return a.unit_cost - b.unit_cost; });
  }
  async function supplySettle(itemId) {
    var list = realSuppliers(itemId); if (!list.length || list.some(function (x) { return x.preferred; })) return null;
    await A.prefer(list[0].id); await load('vendor_items'); return by('vendors', list[0].vendor_id).name;
  }
  A.supplystatus = async function (id, st) {
    var s = by('vendor_items', id), i = item((s || {}).item_id) || {}, v = by('vendors', (s || {}).vendor_id) || {}; if (!s) return;
    if (st === 'archived' && !confirm('Stop buying ' + i.code + ' from ' + v.name + '?' + (s.preferred ? (function () { var o = realSuppliers(i.id).filter(function (x) { return x.id !== id; })[0]; return o ? ' Recipes and To buy will use ' + by('vendors', o.vendor_id).name + ' instead.' : ' It has no other supplier, so recipes go back to the catalog price and To buy lists it with no vendor.'; })() : '') + ' You can bring it back later.')) return;
    if (await write(sb.from('vendor_items').update(st === 'archived' ? { status: st, preferred: false } : { status: st }).eq('id', id), CAUSE)) { await load('vendor_items'); var now = await supplySettle(i.id); queue(SUPPLY_AFTER); render(); toast((st === 'archived' ? 'Archived.' : 'Restored.') + (now ? ' ' + now + ' is now preferred for ' + i.code + '.' : '')); }
  };
  // Leaving the price panel with something typed but not saved asks first.
  function supplyLeave() {
    if (!supEdit) return true;
    var n = supEdit.key.split('~'), s = n[0] === 'new' ? null : by('vendor_items', n[0]), i = item(n[0] === 'new' ? n[2] : (s || {}).item_id) || {}, was = supplyInit(s, i.uom);
    if (Object.keys(was).some(function (k) { return String(supEdit.v[k]).trim() !== String(was[k]); }) && !confirm('Leave without saving the changes to ' + i.code + '?')) return false;
    supEdit = null; return true;
  }
  // The same for a bill. What was filled in is worked out afresh next time, so it never goes by old numbers.
  function billLeave() {
    if (billEdit && billEdit.touched && !confirm('Leave without saving what you typed on this bill?')) return false;
    billEdit = null; return true;
  }
  ['open', 'close', 'go'].forEach(function (k) { var base = A[k]; A[k] = function () { if (supplyLeave() && billLeave()) base.apply(null, arguments); }; });
  ['input', 'change'].forEach(function (ev) {
    document.addEventListener(ev, function (e) {
      var f = e.target.form; if (!f || !f.dataset.supply) return;
      var n = f.dataset.supply.split('~'), s = n[0] === 'new' ? null : by('vendor_items', n[0]), i = item(n[0] === 'new' ? n[2] : (s || {}).item_id) || {};
      supEdit = { key: f.dataset.supply, v: supplyRead(f) };
      f.querySelector('[data-supply-preview]').textContent = supplyPreview(supEdit.v, s, i.uom);
    });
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
  function vendorOptions(sel) {
    var list = buyVendors(), x = sel && !list.some(function (v) { return v.id === sel; }) ? by('vendors', sel) : null;
    return opt('', 'Not recorded') + (x ? [x] : []).concat(list).map(function (v) { return opt(v.id, v.name, v.id === sel); }).join('');
  }
  // Pieces of the receive form that follow the item and the order chosen on it.
  function orderLineOptions(itemId, sel) {
    var list = openLinesFor(itemId), x = sel && !list.some(function (l) { return l.id === sel; }) ? by('po_lines', sel) : null, u = (item(itemId) || {}).uom;
    return (x ? [x] : []).concat(list).map(function (l) {
      var o = by('purchase_orders', l.po_id) || {}; return opt(l.id, o.code + ' · ' + ((by('vendors', o.vendor_id) || {}).name || '?') + ' · ' + (l.pack_qty ? trimNum(lineLeft(l) / Number(l.pack_qty), 3) + ' × ' + packSize(l.pack_qty, u) : qtyText(lineLeft(l), u)) + ' to come', l.id === sel);
    }).join('') + opt('', 'Not on an order', !sel);
  }
  // Where the item already is (the place with the most of it), else the warehouse itself. Never some other item's bin.
  function recvBin(itemId) {
    var here = linesOfItem(itemId).filter(function (x) { return (loc(x.location_id) || {}).status === 'active'; }).sort(function (a, b) { return Number(b.qty) - Number(a.qty); })[0];
    return here ? here.location_id : (shipSite() || activeLocations()[0] || {}).id;
  }
  function recvPack(it, ln) { var v = ln ? null : S.vendor_items.find(function (x) { return x.item_id === it.id && x.status === 'active' && x.vendor_id === defaultVendor(it.id); }); return Number((ln || v || {}).pack_qty) || null; }
  function unitOptions(it, ln) {
    if (!it.id) return opt('1', 'Choose an item');
    var pack = recvPack(it, ln); return (pack && pack !== 1 ? opt(pack, 'Packs of ' + packSize(pack, it.uom), !!ln) : '') + opt('1', UOM_LABEL[it.uom] || it.uom, !ln || !pack);
  }
  function recvQty(ln) { return trimNum(ln.pack_qty ? lineLeft(ln) / Number(ln.pack_qty) : lineLeft(ln), 3); }
  function recvCostHint(it, ln) { var per = it.uom === 'each' ? 'piece' : it.uom; return !it.id ? 'Catalog cost' : ln ? 'Order price: ' + money(ln.unit_price, 4) + ' per ' + per : 'Catalog: ' + money(catalogCost(it.id), 4) + ' per ' + per; }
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
    recvundo: async function (id) {
      var r0 = by('po_receipts', id); if (!r0) return;
      var l = by('po_lines', r0.po_line_id) || {}, i = item(l.item_id) || {}, o = by('purchase_orders', l.po_id) || {};
      if (!confirm('Undo receiving ' + qtyText(r0.qty, i.uom) + ' ' + i.code + '? It leaves stock, and ' + o.code + ' is open for it again.')) return;
      var r = await stockAction('undo_receipt', { p_receipt: id, p_note: null }, 'Undo receiving ' + qtyText(r0.qty, i.uom) + ' ' + i.code + ' on ' + o.code);
      if (r && !r.queued) { queue(PO_AFTER); toast('Undone. ' + o.code + ' is open for it again.'); }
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
      var itemId = val(el, 'item'), it = item(itemId), n = numVal(el, 'qty'), c = numVal(el, 'cost'), opening = !!val(el, 'opening');
      if (!it) return toast('Choose an item.', true);
      if (!n || n <= 0) return toast('Enter a quantity above zero.', true);
      var q = Math.round(n * (Number(val(el, 'unit')) || 1) * 1000) / 1000, ln = opening ? null : by('po_lines', val(el, 'poline')), po = ln ? by('purchase_orders', ln.po_id) : null;
      if (ln && Number(ln.received_qty) + q > Number(ln.qty) * 1.1 && !val(el, 'note')) return toast('That is more than 10% over what ' + po.code + ' ordered. Check the quantity, or add a note saying why.', true);
      var r = await stockAction('receive_stock', { p_item: itemId, p_location: val(el, 'loc'), p_qty: q, p_unit_cost: c, p_lot_code: usesLots(it) ? (val(el, 'lot') || null) : null,
        p_supplier_lot: usesLots(it) ? (val(el, 'slot') || null) : null, p_expires_on: usesLots(it) ? (val(el, 'exp') || null) : null, p_note: val(el, 'note') || null,
        p_opening: opening, p_local_date: localDate(), p_vendor: val(el, 'vendor') || null, p_po_line: ln ? ln.id : null }, (opening ? 'Starting stock ' : 'Receive ') + qtyText(q, it.uom) + ' ' + it.code + (po ? ' on ' + po.code : ''));
      var coa = el.querySelector('[name=coa]'), coaFile = usesLots(it) && coa && coa.files ? coa.files[0] : null;
      if (r && !r.queued && r.lot_id && coaFile) await addDocument(coaFile, { kind: 'coa', title: 'Certificate of analysis · ' + it.code + ' lot ' + r.lot_code, item_id: itemId, lot_id: r.lot_id });
      if (r && !r.queued && ln) queue(PO_AFTER);
      var more = r && r.po_code ? ' ' + (Number(r.over_qty) > 0 ? qtyText(r.over_qty, it.uom) + ' more than ' + r.po_code + ' ordered.' : Number(r.open_qty) > 0 ? qtyText(r.open_qty, it.uom) + ' still to come on ' + r.po_code + '.' : r.po_status === 'received' ? r.po_code + ' is complete.' : 'Other items on ' + r.po_code + ' are still to come.') : '';
      done(r, 'Received ' + qtyText(q, it.uom) + ' ' + it.code + '.' + more, r && r.lot_id ? 'lot:' + r.lot_id : ln ? 'po:' + ln.po_id : 'stockitem:' + itemId);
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
  function recvFollow(f, it, ln) {
    var vs = f.querySelector('[data-recv-vendor]'), po = ln ? by('purchase_orders', ln.po_id) : null;
    vs.innerHTML = vendorOptions(po ? po.vendor_id : it.id ? defaultVendor(it.id) : ''); vs.disabled = !!po;
    f.querySelector('[name=unit]').innerHTML = unitOptions(it, ln); f.querySelector('[name=qty]').value = ln ? recvQty(ln) : '';
    f.querySelector('[name=cost]').placeholder = recvCostHint(it, ln);
    var to = f.querySelector('[data-recv-auto]'); if (to && it.id) to.value = recvBin(it.id);       // follows the item until a bin is picked by hand
  }
  // Live form helpers: the receive form follows the chosen item; the assemble form shows its parts.
  document.addEventListener('change', function (e) {
    var f = e.target.form; if (!f) return;
    if (e.target.hasAttribute('data-recv-item')) {
      var it = item(e.target.value) || {}, un = f.querySelector('[data-unit]'); if (un) un.textContent = UOM_LABEL[it.uom] || '';
      f.querySelector('[data-food]').hidden = !usesLots(it);
      f.querySelector('[name=cost]').placeholder = it.id ? 'Catalog: ' + money(catalogCost(it.id), 4) : 'Catalog cost';
      if (f.querySelector('[data-recv-po]')) {
        var first = f.querySelector('[data-recv-opening]').checked ? null : openLinesFor(it.id)[0];
        f.querySelector('[data-recv-po]').innerHTML = orderLineOptions(it.id, first && first.id); f.querySelector('[data-recv-orders]').hidden = !openLinesFor(it.id).length;
        recvFollow(f, it, first);
      }
    }
    if (e.target.hasAttribute('data-recv-auto')) e.target.removeAttribute('data-recv-auto');
    if (e.target.hasAttribute('data-recv-po')) { if (e.target.value) f.querySelector('[data-recv-opening]').checked = false; recvFollow(f, item(val(f, 'item')) || {}, by('po_lines', e.target.value)); }
    if (e.target.hasAttribute('data-recv-opening') && e.target.checked) { f.querySelector('[data-recv-po]').value = ''; recvFollow(f, item(val(f, 'item')) || {}, null); }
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
    certificate: 'Certificate (organic, kosher, GFSI…)', insurance: 'Insurance', agreement: 'Agreement or letter', invoice: 'Invoice or receipt', other: 'Other' };
  var ALLERGENS = [['milk', 'Milk'], ['eggs', 'Eggs'], ['fish', 'Fish'], ['shellfish', 'Crustacean shellfish'], ['tree_nuts', 'Tree nuts'],
    ['peanuts', 'Peanuts'], ['wheat', 'Wheat'], ['soy', 'Soy'], ['sesame', 'Sesame']];
  var DOC_TYPES = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif', webp: 'image/webp' };
  function allergenName(a) { var x = ALLERGENS.find(function (y) { return y[0] === a; }); return x ? x[1] : a; }
  function allergenText(list) { return list && list.length ? list.map(allergenName).join(', ') : 'None'; }
  function activeDocs(field, id) { return S.documents.filter(function (d) { return d.status === 'active' && d[field] === id; }).sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; }); }
  function docCovers(d) {
    var v = by('vendors', d.vendor_id), i = item(d.item_id), l = d.lot_id ? lot(d.lot_id) : null, bl = d.bill_id ? by('bills', d.bill_id) : null;
    return [v ? v.name : '', bl ? 'invoice ' + bl.number : '', i ? i.code : '', l ? 'lot ' + l.code : ''].filter(Boolean).join(' · ') || 'POWCHEE';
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
      var pre = old ? { kind: old.kind, vendor_id: old.vendor_id, item_id: old.item_id, lot_id: old.lot_id, bill_id: old.bill_id, title: old.title } : { kind: p[0] || 'coa' };
      if (!old && p[1]) pre[p[1] + '_id'] = p[2];
      if (pre.lot_id && !pre.item_id) pre.item_id = (lot(pre.lot_id) || {}).item_id;
      var preBill = pre.bill_id ? by('bills', pre.bill_id) : null; if (preBill) pre.vendor_id = preBill.vendor_id;
      var vendors = S.vendors.filter(function (v) { return v.status === 'active'; }).sort(function (a, b) { return a.name < b.name ? -1 : 1; });
      return head(old ? 'Replace ' + old.title : 'Add a document', '', old ? 'The new file becomes the current one. The old one is kept, archived, and stays in History.' : 'A PDF or a photo. It is stored privately: only you can open it.') +
        '<form class="f" data-form="docnew|' + esc(old ? old.id : '') + '">' + (preBill ? '<input type="hidden" name="bill_id" value="' + esc(preBill.id) + '"><p class="dsub" style="margin:0">For invoice ' + esc(preBill.number) + '.</p>' : '') +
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
      var meta = { kind: kind, vendor_id: val(el, 'vendor_id') || null, item_id: val(el, 'item_id') || null, lot_id: val(el, 'lot_id') || null, bill_id: val(el, 'bill_id') || null, issued_on: iss, expires_on: exp, notes: val(el, 'notes') || null, replaces_id: old ? old.id : null };
      if (iss && exp && exp < iss) return toast('It can’t expire before it was issued.', true);
      if (meta.lot_id && meta.item_id && (lot(meta.lot_id) || {}).item_id !== meta.item_id) return toast('That lot belongs to another item.', true);
      var cover = meta.bill_id ? (by('vendors', meta.vendor_id) || {}).name + ' ' + (by('bills', meta.bill_id) || {}).number : meta.lot_id ? (item((lot(meta.lot_id) || {}).item_id) || {}).code + ' lot ' + (lot(meta.lot_id) || {}).code : meta.item_id ? (item(meta.item_id) || {}).code : meta.vendor_id ? (by('vendors', meta.vendor_id) || {}).name : '';
      meta.title = val(el, 'title') || ((DOC_KIND[kind] || 'Document').replace(/ \(.*\)$/, '') + (cover ? ' · ' + cover : ''));
      var d = await addDocument(el.querySelector('[name=file]').files[0], meta);
      if (!d) return;
      toast(old ? 'Replaced. The old file is kept, archived.' : 'Document added.'); ui.drawer = d.bill_id ? 'bill:' + d.bill_id : 'doc:' + d.id;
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
    return Promise.all([sb.rpc('trace_lot', { p_lot: lotId }), sb.rpc('trace_orders', { p_lot: lotId })]).then(function (both) {
      var t = both[0], so = both[1];
      if (t.error || so.error) return { error: t.error || so.error };
      var ids = {}; (t.data || []).forEach(function (r) { ids[r.lot_id] = 1; });
      return sb.from('lot_flow').select('*').in('lot_id', Object.keys(ids)).then(function (f) {
        return f.error ? { error: f.error } : { data: { rows: t.data || [], flow: f.data || [], orders: so.data || [] } };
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
    if (Number(f.to_orders)) parts.push(qtyText(f.to_orders, u) + ' packed for orders');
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
  var BOUGHT = { ingredient: true, packaging: true, filament: true };
  function runCodes(x) { return Object.keys(x.runs).map(function (r) { return (by('runs', r) || {}).code; }).filter(Boolean).join(', '); }
  // Totals of what was made from the lot, per unit: made, in stock, used to make the lots that
  // follow (so already counted further down), and what left stock some other way.
  function traceTotals(fw) {
    var t = {};
    fw.forEach(function (x) { var i = item((lot(x.lot_id) || {}).item_id) || {}, k = i.type === 'product' || i.type === 'stick' ? i.uom : null; if (!k) return;
      var y = t[k] || (t[k] = { made: 0, stock: 0, used: 0, sent: 0 }); y.sent += Number(x.flow.to_orders) || 0; y.made += Number(x.flow.came_in) || 0; y.stock += Number(x.flow.on_hand) || 0; y.used += Number(x.flow.used) || 0; });
    return Object.keys(t).map(function (u) { return { u: u, made: t[u].made, stock: t[u].stock, used: t[u].used, sent: t[u].sent, gone: t[u].made - t[u].stock - t[u].used - t[u].sent }; });
  }
  function totalsText(t) {
    return qtyText(t.made, t.u) + ' made: ' + [qtyText(t.stock, t.u) + ' in stock'].concat(t.used ? [qtyText(t.used, t.u) + ' packed into the lots listed'] : [])
      .concat(t.sent ? [qtyText(t.sent, t.u) + ' packed for orders'] : []).concat([t.gone > 0 ? qtyText(t.gone, t.u) + ' left stock (see each lot)' : 'none left stock otherwise']).join(', ');
  }
  // The orders a trace reached, one entry per order and box, and how to reach the customer.
  function traceOrders(d) {
    var acc = {}; (d.orders || []).forEach(function (r) { var x = acc[r.shipment_id] || (acc[r.shipment_id] = { r: r, lines: [] }); x.lines.push(r); });
    return Object.keys(acc).map(function (k) { return acc[k]; });
  }
  function traceWho(r) { var c = by('customers', r.customer_id); return c ? c.name : r.channel === 'shopify' ? 'Look up in Shopify' : r.channel === 'sample' ? 'Sample, no account' : 'Direct sale, no account'; }
  function traceSent(r) { return r.shipped_on ? 'shipped ' + usDate(r.shipped_on) + (r.carrier ? ' · ' + r.carrier : '') + (r.tracking ? ' ' + r.tracking : '') : 'packed, NOT shipped yet'; }
  function traceOrdersHtml(d) {
    var list = traceOrders(d), n = {}, here = list.filter(function (x) { return !x.r.shipped_on; }).length; list.forEach(function (x) { n[x.r.order_id] = 1; });
    return '<h4>Orders that got it</h4>' + (list.length ? '<p class="dsub"><b>' + esc(Object.keys(n).length + (Object.keys(n).length === 1 ? ' order' : ' orders')) + '</b>' + (here ? esc(' · ' + here + (here === 1 ? ' box is' : ' boxes are') + ' packed but still here.') : '') + '</p>' : '') + (list.map(function (x) {
      var r = x.r, c = by('customers', r.customer_id);
      return '<div class="item"><div><b>' + esc(r.order_code + (r.box_no > 1 ? ' box ' + r.box_no : '') + ' · ' + traceWho(r)) + '</b><span class="m">' + esc(x.lines.map(function (l) { var i = item(l.item_id) || {}; return qtyText(l.qty, i.uom) + ' ' + i.code + ' (lot ' + (lot(l.lot_id) || {}).code + ')'; }).join(', ') + ' · ' + traceSent(r) + (c && c.email ? ' · ' + c.email : '')) + '</span></div>' + btn('Open', 'open|order:' + r.order_id) + '</div>';
    }).join('') || '<p class="dsub">None.</p>');
  }
  var drillClock = null;
  PAGES.push({ id: 'recall', grp: 'Quality', name: 'Recall', title: 'Recall trace', eyebrow: 'Quality', sub: 'Trace any lot both ways: what went into it, back to the supplier lots, and everything made from it, on to the orders that got it. Put everything affected on hold in one step, print the report, and practice a recall to know how long it takes.', view: function () {
    var drills = S.recall_drills.slice(0, 30);
    return '<div class="grid">' + card('Trace a lot', 'Type or scan a lot code', '<form class="f pad" data-form="tracefind|x"><div class="row"><input class="field" name="code" data-upper="1" autocapitalize="characters" aria-label="Lot code" placeholder="e.g. L-261208-01" style="flex:1;min-width:160px">' +
        '<button class="btn primary" type="submit">Trace</button>' + btn('Scan', 'tracescan') + btn('Practice recall', 'drillstart') + '</div><p class="dsub">A practice recall starts a clock on the lot you enter, and stops it when you finish the trace.</p></form>') +
      card('Recalls on record', 'Practice recalls, newest first', tbl(['Started', 'Lot', 'Took', 'Lots reached', 'Orders', 'By', 'Notes'], drills.map(function (d) {
        var l = lot(d.lot_id) || {}, s = d.seconds;
        return [when(d.started_at), (l.code || '?') + ' · ' + ((item(l.item_id) || {}).code || ''), d.finished_at ? (s >= 60 ? Math.floor(s / 60) + ' min ' : '') + (s % 60) + ' s' : 'Not finished', d.affected_lots != null ? String(d.affected_lots) : '—', d.affected_orders != null ? String(d.affected_orders) : '—', d.created_email || '—', d.notes || '—'];
      }), { empty: 'No practice recalls yet. Run one every few months, and before an audit.', open: function (i) { return 'trace:' + drills[i].lot_id + (drills[i].finished_at ? '' : '~' + drills[i].id); } })) + '</div>';
  } });
  D.trace = function (arg) {
    var p = (arg || '').split('~'), lotId = p[0], drill = p[1] ? by('recall_drills', p[1]) : null, l = lot(lotId); if (!l) return head('Trace', '', 'Lot not found.');
    var i = item(l.item_id) || {}, d = fetchOnce('trace:' + lotId, traceData(lotId));
    var h = head('Trace of lot ' + l.code, lotPill(l), i.code + ' · ' + i.name) +
      (drill && !drill.finished_at ? '<div class="item"><div><b>Practice recall running · <span id="drill-clock" data-start="' + esc(drill.started_at) + '"></span></b><span class="m">Started ' + esc(when(drill.started_at)) + '. Finish when you have everything you’d need to act.</span></div>' + btn('Finish practice recall', 'drillfinish|' + drill.id, 'primary') + '</div>' : '');
    if (d === null) return h + '<p class="dsub">Tracing…</p>';
    if (!d.rows) return h + '<p class="dsub">Couldn’t trace this lot. Check the connection and open it again.</p>';
    var fwAll = traceLots(d, 'forward'), bk = traceLots(d, 'back'), me = d.flow.find(function (f) { return f.lot_id === lotId; }) || {};
    // Pouches that came back from customers are listed apart: they weren't made from the lot.
    var came = fwAll.filter(function (x) { return (lot(x.lot_id) || {}).returned_from_lot; }), fw = fwAll.filter(function (x) { return !(lot(x.lot_id) || {}).returned_from_lot; });
    clearInterval(drillClock); if (drill && !drill.finished_at) drillClock = setInterval(function () { var c = $('#drill-clock'); if (!c) return clearInterval(drillClock); var s = Math.max(0, Math.round((Date.now() - new Date(c.dataset.start)) / 1000)); c.textContent = Math.floor(s / 60) + ':' + pad2(s % 60); }, 1000);
    var totals = traceTotals(fw);
    h += '<p class="dsub">' + esc('This lot: ' + qtyText(me.came_in || 0, i.uom) + ' came in, ' + qtyText(me.on_hand || 0, i.uom) + ' in stock' + (whereText(lotId) ? ' (' + whereText(lotId) + ')' : '') + ', left: ' + leftText(me, i.uom) + '.') + '</p>' +
      (fw.length ? '<p class="dsub"><b>' + esc(fw.length + (fw.length === 1 ? ' lot was' : ' lots were') + ' made from it.') + '</b> ' + esc(totals.map(totalsText).join('; ') + '.') + '</p>' : '<p class="dsub">Nothing was made from this lot.</p>');
    h += '<h4>Made from it</h4>' + (fw.map(function (x) {
      var lt = lot(x.lot_id) || {}, it = item(lt.item_id) || {};
      return '<div class="item"><div><b>' + esc(lt.code + ' · ' + it.code) + ' ' + lotPill(lt) + '</b><span class="m">' + esc(qtyText(x.flow.came_in || 0, it.uom) + ' made · ' + qtyText(x.flow.on_hand || 0, it.uom) + ' in stock' + (whereText(x.lot_id) ? ' (' + whereText(x.lot_id) + ')' : '') + ' · left: ' + leftText(x.flow, it.uom) + (lt.expires_on ? ' · best by ' + lt.expires_on : '') + ' · via ' + runCodes(x)) + '</span></div>' + btn('Lot', 'open|lot:' + x.lot_id) + '</div>';
    }).join('') || '<p class="dsub">Nothing.</p>');
    if (came.length) h += '<h4>Came back from customers</h4>' + came.map(function (x) {
      var lt = lot(x.lot_id) || {}, it = item(lt.item_id) || {}, from = lot(lt.returned_from_lot) || {};
      return '<div class="item"><div><b>' + esc(lt.code + ' · ' + it.code) + ' ' + lotPill(lt) + '</b><span class="m">' + esc(qtyText(x.flow.came_in || 0, it.uom) + ' came back, packed from lot ' + (from.code || '?') + ' · ' + qtyText(x.flow.on_hand || 0, it.uom) + ' in stock') + '</span></div>' + btn('Lot', 'open|lot:' + x.lot_id) + '</div>';
    }).join('');
    h += traceOrdersHtml(d);
    h += '<h4>What went into it</h4>' + (bk.map(function (x) {
      var lt = lot(x.lot_id) || {}, it = item(lt.item_id) || {}, docs = activeDocs('lot_id', x.lot_id), sup = lotSupplier(lt);
      return '<div class="item"><div><b>' + esc(lt.code + ' · ' + it.code) + '</b><span class="m">' + esc([lt.supplier_lot ? 'supplier lot ' + lt.supplier_lot : '', sup ? 'from ' + sup : '', BOUGHT[it.type] ? (lotOrder(lt) ? 'on ' + lotOrder(lt) : 'no order on record') : '', lt.expires_on ? 'best by ' + lt.expires_on : '', runCodes(x) ? qtyText(x.qty, it.uom) + ' used' : '', runCodes(x) ? 'via ' + runCodes(x) : 'the returned pouches were packed from it'].filter(Boolean).join(' · ')) + '</span>' +
        (it.type === 'ingredient' ? '<span class="m">' + esc(docs.length ? docs.map(function (d2) { return d2.title; }).join(', ') : 'No certificate on file') + '</span>' : '') + '</div>' + btn('Lot', 'open|lot:' + x.lot_id) + '</div>';
    }).join('') || '<p class="dsub">Nothing: this lot came ' + (l.vendor_id ? 'from ' + esc((by('vendors', l.vendor_id) || {}).name || '?') + (l.po_line_id ? ' on ' + esc(lotOrder(l)) : '') : 'from a supplier or starting stock') + (l.supplier_lot ? ' (supplier lot ' + esc(l.supplier_lot) + ')' : '') + '.</p>');
    var open = [lotId].concat(fwAll.map(function (x) { return x.lot_id; })).filter(function (id) { return (lot(id) || {}).status === 'available'; }).length;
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
      var s = r.data.seconds; toast('Practice recall finished in ' + (s >= 60 ? Math.floor(s / 60) + ' min ' : '') + (s % 60) + ' s. ' + r.data.affected_lots + (r.data.affected_lots === 1 ? ' lot and ' : ' lots and ') + r.data.affected_orders + (r.data.affected_orders === 1 ? ' order reached.' : ' orders reached.'));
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
        (back ? '<td>' + e(lt.supplier_lot || '—') + '</td><td>' + e(lotSupplier(lt) || '—') + '</td><td>' + e(lotOrder(lt) || (BOUGHT[it.type] ? 'none on record' : '—')) + '</td><td>' + e(activeDocs('lot_id', x.lot_id).map(function (d2) { return d2.title; }).join('; ') || '—') + '</td><td class="n">' + e(qtyText(x.qty, it.uom)) + '</td>'
              : '<td class="n">' + e(qtyText(f.came_in || 0, it.uom)) + '</td><td class="n">' + e(qtyText(f.on_hand || 0, it.uom)) + '</td><td>' + e(whereText(x.lot_id) || '—') + '</td><td>' + e(leftText(f, it.uom)) + '</td>') +
        '<td>' + e(runCodes(x)) + '</td></tr>';
    };
    return '<!doctype html><html><head><meta charset="utf-8"><title>Recall report ' + e(l.code) + '</title><style>' +
      'body{font:11px -apple-system,Helvetica,Arial,sans-serif;margin:24px;color:#111}h1{font-size:18px;margin:0}h2{font-size:13px;margin:18px 0 4px}' +
      'table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:4px 6px;text-align:left;vertical-align:top}th{background:#eee}td.n{text-align:right;white-space:nowrap}@page{margin:12mm}</style></head><body>' +
      '<h1>POWCHEE · Recall report for lot ' + e(l.code) + '</h1>' +
      '<p>' + e(i.code + ' · ' + (i.name || '')) + (l.supplier_lot ? ' · supplier lot ' + e(l.supplier_lot) : '') + (lotSupplier(l) ? ' · from ' + e(lotSupplier(l)) : '') + (l.po_line_id ? ' · on ' + e(lotOrder(l)) : '') +
      (activeDocs('lot_id', lotId).length ? ' · documents: ' + e(activeDocs('lot_id', lotId).map(function (d2) { return d2.title; }).join('; ')) : '') + (l.expires_on ? ' · best by ' + e(l.expires_on) : '') + ' · status ' + e(l.status === 'hold' ? 'on hold' : l.status) +
      '<br>' + e(qtyText(me.came_in || 0, i.uom) + ' came in, ' + qtyText(me.on_hand || 0, i.uom) + ' in stock, left: ' + leftText(me, i.uom)) + '</p>' +
      '<p><b>Made from it:</b> ' + e(fw.length + ' lots. ' + traceTotals(fw).map(totalsText).join('; ') + '.') + '</p>' +
      '<h2>Everything made from it</h2><table><tr><th>Lot</th><th>Item</th><th>Status</th><th>Best by</th><th>Made</th><th>In stock</th><th>Where</th><th>Left stock</th><th>Via run</th></tr>' + (fw.map(function (x) { return row(x, false); }).join('') || '<tr><td colspan="9">Nothing.</td></tr>') + '</table>' +
      '<h2>What went into it</h2><table><tr><th>Lot</th><th>Item</th><th>Status</th><th>Best by</th><th>Supplier lot</th><th>Supplier</th><th>Order</th><th>Documents</th><th>Used</th><th>Via run</th></tr>' + (bk.map(function (x) { return row(x, true); }).join('') || '<tr><td colspan="10">Nothing: a supplier or starting-stock lot.</td></tr>') + '</table>' +
      '<h2>Orders that got it</h2><table><tr><th>Order</th><th>Customer</th><th>Contact</th><th>Type</th><th>Product</th><th>Lot</th><th>Quantity</th><th>Sent</th></tr>' + (traceOrders(d).map(function (x) {
        var c = by('customers', x.r.customer_id) || {}; return x.lines.map(function (r) { var it = item(r.item_id) || {}; return '<tr><td>' + e(r.order_code + (r.box_no > 1 ? ' box ' + r.box_no : '')) + '</td><td>' + e(traceWho(r)) + '</td><td>' + e(c.email || '—') + '</td><td>' + e(r.channel === 'sample' ? 'Sample' : chan(r.channel)) + '</td><td>' + e(it.code) + '</td><td>' + e((lot(r.lot_id) || {}).code) + '</td><td class="n">' + e(qtyText(r.qty, it.uom)) + '</td><td>' + e(traceSent(r)) + '</td></tr>'; }).join('');
      }).join('') || '<tr><td colspan="8">None.</td></tr>') + '</table>' +
      '<p style="color:#666">Printed ' + e(new Date().toLocaleString()) + ' from POWCHEE OS.</p><script>onload=function(){print()}<\/script></body></html>';
  }

  /* ================================================================ BILLS (phase 4, step 5)
   * A supplier's invoice or a card receipt, entered against its order. The database checks it against the order, what
   * arrived and its own total (bill_flags), and on approval puts the landed cost into the lots (bill_cost_changes).
   */
  var BILL_AFTER = ['bills', 'bill_lines', 'bill_flags', 'bill_line_costs', 'bill_cost_changes', 'lots', 'stock_on_hand', 'stock_by_item', 'stock_actions'];
  var billEdit = null;                   // what is typed in the open draft, kept across redraws: {key, v, dirty}
  function billLines(id) { return S.bill_lines.filter(function (l) { return l.bill_id === id; }).sort(function (a, b) { return a.line_no - b.line_no; }); }
  function billFlags(id) { return S.bill_flags.filter(function (f) { return f.bill_id === id; }).sort(function (a, b) { return (b.needs_note ? 1 : 0) - (a.needs_note ? 1 : 0); }); }
  function billOwed(b) { return b.status === 'approved' && !b.paid_on; }
  function billLate(b) { return billOwed(b) && !!b.due_on && b.due_on < localDate(); }
  function billPill(b) {
    return (b.status === 'draft' ? pill('Draft', 'warn') : b.status === 'void' ? pill('Void') : b.paid_on ? pill('Paid', 'ok') : billLate(b) ? pill('Overdue', 'bad') : pill('Owed', 'warn')) +
      (b.status !== 'void' && billFlags(b.id).some(function (f) { return f.needs_note; }) && !b.match_note ? ' ' + pill('Doesn’t match', 'bad') : '');
  }
  function billDue(b) { return b.status !== 'approved' ? '—' : b.paid_on ? 'Paid ' + b.paid_on : b.due_on || 'No date'; }
  function lotInvoices(lt) {
    if (!lt || !lt.po_line_id) return ''; var n = {};
    S.bill_line_costs.forEach(function (c) { if (c.po_line_id === lt.po_line_id && c.status === 'approved') n[c.number] = 1; }); return Object.keys(n).sort().join(', ');
  }
  function addDays(d, n) { var x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.getFullYear() + '-' + pad2(x.getMonth() + 1) + '-' + pad2(x.getDate()); }
  // "Net 30" from the terms on the order; anything else is for you to fill in.
  function dueFrom(terms, date) { var m = /net\s*(\d{1,3})/i.exec(terms || ''); return m && date ? addDays(date, Number(m[1])) : ''; }
  function flagText(f) {
    var l = f.po_line_id ? by('po_lines', f.po_line_id) || {} : {}, i = item(l.item_id) || {}, b = Number(f.billed), x = Number(f.expected);
    return { price: i.code + ': billed ' + money(b) + ', and the order’s price makes it ' + money(x) + (x ? ' (' + (b > x ? 'up ' : 'down ') + trimNum(Math.abs(b - x) / x * 100, 1) + '%)' : ''),
      more_than_ordered: i.code + ': billed ' + qtyText(b, i.uom) + ' in all, but ' + qtyText(x, i.uom) + ' was ordered or arrived',
      not_arrived: i.code + ': billed ' + qtyText(b, i.uom) + ', and ' + (x ? qtyText(x, i.uom) : 'nothing') + ' has arrived so far',
      total: 'The bill says ' + money(b) + ', but its lines and charges add up to ' + money(x),
      paid_total: 'The bills on this order come to ' + money(b) + ', but you noted paying ' + money(x) + ' at checkout' }[f.kind] || f.kind;
  }
  function flagRows(list) { return list.map(function (f) { return '<div class="item"><div><b>' + esc(flagText(f)) + '</b></div>' + pill(f.needs_note ? 'Needs a reason' : 'For your information', f.needs_note ? 'bad' : '') + '</div>'; }).join(''); }
  function poBills(o) {
    var list = S.bills.filter(function (b) { return b.po_id === o.id; });
    return '<h4>Bills</h4>' + (list.map(function (b) {
      return '<div class="item"' + (b.status === 'void' ? ' style="opacity:.55"' : '') + '><div><b>' + esc(b.number) + ' ' + billPill(b) + '</b><span class="m">' + esc([b.bill_date, money(b.total), b.status === 'approved' ? (b.paid_on ? 'paid ' + b.paid_on : b.due_on ? 'due ' + b.due_on : '') : ''].filter(Boolean).join(' · ')) + '</span></div>' + btn('Open', 'open|bill:' + b.id) + '</div>';
    }).join('') || '<p class="dsub">No invoice or receipt entered yet.</p>') + '<div class="acts">' + btn('Enter a bill', 'open|bill:new~' + o.id) + '</div>';
  }
  function billInit(b, o) {
    var others = S.bill_lines.filter(function (l) { var x = by('bills', l.bill_id); return x && x.status !== 'void' && x.po_id === o.id && (!b || x.id !== b.id); });
    var mine = b ? billLines(b.id) : [], z = function (n) { return Number(n) ? trimNum(n, 2) : ''; };
    var lines = poLines(o.id).map(function (l) {
      var m = mine.find(function (x) { return x.po_line_id === l.id; }), billed = others.filter(function (x) { return x.po_line_id === l.id; }).reduce(function (a, x) { return a + Number(x.qty); }, 0);
      // What arrived and isn't billed yet; before anything arrives, what was ordered.
      var q = m ? Number(m.qty) : Math.max(0, (Number(l.received_qty) > billed ? Number(l.received_qty) : l.cancelled_at ? 0 : Number(l.qty)) - billed), e = poEditLine(l.item_id, q, m ? Number(m.unit_price) : Number(l.unit_price), l.pack_qty);
      return { id: l.id, item_id: l.item_id, pack: e.pack, q: q ? e.q : '', p: e.p, billed: billed };
    });
    if (b) return { number: b.number, date: b.bill_date, due: b.due_on || '', shipping: z(b.shipping), duties: z(b.duties), fees: z(b.fees), discount: z(b.discount), total: trimNum(b.total, 2), note: b.notes || '', lines: lines };
    var card = o.pay_method === 'card', d = card && o.sent_at ? new Date(o.sent_at) : new Date(), date = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    return { number: card && !others.length ? o.supplier_order_no || '' : '', date: date, due: card ? '' : dueFrom(o.terms, date), shipping: '', duties: '', fees: '', discount: '', total: card && !others.length && o.paid_total != null ? trimNum(o.paid_total, 2) : '', note: '', lines: lines };
  }
  function billMath(v) {
    var lines = v.lines.map(function (l) { return poLineTotal(l); }), sum = lines.reduce(function (a, x) { return a + (x || 0); }, 0), extra = (poN(v.shipping) || 0) + (poN(v.duties) || 0) + (poN(v.fees) || 0) - (poN(v.discount) || 0), tot = poN(v.total);
    sum = Math.round(sum * 100) / 100; extra = Math.round(extra * 100) / 100;
    return { lines: lines, sum: sum, extra: extra, all: Math.round((sum + extra) * 100) / 100, total: tot, off: tot === null ? 0 : Math.round((tot - sum - extra) * 100) / 100 };
  }
  function billSumHtml(v) {
    var m = billMath(v);
    return 'Lines ' + esc(money(m.sum)) + (m.extra ? ', charges ' + esc(money(m.extra)) : '') + ': <b>' + esc(money(m.all)) + '</b>. ' +
      (m.off ? '<span style="color:var(--bad,#b42318)">' + esc(money(Math.abs(m.off)) + (m.off > 0 ? ' of the bill’s total isn’t explained yet. Is it shipping or tax?' : ' more than the bill’s total.')) + '</span>' + (m.off > 0 ? ' ' + btn('Put it under shipping', 'billrest') : '') : m.extra > 0 ? 'The charges are added to each item’s cost by its share of the lines.' : '');
  }
  function billRead(f) {
    if (!billEdit || !f) return; var v = billEdit.v;
    ['number', 'date', 'due', 'shipping', 'duties', 'fees', 'discount', 'total', 'note'].forEach(function (k) { var x = f.querySelector('[name=' + k + ']'); if (x) v[k] = x.value; });
    v.lines.forEach(function (l, i) { var q = f.querySelector('[name=q' + i + ']'), p = f.querySelector('[name=p' + i + ']'); if (q) l.q = q.value; if (p) l.p = p.value; });
  }
  PAGES.push({ id: 'bills', grp: 'Purchasing', name: 'Bills', title: 'Bills', eyebrow: 'Purchasing', sub: 'Supplier invoices and card receipts, checked against the order and what arrived. Approving one puts the real cost, shipping included, into your stock. POWCHEE OS keeps track of what is owed; you pay as you do today.', view: function () {
    var t = ui.tab.bills || 'open', list = S.bills.filter(function (b) { return t === 'all' || (t === 'open' ? b.status === 'draft' || billOwed(b) : t === 'paid' ? b.status === 'approved' && !!b.paid_on : b.status === 'void'); });
    if (t === 'open') list = list.slice().sort(function (a, b) { return (a.due_on || '9') < (b.due_on || '9') ? -1 : 1; });
    var owed = S.bills.filter(billOwed), late = owed.filter(billLate), soon = owed.filter(function (b) { return b.due_on && !billLate(b) && b.due_on <= addDays(localDate(), 7); }), drafts = S.bills.filter(function (b) { return b.status === 'draft'; }).length;
    var sum = function (l) { return l.reduce(function (a, b) { return a + Number(b.total); }, 0); };
    var waiting = ordersNoBill();
    return kpis([['Owed', money(sum(owed)), owed.length + (owed.length === 1 ? ' bill' : ' bills')], ['Overdue', money(sum(late)), late.length ? late.length + ' past due' : 'None'], ['Due in 7 days', money(sum(soon)), soon.length ? soon.length + ' to pay' : 'None'], ['To approve', String(drafts), drafts ? 'Waiting for you' : 'None']]) +
      '<div class="grid">' + card('Bills', t === 'open' ? 'Waiting for approval or payment, first due on top' : 'Newest first', tbl(['Invoice', 'Vendor', 'Order', 'Date', 'Due', 'Total', ''], list.map(function (b) {
        return [b.number, (by('vendors', b.vendor_id) || {}).name || '?', (by('purchase_orders', b.po_id) || {}).code || '?', b.bill_date, billDue(b), money(b.total), R(billPill(b))];
      }), { empty: t === 'open' ? 'Nothing to approve or pay.' : 'None.', open: function (i) { return 'bill:' + list[i].id; }, dim: function (i) { return list[i].status === 'void'; } }),
        { tools: btn('+ Enter a bill', 'open|bill:pick', 'primary') + tabs('bills', ['open', 'paid', 'void', 'all'], ['Open', 'Paid', 'Void', 'All']) }) +
      (waiting.length ? card('Arrived, no bill yet', 'Enter the invoice or receipt so the stock takes its real cost', tbl(['Order', 'Vendor', 'Order total', ''], waiting.map(function (o) { return [o.code, (by('vendors', o.vendor_id) || {}).name || '?', money(poTotal(o.id)), R(poPill(o))]; }), { open: function (i) { return 'bill:new~' + waiting[i].id; } })) : '') + '</div>';
  } });
  // bill:<id>, bill:new~<order>, or bill:pick to choose the order first
  D.bill = function (arg) {
    if (arg === 'pick') {
      var ords = S.purchase_orders.filter(function (o) { return o.status !== 'draft' && o.status !== 'cancelled'; });
      return head('Enter a bill', '', 'Which order is it for?') + (ords.map(function (o) { return '<div class="item"><div><b>' + esc(o.code + ' · ' + ((by('vendors', o.vendor_id) || {}).name || '?')) + ' ' + poPill(o) + '</b><span class="m">' + esc(money(poTotal(o.id)) + ' · ' + liveLines(o.id).map(function (l) { return (item(l.item_id) || {}).code; }).join(', ')) + '</span></div>' + btn('Choose', 'open|bill:new~' + o.id) + '</div>'; }).join('') || '<p class="dsub">There is no sent order yet. A bill is entered against its purchase order.</p>');
    }
    var n = arg.split('~'), b = n[0] === 'new' ? null : by('bills', n[0]), o = by('purchase_orders', b ? b.po_id : n[1]); if (!o) return head('Bill', '', 'Not found.');
    var v = by('vendors', o.vendor_id) || {}, h = head(b ? 'Invoice ' + b.number : 'New bill', b ? billPill(b) : '', v.name + ' · ' + o.code);
    if (b && b.status !== 'draft') return h + billDone(b, o);
    if (!billEdit || billEdit.key !== arg) billEdit = { key: arg, v: billInit(b, o), dirty: !b };
    var x = billEdit.v, m = billMath(x), mny = function (k, label) { return '<label style="flex:1;min-width:88px">' + esc(label) + '<input class="field" name="' + k + '" inputmode="decimal" aria-label="' + esc(label) + '" placeholder="0.00" value="' + esc(x[k]) + '"></label>'; };
    h += '<form class="f" data-form="bill|' + esc(arg) + '" data-bill><div class="row"><label style="flex:1">Invoice or receipt number<input class="field" name="number" aria-label="Invoice or receipt number" value="' + esc(x.number) + '"></label></div>' +
      '<div class="row"><label style="flex:1">Date on it<input class="field" type="date" name="date" aria-label="Date on it" value="' + esc(x.date) + '"></label>' + (o.pay_method === 'card' ? '' : '<label style="flex:1">Due<input class="field" type="date" name="due" aria-label="Due" value="' + esc(x.due) + '"></label>') + '</div>' +
      (o.pay_method === 'card' ? '<p class="dsub" style="margin:0">Paid by card, so it is marked paid on this date.</p>' : o.terms ? '<p class="dsub" style="margin:0">Terms on the order: ' + esc(o.terms) + '.</p>' : '') + '<h4>Lines</h4>' +
      x.lines.map(function (l, i) {
        var it = item(l.item_id) || {}, u = it.uom, pl = by('po_lines', l.id) || {};
        return '<div class="item" style="display:block"><div style="display:flex;gap:8px"><div style="flex:1;min-width:0"><b>' + esc(it.code) + '</b><span class="m">' + esc('ordered ' + qtyText(pl.qty, u) + ', ' + qtyText(pl.received_qty || 0, u) + ' arrived' + (l.billed ? ', ' + qtyText(l.billed, u) + ' on other bills' : '')) + '</span></div><span data-billt="' + i + '">' + esc(m.lines[i] == null ? '—' : money(m.lines[i])) + '</span></div>' +
          '<div class="row" style="margin-top:6px"><input class="field qty" style="width:72px" name="q' + i + '" inputmode="decimal" aria-label="' + esc((l.pack ? 'Packs billed of ' : 'Quantity billed of ') + it.code) + '" value="' + esc(l.q) + '"><span class="muted">' + esc(l.pack ? '× ' + packSize(l.pack, u) : u === 'each' ? 'pcs' : u === 'g' ? 'g' : u + 's') + ' at $</span><input class="field qty" style="width:84px" name="p' + i + '" inputmode="decimal" aria-label="' + esc((l.pack ? 'Price per pack of ' : 'Price per unit of ') + it.code) + '" value="' + esc(l.p) + '"></div></div>';
      }).join('') + '<p class="dsub" style="margin:0">Leave the quantity empty for anything that isn’t on this bill.</p>' +
      '<h4>Charges</h4><div class="row">' + mny('shipping', 'Shipping') + mny('duties', 'Duties') + '</div><div class="row">' + mny('fees', 'Tax and fees') + mny('discount', 'Discount') + '</div>' +
      '<div class="row">' + mny('total', 'Total on the bill') + '</div><p class="dsub" data-bill-sum style="margin:0">' + billSumHtml(x) + '</p>' + lab('Note', '<input class="field" name="note" value="' + esc(x.note) + '">') +
      '<div class="acts"><button class="btn' + (b && !billEdit.dirty ? '' : ' primary') + '" type="submit">' + (b ? 'Save changes' : 'Save and check') + '</button></div></form>';
    if (!b) return h;
    var fl = billFlags(b.id), need = fl.filter(function (f) { return f.needs_note; }).length;
    h += '<div data-bill-check' + (billEdit.dirty ? ' hidden' : '') + '><h4>Check</h4>' + (fl.length ? flagRows(fl) : '<p class="dsub">It matches the order, what arrived and its own total.</p>') +
      '<form class="f" data-form="billapprove|' + b.id + '">' + (need ? lab('Why is it right?', '<input class="field" name="why" placeholder="e.g. They raised the price on 1 December">') : '') +
      '<div class="acts"><button class="btn primary" type="submit">Approve ' + esc(money(b.total)) + '</button></div></form></div>' + billFile(b) +
      '<h4>Entered by mistake?</h4><div class="acts">' + btn('Discard this draft', 'billdiscard|' + b.id, 'danger') + '</div>';
    return h;
  };
  function billFile(b) {
    var docs = activeDocs('bill_id', b.id);
    return '<h4>Invoice file</h4>' + (docs.length ? docRows(docs) : '<p class="dsub">Not attached. A PDF or a photo is enough.</p>') + '<div class="acts">' + btn(docs.length ? '+ Add another' : 'Attach the invoice', 'open|docnew:invoice~bill~' + b.id) + '</div>';
  }
  function billDone(b, o) {
    var costs = S.bill_line_costs.filter(function (c) { return c.bill_id === b.id; }), fl = b.status === 'approved' ? billFlags(b.id) : [], ch = S.bill_cost_changes.filter(function (c) { return c.bill_id === b.id; });
    var extra = Number(b.shipping) + Number(b.duties) + Number(b.fees) - Number(b.discount), h = '<p class="dsub">' + esc([b.bill_date, b.status === 'approved' ? (b.paid_on ? 'paid ' + b.paid_on : b.due_on ? 'due ' + b.due_on : 'no due date') : '', b.approved_at ? 'approved ' + when(b.approved_at) + (b.approved_by_email ? ' by ' + b.approved_by_email : '') : ''].filter(Boolean).join(' · ')) + '</p>' +
      (b.status === 'void' ? '<p class="dsub"><b>Void</b>' + esc((b.voided_by_email ? ' by ' + b.voided_by_email : '') + (b.void_reason ? ': ' + b.void_reason : '')) + '</p>' : '') + (b.match_note ? '<p class="dsub"><b>Approved although it didn’t match:</b> ' + esc(b.match_note) + '</p>' : '');
    h += '<h4>Lines</h4>' + billLines(b.id).map(function (l) {
      var i = item(l.item_id) || {}, pl = by('po_lines', l.po_line_id) || {}, c = costs.find(function (x) { return x.bill_line_id === l.id; });
      return '<div class="item"><div><b>' + esc(i.code + ' · ' + (i.name || '')) + '</b><span class="m">' + esc(packText({ qty: l.qty, pack_qty: pl.pack_qty }, i.uom) + (c && extra ? ' · with charges ' + perText(Number(c.landed_unit), i.uom) : '')) + '</span></div><span>' + esc(money(l.amount)) + '</span></div>';
    }).join('') + [['Shipping', b.shipping], ['Duties', b.duties], ['Tax and fees', b.fees], ['Discount', -b.discount]].filter(function (x) { return Number(x[1]); }).map(function (x) { return '<div class="item"><div>' + x[0] + '</div><span>' + esc((x[1] < 0 ? '−' : '') + money(Math.abs(x[1]))) + '</span></div>'; }).join('') +
      '<p style="text-align:right;margin:8px 0"><b>Total ' + esc(money(b.total)) + '</b></p>' + (fl.length ? '<h4>Still to know</h4>' + flagRows(fl.map(function (f) { return Object.assign({}, f, { needs_note: f.needs_note && !b.match_note }); })) : '');
    if (b.status === 'approved') {
      var val1 = ch.reduce(function (a, c) { return a + Number(c.value_change); }, 0), used = ch.reduce(function (a, c) { return a + Number(c.used_difference); }, 0), sg = function (n) { return (n < 0 ? '−' : '+') + money(Math.abs(n)); };
      h += '<h4>What it did to your stock</h4>' + (ch.length ? '<p class="dsub">' + esc(sg(val1) + ' on what was still on the shelf' + (Math.abs(used) >= 0.005 ? ', and ' + sg(used) + ' belongs to stock already used. That part is kept here for your books; finished lots keep the cost they were made at' : '') + '.') + '</p>' + ch.map(function (c) {
        var i = item(c.item_id) || {}, lt = c.lot_id ? lot(c.lot_id) : null;
        return '<div class="item"><div><b>' + esc(i.code + (lt ? ' · lot ' + lt.code : '')) + '</b><span class="m">' + esc('from ' + perText(Number(c.old_cost), i.uom) + ' to ' + perText(Number(c.new_cost), i.uom) + ' · ' + qtyText(c.qty_on_hand, i.uom) + ' on the shelf' + (Number(c.qty_used) ? ', ' + qtyText(c.qty_used, i.uom) + ' used' : '')) + '</span></div>' + (lt ? btn('Lot', 'open|lot:' + lt.id) : '') + '</div>';
      }).join('') : '<p class="dsub">Nothing changed: the costs were already right, or the goods haven’t arrived. What arrives later comes in at this cost.</p>');
      h += billMade(b, o);
    }
    h += billFile(b) + '<div class="acts">' + btn('Order ' + o.code, 'open|po:' + o.id) + btn('Vendor', 'open|vendor:' + b.vendor_id) + '</div>';
    if (b.status === 'approved') h += '<h4>Payment</h4><form class="f" data-form="billpay|' + b.id + '"><div class="row"><label style="flex:1">Due<input class="field" type="date" name="due" aria-label="Due" value="' + esc(b.due_on || '') + '"></label><label style="flex:1">Paid on<input class="field" type="date" name="paid" aria-label="Paid on" value="' + esc(b.paid_on || '') + '"></label></div>' + lab('Note', '<input class="field" name="note" value="' + esc(b.notes || '') + '">') +
      '<div class="acts"><button class="btn" type="submit">Save</button>' + (b.paid_on ? '' : btn('Paid today', 'billpaid|' + b.id, 'primary')) + '</div></form>' +
      '<h4>Void</h4><p class="dsub">If it was entered wrong. Costs go back to what they were, and the number can be entered again.</p><form class="f" data-form="billvoid|' + b.id + '">' + lab('Why', '<input class="field" name="why" placeholder="e.g. Typed the wrong shipping">') + '<div class="acts"><button class="btn danger" type="submit">Void it</button></div></form>';
    return h + historyOf('bills', b.id);
  }
  // Every lot made with what is on this bill.
  function billMade(b, o) {
    var on = billLines(b.id).map(function (l) { return l.po_line_id; });
    if (!S.lots.some(function (l) { return on.indexOf(l.po_line_id) >= 0; })) return '';
    var rows = fetchOnce('poused:' + o.id, sb.rpc('po_used_in', { p_po: o.id }).then(function (r) { return r.error ? { data: { error: true } } : r; }));
    return '<h4>Went into</h4>' + (rows === null ? '<p class="dsub">Looking…</p>' : rows.error ? '<p class="dsub">Couldn’t look this up. Check the connection and open the bill again.</p>' : madeRows(rows.filter(function (r) { return on.indexOf(r.po_line_id) >= 0; })));
  }
  async function billSave(arg) {
    var f = $('form[data-bill]'); billRead(f); var n = arg.split('~'), isNew = n[0] === 'new', b = isNew ? null : by('bills', n[0]), o = by('purchase_orders', b ? b.po_id : n[1]), v = billEdit.v, bad = '';
    ['shipping', 'duties', 'fees', 'discount', 'total'].forEach(function (k) { var x = poN(v[k]); if (x !== null && !(x >= 0)) bad = bad || 'Enter the ' + (k === 'fees' ? 'tax and fees' : k) + ' as a number, or leave it empty.'; });
    var lines = v.lines.filter(function (l) { return String(l.q).trim() !== ''; }).map(function (l) {
      var q = poN(l.q), p = poN(l.p), code = (item(l.item_id) || {}).code; if (!(q > 0)) bad = bad || 'Enter how much ' + code + ' was billed, or leave it empty.'; if (p === null || !(p >= 0)) bad = bad || 'Enter the price of ' + code + ' on the bill.';
      return { po_line_id: l.id, qty: Number((l.pack ? q * l.pack : q).toFixed(3)), unit_price: l.pack ? Number((p / l.pack).toFixed(10)) : p };
    });
    if (bad) { toast(bad, true); return null; }
    var id = isNew ? (billEdit.id = billEdit.id || newId()) : b.id;
    var r = await write(sb.rpc('save_bill', { p_bill: id, p_po: o.id, p_number: v.number, p_date: v.date || null, p_lines: lines, p_total: poN(v.total), p_due: o.pay_method === 'card' ? null : v.due || null,
      p_shipping: poN(v.shipping) || 0, p_duties: poN(v.duties) || 0, p_fees: poN(v.fees) || 0, p_discount: poN(v.discount) || 0, p_note: v.note || null }), 'Bills');
    if (!r) return null;
    await Promise.all(['bills', 'bill_lines', 'bill_flags', 'bill_line_costs'].map(load)); billEdit = null; ui.drawer = 'bill:' + id; return r;
  }
  Object.assign(SUBMIT, {
    bill: async function (el, arg) { var r = await billSave(arg); if (r) toast(Number(r.flags) ? 'Saved. ' + r.flags + (Number(r.flags) === 1 ? ' thing doesn’t' : ' things don’t') + ' match.' : 'Saved. It matches. Approve it when you are ready.'); },
    billapprove: async function (el, id) {
      var b = by('bills', id), why = val(el, 'why'); if (!b) return;
      if (billFlags(id).some(function (f) { return f.needs_note; }) && !why) return toast('Say why it is right, or correct the bill.', true);
      if (!confirm('Approve invoice ' + b.number + ' for ' + money(b.total) + '? Its amounts can’t be changed after this, and your stock takes its costs.')) return;
      var r = await write(sb.rpc('approve_bill', { p_action: newId(), p_bill: id, p_note: why || null }), 'Bills'); if (!r) return;
      billEdit = null; await Promise.all(BILL_AFTER.map(load)); extra = {}; var d = Number(r.value_change) || 0;
      toast('Approved.' + (Math.abs(d) >= 0.005 ? ' Your stock is worth ' + money(Math.abs(d)) + (d > 0 ? ' more.' : ' less.') : ''));
    },
    billpay: async function (el, id) { if (await write(sb.rpc('update_bill', { p_bill: id, p_due: val(el, 'due') || null, p_paid_on: val(el, 'paid') || null, p_note: val(el, 'note') || null }), 'Bills', ['bills'])) toast('Saved.'); },
    billvoid: async function (el, id) {
      var b = by('bills', id), why = val(el, 'why'); if (!why) return toast('Say why it is void.', true);
      if (!confirm('Void invoice ' + b.number + '? The costs it set go back to what they were.')) return;
      var r = await write(sb.rpc('void_bill', { p_action: newId(), p_bill: id, p_reason: why }), 'Bills'); if (!r) return;
      await Promise.all(BILL_AFTER.map(load)); extra = {}; toast('Voided. The costs are back to what they were.');
    }
  });
  A.billpaid = async function (id) { var b = by('bills', id); if (b && await write(sb.rpc('update_bill', { p_bill: id, p_due: b.due_on, p_paid_on: localDate(), p_note: b.notes }), 'Bills', ['bills'])) toast('Marked paid today.'); };
  A.billdiscard = async function (id) {
    var b = by('bills', id); if (!b || !confirm('Discard the draft of invoice ' + b.number + '? Nothing was approved, so no cost changes.')) return;
    if (await write(sb.rpc('void_bill', { p_action: newId(), p_bill: id, p_reason: null }), 'Bills', BILL_AFTER)) { billEdit = null; ui.drawer = null; render(); toast('Discarded.'); }
  };
  A.billrest = function () {
    var f = $('form[data-bill]'); billRead(f); if (!billEdit) return; var m = billMath(billEdit.v); if (!(m.off > 0)) return;
    billEdit.v.shipping = trimNum((poN(billEdit.v.shipping) || 0) + m.off, 2); billEdit.dirty = billEdit.touched = true; render();
  };
  ['input', 'change'].forEach(function (ev) {
    document.addEventListener(ev, function (e) {
      var f = e.target.form; if (!f || !f.hasAttribute('data-bill') || !billEdit) return;
      var n = billEdit.key.split('~'), b = n[0] === 'new' ? null : by('bills', n[0]), o = by('purchase_orders', b ? b.po_id : n[1]) || {}, v = billEdit.v, oldDate = v.date, auto = v.due === dueFrom(o.terms, oldDate);
      billRead(f);
      // The due date follows the bill's date until you set it yourself.
      if (e.target.name === 'date' && v.date !== oldDate && auto && o.pay_method !== 'card') { v.due = dueFrom(o.terms, v.date); var d = f.querySelector('[name=due]'); if (d) d.value = v.due; }
      billEdit.dirty = billEdit.touched = true; var m = billMath(v);
      m.lines.forEach(function (t, i) { var x = f.querySelector('[data-billt="' + i + '"]'); if (x) x.textContent = t == null ? '—' : money(t); });
      f.querySelector('[data-bill-sum]').innerHTML = billSumHtml(v); var c = $('[data-bill-check]'); if (c) c.hidden = true;
    });
  });

  /* ================================================================ AS BUILT (phase 4, step 4)
   * Everything inside one finished lot, from as_built: each part down through its sticks and toys, what was planned
   * and really used in this lot, its lot, supplier lot, supplier, purchase order and cost. Prints as a report.
   */
  function roundQty(q, u) { q = Number(q) || 0; return qtyText(Number(q.toFixed(Math.abs(q) >= 100 ? 1 : Math.abs(q) >= 1 ? 2 : 4)), u); }
  function smallMoney(n) { n = Number(n) || 0; return money(n, n !== 0 && Math.abs(n) < 1 ? 4 : 2); }
  var BUILT_FROM = { starting: 'starting stock, no order', no_order: 'received without an order', no_lot: 'counted without lots, so its order isn’t known', not_used: 'planned, but none was used', made: 'made here' };
  function builtData(id) { return fetchOnce('built:' + id, sb.rpc('as_built', { p_lot: id }).then(function (r) { return r.error ? { data: { error: true } } : r; })); }
  // One entry per order behind the lot, with what came on it.
  function builtOrders(rows) {
    var acc = {};
    rows.forEach(function (r) { if (!r.po_id) return; var o = acc[r.po_id] || (acc[r.po_id] = { id: r.po_id, code: r.po_code, vendor: (by('vendors', r.vendor_id) || {}).name || '?', items: {}, inv: {} }), i = item(r.item_id) || {}; var x = o.items[i.code] || (o.items[i.code] = { u: i.uom, q: 0 }); x.q += Number(r.qty); if (r.invoices) r.invoices.split(', ').forEach(function (n) { o.inv[n] = 1; }); });
    return Object.keys(acc).map(function (k) { var o = acc[k]; o.invoices = Object.keys(o.inv).sort().join(', '); o.text = Object.keys(o.items).sort().map(function (c) { return roundQty(o.items[c].q, o.items[c].u) + ' ' + c; }).join(', '); return o; }).sort(function (a, b) { return a.code < b.code ? -1 : 1; });
  }
  function builtSums(rows) {
    var t = { parts: 0, labor: 0, untraced: 0 };
    rows.forEach(function (r) { if (r.kind === 'labor') t.labor += Number(r.cost); else if (r.source !== 'made') { t.parts += Number(r.cost) || 0; if (r.qty > 0 && !r.po_id) t.untraced++; } });
    return t;
  }
  // The invoice cost, when it came out different from the cost recorded at the time.
  function builtInvoiced(r) { return r.invoice_unit_cost != null && Math.abs(Number(r.qty) * (Number(r.invoice_unit_cost) - Number(r.unit_cost))) >= 0.00005; }
  function builtMadeBy(rows, lotId) { var r = rows.find(function (x) { return x.made_lot_id === lotId; }); return r ? { run: (by('runs', r.run_id) || {}).code || '?', version: r.recipe_version } : null; }
  function builtHead(rows, l, i) {
    var me = builtMadeBy(rows, l.id) || {}, run = S.runs.find(function (r) { return r.code === me.run; }) || {}, t = builtSums(rows);
    return 'Made' + (run.made_on ? ' ' + usDate(run.made_on) : '') + ' in run ' + me.run + (me.version ? ' from recipe version ' + me.version : '') + '. Everything in it cost ' + money(t.parts + t.labor) + ': ' + money(t.parts) + ' of materials and ' + money(t.labor) + ' of labor.';
  }
  D.built = function (id) {
    var l = lot(id); if (!l) return head('As built', '', 'Lot not found.');
    var i = item(l.item_id) || {}, rows = builtData(id), h = head('As built · ' + i.code + ' lot ' + l.code, lotPill(l), i.name);
    if (rows === null) return h + '<p class="dsub">Looking inside…</p>';
    if (rows.error) return h + '<p class="dsub">Couldn’t look this up. Check the connection and open it again.</p>';
    if (!rows.length) return h + '<p class="dsub">This lot has no run behind it: it was bought, or entered as starting stock. What went into it isn’t recorded.</p><div class="acts">' + btn('Lot', 'open|lot:' + id) + '</div>';
    var orders = builtOrders(rows), t = builtSums(rows);
    h += '<p class="dsub">' + esc(builtHead(rows, l, i)) + '</p><h4>Orders behind it</h4>' + (orders.map(function (o) { return '<div class="item"><div><b>' + esc(o.code + ' · ' + o.vendor) + '</b><span class="m">' + esc((o.invoices ? 'Invoice ' + o.invoices : 'No approved invoice yet') + ' · ' + o.text) + '</span></div>' + btn('Open', 'open|po:' + o.id) + '</div>'; }).join('') || '<p class="dsub">None of its parts came on a purchase order.</p>') +
      (t.untraced ? '<p class="dsub">' + esc(t.untraced + (t.untraced === 1 ? ' part has' : ' parts have') + ' no order behind ' + (t.untraced === 1 ? 'it' : 'them') + '; each says why below.') + '</p>' : '') + '<h4>Everything in it</h4>';
    h += rows.filter(function (r) { return r.kind === 'part'; }).map(function (r) {
      var it = item(r.item_id) || {}, lt = r.lot_id ? lot(r.lot_id) : null, by1 = r.source === 'made' && lt ? builtMadeBy(rows, lt.id) : null, q = Number(r.qty), pl = Number(r.planned_qty);
      var from = r.source === 'order' ? 'from ' + ((by('vendors', r.vendor_id) || {}).name || '?') + ' on ' + r.po_code + (r.invoices ? ', invoice ' + r.invoices : '') : r.source === 'made' ? 'made here' + (by1 ? ' in run ' + by1.run + (by1.version ? ', recipe version ' + by1.version : '') : '') : (r.vendor_id && r.source !== 'not_used' ? 'from ' + ((by('vendors', r.vendor_id) || {}).name || '?') + ', ' : '') + BUILT_FROM[r.source];
      return '<div class="item" data-level="' + r.level + '" style="margin-left:' + (r.level - 1) * 14 + 'px' + (r.level > 1 ? ';border-left:2px solid var(--line);padding-left:10px' : '') + '"><div><b>' + esc(it.code + ' · ' + roundQty(q, it.uom)) + '</b><span class="m">' +
        esc([it.name, Math.abs(q - pl) > Math.max(0.001, pl * 0.001) ? 'planned ' + roundQty(pl, it.uom) : '', lt ? 'lot ' + lt.code : '', r.supplier_lot ? 'supplier lot ' + r.supplier_lot : '', from, r.shared ? 'its share of the run' : '', r.cost != null && q > 0 ? smallMoney(r.cost) + (builtInvoiced(r) ? ' when used, ' + smallMoney(q * Number(r.invoice_unit_cost)) + ' by the invoice' : '') : ''].filter(Boolean).join(' · ')) + '</span></div><span class="row">' +
        (lt ? btn('Lot', 'open|lot:' + lt.id) : '') + (r.po_id ? btn('Order', 'open|po:' + r.po_id) : '') + '</span></div>';
    }).join('');
    return h + '<p class="dsub">Amounts are this lot’s share: if a batch was split between lots, each lot shows only its part. Costs are the ones recorded when each part was used; where an invoice came later with a different cost, both are shown.</p>' +
      '<div class="acts">' + btn('Print', 'builtprint|' + id, 'primary') + btn('Lot', 'open|lot:' + id) + btn('Trace', 'open|trace:' + id) + '</div>';
  };
  A.builtprint = function (id) {
    var rows = builtData(id); if (!rows || rows.error || !rows.length) return toast('Open As built first, so it can load.', true);
    var w = window.open('', '_blank'); if (!w) return toast('Allow pop-ups for POWCHEE OS to print this.', true);
    w.document.write(builtHtml(id, rows)); w.document.close();
  };
  function builtHtml(id, rows) {
    var e = esc, l = lot(id) || {}, i = item(l.item_id) || {}, t = builtSums(rows), orders = builtOrders(rows);
    return '<!doctype html><html><head><meta charset="utf-8"><title>As built ' + e(l.code) + '</title><style>' +
      'body{font:11px -apple-system,Helvetica,Arial,sans-serif;margin:24px;color:#111}h1{font-size:18px;margin:0}h2{font-size:13px;margin:18px 0 4px}' +
      'table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:4px 6px;text-align:left;vertical-align:top}th{background:#eee}td.n{text-align:right;white-space:nowrap}.np{margin-bottom:14px}@media print{.np{display:none}body{margin:0}}@page{size:landscape;margin:12mm}</style></head><body>' +
      '<p class="np"><button onclick="window.print()">Print or save as PDF</button></p><h1>POWCHEE · As built, lot ' + e(l.code) + '</h1><p>' + e(i.code + ' · ' + (i.name || '') + (l.expires_on ? ' · best by ' + l.expires_on : '') + ' · ' + (l.status === 'hold' ? 'on hold' : l.status)) + '<br>' + e(builtHead(rows, l, i)) + '</p>' +
      '<h2>Orders behind it</h2><table><tr><th>Order</th><th>Supplier</th><th>Invoice</th><th>What came on it, in this lot</th></tr>' + (orders.map(function (o) { return '<tr><td>' + e(o.code) + '</td><td>' + e(o.vendor) + '</td><td>' + e(o.invoices || 'none approved yet') + '</td><td>' + e(o.text) + '</td></tr>'; }).join('') || '<tr><td colspan="4">None.</td></tr>') + '</table>' +
      '<h2>Everything in it</h2><table><tr><th>Part</th><th>Planned</th><th>Used</th><th>Lot</th><th>Supplier lot</th><th>Supplier</th><th>Order</th><th>Invoice</th><th>Cost each</th><th>Cost</th><th>Cost by invoice</th></tr>' + rows.map(function (r) {
        var pad = ' style="padding-left:' + (6 + (r.level - 1) * 18) + 'px"', it = item(r.item_id) || {}, lt = r.lot_id ? lot(r.lot_id) : null;
        if (r.kind === 'labor') return '<tr><td' + pad + '>Labor</td><td colspan="7"></td><td class="n">' + e(money(r.unit_cost, 4)) + '</td><td class="n">' + e(smallMoney(r.cost)) + '</td><td></td></tr>';
        return '<tr><td' + pad + '>' + e(it.code + ' · ' + (it.name || '')) + (r.shared ? ' (its share of the run)' : '') + '</td><td class="n">' + e(roundQty(r.planned_qty, it.uom)) + '</td><td class="n">' + e(roundQty(r.qty, it.uom)) + '</td><td>' + e(lt ? lt.code : '—') + '</td><td>' + e(r.supplier_lot || '—') + '</td><td>' + e(r.vendor_id ? (by('vendors', r.vendor_id) || {}).name || '?' : '—') + '</td><td>' + e(r.po_code || BUILT_FROM[r.source] || '—') + '</td><td>' + e(r.invoices || '—') + '</td><td class="n">' + e(r.qty > 0 ? money(r.unit_cost, 4) : '—') + '</td><td class="n">' + e(r.qty > 0 ? (r.source === 'made' ? '(' + smallMoney(r.cost) + ')' : smallMoney(r.cost)) : '—') + '</td><td class="n">' + e(r.invoice_unit_cost != null && r.qty > 0 ? smallMoney(r.qty * r.invoice_unit_cost) : '—') + '</td></tr>';
      }).join('') + '<tr><td colspan="9"><b>Total: materials ' + e(money(t.parts)) + ', labor ' + e(money(t.labor)) + '</b></td><td class="n"><b>' + e(money(t.parts + t.labor)) + '</b></td><td></td></tr></table>' +
      '<p style="color:#666">A cost in brackets is for something made here; its own parts are listed under it, so it isn’t added again. Printed ' + e(new Date().toLocaleString()) + ' from POWCHEE OS.</p></body></html>';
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
  /* ---------------------------------------------------------------- Content: strategy and ideas (phase 7b step 1)
   * The strategy is saved in versions with a reason. The ideas board saves every move through the database, which
   * places cards one at a time, so two open windows can't lose each other's moves. Every drag also has buttons. */
  var CT = { tag: '', pil: '', q: '', draft: '', busy: 0, form: null };
  var CT_TINTS = [['#FFF0B0', 'Yellow'], ['#FFD9C4', 'Peach'], ['#FAD9E9', 'Pink'], ['#DDE1FB', 'Lavender'], ['#D3EBFC', 'Blue'], ['#D5EEDF', 'Green'], ['#E6E8EC', 'Grey']];
  var CT_FORMATS = [['', 'Not decided'], ['reel', 'Reel'], ['carousel', 'Carousel'], ['photo', 'Photo'], ['story', 'Story'], ['long_video', 'Long video']];
  var CT_EFFORT = [['', 'Not decided'], ['quick', 'Quick'], ['normal', 'Normal'], ['big', 'Big']];
  var CT_PLATFORM = { instagram: 'Instagram', tiktok: 'TikTok', facebook: 'Facebook', youtube: 'YouTube', pinterest: 'Pinterest' };
  var ctLive = function (t) { return S[t].filter(function (x) { return x.status === 'active'; }).sort(function (a, b) { return Number(a.sort) - Number(b.sort) || (a.id < b.id ? -1 : 1); }); };
  var ctCols = function () { return ctLive('idea_columns'); }, ctTags = function () { return ctLive('idea_tags'); }, ctPillars = function () { return ctLive('content_pillars'); };
  var ctAll = function (col) { return ctLive('content_ideas').filter(function (i) { return i.column_id === col; }); };
  var ctPics = function (id) { return ctLive('idea_pictures').filter(function (p) { return p.idea_id === id; }); };
  var ctNow = function () { return S.content_strategy.reduce(function (a, b) { return !a || b.version > a.version ? b : a; }, null); };
  function ctInk(c) { var n = parseInt(String(c).slice(1), 16); return (n >> 16 & 255) * 0.299 + (n >> 8 & 255) * 0.587 + (n & 255) * 0.114 < 140 ? '#fff' : '#14151A'; }
  var ctDot = function (c) { return '<span class="ctdot" style="background:' + esc(c) + '"></span>'; };
  var ctHost = function (u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
  var ctOpts = function (list, v) { return list.map(function (o) { return opt(o[0], o[1], o[0] === (v || '')); }).join(''); };
  // What's typed in an unsaved form survives a redraw.
  function ctForm(key) { if (!CT.form || CT.form.key !== key) CT.form = { key: key, v: {} }; return function (k, d) { return k in CT.form.v ? CT.form.v[k] : d == null ? '' : d; }; }
  document.addEventListener('input', function (e) {
    var t = e.target, f = t.form; if (!t.name) return;
    if (f && f.hasAttribute('data-ctkeep') && CT.form) { CT.form.v[t.name] = t.value; if (f.hasAttribute('data-cttotal')) ctTotal(f); }
    if (t.name === 'ctdump') CT.draft = t.value;
    if (t.name === 'ctq') { CT.q = t.value; ctPaint(); }
  });

  // Buttons that ask the assistant. Only in the Mac app, once it says it can do this.
  function aiBtn(kind, id, label) { var a = window.PowcheeAssistant; return a && a.studio && ui.role === 'owner' ? btn('✦ ' + (label || a.label(kind)), 'ctask|' + kind + '|' + (id || '')) : ''; }
  A.ctask = async function (kind, id) { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); await saving; window.PowcheeAssistant.ask(kind, id || null); };

  /* ---------------- strategy */
  PAGES.push({ id: 'strategy', grp: 'Content', name: 'Strategy', title: 'Content strategy', eyebrow: 'Content', sub: 'What we’re trying to do, who it’s for and what we talk about. Everything you plan later is measured against this page.', view: function () {
    var s = ctNow(); if (!s) return '<p class="muted">Loading…</p>';
    var list = function (a, mark, cls) { return '<ul class="ctsay">' + a.map(function (x) { return '<li><span class="' + cls + '" aria-hidden="true">' + mark + '</span>' + esc(x) + '</li>'; }).join('') + '</ul>'; };
    var now = localDate(), back = plAdd(now, -21), on = plAdd(now, 35), plan = plAll().filter(function (p) { var d = plOut(p); return p.pillar_id && d && d >= back && d <= on; }), tot = plan.length;
    var mix = ctPillars().map(function (p) {
      var t = Number(s.mix[p.id] || 0), n = plan.filter(function (x) { return x.pillar_id === p.id; }).length, sh = tot ? Math.round(100 * n / tot) : 0;
      return '<div class="ctmix"><span class="nm">' + ctDot(p.colour) + esc(p.name) + '</span><span class="tr" role="img" aria-label="' + esc(p.name + ': target ' + t + '%, ' + (tot ? sh + '% of the plan' : 'nothing planned yet')) + '"><i style="width:' + Math.min(100, sh * 2.5) + '%"></i><u style="left:' + Math.min(99.5, t * 2.5) + '%"></u></span><span class="vl"><b>' + t + '%</b> ' + esc(n + (n === 1 ? ' post' : ' posts')) + '</span></div>';
    }).join('');
    var soon = function (x) { return plAll().filter(function (p) { return p.stage !== 'live' && p.goes_out_on && p.goes_out_on >= now && p.goes_out_on < plAdd(now, 14) && p.platforms.indexOf(x) >= 0; }).length; };
    var per = ctLive('content_channels');
    return '<div class="grid">' +
      card('The goal', s.period || '', '<div class="pad"><p class="ctgoal">' + esc(s.goal) + '</p></div>', { tools: aiBtn('open', '', 'Ask the assistant') + btn('Change the strategy', 'open|ctstrategy', 'primary') }) +
      card('What we talk about', tot ? 'The black line is the target. The bar is what you posted in the last 3 weeks and planned for the next 5.' : 'The black line is the target. Bars show up once pieces in the planner have a pillar and a date.', '<div class="pad">' + mix + '</div>', { half: 1, tools: btn('Edit pillars', 'open|ctpillars') }) +
      card('Who it’s for', '', '<div class="pad"><p style="margin:0 0 12px">' + esc(s.audience || 'Not written yet.') + '</p><b>We say</b>' + list(s.say, '✓', 'y') + '<b>We never say</b>' + list(s.never_say, '✕', 'x') + '</div>', { half: 1 }) +
      card('Campaigns', 'Stretches of time with one theme', ctTimeline(), { tools: btn('+ Campaign', 'open|ctcamp:new') }) +
      card('Where we post', 'How often we mean to', tbl(['Platform', 'Posts a week', 'Next 14 days', 'What it’s for'], per.map(function (c) { var want = Math.round(Number(c.posts_per_week) * 2), got = soon(c.platform); return [CT_PLATFORM[c.platform], Number(c.posts_per_week), R(esc(got + ' of ' + want) + ' ' + (got < want ? pill((want - got) + ' short', 'warn') : pill('On track', 'ok'))), R('<span style="white-space:normal">' + esc(c.purpose || '') + '</span>')]; }), { empty: 'No platforms yet.', open: function (i) { return 'ctchan:' + per[i].id; } }), { half: 1, tools: Object.keys(CT_PLATFORM).some(function (p) { return !per.some(function (c) { return c.platform === p; }); }) ? btn('+ Platform', 'open|ctchan:new') : '' }) +
      card('What changed and why', 'Every version is kept', '<ul class="feed">' + S.content_strategy.slice().sort(function (a, b) { return b.version - a.version; }).slice(0, 8).map(function (v) { return '<li><time>' + esc(when(v.created_at)) + '</time><span>' + esc(v.reason) + '</span><span>' + btn('See', 'open|ctversion:' + v.id) + '</span></li>'; }).join('') + '</ul>', { half: 1 }) + '</div>';
  } });
  function ctTimeline() {
    var day = function (d) { return Math.round(new Date(d + 'T12:00:00') / 864e5); }, now = localDate(), first = function (d) { return d.slice(0, 8) + '01'; };
    var list = S.content_campaigns.filter(function (c) { return c.status === 'active' && day(c.ends_on) >= day(now) - 30; }).sort(function (a, b) { return a.starts_on < b.starts_on ? -1 : 1; });
    if (!list.length) return '<div class="empty">No campaigns yet. Add one for a launch, a season or an offer.</div>';
    var a = first(list.reduce(function (m, c) { return c.starts_on < m ? c.starts_on : m; }, now)), end = list.reduce(function (m, c) { return Math.max(m, day(c.ends_on)); }, day(now) + 75), a0 = day(a), span = end - a0 + 4;
    var x = function (d) { return Math.max(0, Math.min(100, 100 * (day(d) - a0) / span)); }, months = '', d = new Date(a + 'T12:00:00'), step = span > 420 ? 3 : 1;
    while (Math.round(d / 864e5) < a0 + span) { var iso = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-01'; months += '<span class="mo" style="left:' + x(iso) + '%">' + esc(d.toLocaleDateString('en-US', { month: 'short' })) + '</span>'; d.setMonth(d.getMonth() + step); }
    return '<div class="scroll pad"><div class="ctgantt">' + months + '<span class="now" style="left:' + x(now) + '%" title="Today"></span>' + list.map(function (c) {
      return '<div class="br"><button type="button" data-a="open|ctcamp:' + c.id + '" style="left:' + x(c.starts_on) + '%;width:' + Math.max(1, x(c.ends_on) - x(c.starts_on)) + '%;background:' + esc(c.colour) + ';color:' + ctInk(c.colour) + '">' + esc(c.name) + '</button></div>';
    }).join('') + '</div></div>';
  }
  function ctTotal(f) {
    var t = 0; f.querySelectorAll('[data-pct]').forEach(function (i) { t += Number(i.value) || 0; });
    var el = $('#cttotal'); if (el) { el.textContent = 'Adds up to ' + t + '%' + (t === 100 ? '' : ', needs 100%'); el.className = 'pill ' + (t === 100 ? 'ok' : 'warn'); }
  }
  D.ctstrategy = function () {
    var s = ctNow(); if (!s) return '';
    var fresh = !CT.form || CT.form.key !== 'ctstrategy', v = ctForm('ctstrategy'); if (fresh) CT.form.base = s.version;
    var total = ctPillars().reduce(function (t, p) { return t + (Number(v('m_' + p.id, s.mix[p.id] || 0)) || 0); }, 0);
    return head('Change the strategy', '', 'Saving makes a new version. The old one stays in the list.') + '<form class="f" data-form="ctstrategy" data-ctkeep data-cttotal>' +
      lab('What we’re trying to do', '<textarea class="field" name="goal" rows="2">' + esc(v('goal', s.goal)) + '</textarea>') + lab('For when', '<input class="field" name="period" value="' + esc(v('period', s.period)) + '">') +
      lab('Who it’s for', '<textarea class="field" name="audience" rows="3">' + esc(v('audience', s.audience)) + '</textarea>') +
      lab('We say (one per line)', '<textarea class="field" name="say" rows="5">' + esc(v('say', s.say.join('\n'))) + '</textarea>') + lab('We never say (one per line)', '<textarea class="field" name="never" rows="4">' + esc(v('never', s.never_say.join('\n'))) + '</textarea>') +
      '<div><div class="row"><b>What we talk about</b><span id="cttotal" class="pill ' + (total === 100 ? 'ok' : 'warn') + '">Adds up to ' + total + '%' + (total === 100 ? '' : ', needs 100%') + '</span></div>' + ctPillars().map(function (p) {
        return '<label class="ctpct"><span>' + ctDot(p.colour) + esc(p.name) + '</span><input class="field" data-pct inputmode="numeric" name="m_' + p.id + '" value="' + esc(v('m_' + p.id, s.mix[p.id] || 0)) + '">%</label>'; }).join('') + '</div>' +
      lab('Why the change', '<input class="field" name="reason" value="' + esc(v('reason', '')) + '" placeholder="So we remember later">') + '<div class="acts"><button class="btn primary" type="submit">Save new version</button></div></form>';
  };
  D.ctversion = function (id) {
    var s = by('content_strategy', id); if (!s) return '';
    return head('Strategy, version ' + s.version, '', when(s.created_at) + (s.created_by_email ? ' · ' + s.created_by_email : '')) + '<p>' + esc(s.reason) + '</p><h4>Goal</h4><p>' + esc(s.goal) + '</p>' + (s.period ? '<h4>For when</h4><p>' + esc(s.period) + '</p>' : '') + '<h4>Who it’s for</h4><p>' + esc(s.audience || '—') + '</p><h4>Targets</h4>' +
      Object.keys(s.mix).map(function (k) { var p = by('content_pillars', k); return p ? '<div class="item"><span>' + esc(p.name) + '</span><b>' + s.mix[k] + '%</b></div>' : ''; }).join('') + '<h4>We say</h4><p>' + s.say.map(esc).join('<br>') + '</p><h4>We never say</h4><p>' + s.never_say.map(esc).join('<br>') + '</p>';
  };
  var ctSwatches = function (cur) { var l = CT_TINTS.slice(); if (cur && !l.some(function (t) { return t[0] === cur; })) l.push([cur, 'Current colour']); return '<div class="ctsw" role="radiogroup" aria-label="Colour">' + l.map(function (t) { return '<label style="background:' + esc(t[0]) + '"><input type="radio" name="colour" value="' + esc(t[0]) + '"' + (t[0] === cur ? ' checked' : '') + ' aria-label="' + esc(t[1]) + '"></label>'; }).join('') + '</div>'; };
  var ctColour = function (name, v, label, extra) { return '<input type="color" class="ctc" name="' + name + '" value="' + esc(v) + '" aria-label="' + esc(label) + '"' + (extra || '') + '>'; };
  D.ctpillars = function () {
    var s = ctNow();
    return head('Pillars', '', 'What we talk about. To remove one, set its target to 0 first.') + ctPillars().map(function (p) {
      return '<form class="item wide" data-form="ctpillar|' + p.id + '"><div class="row" style="flex-wrap:nowrap">' + ctColour('colour', p.colour, 'Colour for ' + p.name) + '<input class="field" name="name" value="' + esc(p.name) + '" aria-label="Pillar name" style="flex:1"><button class="btn sm" type="submit">Save</button>' + (s && Number(s.mix[p.id] || 0) === 0 ? btn('Remove', 'ctput|content_pillars|' + p.id) : '') + '</div><input class="field" name="about" value="' + esc(p.about || '') + '" aria-label="What ' + esc(p.name) + ' is about" placeholder="What it’s about"></form>';
    }).join('') + '<h4>Add a pillar</h4><form class="row" data-form="ctpillar|new" style="flex-wrap:nowrap">' + ctColour('colour', '#8A93A3', 'Colour') + '<input class="field" name="name" placeholder="Name" aria-label="Name of the new pillar" style="flex:1"><button class="btn" type="submit">Add</button></form>';
  };
  D.ctchan = function (id) {
    var c = id === 'new' ? null : by('content_channels', id), v = ctForm('ctchan:' + id), free = Object.keys(CT_PLATFORM).filter(function (p) { return !S.content_channels.some(function (x) { return x.platform === p && x.status === 'active'; }); });
    if (!c && id !== 'new') return '';
    return head(c ? CT_PLATFORM[c.platform] : 'Add a platform', '', '') + '<form class="f" data-form="ctchan|' + id + '" data-ctkeep>' + (c ? '' : lab('Platform', '<select class="field" name="platform">' + free.map(function (p) { return opt(p, CT_PLATFORM[p], p === v('platform', free[0])); }).join('') + '</select>')) +
      lab('Posts a week', '<input class="field" name="posts" inputmode="decimal" value="' + esc(v('posts', c ? Number(c.posts_per_week) : '')) + '">') + lab('What it’s for', '<input class="field" name="purpose" value="' + esc(v('purpose', c && c.purpose)) + '">') +
      '<div class="acts"><button class="btn primary" type="submit">Save</button>' + (c ? btn('Remove', 'ctput|content_channels|' + c.id) : '') + '</div></form>';
  };
  D.ctcamp = function (id) {
    var c = id === 'new' ? null : by('content_campaigns', id), v = ctForm('ctcamp:' + id); if (!c && id !== 'new') return '';
    return head(c ? c.name : 'Add a campaign', '', '') + '<form class="f" data-form="ctcamp|' + id + '" data-ctkeep>' + lab('Name', '<input class="field" name="name" value="' + esc(v('name', c && c.name)) + '">') +
      '<div class="row"><label style="flex:1">Starts<input class="field" type="date" name="from" value="' + esc(v('from', c && c.starts_on)) + '"></label><label style="flex:1">Ends<input class="field" type="date" name="to" value="' + esc(v('to', c && c.ends_on)) + '"></label></div>' +
      lab('What it should do (optional)', '<textarea class="field" name="goal" rows="2">' + esc(v('goal', c && c.goal)) + '</textarea>') + '<label>Colour ' + ctColour('colour', v('colour', c ? c.colour : '#3CAAF5'), 'Colour') + '</label>' +
      '<div class="acts"><button class="btn primary" type="submit">Save</button>' + (c ? btn('Remove', 'ctput|content_campaigns|' + c.id) : '') + '</div></form>';
  };

  /* ---------------- the ideas board */
  function ctMatch(i) {
    if (CT.tag && i.tag_ids.indexOf(CT.tag) < 0) return false;
    if (CT.pil && i.pillar_id !== CT.pil) return false;
    var q = CT.q.trim().toLowerCase(); return !q || [i.title, i.notes, i.likes, i.dislikes, i.our_version, i.source_name, i.link].join(' ').toLowerCase().indexOf(q) >= 0;
  }
  var ctTagHtml = function (id) { var t = by('idea_tags', id); return t ? '<span class="cttag" style="background:' + esc(t.colour) + ';color:' + ctInk(t.colour) + '">' + esc(t.name) + '</span>' : ''; };
  var ctImg = function (path, alt) { var u = picUrl(path, 'content-media'); return u ? '<img src="' + esc(u) + '" alt="' + esc(alt) + '" draggable="false">' : '<span class="ph" aria-hidden="true"></span>'; };
  function ctCard(i) {
    var p = ctPics(i.id), pl = by('content_pillars', i.pillar_id), src = i.source_name || (i.link ? ctHost(i.link) : '');
    return '<div class="ctcard" role="button" tabindex="0" draggable="true" data-ctdrag="idea|' + i.id + '" data-a="open|ctidea:' + i.id + '">' + (p.length ? '<span class="pic">' + ctImg(p[0].thumb_path, '') + (p.length > 1 ? '<span class="more">' + p.length + ' pictures</span>' : '') + '</span>' : '') +
      '<span class="in"><b>' + esc(i.title) + '</b>' + (src || i.inspiration ? '<span class="m">' + esc([src, i.inspiration ? 'not ours' : ''].filter(Boolean).join(' · ')) + '</span>' : '') + (i.tag_ids.length ? '<span class="tgs">' + i.tag_ids.map(ctTagHtml).join('') + '</span>' : '') + (pl ? '<span class="m">' + ctDot(pl.colour) + esc(pl.name) + '</span>' : '') + (ctPiecesOf(i.id).length ? '<span>' + pill('In the planner', 'ok') + '</span>' : '') + '</span></div>';
  }
  function ctPiecesOf(id) { return S.content_pieces.filter(function (p) { return p.idea_id === id && p.status === 'active'; }); }
  function ctBoard() {
    var on = CT.tag || CT.pil || CT.q.trim();
    return ctCols().map(function (c) {
      var l = ctAll(c.id).filter(ctMatch);
      return '<section class="ctcol" style="background:' + esc(c.colour) + ';color:' + ctInk(c.colour) + '" data-ctcol="' + c.id + '" aria-label="' + esc(c.name) + '"><div class="hd" draggable="true" data-ctdrag="col|' + c.id + '"><b>' + esc(c.name) + '</b><span>' + l.length + '</span><button type="button" class="btn sm" data-a="open|ctcol:' + c.id + '" aria-label="Edit the column ' + esc(c.name) + '">Edit</button></div>' +
        (l.map(ctCard).join('') || '<p class="none">' + (on ? 'Nothing here matches.' : 'Drag an idea here.') + '</p>') + '</section>';
    }).join('');
  }
  // Redraws the board only, so the search box keeps its place.
  function ctPaint() { var b = $('#ctboard'); if (!b || ui.page !== 'ideas') return; if (ui.dragging) { ui.deferred = true; return; } var x = b.scrollLeft; b.innerHTML = ctBoard(); b.scrollLeft = x; }
  PAGES.push({ id: 'ideas', grp: 'Content', name: 'Ideas', title: 'Ideas', eyebrow: 'Content', sub: 'Get it out of your head first and sort it later. Type a thought, paste a link or a screenshot, or drop pictures in.', view: function () {
    if (!ctCols().length) return '<p class="muted">Loading…</p>';
    var gone = S.content_ideas.filter(function (i) { return i.status === 'archived'; }).length;
    return '<form class="ctdump" data-form="ctdump"><textarea class="field" name="ctdump" rows="2" aria-label="New idea" placeholder="Type a thought, or paste a link or a screenshot">' + esc(CT.draft) + '</textarea><div class="row"><label class="btn ctfile">Add pictures<input type="file" accept="image/*" multiple data-ctpics="new"></label><button class="btn primary" type="submit">Add to ' + esc(ctCols()[0].name) + '</button>' + aiBtn('open', '', 'Ask the assistant') + (CT.busy ? '<span class="muted">Keeping ' + CT.busy + (CT.busy === 1 ? ' picture…' : ' pictures…') + '</span>' : '') + '</div></form>' +
      '<div class="row ctbar"><input class="field" type="search" name="ctq" value="' + esc(CT.q) + '" placeholder="Search ideas" aria-label="Search ideas"><select class="field" data-ctpil aria-label="Pillar">' + opt('', 'All pillars', !CT.pil) + ctPillars().map(function (p) { return opt(p.id, p.name, p.id === CT.pil); }).join('') + '</select>' +
      ctTags().map(function (t) { var s = CT.tag === t.id; return '<button type="button" class="cttag" aria-pressed="' + s + '" data-a="cttag|' + t.id + '" style="' + (s ? 'background:' + esc(t.colour) + ';color:' + ctInk(t.colour) : '') + '">' + esc(t.name) + '</button>'; }).join('') + btn('Edit tags', 'open|cttags') + '<span class="sp"></span>' + (gone ? btn('Put away (' + gone + ')', 'open|ctgone') : '') + btn('+ Column', 'open|ctcol:new') + '</div>' +
      '<div class="ctboard" id="ctboard">' + ctBoard() + '</div>';
  } });

  D.ctidea = function (id) {
    var i = by('content_ideas', id); if (!i) return head('Idea', '', 'Not found.');
    var pics = ctPics(id), off = i.status !== 'active', ta = function (k, label, rows) { return lab(label, '<textarea class="field" data-ctf="' + k + '" rows="' + rows + '">' + esc(i[k] || '') + '</textarea>'); };
    return head('Idea', off ? pill('Put away') : '', '') + '<div class="ctpop" data-ctidea="' + id + '"><div class="f">' +
      (pics.length ? '<div class="ctpics' + (pics.length > 1 ? ' many' : '') + '">' + pics.map(function (p) { return '<span class="one">' + ctImg(p.file_path, 'Picture for ' + i.title) + '<button type="button" class="x2" data-a="ctpicdel|' + p.id + '" aria-label="Remove this picture">×</button></span>'; }).join('') + '</div>' : '<div class="ctnopic"><b>No picture</b><br>Paste a screenshot here, or add one.</div>') +
      '<label class="btn ctfile">Add pictures<input type="file" accept="image/*" multiple data-ctpics="' + id + '"></label>' + (CT.busy ? '<p class="dsub" style="margin:0">Keeping ' + CT.busy + (CT.busy === 1 ? ' picture…' : ' pictures…') + '</p>' : '') +
      (off || !pics.length ? '' : '<div>' + aiBtn('look', id) + '</div>') +
      lab('Link', '<input class="field" data-ctf="link" value="' + esc(i.link || '') + '" placeholder="https://" inputmode="url">') + (i.link ? '<a href="' + esc(i.link) + '" target="_blank" rel="noopener noreferrer">Open the link</a>' : '') +
      '<label class="ck"><input type="checkbox" data-ctf="inspiration"' + (i.inspiration ? ' checked' : '') + '>This is somebody else’s post</label>' + (i.inspiration ? lab('Whose is it?', '<input class="field" data-ctf="source_name" value="' + esc(i.source_name || '') + '" placeholder="@account">') + '<p class="dsub" style="margin:0">For learning from only. It won’t be usable in a finished post.</p>' : '') + '</div>' +
      '<div class="f">' + lab('The idea', '<textarea class="field cttitle" data-ctf="title" rows="2" maxlength="300">' + esc(i.title) + '</textarea>') + '<div class="cttwo">' + ta('likes', 'What we like', 4) + ta('dislikes', 'What we don’t like', 4) + '</div>' + ta('our_version', 'Our version', 3) + (off ? '' : '<div>' + aiBtn('versions', id) + '</div>') + ta('notes', 'Notes', 3) +
      '<div><span class="ctlab">Tags</span><div class="row">' + ctTags().map(function (t) { var s = i.tag_ids.indexOf(t.id) >= 0; return '<button type="button" class="cttag" aria-pressed="' + s + '" data-a="ctitag|' + id + '|' + t.id + '" style="' + (s ? 'background:' + esc(t.colour) + ';color:' + ctInk(t.colour) : '') + '">' + esc(t.name) + '</button>'; }).join('') + '</div></div>' +
      '<div class="cttwo">' + lab('Pillar', '<select class="field" data-ctf="pillar_id">' + opt('', 'Not decided', !i.pillar_id) + S.content_pillars.filter(function (p) { return p.status === 'active' || p.id === i.pillar_id; }).map(function (p) { return opt(p.id, p.name, p.id === i.pillar_id); }).join('') + '</select>') + (off ? '' : lab('Column', '<select class="field" data-ctf="column">' + ctCols().map(function (c) { return opt(c.id, c.name, c.id === i.column_id); }).join('') + '</select>')) +
      lab('Kind of post', '<select class="field" data-ctf="format">' + ctOpts(CT_FORMATS, i.format) + '</select>') + lab('How much work', '<select class="field" data-ctf="effort">' + ctOpts(CT_EFFORT, i.effort) + '</select>') + '</div>' +
      '<div class="acts">' + (off ? btn('Bring back', 'ctback|' + id, 'primary') : ctPiecesOf(id).map(function (p) { return btn('Open in the planner', 'plhome|' + p.id); }).join('') + btn(ctPiecesOf(id).length ? 'Plan another from this' : 'Send to the planner', 'plsend|' + id, ctPiecesOf(id).length ? '' : 'primary') + btn('Move up', 'ctstep|' + id + '|-1') + btn('Move down', 'ctstep|' + id + '|1') + '<span class="sp"></span>' + btn('Put away', 'ctaway|' + id)) + '</div><p class="dsub" style="margin:0">Changes save as you go. Added ' + esc(when(i.created_at)) + (i.written_by === 'assistant' ? ', suggested by the assistant' : '') + '.</p></div></div>';
  };
  D.ctcol = function (id) {
    var c = id === 'new' ? null : by('idea_columns', id), cols = ctCols(), ix = cols.indexOf(c), v = ctForm('ctcol:' + id), n = c ? ctAll(id).length : 0; if ((!c || c.status !== 'active') && id !== 'new') return '';
    return head(c ? 'Edit column' : 'Add a column', '', '') + '<form class="f" data-form="ctcol|' + id + '" data-ctkeep>' + lab('Name', '<input class="field" name="name" value="' + esc(v('name', c && c.name)) + '">') + '<div><span class="ctlab">Colour</span>' + ctSwatches(v('colour', c ? c.colour : '#D5EEDF')) + '</div><div class="acts"><button class="btn primary" type="submit">Save</button></div></form>' +
      (c ? '<h4>Place on the board</h4><div class="row">' + btn('Move left', 'ctcolstep|' + id + '|-1', '', ix <= 0) + btn('Move right', 'ctcolstep|' + id + '|1', '', ix >= cols.length - 1) + '</div>' : '') +
      (c && cols.length > 1 ? '<h4>Remove this column</h4><form class="row" data-form="ctcoldel|' + id + '"><label class="row">' + esc(n ? 'Move its ' + n + (n === 1 ? ' idea to' : ' ideas to') : 'It’s empty. New home for later ideas:') + '<select class="field" name="to">' + cols.filter(function (x) { return x !== c; }).map(function (x) { return opt(x.id, x.name); }).join('') + '</select></label><button class="btn danger" type="submit">Remove</button></form>' : '');
  };
  D.cttags = function () {
    return head('Tags', '', 'A change shows on every idea that has the tag.') + ctTags().map(function (t) {
      return '<form class="item wide" data-form="cttag|' + t.id + '"><div class="row" style="flex-wrap:nowrap">' + ctColour('colour', t.colour, 'Colour for ' + t.name) + '<input class="field" name="name" value="' + esc(t.name) + '" aria-label="Tag name" style="flex:1"><button class="btn sm" type="submit">Save</button>' + btn('Remove', 'cttagdel|' + t.id) + '</div></form>';
    }).join('') + '<h4>Add a tag</h4><form class="row" data-form="cttag|new" style="flex-wrap:nowrap">' + ctColour('colour', '#CFE9FD', 'Colour') + '<input class="field" name="name" placeholder="Name" aria-label="Name of the new tag" style="flex:1"><button class="btn" type="submit">Add</button></form>';
  };
  D.ctgone = function () {
    var l = S.content_ideas.filter(function (i) { return i.status === 'archived'; }).sort(function (a, b) { return a.updated_at < b.updated_at ? 1 : -1; });
    return head('Put away', '', 'Off the board, but kept.') + (l.map(function (i) { return '<div class="item"><div><b>' + esc(i.title) + '</b><span class="m">' + esc(when(i.updated_at)) + '</span></div><span class="row">' + btn('Open', 'open|ctidea:' + i.id) + btn('Bring back', 'ctback|' + i.id) + '</span></div>'; }).join('') || '<p class="dsub">Nothing here.</p>');
  };

  /* ---------------- adding */
  // One thought, or a list of links (one idea each). The first line is the title; the rest becomes notes.
  function ctRead(text) {
    var lines = text.split(/\n+/).map(function (l) { return l.trim(); }).filter(Boolean);
    if (lines.length > 1 && lines.every(function (l) { return /^https?:\/\/\S+$/i.test(l); })) return lines.slice(0, 25).map(ctParse);
    return [ctParse(text)];
  }
  function ctParse(text) {
    var m = text.match(/https?:\/\/[^\s<>"]+/i), link = m ? m[0].replace(/[),.;!?]+$/, '') : null, rest = (link ? text.replace(link, ' ') : text).replace(/[ \t]+/g, ' ').trim();
    var host = link ? ctHost(link) : '', social = /(^|\.)(instagram|tiktok|facebook|youtube|pinterest)\.com$|^youtu\.be$|^pin\.it$|^fb\.watch$/.test(host), who = null;
    if (social) { var h = link.match(/(?:tiktok|youtube)\.com\/@([\w.-]+)/i) || link.match(/instagram\.com\/(?!p\/|reel\/|reels\/|tv\/|stories\/|explore\/|share\/)([\w.]+)/i); who = h ? '@' + h[1] : null; }
    var lines = rest.split(/\n+/), title = lines[0].trim(), notes = lines.slice(1).join('\n').trim();
    if (title.length > 200) { notes = title + (notes ? '\n' + notes : ''); title = title.slice(0, 197).replace(/\s+\S*$/, '') + '…'; }
    return { title: title || (who ? 'Post by ' + who : 'Link from ' + (host || 'the web')), notes: notes.slice(0, 8000) || null, link: link && link.length <= 1000 ? link : null, inspiration: social, source_name: who };
  }
  async function ctAdd(rows) {
    var col = ctCols()[0]; if (!col) return null;
    rows = rows.map(function (r) { return Object.assign({ id: newId(), column_id: col.id }, r); });
    for (var k = rows.length - 1; k >= 0; k--) if (!await write(sb.from('content_ideas').insert(rows[k]), 'Ideas', ['content_ideas'])) return null;
    CT.tag = CT.pil = CT.q = ''; return rows;
  }
  // Shrinks a picture, keeps it and a small copy in the private folder, and says where.
  async function ctStore(owner, blob) {
    var big, small; try { big = await shrink(blob, 1200); small = await shrink(blob, 480); } catch (e) { return { error: 'That isn’t a picture this app can read. Use a JPEG, a PNG or a screenshot.' }; }
    var base = owner + '/' + newId(), paths = [base + '.jpg', base + '-s.jpg'], st = sb.storage.from('content-media'), r;
    for (var k = 0; k < 2; k++) {
      try { r = await st.upload(paths[k], (k ? small : big).blob, { contentType: 'image/jpeg', upsert: false }); } catch (e) { r = { error: e }; }
      if (r.error) { if (k) await st.remove([paths[0]]); return { error: isNetwork(r.error) ? 'Adding a picture needs a signal. Try again when you are back online.' : 'Couldn’t keep the picture: ' + r.error.message }; }
    }
    return { paths: paths, size: big.blob.size + small.blob.size, w: big.w, h: big.h };
  }
  async function ctKeep(ideaId, blob, sort) {
    var f = await ctStore(ideaId, blob); if (f.error) return f.error;
    var r = await sb.from('idea_pictures').insert({ idea_id: ideaId, file_path: f.paths[0], thumb_path: f.paths[1], size_bytes: f.size, width: f.w, height: f.h, sort: sort }).setHeader('x-cause', 'Ideas');
    if (r.error) { await sb.storage.from('content-media').remove(f.paths); return r.error.message; }
    return null;
  }
  async function ctAddPics(files, ideaId) {
    files = Array.prototype.filter.call(files || [], function (f) { return /^image\//.test(f.type) || /\.(heic|heif)$/i.test(f.name || ''); });
    if (!files.length) return toast('Choose one or more pictures.', true);
    if (files.length > 20) { files = files.slice(0, 20); toast('Adding the first 20. Add the rest after.'); }
    if (ideaId !== 'new' && ctPics(ideaId).length + files.length > 12) return toast('An idea holds up to 12 pictures.', true);
    CT.busy += files.length; render();
    var kept = 0, problem = null, n0 = ideaId === 'new' ? 0 : ctPics(ideaId).reduce(function (m, p) { return Math.max(m, p.sort); }, 0);
    for (var k = 0; k < files.length; k++) {
      var id = ideaId;
      if (id === 'new') { var rows = await ctAdd([{ title: 'Screenshot, ' + new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) }]); id = rows && rows[0].id; }
      var bad = id ? await ctKeep(id, files[k], n0 + k + 1) : 'Couldn’t add the idea.';
      // A card made only for a picture that couldn't be kept goes away again.
      if (bad) { problem = bad; if (ideaId === 'new' && id) await sb.from('content_ideas').update({ status: 'archived' }).eq('id', id).setHeader('x-cause', 'Ideas'); } else kept++;
      CT.busy--; queue(['idea_pictures', 'content_ideas']);
    }
    render(); toast(problem || (kept + (kept === 1 ? ' picture added.' : ' pictures added.')), !!problem);
  }
  document.addEventListener('change', function (e) {
    var t = e.target; if (!t || !t.hasAttribute) return;
    if (t.hasAttribute('data-ctpics')) { var fs = Array.prototype.slice.call(t.files || []), to = t.getAttribute('data-ctpics'); t.value = ''; t.blur(); ctAddPics(fs, to); }
    else if (t.hasAttribute('data-ctpil')) { CT.pil = t.value; t.blur(); render(); }
    else if (t.hasAttribute('data-ctf')) { var w = t.closest('[data-ctidea]'); if (w) saving = saving.then(function () { return ctField(w.getAttribute('data-ctidea'), t.getAttribute('data-ctf'), t); }).catch(function () {}); }
  });
  async function ctField(id, k, el) {
    var i = by('content_ideas', id); if (!i) return;
    if (k === 'column') { el.blur(); await ctMove(id, el.value, null); return; }
    var v = el.type === 'checkbox' ? el.checked : el.value.trim() || null, up = {};
    if (k === 'title' && !v) { el.value = i.title; return toast('An idea needs a few words.', true); }
    if (k === 'title') v = v.replace(/\s*\n\s*/g, ' ');
    if (k === 'link' && v && !/^https?:\/\//i.test(v)) { if (/^[\w-]+(\.[\w-]+)+(\/|$)/.test(v)) v = 'https://' + v; else return toast('A link starts with https://', true); }
    if ((i[k] == null ? null : i[k]) === v) return;
    up[k] = v; var was = i[k]; i[k] = v;
    if (el.tagName === 'SELECT' || el.type === 'checkbox') el.blur();
    if (!await write(sb.from('content_ideas').update(up).eq('id', id), 'Ideas', ['content_ideas'])) i[k] = was;
    render();
  }
  document.addEventListener('paste', function (e) {
    if (ui.page !== 'ideas' || !ui.role) return;
    var to = /^ctidea:/.test(ui.drawer || '') ? ui.drawer.slice(7) : ui.drawer ? null : 'new'; if (!to) return;
    var files = Array.prototype.filter.call((e.clipboardData && e.clipboardData.files) || [], function (f) { return /^image\//.test(f.type); });
    if (files.length) { e.preventDefault(); ctAddPics(files, to); }
  });

  /* ---------------- moving */
  async function ctMove(id, col, before) {
    var i = by('content_ideas', id); if (!i || before === id) return;
    var l = ctAll(col).filter(function (x) { return x !== i; }), k = before ? l.findIndex(function (x) { return x.id === before; }) : -1, nx = k >= 0 ? l[k] : null, pv = k >= 0 ? l[k - 1] : l[l.length - 1];
    // Show it at once; the database has the last word.
    i.column_id = col; i.sort = nx ? (pv ? (Number(pv.sort) + Number(nx.sort)) / 2 : Number(nx.sort) - 1024) : (pv ? Number(pv.sort) : 0) + 1024; render();
    var ok = await write(sb.rpc('move_idea', { p_idea: id, p_column: col, p_before: nx ? nx.id : null }), 'Ideas', ['content_ideas']);
    if (!ok) queue(['content_ideas', 'idea_columns']); return ok;
  }
  var ctUnmark = function () { document.querySelectorAll('.ctover,.ctbefore,.ctafter').forEach(function (x) { x.classList.remove('ctover', 'ctbefore', 'ctafter'); }); };
  // Where a card or column would land under the pointer.
  function ctSpot(e) {
    var board = e.target.closest && e.target.closest('#ctboard'); if (!board || !ui.dragging) return null;
    var d = ui.dragging.split('|'), col = e.target.closest('[data-ctcol]');
    if (d[0] === 'col') { var cs = Array.prototype.slice.call(board.querySelectorAll('[data-ctcol]')), c = cs.find(function (x) { var r = x.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; }); return { kind: 'col', id: d[1], el: c || null, last: cs[cs.length - 1], before: c ? c.getAttribute('data-ctcol') : null }; }
    if (!col) return null;
    var cards = Array.prototype.slice.call(col.querySelectorAll('.ctcard')), k = cards.find(function (x) { var r = x.getBoundingClientRect(); return x.getAttribute('data-ctdrag') !== ui.dragging && e.clientY < r.top + r.height / 2; });
    // With a filter on, "below the last one shown" still means right after it, not after cards you can't see.
    var before = k ? k.getAttribute('data-ctdrag').split('|')[1] : null;
    if (!before && cards.length) { var all = ctAll(col.getAttribute('data-ctcol')).filter(function (x) { return x.id !== d[1]; }), shown = cards.map(function (x) { return x.getAttribute('data-ctdrag').split('|')[1]; }).filter(function (x) { return x !== d[1]; }), at = all.findIndex(function (x) { return x.id === shown[shown.length - 1]; }); before = at >= 0 && all[at + 1] ? all[at + 1].id : null; }
    return { kind: 'idea', id: d[1], col: col.getAttribute('data-ctcol'), zone: col, el: k || null, before: before };
  }
  document.addEventListener('dragstart', function (e) {
    var d = e.target.closest && e.target.closest('[data-ctdrag]'); if (!d) return;
    ui.dragging = d.getAttribute('data-ctdrag'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', (d.querySelector('b') || d).textContent || 'idea');   // empty data would cancel the drag
    setTimeout(function () { (d.closest('.hd') ? d.parentNode : d).classList.add('ctdragging'); }, 0);
  });
  var ctDragEnd = function () { ui.dragging = null; ui.pointer = false; ctUnmark(); document.querySelectorAll('.ctdragging').forEach(function (x) { x.classList.remove('ctdragging'); }); };
  document.addEventListener('dragend', function () { if (ui.dragging) { ctDragEnd(); catchUp(); } });
  document.addEventListener('dragover', function (e) {
    if (ui.page !== 'ideas') return;
    if (ui.dragging) { ctUnmark(); var s = ctSpot(e); if (!s) return; e.preventDefault(); if (s.zone) s.zone.classList.add('ctover'); if (s.el) s.el.classList.add('ctbefore'); else if (s.last) s.last.classList.add('ctafter'); return; }
    // A file or a link from outside: the box at the top takes it, and so does an open idea.
    if (e.dataTransfer && /Files|text\/uri-list/.test(Array.prototype.join.call(e.dataTransfer.types || [], ' '))) { e.preventDefault(); var z = e.target.closest && e.target.closest('.ctdump'); ctUnmark(); if (z) z.classList.add('ctover'); }
  });
  document.addEventListener('drop', function (e) {
    if (ui.page !== 'ideas') return;
    if (ui.dragging) {
      var s = ctSpot(e); if (s) e.preventDefault(); ctDragEnd(); if (!s) return catchUp();
      if (s.kind === 'idea') ctMove(s.id, s.col, s.before); else if (s.before !== s.id) A.ctcolmove(s.id, s.before); return;
    }
    if (!e.dataTransfer) return; ctUnmark();
    var open = /^ctidea:/.test(ui.drawer || '') ? ui.drawer.slice(7) : null;
    if (e.dataTransfer.files && e.dataTransfer.files.length) { e.preventDefault(); return void ctAddPics(e.dataTransfer.files, open || 'new'); }
    var u = e.dataTransfer.getData('text/uri-list'); if (u && !open) { e.preventDefault(); u = u.split('\n').filter(function (x) { return /^https?:/i.test(x); })[0]; if (u) ctAdd([ctParse(u)]).then(function (r) { if (r) { render(); toast('Link saved. Add a screenshot so you can see it on the board.'); } }); }
  });
  document.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('ctcard')) { e.preventDefault(); e.target.click(); } });

  Object.assign(A, {
    cttag: function (id) { CT.tag = CT.tag === id ? '' : id; render(); ctPaint(); },
    ctitag: async function (id, tag) {
      var i = by('content_ideas', id); if (!i) return; var l = i.tag_ids.slice(), k = l.indexOf(tag), was = i.tag_ids;
      if (k < 0 && l.length >= 12) return toast('An idea holds up to 12 tags.', true);
      if (k < 0) l.push(tag); else l.splice(k, 1); i.tag_ids = l; render();
      if (!await write(sb.from('content_ideas').update({ tag_ids: l }).eq('id', id), 'Ideas', ['content_ideas'])) { i.tag_ids = was; render(); }
    },
    ctstep: async function (id, n) {
      var i = by('content_ideas', id); if (!i) return; var l = ctAll(i.column_id), k = l.indexOf(i), to = k + Number(n);
      if (to < 0 || to >= l.length) return toast(to < 0 ? 'Already at the top of its column.' : 'Already at the bottom of its column.');
      if (await ctMove(id, i.column_id, Number(n) < 0 ? l[to].id : l[to + 1] ? l[to + 1].id : null)) toast(Number(n) < 0 ? 'Moved up.' : 'Moved down.');
    },
    ctaway: async function (id) { if (await write(sb.from('content_ideas').update({ status: 'archived' }).eq('id', id), 'Ideas', ['content_ideas'])) { by('content_ideas', id).status = 'archived'; A.close(); toast('Put away. Find it under “Put away”.'); } },
    ctback: async function (id) { var r = await write(sb.from('content_ideas').update({ status: 'active' }).eq('id', id).select().single(), 'Ideas', ['content_ideas']); if (r) { Object.assign(by('content_ideas', id), r); render(); toast('Back on the board, in ' + ((by('idea_columns', r.column_id) || {}).name || 'its column') + '.'); } },
    ctpicdel: async function (id) {
      var p = by('idea_pictures', id); if (!p || !confirm('Remove this picture? It can’t be brought back.')) return;
      if (await write(sb.from('idea_pictures').update({ status: 'archived' }).eq('id', id), 'Ideas', ['idea_pictures'])) { p.status = 'archived'; await sb.storage.from('content-media').remove([p.file_path, p.thumb_path]); render(); }
    },
    ctcolmove: async function (id, before) { await write(sb.rpc('move_idea_column', { p_column: id, p_before: before || null }), 'Ideas', ['idea_columns']); },
    ctcolstep: async function (id, n) { var l = ctCols(), k = l.findIndex(function (c) { return c.id === id; }), t = Number(n) < 0 ? l[k - 1] : l[k + 2]; await A.ctcolmove(id, t ? t.id : null); },
    cttagdel: async function (id) {
      var t = by('idea_tags', id), n = ctLive('content_ideas').filter(function (i) { return i.tag_ids.indexOf(id) >= 0; }).length; if (!t || (n && !confirm('Remove “' + t.name + '”? It comes off ' + n + (n === 1 ? ' idea.' : ' ideas.')))) return;
      if (await write(sb.rpc('remove_idea_tag', { p_tag: id }), 'Ideas', ['idea_tags', 'content_ideas'])) { if (CT.tag === id) CT.tag = ''; toast('Tag removed.'); }
    },
    ctput: async function (table, id) { if (await write(sb.from(table).update({ status: 'archived' }).eq('id', id), 'Content strategy', [table])) { if (table !== 'content_pillars') A.close(); toast('Removed.'); } }
  });
  Object.assign(SUBMIT, {
    ctdump: async function (el) {
      var t = val(el, 'ctdump'); if (!t) return toast('Type something, or add a picture.', true);
      var rows = await ctAdd(ctRead(t)); if (!rows) return;
      CT.draft = ''; var b = el.querySelector('textarea'); if (b) b.value = '';
      toast(rows.length > 1 ? rows.length + ' links added.' : rows[0].link ? 'Link saved. Add a screenshot so you can see it on the board.' : 'Added.');
    },
    ctstrategy: async function (el) {
      var mix = {}, bad = null; ctPillars().forEach(function (p) { var raw = val(el, 'm_' + p.id) || '0'; if (!/^\d{1,3}$/.test(raw)) bad = p.name; mix[p.id] = Number(raw); });
      if (bad) return toast('The target for ' + bad + ' must be a whole number.', true);
      var lines = function (k) { return val(el, k).split('\n').map(function (x) { return x.trim(); }).filter(Boolean); };
      var r = await write(sb.rpc('save_content_strategy', { p_base: CT.form.base, p_goal: val(el, 'goal'), p_period: val(el, 'period'), p_audience: val(el, 'audience'), p_say: lines('say'), p_never: lines('never'), p_mix: mix, p_reason: val(el, 'reason') }), 'Content strategy', ['content_strategy']);
      if (r) { CT.form = null; A.close(); toast('Saved as version ' + r.version + '.'); }
    },
    ctpillar: async function (el, id) {
      var v = { name: val(el, 'name'), colour: val(el, 'colour').toUpperCase() }; if (!v.name) return toast('Give it a name.', true); if (id !== 'new') v.about = val(el, 'about') || null; else v.sort = ctPillars().length + 1;
      if (await write(id === 'new' ? sb.from('content_pillars').insert(v) : sb.from('content_pillars').update(v).eq('id', id), 'Content strategy', ['content_pillars'])) toast(id === 'new' ? 'Added with a target of 0%. Set it under “Change the strategy”.' : 'Saved.');
    },
    ctchan: async function (el, id) {
      var n = Number(val(el, 'posts') || 0), pf = id === 'new' ? val(el, 'platform') : null; if (!(n >= 0 && n <= 70)) return toast('Posts a week must be from 0 to 70.', true);
      var v = { posts_per_week: n, purpose: val(el, 'purpose') || null }, old = pf && S.content_channels.find(function (c) { return c.platform === pf; }); if (old) { id = old.id; v.status = 'active'; }
      if (await write(id === 'new' ? sb.from('content_channels').insert(Object.assign({ platform: pf, sort: S.content_channels.length + 1 }, v)) : sb.from('content_channels').update(v).eq('id', id), 'Content strategy', ['content_channels'])) { CT.form = null; A.close(); toast('Saved.'); }
    },
    ctcamp: async function (el, id) {
      var v = { name: val(el, 'name'), starts_on: val(el, 'from'), ends_on: val(el, 'to'), goal: val(el, 'goal') || null, colour: val(el, 'colour').toUpperCase() };
      if (!v.name || !v.starts_on || !v.ends_on) return toast('Give it a name, a start and an end.', true); if (v.ends_on < v.starts_on) return toast('The end has to come after the start.', true);
      if (await write(id === 'new' ? sb.from('content_campaigns').insert(v) : sb.from('content_campaigns').update(v).eq('id', id), 'Content strategy', ['content_campaigns'])) { CT.form = null; A.close(); toast('Saved.'); }
    },
    ctcol: async function (el, id) {
      var r = el.querySelector('[name=colour]:checked'), v = { name: val(el, 'name'), colour: r ? r.value : '#E6E8EC' }; if (!v.name) return toast('Give it a name.', true);
      if (await write(id === 'new' ? sb.from('idea_columns').insert(v) : sb.from('idea_columns').update(v).eq('id', id), 'Ideas', ['idea_columns'])) { CT.form = null; A.close(); toast('Saved.'); }
    },
    ctcoldel: async function (el, id) {
      var to = val(el, 'to'), n = await write(sb.rpc('remove_idea_column', { p_column: id, p_to: to }), 'Ideas', ['idea_columns', 'content_ideas']); if (n == null) return;
      CT.form = null; A.close(); toast('Column removed.' + (Number(n) > 0 ? ' Its ' + (n === 1 ? 'idea is' : n + ' ideas are') + ' in ' + (by('idea_columns', to) || {}).name + '.' : ''));
    },
    cttag: async function (el, id) {
      var v = { name: val(el, 'name'), colour: val(el, 'colour').toUpperCase() }; if (!v.name) return toast('Give it a name.', true); if (id === 'new') v.sort = ctTags().length + 1;
      if (await write(id === 'new' ? sb.from('idea_tags').insert(v) : sb.from('idea_tags').update(v).eq('id', id), 'Ideas', ['idea_tags'])) toast(id === 'new' ? 'Tag added.' : 'Saved.');
    }
  });

  /* ---------------------------------------------------------------- Content: planner and playground (phase 7b step 2)
   * Pieces move freely between the working stages. Approving and recording a post have their own steps, and the
   * database checks both. Nothing is ever posted from here. */
  var PL = { view: 'cal', month: localDate().slice(0, 7), play: '', busy: 0 };
  try { PL.view = localStorage.getItem(KEY + 'plview') || 'cal'; } catch (e) { /* storage blocked: the calendar */ }
  var PL_STAGE = { planned: ['Planned', ''], film: ['To film', 'warn'], edit: ['Editing', 'warn'], review: ['In review', 'warn'], approved: ['Approved', 'ok'], live: ['Live', 'ok'] };
  var PL_WORK = ['planned', 'film', 'edit', 'review'];
  var PL_COLOURS = [['#08149B', 'Indigo'], ['#FF5500', 'Orange'], ['#FFDC32', 'Yellow'], ['#3CAAF5', 'Blue'], ['#E10F7D', 'Pink'], ['#FFF1D0', 'Cream'], ['#CDEBD9', 'Mint'], ['#14151A', 'Black']];
  var PL_COVER = ['cover_words', 'cover_words_at', 'cover_ink', 'cover_colour', 'cover_picture_id'];
  var PL_AFTER = ['content_pieces', 'content_posts', 'content_piece_status'];
  var plSmall = window.matchMedia('(max-width:760px)'); plSmall.addEventListener('change', function () { if (ui.page === 'planner') render(); });
  var plAdd = function (d, n) { var x = new Date(d + 'T12:00:00'); x.setDate(x.getDate() + n); return x.getFullYear() + '-' + pad2(x.getMonth() + 1) + '-' + pad2(x.getDate()); };
  var plDay = function (d) { return d ? new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : 'No date yet'; };
  var plTime = function (t) { if (!t) return ''; var h = Number(t.slice(0, 2)); return (h % 12 || 12) + ':' + t.slice(3, 5) + (h < 12 ? ' am' : ' pm'); };
  var plOut = function (p) { return p.live_on || p.goes_out_on; };
  var plSort = function (a, b) { var x = (plOut(a) || '9') + (a.goes_out_at || '99'), y = (plOut(b) || '9') + (b.goes_out_at || '99'); return x < y ? -1 : x > y ? 1 : a.created_at < b.created_at ? -1 : 1; };
  var plAll = function () { return S.content_pieces.filter(function (p) { return p.status === 'active'; }).sort(plSort); };
  var plInfo = function (id) { return S.content_piece_status.find(function (x) { return x.piece_id === id; }) || { needs: [], claims: [], posted: [], late: false, check_wording: false }; };
  var plPics = function (id) { return S.piece_pictures.filter(function (x) { return x.piece_id === id && x.status === 'active'; }); };
  var plPosts = function (id) { return S.content_posts.filter(function (x) { return x.piece_id === id && x.status === 'active'; }); };
  var plPill = function (p) { return pill(PL_STAGE[p.stage][0], PL_STAGE[p.stage][1]); };
  // A cover: a colour or one of our own pictures, with words on it, in the shape of the post.
  function plCover(o, format, small) {
    var pic = o.cover_picture_id ? by('piece_pictures', o.cover_picture_id) : null, u = pic && pic.status === 'active' ? picUrl(small ? pic.thumb_path : pic.file_path, 'content-media') : '';
    return '<span class="plcv ' + (format === 'carousel' || format === 'photo' ? 'feed ' : '') + esc(o.cover_words_at) + ' ' + esc(o.cover_ink) + (u ? ' pic' : '') + '" style="background-color:' + esc(o.cover_colour) + '">' + (u ? '<img src="' + esc(u) + '" alt="" draggable="false">' : '') + '<span class="ww">' + esc(o.cover_words || '') + '</span></span>';
  }
  function plChip(p, withDate) {
    var i = plInfo(p.id);
    return '<div class="plchip" role="button" tabindex="0" draggable="' + (p.stage !== 'live') + '" data-pldrag="' + p.id + '" data-a="open|ctpiece:' + p.id + '">' + plCover(p, p.format, true) + '<span class="tx"><b>' + esc(p.title) + '</b><span>' + (withDate ? esc(plOut(p) ? plDay(plOut(p)) : 'No date yet') : esc([plTime(p.goes_out_at), PL_STAGE[p.stage][0]].filter(Boolean).join(' · '))) + (i.late ? ' · <em>late</em>' : '') + '</span></span></div>';
  }

  function plCalendar() {
    var f = new Date(PL.month + '-01T12:00:00'), y = f.getFullYear(), m = f.getMonth(), days = new Date(y, m + 1, 0).getDate(), lead = f.getDay(), now = localDate(), all = plAll(), none = all.filter(function (p) { return !plOut(p); }), from = PL.month + '-01', to = PL.month + '-' + pad2(days);
    var camps = S.content_campaigns.filter(function (c) { return c.status === 'active' && c.starts_on <= to && c.ends_on >= from; });
    var top = '<div class="row plmon">' + btn('‹', 'plmonth|-1') + '<h2>' + esc(f.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })) + '</h2>' + btn('›', 'plmonth|1') + (PL.month !== now.slice(0, 7) ? btn('Today', 'plmonth|0') : '') + camps.map(function (c) { return '<button type="button" class="cttag" data-a="open|ctcamp:' + c.id + '" style="background:' + esc(c.colour) + ';color:' + ctInk(c.colour) + '">' + esc(c.name) + '</button>'; }).join('') + '</div>';
    var tray = '<div class="pltray" data-plday=""><b>No date yet</b>' + (none.map(function (p) { return plChip(p); }).join('') || '<span class="muted">' + (all.length ? 'Everything has a date.' : 'Nothing here yet. Add a piece, or send an idea over.') + '</span>') + '</div>';
    if (plSmall.matches) {
      var l = all.filter(function (p) { var d = plOut(p); return d && d >= from && d <= to; });
      return top + (l.length ? '<ul class="plagenda">' + l.map(function (p) { return '<li><b>' + esc(new Date(plOut(p) + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' })) + '</b>' + plChip(p) + '</li>'; }).join('') + '</ul>' : '<div class="empty">Nothing planned this month.</div>') + tray;
    }
    var cells = '', n = Math.ceil((lead + days) / 7) * 7, start = plAdd(from, -lead);
    for (var k = 0; k < n; k++) { var d = plAdd(start, k); cells += '<div class="plday' + (d.slice(0, 7) !== PL.month ? ' out' : '') + (d < now ? ' past' : '') + (d === now ? ' now' : '') + '" data-plday="' + d + '"><span class="dn">' + Number(d.slice(8)) + (d === now ? ' Today' : '') + '</span>' + all.filter(function (p) { return plOut(p) === d; }).map(function (p) { return plChip(p); }).join('') + '</div>'; }
    return top + '<div class="plcal">' + ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(function (x) { return '<div class="dw">' + x + '</div>'; }).join('') + cells + '</div>' + tray;
  }
  function plBoard() {
    return '<div class="ctboard plboard" id="ctboard">' + Object.keys(PL_STAGE).map(function (s) {
      var l = plAll().filter(function (p) { return p.stage === s; }), n = l.length; if (s === 'live') l = l.reverse().slice(0, 8);
      return '<section class="ctcol" data-plstage="' + s + '" aria-label="' + PL_STAGE[s][0] + '"><div class="hd"><b>' + PL_STAGE[s][0] + '</b><span>' + n + '</span></div>' + (l.map(function (p) { return plChip(p, true); }).join('') || '<p class="none">Nothing here.</p>') + '</section>';
    }).join('') + '</div>';
  }
  function plList() {
    var l = plAll().reverse();
    return '<section class="card">' + tbl(['Piece', 'Goes out', 'Pillar', 'Kind', 'Where', 'Stage', 'Still needs'], l.map(function (p) {
      var i = plInfo(p.id), pl = by('content_pillars', p.pillar_id);
      return [p.title, R(esc(plDay(plOut(p))) + (i.late ? ' ' + pill('Late', 'bad') : '')), R(pl ? ctDot(pl.colour) + esc(pl.name) : '—'), (CT_FORMATS.find(function (f) { return f[0] === p.format; }) || ['', '—'])[1], p.platforms.map(function (x) { return CT_PLATFORM[x]; }).join(', ') || '—', R(plPill(p)), p.stage === 'live' || p.stage === 'approved' ? '' : i.needs.join(', ') || 'Your approval'];
    }), { empty: 'No pieces yet.', open: function (k) { return 'ctpiece:' + l[k].id; } }) + '</section>';
  }
  function plNext() {
    var l = plAll().filter(function (p) { return p.stage !== 'live' && p.goes_out_on; }).slice(0, 3); if (!l.length) return '';
    var now = localDate(), tom = plAdd(now, 1);
    return '<div class="plnext">' + l.map(function (p) {
      var i = plInfo(p.id), d = p.goes_out_on === now ? 'Today' : p.goes_out_on === tom ? 'Tomorrow' : plDay(p.goes_out_on);
      return '<button type="button" data-a="open|ctpiece:' + p.id + '">' + plCover(p, p.format, true) + '<span><span class="m">' + esc(d + (p.goes_out_at ? ', ' + plTime(p.goes_out_at) : '')) + '</span><b>' + esc(p.title) + '</b>' + (i.late ? pill('Late', 'bad') + ' ' : '') + (p.stage === 'approved' ? pill('Ready to post', 'ok') : pill(i.needs.length ? 'Needs ' + i.needs.slice(0, 2).join(' and ') : 'Needs your approval', 'warn')) + '</span></button>';
    }).join('') + '</div>';
  }
  PAGES.push({ id: 'planner', grp: 'Content', name: 'Planner', title: 'Planner', eyebrow: 'Content', sub: 'What you’re working on and what goes live next. Nothing is posted from here: you post it, then say so.', view: function () {
    var gone = S.content_pieces.filter(function (p) { return p.status === 'archived'; }).length;
    return '<div class="row plbar"><span class="tabs" role="group" aria-label="Show as">' + [['cal', 'Calendar'], ['board', 'Board'], ['list', 'List'], ['play', 'Playground']].map(function (v) { return '<button type="button" aria-selected="' + (PL.view === v[0]) + '" aria-pressed="' + (PL.view === v[0]) + '" data-a="plview|' + v[0] + '">' + v[1] + '</button>'; }).join('') + '</span><span class="sp"></span>' + (gone ? btn('Put away (' + gone + ')', 'open|plgone') : '') + aiBtn('open', '', 'Ask the assistant') + btn('New piece', 'open|plnew', 'primary') + '</div>' +
      (PL.view === 'play' ? plPlay() : plNext() + (PL.view === 'board' ? plBoard() : PL.view === 'list' ? plList() : plCalendar()));
  } });
  D.plnew = function () {
    var v = ctForm('plnew');
    return head('New piece', '', '') + '<form class="f" data-form="plnew" data-ctkeep>' + lab('What is it?', '<input class="field" name="title" maxlength="300" value="' + esc(v('title', '')) + '">') + lab('Pillar', '<select class="field" name="pillar">' + opt('', 'Not decided') + ctPillars().map(function (p) { return opt(p.id, p.name, v('pillar', '') === p.id); }).join('') + '</select>') +
      lab('Kind of post', '<select class="field" name="format">' + ctOpts(CT_FORMATS, v('format', 'reel')) + '</select>') + lab('Date, if you know it', '<input class="field" type="date" name="on" min="' + localDate() + '" value="' + esc(v('on', '')) + '">') + '<div class="acts"><button class="btn primary" type="submit">Add the piece</button></div></form>';
  };
  D.plgone = function () {
    return head('Put away', '', 'Out of the planner, but kept.') + (S.content_pieces.filter(function (p) { return p.status === 'archived'; }).map(function (p) { return '<div class="item"><div><b>' + esc(p.title) + '</b><span class="m">' + esc(PL_STAGE[p.stage][0]) + '</span></div>' + btn('Bring back', 'plback|' + p.id) + '</div>'; }).join('') || '<p class="dsub">Nothing here.</p>');
  };

  /* ---------------- one piece */
  function plBox(p) {
    var i = plInfo(p.id), posts = plPosts(p.id), h = '';
    if (p.stage === 'live') h = '<b>Live since ' + esc(plDay(p.live_on)) + '</b>';
    else if (p.stage === 'approved') h = '<b>Approved ' + esc(when(p.approved_at)) + '</b><p class="dsub" style="margin:2px 0 8px">Post it yourself, then tell me. Changing the words, the cover, the kind of post or the platforms takes the approval back.</p>';
    if (p.stage === 'live' || p.stage === 'approved') return '<div class="plbox ok">' + h + p.platforms.map(function (x) {
      var o = posts.find(function (q) { return q.platform === x; });
      return o ? '<div class="item"><div><b>' + CT_PLATFORM[x] + ': posted ' + esc(plDay(o.posted_on)) + '</b>' + (o.link ? '<a href="' + esc(o.link) + '" target="_blank" rel="noopener noreferrer">Open the post</a>' : '<span class="m">No link saved</span>') + '</div>' + btn('Undo', 'plundo|' + o.id) + '</div>'
        : '<form class="plpost" data-form="plpost|' + p.id + '~' + x + '"><b>' + CT_PLATFORM[x] + '</b><input class="field" type="date" name="on" max="' + localDate() + '" value="' + localDate() + '" aria-label="Day you posted it on ' + CT_PLATFORM[x] + '"><input class="field" name="link" inputmode="url" placeholder="Link to the post (optional)" aria-label="Link to the post on ' + CT_PLATFORM[x] + '"><button class="btn" type="submit">I posted it</button></form>';
    }).join('') + '</div>';
    var bad = i.claims.filter(function (c) { return c.kind === 'banned'; }), ask = i.claims.filter(function (c) { return c.kind === 'check'; });
    h = bad.map(function (c) { return '<p class="plbad"><b>“' + esc(c.phrase) + '”</b> ' + esc(c.why) + '</p>'; }).join('');
    if (i.needs.length) return '<div class="plbox"><b>Before you can approve it</b><p style="margin:3px 0">It still needs ' + esc(i.needs.join(', ')) + '.</p>' + h + '</div>';
    return '<form class="plbox f" data-form="plapprove|' + p.id + '"><b>Ready for your approval</b>' + (ask.length ? '<label class="ck"><input type="checkbox" name="words"><span>I checked ' + ask.map(function (c) { return '“' + esc(c.phrase) + '”'; }).join(', ') + ' against our approved facts</span></label>' : '') +
      '<label class="ck"><input type="checkbox" name="people"><span>Everyone on camera agreed to this, and the sound may be used</span></label><div><button class="btn primary" type="submit">Approve this version</button></div></form>';
  }
  D.ctpiece = function (id) {
    var p = by('content_pieces', id); if (!p) return head('Piece', '', 'Not found.');
    var live = p.stage === 'live', dis = live ? ' disabled' : '', idea = p.idea_id && by('content_ideas', p.idea_id), it = p.item_id && item(p.item_id), st = p.item_id && stockRow(p.item_id), prods = S.items.filter(function (x) { return x.type === 'product' && (x.status === 'active' || x.id === p.item_id); });
    var ta = function (k, label, rows, ph) { return lab(label, '<textarea class="field" data-plf="' + k + '" rows="' + rows + '" placeholder="' + esc(ph || '') + '"' + (k === 'notes' ? '' : dis) + '>' + esc(p[k] || '') + '</textarea>'); };
    return head('Piece', plPill(p) + (plInfo(id).late ? ' ' + pill('Late', 'bad') : ''), '') + '<div class="ctpop plpop" data-ctpiece="' + id + '"><div class="f">' + plCover(p, p.format) + (live ? '' : btn('Try covers and words in the playground', 'plplay|' + id) + aiBtn('tries', id)) +
      (idea ? '<p class="dsub" style="margin:0">Started as an idea. ' + '<button type="button" class="pllnk" data-a="plidea|' + idea.id + '">See the idea</button></p>' : '') + '</div><div class="f">' +
      lab('What is it?', '<input class="field cttitle" data-plf="title" maxlength="300" value="' + esc(p.title) + '"' + dis + '>') +
      '<div class="cttwo">' + lab('Goes out', '<input class="field" type="date" data-plf="goes_out_on"' + (live ? '' : ' min="' + localDate() + '"') + ' value="' + esc(p.goes_out_on || '') + '"' + dis + '>') + lab('At', '<input class="field" type="time" data-plf="goes_out_at" value="' + esc((p.goes_out_at || '').slice(0, 5)) + '"' + dis + '>') +
      lab('Stage', '<select class="field" data-plf="stage"' + (PL_WORK.indexOf(p.stage) < 0 && live ? ' disabled' : '') + '>' + PL_WORK.concat(PL_WORK.indexOf(p.stage) < 0 ? [p.stage] : []).map(function (s) { return opt(s, PL_STAGE[s][0], s === p.stage); }).join('') + '</select>') + lab('Kind of post', '<select class="field" data-plf="format"' + dis + '>' + ctOpts(CT_FORMATS, p.format) + '</select>') + '</div>' +
      '<div><span class="ctlab">Where it goes</span><div class="row">' + Object.keys(CT_PLATFORM).filter(function (x) { return p.platforms.indexOf(x) >= 0 || S.content_channels.some(function (c) { return c.platform === x && c.status === 'active'; }); }).map(function (x) { var on = p.platforms.indexOf(x) >= 0; return '<button type="button" class="cttag" aria-pressed="' + on + '"' + (on ? ' style="background:var(--indigo);color:#fff"' : '') + dis + ' data-a="plpf|' + id + '|' + x + '">' + CT_PLATFORM[x] + '</button>'; }).join('') + '</div></div>' +
      ta('hook', 'Hook: the first thing they hear or read', 2) + ta('caption', 'Caption', 4) + (live ? '' : '<div>' + aiBtn('write', id) + '</div>') + ta('notes', 'Notes: how to make it', 3) +
      '<div class="cttwo">' + lab('Pillar', '<select class="field" data-plf="pillar_id">' + opt('', 'Not decided', !p.pillar_id) + S.content_pillars.filter(function (x) { return x.status === 'active' || x.id === p.pillar_id; }).map(function (x) { return opt(x.id, x.name, x.id === p.pillar_id); }).join('') + '</select>') +
      lab('Product it pushes', '<select class="field" data-plf="item_id"' + dis + '>' + opt('', 'None', !p.item_id) + prods.map(function (x) { return opt(x.id, x.name, x.id === p.item_id); }).join('') + '</select>') + '</div>' +
      (it ? '<p style="margin:0">' + (st && Number(st.available) > 0 ? pill(qtyText(st.available, it.uom) + ' available', 'ok') : pill('None available to ship', 'bad')) + '</p>' : '') + plBox(p) +
      '<div class="acts">' + (live || plPosts(id).length ? '' : btn('Put away', 'plaway|' + id)) + '</div></div></div>';
  };
  async function plSave(id, up, quiet) {
    var p = by('content_pieces', id), was = p && Object.assign({}, p); if (!p) return false;
    Object.assign(p, up);
    var r = await write(sb.from('content_pieces').update(up).eq('id', id).select().single(), 'Planner', PL_AFTER);
    Object.assign(p, r || was); render();
    if (r && was.stage === 'approved' && r.stage === 'review') toast('That changed an approved piece, so it needs your approval again.'); else if (r && quiet) toast(quiet);
    return !!r;
  }
  async function plStage(id, s) {
    var p = by('content_pieces', id); if (!p || p.stage === s) return;
    if (PL_WORK.indexOf(s) < 0) { A.open('ctpiece:' + id); return toast(s === 'live' ? 'Say where you posted it, and it goes live.' : 'Check it here, then approve it.'); }
    var r = await write(sb.rpc('set_piece_stage', { p_piece: id, p_stage: s }), 'Planner', PL_AFTER); if (r) Object.assign(p, r); render();
  }
  function plDate(id, d) {
    var p = by('content_pieces', id); if (!p || (p.goes_out_on || '') === d) return;
    if (d && d < localDate()) return toast('That day has passed.', true);
    plSave(id, { goes_out_on: d || null }, d ? 'Moved to ' + plDay(d) + '.' : 'Taken off the calendar.');
  }
  document.addEventListener('change', function (e) {
    var t = e.target; if (!t || !t.hasAttribute) return;
    if (t.hasAttribute('data-plf')) {
      var w = t.closest('[data-ctpiece]'), id = w && w.getAttribute('data-ctpiece'), k = t.getAttribute('data-plf'); if (!id) return;
      if (t.tagName === 'SELECT') t.blur();
      saving = saving.then(function () {
        var p = by('content_pieces', id), v = t.value.trim() || null, up = {}; if (!p) return;
        if (k === 'stage') return plStage(id, v);
        if (k === 'title' && !v) { t.value = p.title; return toast('A piece needs a name.', true); }
        if (k === 'goes_out_on' && v && v < localDate()) { t.value = p.goes_out_on || ''; return toast('That day has passed.', true); }
        if ((k === 'goes_out_at' ? (p[k] || '').slice(0, 5) || null : p[k] == null ? null : p[k]) === v) return;
        up[k] = v; return plSave(id, up);
      }).catch(function () {});
    }
    if (t.hasAttribute('data-plv')) {
      var box = t.closest('[data-version]'), vid = box && box.getAttribute('data-version'); if (!vid) return; if (t.tagName === 'SELECT') t.blur();
      saving = saving.then(function () { var up = {}; up[t.getAttribute('data-plv')] = t.value.trim() || null; return plVer(vid, up); }).catch(function () {});
    }
    if (t.hasAttribute('data-plpics')) { var fs = Array.prototype.slice.call(t.files || []), ver = t.getAttribute('data-plpics'); t.value = ''; t.blur(); plAddPic(fs, ver); }
    if (t.hasAttribute('data-plpiece')) { PL.play = t.value; t.blur(); render(); }
  });

  /* ---------------- the playground */
  var plVers = function (id) { return S.piece_versions.filter(function (v) { return v.piece_id === id; }).sort(function (a, b) { return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1; }); };
  function plPlay() {
    var l = plAll().filter(function (p) { return p.stage !== 'live' && !plPosts(p.id).length; }), p = l.find(function (x) { return x.id === PL.play; }) || l[0];
    if (!p) return '<div class="empty" style="background:#fff;border-radius:12px">Nothing to play with yet. Add a piece first, then try covers and words for it here.</div>';
    PL.play = p.id; var vs = plVers(p.id), pics = plPics(p.id);
    return '<div class="plpick row"><label class="row"><b>Trying things out for</b><select class="field" data-plpiece>' + l.map(function (x) { return opt(x.id, x.title, x === p); }).join('') + '</select></label>' + btn('Open the piece', 'open|ctpiece:' + p.id) + '<span class="muted">Nothing here touches the piece until you use one.</span></div>' +
      (vs.length ? '<div class="plplay" id="ctboard">' + vs.map(function (v, n) {
        return '<section class="plver" data-version="' + v.id + '" aria-label="Version ' + (n + 1) + '"><div class="ph0">' + plCover(v, p.format) + '</div><div class="f">' + lab('Words on the cover', '<input class="field" data-plv="cover_words" maxlength="120" value="' + esc(v.cover_words || '') + '">') +
          '<div class="cttwo">' + lab('Words sit', '<select class="field" data-plv="cover_words_at">' + [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']].map(function (o) { return opt(o[0], o[1], o[0] === v.cover_words_at); }).join('') + '</select>') + lab('Words are', '<select class="field" data-plv="cover_ink">' + opt('light', 'White', v.cover_ink === 'light') + opt('dark', 'Dark', v.cover_ink === 'dark') + '</select>') + '</div>' +
          '<div><span class="ctlab">Colour</span><div class="plsw">' + PL_COLOURS.map(function (c) { return '<button type="button" style="background:' + c[0] + '" aria-label="' + c[1] + '" aria-pressed="' + (c[0] === v.cover_colour) + '" data-a="plcol|' + v.id + '|' + c[0] + '"></button>'; }).join('') + '</div></div>' +
          '<div><span class="ctlab">Picture</span><div class="plsw pics">' + '<button type="button" class="no" aria-pressed="' + !v.cover_picture_id + '" data-a="plpic|' + v.id + '|">None</button>' + pics.map(function (x) { var u = picUrl(x.thumb_path, 'content-media'); return '<button type="button" aria-label="Use this picture" aria-pressed="' + (x.id === v.cover_picture_id) + '" data-a="plpic|' + v.id + '|' + x.id + '">' + (u ? '<img src="' + esc(u) + '" alt="">' : '') + '</button>'; }).join('') + '<label class="btn sm ctfile">Add<input type="file" accept="image/*" data-plpics="' + v.id + '" aria-label="Add our own picture"></label></div></div>' +
          lab('Hook', '<textarea class="field" data-plv="hook" rows="2">' + esc(v.hook || '') + '</textarea>') + lab('Caption', '<textarea class="field" data-plv="caption" rows="3">' + esc(v.caption || '') + '</textarea>') +
          '<div class="row">' + btn('Use this one', 'pluse|' + v.id, 'primary') + btn('Throw away', 'plvdel|' + v.id) + '</div></div></section>';
      }).join('') + (vs.length < 6 ? '<div class="pladd">' + btn('+ Another version', 'plvadd|' + p.id) + '</div>' : '') + '</div>' + (PL.busy ? '<p class="muted">Keeping the picture…</p>' : '')
        : '<div class="empty" style="background:#fff;border-radius:12px;text-align:center;padding:34px"><p style="margin:0 0 10px">No versions yet for “' + esc(p.title) + '”.</p>' + btn('Start with three versions', 'plvstart|' + p.id, 'primary') + '</div>');
  }
  async function plVer(id, up) {
    var v = by('piece_versions', id); if (!v) return; var was = Object.assign({}, v); Object.assign(v, up); render();
    if (!await write(sb.from('piece_versions').update(up).eq('id', id), 'Playground', ['piece_versions'])) { Object.assign(v, was); render(); }
  }
  document.addEventListener('input', function (e) { var t = e.target; if (t.getAttribute && t.getAttribute('data-plv') === 'cover_words') { var w = t.closest('[data-version]').querySelector('.ww'); if (w) w.textContent = t.value; } });
  async function plKeepPic(pieceId, blob) {
    var f = await ctStore(pieceId, blob); if (f.error) return f; var id = newId();
    var r = await sb.from('piece_pictures').insert({ id: id, piece_id: pieceId, file_path: f.paths[0], thumb_path: f.paths[1], size_bytes: f.size, width: f.w, height: f.h }).select().single().setHeader('x-cause', 'Planner');
    if (r.error) { await sb.storage.from('content-media').remove(f.paths); return { error: r.error.message }; }
    S.piece_pictures.push(r.data); queue(['piece_pictures']); return { id: id };
  }
  // An idea's own pictures go with its piece, the first as the cover. Somebody else's never do. Says how many were lost.
  async function plBring(i, id) {
    if (i.inspiration) return 0; var pics = ctPics(i.id).slice(0, 4), first = null, lost = 0;
    for (var k = 0; k < pics.length; k++) { var f = await sb.storage.from('content-media').download(pics[k].file_path), x = f.error ? f : await plKeepPic(id, f.data); if (x.error) lost++; else first = first || x.id; }
    if (first) await plSave(id, { cover_picture_id: first }); return lost;
  }
  async function plAddPic(files, verId) {
    var v = by('piece_versions', verId), f = files.filter(function (x) { return /^image\//.test(x.type) || /\.(heic|heif)$/i.test(x.name || ''); })[0]; if (!v) return; if (!f) return toast('Choose a picture.', true);
    PL.busy = 1; render(); var r = await plKeepPic(v.piece_id, f); PL.busy = 0; if (r.error) { render(); return toast(r.error, true); }
    await plVer(verId, { cover_picture_id: r.id });
  }

  /* ---------------- dragging: onto a day, or onto a stage */
  document.addEventListener('dragstart', function (e) {
    var d = e.target.closest && e.target.closest('[data-pldrag]'); if (!d) return;
    ui.dragging = 'piece|' + d.getAttribute('data-pldrag'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', d.querySelector('b').textContent || 'piece');
    setTimeout(function () { d.classList.add('ctdragging'); }, 0);
  });
  var plZone = function (e) { return ui.page === 'planner' && /^piece\|/.test(ui.dragging || '') && e.target.closest ? e.target.closest('[data-plday],[data-plstage]') : null; };
  document.addEventListener('dragover', function (e) { var z = plZone(e); if (!z) return; e.preventDefault(); ctUnmark(); z.classList.add('ctover'); });
  document.addEventListener('drop', function (e) {
    var z = plZone(e); if (!z) return; e.preventDefault(); var id = ui.dragging.split('|')[1]; ctDragEnd();
    if (z.hasAttribute('data-plstage')) plStage(id, z.getAttribute('data-plstage')); else plDate(id, z.getAttribute('data-plday')); catchUp();
  });
  document.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('plchip')) { e.preventDefault(); e.target.click(); } });

  function homeContentCard() {
    var to = plAdd(localDate(), 7), l = plAll().filter(function (p) { return p.stage !== 'live' && p.goes_out_on && p.goes_out_on <= to; }); if (!l.length) return '';
    return card('Content going out', 'This week, and anything late', '<ul class="feed">' + l.slice(0, 6).map(function (p) { var i = plInfo(p.id); return '<li><time>' + esc(plDay(p.goes_out_on)) + '</time><span>' + esc(p.title) + '<small>' + esc(p.stage === 'approved' ? 'Ready to post' : i.needs.length ? 'Needs ' + i.needs.join(', ') : 'Needs your approval') + '</small></span><span>' + (i.late ? pill('Late', 'bad') + ' ' : '') + btn('Open', 'plhome|' + p.id) + '</span></li>'; }).join('') + '</ul>', { half: 1 });
  }

  Object.assign(A, {
    plview: function (v) { PL.view = v; try { localStorage.setItem(KEY + 'plview', v); } catch (e) { /* storage blocked */ } render(); },
    plmonth: function (n) { if (n === '0') PL.month = localDate().slice(0, 7); else { var d = new Date(PL.month + '-01T12:00:00'); d.setMonth(d.getMonth() + Number(n)); PL.month = d.getFullYear() + '-' + pad2(d.getMonth() + 1); } render(); },
    plhome: function (id) { A.go('planner'); A.open('ctpiece:' + id); },
    plidea: function (id) { A.go('ideas'); A.open('ctidea:' + id); },
    plplay: function (id) { PL.play = id; A.close(); A.plview('play'); },
    plpf: async function (id, x) { var p = by('content_pieces', id); if (!p) return; var l = p.platforms.slice(), k = l.indexOf(x); if (k < 0) l.push(x); else l.splice(k, 1); await plSave(id, { platforms: l }); },
    plaway: async function (id) { if (await plSave(id, { status: 'archived' })) { A.close(); toast('Put away. Find it under “Put away”.'); } },
    plback: async function (id) { if (await plSave(id, { status: 'active' }, 'Back in the planner.')) A.close(); },
    plundo: async function (id) {
      var o = by('content_posts', id), p = o && by('content_pieces', o.piece_id); if (!o || !confirm('Undo this? It only changes the record here. The post itself stays on ' + CT_PLATFORM[o.platform] + '.')) return;
      var r = await write(sb.rpc('undo_piece_post', { p_post: id }), 'Planner', PL_AFTER); if (r) { o.status = 'archived'; Object.assign(p, r); render(); toast('Undone.'); }
    },
    plcol: function (id, c) { return plVer(id, { cover_colour: c }); },
    plpic: function (id, pic) { return plVer(id, { cover_picture_id: pic || null }); },
    plvstart: async function (id) {
      var p = by('content_pieces', id); if (!p) return; var w = p.cover_words || (p.hook || p.title).slice(0, 60);
      var base = function (o) { return Object.assign({ id: newId(), piece_id: id, hook: p.hook, caption: p.caption, cover_words: w, cover_words_at: p.cover_words_at, cover_ink: p.cover_ink, cover_colour: p.cover_colour, cover_picture_id: p.cover_picture_id }, o); };
      for (var o of [{}, { cover_colour: '#FFDC32', cover_ink: 'dark', cover_words_at: 'middle', cover_picture_id: null }, { cover_colour: '#FF5500', cover_ink: 'dark', cover_words_at: 'bottom', cover_picture_id: null }]) if (!await write(sb.from('piece_versions').insert(base(o)), 'Playground', ['piece_versions'])) return;
    },
    plvadd: async function (id) { var l = plVers(id), v = l[l.length - 1]; if (!v || l.length >= 6) return; var n = { id: newId(), piece_id: id, hook: v.hook, caption: v.caption }; PL_COVER.forEach(function (k) { n[k] = v[k]; }); await write(sb.from('piece_versions').insert(n), 'Playground', ['piece_versions']); },
    plvdel: async function (id) { if (await write(sb.from('piece_versions').delete().eq('id', id), 'Playground', ['piece_versions'])) { S.piece_versions = S.piece_versions.filter(function (v) { return v.id !== id; }); render(); } },
    pluse: async function (id) {
      var v = by('piece_versions', id), up = {}; if (!v) return; PL_COVER.concat('hook', 'caption').forEach(function (k) { up[k] = v[k]; });
      if (await plSave(v.piece_id, up, 'That version is on the piece now.')) A.open('ctpiece:' + v.piece_id);
    },
    // An idea becomes a piece.
    plsend: async function (ideaId) {
      var i = by('content_ideas', ideaId); if (!i) return; var ch = ctLive('content_channels')[0], id = newId();
      var r = await write(sb.from('content_pieces').insert({ id: id, title: i.title, idea_id: i.id, pillar_id: i.pillar_id, format: i.format || null, platforms: ch ? [ch.platform] : [], notes: [i.our_version, i.notes].filter(Boolean).join('\n\n').slice(0, 8000) || null }).select().single(), 'Planner', PL_AFTER); if (!r) return;
      S.content_pieces.push(r); A.go('planner'); A.open('ctpiece:' + id); toast('In the planner, without a date.');
      var lost = await plBring(i, id); if (lost) toast(lost + (lost === 1 ? ' picture' : ' pictures') + ' couldn’t come along. Add them in the playground.', true);
    }
  });
  Object.assign(SUBMIT, {
    plnew: async function (el) {
      var t = val(el, 'title'), on = val(el, 'on') || null, ch = ctLive('content_channels')[0], id = newId(); if (!t) return toast('Say what it is.', true); if (on && on < localDate()) return toast('That day has passed.', true);
      var r = await write(sb.from('content_pieces').insert({ id: id, title: t, pillar_id: val(el, 'pillar') || null, format: val(el, 'format') || null, goes_out_on: on, platforms: ch ? [ch.platform] : [] }).select().single(), 'Planner', PL_AFTER); if (!r) return;
      CT.form = null; S.content_pieces.push(r); if (on) PL.month = on.slice(0, 7); A.open('ctpiece:' + id);
    },
    plapprove: async function (el, id) {
      var p = by('content_pieces', id), w = el.querySelector('[name=words]'); if (!p) return;
      if (w && !w.checked) return toast('Check the wording first, then tick the box.', true); if (!val(el, 'people')) return toast('Confirm the people and the sound first.', true);
      var r = await write(sb.rpc('approve_piece', { p_piece: id, p_seen: p.updated_at, p_wording_ok: !!(w && w.checked), p_people_ok: true }), 'Planner', PL_AFTER); if (r) { Object.assign(p, r); toast('Approved. It’s ready to post.'); }
    },
    plpost: async function (el, k) {
      var a = k.split('~'), p = by('content_pieces', a[0]), link = val(el, 'link'); if (!p) return; if (link && !/^https?:\/\//i.test(link)) return toast('A link starts with https://', true);
      var r = await write(sb.rpc('record_piece_post', { p_piece: a[0], p_platform: a[1], p_on: val(el, 'on') || null, p_link: link || null }), 'Planner', PL_AFTER); if (!r) return;
      Object.assign(p, r); await load('content_posts'); toast(r.stage === 'live' ? 'It’s live.' : 'Saved. ' + CT_PLATFORM[a[1]] + ' is done.');
    }
  });

  A.openCode = function (text) {
    var k = codeTarget(text);
    if (/^pack:/.test(ui.drawer || '') && pkDraft && k && k.indexOf('lot:') === 0) { pkTake(k.slice(4)); return; }
    if (ui.page === 'startcount' && k && k.indexOf('location:') === 0) { ui.drawer = 'opening:' + k.slice(9); return render(); }
    openCodeBase(text);
  };

  /* ---------------------------------------------------------------- render */
  function renderTop() {
    var t = $('#top'); if (!t) return;
    var p = PAGES.find(function (x) { return x.id === ui.page; }) || PAGES[0];
    var live = { live: '<span class="chip live">● Live</span>', connecting: '<span class="chip">Connecting…</span>', offline: '<span class="chip off">Offline · changes will catch up</span>' }[ui.live];
    t.innerHTML = '<button type="button" class="btn" id="menu" data-a="menu">Menu</button><span id="crumb">' + esc(p.name) + '</span>' + (window.PowcheeScan && PowcheeScan.available() ? '<button type="button" class="btn primary" id="scanbtn" data-a="scan">Scan</button>' : '') + '<span class="chip">Phase 5 · Orders</span>' + live + outboxChips() + '<span class="sp"></span>' + (/local|Mac/i.test(C.label || '') ? '<span class="chip off">' + esc(C.label) + '</span>' : '') +
      (window.PowcheeAssistant && PowcheeAssistant.available ? '<button type="button" class="btn" id="aibtn" data-a="assistant" title="Assistant (⌘J)" aria-pressed="' + document.body.classList.contains('ai-open') + '">✦ Assistant</button>' : '');
  }
  function render() {
    if (!ui.user) return renderSignIn();
    if (!ui.role) return renderSetup();
    if ((ui.pointer || ui.dragging) && $('#app')) { ui.deferred = true; return; }
    ui.deferred = false;
    if (!$('#app')) root.innerHTML = '<div id="app"><aside id="nav" aria-label="Modules"></aside><main><div id="top"></div><div id="page"></div></main></div>';
    var p = PAGES.find(function (x) { return x.id === ui.page; }) || PAGES[0], main = $('main'), y = main.scrollTop, bx = ($('#ctboard') || {}).scrollLeft || 0;
    var nc = needsCheck().length;
    // A count beside a menu item: what is waiting there.
    var badge = { home: nc, runs: openRuns().length, quality: heldLots().length, documents: docAlerts().length + S.lots_missing_coa.length, purchasing: S.what_to_buy.length, orders: openOrders().length, packing: boxesToShip().length, connections: shNeeds().length, bills: S.bills.filter(function (b) { return b.status === 'draft' || billLate(b); }).length, pos: S.purchase_orders.filter(function (o) { return o.status === 'draft' || poLate(o); }).length };
    var navBtn = function (x) { return '<button type="button" class="nav" data-a="go|' + x.id + '"' + (x.id === p.id ? ' aria-current="page"' : '') + '><i></i>' + esc(x.name) + (badge[x.id] ? '<b class="n">' + badge[x.id] + '</b>' : '') + '</button>'; };
    var grpOf = function (x) { return x.id === 'home' ? 'top' : x.id === 'history' ? 'end' : (x.grp || 'Catalog'); };
    $('#nav').innerHTML = '<div class="brand"><img src="icon.png" alt=""><div><b>POWCHEE OS</b><span>Operations</span></div></div>' +
      PAGES.filter(function (x) { return grpOf(x) === 'top'; }).map(navBtn).join('') +
      ['Orders', 'Stock', 'Production', 'Quality', 'Purchasing', 'Finance', 'Content', 'Marketing', 'Catalog'].map(function (g) { return '<div class="grp">' + g + '</div>' + PAGES.filter(function (x) { return grpOf(x) === g; }).map(navBtn).join(''); }).join('') +
      PAGES.filter(function (x) { return grpOf(x) === 'end'; }).map(navBtn).join('') +
      (LATER.length ? '<div class="grp">Coming in later phases</div>' : '') + LATER.map(function (l) { return '<button type="button" class="nav" disabled><i></i>' + l[0] + '<small>Phase ' + l[1] + '</small></button>'; }).join('') +
      '<div class="who">' + esc(ui.user.email) + ' · Owner<br><button type="button" data-a="signout">Sign out</button></div>';
    renderTop();
    // Keep what you're typing: don't redraw a drawer form while one of its boxes has focus.
    var active = document.activeElement, typing = active && /INPUT|SELECT|TEXTAREA/.test(active.tagName);
    var inDrawer = typing && $('#drawer').contains(active) && ui.drawn === ui.drawer, inPage = typing && $('#page').contains(active);
    if (inDrawer || inPage) ui.deferred = true;
    if (!inPage) $('#page').innerHTML = !ui.loaded ? '<p class="muted">Loading…</p>' : '<div class="eyebrow">' + esc(p.eyebrow) + '</div><h1>' + esc(p.title) + '</h1><p class="sub">' + esc(p.sub) + '</p>' + p.view();
    if (!inDrawer) {
      var dk = ui.drawer ? ui.drawer.split(':') : null, body = '';
      if (dk && D[dk[0]] && ui.loaded) body = D[dk[0]](dk.slice(1).join(':'));
      var dy = $('#drawer').scrollTop, same = ui.drawn === ui.drawer; ui.drawn = ui.drawer;
      $('#drawer').innerHTML = body; document.body.classList.toggle('open', !!body); document.body.classList.toggle('pop', !!body && /^ct(idea|piece)$/.test(dk[0])); $('#drawer').scrollTop = same ? dy : 0;
    }
    main.scrollTop = y; if (bx && $('#ctboard')) $('#ctboard').scrollLeft = bx;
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
  document.addEventListener('change', function (e) { if (e.target.dataset && (e.target.dataset.price || e.target.dataset.line)) inline(e.target); });
  document.addEventListener('input', function (e) { if (e.target.dataset && e.target.dataset.upper) { var s = e.target.selectionStart; e.target.value = e.target.value.toUpperCase(); e.target.setSelectionRange(s, s); } });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && ui.drawer) A.close();
    if (e.key === 'Enter' && e.target.dataset && (e.target.dataset.price || e.target.dataset.line)) { e.preventDefault(); e.target.blur(); }
    if (e.key === 'Enter' && e.target.matches && e.target.matches('tr[data-a]')) e.target.click();
  });
  // A redraw that was held back (you were typing, or a mouse button was down) runs once that ends.
  // Redrawing mid-click would replace the button under the pointer and lose the click.
  function catchUp() { if (ui.deferred && !ui.pointer && !ui.dragging) { var a = document.activeElement; if (!(a && /INPUT|SELECT|TEXTAREA/.test(a.tagName))) render(); } }
  document.addEventListener('pointerdown', function () { ui.pointer = true; }, true);
  document.addEventListener('pointerup', function () { ui.pointer = false; setTimeout(catchUp, 0); }, true);
  document.addEventListener('pointercancel', function () { ui.pointer = false; setTimeout(catchUp, 0); }, true);
  document.addEventListener('focusout', function () { setTimeout(catchUp, 0); });
  window.addEventListener('hashchange', function () { var h = location.hash.slice(1).split('?')[0]; if (h && h !== ui.page && PAGES.some(function (p) { return p.id === h; })) A.go(h); else if (h === ui.page) render(); });

  /* ---------------------------------------------------------------- start */
  async function start() {
    var r; try { r = await sb.rpc('my_role'); } catch (e) { r = { error: e }; }
    // With no signal, use the role this device saw last, and the data it saw last.
    if (r.error && isNetwork(r.error)) ui.role = localStorage.getItem(KEY + 'role');
    else { ui.role = r.data || null; if (ui.role) localStorage.setItem(KEY + 'role', ui.role); else localStorage.removeItem(KEY + 'role'); }
    if (!ui.role) return render();
    loadCache();
    refreshDymo();
    ui.page = location.hash.slice(1).split('?')[0] || ui.page;
    render();
    subscribe();
    refreshAll(2000);
    sendOutbox();
  }
  sb.auth.onAuthStateChange(function (event, session) {
    var was = ui.user && ui.user.id;
    ui.user = session ? session.user : null;
    if (session) sb.realtime.setAuth(session.access_token);
    if (!ui.user) { ui.role = null; clearTimeout(opening); clearTimeout(timer); pending = {}; if (channel) { sb.removeChannel(channel); channel = null; } root.innerHTML = ''; render(); return; }
    if (was !== ui.user.id) { root.innerHTML = ''; setTimeout(start, 0); }
  });
  window.POWCHEE = { S: S, ui: ui, A: A, sb: sb, render: render, queue: queue, toast: toast, bringPictures: plBring };
})();
