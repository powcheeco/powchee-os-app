// POWCHEE OS — scanning labels: the camera, and a handheld scanner (see listen() below).
//
// Opens the camera full-screen, looks for a QR code a few times a second with the
// jsQR library, and hands back the text it reads.
//
//   PowcheeScan.available()            true when this browser can use the camera
//   PowcheeScan.open({ accept })       -> Promise of the code read, or null if cancelled
//       accept(text) -> true/false     optional: say whether a code is one of ours;
//                                      other codes show "not a POWCHEE label" and
//                                      scanning continues
//
// The camera only runs while this screen is open, and nothing is recorded or sent
// anywhere: each frame is checked on the device and thrown away.

(function () {
  'use strict';

  var FONT = "'Host Grotesk', -apple-system, BlinkMacSystemFont, sans-serif";
  var SCAN_EVERY_MS = 120;   // how often a frame is checked
  var MAX_SIDE = 720;        // frames are shrunk to this before checking, for speed

  function el(tag, style, text) {
    var e = document.createElement(tag);
    if (style) e.style.cssText = style;
    if (text) e.textContent = text;
    return e;
  }

  function available() {
    return !!(window.jsQR && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  function open(options) {
    options = options || {};
    return new Promise(function (resolve) {
      var stream = null, timer = null, finished = false, lastRejected = '', rejectTimer = null;

      var wrap = el('div', 'position:fixed;inset:0;z-index:950;background:#0D0D0D;display:flex;flex-direction:column');
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-label', 'Scan a label');
      var video = el('video', 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover');
      video.setAttribute('playsinline', '');
      video.muted = true;
      video.autoplay = true;
      var frame = el('div', 'position:absolute;left:50%;top:44%;width:min(64vw,300px);aspect-ratio:1;transform:translate(-50%,-50%);border:3px solid #FF5500;border-radius:24px;box-shadow:0 0 0 100vmax rgba(13,13,13,.45)');
      var hint = el('div', 'position:absolute;left:0;right:0;top:calc(44% + min(32vw,150px) + 22px);text-align:center;font:600 16px ' + FONT + ';color:#fff;padding:0 24px', 'Point at a bin or lot label');
      hint.setAttribute('role', 'status');
      var cancel = el('button', 'position:absolute;left:20px;right:20px;bottom:calc(24px + env(safe-area-inset-bottom));height:52px;border:0;border-radius:12px;background:#fff;color:#0D0D0D;font:600 16px ' + FONT + ';cursor:pointer', 'Cancel');
      [video, frame, hint, cancel].forEach(function (n) { wrap.appendChild(n); });
      document.body.appendChild(wrap);

      var canvas = document.createElement('canvas');
      var ctx = canvas.getContext('2d', { willReadFrequently: true });

      function finish(value) {
        if (finished) return;
        finished = true;
        clearInterval(timer);
        clearTimeout(rejectTimer);
        if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
        wrap.remove();
        resolve(value);
      }
      cancel.addEventListener('click', function () { finish(null); });

      function fail(message) {
        frame.style.display = 'none';
        video.style.display = 'none';
        hint.style.top = '38%';
        hint.style.font = '500 16px/1.45 ' + FONT;
        hint.textContent = message;
        cancel.textContent = 'Close';
      }

      function check() {
        if (finished || video.readyState < 2 || !video.videoWidth) return;
        var scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
        var w = Math.round(video.videoWidth * scale), h = Math.round(video.videoHeight * scale);
        canvas.width = w;
        canvas.height = h;
        ctx.drawImage(video, 0, 0, w, h);
        var found = window.jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
        if (!found || !found.data) return;
        var text = String(found.data).trim();
        if (!options.accept || options.accept(text)) {
          if (navigator.vibrate) navigator.vibrate(40);
          finish(text);
        } else if (text !== lastRejected) {
          lastRejected = text;
          hint.textContent = "That isn't a POWCHEE label";
          clearTimeout(rejectTimer);
          rejectTimer = setTimeout(function () { hint.textContent = 'Point at a bin or lot label'; lastRejected = ''; }, 1800);
        }
      }

      if (!available()) {
        fail("This device or browser can't use the camera for scanning.");
        return;
      }
      navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      }).then(function (s) {
        if (finished) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
        stream = s;
        video.srcObject = s;
        var playing = video.play();
        if (playing && playing.catch) playing.catch(function () {});
        timer = setInterval(check, SCAN_EVERY_MS);
      }).catch(function (e) {
        var name = e && e.name;
        fail(name === 'NotAllowedError' || name === 'SecurityError'
          ? 'POWCHEE OS is not allowed to use the camera. On the iPhone, open Settings, then Apps, then Safari, then Camera, and choose Allow. Then try again.'
          : name === 'NotFoundError' || name === 'OverconstrainedError'
            ? 'No camera was found on this device.'
            : "The camera couldn't start. Close this and try again.");
      });
    });
  }

  /* ---------------- handheld scanner
   * A handheld scanner (Bluetooth, 2.4G or USB) is a keyboard to the browser: it types the
   * code very fast and then presses Enter. listen() watches every key press on the page and
   * tells a scan from a person typing by speed alone.
   *
   *   PowcheeScan.listen({ onScan })
   *       onScan(text, info) where info is
   *         { chars, ms, enter, field }   field: { el, before } when the text went into a box
   *
   * Two rules protect whoever is holding the scanner:
   *   1. The Enter that ends a scan never reaches the page. A scan can't submit a form.
   *   2. Nothing here changes a box or opens anything; onScan decides.
   */
  var GAP_MS = 120;     // a longer pause than this between keys ends a burst
  var PER_KEY_MS = 60;  // a burst is a scan when its keys average this or faster
  var MIN_CHARS = 4;

  function editable(n) {
    if (!n || n === document.body) return false;
    if (n.isContentEditable) return true;
    var t = n.tagName;
    if (t === 'TEXTAREA') return true;
    if (t !== 'INPUT') return false;
    return !/^(button|submit|reset|checkbox|radio|file|range|color|image)$/i.test(n.type || 'text');
  }

  function listen(options) {
    var keys = [], field = null, idle = null;
    function reset() { keys = []; field = null; clearTimeout(idle); }
    function span() { return keys.length ? keys[keys.length - 1].t - keys[0].t : 0; }
    function isScan() { return keys.length >= MIN_CHARS && span() / (keys.length - 1) <= PER_KEY_MS; }
    function fire(enter) {
      var info = { chars: keys.length, ms: Math.round(span()), enter: enter, field: field };
      var text = keys.map(function (k) { return k.k; }).join('');
      reset();
      try { options.onScan(text.trim(), info); } catch (e) { if (window.console) console.error(e); }
    }
    document.addEventListener('keydown', function (e) {
      if (e.ctrlKey || e.metaKey || e.altKey) { reset(); return; }
      var k = e.key, now = e.timeStamp || Date.now();
      if (k === 'Shift' || k === 'CapsLock') return;
      if (k === 'Enter' || k === 'Tab') {
        if (isScan() && now - keys[keys.length - 1].t <= GAP_MS) {
          e.preventDefault();
          e.stopPropagation();
          fire(true);
        } else reset();
        return;
      }
      if (!k || k.length !== 1) { reset(); return; }
      if (keys.length && now - keys[keys.length - 1].t > GAP_MS) reset();
      if (!keys.length) {
        var a = document.activeElement;
        field = editable(a) ? { el: a, before: a.isContentEditable ? null : a.value } : null;
      }
      keys.push({ k: k, t: now });
      clearTimeout(idle);
      // A scanner set to send no Enter: the burst just stops. Only acted on outside a box,
      // where there is nothing a person could have been typing into.
      idle = setTimeout(function () { if (isScan() && !field) fire(false); else reset(); }, GAP_MS + 40);
    }, true);
  }

  window.PowcheeScan = { available: available, open: open, listen: listen };
})();
