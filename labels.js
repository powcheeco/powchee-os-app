/* POWCHEE OS — label designs and printing.
 *
 * A label is drawn on a canvas, so the preview on screen and the printed label are the
 * same picture. There are two kinds of label stock:
 *
 *   'thermal'  a roll label printer with its own app (the Phomemo printers), 203 dpi
 *                square  2 × 2 in     bin, lot and item stickers
 *                large   4 × 6 in     master-case labels (drawn 6 wide, turned for the roll)
 *   'dymo'     the DYMO LabelWriters on a Mac, 300 dpi
 *                small   4 × 2.31 in  (DYMO 30256)  bin, lot and item labels
 *                large   6 × 4 in     (DYMO 1744907, the 4XL)  master-case labels
 *
 * Thermal labels leave POWCHEE OS as pictures: share() hands them to the device's share
 * sheet (an iPad or phone), or saves them as files where there is no share sheet. A browser
 * cannot talk to a Bluetooth printer itself, so the printer's own app does the printing.
 *
 * DYMO printing goes through DYMO's own print service on the Mac (DYMO Connect, port
 * 41951), which prints straight to the chosen printer with no dialog.
 *
 *   PowcheeLabels.draw(kind, data, stock) -> canvas     kind: 'bin' | 'lot' | 'item' | 'case'
 *   PowcheeLabels.out(kind, data, stock) -> canvas      the picture to print (thermal: black and white, turned for the roll)
 *   PowcheeLabels.size(kind, stock) -> 'square' | 'small' | 'large'
 *   PowcheeLabels.sizeText(kind, stock) -> '2 × 2 in'
 *   PowcheeLabels.share([canvas...], [name...], title) -> Promise of 'shared' | 'saved' | 'cancelled'
 *   PowcheeLabels.dymo() -> Promise of {ok, printers: [{name, model, connected}]}
 *   PowcheeLabels.print(printerName, kind, canvas, copies) -> Promise (rejects with a message)
 *   PowcheeLabels.dialog([canvas...], kind, stock)      print through the browser's dialog
 */
