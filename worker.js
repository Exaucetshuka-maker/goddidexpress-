/* GOD DID EXPRESS : serveur léger (Cloudflare Worker).
   - sert le site (dossier public/) en y injectant les données publiées depuis /admin
   - API : connexion par mot de passe, enregistrement des données, photos
   Le mot de passe n'est jamais écrit dans le code : il est choisi par le propriétaire
   à la première visite de /admin, puis stocké haché (PBKDF2) dans le stockage KV. */

const ITER = 10000; // volontairement modéré : le plan gratuit limite le temps de calcul par requête
const TOKEN_JOURS = 30;
const enc = new TextEncoder();

const D10 = /^\d{4}-\d{2}-\d{2}$/;
const json = (o, status = 200, extra = {}) =>
  new Response(JSON.stringify(o), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rnd = (n) => b64(crypto.getRandomValues(new Uint8Array(n)).buffer);

async function pbkdf2(pass, saltB64, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(saltB64), iterations: iter }, key, 256);
  return b64(bits);
}

function egal(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

async function lireAuth(env) {
  const t = await env.GDE.get('auth');
  if (!t) return null;
  try { return JSON.parse(t); } catch (e) { return null; }
}

async function faireToken(env, auth) {
  const exp = Date.now() + TOKEN_JOURS * 864e5;
  return exp + '.' + (await hmac(auth.secret, 'gde:' + exp));
}

async function verifierToken(env, request) {
  const h = request.headers.get('authorization') || '';
  const m = /^Bearer (\d+)\.(.+)$/.exec(h);
  if (!m || Number(m[1]) < Date.now()) return false;
  const auth = await lireAuth(env);
  if (!auth) return false;
  return egal(await hmac(auth.secret, 'gde:' + m[1]), m[2]);
}

/* Freinage des essais : 8 échecs par adresse, puis 15 minutes d'attente */
async function freinage(env, request) {
  const ip = request.headers.get('cf-connecting-ip') || 'x';
  const k = 'fail:' + ip;
  const n = Number((await env.GDE.get(k)) || 0);
  return { k, n, bloque: n >= 8 };
}


/* Face ID / empreinte (WebAuthn) : on ne garde que la clé publique de l'appareil */
const unb64u = (s) => unb64(String(s).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(String(s).length / 4) * 4, '='));
const b64u = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function lirePk(env) { try { const t = await env.GDE.get('passkeys'); const l = t ? JSON.parse(t) : []; return Array.isArray(l) ? l : []; } catch (e) { return []; } }
function derVersRaw(d) {
  let i = 2; if (d[0] !== 0x30) return null; if (d[1] & 0x80) i = 2 + (d[1] & 0x7f);
  const lire = () => { if (d[i] !== 0x02) return null; const n = d[i + 1]; let v = d.slice(i + 2, i + 2 + n); i += 2 + n; while (v.length > 32 && v[0] === 0) v = v.slice(1); const o = new Uint8Array(32); if (v.length > 32) return null; o.set(v, 32 - v.length); return o; };
  const r = lire(); if (!r) return null; const sg = lire(); if (!sg) return null;
  const raw = new Uint8Array(64); raw.set(r, 0); raw.set(sg, 32); return raw;
}
async function pkVerifier(env, request, b, liste) {
  try {
    const k = (liste || (await lirePk(env))).find((x) => x.id === b.id); if (!k) return false;
    const cdj = unb64u(b.cdj), ad = unb64u(b.ad), sig = derVersRaw(unb64u(b.sig)); if (!sig || ad.length < 37) return false;
    const c = JSON.parse(new TextDecoder().decode(cdj)); if (c.type !== 'webauthn.get') return false;
    const kc = 'pkc:' + String(c.challenge).slice(0, 80); if (!(await env.GDE.get(kc))) return false; await env.GDE.delete(kc);
    const u = new URL(request.url); if (c.origin !== u.origin) return false;
    const rp = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(u.hostname))); for (let i = 0; i < 32; i++) if (rp[i] !== ad[i]) return false;
    if (!(ad[32] & 1) || !(ad[32] & 4)) return false; /* présence + vérification (Face ID ou empreinte) */
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', cdj)); const data = new Uint8Array(ad.length + 32); data.set(ad, 0); data.set(h, ad.length);
    const pub = await crypto.subtle.importKey('spki', unb64(k.pub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, sig, data);
  } catch (e) { return false; }
}


/* Limite en mémoire (sans écrire dans KV) pour les adresses publiques : évite le spam et protège le quota d'écriture */
const TAUX = new Map();
async function analyserPhoto(env, buf) {
  const erreurs = [];
  const essai = async (modeles, fabrique, lire) => { for (const m of modeles) { try { const r = await env.AI.run(m, fabrique(m)); const t = txt(lire(r), 800).trim(); if (t) return t; erreurs.push(m.split('/').pop() + ': vide'); } catch (e) { erreurs.push(m.split('/').pop() + ': ' + txt(e && e.message, 90)); } } return ''; };
  let b64 = ''; for (let k = 0; k < buf.length; k += 8192) b64 += String.fromCharCode.apply(null, buf.subarray(k, k + 8192)); b64 = btoa(b64);
  const consigne = 'Describe the product in this photo in one or two sentences: what it is, its colour, its material and what it is used for.';
  const lireTexte = (r) => (r && (r.description || r.response || (r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content) || r.result)) || '';
  /* 1. Regarder la photo (plusieurs modèles, le premier qui répond) */
  let en = await essai(['@cf/moondream/moondream3.1-9B-A2B'], () => ({ task: 'caption', image: Array.from(buf), prompt: consigne, max_tokens: 120 }), lireTexte);
  if (!en) en = await essai(['@cf/google/gemma-4-26b-a4b-it'], () => ({ messages: [{ role: 'user', content: [{ type: 'text', text: consigne }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + b64 } }] }], max_tokens: 160 }), lireTexte);
  if (!en) return { ok: false, raison: 'ia-erreur', detail: txt(erreurs.join(' | '), 300) };
  /* 2. Écrire le nom et la description en français */
  const brut = await essai(['@cf/meta/llama-3.1-8b-instruct-fast', '@cf/zai-org/glm-4.7-flash'], () => ({ messages: [
    { role: 'system', content: 'Tu écris pour une boutique de Kinshasa. À partir de la description anglaise d\'un produit, réponds uniquement par un objet JSON {"nom":"...","court":"...","mots":["..."]} en français. "nom" : le nom du produit, 2 à 5 mots, sans marque inventée. "court" : une petite description, 8 à 18 mots, sans prix, sans promesse. "mots" : 4 à 8 mots-clés français simples (le produit, des synonymes, sa catégorie), un mot chacun.' },
    { role: 'user', content: en }], max_tokens: 200 }), lireTexte);
  const m = brut.match(/\{[\s\S]*\}/);
  let o = {}; try { o = JSON.parse(m ? m[0] : '{}'); } catch (e) { o = {}; }
  const nom = txt(o.nom, 60).replace(/[<>]/g, '').trim(), court = txt(o.court, 140).replace(/[<>]/g, '').trim().replace(/\.$/, '');
  if (!nom) return { ok: false, raison: 'ia-erreur', detail: txt(erreurs.join(' | ') || 'texte non compris', 300) };
  const mots = (Array.isArray(o.mots) ? o.mots : []).slice(0, 8).map((x) => txt(x, 24).replace(/[<>]/g, '').trim()).filter(Boolean);
  return { ok: true, nom, court, mots };
}

function codeParrainSrv(nom) {
  const base = String(nom || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 6);
  if (!base) return '';
  let h = 0; for (let i = 0; i < base.length; i++) h = (h * 31 + base.charCodeAt(i)) % 46656;
  return base + '-' + h.toString(36).toUpperCase().padStart(3, '0').slice(-3);
}
async function toucher(env) { try { await env.GDE.put('maj', String(Date.now())); } catch (e) { /* sans effet sur la commande */ } }
function limite(request, nom, max) {
  const ip = request.headers.get('cf-connecting-ip') || 'x', k = nom + ':' + ip, mn = Math.floor(Date.now() / 60000), e = TAUX.get(k);
  if (TAUX.size > 3000) TAUX.clear();
  if (!e || e.m !== mn) { TAUX.set(k, { m: mn, n: 1 }); return false; }
  e.n++; return e.n > max;
}
/* Compteurs de visites et de clics : regroupés, écrits au plus une fois toutes les 2 minutes */
const ATT = { vue: {}, clic: {}, tv: 0, tc: 0 };
async function mdpOk(env, request) {
  const c = request.headers.get('x-confirm') || ''; const f = await freinage(env, request); if (f.bloque) return json({ erreur: 'Trop d\'essais. Réessaie dans 15 minutes.' }, 429);
  const auth = await lireAuth(env);
  if (!c) return json({ erreur: 'Mot de passe demandé.', mdp: true }, 403);
  if (!auth || !egal(await pbkdf2(c, auth.salt, auth.iter), auth.hash)) { await env.GDE.put(f.k, String(f.n + 1), { expirationTtl: 900 }); return json({ erreur: 'Mot de passe incorrect', mdp: true }, 403); }
  return null;
}

function pqNet(v) {
  if (!Array.isArray(v)) return null; const z = Math.round(nombre(v[0], 1)), a = Math.round(nombre(v[1])), b = Math.round(nombre(v[2]));
  return z >= 1 && a > z && b > a && b <= 10000 && !(z === 1 && a === 5 && b === 10) ? [z, a, b] : null;
}
const MAXTXT = 600;
function txt(v, max = MAXTXT) { return String(v == null ? '' : v).slice(0, max); }
function nombre(v, def = 0) { const n = Number(v); return isFinite(n) ? n : def; }

/* Nettoie les données reçues : seules ces rubriques publiques sont gardées */
function nettoyerDet(d) {
  if (!d || typeof d !== 'object') return null;
  const r = {};
  if (['neuf', 'occasion'].includes(d.e)) r.e = d.e;
  if (['carton', 'detail', 'les-deux'].includes(d.v)) r.v = d.v;
  if (['stock', 'commande'].includes(d.d)) r.d = d.d;
  const ct = txt(d.ct, 60); if (ct) r.ct = ct;
  return Object.keys(r).length ? r : null;
}

