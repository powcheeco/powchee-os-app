/* POWCHEE OS — label designs and DYMO printing.
 *
 * Labels are drawn on a canvas at 300 dpi, so the preview on screen and the printed label
 * are the same picture:
 *   small  4 × 2.31 in  (DYMO 30256, the LabelWriter Wireless)  bin and lot labels
 *   large  6 × 4 in     (4 × 6 in shipping label, the LabelWriter 4XL)  master-case labels
 *
 * Printing goes through DYMO's own print service on the Mac (DYMO Connect, port 41951),
 * which prints straight to the chosen printer with no dialog. If that service can't be
 * reached (a phone, or a Mac without DYMO Connect), PowcheeLabels.dymo() says so and the
 * app falls back to the print list or the browser's print dialog.
 *
 *   PowcheeLabels.draw(kind, data) -> canvas          kind: 'bin' | 'lot' | 'case'
 *   PowcheeLabels.size(kind) -> 'small' | 'large'
 *   PowcheeLabels.dymo() -> Promise of {ok, printers: [{name, model, connected}]}
 *   PowcheeLabels.print(printerName, kind, canvas, copies) -> Promise (rejects with a message)
 *   PowcheeLabels.dialog([canvas...], kind)           print through the browser's dialog
 */
(function () {
  'use strict';
  var DPI = 300;
  var SIZES = { small: { w: 4.0, h: 2.31, paper: '30256 Shipping' }, large: { w: 6.0, h: 4.0, paper: '1744907 4 in x 6 in' } };
  var KIND_SIZE = { bin: 'small', lot: 'small', case: 'large' };
  var FONT = '-apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif';

  function size(kind) { return KIND_SIZE[kind] || 'small'; }

  function qr(ctx, text, x, y, px) {
    var m = window.PowcheeQR.matrix(text), n = m.length, quiet = 2, cell = Math.floor(px / (n + quiet * 2));
    var s = cell * (n + quiet * 2);
    ctx.fillStyle = '#fff'; ctx.fillRect(x, y, s, s);
    ctx.fillStyle = '#000';
    m.forEach(function (row, r) { row.forEach(function (on, c) { if (on) ctx.fillRect(x + (c + quiet) * cell, y + (r + quiet) * cell, cell, cell); }); });
    return s;
  }
  // Draw text that fits a width: shrink down to a minimum size, then wrap onto up to `lines` lines.
  function text(ctx, str, x, y, maxW, sizePx, opts) {
    opts = opts || {};
    var weight = opts.bold ? '700 ' : '500 ', family = opts.mono ? 'ui-monospace, Menlo, monospace' : FONT, min = opts.min || sizePx * 0.6, lines = opts.lines || 1;
    var s = sizePx;
    ctx.font = weight + s + 'px ' + family;
    while (s > min && ctx.measureText(str).width > maxW * lines) { s -= 2; ctx.font = weight + s + 'px ' + family; }
    var words = String(str).split(' '), out = [], cur = '';
    words.forEach(function (w) { var t = cur ? cur + ' ' + w : w; if (ctx.measureText(t).width > maxW && cur) { out.push(cur); cur = w; } else cur = t; });
    out.push(cur);
    if (out.length > lines) { out = out.slice(0, lines); out[lines - 1] = out[lines - 1].replace(/\s*\S*$/, '') + '…'; }
    ctx.fillStyle = '#000'; ctx.textBaseline = 'top';
    out.forEach(function (l, i) { ctx.fillText(l, x, y + i * s * 1.12); });
    return y + out.length * s * 1.12;
  }

  function draw(kind, d) {
    var sz = SIZES[size(kind)], c = document.createElement('canvas');
    c.width = Math.round(sz.w * DPI); c.height = Math.round(sz.h * DPI);
    var x = c.getContext('2d'), W = c.width, H = c.height, pad = Math.round(0.12 * DPI);
    x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
    if (kind === 'case') {
      var q = qr(x, d.code, W - pad - 900, pad, 900);
      var tw = W - q - pad * 3, y = pad;
      y = text(x, d.name, pad, y, tw, 130, { bold: true, lines: 2 }) + 20;
      y = text(x, d.caseText || '', pad, y, tw, 80) + 40;
      if (d.lot) y = text(x, 'LOT ' + d.lot, pad, y, tw, 110, { bold: true, mono: true }) + 10;
      if (d.expires) y = text(x, 'EXP ' + d.expires, pad, y, tw, 110, { bold: true }) + 10;
      text(x, d.itemCode || '', pad, H - pad - 70, tw, 64, { mono: true });
      text(x, 'POWCHEE', W - pad - 900, H - pad - 70, 900, 64, { bold: true });
      return c;
    }
    var qs = qr(x, d.code, pad, Math.round((H - (H - pad * 2)) / 2), H - pad * 2);
    var tx = pad + qs + pad, tw2 = W - tx - pad, ty = pad + 10;
    if (kind === 'bin') {
      ty = text(x, d.code, tx, ty, tw2, 120, { bold: true, mono: true }) + 18;
      ty = text(x, d.name || '', tx, ty, tw2, 64, { lines: 2 });
      text(x, d.place || '', tx, H - pad - 52, tw2, 46);
    } else {
      ty = text(x, d.name || '', tx, ty, tw2, 62, { bold: true, lines: 2 }) + 6;
      ty = text(x, d.itemCode || '', tx, ty, tw2, 44, { mono: true }) + 22;
      ty = text(x, 'LOT ' + d.code, tx, ty, tw2, 70, { bold: true, mono: true }) + 10;
      text(x, d.expires ? 'EXP ' + d.expires : 'NO EXPIRY', tx, ty, tw2, 66, { bold: true });
    }
    return c;
  }

  /* ---------------- DYMO print service */
  var bases = location.protocol === 'https:' ? ['https://127.0.0.1:41951', 'http://127.0.0.1:41951'] : ['http://127.0.0.1:41951', 'https://127.0.0.1:41951'];
  var base = null, checked = null;
  function get(path, b) { return fetch(b + '/DYMO/DLS/Printing/' + path, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('DYMO ' + r.status); return r.text(); }); }
  function dymo() {
    if (checked) return checked;
    checked = (async function () {
      for (var i = 0; i < bases.length; i++) {
        try {
          var ok = await get('StatusConnected', bases[i]);
          if (!/true/i.test(ok)) continue;
          base = bases[i];
          var xml = await get('GetPrinters', base);
          var doc = new DOMParser().parseFromString(xml, 'text/xml');
          var printers = Array.prototype.map.call(doc.getElementsByTagName('LabelWriterPrinter'), function (p) {
            var t = function (n) { var e = p.getElementsByTagName(n)[0]; return e ? e.textContent : ''; };
            return { name: t('Name'), model: t('ModelName'), connected: /true/i.test(t('IsConnected')) };
          });
          return { ok: true, printers: printers };
        } catch (e) { /* try the next address */ }
      }
      return { ok: false, printers: [] };
    })();
    return checked;
  }
  function refresh() { checked = null; return dymo(); }

  function labelXml(kind, canvas) {
    var sz = SIZES[size(kind)], tw = Math.round(sz.w * 1440), th = Math.round(sz.h * 1440);
    var png = canvas.toDataURL('image/png').split(',')[1];
    return '<?xml version="1.0" encoding="utf-8"?>' +
      '<DieCutLabel Version="8.0" Units="twips"><PaperOrientation>Landscape</PaperOrientation><Id>Shipping</Id>' +
      '<PaperName>' + sz.paper + '</PaperName><DrawCommands><RoundRectangle X="0" Y="0" Width="' + th + '" Height="' + tw + '" Rx="180" Ry="180" /></DrawCommands>' +
      '<ObjectInfo><ImageObject><Name>LABEL</Name><ForeColor Alpha="255" Red="0" Green="0" Blue="0" /><BackColor Alpha="0" Red="255" Green="255" Blue="255" />' +
      '<LinkedObjectName></LinkedObjectName><Rotation>Rotation0</Rotation><IsMirrored>False</IsMirrored><IsVariable>False</IsVariable>' +
      '<Image>' + png + '</Image><ScaleMode>Uniform</ScaleMode><BorderWidth>0</BorderWidth><BorderColor Alpha="255" Red="0" Green="0" Blue="0" />' +
      '<HorizontalAlignment>Center</HorizontalAlignment><VerticalAlignment>Center</VerticalAlignment></ImageObject>' +
      '<Bounds X="150" Y="100" Width="' + (tw - 300) + '" Height="' + (th - 200) + '" /></ObjectInfo></DieCutLabel>';
  }
  function post(path, fields) {
    var body = Object.keys(fields).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(fields[k]); }).join('&');
    return fetch(base + '/DYMO/DLS/Printing/' + path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body })
      .then(function (r) { return r.text().then(function (t) { if (!r.ok) throw new Error(t || ('DYMO ' + r.status)); return t; }); });
  }
  async function print(printerName, kind, canvas, copies) {
    var st = await dymo();
    if (!st.ok) throw new Error('The DYMO print service isn’t running on this computer.');
    var p = st.printers.find(function (x) { return x.name === printerName; });
    if (!p) throw new Error('Printer “' + printerName + '” not found.');
    if (!p.connected) throw new Error(printerName + ' isn’t connected. Turn it on (or wake it) and try again.');
    return post('PrintLabel', { printerName: printerName, printParamsXml: '<LabelWriterPrintParams><Copies>' + (copies || 1) + '</Copies></LabelWriterPrintParams>', labelXml: labelXml(kind, canvas), labelSetXml: '' });
  }
  function render(kind, canvas) { return dymo().then(function (st) { if (!st.ok) throw new Error('no service'); return post('RenderLabel', { labelXml: labelXml(kind, canvas), renderParamsXml: '', printerName: '' }); }); }

  /* ---------------- browser print dialog (fallback) */
  function dialog(canvases, kind) {
    var sz = SIZES[size(kind)], w = window.open('', '_blank');
    if (!w) return false;
    w.document.write('<!doctype html><title>Labels</title><style>@page{size:' + sz.w + 'in ' + sz.h + 'in;margin:0}body{margin:0}img{display:block;width:' + sz.w + 'in;height:' + sz.h + 'in;page-break-after:always}</style>' +
      canvases.map(function (c) { return '<img src="' + c.toDataURL('image/png') + '">'; }).join('') + '<script>onload=function(){print()}<\/script>');
    w.document.close();
    return true;
  }

  window.PowcheeLabels = { draw: draw, size: size, dymo: dymo, refresh: refresh, print: print, render: render, dialog: dialog, SIZES: SIZES };
})();