(function () {
  'use strict';
  var UNIT = 300;   // every layout below is written in 300-per-inch units and scaled to the stock's dpi
  var STOCK_DPI = { dymo: 300, thermal: 203 };
  var SIZES = { square: { w: 2.0, h: 2.0 }, small: { w: 4.0, h: 2.31, paper: '30256 Shipping' }, large: { w: 6.0, h: 4.0, paper: '1744907 4 in x 6 in' } };
  var KIND_SIZE = { bin: 'small', lot: 'small', item: 'small', machine: 'small', plate: 'small', case: 'large' };
  var KIND_WORD = { item: 'ITEM', machine: 'MACHINE', plate: 'PLATE' };
  var FONT = '-apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif';

  function size(kind, stock) { var s = KIND_SIZE[kind] || 'small'; return stock === 'thermal' && s === 'small' ? 'square' : s; }
  function sizeText(kind, stock) { return { square: '2 × 2 in', small: '2.3 × 4 in', large: '4 × 6 in' }[size(kind, stock)]; }

  // The QR code is drawn on whole printer dots, whatever the scale, so its edges stay sharp.
  function qr(ctx, text, x, y, px) {
    var m = window.PowcheeQR.matrix(text), n = m.length, quiet = 2, k = ctx.getTransform().a || 1;
    var cell = Math.max(1, Math.floor(px * k / (n + quiet * 2))), s = cell * (n + quiet * 2);
    var dx = Math.round(x * k), dy = Math.round(y * k);
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fff'; ctx.fillRect(dx, dy, s, s);
    ctx.fillStyle = '#000';
    m.forEach(function (row, r) { row.forEach(function (on, c) { if (on) ctx.fillRect(dx + (c + quiet) * cell, dy + (r + quiet) * cell, cell, cell); }); });
    ctx.restore();
    return s / k;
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

  function draw(kind, d, stock) {
    var sz = SIZES[size(kind, stock)], dpi = STOCK_DPI[stock] || UNIT, c = document.createElement('canvas');
    c.width = Math.round(sz.w * dpi); c.height = Math.round(sz.h * dpi);
    var x = c.getContext('2d'), W = sz.w * UNIT, H = sz.h * UNIT, pad = Math.round(0.12 * UNIT);
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.scale(dpi / UNIT, dpi / UNIT);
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
    if (size(kind, stock) === 'square') return square(x, kind, d, W, H), c;
    var qs = qr(x, d.code, pad, Math.round((H - (H - pad * 2)) / 2), H - pad * 2);
    var tx = pad + qs + pad, tw2 = W - tx - pad, ty = pad + 10;
    if (kind === 'bin') {
      ty = text(x, d.code, tx, ty, tw2, 120, { bold: true, mono: true }) + 18;
      ty = text(x, d.name || '', tx, ty, tw2, 64, { lines: 2 });
      text(x, d.place || '', tx, H - pad - 52, tw2, 46);
    } else if (kind !== 'lot') {
      ty = text(x, d.code, tx, ty, tw2, 96, { bold: true, mono: true }) + 18;
      ty = text(x, d.name || '', tx, ty, tw2, 62, { lines: 3 });
      text(x, d.sub || '', tx, H - pad - 52, tw2, 46);
    } else {
      ty = text(x, d.name || '', tx, ty, tw2, 62, { bold: true, lines: 2 }) + 6;
      ty = text(x, d.itemCode || '', tx, ty, tw2, 44, { mono: true }) + 22;
      ty = text(x, 'LOT ' + d.code, tx, ty, tw2, 70, { bold: true, mono: true }) + 10;
      text(x, d.expires ? 'EXP ' + d.expires : 'NO EXPIRY', tx, ty, tw2, 66, { bold: true });
    }
    return c;
  }

  // The 2 × 2 sticker: the code to scan top left, the facts that matter beside it, and the
  // code in letters with what it is underneath, so a person can read what a scanner reads.
  function square(x, kind, d, W, H) {
    var pad = 24, qs = qr(x, d.code, pad, pad, 312);
    var rx = pad + qs + 18, rw = W - rx - pad, ry = pad + 4;
    if (kind === 'lot') {
      ry = text(x, 'LOT', rx, ry, rw, 40, { bold: true }) + 14;
      ry = text(x, d.expires ? 'EXP' : 'NO', rx, ry, rw, 34) + 2;
      text(x, d.expires || 'EXPIRY', rx, ry, rw, 46, { bold: true, min: 26 });
    } else if (kind === 'bin') {
      ry = text(x, 'BIN', rx, ry, rw, 40, { bold: true }) + 14;
      text(x, d.place || '', rx, ry, rw, 38, { lines: 4, min: 26 });
    } else {
      ry = text(x, KIND_WORD[kind] || 'ITEM', rx, ry, rw, 40, { bold: true, min: 28 }) + 14;
      text(x, d.sub || '', rx, ry, rw, 38, { lines: 4, min: 26 });
    }
    var y = pad + qs + 10, w = W - pad * 2;
    y = text(x, d.code, pad, y, w, 76, { bold: true, mono: true, min: 34 }) + 4;
    text(x, d.name || '', pad, y, w, 40, { lines: 2, min: 30 });
    if (kind === 'lot' && d.itemCode) text(x, d.itemCode, pad, H - pad - 38, w, 34, { mono: true, min: 22 });
  }

  // The picture that goes to the printer. A thermal printer has only black and white dots, so
  // grey edges are settled here; and a 4 × 6 roll feeds the short side first, so the wide
  // case label is turned a quarter turn.
  function out(kind, d, stock) {
    var c = draw(kind, d, stock);
    if (stock !== 'thermal') return c;
    var ctx = c.getContext('2d'), img = ctx.getImageData(0, 0, c.width, c.height), p = img.data;
    for (var i = 0; i < p.length; i += 4) { var v = (p[i] * 299 + p[i + 1] * 587 + p[i + 2] * 114) / 1000 < 150 ? 0 : 255; p[i] = p[i + 1] = p[i + 2] = v; p[i + 3] = 255; }
    ctx.putImageData(img, 0, 0);
    if (size(kind, stock) !== 'large') return c;
    var r = document.createElement('canvas'); r.width = c.height; r.height = c.width;
    var rc = r.getContext('2d'); rc.translate(r.width, 0); rc.rotate(Math.PI / 2); rc.drawImage(c, 0, 0);
    return r;
  }

  /* ---------------- sharing a label picture (thermal printers) */
  function file(canvas, name) {
    var b64 = canvas.toDataURL('image/png').split(',')[1], bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], String(name || 'label').replace(/[^A-Za-z0-9._-]+/g, '-') + '.png', { type: 'image/png' });
  }
  function save(files) {
    files.forEach(function (f) {
      var a = document.createElement('a'), url = URL.createObjectURL(f);
      a.href = url; a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    });
    return 'saved';
  }
  // Made without waiting for anything, so the share sheet opens on the same tap.
  function share(canvases, names, title) {
    var files = canvases.map(function (c, i) { return file(c, (names && names[i]) || ('label-' + (i + 1))); });
    if (navigator.canShare && navigator.share && navigator.canShare({ files: files })) {
      return navigator.share({ files: files, title: title || 'POWCHEE label' }).then(function () { return 'shared'; }, function (e) {
        return e && e.name === 'AbortError' ? 'cancelled' : save(files);
      });
    }
    return Promise.resolve(save(files));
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
  function dialog(canvases, kind, stock) {
    var sz = SIZES[size(kind, stock)], turned = stock === 'thermal' && size(kind, stock) === 'large';
    var pw = turned ? sz.h : sz.w, ph = turned ? sz.w : sz.h, w = window.open('', '_blank');
    if (!w) return false;
    w.document.write('<!doctype html><title>Labels</title><style>@page{size:' + pw + 'in ' + ph + 'in;margin:0}body{margin:0}img{display:block;width:' + pw + 'in;height:' + ph + 'in;page-break-after:always}</style>' +
      canvases.map(function (c) { return '<img src="' + c.toDataURL('image/png') + '">'; }).join('') + '<script>onload=function(){print()}<\/script>');
    w.document.close();
    return true;
  }

  window.PowcheeLabels = { draw: draw, out: out, size: size, sizeText: sizeText, share: share, dymo: dymo, refresh: refresh, print: print, render: render, dialog: dialog, SIZES: SIZES };
})();
