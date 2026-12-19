/* GOD DID EXPRESS : tickets en image (commande, devis, facture, reçu), prêts à envoyer sur WhatsApp. */
(function () {
  var W = 1080, PAD = 56, PAPER = '#F4EFE9', INK = '#17130F', MUT = '#6F6A63', OR = '#EF7433', DARK = '#0E0D0C', LINE = '#CFC7BC';
  var FD = '"Big Shoulders Display","Arial Narrow",Impact,sans-serif';
  var FB = '"Bricolage Grotesque","Instrument Sans",system-ui,-apple-system,"Segoe UI",sans-serif';
  function wrap(ctx, text, maxW) {
    var words = String(text == null ? '' : text).split(/\s+/), lines = [], cur = '';
    words.forEach(function (w) { var t = cur ? cur + ' ' + w : w; if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t; });
    if (cur) lines.push(cur);
    return lines.length ? lines : [''];
  }
  function hash(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function fonts() {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    return Promise.all([document.fonts.load('800 80px "Big Shoulders Display"'), document.fonts.load('400 40px "Bricolage Grotesque"'), document.fonts.load('700 40px "Bricolage Grotesque"')]).catch(function () {});
  }
  function usd(n) { return (Math.round(n * 100) / 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + ' $'; }
  function set(ctx, w, s, f, c) { ctx.font = w + ' ' + s + 'px ' + f; ctx.fillStyle = c; }
  /* o : { titre, ref, rows:[[label,valeur]], lignes:[{t,q,p}], totaux:[[label,valeur,fort]], stamp:['REÇU','GDE'], note, pied } */
  function build(ctx, o, draw) {
    var y = 0, i, stampB = 250 + 330;
    if (draw) { ctx.fillStyle = PAPER; ctx.fillRect(0, 0, W, ctx.canvas.height); }
    // en-tête
    set(ctx, 800, 104, FD, INK); ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    var titre = String(o.titre || '').toUpperCase(), tw = ctx.measureText(titre).width;
    set(ctx, 700, 46, FB, INK); var rw = ctx.measureText(o.ref || '').width + 56, avail = W - PAD * 2 - rw - 20;
    set(ctx, 800, 104, FD, INK);
    var size = 104; while (ctx.measureText(titre).width > avail && size > 40) { size -= 4; set(ctx, 800, size, FD, INK); }
    if (draw) { ctx.fillText(titre, PAD, PAD + 84); }
    if (o.ref && draw) { ctx.fillStyle = OR; rr(ctx, W - PAD - rw, PAD + 6, rw, 76, 10); ctx.fill(); set(ctx, 700, 46, FB, INK); ctx.textAlign = 'center'; ctx.fillText(o.ref, W - PAD - rw / 2, PAD + 60); ctx.textAlign = 'left'; }
    var dashY = 250;
    if (draw) {
      ctx.strokeStyle = INK; ctx.lineWidth = 5; ctx.setLineDash([26, 16]); ctx.beginPath(); ctx.moveTo(PAD * .4, dashY); ctx.lineTo(W - PAD * .4, dashY); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = DARK; ctx.beginPath(); ctx.arc(0, dashY, 32, 0, 7); ctx.fill(); ctx.beginPath(); ctx.arc(W, dashY, 32, 0, 7); ctx.fill();
    }
    y = dashY + 74;
    // lignes d'information
    var vx = PAD + 262;
    (o.rows || []).forEach(function (r) {
      var narrow = y < stampB && o.stamp, vw = W - vx - PAD - (narrow ? 300 : 0);
      set(ctx, 500, 46, FB, INK); var ls = wrap(ctx, r[1], vw);
      if (draw) { set(ctx, 400, 40, FB, MUT); ctx.fillText(r[0], PAD, y); set(ctx, 500, 46, FB, INK); ls.forEach(function (l, k) { ctx.fillText(l, vx, y + k * 58); }); }
      y += ls.length * 58 + 24;
    });
    // tableau d'articles
    if (o.lignes && o.lignes.length) {
      y += 6; if (o.stamp && y < stampB + 20) y = stampB + 20;
      if (draw) { set(ctx, 400, 34, FB, MUT); ctx.fillText('Article', PAD, y); ctx.textAlign = 'right'; ctx.fillText('Qté', W - PAD - 420, y); ctx.fillText('Prix', W - PAD - 220, y); ctx.fillText('Total', W - PAD, y); ctx.textAlign = 'left'; ctx.strokeStyle = LINE; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(PAD, y + 18); ctx.lineTo(W - PAD, y + 18); ctx.stroke(); }
      y += 70;
      o.lignes.forEach(function (l) {
        var ind = l._im ? 130 : 0; set(ctx, 500, 44, FB, INK); var ls = wrap(ctx, l.t, W - PAD * 2 - 520 - ind);
        if (draw) { set(ctx, 500, 44, FB, INK); if (l._im) { var s0 = Math.max(l._im.width, l._im.height) ? 104 / Math.min(l._im.width, l._im.height) : 1, iw = l._im.width * s0, ih = l._im.height * s0; ctx.save(); rr(ctx, PAD, y - 38, 104, 104, 10); ctx.clip(); ctx.drawImage(l._im, PAD + (104 - iw) / 2, y - 38 + (104 - ih) / 2, iw, ih); ctx.restore(); } ls.forEach(function (t, k) { ctx.fillText(t, PAD + ind, y + k * 54); }); ctx.textAlign = 'right'; ctx.fillText(String(l.q), W - PAD - 420, y); ctx.fillText(usd(l.p), W - PAD - 220, y); set(ctx, 700, 44, FB, INK); ctx.fillText(usd(l.q * l.p), W - PAD, y); ctx.textAlign = 'left'; }
        y += Math.max(ls.length * 54 + 22, l._im ? 130 : 0);
      });
      if (draw) { ctx.strokeStyle = LINE; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(PAD, y - 8); ctx.lineTo(W - PAD, y - 8); ctx.stroke(); }
      y += 30;
    }
    // totaux
    (o.totaux || []).forEach(function (t) {
      if (t[2]) {
        if (draw) { ctx.fillStyle = OR; rr(ctx, PAD, y - 54, W - PAD * 2, 92, 10); ctx.fill(); set(ctx, 700, 40, FB, INK); ctx.fillText(t[0], PAD + 28, y + 6); set(ctx, 800, 62, FD, INK); ctx.textAlign = 'right'; ctx.fillText(t[1], W - PAD - 28, y + 12); ctx.textAlign = 'left'; }
        y += 120;
      } else {
        if (draw) { set(ctx, 400, 40, FB, MUT); ctx.fillText(t[0], PAD, y); set(ctx, 700, 44, FB, INK); ctx.textAlign = 'right'; ctx.fillText(t[1], W - PAD, y); ctx.textAlign = 'left'; }
        y += 66;
      }
    });
    y += 14;
    // code-barres
    var bh = 130;
    if (draw) {
      var s = hash((o.ref || '') + (o.titre || '')) || 7, x = PAD; ctx.fillStyle = INK;
      while (x < W - PAD) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; var bw = 3 + (s >>> 28) % 4 * 2, gp = 3 + (s >>> 24) % 4 * 2; if (x + bw > W - PAD) bw = W - PAD - x; ctx.fillRect(x, y, bw, bh); x += bw + gp; }
    }
    y += bh + 44;
    // note
    if (o.note) { set(ctx, 400, 38, FB, MUT); var ns = wrap(ctx, o.note, W - PAD * 2); if (draw) ns.forEach(function (l, k) { ctx.fillText(l, PAD, y + k * 52); }); y += ns.length * 52 + 16; }
    // pied
    set(ctx, 700, 34, FB, INK); var pied = o.pied || ('GOD DID EXPRESS · WhatsApp ' + (window.GDETicket && GDETicket.tel || '+243 983 129 294') + ' · Super Lemba, Kinshasa');
    var ps = wrap(ctx, pied, W - PAD * 2); if (draw) ps.forEach(function (l, k) { ctx.fillText(l, PAD, y + k * 46); }); y += ps.length * 46;
    y += 30; if (draw) { set(ctx, 800, 46, FD, INK); ctx.fillText('goddidexpress.com', PAD, y + 62); set(ctx, 500, 28, FB, MUT); ctx.fillText('Scanne pour commander', PAD, y + 106); qrSite(ctx, W - PAD - 150, y + 6, 150); } y += 170;
    // tampon
    if (draw && o.stamp) {
      var cx = W - PAD - 150, cy = dashY + 190;
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(-12 * Math.PI / 180); ctx.globalAlpha = .93; ctx.strokeStyle = OR; ctx.fillStyle = OR;
      ctx.lineWidth = 9; ctx.beginPath(); ctx.arc(0, 0, 138, 0, 7); ctx.stroke(); ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(0, 0, 118, 0, 7); ctx.stroke();
      ctx.textAlign = 'center'; var st = o.stamp, fs = st.length > 1 ? 66 : 80; set(ctx, 800, fs, FD, OR); while (fs > 30 && Math.max.apply(null, st.map(function (t) { return ctx.measureText(t).width; })) > 190) { fs -= 4; set(ctx, 800, fs, FD, OR); }
      st.forEach(function (t, k) { ctx.fillText(t, 0, (k - (st.length - 1) / 2) * (fs * .98) + fs * .34); });
      ctx.restore();
    }
    return Math.ceil(y + PAD);
  }
  /* QR code du site : petit carré blanc avec le code, pour que tout ticket mène au site */
  function qrSite(ctx, x, y, qs, url) {
    var M = window.GDEQR ? GDEQR.make(url || 'https://goddidexpress.com/') : null; if (!M) return;
    ctx.fillStyle = '#fff'; rr(ctx, x - 8, y - 8, qs + 16, qs + 16, 10); ctx.fill();
    var n = M.length, cell = Math.floor(qs / n), ox = x + (qs - cell * n) / 2, oy = y + (qs - cell * n) / 2; ctx.fillStyle = '#0E0D0C';
    for (var yy = 0; yy < n; yy++) for (var xx = 0; xx < n; xx++) if (M[yy][xx]) ctx.fillRect(ox + xx * cell, oy + yy * cell, cell, cell);
  }
  function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
  function draw(o) {
    return Promise.all([fonts()].concat((o.lignes || []).map(function (l) { return chargerImg(l.img).then(function (im) { l._im = im; }); }))).then(function () {
      var m = document.createElement('canvas'); m.width = W; m.height = 10;
      var H = Math.max(900, build(m.getContext('2d'), o, false));
      var c = document.createElement('canvas'); c.width = W; c.height = H;
      var ctx = c.getContext('2d'); build(ctx, o, true);
      // les encoches latérales sont en fait des trous : on les redessine au-dessus
      return c;
    });
  }
  var LOGO = new Image(); LOGO.src = 'logo-web.png';
  function marque(ctx, x, y, repli) {
    if (!(LOGO.complete && LOGO.naturalWidth)) { repli(); return; }
    var h = 74, w = Math.round(h * LOGO.naturalWidth / LOGO.naturalHeight), px = 14, py = 8, top = y - 54;
    ctx.save(); ctx.fillStyle = '#fff'; ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x - px, top - py, w + 2 * px, h + 2 * py, 16); else ctx.rect(x - px, top - py, w + 2 * px, h + 2 * py); ctx.fill(); ctx.drawImage(LOGO, x, top, w, h); ctx.restore();
  }
  function blob(c) { return new Promise(function (res) { c.toBlob(function (b) { res(b); }, 'image/png'); }); }
  /* Photo « position du colis » : globe, produit, kilomètres parcourus et restants */
  var ETP = ['Demande reçue', 'Devis envoyé', 'Acompte reçu', 'Acheté chez le fournisseur', 'En transit', 'Arrivé à Kinshasa', 'Livré'];
  var ETPX = ['Demande reçue', 'Devis envoyé', 'Acompte reçu', 'Colis reçu chez nous', 'En transit', 'Arrivé à Kinshasa', 'Livré'];
  function kmf(n) { return Math.round(n).toLocaleString('fr-FR').replace(/[  ]/g, ' '); }
  function position(o) {
    return fonts().then(function () {
      var Wp = 1080, Hp = 1800, c = document.createElement('canvas'); c.width = Wp; c.height = Hp; var ctx = c.getContext('2d');
      var cran = Math.max(0, Math.min(7, Math.round(o.cran || 0))), mode = o.mode === 'bateau' ? 'bateau' : 'avion';
      var orig = o.orig || 'Chine', tot = (window.holoKm && holoKm(orig, mode)) || (window.HOLO_KM && HOLO_KM[mode]) || 11000, pr = (window.HOLO_PR && HOLO_PR[cran]) || 0, fait = tot * pr, reste = tot - fait, livre = cran >= 6;
      ctx.fillStyle = '#05080f'; ctx.fillRect(0, 0, Wp, Hp);
      if (window.holoPhoto) { try { ctx.drawImage(holoPhoto({ w: 1080, h: 860, cran: cran, mode: mode, orig: orig }), 0, 0); } catch (e) {} }
      var g = ctx.createLinearGradient(0, 640, 0, 880); g.addColorStop(0, 'rgba(5,8,15,0)'); g.addColorStop(1, '#05080f'); ctx.fillStyle = g; ctx.fillRect(0, 640, Wp, 240);
      var P2 = 56; ctx.textBaseline = 'alphabetic';
      function tx(s, x, y, size, col, w, al, f, ls) { ctx.font = w + ' ' + size + 'px ' + (f || FB); ctx.fillStyle = col; ctx.textAlign = al || 'left'; try { ctx.letterSpacing = (ls || 0) + 'px'; } catch (e) {} ctx.fillText(s, x, y); try { ctx.letterSpacing = '0px'; } catch (e) {} }
      marque(ctx, P2, 84, function () { tx('GOD DID EXPRESS', P2, 84, 30, '#fff', 700, 'left', FB, 5); });
      ctx.strokeStyle = 'rgba(255,255,255,.45)'; ctx.lineWidth = 2; rr(ctx, Wp - P2 - 330, 48, 330, 50, 6); ctx.stroke(); tx('POSITION DU COLIS', Wp - P2 - 165, 82, 22, 'rgba(255,255,255,.9)', 700, 'center', FB, 4);
      tx((o.ref ? 'COLIS ' + o.ref : 'COLIS') + (o.nom ? ' · ' + String(o.nom).toUpperCase() : ''), P2, 910, 28, '#FF7A1A', 700, 'left', FB, 4);
      var nom = String(o.produit || 'Ton colis').toUpperCase(), size = 100; ctx.font = '800 ' + size + 'px ' + FD;
      while (ctx.measureText(nom).width > Wp - P2 * 2 && size > 64) { size -= 4; ctx.font = '800 ' + size + 'px ' + FD; }
      var ls = wrap(ctx, nom, Wp - P2 * 2).slice(0, 2); ls.forEach(function (l, i) { tx(l, P2, 1000 + i * (size * .92), size, '#fff', 800, 'left', FD, 1); });
      var yy = 1000 + (ls.length - 1) * size * .92 + 52;
      tx(orig + '  →  Kinshasa  ·  par ' + mode, P2, yy, 34, 'rgba(255,255,255,.72)', 500, 'left', FB, 0);
      yy += 96; var cols = [['PARCOURUS', kmf(Math.round(fait / 10) * 10), 'km'], ['RESTANTS', livre ? '0' : kmf(Math.round(reste / 10) * 10), 'km'], ['PROGRESSION', String(Math.round(pr * 100)), '%']], cw = (Wp - P2 * 2) / 3;
      cols.forEach(function (k, i) { var x = P2 + i * cw; tx(k[0], x, yy, 22, 'rgba(255,255,255,.55)', 700, 'left', FB, 4); tx(k[1], x, yy + 82, 86, i === 1 ? '#FF7A1A' : '#fff', 800, 'left', FD, 0); ctx.font = '800 86px ' + FD; var w = ctx.measureText(k[1]).width; tx(k[2], x + w + 10, yy + 82, 34, 'rgba(255,255,255,.7)', 600, 'left', FB, 0); });
      var by = yy + 138, bw = Wp - P2 * 2; ctx.fillStyle = 'rgba(255,255,255,.14)'; rr(ctx, P2, by, bw, 14, 7); ctx.fill();
      var fg = ctx.createLinearGradient(P2, 0, P2 + bw, 0); fg.addColorStop(0, '#FF7A1A'); fg.addColorStop(1, livre ? '#3CDC82' : '#FFC15A'); ctx.fillStyle = fg; ctx.shadowColor = '#FF7A1A'; ctx.shadowBlur = 24; rr(ctx, P2, by, Math.max(14, bw * pr), 14, 7); ctx.fill(); ctx.shadowBlur = 0;
      ctx.fillStyle = '#fff'; ctx.shadowColor = '#fff'; ctx.shadowBlur = 18; ctx.beginPath(); ctx.arc(P2 + Math.max(7, bw * pr), by + 7, 15, 0, 7); ctx.fill(); ctx.shadowBlur = 0;
      tx(orig.toUpperCase(), P2, by + 58, 22, 'rgba(255,255,255,.6)', 700, 'left', FB, 4); tx('KINSHASA', Wp - P2, by + 58, 22, 'rgba(255,255,255,.6)', 700, 'right', FB, 4);
      var st = livre ? 'LIVRÉ' : ((o.typ === 'expedition' ? ETPX : ETP)[Math.min(6, cran)] || '').toUpperCase(), sy = by + 120; ctx.font = '800 44px ' + FD; var sw = ctx.measureText(st).width + 70;
      ctx.fillStyle = livre ? '#3CDC82' : '#FF7A1A'; rr(ctx, P2, sy - 50, sw, 76, 8); ctx.fill(); tx(st, P2 + 35, sy + 4, 44, '#0E0D0C', 800, 'left', FD, 2);
      tx('Étape ' + Math.min(7, cran + 1) + ' sur 7', P2 + sw + 28, sy + 2, 30, 'rgba(255,255,255,.7)', 500, 'left', FB, 0);
      if (o.arr && !livre) tx('Arrivée estimée à Kinshasa : ' + o.arr, P2, sy + 64, 30, '#fff', 600, 'left', FB, 0);
      qrSite(ctx, Wp - P2 - 150, Hp - 235, 150); tx('goddidexpress.com', P2, Hp - 150, 44, '#fff', 800, 'left', FD, 2); tx('Scanne pour commander', P2, Hp - 106, 26, 'rgba(255,255,255,.6)', 500, 'left', FB, 0);
      tx('GOD DID EXPRESS · goddidexpress.com · WhatsApp ' + (window.GDETicket && GDETicket.tel || '+243 983 129 294'), Wp / 2, Hp - 30, 24, 'rgba(255,255,255,.45)', 500, 'center', FB, 1);
      return c;
    });
  }
  /* Carte membre en image : prénom, numéro, code promo, avantages, prochain voyage */
  /* Avantages d'un client : ceux de son niveau (et des niveaux d'avant) d'abord, puis ceux de tous les membres */
  function avantagesNiveau(base, avlv, lv) {
    var out = []; for (var i = Math.min(3, lv); i >= 0; i--) ((avlv && avlv[i]) || []).forEach(function (x) { if (x && out.indexOf(x) < 0) out.push(x); });
    (base || []).forEach(function (x) { if (x && out.indexOf(x) < 0) out.push(x); });
    return out.slice(0, 10);
  }
  function carte(o) {
    return fonts().then(function () { var c = carteDessin(o, 1420); return c._need ? carteDessin(o, c._need) : c; });
  }
  function carteDessin(o, Hc0) {
      var Wc = 1080, Hc = Hc0, c = document.createElement('canvas'); c.width = Wc; c.height = Hc; var ctx = c.getContext('2d');
      var g = ctx.createLinearGradient(0, 0, Wc, Hc); g.addColorStop(0, '#F6B07A'); g.addColorStop(.5, '#EE7E36'); g.addColorStop(1, '#D9601F'); ctx.fillStyle = g; ctx.fillRect(0, 0, Wc, Hc);
      var sh = ctx.createRadialGradient(Wc * .8, 120, 20, Wc * .8, 120, 700); sh.addColorStop(0, 'rgba(255,240,220,.55)'); sh.addColorStop(1, 'rgba(255,240,220,0)'); ctx.fillStyle = sh; ctx.fillRect(0, 0, Wc, Hc);
      var P2 = 72, ink = '#140C06'; ctx.textBaseline = 'alphabetic';
      function tx(s, x, y, size, col, w, al, f, ls) { ctx.font = w + ' ' + size + 'px ' + (f || FB); ctx.fillStyle = col; ctx.textAlign = al || 'left'; try { ctx.letterSpacing = (ls || 0) + 'px'; } catch (e) {} ctx.fillText(s, x, y); try { ctx.letterSpacing = '0px'; } catch (e) {} }
      marque(ctx, P2, 120, function () { tx('GOD DID EXPRESS', P2, 120, 52, ink, 800, 'left', FD, 4); }); tx(o.niveau ? 'MEMBRE ' + String(o.niveau).toUpperCase() : 'MEMBRE', Wc - P2, 116, 28, 'rgba(20,12,6,.75)', 700, 'right', FB, 4);
      tx('PRÉNOM', P2, 250, 24, 'rgba(20,12,6,.65)', 700, 'left', FB, 4);
      var nom = String(o.nom || 'Client').toUpperCase(), size = 150; ctx.font = '800 ' + size + 'px ' + FD; while (ctx.measureText(nom).width > Wc - P2 * 2 && size > 60) { size -= 6; ctx.font = '800 ' + size + 'px ' + FD; }
      tx(nom, P2, 250 + size * .95, size, ink, 800, 'left', FD, 2);
      var y = 250 + size * .95 + 70;
      var cols = [['CARTE N°', o.numero || '—'], ['CODE PROMO', o.code || '—']];
      cols.forEach(function (k, i) { var x = P2 + i * ((Wc - P2 * 2) / 2); tx(k[0], x, y, 22, 'rgba(20,12,6,.65)', 700, 'left', FB, 4); tx(k[1], x, y + 58, 50, ink, 800, 'left', FD, 3); });
      y += 110; ctx.fillStyle = ink; rr(ctx, P2, y, Wc - P2 * 2, 150, 18); ctx.fill();
      tx('ACHATS', P2 + 36, y + 50, 22, 'rgba(255,255,255,.6)', 700, 'left', FB, 4); tx(String(o.achats || 0) + ' / 10', P2 + 36, y + 118, 70, '#fff', 800, 'left', FD, 0);
      tx('À 10 ACHATS : UN PRODUIT DE 20 $ OFFERT', Wc - P2 - 36, y + 90, 26, '#FFB070', 700, 'right', FB, 1);
      var bx = P2 + 36, bw = Wc - P2 * 2 - 72; ctx.fillStyle = 'rgba(255,255,255,.18)'; rr(ctx, bx, y + 128, bw, 8, 4); ctx.fill(); ctx.fillStyle = '#FF7A1A'; rr(ctx, bx, y + 128, Math.max(8, bw * Math.min(1, (o.achats || 0) / 10)), 8, 4); ctx.fill();
      y += 215; tx('TES AVANTAGES', P2, y, 24, 'rgba(20,12,6,.7)', 800, 'left', FB, 5); y += 18;
      (o.avantages || []).slice(0, 10).forEach(function (a) {
        var ls = wrap(ctx, a, Wc - P2 * 2 - 56); ctx.font = '600 33px ' + FB; ls = wrap(ctx, a, Wc - P2 * 2 - 56).slice(0, 2);
        ctx.fillStyle = ink; ctx.beginPath(); ctx.arc(P2 + 10, y + 36, 8, 0, 7); ctx.fill();
        ls.forEach(function (l, i) { tx(l, P2 + 40, y + 46 + i * 40, 33, ink, 600, 'left', FB, 0); }); y += 22 + ls.length * 40 + 12;
      });
      if (o.voyage) {
        var vy = Hc - 210; ctx.fillStyle = 'rgba(20,12,6,.9)'; rr(ctx, P2, vy, Wc - P2 * 2, 120, 18); ctx.fill();
        tx('PROCHAIN VOYAGE', P2 + 36, vy + 46, 22, '#FFB070', 700, 'left', FB, 4); var vs = 40; ctx.font = '800 ' + vs + 'px ' + FD; while (ctx.measureText(o.voyage).width + o.voyage.length > Wc - P2 * 2 - 76 && vs > 20) { vs -= 2; ctx.font = '800 ' + vs + 'px ' + FD; } tx(o.voyage, P2 + 36, vy + 92, vs, '#fff', 800, 'left', FD, 1);
      }
      tx('GOD DID EXPRESS · goddidexpress.com · WhatsApp ' + (window.GDETicket && GDETicket.tel || '+243 983 129 294'), Wc / 2, Hc - 40, 24, 'rgba(20,12,6,.7)', 600, 'center', FB, 1);
      if (!c._need && y > Hc - 250) c._need = Math.ceil(y + 250);
      return c;
  }
  /* Affiche promo : une image pour présenter un produit à un client */
  function chargerImg(src) { return new Promise(function (res) { if (!src) return res(null); var im = new Image(); im.onload = function () { res(im); }; im.onerror = function () { res(null); }; im.src = src; }); }
  function affiche(o) {
    return Promise.all([fonts(), chargerImg(o.photo)]).then(function (rs) {
      var im = rs[1], Wa = 1080, Ha = o.fmt === 'story' ? 1920 : 1500, c = document.createElement('canvas'); c.width = Wa; c.height = Ha; var ctx = c.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#0E0D0C'; ctx.fillRect(0, 0, Wa, Ha); var P2 = 48; ctx.textBaseline = 'alphabetic';
      function tx(s, x, y, size, col, w, al, f, ls) { ctx.font = w + ' ' + size + 'px ' + (f || FB); ctx.fillStyle = col; ctx.textAlign = al || 'left'; try { ctx.letterSpacing = (ls || 0) + 'px'; } catch (e) {} ctx.fillText(s, x, y); try { ctx.letterSpacing = '0px'; } catch (e) {} }
      /* 1) on mesure d'abord le texte : le produit prend toute la place qui reste */
      var nom = String(o.titre || 'Produit').toUpperCase(), size = 104; ctx.font = '800 ' + size + 'px ' + FD;
      var ls = wrap(ctx, nom, Wa - P2 * 2);
      while (ls.length > 2 && size > 60) { size -= 4; ctx.font = '800 ' + size + 'px ' + FD; ls = wrap(ctx, nom, Wa - P2 * 2); }
      ls = ls.slice(0, 2); var lh = size * .92;
      var sous = o.sous ? (ctx.font = '500 30px ' + FB, wrap(ctx, o.sous, Wa - P2 * 2)[0]) : '';
      var tg = o.tags || [], px = o.prix || [];
      var bas = 215, haut = 88;                         // bas : WhatsApp + QR ; haut : espace sous les pastilles de prix
      var htxt = 34 + ls.length * lh + (sous ? 46 : 0) + (tg.length ? 58 : 0) + (o.code ? 84 : 0);
      var ph = Math.round(Ha - bas - 18 - haut - htxt); ph = Math.max(ph, o.fmt === 'story' ? 1180 : 820); ph = Math.min(ph, Math.round(Ha * .74));
      /* 2) la photo : en entier si sa forme s'y prête, sinon fond flouté + produit entier */
      if (im) {
        var kc = Math.max(Wa / im.width, ph / im.height), kf = Math.min(Wa / im.width, ph / im.height);
        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, Wa, ph); ctx.clip();
        var kz = kf * .92, w2 = im.width * kz, h2 = im.height * kz;   // produit toujours en entier, avec de l'air autour
        {
          var sm = document.createElement('canvas'); sm.width = 36; sm.height = Math.max(8, Math.round(36 * ph / Wa)); var sx = sm.getContext('2d'); var kk = Math.max(sm.width / im.width, sm.height / im.height); sx.drawImage(im, (sm.width - im.width * kk) / 2, (sm.height - im.height * kk) / 2, im.width * kk, im.height * kk);
          ctx.drawImage(sm, 0, 0, Wa, ph); ctx.fillStyle = 'rgba(14,13,12,.45)'; ctx.fillRect(0, 0, Wa, ph);
        }
        ctx.drawImage(im, (Wa - w2) / 2, (ph - h2) / 2, w2, h2);
        ctx.restore();
      } else { var g0 = ctx.createLinearGradient(0, 0, Wa, ph); g0.addColorStop(0, '#2A1A0E'); g0.addColorStop(1, '#0E0D0C'); ctx.fillStyle = g0; ctx.fillRect(0, 0, Wa, ph); }
      var g = ctx.createLinearGradient(0, 0, 0, 150); g.addColorStop(0, 'rgba(14,13,12,.8)'); g.addColorStop(1, 'rgba(14,13,12,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, Wa, 150);
      marque(ctx, P2, 84, function () { tx('GOD DID EXPRESS', P2, 84, 34, '#fff', 800, 'left', FD, 5); });
      if (o.badge) { ctx.fillStyle = '#FF7A1A'; rr(ctx, Wa - P2 - 250, 40, 250, 64, 8); ctx.fill(); tx(o.badge, Wa - P2 - 125, 85, 36, '#0E0D0C', 800, 'center', FD, 2); }
      /* 3) les prix : pastilles posées à cheval sur le bas de la photo */
      if (px.length) {
        var pills = px.slice(0, 3).map(function (p, i) { var v = String(p[1]); ctx.font = '800 66px ' + FD; var wv = ctx.measureText(v).width; ctx.font = '700 19px ' + FB; var wl = ctx.measureText(String(p[0]).toUpperCase()).width + 8; return { l: String(p[0]).toUpperCase(), v: v, w: Math.max(wv, wl) + 44, i: i }; });
        var xr = Wa - P2 - pills.reduce(function (a2, p) { return a2 + p.w + 12; }, -12);
        pills.forEach(function (p) { var py = ph - 62, hh = 124; ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 24; ctx.shadowOffsetY = 8; ctx.fillStyle = p.i === 0 ? '#FF7A1A' : '#F4EFE9'; rr(ctx, xr, py, p.w, hh, 16); ctx.fill(); ctx.restore(); tx(p.l, xr + p.w / 2, py + 34, 19, 'rgba(14,13,12,.7)', 700, 'center', FB, 3); tx(p.v, xr + p.w / 2, py + 100, 66, '#0E0D0C', 800, 'center', FD, 0); xr += p.w + 12; });
      }
      /* 4) le texte, serré : une ligne de repère, le nom, une phrase, les étiquettes */
      var y = ph + haut + 4; tx(String(o.kicker || 'OFFRE').toUpperCase(), P2, y, 24, '#FF7A1A', 700, 'left', FB, 5);
      ls.forEach(function (l, i) { tx(l, P2, y + 26 + size * .86 + i * lh, size, '#fff', 800, 'left', FD, 1); }); y += 26 + size * .86 + (ls.length - 1) * lh;
      if (sous) { y += 50; ctx.font = '500 30px ' + FB; var st = sous; while (ctx.measureText(st).width > Wa - P2 * 2 && st.length > 6) st = st.slice(0, -2); tx(st, P2, y, 30, 'rgba(255,255,255,.75)', 500, 'left', FB, 0); }
      if (tg.length) { y += 58; var x = P2; tg.forEach(function (t) { ctx.font = '700 26px ' + FB; var w = ctx.measureText(t).width + 40, vert = /Déjà là/.test(t); ctx.strokeStyle = vert ? '#3CDC82' : 'rgba(255,255,255,.5)'; ctx.lineWidth = 2; rr(ctx, x, y - 32, w, 48, 6); ctx.stroke(); tx(t, x + 20, y + 2, 26, vert ? '#3CDC82' : '#fff', 700, 'left', FB, 0); x += w + 12; }); }
      if (o.code) { y += 66; ctx.fillStyle = 'rgba(255,122,26,.15)'; rr(ctx, P2, y - 34, Wa - P2 * 2, 70, 8); ctx.fill(); tx('CODE PROMO  ' + o.code, P2 + 28, y + 12, 32, '#FF7A1A', 800, 'left', FD, 3); if (o.remise) tx(o.remise, Wa - P2 - 28, y + 12, 32, '#fff', 800, 'right', FD, 1); }
      /* bas de l'affiche : WhatsApp à gauche, QR du site à droite, adresse du site en dessous */
      var bw = Wa - P2 * 2 - 190, M = window.GDEQR ? GDEQR.make('https://goddidexpress.com/') : null;
      ctx.fillStyle = '#FF7A1A'; rr(ctx, P2, Ha - 190, bw, 92, 10); ctx.fill();
      var wt = 'WhatsApp : ' + (window.GDETicket && GDETicket.tel || '+243 983 129 294'), ws = 40; ctx.font = '800 ' + ws + 'px ' + FD; while (ctx.measureText(wt).width > bw - 40 && ws > 24) { ws -= 2; ctx.font = '800 ' + ws + 'px ' + FD; }
      tx(wt, P2 + bw / 2, Ha - 190 + 62, ws, '#0E0D0C', 800, 'center', FD, 1);
      if (M) { var qs = 170, qx = Wa - P2 - qs, qy = Ha - 210; ctx.fillStyle = '#fff'; rr(ctx, qx - 10, qy - 10, qs + 20, qs + 20, 12); ctx.fill(); var n = M.length, cell = Math.floor(qs / n), ox = qx + (qs - cell * n) / 2, oy = qy + (qs - cell * n) / 2; ctx.fillStyle = '#0E0D0C'; for (var yy = 0; yy < n; yy++) for (var xx = 0; xx < n; xx++) if (M[yy][xx]) ctx.fillRect(ox + xx * cell, oy + yy * cell, cell, cell); }
      tx('goddidexpress.com', P2, Ha - 52, 40, '#fff', 800, 'left', FD, 2);
      tx('Chine · Dubaï · Istanbul · livré à Kinshasa', P2, Ha - 18, 22, 'rgba(255,255,255,.5)', 500, 'left', FB, 1);
      return c;
    });
  }
  function voyage(o) {
    return fonts().then(function () {
      var Wv = 1080, sq = o.fmt === 'carre', Hv = sq ? 1080 : 1920, c = document.createElement('canvas'); c.width = Wv; c.height = Hv; var ctx = c.getContext('2d'), P2 = 64; ctx.textBaseline = 'alphabetic';
      function tx(s, x, y, size, col, w, al, f, ls) { ctx.font = w + ' ' + size + 'px ' + (f || FB); ctx.fillStyle = col; ctx.textAlign = al || 'left'; try { ctx.letterSpacing = (ls || 0) + 'px'; } catch (e) {} ctx.fillText(s, x, y); try { ctx.letterSpacing = '0px'; } catch (e) {} }
      ctx.fillStyle = '#0E0D0C'; ctx.fillRect(0, 0, Wv, Hv);
      var g = ctx.createRadialGradient(Wv * .85, Hv * .08, 40, Wv * .85, Hv * .08, Hv * .75); g.addColorStop(0, 'rgba(255,122,26,.34)'); g.addColorStop(1, 'rgba(255,122,26,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, Wv, Hv);
      ctx.strokeStyle = 'rgba(255,255,255,.05)'; ctx.lineWidth = 2; for (var k = 1; k < 6; k++) { ctx.beginPath(); ctx.arc(Wv * .85, Hv * .08, k * 190, 0, 7); ctx.stroke(); }
      marque(ctx, P2, 92, function () { tx('GOD DID EXPRESS', P2, 92, 36, '#fff', 800, 'left', FD, 5); });
      ctx.fillStyle = '#FF7A1A'; rr(ctx, Wv - P2 - 230, 48, 230, 62, 8); ctx.fill(); tx('VOYAGE', Wv - P2 - 115, 92, 36, '#0E0D0C', 800, 'center', FD, 4);
      var dep = o.sens === 'depuis', orig = String(o.orig || '').toUpperCase(), a = dep ? 'KINSHASA' : orig, b = dep ? orig : 'KINSHASA';
      var y = sq ? 190 : 300; tx(dep ? 'ENVOIE TES COLIS' : 'COMMANDE POUR CE VOYAGE', P2, y, 28, '#FF7A1A', 700, 'left', FB, 6);
      var fs = sq ? 108 : 150; ctx.font = '800 ' + fs + 'px ' + FD; while (Math.max(ctx.measureText(a).width, ctx.measureText('→ ' + b).width) > Wv - P2 * 2 && fs > 60) { fs -= 6; ctx.font = '800 ' + fs + 'px ' + FD; }
      tx(a, P2, y + fs * .95, fs, '#fff', 800, 'left', FD, 1);
      tx('→ ' + b, P2, y + fs * 1.9, fs, '#FF7A1A', 800, 'left', FD, 1); y += fs * 1.9 + (sq ? 50 : 70);
      var rows = []; if (o.dep) rows.push([dep ? 'Départ de Kinshasa' : 'Départ', o.dep]); if (o.lim) rows.push([dep ? 'Dernier jour pour déposer ton colis' : 'Dernier jour pour commander', o.lim]); if (o.arr) rows.push(['Arrivée estimée', o.arr]);
      if (o.places) rows.push(['Places', o.places]);
      var qs = sq ? 290 : 380, rw = sq ? Wv - P2 * 2 - qs - 40 : Wv - P2 * 2, rh = sq ? 84 : 108;
      rows.forEach(function (r, i) { var yy = y + i * rh; ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(P2, yy - 34, rw, 2); tx(r[0].toUpperCase(), P2, yy + 4, sq ? 20 : 24, 'rgba(255,255,255,.55)', 700, 'left', FB, 4); var f2 = sq ? 42 : 56, v = String(r[1]); ctx.font = '700 ' + f2 + 'px ' + FB; while (ctx.measureText(v).width > rw && f2 > 26) { f2 -= 2; ctx.font = '700 ' + f2 + 'px ' + FB; } tx(v, P2, yy + 4 + f2 + 6, f2, i === 1 ? '#FF7A1A' : '#fff', 700, 'left', FB, 0); });
      var qy = sq ? y - 34 : y + rows.length * rh + 10, qx = sq ? Wv - P2 - qs : (Wv - qs) / 2;
      var M = window.GDEQR && o.url ? GDEQR.make(o.url) : null;
      ctx.fillStyle = '#fff'; rr(ctx, qx, qy, qs, qs, 18); ctx.fill();
      if (M) { var n = M.length, cell = Math.floor((qs - 40) / n), off = qx + (qs - cell * n) / 2, offy = qy + (qs - cell * n) / 2; ctx.fillStyle = '#0E0D0C'; for (var yy2 = 0; yy2 < n; yy2++) for (var xx = 0; xx < n; xx++) if (M[yy2][xx]) ctx.fillRect(off + xx * cell, offy + yy2 * cell, cell, cell); }
      tx('SCANNE POUR RÉSERVER', qx + qs / 2, qy + qs + (sq ? 30 : 44), sq ? 20 : 26, 'rgba(255,255,255,.7)', 700, 'center', FB, 3);
      var by = Hv - (sq ? 230 : 330);
      tx(o.urlTxt || 'goddidexpress.com', Wv / 2, by + (sq ? 20 : 50), sq ? 66 : 96, '#fff', 800, 'center', FD, 2);
      tx('Tu cliques sur le lien, tu réserves ta place.', Wv / 2, by + (sq ? 62 : 110), sq ? 24 : 30, 'rgba(255,255,255,.65)', 500, 'center', FB, 0);
      ctx.fillStyle = '#FF7A1A'; rr(ctx, P2, Hv - (sq ? 130 : 200), Wv - P2 * 2, sq ? 76 : 100, 10); ctx.fill();
      tx('WhatsApp : ' + (window.GDETicket && GDETicket.tel || '+243 983 129 294'), Wv / 2, Hv - (sq ? 130 : 200) + (sq ? 52 : 68), sq ? 40 : 48, '#0E0D0C', 800, 'center', FD, 1);
      tx('Super Lemba, Kinshasa · Devis avant de payer · Preuve en photo', Wv / 2, Hv - (sq ? 40 : 90), sq ? 20 : 24, 'rgba(255,255,255,.5)', 500, 'center', FB, 1);
      return c;
    });
  }
  function iphone(o) {
    return fonts().then(function () {
      var Wv = 1080, P2 = 56, G = o.groupes || [], rh = 86, top = 430, bot = 520, mc = document.createElement('canvas').getContext('2d'), tot = 0;
      G.forEach(function (r) { mc.font = '800 44px ' + FD; var mw = mc.measureText(String(r.m || '').toUpperCase()).width + 24, cw = 0; r.v.forEach(function (v) { var lab = (v[0] || '') + (v[2] ? (v[0] ? ' · ' : '') + v[2] : ''), pr = v[1] > 0 ? Math.round(v[1]) + ' $' : 'Prix du jour'; mc.font = '700 28px ' + FB; cw += Math.max(168, mc.measureText(pr).width + (lab ? mc.measureText(lab).width : 0) + (lab ? 46 : 36)) + 10; }); r._s = cw > Wv - P2 * 2 - mw; r._h = r._s ? Math.max(rh, r.v.length * 70 + 16) : rh; r._o = tot; tot += r._h; });
      var Hv = Math.max(1350, top + tot + bot);
      var c = document.createElement('canvas'); c.width = Wv; c.height = Hv; var ctx = c.getContext('2d'); ctx.textBaseline = 'alphabetic';
      function tx(s, x, y, size, col, w, al, f, ls) { ctx.font = w + ' ' + size + 'px ' + (f || FB); ctx.fillStyle = col; ctx.textAlign = al || 'left'; try { ctx.letterSpacing = (ls || 0) + 'px'; } catch (e) {} ctx.fillText(s, x, y); try { ctx.letterSpacing = '0px'; } catch (e) {} }
      ctx.fillStyle = '#0E0D0C'; ctx.fillRect(0, 0, Wv, Hv);
      var g = ctx.createRadialGradient(Wv * .85, 0, 40, Wv * .85, 0, 900); g.addColorStop(0, 'rgba(255,122,26,.30)'); g.addColorStop(1, 'rgba(255,122,26,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, Wv, 900);
      marque(ctx, P2, 92, function () { tx('GOD DID EXPRESS', P2, 92, 36, '#fff', 800, 'left', FD, 5); });
      if (o.date) { ctx.fillStyle = '#FF7A1A'; ctx.font = '800 34px ' + FD; var dw = ctx.measureText(o.date.toUpperCase()).width + 48; rr(ctx, Wv - P2 - dw, 52, dw, 58, 8); ctx.fill(); tx(o.date.toUpperCase(), Wv - P2 - dw / 2, 94, 34, '#0E0D0C', 800, 'center', FD, 2); }
      tx('PRIX DU JOUR', P2, 200, 28, '#FF7A1A', 700, 'left', FB, 6);
      var tt = String(o.titre || 'iPhone').toUpperCase(), tf = 150; ctx.font = '800 ' + tf + 'px ' + FD; var tmax = Wv - P2 * 2 - (o.mention || o.douane ? 380 : 0); while (ctx.measureText(tt).width > tmax && tf > 50) { tf -= 6; ctx.font = '800 ' + tf + 'px ' + FD; }
      tx(tt, P2, 330, tf, '#fff', 800, 'left', FD, 2);
      var pil = []; if (o.mention) pil.push(String(o.mention).toUpperCase()); if (o.douane) pil.push('DOUANE INCLUSE'); var py2 = pil.length > 1 ? 232 : 270;
      pil.forEach(function (tt2) { ctx.font = '800 30px ' + FD; var mw = ctx.measureText(tt2).width + 40; ctx.strokeStyle = '#FF7A1A'; ctx.lineWidth = 3; rr(ctx, Wv - P2 - mw, py2, mw, 56, 8); ctx.stroke(); tx(tt2, Wv - P2 - mw / 2, py2 + 39, 30, '#FF7A1A', 800, 'center', FD, 2); py2 += 68; });
      ctx.fillStyle = 'rgba(255,255,255,.2)'; ctx.fillRect(P2, 372, Wv - P2 * 2, 2);
      G.forEach(function (r, i) {
        var y = top + r._o; if (i % 2 === 0) { ctx.fillStyle = 'rgba(255,255,255,.04)'; ctx.fillRect(P2 - 16, y - 40, Wv - P2 * 2 + 32, r._h - 8); }
        tx(r.m.toUpperCase(), P2, y + 18, 44, '#fff', 800, 'left', FD, 1);
        var x = Wv - P2, jj = 0; r.v.slice().reverse().forEach(function (v) { var yy = y + (r._s ? (r.v.length - 1 - jj) * 70 : 0); if (r._s) x = Wv - P2; jj++; var lab = (v[0] || '') + (v[2] ? (v[0] ? ' · ' : '') + v[2] : ''), pr = v[1] > 0 ? Math.round(v[1]) + ' $' : 'Prix du jour'; ctx.font = '700 28px ' + FB; var w1 = ctx.measureText(pr).width, w2 = lab ? ctx.measureText(lab).width : 0, w = Math.max(168, w1 + w2 + (lab ? 46 : 36)); x -= w;
          ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 2; rr(ctx, x, yy - 34, w, 58, 8); ctx.stroke(); if (lab) { tx(lab, x + 16, yy + 6, 24, 'rgba(255,255,255,.65)', 600, 'left', FB, 0); tx(pr, x + w - 16, yy + 7, 30, '#FF7A1A', 800, 'right', FB, 0); } else tx(pr, x + w / 2, yy + 7, 30, '#FF7A1A', 800, 'center', FB, 0); x -= 10; });
      });
      var by = top + tot + 20;
      var M = window.GDEQR ? GDEQR.make('https://goddidexpress.com/#iphone') : null, qs = 190;
      ctx.fillStyle = '#fff'; rr(ctx, Wv - P2 - qs, by, qs, qs, 14); ctx.fill();
      if (M) { var n = M.length, cell = Math.floor((qs - 24) / n), ox = Wv - P2 - qs + (qs - cell * n) / 2, oy = by + (qs - cell * n) / 2; ctx.fillStyle = '#0E0D0C'; for (var yy = 0; yy < n; yy++) for (var xx = 0; xx < n; xx++) if (M[yy][xx]) ctx.fillRect(ox + xx * cell, oy + yy * cell, cell, cell); }
      tx('goddidexpress.com', P2, by + 80, 64, '#fff', 800, 'left', FD, 2);
      tx('Scanne ou clique pour commander.', P2, by + 124, 28, 'rgba(255,255,255,.7)', 500, 'left', FB, 0);
      if (o.slogan) { var sg = String(o.slogan), sz = 32, sx = Wv - P2 * 2 - qs - 24; ctx.font = '800 ' + sz + 'px ' + FD; while (ctx.measureText(sg).width > sx && sz > 18) { sz -= 2; ctx.font = '800 ' + sz + 'px ' + FD; } tx(sg, P2, by + 166, sz, '#FF7A1A', 800, 'left', FD, 0); }
      else tx('Prix du jour, ils peuvent changer.', P2, by + 164, 24, 'rgba(255,255,255,.5)', 500, 'left', FB, 0);
      ctx.fillStyle = '#FF7A1A'; rr(ctx, P2, Hv - 150, Wv - P2 * 2, 96, 10); ctx.fill();
      tx('Commande sur WhatsApp : ' + (window.GDETicket && GDETicket.tel || '+243 983 129 294'), Wv / 2, Hv - 88, 42, '#0E0D0C', 800, 'center', FD, 1);
      tx('Super Lemba, Kinshasa · Devis avant de payer · Preuve en photo', Wv / 2, Hv - 26, 22, 'rgba(255,255,255,.5)', 500, 'center', FB, 1);
      return c;
    });
  }
  function panier(o) {
    return fonts().then(function () {
      var Wv = 1080, P2 = 56, L = (o.lots || []).slice(0, 6), I = (o.items || []).slice(0, 14), rh = 84;
      var top = 520, lh = 118, Hv = Math.max(1350, top + (L.length ? 70 + L.length * lh : 0) + (I.length ? 70 + I.length * rh : 0) + 520);
      var c = document.createElement('canvas'); c.width = Wv; c.height = Hv; var ctx = c.getContext('2d'); ctx.textBaseline = 'alphabetic';
      function tx(s, x, y, size, col, w, al, f, ls) { ctx.font = w + ' ' + size + 'px ' + (f || FB); ctx.fillStyle = col; ctx.textAlign = al || 'left'; try { ctx.letterSpacing = (ls || 0) + 'px'; } catch (e) {} ctx.fillText(s, x, y); try { ctx.letterSpacing = '0px'; } catch (e) {} }
      ctx.fillStyle = '#0E0D0C'; ctx.fillRect(0, 0, Wv, Hv);
      var g = ctx.createRadialGradient(Wv * .85, 0, 40, Wv * .85, 0, 1000); g.addColorStop(0, 'rgba(255,122,26,.34)'); g.addColorStop(1, 'rgba(255,122,26,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, Wv, 1000);
      marque(ctx, P2, 92, function () { tx('GOD DID EXPRESS', P2, 92, 36, '#fff', 800, 'left', FD, 5); });
      if (o.periode) { ctx.font = '800 32px ' + FD; var dw = ctx.measureText(o.periode.toUpperCase()).width + 48; ctx.fillStyle = '#FF7A1A'; rr(ctx, Wv - P2 - dw, 52, dw, 58, 8); ctx.fill(); tx(o.periode.toUpperCase(), Wv - P2 - dw / 2, 93, 32, '#0E0D0C', 800, 'center', FD, 2); }
      tx('PANIER DE SAISON', P2, 200, 28, '#FF7A1A', 700, 'left', FB, 6);
      var nom = String(o.titre || '').toUpperCase(), fs = 130; ctx.font = '800 ' + fs + 'px ' + FD; while (ctx.measureText(nom).width > Wv - P2 * 2 && fs > 56) { fs -= 6; ctx.font = '800 ' + fs + 'px ' + FD; }
      var ls = wrap(ctx, nom, Wv - P2 * 2).slice(0, 2); ls.forEach(function (l, i) { tx(l, P2, 310 + i * fs * .92, fs, '#fff', 800, 'left', FD, 1); }); var y = 310 + (ls.length - 1) * fs * .92 + 60;
      if (o.slogan) { ctx.font = '500 34px ' + FB; wrap(ctx, o.slogan, Wv - P2 * 2).slice(0, 2).forEach(function (l, i) { tx(l, P2, y + i * 44, 34, 'rgba(255,255,255,.8)', 500, 'left', FB, 0); }); y += 44 * Math.min(2, wrap(ctx, o.slogan, Wv - P2 * 2).length) + 10; }
      if (o.lim) { ctx.strokeStyle = '#3CDC82'; ctx.lineWidth = 3; ctx.font = '700 28px ' + FB; var lw = ctx.measureText(o.lim).width + 44; rr(ctx, P2, y, lw, 58, 8); ctx.stroke(); tx(o.lim, P2 + 22, y + 39, 28, '#3CDC82', 700, 'left', FB, 0); y += 104; }
      y = Math.max(y, top - 20) + 20;
      if (L.length) { tx('LOTS', P2, y, 26, '#FF7A1A', 700, 'left', FB, 6); y += 24; L.forEach(function (l) { ctx.fillStyle = 'rgba(255,122,26,.14)'; rr(ctx, P2, y, Wv - P2 * 2, lh - 14, 12); ctx.fill(); tx(l.nom.toUpperCase(), P2 + 28, y + 50, 40, '#fff', 800, 'left', FD, 1); if (l.desc) tx(l.desc.slice(0, 60), P2 + 28, y + 86, 24, 'rgba(255,255,255,.7)', 500, 'left', FB, 0); if (l.prix > 0) tx(Math.round(l.prix * 100) / 100 + ' $', Wv - P2 - 28, y + 66, 60, '#FF7A1A', 800, 'right', FD, 0); y += lh; }); y += 20; }
      if (I.length) { tx('PRODUITS', P2, y, 26, '#FF7A1A', 700, 'left', FB, 6); y += 40; I.forEach(function (it, i) { if (i % 2 === 0) { ctx.fillStyle = 'rgba(255,255,255,.04)'; ctx.fillRect(P2 - 16, y - 40, Wv - P2 * 2 + 32, rh - 8); } tx(String(it[0]).slice(0, 34).toUpperCase(), P2, y + 14, 38, '#fff', 800, 'left', FD, 1); tx(it[1] > 0 ? Math.round(it[1] * 100) / 100 + ' $' : 'Sur demande', Wv - P2, y + 14, 40, '#FF7A1A', 800, 'right', FD, 0); y += rh; }); }
      var by = Hv - 470;
      var M = window.GDEQR ? GDEQR.make('https://goddidexpress.com/#paniers') : null, qs = 190;
      ctx.fillStyle = '#fff'; rr(ctx, Wv - P2 - qs, by, qs, qs, 14); ctx.fill();
      if (M) { var n = M.length, cell = Math.floor((qs - 24) / n), ox = Wv - P2 - qs + (qs - cell * n) / 2, oy = by + (qs - cell * n) / 2; ctx.fillStyle = '#0E0D0C'; for (var yy = 0; yy < n; yy++) for (var xx = 0; xx < n; xx++) if (M[yy][xx]) ctx.fillRect(ox + xx * cell, oy + yy * cell, cell, cell); }
      tx('goddidexpress.com', P2, by + 80, 64, '#fff', 800, 'left', FD, 2); tx('Scanne ou clique pour commander.', P2, by + 124, 28, 'rgba(255,255,255,.7)', 500, 'left', FB, 0);
      ctx.fillStyle = '#FF7A1A'; rr(ctx, P2, Hv - 150, Wv - P2 * 2, 96, 10); ctx.fill();
      tx('Commande sur WhatsApp : ' + (window.GDETicket && GDETicket.tel || '+243 983 129 294'), Wv / 2, Hv - 88, 42, '#0E0D0C', 800, 'center', FD, 1);
      tx('Super Lemba, Kinshasa · Devis avant de payer · Preuve en photo', Wv / 2, Hv - 26, 22, 'rgba(255,255,255,.5)', 500, 'center', FB, 1);
      return c;
    });
  }
  window.GDETicket = { panier: panier, iphone: iphone, voyage: voyage, draw: draw, position: position, carte: carte, avantagesNiveau: avantagesNiveau, affiche: affiche, blob: blob, usd: usd, W: W, tel: '' };
})();