function nettoyer(s) {
  s = s && typeof s === 'object' ? s : {};
  const o = {};
  o.rev = nombre(s.rev) + 1;
  o.maj = Date.now();
  o.prod = {};
  Object.keys(s.prod || {}).slice(0, 400).forEach((id) => {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return;
    const p = s.prod[id] || {};
    const r = {};
    if (Array.isArray(p.px)) r.px = [0, 1, 2].map((i) => (p.px[i] === null || p.px[i] === '' || p.px[i] === undefined ? null : nombre(p.px[i], null)));
    if (p.cache) r.cache = true;
    if (p.lv) r.lv = true;
    if (p.gone) r.gone = true;
    if (p.desc) r.desc = txt(p.desc, 600);
    { const dd = nettoyerDet(p.det); if (dd) r.det = dd; }
    { const q = pqNet(p.pq); if (q) r.pq = q; }
    { const ac = Math.round(nombre(p.ac)); if (ac >= 10 && ac <= 100 && ac !== 50) r.ac = ac; }
    if (p.st === 'stock') r.st = 'stock';
    if (new RegExp('^\\d{4}-\\d{2}-\\d{2}$').test(String(p.arr || ''))) r.arr = String(p.arr);
    { const pa = nombre(p.pa, null); if (pa > 0 && D10.test(String(p.pd || ''))) { r.pa = pa; r.pd = String(p.pd); } }
    if (p.photo && /^\/api\/img\/[A-Za-z0-9_-]{1,40}(\?v=\d+)?$/.test(p.photo)) r.photo = p.photo;
    { const ph = phs(p.ph); if (ph.length) r.ph = ph; }
    { const vd = vidUrl(p.vid); if (vd) r.vid = vd; }
    o.prod[id] = r;
  });
  o.extra = (Array.isArray(s.extra) ? s.extra : []).slice(0, 300).map((e) => {
    const r = {
      id: /^[A-Za-z0-9_-]{1,40}$/.test(e.id) ? e.id : 'x' + Date.now(),
      t: txt(e.t, 120), s: txt(e.s, 240), c: txt(e.c, 40),
      px: [0, 1, 2].map((i) => (e.px && e.px[i] !== '' && e.px[i] != null ? nombre(e.px[i], null) : null)),
    };
    if (e.photo && /^\/api\/img\/[A-Za-z0-9_-]{1,40}(\?v=\d+)?$/.test(e.photo)) r.photo = e.photo;
    { const ph = phs(e.ph); if (ph.length) r.ph = ph; }
    { const vd = vidUrl(e.vid); if (vd) r.vid = vd; }
    if (e.cache) r.cache = true;
    if (e.lv) r.lv = true;
    if (e.desc) r.desc = txt(e.desc, 600);
    { const dd = nettoyerDet(e.det); if (dd) r.det = dd; }
    { const q = pqNet(e.pq); if (q) r.pq = q; }
    { const ac = Math.round(nombre(e.ac)); if (ac >= 10 && ac <= 100 && ac !== 50) r.ac = ac; }
    if (e.st === 'stock') r.st = 'stock';
    if (new RegExp('^\\d{4}-\\d{2}-\\d{2}$').test(String(e.arr || ''))) r.arr = String(e.arr);
    if (D10.test(String(e.da || ''))) r.da = String(e.da);
    { const pa = nombre(e.pa, null); if (pa > 0 && D10.test(String(e.pd || ''))) { r.pa = pa; r.pd = String(e.pd); } }
    return r;
  });
  o.slog = {};
  for (let m = 1; m <= 12; m++) if (s.slog && s.slog[m]) o.slog[m] = txt(s.slog[m], 160);
  o.soc = {
    tiktok: txt(s.soc && s.soc.tiktok, 200), instagram: txt(s.soc && s.soc.instagram, 200), facebook: txt(s.soc && s.soc.facebook, 200),
  };
  o.promo = (Array.isArray(s.promo) ? s.promo : []).slice(0, 40).map((p) => ({ code: txt(p.code, 30).toUpperCase(), pct: Math.max(0, Math.min(90, nombre(p.pct))), actif: p.actif !== false }));
  o.avis = (Array.isArray(s.avis) ? s.avis : []).slice(0, 30).map((a) => ({ txt: txt(a.txt, 400), nom: txt(a.nom, 80), et: Math.max(0, Math.min(5, Math.round(nombre(a.et)))) || undefined, photo: a.photo && /^\/api\/img\//.test(a.photo) ? a.photo : undefined }));
  o.vip = Array.isArray(s.vip) && s.vip.length === 3 ? s.vip.map((v) => nombre(v, 0)) : [3, 6, 10];
  o.vp = /^https:\/\/[^\s"'<>\\]{4,300}$/.test(String(s.vp || '').trim()) ? String(s.vp).trim() : '';
  o.vpOff = !!s.vpOff;
  o.fc = Math.max(0, Math.min(100000, Math.round(nombre(s.fc)))) || 0;
  o.fcd = D10.test(String(s.fcd || '')) ? String(s.fcd) : '';
  { const E = s.etapes && typeof s.etapes === 'object' ? s.etapes : null, out = {};
    if (E) [['achat', 7], ['stock', 3]].forEach(([k, n]) => { const a = Array.isArray(E[k]) ? E[k] : []; if (a.length !== n) return; const r = a.map((x) => [txt(Array.isArray(x) ? x[0] : '', 40), txt(Array.isArray(x) ? x[1] : '', 60)]); if (r.every((x) => x[0])) out[k] = r; });
    if (out.achat || out.stock) o.etapes = out; }
  o.gsc = /^[A-Za-z0-9_-]{10,100}$/.test(String(s.gsc || '').trim()) ? String(s.gsc).trim() : '';
  o.lien = /^https:\/\//i.test(s.lien || '') ? txt(s.lien, 300) : '';
  o.mail = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,120}\.[^\s@<>"']{2,20}$/.test(String(s.mail || '').trim()) ? String(s.mail).trim() : '';
  o.wag = /^https:\/\//i.test(s.wag || '') ? txt(s.wag, 300) : '';
  o.wac = /^https:\/\//i.test(s.wac || '') ? txt(s.wac, 300) : '';
  const inf = s.info && typeof s.info === 'object' ? s.info : {};
  o.info = { avion: txt(inf.avion, 120), bateau: txt(inf.bateau, 120), zones: txt(inf.zones, 300), introuvable: txt(inf.introuvable, 300) };
  o.contacts = (Array.isArray(s.contacts) ? s.contacts : []).slice(0, 30).map((c) => ({
    type: ['tel', 'wa', 'mail', 'adresse'].includes(c && c.type) ? c.type : 'tel', label: txt(c && c.label, 40), v: txt(c && c.v, 200),
  })).filter((c) => c.v);
  o.avant = (Array.isArray(s.avant) ? s.avant : []).slice(0, 8).map((x) => txt(x, 140)).filter(Boolean);
  o.avlv = [0, 1, 2, 3].map((i) => (Array.isArray(s.avlv && s.avlv[i]) ? s.avlv[i] : []).slice(0, 3).map((x) => txt(x, 140)).filter(Boolean));
  o.lives = (Array.isArray(s.lives) ? s.lives : []).map((x) => ({ d: String((x && x.d) || ''), h: String((x && x.h) || '18:00') })).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.d) && /^([01]\d|2[0-3]):[0-5]\d$/.test(x.h)).slice(0, 12);
  o.lvph = (Array.isArray(s.lvph) ? s.lvph : []).filter((x) => typeof x === 'string' && /^\/api\/img\/[A-Za-z0-9_-]{1,40}(\?v=\d+)?$/.test(x)).slice(0, 8);
  o.wanum = /^\d{8,15}$/.test(String(s.wanum || '').replace(/\D/g, '')) ? String(s.wanum).replace(/\D/g, '') : '';
  o.tel2 = txt(s.tel2, 40);
  o.adr2 = txt(s.adr2, 200);
  o.phr = (Array.isArray(s.phr) ? s.phr : []).slice(0, 20).map((x) => txt(x, 80)).filter(Boolean);
  o.grp = (Array.isArray(s.grp) ? s.grp : []).slice(0, 10).map((g, i) => ({
    id: txt(g.id || 'g' + (i + 1), 20),
    on: g.on !== false,
    nom: txt(g.nom, 120),
    pid: txt(g.pid, 40),
    durj: Math.max(0.04, Math.min(60, nombre(g.durj, 3))),
    fin: nombre(g.fin, 0),
    n: Math.max(0, Math.round(nombre(g.n))),
    max: Math.max(0, Math.round(nombre(g.max))),
    p: (Array.isArray(g.p) ? g.p : []).slice(0, 3).map((t) => [Math.max(1, Math.round(nombre(t && t[0], 1))), Math.max(0, nombre(t && t[1]))]),
  }));
  o.voy = (Array.isArray(s.voy) ? s.voy : []).slice(0, 24).map((v, i) => ({
    id: txt(v.id || 'v' + (i + 1), 20),
    on: v.on !== false,
    orig: txt(v.orig, 40),
    sens: v.sens === 'depuis' ? 'depuis' : 'vers',
    max: Math.max(0, Math.min(9999, Math.round(nombre(v.max)))),
    dep: /^\d{4}-\d{2}-\d{2}$/.test(String(v.dep || '')) ? String(v.dep) : '',
    arr: /^\d{4}-\d{2}-\d{2}$/.test(String(v.arr || '')) ? String(v.arr) : '',
    etat: ['auto', 'route', 'arrive'].indexOf(v.etat) >= 0 ? v.etat : 'auto',
    rempl: v.rempl === '' || v.rempl == null ? null : Math.max(0, Math.min(100, Math.round(nombre(v.rempl)))),
    note: txt(v.note, 160),
  }));
  o.pay = (Array.isArray(s.pay) ? s.pay : []).slice(0, 6).map((x) => ({ op: txt(x && x.op, 30), num: txt(x && x.num, 30), nom: txt(x && x.nom, 50) })).filter((x) => x.op && x.num);
  const dd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
  o.camp = (Array.isArray(s.camp) ? s.camp : []).slice(0, 12).map((c, i) => ({
    id: txt(c.id || 'c' + (i + 1), 20), on: c.on !== false, nom: txt(c.nom, 60), slogan: txt(c.slogan, 120),
    theme: ['noel', 'ecole', 'fete', 'autre'].includes(c.theme) ? c.theme : 'autre',
    deb: dd(c.deb), fin: dd(c.fin), evt: dd(c.evt),
    pids: (Array.isArray(c.pids) ? c.pids : []).slice(0, 40).map((x) => txt(x, 40)).filter(Boolean),
    lots: (Array.isArray(c.lots) ? c.lots : []).slice(0, 8).map((l) => ({ nom: txt(l && l.nom, 60), desc: txt(l && l.desc, 140), prix: Math.max(0, Math.min(99999, nombre(l && l.prix))) })).filter((l) => l.nom),
  })).filter((c) => c.nom);
  o.tend = (Array.isArray(s.tend) ? s.tend : []).slice(0, 24).map((x) => ({ pid: txt(x && x.pid, 40), tag: ['Chine', 'Dubaï', 'Turquie', 'RDC', 'Nouveau'].includes(x && x.tag) ? x.tag : 'Nouveau' })).filter((x) => x.pid);
  const src = Array.isArray(s.listes) ? s.listes : s.iph && typeof s.iph === 'object' ? [Object.assign({ id: 'iphone', nom: 'iPhone' }, s.iph)] : [];
  o.listes = src.slice(0, 5).map((l, i) => ({
    id: /^[A-Za-z0-9_-]{1,20}$/.test(String(l && l.id)) ? l.id : 'l' + (i + 1),
    nom: txt(l && l.nom, 40) || 'Liste ' + (i + 1),
    on: !!(l && l.on === true),
    date: txt(l && l.date, 40),
    mention: txt(l && l.mention, 60),
    douane: !(l && l.douane === false),
    dispo: l && l.dispo === 'stock' ? 'stock' : 'cmd',
    slogan: txt(l && l.slogan, 100),
    items: (Array.isArray(l && l.items) ? l.items : []).slice(0, 200).map((t) => ({ m: txt(t && t.m, 60), g: txt(t && t.g, 20), d: txt(t && t.d, 40), p: Math.max(0, Math.min(99999, Math.round(nombre(t && t.p) * 100) / 100)) })).filter((t) => t.m),
  }));
  return o;
}

async function lireListe(env, cle) {
  if (!env.GDE) return [];
  const t = await env.GDE.get(cle);
  try { return t ? JSON.parse(t) : []; } catch (e) { return []; }
}

/* Historique des prix du jour : une photo par jour, pour la courbe et la variation façon bourse */
const cleHist = (l, t) => [l.id, t.m, t.g || '', t.d || ''].join('|');
async function majHist(env, etat) {
  try {
    const t = await env.GDE.get('iphh'); let H = {}; try { H = t ? JSON.parse(t) : {}; } catch (e) {}
    const jour = new Date(Date.now() + 3600000).toISOString().slice(0, 10), snap = {};
    (etat.listes || []).filter((l) => l.on).forEach((l) => (l.items || []).forEach((it) => { if (it.p > 0) snap[cleHist(l, it)] = it.p; }));
    H[jour] = snap; const out = {}; Object.keys(H).sort().slice(-45).forEach((j) => { out[j] = H[j]; });
    await env.GDE.put('iphh', JSON.stringify(out));
  } catch (e) { /* sans effet sur la sauvegarde */ }
}
async function avecHist(env, etat) {
  try {
    const t = await env.GDE.get('iphh'); if (!t || !etat || !etat.listes) return etat; const H = JSON.parse(t), jours = Object.keys(H).sort().slice(-15), hist = {};
    (etat.listes || []).forEach((l) => (l.items || []).forEach((it) => { const k = cleHist(l, it), pts = jours.filter((j) => H[j][k] > 0).map((j) => [j, H[j][k]]); if (pts.length >= 2) hist[k] = pts; }));
    return Object.keys(hist).length ? { ...etat, hist } : etat;
  } catch (e) { return etat; }
}
async function lireEtat(env) {
  if (!env.GDE) return {};
  const t = await env.GDE.get('state');
  if (!t) return {};
  try { return JSON.parse(t); } catch (e) { return {}; }
}

function echapper(s) { return s.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029'); }


function vidUrl(v) { v = String(v == null ? '' : v).trim(); return /^https:\/\/[^\s"'<>\\]{4,300}$/.test(v) ? v : ''; }
function phs(a) { return (Array.isArray(a) ? a : []).filter((x) => typeof x === 'string' && /^\/api\/img\/[A-Za-z0-9_-]{1,40}(\?v=\d+)?$/.test(x)).slice(0, 5); }
function attr(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }
async function metaPartage(url, etat, env, request) {
  const s = url.searchParams.get('s'), pid = url.searchParams.get('p'), org = url.origin;
  let home = false, canon = '', ld = '', titre = 'GOD DID EXPRESS', desc = 'Tu choisis. On trouve. On te livre. Pour particuliers, boutiques, revendeurs et entreprises. Chine, Dubaï, Istanbul vers Kinshasa.', img = org + '/logo-og.png';
  if (s === 'iphone' || s === 'prix') { titre = 'Prix du jour · GOD DID EXPRESS'; desc = 'Les prix du jour, commande en un clic sur WhatsApp.'; }
  else if (s === 'voyages') { titre = 'Nos voyages · GOD DID EXPRESS'; const v = (etat.voy || []).filter((x) => x.on !== false && x.orig && x.dep && x.dep >= new Date().toISOString().slice(0, 10))[0]; desc = v ? (v.sens === 'depuis' ? 'Kinshasa → ' + v.orig : v.orig + ' → Kinshasa') + ' · départ le ' + v.dep + '. Réserve ta place.' : 'Dates de départ, dernier jour pour commander, arrivées estimées.'; }
  else if (s === 'groupes') { titre = 'Achats groupés · GOD DID EXPRESS'; desc = 'Plus on est nombreux, moins c\'est cher.'; }
  else if (s === 'paniers') { const c = (etat.camp || []).filter((x) => x.on !== false)[0]; titre = (c ? c.nom : 'Paniers de saison') + ' · GOD DID EXPRESS'; desc = c && c.slogan ? c.slogan : 'Les paniers du moment, commande sur WhatsApp.'; }
  else if (pid && /^[A-Za-z0-9_-]{1,40}$/.test(pid)) {
    let p = (etat.extra || []).find((e) => e.id === pid) || null, ov = (etat.prod || {})[pid] || {};
    if (!p) { try { const r = await env.ASSETS.fetch(new Request(org + '/products.json')); const L = await r.json(); p = (Array.isArray(L) ? L : L.produits || []).find((e) => e.id === pid) || null; } catch (e) {} }
    if (p) { const px = (ov.px || p.px || [])[0]; titre = p.t + ' · GOD DID EXPRESS'; desc = (px > 0 ? px + ' $ · ' : '') + 'Commande sur WhatsApp, livré à Kinshasa.'; const ph = ov.photo || p.photo || ('img/' + pid + '.jpg'); img = org + (ph.startsWith('/') ? '' : '/') + ph; if (/^https?:/.test(ph)) img = ph;
      canon = org + '/?p=' + pid; ld = JSON.stringify({ '@context': 'https://schema.org', '@type': 'Product', name: p.t, image: [img], description: String(ov.desc || p.s || desc).slice(0, 300), brand: { '@type': 'Brand', name: 'GOD DID EXPRESS' }, offers: px > 0 ? { '@type': 'Offer', priceCurrency: 'USD', price: String(px), availability: (ov.st === 'stock' || p.st === 'stock') ? 'https://schema.org/InStock' : 'https://schema.org/PreOrder', url: canon } : undefined }).replace(/</g, '\\u003c'); }
  } else { home = true; }
  let extra = '';
  if (home && etat.gsc) extra += '<meta name="google-site-verification" content="' + attr(etat.gsc) + '">';
  const tags = '<meta property="og:site_name" content="GOD DID EXPRESS"><meta property="og:type" content="website"><meta property="og:title" content="' + attr(titre) + '"><meta property="og:description" content="' + attr(desc) + '"><meta property="og:image" content="' + attr(img) + '"><meta property="og:url" content="' + attr(org + url.pathname + url.search) + '"><meta name="twitter:card" content="summary"><meta name="description" content="' + attr(desc) + '">';
  return { titre: home ? null : titre, tags: tags + extra, canon, ld, home };
}

async function servirPageAvecEtat(request, env) {
  const rep = await env.ASSETS.fetch(request);
  const ct = rep.headers.get('content-type') || '';
  if (!rep.ok || !ct.includes('text/html')) return rep;
  const etat = await avecHist(env, await lireEtat(env));
  let html = await rep.text();
  html = html.replace(/(<script type="application\/json" id="gde-state">)[\s\S]*?(<\/script>)/, (m, a, b) => a + echapper(JSON.stringify(etat)) + b);
  try { const m = await metaPartage(new URL(request.url), etat, env, request); if (m) {
      html = html.replace(/<meta name="description"[^>]*>/, '');
      if (m.canon) html = html.replace(/<link rel="canonical"[^>]*>/, '<link rel="canonical" href="' + attr(m.canon) + '">');
      if (m.home) { const sa = ['tiktok', 'instagram', 'facebook'].map((k) => String((etat.soc || {})[k] || '').trim()).filter((u) => /^https:\/\/[^\s"<>]{4,200}$/.test(u)); if (sa.length) html = html.replace(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/, (mm, j) => { try { const o = JSON.parse(j); o.sameAs = sa; return '<script type="application/ld+json">' + JSON.stringify(o) + '</script>'; } catch (e) { return mm; } }); }
      if (m.ld) html = html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '<script type="application/ld+json">' + m.ld + '</script>');
      html = m.titre ? html.replace(/<title>[\s\S]*?<\/title>/, '<title>' + attr(m.titre) + '</title>' + m.tags) : html.replace(/<\/title>/, '</title>' + m.tags);
    } } catch (e) {}
  const h = new Headers(rep.headers);
  h.set('cache-control', 'no-store');
  h.delete('content-length');
  h.delete('etag');
  return new Response(html, { status: 200, headers: h });
}

/* Commandes suivies + demandes validées sur le site pas encore transformées en commande (étape 1 : demande reçue) */
async function cmdsEtDemandes(env) {
  const L = await lireListe(env, 'cmds'), D = await lireListe(env, 'demandes');
  D.forEach((d) => { if (d.ref && !L.some((x) => x.ref === d.ref)) L.push({ ref: d.ref, nom: d.nom, tel: d.tel, prod: String(d.txt || 'Commande').split('\n').filter((s) => s && !/^Bonjour|^Merci|^Total|^Acompte|^Code |^Catégorie|^Quantité|^Livraison|^Budget|^Promo|^Membre|^Transport/.test(s)).slice(0, 2).join(', ').slice(0, 90) || 'Commande', cran: 0, mode: d.mode === 'bateau' ? 'bateau' : 'avion', orig: ['Chine', 'Dubaï', 'Istanbul', 'Stock'].includes(d.orig) ? d.orig : 'Chine', typ: d.orig === 'Stock' ? 'stock' : 'achat', total: 0, att: 0, maj: new Date(d.t || Date.now()).toISOString().slice(0, 10), pr: [], dts: [] }); });
  return L;
}
async function lireQc(env) { try { const t = await env.GDE.get('qc'); const o = t ? JSON.parse(t) : {}; return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch (e) { return {}; } }
async function lireObjet(request) { const b = await request.json(); if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error('corps'); return b; }
const entetesSecurite = { 'strict-transport-security': 'max-age=31536000; includeSubDomains', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'content-security-policy': "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; form-action 'self'" };
export default {
  async fetch(request, env) {
    try {
      const u = new URL(request.url), ref = request.headers.get('referer');
      if (ref && request.method === 'GET' && /^\/(img|video)\/|^\/api\/img\//.test(u.pathname)) {
        let rh = ''; try { rh = new URL(ref).hostname; } catch (e) {}
        if (rh && rh !== u.hostname && !/(^|\.)goddidexpress\.com$/.test(rh) && !/\.workers\.dev$/.test(rh) && !/(^|\.)(google\.[a-z.]+|bing\.com|facebook\.com|instagram\.com|whatsapp\.com|tiktok\.com|t\.co|twitter\.com)$/.test(rh)) return new Response('Interdit', { status: 403, headers: { 'cache-control': 'no-store' } });
      }
    } catch (e) {}
    let rep; try { rep = await traiter(request, env); } catch (e) { rep = new Response(JSON.stringify({ erreur: 'Erreur du serveur, réessaie.' }), { status: 500, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } }); }
    try { const h = new Headers(rep.headers); for (const k in entetesSecurite) if (!h.has(k)) h.set(k, entetesSecurite[k]); return new Response(rep.body, { status: rep.status, statusText: rep.statusText, headers: h, webSocket: rep.webSocket }); } catch (e) { return rep; }
  },
};
async function traiter(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;

    if (!p.startsWith('/api/')) {
    if (p === '/sitemap.xml') {
      const etat = await lireEtat(env), org = url.origin; let L = [];
      try { const r = await env.ASSETS.fetch(new Request(org + '/products.json')); const j = await r.json(); L = Array.isArray(j) ? j : j.produits || []; } catch (e) {}
      const ids = L.concat(etat.extra || []).map((x) => x.id).filter((id) => /^[A-Za-z0-9_-]{1,40}$/.test(id) && !((etat.prod || {})[id] || {}).cache);
      const urls = [org + '/', org + '/?s=voyages', org + '/?s=groupes', org + '/?s=paniers'].concat(ids.map((id) => org + '/?p=' + id));
      const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + urls.map((u) => '<url><loc>' + attr(u) + '</loc></url>').join('') + '</urlset>';
      return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
    }
      if (p === '/' || p === '/index.html') return servirPageAvecEtat(request, env);
      const rep = await env.ASSETS.fetch(request);
      if (p === '/admin' || p === '/admin.html' || p === '/admin/') {
        const h = new Headers(rep.headers);
        h.set('x-robots-tag', 'noindex, nofollow');
        h.set('cache-control', 'no-store');
        return new Response(rep.body, { status: rep.status, headers: h });
      }
      return rep;
    }

    if (!env.GDE) return json({ erreur: 'Stockage non branché' }, 500);

    /* Données publiques */
    if (p === '/api/state' && request.method === 'GET') return json(await avecHist(env, await lireEtat(env)));

    /* Photos publiques */
    const mi = /^\/api\/img\/([A-Za-z0-9_-]{1,40})$/.exec(p);
    if (mi && request.method === 'GET') {
      const d = await env.GDE.get('img:' + mi[1], 'arrayBuffer');
      if (!d) return new Response('Introuvable', { status: 404 });
      return new Response(d, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=86400' } });
    }

    /* Statut : le mot de passe est-il déjà choisi ? */
    if (p === '/api/statut' && request.method === 'GET') {
      return json({ pret: !!(await lireAuth(env)) });
    }

    /* Choix du mot de passe (une seule fois) */
    if (p === '/api/setup' && request.method === 'POST') {
      if (await lireAuth(env)) return json({ erreur: 'Mot de passe déjà choisi' }, 409);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const mdp = String(b.password || '');
      if (mdp.length < 8) return json({ erreur: 'Au moins 8 caractères' }, 400);
      const salt = rnd(16);
      const auth = { salt, iter: ITER, hash: await pbkdf2(mdp, salt, ITER), secret: rnd(32) };
      await env.GDE.put('auth', JSON.stringify(auth));
      return json({ token: await faireToken(env, auth) });
    }

    /* Face ID : défi puis connexion */
    if (p === '/api/pk/defi' && request.method === 'POST') {
      const f = await freinage(env, request); if (f.bloque) return json({ erreur: 'Trop d\'essais. Réessaie dans 15 minutes.' }, 429);
      const l = await lirePk(env); if (!l.length) return json({ erreur: 'Face ID pas activé' }, 404);
      const ch = b64u(crypto.getRandomValues(new Uint8Array(32)).buffer); await env.GDE.put('pkc:' + ch, '1', { expirationTtl: 120 });
      return json({ challenge: ch, ids: l.map((x) => x.id) });
    }
    if (p === '/api/pk/connexion' && request.method === 'POST') {
      const f = await freinage(env, request); if (f.bloque) return json({ erreur: 'Trop d\'essais. Réessaie dans 15 minutes.' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const auth = await lireAuth(env); if (!auth) return json({ erreur: 'Aucun mot de passe choisi' }, 409);
      if (!(await pkVerifier(env, request, b || {}))) { await env.GDE.put(f.k, String(f.n + 1), { expirationTtl: 900 }); return json({ erreur: 'Face ID refusé' }, 401); }
      return json({ token: await faireToken(env, auth) });
    }
    /* Code à 7 chiffres (secours de Face ID) : 5 essais par adresse, 10 au total par heure */
    if (p === '/api/pin/connexion' && request.method === 'POST') {
      const ip = request.headers.get('cf-connecting-ip') || 'x', ki = 'pinf:' + ip;
      const ni = Number((await env.GDE.get(ki)) || 0), ng = Number((await env.GDE.get('pinfail')) || 0);
      if (ni >= 5 || ng >= 10) return json({ erreur: 'Code bloqué. Entre ton mot de passe.' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const auth = await lireAuth(env); let pn = null; try { pn = JSON.parse((await env.GDE.get('pin')) || 'null'); } catch (e) {}
      if (!auth || !pn) return json({ erreur: 'Code pas activé. Entre ton mot de passe.' }, 404);
      const h = await pbkdf2(String(b.pin || ''), pn.salt, pn.iter);
      if (!/^\d{7}$/.test(String(b.pin || '')) || !egal(h, pn.hash)) {
        await env.GDE.put(ki, String(ni + 1), { expirationTtl: 900 }); await env.GDE.put('pinfail', String(ng + 1), { expirationTtl: 3600 });
        return json({ erreur: 'Code incorrect (' + Math.max(0, 4 - ni) + ' essai(s) restant(s))' }, 401);
      }
      await env.GDE.delete(ki);
      return json({ token: await faireToken(env, auth) });
    }
    /* Connexion */
    if (p === '/api/login' && request.method === 'POST') {
      const f = await freinage(env, request);
      if (f.bloque) return json({ erreur: 'Trop d\'essais. Réessaie dans 15 minutes.' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const auth = await lireAuth(env);
      if (!auth) return json({ erreur: 'Aucun mot de passe choisi' }, 409);
      const h = await pbkdf2(String(b.password || ''), auth.salt, auth.iter);
      if (!egal(h, auth.hash)) {
        await env.GDE.put(f.k, String(f.n + 1), { expirationTtl: 900 });
        return json({ erreur: 'Mot de passe incorrect' }, 401);
      }
      await env.GDE.delete('pinfail'); await env.GDE.delete(f.k);
      return json({ token: await faireToken(env, auth) });
    }

    /* Consultation d'une carte de fidélité par son numéro (public, limité) */
    const mc = /^\/api\/carte\/([A-Za-z0-9-]{4,30})$/.exec(p);
    if (mc && request.method === 'GET') {
      const ip = request.headers.get('cf-connecting-ip') || 'x', k = 'look:' + ip;
      const n = Number((await env.GDE.get(k)) || 0);
      if (n >= 40) return json({ erreur: 'Trop d\'essais' }, 429);
      await env.GDE.put(k, String(n + 1), { expirationTtl: 600 });
      const cartes = await lireListe(env, 'cartes');
      const c = cartes.find((x) => x.code === mc[1].toUpperCase());
      if (!c) return json({ erreur: 'Carte introuvable' }, 404);
      return json({ nom: c.nom, achats: c.achats, parr: c.parr || 0, util: c.util || 0 });
    }


    /* Inscriptions réelles : achats groupés et voyages (public, prénom seulement) */
    if (p === '/api/joins' && request.method === 'GET') {
      const L = await lireListe(env, 'joins'), out = { g: {}, v: {} };
      L.forEach((j) => { const b = out[j.k] || (out[j.k] = {}); const c = b[j.id] || (b[j.id] = { n: 0, last: [] }); c.n++; });
      L.slice().sort((a, b) => b.t - a.t).forEach((j) => { const c = out[j.k][j.id]; if (c.last.length < 3) c.last.push({ nom: j.nom, t: j.t }); });
      return json(out);
    }
    if (p.startsWith('/api/devis/') && request.method === 'GET') {
      const id = p.slice(11); if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return json({ avion: null, bateau: null });
      const t = await env.GDE.get('couts'); let j = {}; try { j = t ? JSON.parse(t) : {}; } catch (e) {}
      const r = j.reglages || {}, c = (j.produits || {})[id], n = (v) => (v === '' || v == null || !isFinite(Number(v)) ? null : Number(v));
      const calc = (mode) => {
        if (!c) return null;
        const cout = n(c.cout), poids = n(c.poids), kg = n(mode === 'bateau' ? r.kgBateau : r.kgAvion), m1 = n(r.m1), dou = n(r.douane) || 0, taux = r.devise === 'CNY' ? n(r.taux) : 1;
        if (cout === null || poids === null || kg === null || m1 === null || taux === null) return null;
        const rendu = (cout * taux + poids * kg) * (1 + dou / 100), st = parseFloat(r.arrondi) || 0.5, arr = (x) => Math.round(Math.round(x / st) * st * 100) / 100;
        const pr = (m) => (n(m) === null ? null : arr(rendu * (1 + n(m) / 100)));
        return [arr(rendu * (1 + m1 / 100)), pr(r.m5), pr(r.m10)];
      };
      return json({ avion: calc('avion'), bateau: calc('bateau') });
    }
    if (p === '/api/avis' && request.method === 'POST') {
      if (limite(request, 'avis', 8)) return json({ erreur: 'Trop d\'essais, réessaie dans une minute.' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const ref = String(b.ref || '').toUpperCase().replace(/[^A-Z0-9-]/g, ''), tx = txt(b.txt, 400), nom = txt(b.nom, 40);
      if (tx.length < 8) return json({ erreur: 'Écris au moins une phrase.' }, 400);
      const L = await lireListe(env, 'avisv');
      if (!ref) {
        /* avis ouvert à tous : en attente de ton accord dans l'admin, marqué « non vérifié » */
        if (!nom) return json({ erreur: 'Écris ton prénom.' }, 400);
        if (L.filter((x) => !x.ref).length >= 60) return json({ erreur: 'Trop d\'avis en attente pour le moment. Réessaie demain.' }, 429);
        L.push({ ref: '', nom, txt: tx, t: Date.now() }); await env.GDE.put('avisv', JSON.stringify(L.slice(-200)));
        return json({ ok: true });
      }
      const cmds = await lireListe(env, 'cmds'), c = cmds.find((x) => x.ref === ref);
      if (!c) return json({ erreur: 'Référence inconnue.' }, 404);
      if (c.cran < 6) return json({ erreur: 'Tu pourras donner ton avis quand ton colis sera livré.' }, 409);
      if (L.some((x) => x.ref === ref)) return json({ erreur: 'Tu as déjà donné ton avis. Merci !' }, 409);
      L.push({ ref, nom: nom || c.nom, txt: tx, t: Date.now() }); await env.GDE.put('avisv', JSON.stringify(L.slice(-200)));
      return json({ ok: true });
    }
    /* Recherche par photo (public) : la photo est regardée par l'IA, rien n'est gardé. Limites strictes, jamais bloquant. */
    if (p === '/api/ia-cherche' && request.method === 'POST') {
      if (!env.AI) return json({ ok: false, raison: 'ia-indisponible' });
      if (limite(request, 'iach', 4)) return json({ ok: false, raison: 'trop-vite' }, 429);
      const ipc = request.headers.get('cf-connecting-ip') || 'x', jk = 'iach:' + ipc + ':' + new Date().toISOString().slice(0, 10), nj = Number((await env.GDE.get(jk)) || 0);
      if (nj >= 15) return json({ ok: false, raison: 'limite-jour' }, 429);
      const buf = new Uint8Array(await request.arrayBuffer());
      if (!buf.length || buf.length > 900000) return json({ ok: false, raison: 'photo' }, 413);
      await env.GDE.put(jk, String(nj + 1), { expirationTtl: 90000 });
      return json(await analyserPhoto(env, buf));
    }
    if (p === '/api/demande' && request.method === 'POST') {
      const ip = request.headers.get('cf-connecting-ip') || 'x', rk = 'dm:' + ip, n0 = Number((await env.GDE.get(rk)) || 0);
      if (n0 >= 5) return json({ erreur: 'Tu as déjà envoyé plusieurs demandes. Réessaie dans une heure ou écris sur WhatsApp.' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const nom = txt(b.nom, 60), tel = txt(b.tel, 30).replace(/[^0-9+ ]/g, ''), tx = txt(b.txt, 600), lien = txt(b.lien, 300), qte = txt(b.qte, 20), bud = txt(b.bud, 20), mar = ['Chine', 'Dubaï', 'Turquie', 'Tous les marchés'].includes(b.mar) ? b.mar : '', pre = b.pre === true, voy = txt(b.voy, 90), act = txt(b.act, 40), freq = ['Une fois', 'Chaque mois', 'Chaque semaine'].includes(b.freq) ? b.freq : '';
      if (lien && !/^https?:\/\/\S+$/i.test(lien)) return json({ erreur: 'Le lien doit commencer par http ou https.' }, 400);
      if (!nom || tel.replace(/\D/g, '').length < 8) return json({ erreur: 'Écris ton prénom et ton numéro WhatsApp.' }, 400);
      let photo = '', id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const m = typeof b.photo === 'string' ? b.photo.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/) : null;
      if (b.photo && !m) return json({ erreur: 'Photo non acceptée.' }, 400);
      if (!tx && !lien && !m) return json({ erreur: 'Envoie au moins une photo, un lien ou une description.' }, 400);
      if (m) { if (m[1].length > 600000) return json({ erreur: 'Photo trop grande.' }, 413); const bin = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)); await env.GDE.put('img:' + id, bin, { expirationTtl: 90 * 86400 }); photo = '/api/img/' + id; }
      await env.GDE.put(rk, String(n0 + 1), { expirationTtl: 3600 });
      const L = await lireListe(env, 'demandes');
      let ref = ''; if (b.commande === true) { const al = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', d0 = new Date(), yy = String(d0.getFullYear()).slice(2) + String(d0.getMonth() + 1).padStart(2, '0'); for (let z = 0; z < 20; z++) { ref = 'GDE-' + yy + '-' + Array.from(crypto.getRandomValues(new Uint8Array(4)), (v) => al[v % al.length]).join(''); if (!L.some((x) => x.ref === ref)) break; } }
      const tot = b.commande === true ? Math.max(0, Math.min(1e6, Math.round(Number(b.tot) * 100) / 100 || 0)) : 0, ac = b.commande === true ? Math.max(0, Math.min(tot || 1e6, Math.round(Number(b.ac) * 100) / 100 || 0)) : 0;
      L.push({ id, nom, tel, txt: tx, mode: b.mode === 'bateau' ? 'bateau' : 'avion', orig: ['Chine', 'Dubaï', 'Istanbul', 'Stock'].includes(b.orig) ? b.orig : '', lien, photo, qte, bud, mar, pre, voy, act, freq, ref, tot, ac, t: Date.now(), vu: false });
      await env.GDE.put('demandes', JSON.stringify(L.slice(-300))); await toucher(env); return json({ ok: true, ref });
    }
    /* Votes du catalogue communautaire : un vote par personne et par produit */
    if (p === '/api/votes' && request.method === 'GET') {
      const t = env.GDE ? await env.GDE.get('votes') : null; let v = {}; try { v = t ? JSON.parse(t) : {}; } catch (e) {}
      return new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=30' } });
    }
    if (p === '/api/vote' && request.method === 'POST') {
      if (limite(request, 'vote', 15)) return json({ erreur: 'Trop de votes, réessaie dans une minute.' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const id = String(b && b.id || ''); if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || !env.GDE) return json({ erreur: 'Vote refusé' }, 400);
      const ip = request.headers.get('cf-connecting-ip') || 'x', kv = 'vt:' + ip + ':' + id, kn = 'vtn:' + ip;
      const t = await env.GDE.get('votes'); let v = {}; try { v = t ? JSON.parse(t) : {}; } catch (e) {}
      if (await env.GDE.get(kv)) return json({ ok: true, deja: true, n: v[id] || 0 });
      const nj = Number((await env.GDE.get(kn)) || 0); if (nj >= 30) return json({ erreur: 'Trop de votes aujourd\'hui.' }, 429);
      if (!(id in v) && Object.keys(v).length >= 800) return json({ erreur: 'Vote refusé' }, 400);
      v[id] = (v[id] || 0) + 1; await env.GDE.put('votes', JSON.stringify(v));
      await env.GDE.put(kv, '1', { expirationTtl: 30 * 86400 }); await env.GDE.put(kn, String(nj + 1), { expirationTtl: 86400 });
      return json({ ok: true, n: v[id] });
    }
    if (p === '/api/clic' && request.method === 'POST') {
      if (limite(request, 'clic', 40)) return new Response(null, { status: 204 });
      let b; try { b = await lireObjet(request); } catch (e) { return new Response(null, { status: 204 }); }
      const id = String(b && b.id || '').slice(0, 60); if (!id || /[<>"]/.test(id) || !env.GDE) return new Response(null, { status: 204 });
      ATT.clic[id] = (ATT.clic[id] || 0) + 1;
      if (Date.now() - ATT.tc > 120000) {
        ATT.tc = Date.now(); const att = ATT.clic; ATT.clic = {};
        const t = await env.GDE.get('clics'); let c = {}; try { c = t ? JSON.parse(t) : {}; } catch (e) {}
        for (const k in att) { if (!(k in c) && Object.keys(c).length >= 600) continue; c[k] = (c[k] || 0) + att[k]; }
        await env.GDE.put('clics', JSON.stringify(c));
      }
      return new Response(null, { status: 204 });
    }
    if (p === '/api/vue' && request.method === 'POST') {
      if (limite(request, 'vue', 20)) return new Response(null, { status: 204 });
      let b; try { b = await lireObjet(request); } catch (e) { return new Response(null, { status: 204 }); }
      const jour = new Date().toISOString().slice(0, 10), d0 = ATT.vue[jour] || (ATT.vue[jour] = { v: 0, u: 0 }); d0.v++; if (b && b.n === true) d0.u++;
      if (Date.now() - ATT.tv > 120000) {
        ATT.tv = Date.now(); const att = ATT.vue; ATT.vue = {};
        const t = await env.GDE.get('vues'); let v = {}; try { v = t ? JSON.parse(t) : {}; } catch (e) {}
        for (const j in att) { const d = v[j] || (v[j] = { v: 0, u: 0 }); d.v += att[j].v; d.u += att[j].u; }
        Object.keys(v).sort().slice(0, Math.max(0, Object.keys(v).length - 60)).forEach((k) => delete v[k]);
        await env.GDE.put('vues', JSON.stringify(v));
      }
      return new Response(null, { status: 204 });
    }
    if (p === '/api/join' && request.method === 'POST') {
      const ip = request.headers.get('cf-connecting-ip') || 'x', rk = 'jn:' + ip;
      const nrl = Number((await env.GDE.get(rk)) || 0);
      if (nrl >= 20) return json({ erreur: 'Trop d\'essais, réessaie dans quelques minutes' }, 429);
      await env.GDE.put(rk, String(nrl + 1), { expirationTtl: 600 });
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const k = b.k === 'v' ? 'v' : b.k === 'g' ? 'g' : '', id = String(b.id || '');
      const nom = String(b.nom || '').trim().replace(/\s+/g, ' ');
      if (!k || !/^[A-Za-z0-9_-]{1,20}$/.test(id)) return json({ erreur: 'Demande invalide' }, 400);
      if (!/^[\p{L}][\p{L} '’-]{1,29}$/u.test(nom)) return json({ erreur: 'Écris ton prénom (2 à 30 lettres)' }, 400);
      const etat = await lireEtat(env), L = await lireListe(env, 'joins'), now = Date.now(), jour = new Date().toISOString().slice(0, 10);
      const cible = k === 'g' ? (etat.grp || []).find((g) => g.id === id && g.on && g.nom && g.fin > now) : (etat.voy || []).find((v) => v.id === id && v.on !== false && v.orig && v.etat !== 'arrive' && v.etat !== 'route' && (!v.dep || v.dep > jour));
      if (!cible) return json({ erreur: 'Ce groupe ou ce voyage est fermé' }, 409);
      const deja = L.filter((j) => j.k === k && j.id === id);
      const total = (k === 'g' ? Number(cible.n) || 0 : 0) + deja.length;
      if (cible.max > 0 && total >= cible.max) return json({ erreur: 'Complet' }, 409);
      if (deja.some((j) => j.ip === ip)) return json({ erreur: 'Tu es déjà inscrit', n: total }, 409);
      L.push({ k, id, nom, t: now, ip });
      await env.GDE.put('joins', JSON.stringify(L.slice(-3000)));
      return json({ ok: true, n: total + 1 });
    }

    const finTel = (t) => String(t || '').replace(/\D/g, '').slice(-9);
    const NOMS_ET = { achat: ['Demande reçue', 'Devis envoyé', 'Acompte reçu', 'Acheté chez le fournisseur', 'En transit', 'Arrivé à Kinshasa', 'Livré'], expedition: ['Demande reçue', 'Devis envoyé', 'Acompte reçu', 'Colis reçu chez nous', 'En transit', 'Arrivé à Kinshasa', 'Livré'], stock: ['Commande confirmée', 'Produit préparé', 'Remis au client'] };
    const ajouterMsgs = async (env2, arr) => { if (!arr.length) return; let M = await lireListe(env2, 'msgs'); M = M.concat(arr).slice(-800); await env2.GDE.put('msgs', JSON.stringify(M)); await toucher(env2); };
    const espaceDe = (L, tel, CA, MS) => ({ msgs: (MS || []).filter((m) => m.tel === tel).slice(-15).reverse().map((m) => ({ txt: m.txt, t: m.t, ref: m.ref || '', ph: m.ph || '' })), carte: (() => { const k = (CA || []).find((x) => finTel(x.tel) === tel); return k ? { code: k.code, achats: k.achats || 0 } : null; })(), nom: (L.find((x) => finTel(x.tel) === tel) || {}).nom || '', cmds: L.filter((x) => finTel(x.tel) === tel).map((x) => ({ ref: x.ref, prod: x.prod, cran: x.cran, typ: x.typ || 'achat', orig: x.orig || 'Chine', maj: x.maj, pay: !(Number(x.total) > 0) ? 'na' : Number(x.paye) >= Number(x.total) ? 'ok' : Number(x.paye) > 0 ? 'part' : 'non' })) });
    /* Espace client : une référence + le téléphone de la commande donnent toutes les commandes du même client */
    /* Statut d'un client par téléphone : code de parrainage validé, membre du Club VIP */
    if (p === '/api/mon-statut' && request.method === 'POST') {
      if (limite(request, 'monst', 12)) return json({ erreur: 'Trop d\'essais' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const tl = finTel(b.tel); if (tl.length < 8) return json({ parrain: '', vip: false });
      const pr = (await lireListe(env, 'parrains')).find((x) => finTel(x.tel) === tl);
      return json({ parrain: pr ? pr.code : '', vip: (await lireListe(env, 'vips')).some((x) => finTel(x.tel) === tl) });
    }
    /* Code de livraison : seulement pour le client qui donne la bonne référence ET le bon téléphone */
    if (p === '/api/mon-code' && request.method === 'POST') {
      if (limite(request, 'moncode', 8)) return json({ erreur: 'Trop d\'essais, réessaie dans une minute.' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const ref = String(b.ref || '').toUpperCase().replace(/[^A-Z0-9-]/g, ''), tel = finTel(b.tel);
      const c = (await lireListe(env, 'cmds')).find((x) => x.ref === ref);
      if (!c || tel.length < 8 || finTel(c.tel) !== tel) return json({ erreur: 'Ce numéro n\'est pas relié à cette commande.' }, 404);
      return json({ code: c.cl || '' });
    }
    /* Le client valide la photo de son produit, ou demande un changement (référence + téléphone) */
    if (p === '/api/cmd-qc' && request.method === 'POST') {
      if (limite(request, 'cmdqc', 8)) return json({ erreur: 'Trop d\'essais, réessaie dans une minute.' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const ref = String(b.ref || '').toUpperCase().replace(/[^A-Z0-9-]/g, ''), tel = finTel(b.tel), choix = b.choix === 'non' ? 'non' : 'ok';
      const L = await lireListe(env, 'cmds'), c = L.find((x) => x.ref === ref);
      if (!c || tel.length < 8 || finTel(c.tel) !== tel) return json({ erreur: 'Référence ou téléphone incorrect.' }, 404);
      const Q = await lireQc(env); Q[ref] = { c: choix, t: Date.now() };
      const ks = Object.keys(Q); if (ks.length > 1500) delete Q[ks[0]];
      await env.GDE.put('qc', JSON.stringify(Q)); return json({ ok: true, qc: choix });
    }
    /* Estimation du prix rendu à Kinshasa : seul le total est donné, jamais les marges */
    if (p === '/api/estimer' && request.method === 'POST') {
      if (limite(request, 'est', 30)) return json({ erreur: 'Trop d\'essais' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const t = await env.GDE.get('couts'); let j = {}; try { j = t ? JSON.parse(t) : {}; } catch (e) {}
      const r = j.reglages || {}, nb = (v) => (v === '' || v == null || !isFinite(Number(v)) ? null : Number(v));
      const prix = nb(b.prix), kg = nb(b.kg), qte = Math.max(1, Math.min(10000, Math.round(nb(b.qte) || 1))), bateau = b.mode === 'bateau';
      if (prix === null || kg === null || prix <= 0 || kg <= 0 || prix > 1e6 || kg > 1e5) return json({ erreur: 'Entre le prix et le poids.' }, 400);
      const tk = nb(bateau ? r.kgBateau : r.kgAvion), m1 = nb(r.m1), m5 = nb(r.m5), m10 = nb(r.m10), dou = nb(r.douane) || 0;
      const taux = b.dev === 'CNY' ? nb(r.taux) : 1;
      if (tk === null || m1 === null || taux === null) return json({ ok: false, raison: 'tarifs' });
      const m = qte >= 10 && m10 !== null ? m10 : qte >= 5 && m5 !== null ? m5 : m1;
      const base = prix * taux, tr = kg * tk, rendu = base + tr + (base + tr) * dou / 100, unit = Math.round(rendu * (1 + m / 100) * 100) / 100;
      return json({ ok: true, unit, total: Math.round(unit * qte * 100) / 100, qte });
    }
    /* Le client déclare son paiement mobile money depuis le site : l'admin vérifie puis confirme */
    if (p === '/api/paiement' && request.method === 'POST') {
      if (limite(request, 'paiem', 6)) return json({ erreur: 'Trop d\'essais, réessaie dans une minute.' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const ref = String(b.ref || '').toUpperCase().replace(/[^A-Z0-9-]/g, ''), de = String(b.de || '').replace(/[^\d+ ]/g, '').trim().slice(0, 20);
      const code = String(b.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 30), op = String(b.op || '').slice(0, 30), montant = Number(String(b.montant || '').replace(',', '.'));
      const cible = (await cmdsEtDemandes(env)).filter((x) => x.ref === ref)[0];
      if (!cible) return json({ erreur: 'Référence introuvable. Vérifie-la.' }, 404);
      if (de.replace(/\D/g, '').length < 8) return json({ erreur: 'Écris le numéro qui a payé.' }, 400);
      if (code.length < 4) return json({ erreur: 'Écris le code de la transaction (reçu par SMS).' }, 400);
      if (!isFinite(montant) || montant <= 0 || montant > 100000) return json({ erreur: 'Écris le montant payé.' }, 400);
      let P = await lireListe(env, 'paiements');
      if (P.some((x) => x.code === code)) return json({ erreur: 'Ce code a déjà été déclaré.' }, 409);
      P.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ref, op, de, code, montant: Math.round(montant * 100) / 100, att: Number(cible.att) > 0 ? Number(cible.att) : null, t: Date.now(), st: 'attente' });
      await env.GDE.put('paiements', JSON.stringify(P.slice(-600))); await toucher(env); return json({ ok: true });
    }
    if (p === '/api/mes-commandes' && request.method === 'POST') {
      if (limite(request, 'mescmd', 8)) return json({ erreur: 'Trop d\'essais, réessaie dans une minute.' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const ref = String(b.ref || '').toUpperCase().replace(/[^A-Z0-9-]/g, ''), tel = finTel(b.tel);
      const L = await cmdsEtDemandes(env), MS = await lireListe(env, 'msgs');
      const aCmd = L.some((x) => finTel(x.tel) === tel), aMsg = MS.some((m) => m.tel === tel);
      if (tel.length < 8 || (!aCmd && !aMsg) || (ref && !L.some((x) => x.ref === ref && finTel(x.tel) === tel))) return json({ erreur: 'Aucune commande avec ce numéro.' }, 404);
      const rep = espaceDe(L, tel, await lireListe(env, 'cartes'), MS);
      if (!rep.nom) { const mb = (await lireListe(env, 'parrains')).find((x) => finTel(x.tel) === tel); rep.nom = mb ? mb.nom : ''; }
      return json(rep);
    }

    if (p === '/api/client/defi' && request.method === 'POST') {
      if (limite(request, 'cdefi', 12)) return json({ erreur: 'Trop d\'essais' }, 429);
      const ch = b64u(crypto.getRandomValues(new Uint8Array(32)).buffer); await env.GDE.put('pkc:' + ch, '1', { expirationTtl: 120 });
      return json({ challenge: ch });
    }
    if (p === '/api/client/pk-enregistrer' && request.method === 'POST') {
      if (limite(request, 'cpke', 6)) return json({ erreur: 'Trop d\'essais, réessaie dans une minute.' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const ref = String(b.ref || '').toUpperCase().replace(/[^A-Z0-9-]/g, ''), tel = finTel(b.tel);
      const L = await cmdsEtDemandes(env);
      if (tel.length < 8 || !L.some((x) => finTel(x.tel) === tel) || (ref && !L.some((x) => x.ref === ref && finTel(x.tel) === tel))) return json({ erreur: 'Aucune commande avec ce numéro.' }, 404);
      const id = String(b.id || ''), pub = String(b.pub || '');
      if (!/^[A-Za-z0-9_-]{16,300}$/.test(id) || !/^[A-Za-z0-9+/=]{60,200}$/.test(pub)) return json({ erreur: 'Données invalides' }, 400);
      try { await crypto.subtle.importKey('spki', unb64(pub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']); } catch (e) { return json({ erreur: 'Clé non acceptée' }, 400); }
      let K = []; try { const t = await env.GDE.get('cpk'); K = t ? JSON.parse(t) : []; } catch (e) { K = []; }
      if (!Array.isArray(K)) K = [];
      K = K.filter((x) => x.id !== id);
      const miens = K.filter((x) => x.tel === tel); if (miens.length >= 3) K = K.filter((x) => x !== miens[0]);
      K.push({ id, pub, tel, t: Date.now() }); if (K.length > 3000) K = K.slice(-3000);
      await env.GDE.put('cpk', JSON.stringify(K)); return json({ ok: true });
    }
    if (p === '/api/client/pk-connexion' && request.method === 'POST') {
      if (limite(request, 'cpkc', 10)) return json({ erreur: 'Trop d\'essais, réessaie dans une minute.' }, 429);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      let K = []; try { const t = await env.GDE.get('cpk'); K = t ? JSON.parse(t) : []; } catch (e) { K = []; }
      const k = Array.isArray(K) ? K.find((x) => x.id === b.id) : null;
      if (!k || !(await pkVerifier(env, request, b, K))) return json({ erreur: 'Face ID refusé' }, 401);
      return json(espaceDe(await cmdsEtDemandes(env), k.tel, await lireListe(env, 'cartes'), await lireListe(env, 'msgs')));
    }

    /* Marqueur de dernière modification (public) : permet au Suivi de se mettre à jour seul, sans surcharge */
    if (p === '/api/maj' && request.method === 'GET') return json({ t: (await env.GDE.get('maj')) || '0' });

    /* Position d'un colis par sa référence (public, limité) : seulement prénom, produit, étape */
    const mm = /^\/api\/cmd\/([A-Za-z0-9-]{4,30})$/.exec(p);
    if (mm && request.method === 'GET') {
      const ip = request.headers.get('cf-connecting-ip') || 'x', k = 'look:' + ip;
      const n = Number((await env.GDE.get(k)) || 0);
      if (n >= 40) return json({ erreur: 'Trop d\'essais' }, 429);
      await env.GDE.put(k, String(n + 1), { expirationTtl: 600 });
      const c = (await cmdsEtDemandes(env)).find((x) => x.ref === mm[1].toUpperCase());
      if (!c) return json({ erreur: 'Référence introuvable' }, 404);
      return json({ msgs: (await lireListe(env, 'msgs')).filter((m) => m.ref === c.ref).slice(-10).reverse().map((m) => ({ txt: m.txt, t: m.t, ph: m.ph || '' })), ref: c.ref, lieu: c.lieu || '', liv: c.liv && (c.liv.nom || c.liv.heure) ? { nom: String(c.liv.nom || ''), tel: String(c.liv.tel || ''), heure: String(c.liv.heure || '') } : null, total: Number(c.total) || 0, paye: Number(c.paye) || 0, att: Number(c.att) || 0, nom: c.nom, prod: c.prod, cran: c.cran, mode: c.mode, orig: c.orig || 'Chine', typ: c.typ || 'achat', ou: c.ou || '', arr: c.arr, lim: c.lim || '', maj: c.maj, pr: c.pr || [], dts: c.dts || [], qc: ((await lireQc(env))[c.ref] || {}).c || '', pays: (await lireListe(env, 'paiements')).filter((x) => x.ref === c.ref).slice(-8).reverse().map((x) => ({ montant: x.montant, op: x.op || '', t: x.t, st: x.st })), pay: (await lireListe(env, 'paiements')).filter((x) => x.ref === c.ref).slice(-1).map((x) => ({ st: x.st, montant: x.montant }))[0] || null });
    }

    /* Tout ce qui suit demande d'être connecté */
    if (!(await verifierToken(env, request))) return json({ erreur: 'Connexion requise' }, 401);
    if (p === '/api/pin/definir' && request.method === 'POST') {
      { const x = await mdpOk(env, request); if (x) return x; }
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const pin = String(b.pin || ''); if (!/^\d{7}$/.test(pin)) return json({ erreur: 'Le code doit avoir exactement 7 chiffres' }, 400);
      const salt = rnd(16); await env.GDE.put('pin', JSON.stringify({ salt, iter: ITER, hash: await pbkdf2(pin, salt, ITER) })); await env.GDE.delete('pinfail');
      return json({ ok: true });
    }
    if (p === '/api/pin/retirer' && request.method === 'POST') { await env.GDE.delete('pin'); return json({ ok: true }); }
    if (p === '/api/pk/enregistrer' && request.method === 'POST') {
      { const x = await mdpOk(env, request); if (x) return x; }
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const id = String(b.id || ''), pub = String(b.pub || '');
      if (!/^[A-Za-z0-9_-]{16,300}$/.test(id) || !/^[A-Za-z0-9+/=]{60,200}$/.test(pub)) return json({ erreur: 'Données invalides' }, 400);
      try { await crypto.subtle.importKey('spki', unb64(pub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']); } catch (e) { return json({ erreur: 'Clé non acceptée' }, 400); }
      let l = (await lirePk(env)).filter((x) => x.id !== id); if (l.length >= 5) return json({ erreur: '5 appareils au maximum' }, 400);
      l.push({ id, pub, nom: txt(b.nom, 40) || 'Appareil', t: Date.now() }); await env.GDE.put('passkeys', JSON.stringify(l));
      return json({ ok: true });
    }
    if (p === '/api/pk/liste' && request.method === 'GET') return json({ appareils: (await lirePk(env)).map((x) => ({ id: x.id, nom: x.nom, t: x.t })) });
    if (p === '/api/pk/retirer' && request.method === 'POST') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      await env.GDE.put('passkeys', JSON.stringify((await lirePk(env)).filter((x) => x.id !== String(b.id || '')))); return json({ ok: true });
    }


    if (p === '/api/moi') return json({ ok: true });

    /* Reconnaissance de photo : propose un nom et une petite description (admin seulement). Jamais bloquant. */
    if (p === '/api/ia-produit' && request.method === 'POST') {
      if (!env.AI) return json({ ok: false, raison: 'ia-indisponible' });
      if (limite(request, 'iaprod', 20)) return json({ ok: false, raison: 'trop-vite' }, 429);
      const buf = new Uint8Array(await request.arrayBuffer());
      if (!buf.length || buf.length > 900000) return json({ ok: false, raison: 'photo' }, 413);
      const r = await analyserPhoto(env, buf);
      return json(r);
    }

    if (p === '/api/state' && request.method === 'PUT') {
      const len = Number(request.headers.get('content-length') || 0);
      if (len > 400000) return json({ erreur: 'Trop volumineux' }, 413);
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const ancien = await lireEtat(env);
      const propre = nettoyer({ ...b, rev: Math.max(nombre(b.rev), nombre(ancien.rev)) });
      /* Numéros, adresses, e-mails : changer ça redemande le mot de passe */
      const sens = (o) => JSON.stringify([o.mail, o.contacts, o.wanum, o.pay]);
      if (sens(propre) !== sens(nettoyer({ ...ancien }))) {
        const f = await freinage(env, request); if (f.bloque) return json({ erreur: 'Trop d\'essais. Réessaie dans 15 minutes.' }, 429);
        const auth = await lireAuth(env); const c = request.headers.get('x-confirm') || '';
        if (!c) return json({ erreur: 'Mot de passe demandé pour changer les numéros, adresses et e-mails.', mdp: true }, 403);
        if (!auth || !egal(await pbkdf2(c, auth.salt, auth.iter), auth.hash)) { await env.GDE.put(f.k, String(f.n + 1), { expirationTtl: 900 }); return json({ erreur: 'Mot de passe incorrect', mdp: true }, 403); }
      }
      await env.GDE.put('state', JSON.stringify(propre)); await majHist(env, propre);
      return json(propre);
    }

    if (mi && request.method === 'PUT') {
      const d = await request.arrayBuffer();
      if (d.byteLength < 100 || d.byteLength > 2500000) return json({ erreur: 'Photo trop grande ou vide' }, 413);
      const u = new Uint8Array(d);
      if (!(u[0] === 0xff && u[1] === 0xd8)) return json({ erreur: 'Photo JPEG attendue' }, 415);
      await env.GDE.put('img:' + mi[1], d);
      return json({ ok: true });
    }

    if (p === '/api/cartes' && request.method === 'GET') return json({ cartes: await lireListe(env, 'cartes') });
    if (p === '/api/cartes' && request.method === 'PUT') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const vues = new Set();
      const propre = (Array.isArray(b.cartes) ? b.cartes : []).slice(0, 3000).map((c) => ({
        code: String(c.code || '').toUpperCase(), nom: txt(c.nom, 40), achats: Math.max(0, Math.min(999, Math.round(nombre(c.achats)))), maj: nombre(c.maj, Date.now()),
        tel: txt(c.tel, 30), parrain: String(c.parrain || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 30), parr: Math.max(0, Math.min(999, Math.round(nombre(c.parr)))), util: Math.max(0, Math.min(99999, Math.round(nombre(c.util)))), bonus: c.bonus === true,
      })).filter((c) => /^[A-Z0-9-]{4,30}$/.test(c.code) && !vues.has(c.code) && vues.add(c.code));
      const avantC = await lireListe(env, 'cartes');
      await env.GDE.put('cartes', JSON.stringify(propre));
      await ajouterMsgs(env, propre.filter((c) => c.tel && finTel(c.tel).length >= 8 && !avantC.some((x) => x.code === c.code)).map((c) => ({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), tel: finTel(c.tel), ref: '', txt: 'Ta carte de membre GOD DID EXPRESS est prête : ' + c.code + '. Entre ce numéro dans la section Fidélité.', t: Date.now(), auto: true })));
      return json({ cartes: propre });
    }


    if (p === '/api/joins/all' && request.method === 'GET') return json({ joins: (await lireListe(env, 'joins')).map((j) => ({ k: j.k, id: j.id, nom: j.nom, t: j.t, m: !!j.m })) });
    if (p === '/api/joins/all' && request.method === 'POST') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      let L = await lireListe(env, 'joins');
      if (b.action === 'add') {
        const k = b.k === 'v' ? 'v' : 'g', id = String(b.id || ''), nom = String(b.nom || '').trim().slice(0, 30);
        if (!/^[A-Za-z0-9_-]{1,20}$/.test(id) || nom.length < 2) return json({ erreur: 'Prénom ou cible manquant' }, 400);
        L.push({ k, id, nom, t: Date.now(), m: true, ip: 'admin' });
      } else if (b.action === 'clear') {
        L = L.filter((j) => !(j.k === b.k && j.id === b.id));
      } else if (b.action === 'del') {
        L = L.filter((j) => !(j.k === b.k && j.id === b.id && j.t === b.t && j.nom === b.nom));
      } else return json({ erreur: 'Action inconnue' }, 400);
      await env.GDE.put('joins', JSON.stringify(L.slice(-3000)));
      return json({ joins: L.map((j) => ({ k: j.k, id: j.id, nom: j.nom, t: j.t, m: !!j.m })) });
    }
    if (p === '/api/vues' && request.method === 'GET') {
      const t = await env.GDE.get('vues'); let v = {}; try { v = t ? JSON.parse(t) : {}; } catch (e) {}
      return json({ vues: v });
    }
    if (p === '/api/clics' && request.method === 'GET') {
      const t = await env.GDE.get('clics'); let c = {}; try { c = t ? JSON.parse(t) : {}; } catch (e) {}
      return json({ clics: c });
    }

    if (p === '/api/avisv' && request.method === 'GET') return json({ avis: await lireListe(env, 'avisv') });
    if (p === '/api/avisv' && request.method === 'PUT') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const L = (Array.isArray(b.avis) ? b.avis : []).slice(0, 200).map((a) => ({ ref: String(a.ref || '').slice(0, 30), nom: txt(a.nom, 40), txt: txt(a.txt, 400), t: nombre(a.t) }));
      await env.GDE.put('avisv', JSON.stringify(L)); return json({ avis: L });
    }
    if (p === '/api/partenaires' && request.method === 'GET') return json({ parts: await lireListe(env, 'parts') });
    if (p === '/api/partenaires' && request.method === 'PUT') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const vus = new Set(), TY = ['influenceur', 'equipe', 'marque', 'commercant', 'star'];
      const propre = (Array.isArray(b.parts) ? b.parts : []).slice(0, 100).map((x) => ({ nom: txt(x.nom, 40), typ: TY.includes(x.typ) ? x.typ : 'influenceur', code: txt(x.code, 30).toUpperCase().replace(/[^A-Z0-9_-]/g, ''), com: Math.max(0, Math.min(50, nombre(x.com))), tel: txt(x.tel, 30) })).filter((x) => x.code && !vus.has(x.code) && vus.add(x.code));
      await env.GDE.put('parts', JSON.stringify(propre)); return json({ parts: propre });
    }
    if (p === '/api/cmds' && request.method === 'GET') return json({ cmds: await lireListe(env, 'cmds'), qc: await lireQc(env) });
    /* Livraison confirmée avec le code que le client donne au livreur */
    if (p === '/api/livrer' && request.method === 'POST') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const ref = String(b.ref || '').toUpperCase().replace(/[^A-Z0-9-]/g, ''), code = String(b.code || '').replace(/\D/g, '');
      const L = await lireListe(env, 'cmds'), c = L.find((x) => x.ref === ref);
      if (!c) return json({ erreur: 'Commande introuvable.' }, 404);
      if (!c.cl || code !== c.cl) return json({ erreur: 'Code incorrect. Demande-le de nouveau au client.' }, 400);
      const fin = c.typ === 'stock' ? 4 : 7, jour = new Date().toISOString().slice(0, 10);
      c.cran = fin; c.maj = jour; c.dts = Array.isArray(c.dts) ? c.dts.slice(0, 8) : []; while (c.dts.length < fin) c.dts.push(''); c.dts[fin - 1] = jour;
      await env.GDE.put('cmds', JSON.stringify(L)); await toucher(env);
      const tl = finTel(c.tel); if (tl.length >= 8) await ajouterMsgs(env, [{ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), tel: tl, ref: c.ref, txt: 'Ta commande ' + c.ref + ' est livrée, code vérifié. Merci pour ta confiance !', t: Date.now(), auto: true }]);
      return json({ ok: true, cmds: L });
    }
    /* Validation d'une demande de code de parrainage ou d'adhésion au Club VIP : le code et le message partent tout de suite */
    if (p === '/api/valider' && request.method === 'POST') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const D = await lireListe(env, 'demandes'), d = D.find((x) => x.id === String(b.id || '')), type = b.type === 'vip' ? 'vip' : 'parrain', tl = d ? finTel(d.tel) : '';
      if (!d || tl.length < 8 || !d.nom) return json({ erreur: 'Demande introuvable ou sans téléphone.' }, 404);
      const P = await lireListe(env, 'parrains'); let pr = P.find((x) => finTel(x.tel) === tl);
      if (!pr) {
        const base = codeParrainSrv(d.nom) || 'GDE', pris = new Set(P.map((x) => x.code)); let code = base, k = 0;
        while (pris.has(code)) { k++; code = base + String.fromCharCode(65 + ((k - 1) % 26)) + (k > 26 ? String(Math.floor((k - 1) / 26)) : ''); }
        pr = { code, nom: txt(d.nom, 60), tel: d.tel, t: Date.now() }; P.push(pr);
        await env.GDE.put('parrains', JSON.stringify(P.slice(-2000)));
      }
      let msg;
      if (type === 'vip') {
        const V = await lireListe(env, 'vips');
        if (!V.some((x) => finTel(x.tel) === tl)) { V.push({ nom: txt(d.nom, 60), tel: d.tel, act: txt(d.act, 40), code: pr.code, t: Date.now() }); await env.GDE.put('vips', JSON.stringify(V.slice(-2000))); }
        msg = 'Bienvenue au Club grossiste VIP, ' + txt(d.nom, 60) + '. Ton code membre : ' + pr.code + '. Ton niveau monte avec tes commandes livrées : Bronze dès la première. Avantages : prix de gros dès 5 pièces, priorité sur les nouveaux arrivages.';
      } else {
        msg = 'Ton code de parrainage : ' + pr.code + '. Partage-le à tes amis : pour chaque ami qui commande avec ton code, tu as 5 % de réduction sur ta prochaine commande. Tu le retrouves aussi dans la page Membre.';
      }
      await ajouterMsgs(env, [{ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), tel: tl, ref: '', txt: msg, t: Date.now(), auto: true }]);
      d.vu = true; await env.GDE.put('demandes', JSON.stringify(D)); await toucher(env);
      return json({ ok: true, code: pr.code });
    }
    if (p === '/api/msg' && request.method === 'POST') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const tl = finTel(b.tel), tx = txt(b.txt, 400), ph = /^\/api\/img\/[A-Za-z0-9_-]{1,40}(\?v=\d+)?$/.test(String(b.ph || '')) ? String(b.ph) : '';
      if (tl.length < 8 || (!tx && !ph)) return json({ erreur: 'Numéro, message ou photo manquant.' }, 400);
      await ajouterMsgs(env, [{ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), tel: tl, ref: String(b.ref || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 30), txt: tx || 'Nouvelle photo de ta commande.', ph, t: Date.now(), auto: false }]);
      return json({ ok: true });
    }
    if (p === '/api/cmds' && request.method === 'PUT') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const vues = new Set(), dt = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
      const propre = (Array.isArray(b.cmds) ? b.cmds : []).slice(0, 400).map((c) => ({
        ref: String(c.ref || '').toUpperCase().replace(/[^A-Z0-9-]/g, ''), nom: txt(c.nom, 40), tel: txt(c.tel, 30), prod: txt(c.prod, 100),
        cran: Math.max(0, Math.min(7, Math.round(nombre(c.cran)))), mode: c.mode === 'bateau' ? 'bateau' : 'avion', orig: ['Chine', 'Dubaï', 'Istanbul', 'Stock'].includes(c.orig) ? c.orig : 'Chine', typ: c.typ === 'expedition' ? 'expedition' : (c.typ === 'stock' || c.orig === 'Stock') ? 'stock' : 'achat', ou: txt(c.ou, 80), code: txt(c.code, 30).toUpperCase().replace(/[^A-Z0-9_-]/g, ''), total: Math.max(0, Math.min(1e6, nombre(c.total))), att: Math.max(0, Math.min(1e6, nombre(c.att))), paye: Math.max(0, Math.min(1e6, nombre(c.paye))), arr: dt(c.arr), lieu: txt(c.lieu, 60), liv: { nom: txt(c.liv && c.liv.nom, 40), tel: txt(c.liv && c.liv.tel, 30), heure: txt(c.liv && c.liv.heure, 40) }, maj: dt(c.maj) || new Date().toISOString().slice(0, 10), pr: (Array.isArray(c.pr) ? c.pr : []).slice(0, 8).map((x) => (typeof x === 'string' && /^\/api\/img\/[A-Za-z0-9_-]{1,40}(\?v=\d+)?$/.test(x) ? x : '')), dts: (Array.isArray(c.dts) ? c.dts : []).slice(0, 8).map((x) => dt(x)), lim: txt(c.lim, 25).replace(/[^0-9T:\-]/g, ''), cl: /^\d{4,5}$/.test(String(c.cl || '')) ? String(c.cl) : '',
      })).filter((c) => /^[A-Z0-9-]{4,30}$/.test(c.ref) && !vues.has(c.ref) && vues.add(c.ref));
      const avant = await lireListe(env, 'cmds'), auto = [], etat0 = await lireEtat(env);
      propre.forEach((c) => { if (!c.cl) { const o0 = avant.find((x) => x.ref === c.ref); c.cl = (o0 && o0.cl) || String(10000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 90000)); } });
      propre.forEach((c) => {
        const o = avant.find((x) => x.ref === c.ref), tl = finTel(c.tel); if (!o || tl.length < 8) return;
        const base = NOMS_ET[c.typ] || NOMS_ET.achat, cust = etat0.etapes && (c.typ === 'stock' ? etat0.etapes.stock : etat0.etapes.achat), noms = cust ? base.map((n, i) => (cust[i] && cust[i][0] && !(c.typ === 'expedition' && i === 3)) ? cust[i][0] : n) : base;
        if (c.cran > o.cran) auto.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), tel: tl, ref: c.ref, txt: c.cran >= noms.length ? 'Ta commande ' + c.ref + ' est terminée. Merci !' : 'Ta commande ' + c.ref + ' avance : ' + noms[c.cran] + '.' + (c.lieu ? ' Position : ' + c.lieu + '.' : ''), t: Date.now(), auto: true });
        (c.pr || []).forEach((u, i) => { if (u && !(o.pr || [])[i]) auto.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5) + i, tel: tl, ref: c.ref, txt: 'Nouvelle photo ou preuve ajoutée à ta commande ' + c.ref + ' : ' + (noms[i] || 'étape') + '.', ph: u, t: Date.now(), auto: true }); });
      });
      await env.GDE.put('cmds', JSON.stringify(propre)); await toucher(env);
      await ajouterMsgs(env, auto);
      return json({ cmds: propre });
    }

    if (p === '/api/iph' && request.method === 'GET') {
      const t = await env.GDE.get('iph'); let j = {}; try { j = t ? JSON.parse(t) : {}; } catch (e) {}
      if (!j.listes) j = { listes: j.items || j.brut ? { iphone: j } : {} };
      return json({ listes: j.listes });
    }
    if (p === '/api/iph' && request.method === 'PUT') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const num = (v) => (v === '' || v == null || !isFinite(Number(v)) ? 0 : Math.max(0, Math.min(99999, Number(v))));
      const out = { listes: {} };
      Object.keys(b.listes || {}).slice(0, 6).forEach((id) => {
        if (!/^[A-Za-z0-9_-]{1,20}$/.test(id)) return; const l = b.listes[id] || {};
        out.listes[id] = { brut: String(l.brut || '').slice(0, 8000), mode: l.mode === 'pct' ? 'pct' : 'usd', marge: l.marge === '' || l.marge == null ? '' : num(l.marge),
          items: (Array.isArray(l.items) ? l.items : []).slice(0, 200).map((t) => ({ m: String(t.m || '').slice(0, 60), g: String(t.g || '').slice(0, 20), d: String(t.d || '').replace(/[<>]/g, '').slice(0, 40), c: num(t.c), p: num(t.p) })) };
      });
      await env.GDE.put('iph', JSON.stringify(out));
      return json(out);
    }
    if (p === '/api/paiements' && request.method === 'GET') return json({ paiements: (await lireListe(env, 'paiements')).slice(-200).reverse() });
    if (p === '/api/paiement-statut' && request.method === 'POST') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const P = await lireListe(env, 'paiements'), x = P.find((y) => y.id === b.id);
      if (!x || !['ok', 'non', 'attente'].includes(b.st)) return json({ erreur: 'Introuvable' }, 404);
      x.st = b.st; await env.GDE.put('paiements', JSON.stringify(P)); await toucher(env); return json({ ok: true });
    }
    if (p === '/api/demandes' && request.method === 'GET') return json({ demandes: await lireListe(env, 'demandes') });
    if (p === '/api/demandes' && request.method === 'PUT') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const old = await lireListe(env, 'demandes'), L = (Array.isArray(b.demandes) ? b.demandes : []).slice(0, 300).map((d) => ({ id: String(d.id || '').slice(0, 30), nom: txt(d.nom, 60), tel: txt(d.tel, 30), txt: txt(d.txt, 600), lien: txt(d.lien, 300), qte: txt(d.qte, 20), bud: txt(d.bud, 20), mar: ['Chine', 'Dubaï', 'Turquie', 'Tous les marchés'].includes(d.mar) ? d.mar : '', pre: d.pre === true, voy: txt(d.voy, 90), act: txt(d.act, 40), freq: ['Une fois', 'Chaque mois', 'Chaque semaine'].includes(d.freq) ? d.freq : '', photo: /^\/api\/img\/d[A-Za-z0-9_-]{1,38}$/.test(d.photo || '') ? d.photo : '', ref: /^GDE-\d{4}-[A-Z0-9]{4}$/.test(d.ref || '') ? d.ref : '', t: nombre(d.t), vu: d.vu === true }));
      const gardes = new Set(L.map((d) => d.id));
      for (const d of old) if (!gardes.has(d.id) && d.photo) await env.GDE.delete('img:' + d.photo.slice(9));
      await env.GDE.put('demandes', JSON.stringify(L)); await toucher(env); return json({ demandes: L });
    }
    if (p === '/api/couts' && request.method === 'GET') {
      const t = await env.GDE.get('couts'); let j = {}; try { j = t ? JSON.parse(t) : {}; } catch (e) {}
      return json({ reglages: j.reglages || {}, produits: j.produits || {} });
    }
    if (p === '/api/couts' && request.method === 'PUT') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const r = b.reglages || {}, num = (v) => (v === '' || v == null || !isFinite(Number(v)) ? '' : Math.max(0, Math.min(1e6, Number(v))));
      const reglages = { devise: r.devise === 'CNY' ? 'CNY' : 'USD', taux: num(r.taux), kgAvion: num(r.kgAvion), kgBateau: num(r.kgBateau), douane: num(r.douane), m1: num(r.m1), m5: num(r.m5), m10: num(r.m10), arrondi: ['0.01', '0.5', '1'].includes(String(r.arrondi)) ? String(r.arrondi) : '0.5' };
      const produits = {};
      Object.keys(b.produits || {}).slice(0, 1500).forEach((id) => {
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return;
        const c = b.produits[id] || {};
        produits[id] = { cout: num(c.cout), poids: num(c.poids), mode: c.mode === 'bateau' ? 'bateau' : 'avion' };
      });
      await env.GDE.put('couts', JSON.stringify({ reglages, produits }));
      return json({ reglages, produits });
    }

    if (p === '/api/password' && request.method === 'POST') {
      let b; try { b = await lireObjet(request); } catch (e) { return json({ erreur: 'Requête invalide' }, 400); }
      const auth = await lireAuth(env);
      const h = await pbkdf2(String(b.ancien || ''), auth.salt, auth.iter);
      if (!egal(h, auth.hash)) return json({ erreur: 'Ancien mot de passe incorrect' }, 401);
      const mdp = String(b.nouveau || '');
      if (mdp.length < 8) return json({ erreur: 'Au moins 8 caractères' }, 400);
      const salt = rnd(16);
      const na = { salt, iter: ITER, hash: await pbkdf2(mdp, salt, ITER), secret: rnd(32) };
      await env.GDE.put('auth', JSON.stringify(na));
      return json({ token: await faireToken(env, na) });
    }

    /* Déconnecter tous les appareils (téléphone perdu) : change la clé secrète, demande le mot de passe */
    if (p === '/api/deconnexion' && request.method === 'POST') {
      const refus = await mdpOk(env, request); if (refus) return refus;
      const auth = await lireAuth(env); const na = Object.assign({}, auth, { secret: rnd(32) });
      await env.GDE.put('auth', JSON.stringify(na));
      return json({ token: await faireToken(env, na) });
    }

    return json({ erreur: 'Introuvable' }, 404);
}
