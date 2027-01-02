/*
 * SCE — application de terrain (lots 1 à 4).
 * Lot 1 : accueil à tuiles, mon profil, fiches de l'équipe et documents, alertes, clients et contacts, utilisateurs, paramètres.
 * Lot 2 : affaires, notes et dictée, fichiers, liste à faire / à commander, suivi de chantier, véhicules.
 * Lots 3 et 4 : interventions, visites pour devis, bons signés ou validés par mail, planning et agenda Google.
 * Les saisies sont gardées sur l'appareil et envoyées au serveur dès que le réseau est là (file d'attente « outbox »).
 */
(() => {
const { html, render, useState, useEffect, useRef } = htmPreact;
const CFG = window.SCE_CONFIG || {};
const DEMO = !CFG.adresseServeur || !CFG.identifiantGoogle;

/* ---------- dates et petits outils ---------- */
const pad = n => String(n).padStart(2, '0');
const JOURS_L = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
/** Remet une date au format AAAA-MM-JJ[THH:MM], même si Google Sheets l'a écrite « 15/12/2026 10:05:00 ». */
const versIso = v => {
  const s = String(v || '').trim();
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (m) return m[3] + '-' + pad(m[2]) + '-' + pad(m[1]) + (m[4] ? 'T' + pad(m[4]) + ':' + m[5] : '');
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?/);
  return m ? m[1] + '-' + m[2] + '-' + m[3] + (m[4] ? 'T' + pad(m[4]) + ':' + m[5] : '') : '';
};
const fromIso = s => { const [y, m, d] = (versIso(s) || '1970-01-01').slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
const aujourdhui = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const joursRestants = e => Math.round((fromIso(e) - aujourdhui()) / 864e5);
const dateFr = e => { const d = fromIso(e); return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear(); };
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const ext = n => (String(n || '').split('.').pop() || '').toUpperCase().slice(0, 4) || 'DOC';
const oui = v => v === true || String(v).toLowerCase() === 'oui' || String(v).toLowerCase() === 'true';
const docEtat = d => {
  if (!d.expiration) return ['Sans date de fin', 'p-gray'];
  const n = joursRestants(d.expiration);
  return n < 0 ? ['Expiré le ' + dateFr(d.expiration), 'p-red'] : n <= 30 ? ['Expire dans ' + n + ' j', 'p-amber'] : ['Valide jusqu’au ' + dateFr(d.expiration), 'p-green'];
};
const docAlerte = d => !!d.expiration && joursRestants(d.expiration) <= 30;
const TYPES_DOC = ['Habilitation électrique', 'Permis de conduire', 'Pièce d’identité', 'Carte vitale', 'Autre'];
const TYPES_CLIENT = ['Particulier', 'Professionnel', 'Industriel', 'Syndic / régie', 'Administration'];
const TAILLES = [['pointure', 'Pointure'], ['pantalon', 'Pantalon'], ['tshirt', 'Tee-shirt'], ['pull', 'Pull'], ['veste', 'Veste']];
const Pill = ([l, c]) => html`<span class=${'pill ' + c}><span class="dot"></span>${l}</span>`;

/* ---------- base locale (IndexedDB) : données, file d'attente, session ---------- */
const local = (() => {
  let base;
  const ouvrir = () => base || (base = new Promise((ok, ko) => {
    const r = indexedDB.open('sce', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
  }));
  const tx = async (mode, fn) => {
    try { const db = await ouvrir(); return await new Promise((ok, ko) => { const t = db.transaction('kv', mode); const r = fn(t.objectStore('kv')); t.oncomplete = () => ok(r && r.result); t.onerror = () => ko(t.error); }); }
    catch (e) { return undefined; }
  };
  return {
    lire: k => DEMO ? Promise.resolve(undefined) : tx('readonly', s => s.get(k)),
    ecrire: (k, v) => DEMO ? Promise.resolve() : tx('readwrite', s => s.put(v, k)),
    effacer: k => DEMO ? Promise.resolve() : tx('readwrite', s => s.delete(k)),
  };
})();

/* ---------- thème ---------- */
let THEME = 'auto';
try { THEME = localStorage.getItem('sce-theme') || 'auto'; } catch (e) {}
function appliquerTheme(k) {
  THEME = k; const r = document.documentElement;
  if (k === 'auto') r.removeAttribute('data-theme'); else r.setAttribute('data-theme', k);
  try { localStorage.setItem('sce-theme', k); } catch (e) {}
}
appliquerTheme(THEME);

/* ---------- état ---------- */
const S = {
  session: null, data: null, outbox: [], echecs: [], online: navigator.onLine, syncing: false, chargement: true,
  nav: [{ s: 'home' }], tab: 'home', sheet: null, toast: null, voirSalarie: false, reconnexion: false, erreurConnexion: '',
};
let rerender = () => {};
const maj = fn => { fn && fn(S); rerender(); };
const sauver = () => Promise.all([local.ecrire('data', S.data), local.ecrire('outbox', S.outbox), local.ecrire('echecs', S.echecs), local.ecrire('session', S.session)]);
function toast(t) { S.toast = t; clearTimeout(toast.t); toast.t = setTimeout(() => maj(s => { s.toast = null; }), 2800); rerender(); }

const moi = () => S.data && S.data.moi;
const estAdmin = () => !!moi() && moi().role === 'admin' && !S.voirSalarie;
const utilisateur = id => (S.data.utilisateurs || []).find(u => u.id === id);
const nomU = id => { const u = utilisateur(id); return u ? u.prenom + ' ' + u.nom : id; };
const client = id => (S.data.clients || []).find(c => c.id === id);

/* ---------- navigation ---------- */
const go = (s, p = {}) => maj(st => { st.nav.push(Object.assign({ s }, p)); st.sheet = null; });
const retour = () => maj(st => { if (st.nav.length > 1) st.nav.pop(); });
const onglet = t => maj(st => { st.tab = t; st.nav = [{ s: t }]; st.sheet = null; });
const ouvrir = (kind, p = {}) => maj(st => { st.sheet = Object.assign({ kind }, p); });
const fermer = () => maj(st => { st.sheet = null; });

/* ---------- échanges avec le serveur ---------- */
async function appeler(action, data, opId) {
  if (DEMO) return SCE_DEMO.appeler(S.session.email, action, data);
  const r = await fetch(CFG.adresseServeur, {
    method: 'POST', redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },          // évite la requête préalable CORS refusée par Apps Script
    body: JSON.stringify({ token: S.session.token, action, data, opId }),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
const jetonExpire = r => r && (r.erreur === 'jeton_expire' || r.erreur === 'non_connecte' || r.erreur === 'jeton_invalide');

/** Saisie gardée sur l'appareil puis envoyée (fonctionne hors connexion). */
function enfiler(action, data, appliquerLocal) {
  if (appliquerLocal) appliquerLocal(S.data);
  S.outbox.push({ opId: uid(), action, data });
  sauver(); rerender(); vider();
}

/** Envoie la file d'attente, puis recharge les données à jour. */
async function vider() {
  if (S.syncing || !S.session) return;
  S.syncing = true; rerender();
  let envoye = false;
  try {
    while (S.outbox.length) {
      if (!navigator.onLine) { S.online = false; break; }
      const op = S.outbox[0]; let r;
      try { r = await appeler(op.action, op.data, op.opId); } catch (e) { S.online = false; break; }
      S.online = true;
      if (jetonExpire(r)) { reconnecter(); break; }
      S.outbox.shift(); envoye = true;
      if (!r.ok) {
        if (op.data && op.data.base64) { S.echecs.push(Object.assign({}, op, { message: r.message })); toast('Échec de l’envoi : ' + r.message); }
        else toast('Non enregistré : ' + r.message);
      } else if (r.info || r.agenda) toast(r.info || r.agenda);
      await sauver();
    }
    if (envoye && !S.outbox.length && navigator.onLine && !S.reconnexion) await recharger();
  } finally { S.syncing = false; rerender(); }
}

let dernierChargement = 0;
async function recharger() {
  try {
    const r = await appeler('demarrage');
    if (r.ok) { S.data = r; S.online = true; dernierChargement = Date.now(); await sauver(); }
    else if (jetonExpire(r)) reconnecter();
    else if (r.erreur === 'non_autorise') { S.erreurConnexion = r.message; await deconnecter(true); }
  } catch (e) { S.online = false; }
  rerender();
}

/** Action qui demande le réseau (envoi de fichier, création de compte…). */
const appelsEnCours = {};
/** Appel direct au serveur (il faut du réseau). Un même appel déjà en cours n'est pas relancé. */
function direct(action, data, options) {
  const cle = action + '|' + JSON.stringify(data || {});
  if (appelsEnCours[cle]) return appelsEnCours[cle];
  const p = (async () => {
    if (!navigator.onLine) { toast('Il faut du réseau pour cette action.'); return null; }
    let r;
    try { r = await appeler(action, data); } catch (e) { toast('Serveur injoignable. Réessayez dans un moment.'); return null; }
    if (jetonExpire(r)) { reconnecter(); toast('Reconnectez-vous puis recommencez.'); return null; }
    if (!r.ok) { toast(r.message); return r; }
    if (!(options && options.sansRecharger)) await recharger();
    return r;
  })();
  appelsEnCours[cle] = p;
  p.finally(() => { delete appelsEnCours[cle]; });
  return p;
}
/** Bouton qui attend le serveur : grisé, petit rond qui tourne, un second appui ne relance rien. */
function BoutonAttente({ onClick, children, texte = 'Préparation…', ...props }) {
  const [occupe, setOccupe] = useState(false);
  const clic = async e => { if (occupe) return; setOccupe(true); try { await onClick(e); } finally { setOccupe(false); } };
  return html`<button ...${props} disabled=${occupe || props.disabled} aria-busy=${occupe} onClick=${clic}>${occupe ? html`<span class="spin" aria-hidden="true"></span>${texte}` : children}</button>`;
}

/* ---------- envois en arrière-plan (fichiers, Drive, agenda, mails) ---------- */
/** « envoi » si l'élément attend dans la file, « echec » si son envoi a échoué, sinon null. */
const etatEnvoi = (id, action) => S.echecs.some(o => o.data.id === id && (!action || o.action === action)) ? 'echec'
  : S.outbox.some(o => o.data.id === id && (!action || o.action === action)) ? 'envoi' : null;
/** Fichiers en attente ou en échec, pour les afficher avant qu'ils soient sur le Drive. */
const fichiersLocaux = (cible, categorie) => [
  ...S.outbox.filter(o => o.action === 'fichier.ajouter' && o.data.cible === cible && (!categorie || o.data.categorie === categorie)).map(o => ({ id: o.data.id, nom: o.data.nom, taille: o.data.taille, _etat: 'envoi' })),
  ...S.echecs.filter(o => o.action === 'fichier.ajouter' && o.data.cible === cible && (!categorie || o.data.categorie === categorie)).map(o => ({ id: o.data.id, nom: o.data.nom, taille: o.data.taille, _etat: 'echec', _op: o })),
];
/** Prépare les fichiers (photos réduites) et les met dans la file d'envoi. Renvoie leurs identifiants. */
async function envoyerFichiers(fichiers, { cible, categorie, prefixe = '' }) {
  const ids = [];
  for (const f of fichiers) {
    try {
      const lu = await lireFichier(f); const id = uid();
      enfiler('fichier.ajouter', { id, cible, categorie, nom: prefixe + lu.nom, mime: lu.mime, base64: lu.base64, taille: Math.round(lu.base64.length * 0.75) });
      ids.push(id);
    } catch (e) { toast(e.message); }
  }
  if (ids.length) toast(ids.length > 1 ? ids.length + ' fichiers en cours d’envoi' : 'Envoi en cours…');
  return ids;
}
function reessayer(op) { S.echecs = S.echecs.filter(o => o.opId !== op.opId); const { message, ...o } = op; S.outbox.push(Object.assign(o, { opId: uid() })); sauver(); rerender(); vider(); }
function abandonner(op) { S.echecs = S.echecs.filter(o => o.opId !== op.opId); sauver(); rerender(); }
/** Petite marque d'état : envoi en cours / sur le Drive / échec. */
function MarqueEnvoi({ etat, op, ok = 'Sur le Drive ✓' }) {
  if (etat === 'envoi') return html`<span class="pill p-amber">Envoi en cours…</span>`;
  if (etat === 'echec') return html`<span style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><span class="pill p-red">Échec${op && op.message ? ' : ' + op.message : ''}</span>
    ${op && html`<button class="btn sm" onClick=${() => reessayer(op)}>Réessayer</button><button class="btn sm" onClick=${() => abandonner(op)}>Abandonner</button>`}</span>`;
  return ok ? html`<span class="pill p-green">${ok}</span>` : null;
}

/* ---------- connexion Google ---------- */
function decoderJeton(j) {
  const b = j.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(decodeURIComponent(atob(b).split('').map(c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join('')));
}
let googlePret = null;
function preparerGoogle() {
  if (DEMO) return Promise.resolve(false);
  return googlePret || (googlePret = new Promise(ok => {
    const fin = () => {
      if (!(window.google && google.accounts && google.accounts.id)) return ok(false);
      google.accounts.id.initialize({ client_id: CFG.identifiantGoogle, callback: surJeton, auto_select: true, cancel_on_tap_outside: false, use_fedcm_for_prompt: true });
      ok(true);
    };
    if (window.google && google.accounts) return fin();
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.onload = fin; s.onerror = () => ok(false);
    document.head.appendChild(s);
  }));
}
async function surJeton(rep) {
  const p = decoderJeton(rep.credential);
  const email = String(p.email || '').toLowerCase();
  if (S.session && S.session.email !== email) { S.data = null; S.outbox = []; S.echecs = []; }
  S.session = { email, token: rep.credential, exp: p.exp * 1000, nom: p.name || email };
  // Clé de connexion de l'appli, valable 30 jours (sinon on garde le jeton Google, valable 1 heure)
  try { const r = await appeler('session.ouvrir', { appareil: navigator.userAgent.slice(0, 120) }); if (r && r.ok && r.session) Object.assign(S.session, { token: r.session, exp: r.exp }); } catch (e) { /* hors connexion */ }
  S.reconnexion = false; S.erreurConnexion = '';
  if (S.sheet && S.sheet.kind === 'reconnexion') S.sheet = null;
  sauver(); demarrer();
}
/** Connexion expirée : bandeau « Se reconnecter » ; la fenêtre s'ouvre tout de suite seulement si aucune saisie n'est en cours. */
function reconnecter(ouvrirFenetre) {
  S.reconnexion = true;
  if (ouvrirFenetre || !S.sheet) ouvrir('reconnexion', {}); else rerender();
}
function connexionDemo(email) { S.session = { email, token: 'demo', exp: Date.now() + 864e5, nom: email }; demarrer(); }
async function deconnecter(garderMessage) {
  if (!DEMO && window.google && google.accounts) google.accounts.id.disableAutoSelect();
  S.session = null; S.data = null; S.outbox = []; S.nav = [{ s: 'home' }]; S.tab = 'home'; S.sheet = null; S.voirSalarie = false;
  if (!garderMessage) S.erreurConnexion = '';
  S.echecs = [];
  await Promise.all([local.effacer('data'), local.effacer('outbox'), local.effacer('echecs'), local.effacer('session')]);
  rerender();
}

async function demarrer() {
  S.chargement = true; rerender();
  if (!DEMO) {
    S.outbox = (await local.lire('outbox')) || [];
    S.echecs = (await local.lire('echecs')) || [];
    const cache = await local.lire('data');
    if (cache && cache.moi && S.session) S.data = cache;
  }
  await recharger();
  S.chargement = false; rerender();
  vider();
}

window.addEventListener('online', () => { S.online = true; rerender(); vider(); });
window.addEventListener('offline', () => { S.online = false; rerender(); });
/** Va chercher les changements faits par les autres (retour sur l'appli, toutes les 2 minutes, écran tiré vers le bas). */
function actualiser(force) {
  if (!S.session || S.syncing || !navigator.onLine) return;
  if (S.outbox.length) { vider(); return; }
  if (force || Date.now() - dernierChargement > 30000) recharger();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.session) actualiser(); });
setInterval(() => { if (!document.hidden) actualiser(true); }, 120000);
const tirer = { y: null, dy: 0 };
function tirerDebut(e) { const m = e.currentTarget; tirer.y = m.scrollTop <= 0 ? e.touches[0].clientY : null; tirer.dy = 0; }
function tirerBouge(e) { if (tirer.y == null) return; tirer.dy = e.touches[0].clientY - tirer.y; const v = tirer.dy > 80; if (v !== !!S.tirer) { S.tirer = v; rerender(); } }
function tirerFin() { if (tirer.y != null && tirer.dy > 80) { toast('Mise à jour…'); actualiser(true); } tirer.y = null; if (S.tirer) { S.tirer = false; rerender(); } }

/* ---------- icônes ---------- */
const I = {
  home: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 11 12 4l8 7v9h-5v-6H9v6H4z"/></svg>`,
  folder: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`,
  menu: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`,
  user: html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/></svg>`,
  bell: html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/></svg>`,
  cal: html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>`,
  hard: html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 18h18M5 18v-2a7 7 0 0 1 14 0v2M10 9V5h4v4"/></svg>`,
  box: html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8 12 3 3 8v8l9 5 9-5V8z"/><path d="m3 8 9 5 9-5M12 13v8"/></svg>`,
  clock: html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
  car: html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 13l2-5.5A2 2 0 0 1 6.9 6h10.2a2 2 0 0 1 1.9 1.5L21 13v4a1 1 0 0 1-1 1h-1.5M3 13v4a1 1 0 0 0 1 1h1.5M3 13h18"/><circle cx="7.5" cy="17.5" r="1.8"/><circle cx="16.5" cy="17.5" r="1.8"/></svg>`,
  mic: html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>`,
  plus: html`<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  ok: html`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`,
  chev: html`<svg class="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>`,
  left: html`<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>`,
};
const Retour = () => html`<button class="back" onClick=${retour}>${I.left} Retour</button>`;
const Ligne = ({ t, sub, onClick, right }) => html`<button class="row" onClick=${onClick}><span class="grow"><span class="t">${t}</span>${sub && html`<span class="sub">${sub}</span>`}</span>${right || I.chev}</button>`;

/* ---------- écrans ---------- */
function Connexion() {
  const ref = useRef(null);
  useEffect(() => {
    if (DEMO) return;
    preparerGoogle().then(ok => {
      if (ok && ref.current) google.accounts.id.renderButton(ref.current, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill', locale: 'fr', width: 280 });
      else if (ref.current) ref.current.textContent = 'Connexion Google indisponible : vérifiez le réseau.';
    });
  }, []);
  return html`<div class="login">
    <img class="logo-l" src="img/logo-sce.png" alt="SCE"/><img class="logo-d" src="img/logo-sce-dark.png" alt="SCE"/>
    <div style="text-align:center;display:flex;flex-direction:column;gap:6px">
      <h1 class="ttl">Connexion</h1>
      <span class="sub">Connectez-vous avec votre compte Google. Seules les adresses enregistrées par un administrateur peuvent entrer.</span>
    </div>
    ${S.erreurConnexion && html`<div class="note" role="alert" style="background:var(--brand-soft);color:var(--brand-text)">${S.erreurConnexion}</div>`}
    ${DEMO ? html`<div style="display:flex;flex-direction:column;gap:8px">
        <div class="note">Mode démo : aucun serveur n'est encore configuré. Les données sont des exemples et rien n'est enregistré.</div>
        ${SCE_DEMO.comptes().map(c => html`<button class="gbtn" onClick=${() => connexionDemo(c.email)}><span class="av">${c.nom.split(' ').map(x => x[0]).join('')}</span>
          <span style="display:flex;flex-direction:column;gap:2px"><b>${c.nom}</b><span class="sub">${c.role === 'admin' ? 'Administrateur' : 'Salarié'} · ${c.email}</span></span></button>`)}</div>`
      : html`<div ref=${ref} style="display:flex;justify-content:center;min-height:44px"></div>`}
  </div>`;
}

function alertes() {
  const out = [];
  (S.data.documents || []).filter(docAlerte).forEach(d => out.push({ grp: 'Documents à renouveler', t: nomU(d.utilisateur) + ' · ' + d.type, sub: d.detail, pill: docEtat(d), go: () => go('profil', { id: d.utilisateur }) }));
  (S.data.demandesVehicule || []).filter(x => x.statut !== 'fait').forEach(x => { const v = (S.data.vehicules || []).find(y => y.id === x.vehicule) || {}; out.push({ grp: 'Véhicules', t: (v.immat || '') + ' · ' + x.type, sub: [x.km && x.km + ' km', x.description].filter(Boolean).join(' · '), pill: x.statut === 'rdv' ? ['RDV le ' + quand(x.rdvDate), 'p-blue'] : ['À traiter', x.type === 'Problème signalé' ? 'p-red' : 'p-gray'], go: () => go('vehicules') }); });
  (S.data.taches || []).filter(t => t.type === 'commande' && statutMat(t) === 'demande').forEach(t => out.push({ grp: 'Matériel à commander · ' + (t.fournisseur || 'sans fournisseur'), t: t.texte + (t.quantite ? ' × ' + t.quantite : ''), sub: (t.reference ? 'Réf. ' + t.reference + ' · ' : '') + chantierNom(t.affaire) + (t.dateSouhaitee ? ' · souhaité le ' + quand(t.dateSouhaitee) : ''), pill: ['Demandé par ' + t.creePar, 'p-amber'], go: () => go('materiel') }));
  const itv = liste('interventions');
  itv.filter(i => i.statut === 'aplanifier').forEach(i => out.push({ grp: 'À planifier', t: nomClient(i.client), sub: String(i.description).slice(0, 80), pill: i.urgence === 'urgente' ? ['Urgent', 'p-red'] : estVisite(i) ? ['Visite pour devis', 'p-violet'] : ['À planifier', 'p-amber'], go: () => go('intervention', { id: i.id }) }));
  itv.filter(i => i.agendaAlerte).forEach(i => out.push({ grp: 'Google Agenda : à vérifier', t: nomClient(i.client), sub: (i.numero ? i.numero + ' · ' : '') + i.agendaAlerte, pill: ['Supprimée de l’agenda', 'p-red'], go: () => go('intervention', { id: i.id }) }));
  itv.filter(i => i.statut === 'devis_afaire').forEach(i => out.push({ grp: 'Devis à faire', t: nomClient(i.client), sub: String(i.description).slice(0, 80), pill: ['Devis à faire', 'p-amber'], go: () => go('intervention', { id: i.id }) }));
  itv.filter(i => i.statut === 'terminee').forEach(i => out.push({ grp: 'Terminées : à passer « À facturer »', t: nomClient(i.client), sub: i.numero + ' · ' + String(i.description).slice(0, 60), pill: ['Terminée', 'p-green'], go: () => go('intervention', { id: i.id }) }));
  itv.filter(i => i.statut === 'afacturer').forEach(i => out.push({ grp: 'À facturer dans Essabora', t: nomClient(i.client), sub: i.numero + (i.os ? ' · OS ' + i.os : ''), pill: ['À facturer', 'p-red'], go: () => go('intervention', { id: i.id }) }));
  liste('bons').filter(b => b.mode === 'mail' && !b.valideLe).forEach(b => { const i = intervention(b.intervention) || {}; out.push({ grp: 'Bons pas encore validés par le client', t: nomClient(i.client), sub: b.numero + ' · envoyé le ' + quand(b.date), pill: ['En attente', 'p-amber'], go: () => go('intervention', { id: b.intervention }) }); });
  return out;
}

function Accueil() {
  const m = moi(), d = new Date(), admin = estAdmin();
  const mesAlertes = (S.data.documents || []).filter(x => x.utilisateur === m.id && docAlerte(x)).length;
  const al = admin ? alertes().length : 0;
  const rdvAuj = rdvDuJour(iso(new Date()), m.id).length;
  const dems = S.data.demandesVehicule || [];
  const vehAttente = admin ? dems.filter(x => x.statut === 'demande').length : 0;
  const matAttente = admin ? (S.data.taches || []).filter(t => t.type === 'commande' && statutMat(t) === 'demande').length : 0;
  const mesMat = (S.data.taches || []).filter(t => t.type === 'commande' && t.creePar === m.id && statutMat(t) !== 'livre').length;
  const hAuj = (S.data.pointage || []).filter(l => l.utilisateur === m.id && l.date === iso(new Date())).reduce((s, l) => s + nombre(l.heures), 0);
  const monRdv = dems.filter(x => x.statut === 'rdv' && x.rdvQui === m.id && x.rdvDate >= iso(new Date())).sort((a, b) => a.rdvDate.localeCompare(b.rdvDate))[0];
  return html`
    <div style="display:flex;flex-direction:column;gap:2px">
      <span class="sub">${JOURS_L[d.getDay()]} ${d.getDate()} ${MOIS[d.getMonth()]}</span>
      <h1 class="ttl">Bonjour ${m.prenom}</h1>
    </div>
    <button class="big" onClick=${() => ouvrir('intervention', {})}><span class="ic">${I.plus}</span><span style="display:flex;flex-direction:column;gap:3px"><b style="font-size:16.5px">Nouvelle demande</b><span style="font-size:12.5px;opacity:.9">Intervention ou visite pour devis, en moins d’une minute</span></span></button>
    <div class="home-grid">
      <button class="htile" onClick=${() => go('profil', {})}>${mesAlertes > 0 && html`<span class="badge">${mesAlertes}</span>`}<span class="ic">${I.user}</span><b>Mon profil</b><small>${mesAlertes ? mesAlertes + ' document(s) à renouveler' : 'Infos, tailles, documents'}</small></button>
      <button class="htile" onClick=${() => onglet('planning')}><span class="ic">${I.cal}</span><b>Calendrier</b><small>${rdvAuj ? rdvAuj + ' rendez-vous aujourd’hui' : 'Rien pour vous aujourd’hui'}</small></button>
      <button class="htile" onClick=${() => onglet('chantiers')}><span class="ic">${I.hard}</span><b>Chantiers</b><small>Affaires, suivi de chantier, clients</small></button>
      ${admin && html`<button class="htile al" onClick=${() => go('alertes')}>${al > 0 && html`<span class="badge">${al}</span>`}<span class="ic">${I.bell}</span><b>Alertes</b><small>${al ? al + ' à traiter' : 'Rien à traiter'}</small></button>`}
      <button class="htile" onClick=${() => go('materiel')}>${matAttente > 0 && html`<span class="badge">${matAttente}</span>`}<span class="ic">${I.box}</span><b>Matériel</b><small>${admin ? (matAttente ? matAttente + ' à commander' : 'Rien à commander') : (mesMat ? mesMat + ' demande(s) en cours' : 'Demander du matériel')}</small></button>
      <button class="htile" onClick=${() => go('heures')}><span class="ic">${I.clock}</span><b>Heures</b><small>${hAuj ? 'Aujourd’hui : ' + heuresTxt(hAuj) + ' h' : 'Saisir ma journée'}</small></button>
      <button class=${'htile' + (admin ? ' wide' : '')} onClick=${() => go('vehicules')}>${vehAttente > 0 && html`<span class="badge">${vehAttente}</span>`}<span class="ic">${I.car}</span><b>Véhicules</b>
        <small>${monRdv ? 'RDV garage le ' + quand(monRdv.rdvDate) + (monRdv.rdvHeure ? ' à ' + monRdv.rdvHeure.replace(':', 'h') : monRdv.rdvCreneau ? ' · ' + monRdv.rdvCreneau.toLowerCase() : '') : vehAttente ? vehAttente + ' demande(s) en attente' : 'Entretiens, signalements'}</small></button>
    </div>
    <h2 class="sec">Bientôt</h2>
    <div class="soon">${['Maintenance préventive', 'Atelier', 'Stock', 'Outillage'].map(x => html`<div>${x}<span class="pill p-gray">Bientôt</span></div>`)}</div>`;
}

function Alertes() {
  const items = alertes(), groupes = [...new Set(items.map(x => x.grp))];
  return html`<${Retour}/><h1 class="ttl">Alertes</h1><span class="sub">Tout ce qui attend une action d'un administrateur.</span>
    ${groupes.length === 0 && html`<div class="empty">Rien à traiter.</div>`}
    ${groupes.map(g => { const l = items.filter(x => x.grp === g); return html`<section class="list"><div style="padding:12px 14px 4px;display:flex;justify-content:space-between"><h2 class="sec">${g}</h2><span class="pill p-red">${l.length}</span></div>
      ${l.map(x => html`<button class="row" onClick=${x.go}><span class="grow"><span class="t">${x.t}</span>${x.sub && html`<span class="sub">${x.sub}</span>`}${Pill(x.pill)}</span>${I.chev}</button>`)}</section>`; })}`;
}

function Profil({ id }) {
  const m = moi(), admin = estAdmin(), uid_ = id || m.id, u = utilisateur(uid_);
  if (!u) return html`<${Retour}/><div class="empty">Salarié introuvable.</div>`;
  const mien = uid_ === m.id, peutTailles = admin || mien;
  const docs = (S.data.documents || []).filter(d => d.utilisateur === uid_);
  const al = docs.filter(docAlerte);
  const setTaille = (k, v) => { if ((u[k] || '') === v) return; enfiler('fiche.tailles', { utilisateur: uid_, [k]: v }, data => { const x = data.utilisateurs.find(y => y.id === uid_); x[k] = v; if (mien) data.moi[k] = v; }); toast('Enregistré'); };
  return html`<${Retour}/>
    <div style="display:flex;gap:14px;align-items:center"><span class="avatar" style="width:56px;height:56px;font-size:18px;display:flex;align-items:center;justify-content:center">${u.id}</span>
      <span style="display:flex;flex-direction:column;gap:2px"><h1 class="ttl" style="font-size:24px">${u.prenom} ${u.nom}</h1><span class="sub">${u.role === 'admin' ? 'Administrateur' : 'Salarié'}${mien ? ' · mon profil' : ''}</span></span></div>
    ${al.length > 0 && html`<div class="note" role="alert" style="background:var(--brand-soft);color:var(--brand-text)"><b>À renouveler :</b> ${al.map(d => d.type + ' (' + docEtat(d)[0].toLowerCase() + ')').join(' · ')}</div>`}
    ${mien && admin && html`<button class="tile" style="flex-direction:row;align-items:center;gap:12px" onClick=${() => go('fiches')}><span style="display:flex;flex-direction:column;gap:2px;flex:1"><span>Fiches de l'équipe</span><small>Infos, tailles et documents de chaque salarié</small></span>${I.chev}</button>`}
    <h2 class="sec">Informations</h2>
    <div class="card" style="padding:14px"><dl class="kv">
      <dt>E-mail</dt><dd>${u.email || '—'}</dd>
      <dt>Téléphone</dt><dd>${u.tel || html`<i>à renseigner par un administrateur</i>`}</dd>
      <dt>À prévenir</dt><dd>${u.urgence || html`<i>à renseigner par un administrateur</i>`}</dd></dl>
      ${admin && html`<button class="btn sm" style="margin-top:10px" onClick=${() => ouvrir('utilisateur', { id: u.id })}>Modifier</button>`}</div>
    <h2 class="sec">Tailles</h2>
    <div class="card" style="padding:14px"><div class="sizes">${TAILLES.map(([k, l]) => html`<label class="f" for=${'sz-' + k}>${l}<input id=${'sz-' + k} class="in" value=${u[k] || ''} disabled=${!peutTailles} placeholder="—" onChange=${e => setTaille(k, e.target.value.trim())}/></label>`)}</div>
      ${mien && !admin && html`<span class="sub" style="display:block;margin-top:8px">Vous pouvez renseigner vos tailles vous-même.</span>`}</div>
    <div style="display:flex;justify-content:space-between;align-items:center"><h2 class="sec">Documents</h2>${admin && html`<button class="btn sm" onClick=${() => ouvrir('document', { utilisateur: uid_ })}>+ Ajouter</button>`}</div>
    <div class="list">${docs.length ? docs.map(d => html`<div class="row" style="cursor:default;align-items:flex-start"><span class="ftype">${ext(d.nomFichier)}</span>
      <span class="grow"><span class="t">${d.type}</span>${d.detail && html`<span class="sub">${d.detail}</span>`}${Pill(docEtat(d))}
        ${etatEnvoi(d.id, 'document.ajouter') && html`<${MarqueEnvoi} etat=${etatEnvoi(d.id, 'document.ajouter')} op=${S.echecs.find(o => o.data.id === d.id)}/>`}
        <span class="btns" style="margin-top:6px">${d.aFichier && !etatEnvoi(d.id, 'document.ajouter') && html`<button class="btn sm" onClick=${() => ouvrir('voir', { id: d.id })}>Voir</button>`}
        ${admin && html`<button class="btn sm" onClick=${() => ouvrir('confirmer', { texte: 'Supprimer « ' + d.type + ' » de la fiche de ' + u.prenom + ' ? Le fichier est mis à la corbeille du Drive.', ok: () => enfiler('document.supprimer', { id: d.id }, x => { x.documents = x.documents.filter(y => y.id !== d.id); }) })}>Supprimer</button>`}</span></span></div>`)
      : html`<div class="empty">Aucun document.</div>`}</div>
    <span class="sub">${admin ? 'Les documents sont rangés dans le dossier Drive privé « Salariés ». Seuls les administrateurs et le salarié concerné peuvent les voir.' : 'Vos documents sont ajoutés par un administrateur. Vous seul et les administrateurs pouvez les voir.'}</span>`;
}

function Fiches() {
  return html`<${Retour}/><h1 class="ttl">Fiches de l'équipe</h1>
    <div class="list">${S.data.utilisateurs.filter(u => u.actif).map(u => { const al = (S.data.documents || []).filter(d => d.utilisateur === u.id && docAlerte(d)); const nb = (S.data.documents || []).filter(d => d.utilisateur === u.id).length;
      return html`<button class="row" onClick=${() => go('profil', { id: u.id })}><span class="avatar" style="display:flex;align-items:center;justify-content:center">${u.id}</span>
        <span class="grow"><span class="t">${u.prenom} ${u.nom}</span><span class="sub">${nb} document(s)${u.pointure ? ' · pointure ' + u.pointure : ' · tailles à compléter'}</span>${al.length ? html`<span class="pill p-red">${al.length} à renouveler</span>` : html`<span class="pill p-green">Documents à jour</span>`}</span>${I.chev}</button>`; })}</div>`;
}

function Utilisateurs() {
  return html`<${Retour}/><h1 class="ttl">Utilisateurs</h1><span class="sub">Seules ces adresses peuvent se connecter. Un compte désactivé ne peut plus entrer, mais son historique est gardé.</span>
    <button class="btn pri" onClick=${() => ouvrir('utilisateur', {})}>+ Ajouter un utilisateur</button>
    <div class="list">${S.data.utilisateurs.map(u => html`<button class="row" onClick=${() => ouvrir('utilisateur', { id: u.id })}><span class="avatar" style="display:flex;align-items:center;justify-content:center">${u.id}</span>
      <span class="grow"><span class="t">${u.prenom} ${u.nom}</span><span class="sub">${u.email}</span><span style="display:flex;gap:6px">${Pill(u.role === 'admin' ? ['Administrateur', 'p-dark'] : ['Salarié', 'p-gray'])}${!u.actif && Pill(['Désactivé', 'p-red'])}</span></span>${I.chev}</button>`)}</div>`;
}

function Clients() {
  const [q, setQ] = useState(''); const [t, setT] = useState('Tous');
  const tous = S.data.clients || [];
  const res = tous.filter(x => (t === 'Tous' || x.type === t) && (!q || (x.nom + ' ' + x.ville + ' ' + x.cp + ' ' + x.id).toLowerCase().includes(q.toLowerCase())));
  return html`<${Retour}/><h1 class="ttl">Clients</h1>
    <input class="in" id="cl-q" type="search" aria-label="Rechercher un client" placeholder=${'Rechercher parmi ' + tous.length + ' clients…'} value=${q} onInput=${e => setQ(e.target.value)}/>
    <div class="chips">${['Tous', ...TYPES_CLIENT].map(x => html`<button class=${'chip' + (t === x ? ' on' : '')} onClick=${() => setT(x)}>${x}</button>`)}</div>
    <span class="sub">${res.length} client${res.length > 1 ? 's' : ''}</span>
    <div class="list">${res.slice(0, 80).map(x => html`<${Ligne} t=${x.nom} sub=${[x.type, [x.cp, x.ville].filter(Boolean).join(' ')].filter(Boolean).join(' · ')} onClick=${() => go('client', { id: x.id })}/>`)}
      ${res.length > 80 && html`<div class="empty">Affinez la recherche pour voir les ${res.length - 80} autres.</div>`}
      ${res.length === 0 && html`<div class="empty">Aucun client ne correspond.</div>`}</div>`;
}

function Client({ id }) {
  const c = client(id);
  if (!c) return html`<${Retour}/><div class="empty">Client introuvable.</div>`;
  const contacts = (S.data.contacts || []).filter(x => x.client === id);
  const affs = (S.data.affaires || []).filter(a => a.client === id);
  const champ = (k, v) => { if ((c[k] || '') === v) return; enfiler('client.enregistrer', { id, [k]: v }, data => { data.clients.find(x => x.id === id)[k] = v; }); toast('Enregistré'); };
  const bascule = k => { const v = !oui(c[k]); enfiler('client.enregistrer', { id, [k]: v }, data => { data.clients.find(x => x.id === id)[k] = v ? 'oui' : 'non'; }); };
  const champs = [['adresse', 'Adresse'], ['cp', 'Code postal'], ['ville', 'Ville'], ['tel', 'Téléphone'], ['email', 'E-mail principal'], ['distanceKm', 'Distance du dépôt (km)']];
  return html`<${Retour}/>
    <div style="display:flex;flex-direction:column;gap:6px"><span class="pill p-gray">${c.type || 'Type à préciser'}</span><h1 class="ttl">${c.nom}</h1><span class="sub">Code Essabora ${c.id}${c.siret ? ' · SIRET ' + c.siret : ''}</span></div>
    <div class="card form" style="padding:14px">
      <label class="f" for="cl-type">Type<select id="cl-type" class="in" value=${c.type} onChange=${e => champ('type', e.target.value)}><option value="">À préciser</option>${TYPES_CLIENT.map(x => html`<option>${x}</option>`)}</select></label>
      ${champs.map(([k, l]) => html`<label class="f" for=${'cl-' + k}>${l}<input id=${'cl-' + k} class="in" value=${c[k] || ''} inputmode=${k === 'cp' || k === 'distanceKm' ? 'numeric' : k === 'tel' ? 'tel' : k === 'email' ? 'email' : 'text'} onChange=${e => champ(k, e.target.value.trim())}/></label>`)}
      ${c.factAdresse && html`<span class="sub">Facturation : ${c.factAdresse}</span>`}
      <label class="switch"><input type="checkbox" checked=${oui(c.osObligatoire)} onChange=${() => bascule('osObligatoire')}/> N° d'ordre de service obligatoire</label>
      <label class="switch"><input type="checkbox" checked=${oui(c.kmFactures)} onChange=${() => bascule('kmFactures')}/> Kilomètres facturés</label></div>
    <div style="display:flex;justify-content:space-between;align-items:center"><h2 class="sec">Affaires · ${affs.length}</h2><button class="btn sm" onClick=${() => ouvrir('affaire', { client: id })}>+ Affaire</button></div>
    <div class="list">${affs.length ? affs.map(a => html`<button class="row" onClick=${() => go('affaire', { id: a.id })}><span class="grow"><span class="t">${a.titre}</span><span class="sub">${a.numero || 'numéro en attente'}</span>${Pill(ST_AFF[a.statut] || ST_AFF.chiffrage)}</span>${I.chev}</button>`) : html`<div class="empty">Aucune affaire pour ce client.</div>`}</div>
    <${SectionItv} clientId=${id}/>
    <h2 class="sec">Historique</h2>
    <div class="list">${(() => { const h = elementsHistorique(id); return h.length ? h.map(x => html`<${LigneHisto} x=${x}/>`) : html`<div class="empty">Rien encore chez ce client.</div>`; })()}</div>
    <div style="display:flex;justify-content:space-between;align-items:center"><h2 class="sec">Contacts · ${contacts.length}</h2><button class="btn sm" onClick=${() => ouvrir('contact', { client: id })}>+ Contact</button></div>
    <div class="list">${contacts.length ? contacts.map(x => html`<button class="row" onClick=${() => ouvrir('contact', { client: id, id: x.id })}><span class="grow"><span class="t">${x.nom || x.email}</span>
      <span class="sub">${[x.fonction, x.site].filter(Boolean).join(' · ') || '—'}</span><span class="sub">${[x.tel, x.email].filter(Boolean).join(' · ')}</span>${oui(x.recoitBons) && Pill(['Reçoit les bons', 'p-green'])}</span>${I.chev}</button>`)
      : html`<div class="empty">Aucun contact. Ajoutez les personnes qui recevront les bons et PV.</div>`}</div>`;
}

function Parametres() {
  const p = S.data.parametres || {};
  const test = oui(p.modeTestMails);
  return html`<${Retour}/><h1 class="ttl">Paramètres</h1>
    <div class="list"><${Ligne} t="Utilisateurs" sub="Qui peut se connecter, rôles" onClick=${() => go('utilisateurs')}/></div>
    <div class="card form" style="padding:14px">
      <label class="switch"><input type="checkbox" checked=${test} onChange=${() => enfiler('parametres.enregistrer', { modeTestMails: test ? 'non' : 'oui' }, d => { d.parametres.modeTestMails = test ? 'non' : 'oui'; })}/> Mode test pour les mails</label>
      <span class="sub">Tant qu'il est activé, les bons, PV et récapitulatifs ne partent pas chez les clients : ils arrivent seulement chez les administrateurs. Activé pour vos essais : désactivez-le quand tout est prêt.</span></div>
    <div class="card form" style="padding:14px"><h2 class="sec">En-tête des bons PDF</h2>
      <span class="sub">SCE · 4 rue Cantley, 25290 Ornans · 06 76 390 390 · sce.cyresylvain@gmail.com</span>
      <label class="f" for="pa-s">SIRET<input id="pa-s" class="in" value=${p.siret || ''} onChange=${e => enfiler('parametres.enregistrer', { siret: e.target.value.trim() }, d => { d.parametres.siret = e.target.value.trim(); })}/></label>
      <label class="f" for="pa-t">N° de TVA intracommunautaire<input id="pa-t" class="in" value=${p.tva || ''} onChange=${e => enfiler('parametres.enregistrer', { tva: e.target.value.trim() }, d => { d.parametres.tva = e.target.value.trim(); })}/></label>
      <span class="sub">Laissés vides, ils n'apparaissent pas sur les bons.</span></div>
    <${ReglagesGestion}/>`;
}

/* ====================================================================== */
/* ---------- Lot 2 : affaires, notes, suivi, fichiers, tâches, véhicules ---------- */
const ST_AFF = { chiffrage: ['Chiffrage', 'p-amber'], attente: ['Attente réponse', 'p-violet'], encours: ['En cours', 'p-blue'], terminee: ['Terminée', 'p-green'], refuse: ['Devis refusé', 'p-gray'], facturee: ['Facturée', 'p-gray'], annulee: ['Annulée', 'p-gray'] };
const ST_VEH = { demande: ['Demandé', 'p-gray'], rdv: ['RDV pris', 'p-blue'], fait: ['Fait', 'p-green'] };
const FOURNISSEURS = ['Rexel', 'Sonepar', 'Reboul', 'Ebat', 'Autre'];
const CRENEAUX_RDV = ['Matin', 'Après-midi', 'Journée'];
const liste = k => (S.data && S.data[k]) || [];
const affaire = id => liste('affaires').find(a => a.id === id);
const maintenantLocal = () => { const d = new Date(); return iso(d) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const quand = s => { const v = versIso(s); if (!v) return ''; const [j, h] = v.split('T'); const d = fromIso(j); return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + (h ? ' à ' + h.slice(0, 5) : ''); };
const heuresFr = n => String(Math.round(Number(n) * 100) / 100).replace('.', ',') + ' h';

/* Dictée : la reconnaissance vocale du navigateur (Chrome, Safari). Sinon, le micro du clavier. */
const Reco = window.SpeechRecognition || window.webkitSpeechRecognition;
function Dicter({ set }) {
  const [on, setOn] = useState(false); const r = useRef(null);
  useEffect(() => () => r.current && r.current.abort(), []);
  if (!Reco) return html`<span class="sub" style="font-size:12px">Pour dicter, touchez le micro du clavier.</span>`;
  const bascule = () => {
    if (on) { r.current && r.current.stop(); return; }
    const rec = new Reco(); rec.lang = 'fr-FR'; rec.continuous = true; rec.interimResults = false;
    rec.onresult = e => { let t = ''; for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) t += e.results[i][0].transcript; t = t.trim(); if (t) set(p => (p ? p.replace(/\s*$/, ' ') : '') + t.charAt(0).toUpperCase() + t.slice(1)); };
    rec.onerror = e => { setOn(false); if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('Micro refusé : autorisez-le dans les réglages, ou utilisez le micro du clavier.'); else if (e.error === 'network') toast('La dictée demande du réseau. Utilisez le micro du clavier.'); };
    rec.onend = () => setOn(false);
    r.current = rec; try { rec.start(); setOn(true); } catch (e) { setOn(false); }
  };
  return html`<button type="button" class=${'btn sm dict' + (on ? ' on' : '')} onClick=${bascule}>${I.mic}${on ? 'J’écoute… toucher pour arrêter' : 'Dicter'}</button>`;
}

/* ---------- Chantiers et affaires ---------- */
/** Ce qui est clos : affaires terminées ou refusées, interventions terminées ou facturées, visites traitées. */
const CLOS_ITV = ['terminee', 'afacturer', 'facturee', 'devis_fait', 'devis_signe', 'devis_refuse'];
function elementsHistorique(clientId) {
  const out = [];
  liste('affaires').filter(a => (!clientId || a.client === clientId) && (clientId || ['terminee', 'refuse'].includes(a.statut))).forEach(a => out.push({
    date: versIso(a.maj || a.creeLe), client: a.client, t: a.titre, sub: (a.numero || '') + ' · affaire', pill: ST_AFF[a.statut] || ST_AFF.chiffrage, go: () => go('affaire', { id: a.id }) }));
  liste('interventions').filter(i => (!clientId || i.client === clientId) && (clientId || CLOS_ITV.includes(i.statut))).forEach(i => out.push({
    date: versIso(i.maj || i.creeLe), client: i.client, t: String(i.description || '').split('\n')[0].slice(0, 90) || i.numero, sub: (i.numero || '') + (estVisite(i) ? ' · visite pour devis' : i.affaire ? ' · intervention' : ' · dépannage isolé') + (i.facture ? ' · facture ' + i.facture : ''),
    pill: stItv(i), go: () => go('intervention', { id: i.id }) }));
  if (clientId) liste('bons').filter(b => b.statut !== 'brouillon' && (intervention(b.intervention) || {}).client === clientId).forEach(b => out.push({
    date: versIso(b.date), client: clientId, t: 'Bon ' + b.numero, sub: String(b.travaux || '').slice(0, 90), pill: b.valideLe ? ['Signé / validé', 'p-green'] : ['Pas encore validé', 'p-amber'],
    bon: b, go: () => go('intervention', { id: b.intervention }) }));
  return out.sort((x, y) => String(y.date).localeCompare(String(x.date)));
}
const LigneHisto = ({ x, avecClient }) => html`<div class="row" style="align-items:flex-start;cursor:pointer" onClick=${x.go}><span class="grow"><span class="sub">${x.date ? dateFr(x.date.slice(0, 10)) : ''}${avecClient ? ' · ' + nomClient(x.client) : ''}</span><span class="t">${x.t}</span><span class="sub">${x.sub}</span>${Pill(x.pill)}</span>
  ${x.bon && x.bon.pdfId !== undefined ? html`<button class="btn sm" onClick=${e => { e.stopPropagation(); ouvrir('voir', { id: x.bon.id, action: 'bon.lire', titre: x.bon.numero }); }}>PDF</button>` : I.chev}</div>`;

function Historique() {
  const [q, setQ] = useState(''); const [an, setAn] = useState('');
  const tous = elementsHistorique('');
  const annees = [...new Set(tous.map(x => String(x.date).slice(0, 4)).filter(Boolean))].sort().reverse();
  const res = tous.filter(x => (!an || String(x.date).startsWith(an)) && (!q || (nomClient(x.client) + ' ' + x.t + ' ' + x.sub).toLowerCase().includes(q.toLowerCase())));
  return html`<input class="in" type="search" aria-label="Rechercher dans l'historique" placeholder="Client, numéro, texte…" value=${q} onInput=${e => setQ(e.target.value)}/>
    ${annees.length > 0 && html`<div class="chips"><button class=${'chip' + (!an ? ' on' : '')} onClick=${() => setAn('')}>Toutes les années</button>${annees.map(y => html`<button class=${'chip' + (an === y ? ' on' : '')} onClick=${() => setAn(y)}>${y}</button>`)}</div>`}
    <div class="list">${res.length ? res.map(x => html`<${LigneHisto} x=${x} avecClient=${true}/>`) : html`<div class="empty">Rien dans l'historique${q || an ? ' pour cette recherche' : ' pour l’instant'}.</div>`}</div>`;
}

function Chantiers() {
  const [vueC, setVueC] = useState('encours');
  const [q, setQ] = useState(''); const [st, setSt] = useState('actives');
  const filtres = [['actives', 'En cours et à venir'], ['tout', 'Toutes'], ...Object.entries(ST_AFF).map(([k, v]) => [k, v[0]])];
  const res = liste('affaires').filter(a => (st === 'tout' ? a.statut !== 'annulee' : (st === 'actives' ? ['chiffrage', 'attente', 'encours'].includes(a.statut) : a.statut === st))
    && (!q || ((client(a.client) || {}).nom + ' ' + a.titre + ' ' + a.numero).toLowerCase().includes(q.toLowerCase())))
    .sort((x, y) => String(y.maj || y.creeLe).localeCompare(String(x.maj || x.creeLe)));
  return html`<h1 class="ttl">Chantiers</h1>
    <button class="big" onClick=${() => ouvrir('affaire', {})}><span class="ic">${I.plus}</span><span style="display:flex;flex-direction:column;gap:3px"><b style="font-size:16.5px">Nouvelle affaire</b><span style="font-size:12.5px;opacity:.9">Chantier, projet, dépannage suivi</span></span></button>
    <div class="list"><${Ligne} t="Clients" sub=${liste('clients').length + ' clients · coordonnées, contacts, historique'} onClick=${() => go('clients')}/>
      <${Ligne} t="Véhicules" sub="Entretiens, signalements" onClick=${() => go('vehicules')}/></div>
    <div class="tabs"><button class=${vueC === 'encours' ? 'on' : ''} onClick=${() => setVueC('encours')}>Affaires</button><button class=${vueC === 'histo' ? 'on' : ''} onClick=${() => setVueC('histo')}>Historique</button></div>
    ${vueC === 'histo' ? html`<${Historique}/>` : html`
    <input class="in" type="search" aria-label="Rechercher une affaire" placeholder="Rechercher une affaire ou un client…" value=${q} onInput=${e => setQ(e.target.value)}/>
    <div class="chips">${filtres.map(([k, l]) => html`<button class=${'chip' + (st === k ? ' on' : '')} onClick=${() => setSt(k)}>${l}</button>`)}</div>
    <div class="list">${res.length ? res.map(a => { const reste = liste('taches').filter(t => t.affaire === a.id && !oui(t.fait)).length;
      return html`<button class="row" onClick=${() => go('affaire', { id: a.id })}><span class="grow"><span class="t" style=${a.statut === 'annulee' ? STYLE_ANNULE : ''}>${a.titre}</span><span class="sub">${(client(a.client) || {}).nom || a.client} · ${a.numero || 'numéro en attente'}${reste ? ' · ' + reste + ' à faire' : ''}</span>${Pill(ST_AFF[a.statut] || ST_AFF.chiffrage)}</span>${I.chev}</button>`; })
      : html`<div class="empty">Aucune affaire${q || st !== 'tout' ? ' pour ce filtre' : ''}. Créez la première avec le bouton rouge.</div>`}</div>`}
`;
}

function FAffaire({ sh }) {
  const [q, setQ] = useState(''); const [cid, setCid] = useState(sh.client || ''); const [titre, setTitre] = useState(''); const [st, setSt] = useState('chiffrage'); const [devis, setDevis] = useState('');
  const c = cid ? client(cid) : null;
  const res = q.length < 2 ? [] : liste('clients').filter(x => (x.nom + ' ' + x.ville + ' ' + x.id).toLowerCase().includes(q.toLowerCase())).slice(0, 6);
  const ok = () => {
    const id = uid();
    enfiler('affaire.creer', { id, client: cid, titre: titre.trim(), statut: st, devis: devis.trim() }, d => { d.affaires = d.affaires || []; d.affaires.unshift({ id, numero: '', client: cid, titre: titre.trim(), statut: st, devis: devis.trim(), creePar: moi().id, creeLe: maintenantLocal(), maj: maintenantLocal() }); });
    maj(s => { s.sheet = null; s.nav.push({ s: 'affaire', id }); }); toast('Affaire créée');
  };
  return html`<${Entete} titre="Nouvelle affaire"/>
    ${!c ? html`<label class="f" for="na-q">Client<input id="na-q" class="in" autocomplete="off" placeholder="Nom, ville ou code…" value=${q} onInput=${e => setQ(e.target.value)}/></label>
        ${res.length > 0 && html`<div class="list">${res.map(x => html`<button class="row" onClick=${() => setCid(x.id)}><span class="grow"><span class="t">${x.nom}</span><span class="sub">${[x.type, x.ville].filter(Boolean).join(' · ')}</span></span></button>`)}</div>`}
        ${q.length >= 2 && !res.length && html`<div class="note">Aucun client trouvé. Vérifiez l'orthographe : la création de clients arrive avec le lot 3.</div>`}`
      : html`<div class="card" style="padding:12px 14px;display:flex;gap:10px;align-items:center"><span style="flex:1;min-width:0"><b>${c.nom}</b><br/><span class="sub">${[c.adresse, c.cp, c.ville].filter(Boolean).join(' ')}</span></span>${!sh.client && html`<button class="btn sm" onClick=${() => { setCid(''); setQ(''); }}>Changer</button>`}</div>`}
    <label class="f" for="na-t">Intitulé<input id="na-t" class="in" placeholder="Ex. : Armoire de commande ligne 2" value=${titre} onInput=${e => setTitre(e.target.value)}/></label>
    <label class="f" for="na-d">N° de devis Essabora (facultatif)<input id="na-d" class="in" autocomplete="off" placeholder="Ex. : DEV_23614" value=${devis} onInput=${e => setDevis(e.target.value)}/></label>
    <div class="f">Statut<div class="chips">${Object.entries(ST_AFF).filter(([k]) => !['refuse', 'annulee', 'facturee'].includes(k)).map(([k, v]) => html`<button class=${'chip' + (st === k ? ' on' : '')} onClick=${() => setSt(k)}>${v[0]}</button>`)}</div></div>
    <button class="btn pri full" disabled=${!c || !titre.trim()} onClick=${ok}>Créer l'affaire</button>`;
}

/** Passer une affaire directement en « Facturée » (administrateurs, définitif). */
function FFacturerAffaire({ sh }) {
  const a = affaire(sh.id); const [fac, setFac] = useState('');
  if (!a) return html`<${Entete} titre="Facturer"/><div class="empty">Affaire introuvable.</div>`;
  const itvs = liste('interventions').filter(i => i.affaire === a.id && !estVisite(i) && !['facturee', 'annulee'].includes(i.statut));
  const planif = itvs.filter(i => ['aplanifier', 'planifiee'].includes(i.statut));
  const planifiees = planif.filter(i => joursDe(i).length);
  return html`<${Entete} titre=${'Facturer · ' + (a.numero || a.titre)}/>
    <p style="margin:0;line-height:1.5">L'affaire « ${a.titre} » passe en <b>Facturée</b>, ainsi que ${itvs.length ? html`<b>${itvs.length} intervention${itvs.length > 1 ? 's' : ''}</b>` : 'aucune intervention (toutes déjà facturées)'}.</p>
    ${planif.length > 0 && html`<div class="note" role="alert" style="background:var(--brand-soft);color:var(--brand-text)">Attention : ${planif.length} intervention${planif.length > 1 ? 's ne sont' : ' n’est'} pas encore faite${planif.length > 1 ? 's' : ''}${planifiees.length ? ' (' + planifiees.length + ' planifiée' + (planifiees.length > 1 ? 's' : '') + ', retirée' + (planifiees.length > 1 ? 's' : '') + ' du planning et des agendas)' : ''}.</div>`}
    <label class="f" for="fa-n">N° de facture Essabora (facultatif)<input id="fa-n" class="in" autocomplete="off" value=${fac} onInput=${e => setFac(e.target.value)}/></label>
    <span class="sub">C'est définitif : on ne peut pas revenir en arrière.</span>
    <div class="btns"><button class="btn" style="flex:1" onClick=${fermer}>Annuler</button>
      <${BoutonAttente} class="btn pri" style="flex:1" texte="Facturation…" onClick=${async () => { const r = await direct('affaire.facturer', { id: a.id, facture: fac.trim() }); if (r && r.ok) { fermer(); if (r.info) toast(r.info); } }}>Passer en Facturée<//></div>`;
}

/** Ligne « N° de devis » modifiable sur une affaire ou une intervention sans affaire. */
function LigneDevis({ valeur, action, id, table }) {
  const [edit, setEdit] = useState(false); const [v, setV] = useState(valeur || '');
  const ok = () => {
    const devis = v.trim();
    enfiler(action, { id, devis }, d => { const x = (d[table] || []).find(y => y.id === id); if (x) { x.devis = devis; x.maj = maintenantLocal(); } });
    setEdit(false); toast(devis ? 'N° de devis enregistré' : 'N° de devis retiré');
  };
  if (!edit) return html`<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><span class="sub">N° de devis : <b style="color:var(--ink)">${valeur || '—'}</b></span>
    <button class="btn sm" onClick=${() => { setV(valeur || ''); setEdit(true); }}>${valeur ? 'Modifier' : 'Ajouter'}</button></div>`;
  return html`<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
    <input id=${'dv-' + id} aria-label="N° de devis" class="in" style="flex:1;min-width:140px" autocomplete="off" placeholder="Ex. : DEV_23614" value=${v} onInput=${e => setV(e.target.value)}/>
    <button class="btn sm pri" onClick=${ok}>Enregistrer</button><button class="btn sm" onClick=${() => setEdit(false)}>Annuler</button></div>`;
}

/** N° de devis d'un chantier : celui de l'affaire, ou celui de l'intervention sans affaire. */
function devisDe(id) {
  if (!id) return '';
  const i = intervention(id);
  if (i) { const a = i.affaire ? affaire(i.affaire) : null; return (a && a.devis) || i.devis || ''; }
  const a = affaire(id);
  return a ? a.devis || '' : '';
}

function Affaire({ id }) {
  const a = affaire(id); const [onglet_, setOnglet] = useState('notes');
  if (!a) return html`<${Retour}/><div class="empty">Affaire introuvable.</div>`;
  const c = client(a.client) || { nom: a.client };
  const reste = liste('taches').filter(t => t.affaire === id && !oui(t.fait)).length;
  const nbFichiers = liste('fichiers').filter(f => f.cible === id && f.categorie === 'affaire').length;
  const setStatut = st => enfiler('affaire.modifier', { id, statut: st }, d => { const x = d.affaires.find(y => y.id === id); x.statut = st; x.maj = maintenantLocal(); });
  const tabs = [['notes', 'Notes'], ['suivi', 'Suivi'], ['fichiers', 'Fichiers' + (nbFichiers ? ' · ' + nbFichiers : '')], ['taches', 'À faire' + (reste ? ' · ' + reste : '')]];
  return html`<${Retour}/>
    <div style="display:flex;flex-direction:column;gap:6px"><span class="sub">${a.numero || 'Numéro attribué à la synchronisation'} · <button class="back" style="display:inline;padding:0;min-height:0;color:var(--brand-text);text-align:left" onClick=${() => go('client', { id: a.client })}>${c.nom}</button></span><h1 class="ttl">${a.titre}</h1></div>
    <${LigneDevis} valeur=${a.devis} action="affaire.modifier" id=${id} table="affaires"/>
    ${a.statut === 'annulee' ? html`<div class="note" style="display:flex;flex-direction:column;gap:8px"><span><b>Affaire annulée.</b> Elle n'apparaît plus dans le planning ni les agendas ; les heures déjà saisies restent, avec la mention « ANNULÉE ».</span>
        ${estAdmin() && html`<${BoutonAttente} class="btn" onClick=${async () => { const r = await direct('affaire.annuler', { id, annuler: false }); if (r && r.ok && r.info) toast(r.info); }}>Désarchiver l'affaire<//>`}</div>`
      : a.statut === 'facturee' ? html`<div class="note"><b>Affaire facturée${a.facture ? ' · facture ' + a.facture : ''}.</b> Elle n'apparaît plus dans les affaires en cours.</div>`
      : html`<div class="chips" role="group" aria-label="Statut de l'affaire">${Object.entries(ST_AFF).filter(([k]) => !['annulee', 'facturee'].includes(k)).map(([k, v]) => html`<button class=${'chip' + (a.statut === k ? ' on' : '')} aria-pressed=${a.statut === k} onClick=${() => setStatut(k)}>${v[0]}</button>`)}</div>`}
    ${a.dossierUrl && html`<div><a class="btn sm" style="display:inline-flex;text-decoration:none;color:var(--ink)" href=${a.dossierUrl} target="_blank" rel="noopener">Ouvrir le dossier Drive</a></div>`}
    <${SectionItv} affaireId=${id}/>
    <div class="tabs">${tabs.map(([k, l]) => html`<button class=${onglet_ === k ? 'on' : ''} onClick=${() => setOnglet(k)}>${l}</button>`)}</div>
    ${onglet_ === 'notes' && html`<${Notes} cible=${id}/>`}
    ${onglet_ === 'suivi' && html`<${Suivi} a=${a}/>`}
    ${onglet_ === 'fichiers' && html`<${Fichiers} cible=${id} categorie="affaire"/>`}
    ${onglet_ === 'taches' && html`<${Taches} a=${a}/>`}
    ${estAdmin() && !['annulee', 'facturee'].includes(a.statut) && html`<button class="btn full" style="margin-top:12px" onClick=${() => ouvrir('facturerAffaire', { id })}>Passer l'affaire en Facturée…</button>`}
    ${estAdmin() && !['annulee', 'facturee'].includes(a.statut) && html`<button class="btn full" style="color:var(--brand-text)" onClick=${() => ouvrir('confirmer', {
      texte: 'Annuler l’affaire ' + (a.numero || '') + ' « ' + a.titre + ' » ? Elle et ses interventions passent « Annulée » : retirées du planning et des agendas Google. Les heures déjà saisies restent, avec la mention ANNULÉE. Rien n’est effacé, vous pourrez la désarchiver.',
      ok: () => direct('affaire.annuler', { id, annuler: true }) })}>Annuler l'affaire (créée par erreur)</button>`}`;
}

function Notes({ cible }) {
  const [t, setT] = useState(''); const [dicte, setDicte] = useState(false);
  const notes = liste('notes').filter(n => n.cible === cible).sort((x, y) => String(y.date).localeCompare(String(x.date)));
  const setTexte = f => { setDicte(true); setT(f); };
  const ok = () => { const id = uid(), texte = t.trim(); enfiler('note.ajouter', { id, cible, texte, dictee: dicte }, d => { d.notes = d.notes || []; d.notes.push({ id, cible, auteur: moi().id, date: maintenantLocal(), texte, dictee: dicte ? 'oui' : 'non' }); }); setT(''); setDicte(false); toast('Note enregistrée'); };
  const suppr = n => ouvrir('confirmer', { texte: 'Supprimer cette note ?', ok: () => enfiler('note.supprimer', { id: n.id }, d => { d.notes = d.notes.filter(x => x.id !== n.id); }) });
  return html`<div class="form"><textarea class="in" aria-label="Nouvelle note" placeholder="Écrivez, ou touchez « Dicter » et parlez." value=${t} onInput=${e => setT(e.target.value)}></textarea>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><${Dicter} set=${setTexte}/><button class="btn dark sm" style="margin-left:auto" disabled=${!t.trim()} onClick=${ok}>Enregistrer la note</button></div></div>
    ${notes.map(n => html`<div class="card" style="padding:12px 14px;display:flex;flex-direction:column;gap:6px">
      <span class="sub" style="display:flex;gap:8px;align-items:center"><b style="color:var(--ink)">${n.auteur}</b> · ${oui(n.dictee) ? 'dictée · ' : ''}${quand(n.date)}
        ${(n.auteur === moi().id || estAdmin()) && html`<button class="btn sm" style="margin-left:auto;min-height:30px" aria-label="Supprimer la note" onClick=${() => suppr(n)}>Supprimer</button>`}</span>
      <span style="line-height:1.5;white-space:pre-wrap">${n.texte}</span></div>`)}
    ${!notes.length && html`<div class="empty">Aucune note pour l'instant.</div>`}`;
}

function Taches({ a }) {
  const [type, setType] = useState('tache'); const [f, setF] = useState({ texte: '', fournisseur: reglages().fournisseurs[0] || '', reference: '', quantite: '1' });
  const taches = liste('taches').filter(t => t.affaire === a.id).sort((x, y) => (oui(x.fait) - oui(y.fait)) || String(x.creeLe).localeCompare(String(y.creeLe)));
  const ajouter = () => {
    const id = uid(); const t = { id, affaire: a.id, type, texte: f.texte.trim(), fournisseur: type === 'commande' ? f.fournisseur : '', reference: type === 'commande' ? f.reference.trim() : '', quantite: type === 'commande' ? f.quantite.trim() : '' };
    enfiler('tache.ajouter', t, d => { d.taches = d.taches || []; d.taches.push(Object.assign({ fait: 'non', creePar: moi().id, creeLe: maintenantLocal(), statut: type === 'commande' ? 'demande' : '' }, t)); });
    setF(Object.assign({}, f, { texte: '', reference: '', quantite: '1' })); toast(type === 'commande' ? 'Ajouté à commander' : 'Tâche ajoutée');
  };
  const cocher = t => { const fait = !oui(t.fait); enfiler('tache.cocher', { id: t.id, fait }, d => { const x = d.taches.find(y => y.id === t.id); Object.assign(x, fait ? { fait: 'oui', faitPar: moi().id, faitLe: maintenantLocal() } : { fait: 'non', faitPar: '', faitLe: '' }); }); };
  const suppr = t => ouvrir('confirmer', { texte: 'Supprimer « ' + t.texte + ' » ?', ok: () => enfiler('tache.supprimer', { id: t.id }, d => { d.taches = d.taches.filter(x => x.id !== t.id); }) });
  return html`<div class="card form" style="padding:12px">
      <div class="seg"><button class=${'chip' + (type === 'tache' ? ' on' : '')} onClick=${() => setType('tache')}>À faire</button><button class=${'chip' + (type === 'commande' ? ' on' : '')} onClick=${() => setType('commande')}>À commander</button></div>
      <input class="in" aria-label=${type === 'commande' ? 'Description du matériel' : 'Tâche'} placeholder=${type === 'commande' ? 'Description du matériel' : 'Ex. : Tirer la ligne du convoyeur'} value=${f.texte} onInput=${e => setF(Object.assign({}, f, { texte: e.target.value }))}/>
      ${type === 'commande' && html`<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px">
        <select class="in" aria-label="Fournisseur" value=${f.fournisseur} onChange=${e => setF(Object.assign({}, f, { fournisseur: e.target.value }))}>${reglages().fournisseurs.map(x => html`<option value=${x} selected=${f.fournisseur === x}>${x}</option>`)}</select>
        <input class="in" aria-label="Référence" placeholder="Réf." value=${f.reference} onInput=${e => setF(Object.assign({}, f, { reference: e.target.value }))}/>
        <input class="in" aria-label="Quantité" placeholder="Qté" value=${f.quantite} onInput=${e => setF(Object.assign({}, f, { quantite: e.target.value }))}/></div>`}
      <button class="btn dark" disabled=${!f.texte.trim()} onClick=${ajouter}>Ajouter la ligne</button></div>
    <div class="list">${taches.length ? taches.map(t => html`<div class="row" style="cursor:default;align-items:flex-start">
      ${t.type !== 'commande' && html`<button class="check" aria-label=${(oui(t.fait) ? 'Décocher : ' : 'Cocher : ') + t.texte} onClick=${() => cocher(t)}><span class=${'box' + (oui(t.fait) ? ' on' : '')}>${oui(t.fait) && I.ok}</span></button>`}
      <span class="grow">${t.type === 'commande' ? Pill(ST_MAT[statutMat(t)]) : html`<span class="pill p-blue">À faire</span>`}
        <span class=${'t ' + (oui(t.fait) ? 'done-t' : '')}>${t.texte}</span>
        ${t.type === 'commande' && html`<div class="mini"><span>Fournisseur<b>${t.fournisseur || '—'}</b></span><span>Réf.<b>${t.reference || '—'}</b></span><span>Qté<b>${t.quantite || '—'}</b></span></div>`}
        ${oui(t.fait) && t.type !== 'commande' && html`<span style="font-size:12.5px;color:var(--st-green);font-weight:600">Fait par ${t.faitPar} le ${quand(t.faitLe)}</span>`}
        ${t.type === 'commande' && html`<button class="btn sm" style="align-self:flex-start" onClick=${() => go('materiel')}>Suivre dans Matériel</button>`}</span>
      ${(t.creePar === moi().id || estAdmin()) && html`<button class="x" style="width:36px;height:36px;font-size:15px" aria-label=${'Supprimer ' + t.texte} onClick=${() => suppr(t)}>×</button>`}</div>`)
      : html`<div class="empty">Rien à faire ni à commander.</div>`}</div>`;
}

function Suivi({ a }) {
  const jours = Array.from({ length: 7 }, (_, n) => { const d = aujourdhui(); d.setDate(d.getDate() - n); return iso(d); });
  const [date, setDate] = useState(jours[0]); const [h, setH] = useState(''); const [trav, setTrav] = useState(''); const [reste, setReste] = useState(''); const [photos, setPhotos] = useState([]); const [envoi, setEnvoi] = useState(false);
  const entrees = liste('suivi').filter(x => x.affaire === a.id).sort((x, y) => String(y.date + y.creeLe).localeCompare(String(x.date + x.creeLe)));
  const total = entrees.reduce((s, x) => s + (Number(x.heures) || 0), 0);
  const heures = Number(String(h).replace(',', '.')) || 0;
  const ok = async () => {
    const id = uid(), lignes = reste.split('\n').map(x => x.trim()).filter(Boolean);
    const data = { id, affaire: a.id, date, heures, travaux: trav.trim(), reste: lignes };
    const local = d => { d.suivi = d.suivi || []; d.suivi.push({ id, affaire: a.id, date, auteur: moi().id, heures: String(heures), travaux: data.travaux, reste: lignes.join('\n'), creeLe: maintenantLocal() }); d.taches = d.taches || []; lignes.forEach((t, i) => d.taches.push({ id: id + '-r' + i, affaire: a.id, type: 'tache', texte: t, fait: 'non', creePar: moi().id, creeLe: maintenantLocal() })); };
    enfiler('suivi.ajouter', data, local);
    if (photos.length) { setEnvoi(true); await envoyerFichiers(photos, { cible: id, categorie: 'suivi' }); setEnvoi(false); }
    toast(photos.length ? 'Suivi enregistré, photos en cours d’envoi' : 'Suivi enregistré');
    setH(''); setTrav(''); setReste(''); setPhotos([]);
  };
  return html`<div class="card" style="padding:12px 14px;display:flex;justify-content:space-between;align-items:baseline"><span class="sub">Heures passées sur l'affaire</span><b style="font-size:20px;font-variant-numeric:tabular-nums">${heuresFr(total)}</b></div>
    <div class="card form" style="padding:12px">
      <div class="f">Jour<div class="chips">${jours.map(d => html`<button class=${'chip' + (date === d ? ' on' : '')} onClick=${() => setDate(d)}>${JOURS_L[fromIso(d).getDay()].slice(0, 3).toLowerCase()}. ${quand(d)}</button>`)}</div></div>
      <label class="f" for="su-h">Heures passées<input id="su-h" class="in" inputmode="decimal" placeholder="Ex. : 7,5" value=${h} onInput=${e => setH(e.target.value)}/></label>
      <label class="f" for="su-t">Travaux réalisés<textarea id="su-t" class="in" placeholder="Écrivez ou dictez ce qui a été fait." value=${trav} onInput=${e => setTrav(e.target.value)}></textarea></label>
      <${Dicter} set=${setTrav}/>
      <label class="f" for="su-r">Reste à faire (une ligne par tâche)<textarea id="su-r" class="in" placeholder=${'Ex. :\nRaccorder le convoyeur\nEssais avec le client'} value=${reste} onInput=${e => setReste(e.target.value)}></textarea></label>
      <div class="f">Photos (facultatif)<div class="btns"><label class="btn sm" style="flex:1">Prendre une photo<input type="file" accept="image/*" capture="environment" hidden onChange=${e => { setPhotos(p => [...p, ...e.target.files]); e.target.value = ''; }}/></label>
        <label class="btn sm" style="flex:1">Choisir des photos<input type="file" accept="image/*" multiple hidden onChange=${e => { setPhotos(p => [...p, ...e.target.files]); e.target.value = ''; }}/></label></div>
        ${photos.length > 0 && html`<span class="sub">${photos.length} photo(s) : ${photos.map(p => p.name).join(', ')}</span>`}</div>
      <span class="sub">Ces heures servent au suivi de l'affaire. Le pointage se fera à part (lot 5).</span>
      <button class="btn pri" disabled=${envoi || !heures || !trav.trim()} onClick=${ok}>${envoi ? 'Préparation des photos…' : 'Enregistrer le suivi du jour'}</button></div>
    ${entrees.map(e => { const ph = [...fichiersLocaux(e.id, 'suivi'), ...liste('fichiers').filter(f => f.categorie === 'suivi' && f.cible === e.id)];
      return html`<div class="card" style="padding:12px 14px;display:flex;flex-direction:column;gap:6px">
        <div style="display:flex;justify-content:space-between;gap:8px"><span class="sub"><b style="color:var(--ink)">${e.auteur}</b> · ${quand(e.date)}</span><b>${heuresFr(e.heures)}</b></div>
        <span style="line-height:1.5;white-space:pre-wrap">${e.travaux}</span>
        ${e.reste && html`<div class="note"><b style="color:var(--ink)">Reste à faire :</b> ${String(e.reste).split('\n').join(' · ')}</div>`}
        ${ph.length > 0 && html`<div class="btns">${ph.map(f => f._etat ? html`<span style="display:flex;gap:6px;align-items:center"><span class="sub">${f.nom}</span><${MarqueEnvoi} etat=${f._etat} op=${f._op}/></span>` : html`<button class="btn sm" onClick=${() => ouvrir('voir', { id: f.id, action: 'fichier.lire', titre: f.nom })}>Photo · ${f.nom}</button>`)}</div>`}</div>`; })}
    ${!entrees.length && html`<div class="empty">Aucune entrée de suivi pour l'instant.</div>`}`;
}

function Fichiers({ cible, categorie }) {
  const fichiers = [...fichiersLocaux(cible, categorie), ...liste('fichiers').filter(f => f.cible === cible && f.categorie === categorie).sort((x, y) => String(y.date).localeCompare(String(x.date)))];
  const ajouter = e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) envoyerFichiers(fs, { cible, categorie }); };
  const suppr = f => ouvrir('confirmer', { texte: 'Supprimer « ' + f.nom + ' » ? Il est mis à la corbeille du Drive.', ok: () => enfiler('fichier.supprimer', { id: f.id }, d => { d.fichiers = d.fichiers.filter(x => x.id !== f.id); }) });
  return html`<div class="btns"><label class="btn pri" style="flex:1">Prendre une photo<input type="file" accept="image/*" capture="environment" hidden onChange=${ajouter}/></label>
      <label class="btn" style="flex:1">Joindre un fichier<input type="file" multiple hidden onChange=${ajouter}/></label></div>
    <span class="sub">Photos, plans PDF, schémas SEE Electrical, programmes automates… (20 Mo au plus par fichier ; au-delà, déposez-le dans le dossier Drive). L'envoi se fait en arrière-plan, même sans réseau : il partira dès que possible.</span>
    <div class="list">${fichiers.length ? fichiers.map(f => html`<div class="row" style="cursor:default;align-items:flex-start"><span class="ftype">${ext(f.nom)}</span>
      <span class="grow"><span class="t">${f.nom}</span>${!f._etat && html`<span class="sub">${f.auteur} · ${quand(f.date)} · ${(Number(f.taille) / 1048576).toFixed(1).replace('.', ',')} Mo</span>`}
        <${MarqueEnvoi} etat=${f._etat} op=${f._op}/></span>
      ${!f._etat && html`<span class="btns" style="flex-shrink:0"><button class="btn sm" onClick=${() => ouvrir('voir', { id: f.id, action: 'fichier.lire', titre: f.nom })}>Voir</button>
      ${(f.auteur === moi().id || estAdmin()) && html`<button class="x" style="width:36px;height:36px;font-size:15px" aria-label=${'Supprimer ' + f.nom} onClick=${() => suppr(f)}>×</button>`}</span>`}</div>`)
      : html`<div class="empty">Aucun fichier pour l'instant.</div>`}</div>`;
}

/* ---------- Véhicules ---------- */
function Vehicules() {
  const admin = estAdmin();
  const vs = liste('vehicules').filter(v => oui(v.actif));
  return html`<${Retour}/><h1 class="ttl">Véhicules</h1>
    ${admin && html`<button class="btn" onClick=${() => ouvrir('vehicule', {})}>+ Ajouter un véhicule</button>`}
    ${!vs.length && html`<div class="empty">Aucun véhicule. ${admin ? 'Ajoutez-les avec le bouton ci-dessus.' : 'Un administrateur doit les ajouter.'}</div>`}
    ${vs.map(v => { const dem = liste('demandesVehicule').filter(x => x.vehicule === v.id).sort((x, y) => String(y.date).localeCompare(String(x.date)));
      return html`<div class="card" style="padding:14px;display:flex;flex-direction:column;gap:10px">
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start"><span style="display:flex;flex-direction:column;gap:2px"><b style="font-size:16px">${v.immat}</b><span class="sub">${v.modele || '—'}</span></span>
          <span style="display:flex;gap:6px;align-items:center"><span class="pill p-gray">${v.conducteur ? nomU(v.conducteur) : 'Véhicule commun'}</span>${admin && html`<button class="btn sm" onClick=${() => ouvrir('vehicule', { id: v.id })}>Modifier</button>`}</span></div>
        <div class="btns"><button class="btn sm" style="flex:1" onClick=${() => ouvrir('vdemande', { vehicule: v.id, mode: 'entretien' })}>Demande d'entretien</button><button class="btn sm pri" style="flex:1" onClick=${() => ouvrir('vdemande', { vehicule: v.id, mode: 'probleme' })}>Signaler un problème</button></div>
        ${dem.length > 0 && html`<div class="list">${dem.map(x => { const ph = [...fichiersLocaux(x.id, 'vehicule'), ...liste('fichiers').filter(f => f.categorie === 'vehicule' && f.cible === x.id)];
          return html`<div class="row" style="cursor:default;align-items:flex-start"><span class="grow"><span class="t">${x.type}${x.km ? ' · ' + x.km + ' km' : ''}</span><span class="sub">${x.description || '—'} · ${x.auteur} · ${quand(x.date)}</span>
          ${x.statut !== 'demande' && x.rdvDate && html`<span class="sub">RDV ${quand(x.rdvDate)} · ${x.rdvHeure ? 'à ' + x.rdvHeure.replace(':', 'h') : x.rdvCreneau} · ${nomU(x.rdvQui)}${x.garage ? ' · ' + x.garage : ''}</span>`}
          ${x.statut === 'rdv' && html`<${MarqueEnvoi} etat=${etatEnvoi(x.id, 'vdemande.rdv')} ok=${x.agenda ? 'Agenda Google ✓' : ''}/>`}${x.statut === 'rdv' && !x.agenda && !etatEnvoi(x.id, 'vdemande.rdv') && html`<span class="pill p-gray">Pas dans l'agenda Google (agenda pas partagé)</span>`}
          ${x.statut === 'fait' && x.montant && html`<span class="sub">Montant : ${String(x.montant).replace('.', ',')} €</span>`}
          ${Pill(ST_VEH[x.statut] || ST_VEH.demande)}
          ${ph.length > 0 && html`<span class="btns">${ph.map(f => f._etat ? html`<span style="display:flex;gap:6px;align-items:center"><span class="sub">${f.nom}</span><${MarqueEnvoi} etat=${f._etat} op=${f._op}/></span>` : html`<button class="btn sm" onClick=${() => ouvrir('voir', { id: f.id, action: 'fichier.lire', titre: f.nom })}>${f.nom}</button>`)}</span>`}
          ${admin && x.statut !== 'fait' && html`<button class="btn sm" style="align-self:flex-start;margin-top:4px" onClick=${() => ouvrir(x.statut === 'demande' ? 'vrdv' : 'vfait', { id: x.id })}>${x.statut === 'demande' ? 'RDV pris…' : 'Marquer fait…'}</button>`}</span></div>`; })}</div>`}
      </div>`; })}`;
}

function FVehicule({ sh }) {
  const v = sh.id ? liste('vehicules').find(x => x.id === sh.id) : null;
  const [f, setF] = useState(v ? { immat: v.immat, modele: v.modele, conducteur: v.conducteur } : { immat: '', modele: '', conducteur: '' });
  const ok = () => {
    const data = { id: v ? v.id : uid(), immat: f.immat.trim().toUpperCase(), modele: f.modele.trim(), conducteur: f.conducteur, actif: true };
    enfiler('vehicule.enregistrer', data, d => { d.vehicules = d.vehicules || []; const x = Object.assign({}, data, { actif: 'oui' }); const i = d.vehicules.findIndex(y => y.id === data.id); if (i >= 0) d.vehicules[i] = x; else d.vehicules.push(x); });
    fermer(); toast(v ? 'Véhicule modifié' : 'Véhicule ajouté');
  };
  const retirer = () => { enfiler('vehicule.enregistrer', { id: v.id, immat: v.immat, modele: v.modele, conducteur: v.conducteur, actif: false }, d => { d.vehicules.find(y => y.id === v.id).actif = 'non'; }); fermer(); toast('Véhicule retiré'); };
  return html`<${Entete} titre=${v ? v.immat : 'Nouveau véhicule'}/>
    <label class="f" for="vh-i">Immatriculation<input id="vh-i" class="in" style="text-transform:uppercase" placeholder="AA-123-AA" value=${f.immat} onInput=${e => setF(Object.assign({}, f, { immat: e.target.value }))}/></label>
    <label class="f" for="vh-m">Marque et modèle<input id="vh-m" class="in" placeholder="Ex. : Peugeot Partner" value=${f.modele} onInput=${e => setF(Object.assign({}, f, { modele: e.target.value }))}/></label>
    <label class="f" for="vh-c">Attribué à<select id="vh-c" class="in" value=${f.conducteur} onChange=${e => setF(Object.assign({}, f, { conducteur: e.target.value }))}><option value="">Véhicule commun (sans conducteur)</option>${S.data.utilisateurs.filter(u => u.actif).map(u => html`<option value=${u.id}>${u.prenom} ${u.nom}</option>`)}</select></label>
    <button class="btn pri full" disabled=${!f.immat.trim()} onClick=${ok}>Enregistrer</button>
    ${v && html`<button class="btn full" onClick=${retirer}>Retirer ce véhicule (vendu, rendu…)</button>`}`;
}

function FVDemande({ sh }) {
  const v = liste('vehicules').find(x => x.id === sh.vehicule); const pb = sh.mode === 'probleme';
  const [type, setType] = useState(pb ? 'Problème signalé' : 'Révision'); const [km, setKm] = useState(''); const [desc, setDesc] = useState(''); const [photo, setPhoto] = useState(null); const [envoi, setEnvoi] = useState(false);
  const ok = async () => {
    const id = uid(), data = { id, vehicule: v.id, type, km: km.trim(), description: desc.trim() };
    const local = d => { d.demandesVehicule = d.demandesVehicule || []; d.demandesVehicule.push(Object.assign({ statut: 'demande', auteur: moi().id, date: maintenantLocal() }, data)); };
    enfiler('vdemande.ajouter', data, local);
    if (photo) { setEnvoi(true); await envoyerFichiers([photo], { cible: id, categorie: 'vehicule' }); setEnvoi(false); }
    fermer(); toast(pb ? 'Problème signalé aux administrateurs' : 'Demande envoyée');
  };
  return html`<${Entete} titre=${(pb ? 'Signaler un problème · ' : 'Entretien · ') + v.immat}/>
    ${!pb && html`<div class="seg">${['Révision', 'Pneus', 'Autre'].map(x => html`<button class=${'chip' + (type === x ? ' on' : '')} onClick=${() => setType(x)}>${x}</button>`)}</div>`}
    <label class="f" for="vd-k">Kilométrage au compteur<input id="vd-k" class="in" inputmode="numeric" placeholder="Ex. : 84 500" value=${km} onInput=${e => setKm(e.target.value)}/></label>
    <label class="f" for="vd-d">${pb ? 'Que se passe-t-il ?' : 'Précisions'}<textarea id="vd-d" class="in" placeholder=${pb ? 'Ex. : voyant moteur allumé depuis ce matin' : 'Ex. : pneus avant usés'} value=${desc} onInput=${e => setDesc(e.target.value)}></textarea></label>
    <${Dicter} set=${setDesc}/>
    <label class="btn">${photo ? 'Photo : ' + photo.name : 'Ajouter une photo (facultatif)'}<input type="file" accept="image/*" capture="environment" hidden onChange=${e => setPhoto(e.target.files[0] || null)}/></label>
    <button class="btn pri full" disabled=${envoi || (pb ? !desc.trim() : !km.trim())} onClick=${ok}>${envoi ? 'Envoi…' : pb ? 'Signaler' : 'Envoyer la demande'}</button>`;
}

function FVRdv({ sh }) {
  const x = liste('demandesVehicule').find(y => y.id === sh.id); const v = liste('vehicules').find(y => y.id === x.vehicule);
  const [date, setDate] = useState(''); const [cr, setCr] = useState('Matin'); const [heure, setHeure] = useState(''); const [qui, setQui] = useState(v.conducteur || ''); const [garage, setGarage] = useState('');
  const ok = async () => {
    const data = { id: x.id, date, creneau: cr, heure, qui, garage: garage.trim() };
    enfiler('vdemande.rdv', data, d => Object.assign(d.demandesVehicule.find(y => y.id === x.id), { statut: 'rdv', rdvDate: date, rdvCreneau: cr, rdvHeure: heure, rdvQui: qui, garage: garage.trim() })); fermer(); toast('RDV enregistré');
  };
  return html`<${Entete} titre=${'RDV garage · ' + v.immat}/>
    <span class="sub">${x.type}${x.km ? ' · ' + x.km + ' km' : ''} · ${v.conducteur ? 'conducteur : ' + nomU(v.conducteur) : 'véhicule commun'}</span>
    <label class="f" for="vr-d">Date du rendez-vous <span class="pill p-red">Obligatoire</span><input id="vr-d" class="in" type="date" value=${date} onInput=${e => setDate(e.target.value)}/></label>
    <div class="f">Créneau<div class="chips">${CRENEAUX_RDV.map(c => html`<button class=${'chip' + (cr === c ? ' on' : '')} onClick=${() => setCr(c)}>${c}</button>`)}</div></div>
    <label class="f" for="vr-h">Heure précise (facultatif)<input id="vr-h" class="in" type="time" style="max-width:160px" value=${heure} onInput=${e => { const h = e.target.value; setHeure(h); if (h) setCr(Number(h.slice(0, 2)) < 12 ? 'Matin' : 'Après-midi'); }}/></label>
    <label class="f" for="vr-q">Qui emmène le véhicule ? <span class="pill p-red">Obligatoire</span><select id="vr-q" class="in" value=${qui} onChange=${e => setQui(e.target.value)}><option value="">Choisir une personne</option>${S.data.utilisateurs.filter(u => u.actif).map(u => html`<option value=${u.id}>${u.prenom} ${u.nom}</option>`)}</select></label>
    <label class="f" for="vr-g">Garage (facultatif)<input id="vr-g" class="in" placeholder="Ex. : Garage du Centre, Ornans" value=${garage} onInput=${e => setGarage(e.target.value)}/></label>
    <span class="sub">Le rendez-vous s'ajoute au planning et à l'agenda Google de cette personne.</span>
    <button class="btn pri full" disabled=${!date || !qui} onClick=${ok}>Valider le RDV</button>`;
}

function FVFait({ sh }) {
  const x = liste('demandesVehicule').find(y => y.id === sh.id); const v = liste('vehicules').find(y => y.id === x.vehicule);
  const [garage, setGarage] = useState(x.garage || ''); const [montant, setMontant] = useState(''); const [facture, setFacture] = useState(null); const [envoi, setEnvoi] = useState(false);
  const ok = async () => {
    setEnvoi(true);
    enfiler('vdemande.fait', { id: x.id, garage: garage.trim(), montant: montant.trim() }, d => Object.assign(d.demandesVehicule.find(y => y.id === x.id), { statut: 'fait', garage: garage.trim(), montant: montant.trim() }));
    if (facture) await envoyerFichiers([facture], { cible: x.id, categorie: 'vehicule', prefixe: 'Facture ' });
    setEnvoi(false); fermer(); toast(facture ? 'Entretien enregistré, facture en cours d’envoi' : 'Entretien enregistré');
  };
  return html`<${Entete} titre=${'Entretien fait · ' + v.immat}/>
    <label class="f" for="vf-g">Garage<input id="vf-g" class="in" value=${garage} onInput=${e => setGarage(e.target.value)}/></label>
    <label class="f" for="vf-m">Montant (€)<input id="vf-m" class="in" inputmode="decimal" value=${montant} onInput=${e => setMontant(e.target.value)}/></label>
    <label class="btn">${facture ? 'Facture : ' + facture.name : 'Photo de la facture (facultatif)'}<input type="file" accept="image/*,application/pdf" hidden onChange=${e => setFacture(e.target.files[0] || null)}/></label>
    <button class="btn pri full" disabled=${envoi} onClick=${ok}>${envoi ? 'Envoi…' : 'Enregistrer'}</button>`;
}

/* ====================================================================== */
/* ---------- Lots 3 et 4 : interventions, visites pour devis, bons, planning ---------- */
const ST_INT = { aplanifier: ['À planifier', 'p-amber'], planifiee: ['Planifiée', 'p-blue'], encours: ['En cours', 'p-violet'], terminee: ['Terminée', 'p-green'], afacturer: ['À facturer', 'p-red'], facturee: ['Facturée', 'p-gray'], annulee: ['Annulée', 'p-gray'] };
const ST_VIS = { aplanifier: ['Visite à planifier', 'p-amber'], planifiee: ['Visite planifiée', 'p-blue'], devis_afaire: ['Devis à faire', 'p-amber'], devis_fait: ['Devis fait', 'p-violet'], devis_signe: ['Devis signé', 'p-green'], devis_refuse: ['Devis refusé', 'p-gray'] };
const CRENEAUX = ['Matin', 'Après-midi', 'Journée', 'Soir'];
const intervention = id => liste('interventions').find(i => i.id === id);
const estVisite = i => i.categorie === 'visite';
const stItv = i => i.statut === 'annulee' ? ['Annulée', 'p-gray'] : (estVisite(i) ? ST_VIS : ST_INT)[i.statut] || ['?', 'p-gray'];
/** Chantier annulé (intervention annulée, ou son affaire). */
const estAnnule = id => { const i = intervention(id); if (i) return i.statut === 'annulee' || (i.affaire && (affaire(i.affaire) || {}).statut === 'annulee'); const a = affaire(id); return !!(a && a.statut === 'annulee'); };
const STYLE_ANNULE = 'opacity:.55;text-decoration:line-through';
const joursDe = i => String(i.jours || '').split(',').filter(Boolean);
const equipe = i => [i.tech1, i.tech2].filter(Boolean);
const nomClient = id => (client(id) || {}).nom || id;
const peutIntervenir = i => estAdmin() || [i.tech1, i.tech2, i.creePar].includes(moi().id);
const jourCourt = j => { const d = fromIso(j); return JOURS_L[d.getDay()].slice(0, 3).toLowerCase() + '. ' + pad(d.getDate()) + '/' + pad(d.getMonth() + 1); };
const ajouterJours = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const ouvre = d => d.getDay() !== 0 && d.getDay() !== 6;
const Maj = s => s.charAt(0).toUpperCase() + s.slice(1);
const heureMaintenant = () => { const d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const lienCarte = a => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(a);
const ErreurNote = ({ t }) => t ? html`<div class="note" role="alert" style="background:var(--brand-soft);color:var(--brand-text)">${t}</div>` : null;

/** Tout ce qui apparaît au planning un jour donné : interventions, visites, RDV garage. */
function rdvDuJour(j, qui) {
  const out = [];
  liste('interventions').filter(i => joursDe(i).includes(j) && (!qui || equipe(i).includes(qui))).forEach(i => out.push({
    cle: i.id, creneau: i.creneau, nom: nomClient(i.client), cls: estVisite(i) ? 'rdv' : i.urgence === 'urgente' ? 'urg' : '', i, techs: equipe(i),
    etiquette: i.urgence === 'urgente' ? 'URGENT' : estVisite(i) ? 'Devis' : '',
    sub: [i.adresse, equipe(i).join(' + ')].filter(Boolean).join(' · '), go: () => go('intervention', { id: i.id }),
  }));
  liste('demandesVehicule').filter(x => x.statut === 'rdv' && x.rdvDate === j && (!qui || x.rdvQui === qui)).forEach(x => {
    const v = liste('vehicules').find(y => y.id === x.vehicule) || {};
    out.push({ cle: x.id, creneau: x.rdvCreneau || 'Journée', nom: (v.immat || '') + (x.rdvHeure ? ' · ' + x.rdvHeure.replace(':', 'h') : ''), cls: 'veh', techs: [x.rdvQui], etiquette: 'Garage', sub: [x.type, x.garage, x.rdvQui].filter(Boolean).join(' · '), go: () => go('vehicules') });
  });
  // Rendez-vous saisis à la main dans Google Agenda (en gris), sauf ceux déjà transformés en intervention
  const transformes = new Set(liste('interventions').map(i => i.agendaSource).filter(Boolean));
  liste('agendaGoogle').filter(x => x.debut <= j && j <= x.fin && (!qui || x.utilisateur === qui) && !transformes.has(x.id)).forEach(x => out.push({
    cle: x.id, creneau: creneauAgenda(x), nom: (x.heure ? x.heure.split('-')[0].replace(':', 'h') + ' · ' : '') + x.titre, cls: 'agd', gris: true, techs: [x.utilisateur], etiquette: 'Agenda',
    sub: [x.heure ? x.heure.replace(/:/g, 'h').replace('-', ' – ') : 'Journée', x.lieu, nomU(x.utilisateur)].filter(Boolean).join(' · '), go: () => ouvrir('agendaEvt', { id: x.id }),
  }));
  return out.sort((a, b) => CRENEAUX.indexOf(a.creneau) - CRENEAUX.indexOf(b.creneau));
}

/** Créneau d'un rendez-vous Google Agenda d'après son heure de début. */
function creneauAgenda(x) {
  if (x.journee === 'oui' || !x.heure) return 'Journée';
  const h = x.heure.split('-')[0];
  return h < '12:00' ? 'Matin' : h < '18:00' ? 'Après-midi' : 'Soir';
}
const STYLE_GRIS = 'color:var(--st-gray);background:var(--st-gray-bg);border:1px dashed var(--muted)';

/* ---------- Couleurs par personne (planning) ---------- */
const PALETTE = [['jaune', 'Jaune'], ['orange', 'Orange'], ['rouge', 'Rouge'], ['rose', 'Rose'], ['violet', 'Violet'], ['bleu', 'Bleu'], ['cyan', 'Turquoise'], ['vert', 'Vert'], ['olive', 'Olive'], ['brun', 'Marron'], ['gris', 'Gris']];
const COULEUR_DEFAUT = { francis: 'jaune', alexis: 'vert', sylvain: 'rose' };
function couleurDe(id) {
  const u = utilisateur(id); if (!u) return 'gris';
  if (u.couleur && PALETTE.some(p => p[0] === u.couleur)) return u.couleur;
  const d = COULEUR_DEFAUT[String(u.prenom || '').toLowerCase()]; if (d) return d;
  const n = S.data.utilisateurs.findIndex(x => x.id === id); return PALETTE[(n + 4) % PALETTE.length][0];
}
const styleEv = techs => { const k = techs.filter(Boolean).map(couleurDe); if (!k.length) k.push('gris');
  return 'color:var(--pci-' + k[0] + ');background:' + (k.length > 1 ? 'linear-gradient(135deg,var(--pc-' + k[0] + ') 50%,var(--pc-' + k[1] + ') 50%)' : 'var(--pc-' + k[0] + ')'); };
const Pastille = ({ id }) => html`<span aria-hidden="true" style=${'width:12px;height:12px;border-radius:50%;flex-shrink:0;display:inline-block;background:var(--pcd-' + couleurDe(id) + ')'}></span>`;

/* ---------- Choix d'un client (recherche) ---------- */
function ChoixClient({ cid, setCid, fixe }) {
  const [q, setQ] = useState('');
  const c = cid ? client(cid) : null;
  const res = q.length < 2 ? [] : liste('clients').filter(x => (x.nom + ' ' + x.ville + ' ' + x.id).toLowerCase().includes(q.toLowerCase())).slice(0, 6);
  if (c) return html`<div class="card" style="padding:12px 14px;display:flex;gap:10px;align-items:center"><span style="flex:1;min-width:0"><b>${c.nom}</b><br/><span class="sub">${[c.adresse, c.cp, c.ville].filter(Boolean).join(' ')}</span></span>${!fixe && html`<button class="btn sm" onClick=${() => { setCid(''); setQ(''); }}>Changer</button>`}</div>`;
  return html`<label class="f" for="cc-q">Client<input id="cc-q" class="in" autocomplete="off" placeholder="Nom, ville ou code…" value=${q} onInput=${e => setQ(e.target.value)}/></label>
    ${res.length > 0 && html`<div class="list">${res.map(x => html`<button class="row" onClick=${() => setCid(x.id)}><span class="grow"><span class="t">${x.nom}</span><span class="sub">${[x.type, x.ville].filter(Boolean).join(' · ')}</span></span></button>`)}</div>`}
    ${q.length >= 2 && !res.length && html`<div class="note">Aucun client trouvé. Vérifiez l'orthographe.</div>`}`;
}

/* ---------- Nouvelle intervention / visite pour devis ---------- */
function FIntervention({ sh }) {
  const a0 = sh.affaire ? affaire(sh.affaire) : null;
  const [cat, setCat] = useState(sh.categorie || 'intervention');
  const [cid, setCid_] = useState(sh.client || (a0 && a0.client) || '');
  const [aff, setAff] = useState(sh.affaire || '');
  const [adresse, setAdresse] = useState(sh.adresse || ''); const [desc, setDesc] = useState(sh.description || ''); const [urg, setUrg] = useState('normale'); const [os, setOs] = useState(''); const [devis, setDevis] = useState('');
  const [fichiers, setFichiers] = useState([]); const [envoi, setEnvoi] = useState(false); const [err, setErr] = useState('');
  const c = cid ? client(cid) : null;
  const setCid = id => { setCid_(id); const x = client(id); setAdresse(x ? [x.adresse, x.cp, x.ville].filter(Boolean).join(' ') : ''); if (!sh.affaire) setAff(''); };
  useEffect(() => { if (c && !adresse) setAdresse([c.adresse, c.cp, c.ville].filter(Boolean).join(' ')); }, []);
  const visite = cat === 'visite';
  const affs = cid ? liste('affaires').filter(a => a.client === cid && a.statut !== 'refuse') : [];
  const osManquant = !visite && c && oui(c.osObligatoire) && !os.trim();
  const ok = async () => {
    setErr('');
    const id = uid();
    const data = { id, categorie: cat, client: cid, affaire: aff, adresse: adresse.trim(), description: desc.trim(), urgence: visite ? 'normale' : urg, os: os.trim(), devis: !visite && !aff ? devis.trim() : '', agendaSource: sh.agendaSource || '' };
    if (visite && !aff) data.nouvelleAffaire = { id: uid(), titre: desc.trim().split('\n')[0].slice(0, 80) };
    const local = d => {
      d.interventions = d.interventions || [];
      d.interventions.unshift(Object.assign({}, data, { numero: '', statut: 'aplanifier', tech1: estAdmin() ? '' : moi().id, tech2: '', jours: '', creneau: '', creePar: moi().id, creeLe: maintenantLocal(), maj: maintenantLocal(), affaire: aff || (data.nouvelleAffaire ? data.nouvelleAffaire.id : '') }));
      if (data.nouvelleAffaire) { d.affaires = d.affaires || []; d.affaires.unshift({ id: data.nouvelleAffaire.id, numero: '', client: cid, titre: data.nouvelleAffaire.titre, statut: 'chiffrage', creePar: moi().id, creeLe: maintenantLocal(), maj: maintenantLocal() }); }
    };
    enfiler('intervention.creer', data, local);
    if (fichiers.length) { setEnvoi(true); await envoyerFichiers(fichiers, { cible: id, categorie: 'intervention' }); setEnvoi(false); }
    maj(s => { s.sheet = null; s.nav.push({ s: 'intervention', id }); });
    toast((visite ? 'Visite pour devis créée' : 'Intervention créée') + (fichiers.length ? ', fichiers en cours d’envoi' : ''));
  };
  return html`<${Entete} titre=${visite ? 'Nouvelle visite pour devis' : 'Nouvelle intervention'}/>
    <div class="seg"><button class=${'chip' + (!visite ? ' on' : '')} onClick=${() => setCat('intervention')}>Intervention</button><button class=${'chip' + (visite ? ' on' : '')} onClick=${() => setCat('visite')}>Rendez-vous (visite pour devis)</button></div>
    <${ChoixClient} cid=${cid} setCid=${setCid} fixe=${!!sh.client || !!sh.affaire}/>
    ${c && html`<label class="f" for="ni-a">Affaire${visite ? '' : ' (facultatif)'}<select id="ni-a" class="in" value=${aff} onChange=${e => setAff(e.target.value)}>
        <option value="">${visite ? 'Nouvelle affaire, créée automatiquement' : 'Aucune (dépannage isolé)'}</option>${affs.map(a => html`<option value=${a.id} selected=${aff === a.id}>${(a.numero ? a.numero + ' · ' : '') + a.titre}</option>`)}</select></label>
      <label class="f" for="ni-ad">Adresse du chantier<input id="ni-ad" class="in" value=${adresse} onInput=${e => setAdresse(e.target.value)}/></label>`}
    <label class="f" for="ni-d">${visite ? 'Objet de la visite' : 'Description de la demande'}<textarea id="ni-d" class="in" placeholder=${visite ? 'Ex. : Devis éclairage LED de l’atelier' : 'Ex. : Le disjoncteur général saute dès qu’on lance le compresseur'} value=${desc} onInput=${e => setDesc(e.target.value)}></textarea></label>
    <${Dicter} set=${setDesc}/>
    ${!visite && html`<div class="f">Urgence<div class="seg"><button class=${'chip' + (urg === 'normale' ? ' on' : '')} onClick=${() => setUrg('normale')}>Normale</button><button class=${'chip' + (urg === 'urgente' ? ' on' : '')} onClick=${() => setUrg('urgente')}>Urgente</button></div></div>
      <label class="f" for="ni-os">N° d'ordre de service ou bon de commande ${c && oui(c.osObligatoire) ? html`<span class="pill p-red">Obligatoire pour ce client</span>` : '(facultatif)'}<input id="ni-os" class="in" value=${os} onInput=${e => setOs(e.target.value)}/></label>
      ${aff ? html`<span class="sub">N° de devis : celui de l'affaire${(affaire(aff) || {}).devis ? ' (' + affaire(aff).devis + ')' : ''}.</span>`
        : html`<label class="f" for="ni-dv">N° de devis Essabora (facultatif)<input id="ni-dv" class="in" autocomplete="off" placeholder="Ex. : DEV_23614" value=${devis} onInput=${e => setDevis(e.target.value)}/></label>`}`}
    <div class="f">Photos ou documents (facultatif)<div class="btns"><label class="btn sm" style="flex:1">Prendre une photo<input type="file" accept="image/*" capture="environment" hidden onChange=${e => { setFichiers(p => [...p, ...e.target.files]); e.target.value = ''; }}/></label>
      <label class="btn sm" style="flex:1">Joindre un fichier<input type="file" multiple hidden onChange=${e => { setFichiers(p => [...p, ...e.target.files]); e.target.value = ''; }}/></label></div>
      ${fichiers.length > 0 && html`<span class="sub">${fichiers.map(f => f.name).join(', ')} · envoyés en arrière-plan</span>`}</div>
    <${ErreurNote} t=${err}/>
    <button class="btn pri full" disabled=${envoi || !c || !desc.trim() || osManquant} onClick=${ok}>${envoi ? 'Préparation des fichiers…' : visite ? 'Créer la visite' : 'Créer l’intervention'}</button>
    ${!estAdmin() && html`<span class="sub">Un administrateur la planifiera.</span>`}`;
}

/* ---------- Fiche intervention ---------- */
function Intervention({ id }) {
  const i = intervention(id); const [ong, setOng] = useState('bons');
  if (!i) return html`<${Retour}/><div class="empty">Intervention introuvable.</div>`;
  const admin = estAdmin(), visite = estVisite(i), moiTech = peutIntervenir(i);
  const c = client(i.client) || { nom: i.client };
  const a = i.affaire ? affaire(i.affaire) : null;
  const origine = i.origine ? intervention(i.origine) : null;
  const travaux = visite ? liste('interventions').find(x => x.origine === i.id) : null;
  const br = brouillonDe(id);
  const bons = liste('bons').filter(b => b.intervention === id && b.statut !== 'brouillon').sort((x, y) => String(y.date + y.numero).localeCompare(String(x.date + x.numero)));
  const nbAFaire = liste('taches').filter(t => t.affaire === id && !oui(t.fait)).length;
  const nbFichiers = liste('fichiers').filter(f => f.cible === id && f.categorie === 'intervention').length;
  const statut = (st, extra) => {
    const local = d => {
      const x = d.interventions.find(y => y.id === id); x.statut = st === 'fait' ? 'devis_afaire' : st; if (extra && extra.facture) x.facture = extra.facture;
      const corr = { fait: 'chiffrage', devis_fait: 'attente', devis_signe: 'encours', devis_refuse: 'refuse' };
      if (visite && x.affaire && corr[st]) { const af = d.affaires.find(y => y.id === x.affaire); if (af) af.statut = corr[st]; }
      if (st === 'devis_signe' && extra && extra.travauxId) d.interventions.unshift({ id: extra.travauxId, numero: '', categorie: 'intervention', affaire: i.affaire, client: i.client, adresse: i.adresse, description: 'Travaux suite à la visite ' + i.numero, urgence: 'normale', os: i.os, statut: 'aplanifier', tech1: i.tech1, tech2: '', jours: '', creneau: '', origine: i.id, creePar: moi().id, creeLe: maintenantLocal() });
    };
    enfiler('intervention.statut', Object.assign({ id, statut: st }, extra || {}), local);
  };
  const signer = () => { const t = uid(); statut('devis_signe', { travauxId: t }); toast('Devis signé : travaux créés « À planifier »'); if (admin) ouvrir('planifier', { id: t }); };
  const actions = [];
  if (admin && (visite ? ['aplanifier', 'planifiee'].includes(i.statut) : !['afacturer', 'facturee'].includes(i.statut))) actions.push(html`<button class="btn dark" onClick=${() => ouvrir('planifier', { id })}>${joursDe(i).length ? 'Déplacer / modifier le planning' : 'Planifier'}</button>`);
  if (!visite) {
    if (moiTech && ['aplanifier', 'planifiee', 'encours', 'terminee'].includes(i.statut)) actions.push(html`<button class="btn pri" onClick=${() => ouvrir('bon', { id })}>${br ? 'Continuer le bon en cours' : 'Faire le bon d’intervention'}</button>`);
    if (moiTech && i.statut === 'encours') actions.push(html`<button class="btn" onClick=${() => ouvrir('confirmer', { texte: 'Marquer l’intervention terminée ?', ok: () => statut('terminee') })}>Marquer terminée</button>`);
    if (admin && i.statut === 'terminee') actions.push(html`<button class="btn" onClick=${() => statut('afacturer')}>Passer à « À facturer »</button>`);
    if (admin && i.statut === 'afacturer') actions.push(html`<button class="btn" onClick=${() => ouvrir('facture', { id })}>Marquer facturée…</button>`);
  } else {
    if (moiTech && ['aplanifier', 'planifiee'].includes(i.statut)) actions.push(html`<button class="btn pri" onClick=${() => ouvrir('confirmer', { texte: 'Visite faite ? Elle passera à « Devis à faire ». Pensez à mettre vos notes et photos avant.', ok: () => { statut('fait'); toast('Visite faite : devis à faire'); } })}>Visite faite</button>`);
    if (admin && i.statut === 'devis_afaire') actions.push(html`<button class="btn" onClick=${() => statut('devis_fait')}>Devis fait</button>`);
    if (admin && i.statut === 'devis_fait') actions.push(html`<button class="btn pri" onClick=${() => ouvrir('confirmer', { texte: 'Devis signé ? L’intervention des travaux sera créée « À planifier ».', ok: signer })}>Devis signé</button>`,
      html`<button class="btn" onClick=${() => ouvrir('confirmer', { texte: 'Devis refusé ? Le dossier sera clos (historique conservé).', ok: () => statut('devis_refuse') })}>Devis refusé</button>`);
    if (travaux && admin && travaux.statut === 'aplanifier') actions.push(html`<button class="btn pri" onClick=${() => ouvrir('planifier', { id: travaux.id })}>Planifier les travaux</button>`);
  }
  // Intervention annulée (ou son affaire) : plus aucune action, sauf désarchiver
  if (estAnnule(id)) {
    actions.length = 0;
    if (admin && !i.affaire) actions.push(html`<${BoutonAttente} class="btn" onClick=${() => direct('intervention.annuler', { id, annuler: false })}>Désarchiver l'intervention<//>`);
  } else if (admin && !i.affaire && i.statut !== 'facturee') actions.push(html`<button class="btn" style="color:var(--brand-text)" onClick=${() => ouvrir('confirmer', {
    texte: 'Annuler l’intervention ' + (i.numero || '') + ' ? Elle passe « Annulée » : retirée du planning et des agendas Google. Les heures déjà saisies restent, avec la mention ANNULÉE. Rien n’est effacé, vous pourrez la désarchiver.',
    ok: () => direct('intervention.annuler', { id, annuler: true }) })}>Annuler l'intervention (créée par erreur)</button>`);
  const tabs = visite ? [['notes', 'Notes'], ['fichiers', 'Photos' + (nbFichiers ? ' · ' + nbFichiers : '')]] : [['bons', 'Bons' + (bons.length + (br ? 1 : 0) ? ' · ' + (bons.length + (br ? 1 : 0)) : '')], ['notes', 'Notes'], ['fichiers', 'Photos' + (nbFichiers ? ' · ' + nbFichiers : '')], ...(!i.affaire ? [['taches', 'À faire' + (nbAFaire ? ' · ' + nbAFaire : '')]] : [])];
  const ongEff = tabs.some(t => t[0] === ong) ? ong : tabs[0][0];
  return html`<${Retour}/>
    <div style="display:flex;flex-direction:column;gap:6px">
      <span style="display:flex;gap:6px;flex-wrap:wrap">${Pill(stItv(i))}${visite && Pill(['Visite pour devis', 'p-violet'])}${i.urgence === 'urgente' && Pill(['Urgent', 'p-red'])}</span>
      <span class="sub">${i.numero || 'Numéro attribué à la synchronisation'}${i.facture ? ' · facture ' + i.facture : ''}</span>
      <h1 class="ttl"><button class="back" style="display:inline;padding:0;min-height:0;font:inherit;color:inherit" onClick=${() => go('client', { id: i.client })}>${c.nom}</button></h1></div>
    ${estAnnule(id) && html`<div class="note"><b>${i.statut === 'annulee' && !i.affaire ? 'Intervention annulée.' : 'Affaire annulée.'}</b> Plus dans le planning ni les agendas ; les heures déjà saisies restent, avec la mention « ANNULÉE ».</div>`}
    ${i.agendaAlerte && admin && html`<div class="note" role="alert" style="background:var(--brand-soft);color:var(--brand-text);display:flex;flex-direction:column;gap:8px">
      <span><b>Google Agenda :</b> ${i.agendaAlerte}.</span>
      <div class="btns"><button class="btn sm" style="flex:1" onClick=${() => { enfiler('intervention.planifier', { id, jours: joursDe(i), creneau: i.creneau, tech1: i.tech1, tech2: i.tech2 }, d => { const x = d.interventions.find(y => y.id === id); x.agendaAlerte = ''; }); toast('Remise dans les agendas Google'); }}>Remettre dans les agendas</button>
        <button class="btn sm" style="flex:1" onClick=${() => { enfiler('intervention.deplanifier', { id }, d => { const x = d.interventions.find(y => y.id === id); x.jours = ''; x.creneau = ''; x.agendaAlerte = ''; if (x.statut === 'planifiee') x.statut = 'aplanifier'; }); toast('Retirée du planning'); }}>Retirer du planning</button></div></div>`}
    ${!a && !visite && (admin || moiTech) && html`<${LigneDevis} valeur=${i.devis} action="intervention.modifier" id=${id} table="interventions"/>`}
    <div class="card" style="padding:14px"><dl class="kv">
      <dt>Demande</dt><dd style="white-space:pre-wrap">${i.description || '—'}</dd>
      <dt>Adresse</dt><dd>${i.adresse ? html`<a href=${lienCarte(i.adresse)} target="_blank" rel="noopener" style="color:var(--brand-text)">${i.adresse}</a>` : '—'}</dd>
      ${i.os && html`<dt>N° OS</dt><dd>${i.os}</dd>`}
      <dt>Quand</dt><dd>${joursDe(i).length ? joursDe(i).map(jourCourt).join(', ') + ' · ' + i.creneau : 'Pas encore planifiée'}</dd>
      <dt>Équipe</dt><dd>${equipe(i).length ? equipe(i).map(nomU).join(' + ') : 'À choisir à la planification'}</dd>
      ${joursDe(i).length > 0 && html`<dt>Agenda Google</dt><dd style="display:flex;flex-direction:column;gap:4px;align-items:flex-start">${etatEnvoi(i.id, 'intervention.planifier') ? html`<${MarqueEnvoi} etat="envoi"/>`
        : equipe(i).map(t => { const e = (i.agendaEtat || {})[t]; return html`<span class=${'pill ' + (e === 'ok' ? 'p-green' : e ? 'p-red' : 'p-gray')} style="white-space:normal;height:auto;text-align:left">${(utilisateur(t) || { prenom: t }).prenom} : ${e === 'ok' ? 'dans l’agenda ✓' : e ? 'pas dans l’agenda (' + e.replace(' avec sce.appli', '') + ')' : 'en attente'}</span>`; })}</dd>`}
      ${a && a.devis && html`<dt>Devis</dt><dd>${a.devis}</dd>`}
      ${a && html`<dt>Affaire</dt><dd><button class="back" style="display:inline;padding:0;min-height:0;color:var(--brand-text);text-align:left" onClick=${() => go('affaire', { id: a.id })}>${(a.numero ? a.numero + ' · ' : '') + a.titre}</button></dd>`}
      ${origine && html`<dt>Visite</dt><dd><button class="back" style="display:inline;padding:0;min-height:0;color:var(--brand-text);text-align:left" onClick=${() => go('intervention', { id: origine.id })}>${origine.numero || 'Visite pour devis'} · notes et photos</button></dd>`}
      ${travaux && html`<dt>Travaux</dt><dd><button class="back" style="display:inline;padding:0;min-height:0;color:var(--brand-text);text-align:left" onClick=${() => go('intervention', { id: travaux.id })}>${travaux.numero || 'Intervention'} · ${stItv(travaux)[0]}</button></dd>`}
    </dl>${moiTech && html`<button class="btn sm" style="margin-top:10px" onClick=${() => ouvrir('modifint', { id })}>Modifier</button>`}</div>
    ${actions.length > 0 && html`<div style="display:flex;flex-direction:column;gap:8px">${actions}</div>`}
    ${!visite && !moiTech && html`<div class="note">Seuls les techniciens de l'intervention et les administrateurs font les bons.</div>`}
    ${!visite && admin && ['encours', 'terminee', 'afacturer', 'facturee'].includes(i.statut) && html`<${RecapFacturation} i=${i}/>`}
    <div class="tabs">${tabs.map(([k, l]) => html`<button class=${ongEff === k ? 'on' : ''} onClick=${() => setOng(k)}>${l}</button>`)}</div>
    ${ongEff === 'bons' && br && html`<div class="card" style="padding:12px 14px;display:flex;flex-direction:column;gap:6px;border-color:var(--st-amber)">
        <b>Bon en cours · ${lignesDe(br).length} ligne(s) de temps · ${heuresTxt(lignesDe(br).reduce((t, l) => t + heuresLigne(l), 0))} h</b>
        <span class="sub">${String(br.travaux || 'Pas encore de description').slice(0, 120)}</span>
        ${etatEnvoi(br.id, 'bon.enregistrer') ? html`<${MarqueEnvoi} etat=${etatEnvoi(br.id, 'bon.enregistrer')}/>` : Pill(['Pas encore signé par le client', 'p-amber'])}
        ${moiTech && html`<button class="btn sm pri" style="align-self:flex-start" onClick=${() => ouvrir('bon', { id })}>Continuer le bon</button>`}</div>`}
    ${ongEff === 'bons' && html`<div class="list">${bons.length ? bons.map(b => html`<div class="row" style="cursor:default;align-items:flex-start"><span class="grow">
        <span class="t">${b.numero} · ${quand(b.date)} · ${heuresTxt(lignesDe(b).reduce((t, l) => t + heuresLigne(l), 0))} h</span><span class="sub">${[...new Set(lignesDe(b).map(l => l.tech))].join(', ') || b.auteur} · ${String(b.travaux).slice(0, 90)}</span>
        ${etatEnvoi(b.id, 'bon.creer') ? html`<${MarqueEnvoi} etat=${etatEnvoi(b.id, 'bon.creer')}/>` : b.valideLe ? Pill([b.mode === 'mail' ? 'Validé par mail (' + b.validePar + ')' : 'Signé par ' + (b.signataire || 'le client'), 'p-green']) : Pill(['En attente de validation par mail', 'p-amber'])}
        ${!etatEnvoi(b.id, 'bon.creer') && b.pdfId !== undefined && html`<span class="pill p-green">PDF sur le Drive et envoyé ✓</span>`}
        <span class="btns" style="margin-top:6px">${b.pdfId !== undefined && html`<button class="btn sm" onClick=${() => ouvrir('voir', { id: b.id, action: 'bon.lire', titre: b.numero })}>Voir le PDF</button>`}
          ${!b.valideLe && moiTech && html`<button class="btn sm" disabled=${!!etatEnvoi(b.id, 'bon.relancer')} onClick=${() => { enfiler('bon.relancer', { id: b.id }); toast('Relance en cours d’envoi…'); }}>${etatEnvoi(b.id, 'bon.relancer') ? 'Relance en cours…' : 'Renvoyer le mail'}</button>`}</span></span></div>`)
      : html`<div class="empty">${br ? 'Aucun bon clôturé pour l’instant.' : 'Aucun bon pour l’instant.'}</div>`}</div>`}
    ${ongEff === 'taches' && html`<${Taches} a=${{ id }}/>`}
    ${ongEff === 'notes' && html`<${Notes} cible=${id}/>`}
    ${ongEff === 'fichiers' && html`<${Fichiers} cible=${id} categorie="intervention"/>`}`;
}

function FModifInt({ sh }) {
  const i = intervention(sh.id);
  const [f, setF] = useState({ description: i.description || '', adresse: i.adresse || '', os: i.os || '', urgence: i.urgence || 'normale' });
  const set = (k, v) => setF(Object.assign({}, f, { [k]: v }));
  const ok = () => { enfiler('intervention.modifier', Object.assign({ id: i.id }, f), d => Object.assign(d.interventions.find(x => x.id === i.id), f)); fermer(); toast('Enregistré'); };
  return html`<${Entete} titre="Modifier"/>
    <label class="f" for="mi-d">Description<textarea id="mi-d" class="in" value=${f.description} onInput=${e => set('description', e.target.value)}></textarea></label>
    <label class="f" for="mi-a">Adresse<input id="mi-a" class="in" value=${f.adresse} onInput=${e => set('adresse', e.target.value)}/></label>
    ${!estVisite(i) && html`<label class="f" for="mi-o">N° d'ordre de service<input id="mi-o" class="in" value=${f.os} onInput=${e => set('os', e.target.value)}/></label>
      <div class="f">Urgence<div class="seg"><button class=${'chip' + (f.urgence === 'normale' ? ' on' : '')} onClick=${() => set('urgence', 'normale')}>Normale</button><button class=${'chip' + (f.urgence === 'urgente' ? ' on' : '')} onClick=${() => set('urgence', 'urgente')}>Urgente</button></div></div>`}
    <button class="btn pri full" onClick=${ok}>Enregistrer</button>`;
}

function FFacture({ sh }) {
  const [n, setN] = useState('');
  const ok = () => { enfiler('intervention.statut', { id: sh.id, statut: 'facturee', facture: n.trim() }, d => Object.assign(d.interventions.find(x => x.id === sh.id), { statut: 'facturee', facture: n.trim() })); fermer(); toast('Marquée facturée'); };
  return html`<${Entete} titre="Marquer facturée"/>
    <label class="f" for="fa-n">N° de facture Essabora<input id="fa-n" class="in" placeholder="Ex. : FA-2026-0312" value=${n} onInput=${e => setN(e.target.value)}/></label>
    <button class="btn pri full" disabled=${!n.trim()} onClick=${ok}>Valider</button>`;
}

/* ---------- Signature à l'écran ---------- */
function Signature({ onChange }) {
  const ref = useRef(null); const st = useRef({ dessin: false, vide: true });
  useEffect(() => {
    const cv = ref.current, r = cv.getBoundingClientRect(), k = window.devicePixelRatio || 1;
    cv.width = r.width * k; cv.height = r.height * k;
    const g = cv.getContext('2d'); g.scale(k, k); g.lineWidth = 2.4; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#111';
    const pos = e => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    const bas = e => { e.preventDefault(); cv.setPointerCapture(e.pointerId); st.current.dessin = true; const [x, y] = pos(e); g.beginPath(); g.moveTo(x, y); g.lineTo(x + .1, y + .1); g.stroke(); };
    const bouge = e => { if (!st.current.dessin) return; e.preventDefault(); const [x, y] = pos(e); g.lineTo(x, y); g.stroke(); };
    const haut = () => { if (!st.current.dessin) return; st.current.dessin = false; st.current.vide = false; onChange(exporter()); };
    const exporter = () => { const o = document.createElement('canvas'); o.width = 600; o.height = Math.round(600 * cv.height / cv.width); const og = o.getContext('2d'); og.fillStyle = '#fff'; og.fillRect(0, 0, o.width, o.height); og.drawImage(cv, 0, 0, o.width, o.height); return o.toDataURL('image/png').split(',')[1]; };
    cv.addEventListener('pointerdown', bas); cv.addEventListener('pointermove', bouge); cv.addEventListener('pointerup', haut); cv.addEventListener('pointercancel', haut);
    cv.effacer = () => { g.clearRect(0, 0, cv.width, cv.height); st.current.vide = true; onChange(''); };
    return () => { cv.removeEventListener('pointerdown', bas); cv.removeEventListener('pointermove', bouge); cv.removeEventListener('pointerup', haut); cv.removeEventListener('pointercancel', haut); };
  }, []);
  return html`<div style="display:flex;flex-direction:column;gap:6px"><canvas ref=${ref} class="sig" style="background:#fff" aria-label="Zone de signature du client"></canvas>
    <button type="button" class="btn sm" style="align-self:flex-end" onClick=${() => ref.current.effacer()}>Effacer la signature</button></div>`;
}

/* ---------- Bon d'intervention (modèle Word SCE, peut couvrir plusieurs jours) ---------- */
const lignesDe = b => { try { const l = JSON.parse((b && b.lignes) || '[]'); if (l.length) return l; } catch (e) { /* ancien bon */ } return b && b.arrivee ? [{ date: b.date, tech: b.auteur, arrivee: b.arrivee, depart: b.depart, pause: 0 }] : []; };
const heuresLigne = l => { if (!l.arrivee || !l.depart) return 0; const m = t => { const [h, mi] = String(t).split(':').map(Number); return h * 60 + mi; }; let n = m(l.depart) - m(l.arrivee); if (n < 0) n += 1440; return Math.max(0, n - (Number(l.pause) || 0)) / 60; };
const heuresTxt = h => String(Math.round(h * 100) / 100).replace('.', ',');
const brouillonDe = itvId => liste('bons').find(b => b.intervention === itvId && b.statut === 'brouillon');
const jsonListe = v => { try { return JSON.parse(v || '[]'); } catch (e) { return []; } };

function FBon({ sh }) {
  const i = intervention(sh.id); const c = client(i.client) || { nom: i.client };
  const a = i.affaire ? affaire(i.affaire) : null;
  const br = brouillonDe(i.id);
  const contacts = liste('contacts').filter(x => x.client === i.client);
  const [id] = useState(br ? br.id : uid());
  const [f, setF] = useState(() => ({
    contactSite: br ? br.contactSite || '' : '', telSite: br ? br.telSite || '' : (c.tel || ''),
    typeItv: br && br.typeItv ? br.typeItv : (i.affaire ? 'autre' : 'depannage'), typeAutre: br && br.typeAutre ? br.typeAutre : (a ? a.titre : ''),
    reference: br && br.reference ? br.reference : ([devisDe(i.id), i.os].filter(Boolean).join(' · ') || (a && a.numero) || ''),
    travaux: br ? br.travaux || '' : '', observations: br ? br.observations || '' : '',
  }));
  const [lignes, setLignes] = useState(() => { const l = lignesDe(br); return l.length ? l : [{ date: iso(new Date()), tech: moi().id, arrivee: '', depart: heureMaintenant(), pause: 0 }]; });
  const [mat, setMat] = useState(br ? jsonListe(br.materiel) : []); const [md, setMd] = useState(''); const [mq, setMq] = useState('1');
  const [photos, setPhotos] = useState(br && br.photos ? String(br.photos).split(',').filter(Boolean) : []); const [envoiPhoto, setEnvoiPhoto] = useState('');
  const [fin, setFin] = useState(false);
  const [termine, setTermine] = useState(false);
  const [mode, setMode] = useState('signature'); const [sig, setSig] = useState(''); const [signataire, setSignataire] = useState('');
  const proposes = [...(c.email ? [{ email: c.email.toLowerCase(), nom: 'Adresse principale', coche: !contacts.some(x => x.email && oui(x.recoitBons)) }] : []), ...contacts.filter(x => x.email).map(x => ({ email: x.email.toLowerCase(), nom: x.nom + (x.fonction ? ' · ' + x.fonction : ''), coche: oui(x.recoitBons) }))]
    .filter((x, n, t) => t.findIndex(y => y.email === x.email) === n);
  const [dest, setDest] = useState(proposes.filter(x => x.coche).map(x => x.email));
  const [nouv, setNouv] = useState(''); const [ajFiche, setAjFiche] = useState(true); const [confirme, setConfirme] = useState(false);
  const users = S.data.utilisateurs.filter(u => u.actif);
  const set = (k, v) => setF(p => Object.assign({}, p, { [k]: v }));
  const setTrav = fn => setF(p => Object.assign({}, p, { travaux: typeof fn === 'function' ? fn(p.travaux) : fn }));
  const setObs = fn => setF(p => Object.assign({}, p, { observations: typeof fn === 'function' ? fn(p.observations) : fn }));
  const setL = (n, k, v) => setLignes(ls => ls.map((l, j) => j === n ? Object.assign({}, l, { [k]: v }) : l));
  const total = lignes.reduce((s, l) => s + heuresLigne(l), 0);
  const nouvOk = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(nouv.trim());
  const tous = [...dest, ...(nouvOk ? [nouv.trim().toLowerCase()] : [])];
  const addMat = () => { if (!md.trim()) return; setMat([...mat, { d: md.trim(), q: mq.trim() || '1' }]); setMd(''); setMq('1'); };
  const ajouterPhotos = async e => {
    const fs = [...e.target.files]; e.target.value = ''; if (!fs.length) return;
    setEnvoiPhoto('Préparation des photos…');
    const ids = await envoyerFichiers(fs, { cible: i.id, categorie: 'intervention', prefixe: 'Bon ' + iso(new Date()) + ' ' });
    setPhotos(p => [...p, ...ids]); setEnvoiPhoto('');
  };
  const contenu = () => Object.assign({ id, intervention: i.id, lignes: lignes.filter(l => l.tech || l.arrivee), materiel: mat, photos }, f, { travaux: f.travaux.trim(), observations: f.observations.trim() });
  const local = (d, extra) => {
    d.bons = d.bons || [];
    const b = Object.assign({ id, numero: '', intervention: i.id, auteur: moi().id, statut: 'brouillon' }, f, { lignes: JSON.stringify(lignes), materiel: JSON.stringify(mat), photos: photos.join(',') }, extra || {});
    const k = d.bons.findIndex(x => x.id === id); if (k >= 0) d.bons[k] = Object.assign(d.bons[k], b); else d.bons.unshift(b);
    const x = d.interventions.find(y => y.id === i.id); if (['aplanifier', 'planifiee'].includes(x.statut)) x.statut = 'encours';
  };
  const lignesOk = lignes.some(l => l.tech && l.arrivee && l.depart);
  const enregistrer = () => { enfiler('bon.enregistrer', contenu(), d => local(d)); fermer(); toast('Bon en cours enregistré : vous pourrez le compléter au prochain passage'); };
  const pret = lignesOk && f.travaux.trim() && (mode === 'signature' ? !!sig : tous.length > 0) && confirme;
  const cloturer = () => {
    if (nouvOk && ajFiche) enfiler('contact.enregistrer', { id: uid(), client: i.client, nom: '', fonction: '', tel: '', email: nouv.trim().toLowerCase(), site: '', recoitBons: true }, d => { d.contacts.push({ id: uid(), client: i.client, nom: '', email: nouv.trim().toLowerCase(), recoitBons: 'oui' }); });
    enfiler('bon.creer', Object.assign(contenu(), { mode, signataire: signataire.trim(), signature: mode === 'signature' ? sig : '', destinataires: tous, termine }), d => {
      local(d, { statut: 'final', numero: 'Bon en cours d’envoi', date: iso(new Date()), mode, signataire: signataire.trim(), valideLe: mode === 'signature' ? maintenantLocal() : '', validePar: mode === 'signature' ? signataire.trim() : '', termine: termine ? 'oui' : 'non' });
      if (termine) d.interventions.find(y => y.id === i.id).statut = 'terminee';
    });
    fermer(); toast(navigator.onLine ? 'Bon clôturé : PDF et mails en cours d’envoi…' : 'Bon gardé sur le téléphone : il partira au retour du réseau');
  };
  return html`<${Entete} titre=${br ? 'Bon d’intervention en cours' : 'Bon d’intervention'}/>
    <span class="sub">${c.nom} · ${i.numero}${br ? ' · commencé, à compléter' : ''}</span>
    <h2 class="sec">Informations client</h2>
    <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">
      <label class="f" for="bn-cs">Contact sur site<input id="bn-cs" class="in" list="bn-contacts" value=${f.contactSite} onInput=${e => { const v = e.target.value; set('contactSite', v); const k = contacts.find(x => x.nom === v); if (k && k.tel) set('telSite', k.tel); }}/></label>
      <label class="f" for="bn-ts">Tél.<input id="bn-ts" class="in" inputmode="tel" value=${f.telSite} onInput=${e => set('telSite', e.target.value)}/></label></div>
    <datalist id="bn-contacts">${contacts.map(x => html`<option value=${x.nom}/>`)}</datalist>
    <div class="f">Type d'intervention<div class="seg"><button class=${'chip' + (f.typeItv === 'depannage' ? ' on' : '')} onClick=${() => set('typeItv', 'depannage')}>Dépannage</button><button class=${'chip' + (f.typeItv === 'autre' ? ' on' : '')} onClick=${() => set('typeItv', 'autre')}>Autre</button></div></div>
    ${f.typeItv === 'autre' && html`<input class="in" aria-label="Autre type d'intervention" placeholder="Ex. : Mise en service armoire" value=${f.typeAutre} onInput=${e => set('typeAutre', e.target.value)}/>`}
    <label class="f" for="bn-ref">Référence chantier / commande<input id="bn-ref" class="in" value=${f.reference} onInput=${e => set('reference', e.target.value)}/></label>

    <h2 class="sec">Temps passé · ${heuresTxt(total)} h</h2>
    ${lignes.map((l, n) => html`<div class="card" style="padding:10px;display:flex;flex-direction:column;gap:6px">
      <div style="display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr) auto;gap:6px;align-items:end">
        <label class="f" for=${'bl-d' + n}>Date<input id=${'bl-d' + n} class="in" type="date" value=${l.date} onInput=${e => setL(n, 'date', e.target.value)}/></label>
        <label class="f" for=${'bl-t' + n}>Intervenant<select id=${'bl-t' + n} class="in" value=${l.tech} onChange=${e => setL(n, 'tech', e.target.value)}>${users.map(u => html`<option value=${u.id} selected=${l.tech === u.id}>${u.prenom}</option>`)}</select></label>
        <button class="x" style="width:40px;height:40px" aria-label="Retirer la ligne" disabled=${lignes.length < 2} onClick=${() => setLignes(lignes.filter((_, j) => j !== n))}>×</button></div>
      <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) auto;gap:6px;align-items:end">
        <label class="f" for=${'bl-a' + n}>Arrivée<input id=${'bl-a' + n} class="in" type="time" value=${l.arrivee} onInput=${e => setL(n, 'arrivee', e.target.value)}/></label>
        <label class="f" for=${'bl-p' + n}>Départ<input id=${'bl-p' + n} class="in" type="time" value=${l.depart} onInput=${e => setL(n, 'depart', e.target.value)}/></label>
        <label class="f" for=${'bl-z' + n}>Pause (min)<input id=${'bl-z' + n} class="in" inputmode="numeric" value=${l.pause || ''} placeholder="0" onInput=${e => setL(n, 'pause', e.target.value.replace(/\D/g, ''))}/></label>
        <b style="padding-bottom:12px;white-space:nowrap">${heuresTxt(heuresLigne(l))} h</b></div>
      <label class="f" for=${'bl-k' + n} style="max-width:180px">Km aller-retour (facturés)<input id=${'bl-k' + n} class="in" inputmode="decimal" placeholder="0" value=${l.km || ''} onInput=${e => setL(n, 'km', e.target.value)}/></label></div>`)}
    <button class="btn" onClick=${() => setLignes([...lignes, { date: iso(new Date()), tech: moi().id, arrivee: '', depart: '', pause: 0 }])}>+ Ajouter une ligne (autre jour ou autre intervenant)</button>

    <label class="f" for="bn-t">Description de l'intervention<textarea id="bn-t" class="in" placeholder="Travaux réalisés, constat, pièces remplacées…" value=${f.travaux} onInput=${e => set('travaux', e.target.value)}></textarea></label>
    <${Dicter} set=${setTrav}/>
    <label class="f" for="bn-o">Observations / reste à faire (une ligne par tâche)<textarea id="bn-o" class="in" placeholder=${'Reste à faire, matériel à commander, remarques…\nChaque ligne devient une tâche « À faire ».'} value=${f.observations} onInput=${e => set('observations', e.target.value)}></textarea></label>
    <${Dicter} set=${setObs}/>
    <div class="f">Matériel posé (page 2 du bon)
      ${mat.length > 0 && html`<div class="list">${mat.map((m, n) => html`<div class="row" style="cursor:default;padding:8px 12px"><span class="grow">${m.d}</span><b>${m.q}</b><button class="x" style="width:32px;height:32px;font-size:14px" aria-label=${'Retirer ' + m.d} onClick=${() => setMat(mat.filter((_, k) => k !== n))}>×</button></div>`)}</div>`}
      <div style="display:grid;grid-template-columns:minmax(0,1fr) 64px auto;gap:6px"><input class="in" aria-label="Matériel" placeholder="Ex. : Disjoncteur 2P 16 A" value=${md} onInput=${e => setMd(e.target.value)}/><input class="in" aria-label="Quantité" value=${mq} onInput=${e => setMq(e.target.value)}/><button class="btn" onClick=${addMat}>Ajouter</button></div></div>
    <div class="f">Photos (page 2 du bon)${photos.length ? ' · ' + photos.length : ''}
      <div class="btns"><label class="btn sm" style="flex:1">Prendre une photo<input type="file" accept="image/*" capture="environment" hidden disabled=${!!envoiPhoto} onChange=${ajouterPhotos}/></label>
        <label class="btn sm" style="flex:1">Choisir des photos<input type="file" accept="image/*" multiple hidden disabled=${!!envoiPhoto} onChange=${ajouterPhotos}/></label></div>
      <span class="sub">${envoiPhoto || 'Envoyées en arrière-plan, même sans réseau.'}</span></div>

    ${!fin ? html`<div style="display:flex;flex-direction:column;gap:8px;margin-top:4px">
        <button class="btn dark full" disabled=${!lignes.length} onClick=${enregistrer}>Enregistrer, le chantier continue</button>
        <button class="btn pri full" disabled=${!lignesOk || !f.travaux.trim()} onClick=${() => setFin(true)}>Terminer et faire signer le client</button>
        ${(!lignesOk || !f.travaux.trim()) && html`<span class="sub">Pour faire signer : au moins une ligne de temps complète (arrivée et départ) et la description.</span>`}</div>`
    : html`<h2 class="sec">Validation du client</h2>
      <label class="switch"><input type="checkbox" checked=${termine} onChange=${() => setTermine(!termine)}/> Travaux terminés (sinon : un autre bon suivra)</label>
      <div class="seg"><button class=${'chip' + (mode === 'signature' ? ' on' : '')} onClick=${() => setMode('signature')}>Signature sur l'écran</button><button class=${'chip' + (mode === 'mail' ? ' on' : '')} onClick=${() => setMode('mail')}>Client absent : par mail</button></div>
      ${mode === 'signature' ? html`<span class="sub">Le client signe pour « Bon pour accord ».</span><${Signature} onChange=${setSig}/><input class="in" aria-label="Nom du signataire" placeholder="Nom du signataire" value=${signataire} onInput=${e => setSignataire(e.target.value)}/>`
        : html`<span class="sub">Le client reçoit le bon en PDF avec un bouton « Je valide ». La validation s'enregistre ici.</span>`}
      <div class="f">Envoyer le bon à
        ${proposes.length ? html`<div class="list">${proposes.map(x => html`<label class="row" style="cursor:pointer"><input type="checkbox" checked=${dest.includes(x.email)} onChange=${() => { setConfirme(false); setDest(dest.includes(x.email) ? dest.filter(y => y !== x.email) : [...dest, x.email]); }}/><span class="grow"><span class="t">${x.email}</span><span class="sub">${x.nom}</span></span></label>`)}</div>`
          : html`<span class="sub">Aucune adresse sur la fiche client.</span>`}
        <input class="in" type="email" inputmode="email" aria-label="Autre adresse" placeholder="Autre adresse e-mail" value=${nouv} onInput=${e => { setConfirme(false); setNouv(e.target.value); }}/>
        ${nouvOk && html`<label class="switch"><input type="checkbox" checked=${ajFiche} onChange=${() => setAjFiche(!ajFiche)}/> Ajouter ce contact à la fiche client</label>`}
        <label class="switch" style="font-weight:600"><input type="checkbox" checked=${confirme} onChange=${() => setConfirme(!confirme)}/> ${tous.length ? 'Je confirme l’envoi à : ' + tous.join(', ') : mode === 'mail' ? 'Il faut au moins une adresse pour la validation par mail' : 'Je confirme : sans adresse, le bon part seulement aux administrateurs'}</label></div>
      ${oui((S.data.parametres || {}).modeTestMails) && html`<div class="note">Mode test : le mail client arrivera chez les administrateurs à la place du client.</div>`}
      <button class="btn pri full" disabled=${!pret} onClick=${cloturer}>${mode === 'signature' ? 'Valider le bon signé' : 'Envoyer pour validation par mail'}</button>
      ${!pret && html`<span class="sub">À remplir : ${[mode === 'signature' && !sig && 'signature', mode === 'mail' && !tous.length && 'adresse', !confirme && 'confirmation des destinataires'].filter(Boolean).join(', ')}.</span>`}
      <button class="btn full" onClick=${() => setFin(false)}>Revenir au bon</button>`}`;
}

/* ---------- Calendrier de sélection (planification) ---------- */
function CalSelection({ sel, setSel, charge }) {
  const [mois, setMois] = useState(() => { const d = sel.length ? fromIso(sel[0]) : aujourdhui(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [dernier, setDernier] = useState(null);
  const debut = ajouterJours(mois, -((mois.getDay() + 6) % 7));
  const cases = Array.from({ length: 42 }, (_, n) => ajouterJours(debut, n));
  const toucher = j => {
    if (sel.includes(j)) { setSel(sel.filter(x => x !== j)); setDernier(null); return; }
    if (sel.length === 1 && dernier === sel[0]) {
      const [a, b] = [sel[0], j].sort(); const out = [];
      for (let d = fromIso(a); iso(d) <= b; d = ajouterJours(d, 1)) if (ouvre(d) || iso(d) === a || iso(d) === b) out.push(iso(d));
      setSel(out); setDernier(null); return;
    }
    setSel([...sel, j].sort()); setDernier(sel.length === 0 ? j : null);
  };
  return html`<div style="display:flex;flex-direction:column;gap:8px">
    <div style="display:flex;align-items:center;justify-content:space-between"><button class="btn sm" aria-label="Mois précédent" onClick=${() => setMois(new Date(mois.getFullYear(), mois.getMonth() - 1, 1))}>${I.left}</button>
      <b>${Maj(MOIS[mois.getMonth()])} ${mois.getFullYear()}</b><button class="btn sm" aria-label="Mois suivant" style="transform:scaleX(-1)" onClick=${() => setMois(new Date(mois.getFullYear(), mois.getMonth() + 1, 1))}>${I.left}</button></div>
    <div class="month">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map(x => html`<span class="sub" style="text-align:center;font-weight:700;border:none;background:none;min-height:0">${x}</span>`)}
      ${cases.map(d => { const j = iso(d), l = charge(j), techs = [...new Set(l.flatMap(x => x.techs || []))].filter(Boolean); return html`<button class=${(j === iso(aujourdhui()) ? 'today ' : '') + (d.getMonth() !== mois.getMonth() ? 'out ' : '') + (sel.includes(j) ? 'sel' : '')} aria-pressed=${sel.includes(j)} aria-label=${jourCourt(j) + (l.length ? ', ' + l.length + ' rendez-vous' : '')} onClick=${() => toucher(j)}>${d.getDate()}${techs.length > 0 && html`<span style="display:flex;gap:3px;flex-wrap:wrap;margin-top:4px">${techs.map(t => html`<${Pastille} id=${t}/>`)}</span>`}</button>`; })}</div>
    <span class="sub">Un jour touché = ce jour. Un 2ᵉ jour = tous les jours ouvrés entre les deux. Toucher un jour choisi le retire, toucher un autre jour l'ajoute seul.</span>
    ${sel.length > 0 && html`<span class="sub" style="color:var(--ink)"><b>${sel.length} jour${sel.length > 1 ? 's' : ''} :</b> ${sel.map(jourCourt).join(', ')}</span>`}</div>`;
}

function FPlanifier({ sh }) {
  const i = intervention(sh.id);
  const [sel, setSel] = useState(joursDe(i)); const [cr, setCr] = useState(i.creneau || 'Matin');
  const [t1, setT1] = useState(i.tech1 || ''); const [t2, setT2] = useState(i.tech2 || ''); const [envoi, setEnvoi] = useState(false);
  const users = S.data.utilisateurs.filter(u => u.actif);
  const charge = j => rdvDuJour(j).filter(x => x.cle !== i.id);
  const prevus = sel.flatMap(j => charge(j).map(x => Object.assign({ j }, x)));
  const chevauche = (a, b) => a === b || a === 'Journée' || b === 'Journée';
  const conflits = [t1, t2].filter(Boolean).flatMap(t => prevus.filter(x => (x.techs || []).includes(t) && chevauche(x.creneau, cr)).map(x => (utilisateur(t) || { prenom: t }).prenom + ' est déjà ' + (x.cls === 'veh' ? 'au garage (' + x.nom + ')' : 'chez ' + x.nom) + ' le ' + jourCourt(x.j) + ' · ' + String(x.creneau).toLowerCase()));
  const ok = async () => {
    const data = { id: i.id, jours: sel, creneau: cr, tech1: t1, tech2: t2 !== t1 ? t2 : '' };
    const local = d => { const x = d.interventions.find(y => y.id === i.id); Object.assign(x, { jours: sel.join(','), creneau: cr, tech1: t1, tech2: data.tech2 }); if (x.statut === 'aplanifier') x.statut = 'planifiee'; };
    enfiler('intervention.planifier', data, local); fermer(); toast('Planifié : ajout aux agendas Google en arrière-plan');
  };
  const retirer = () => { enfiler('intervention.deplanifier', { id: i.id }, d => { const x = d.interventions.find(y => y.id === i.id); x.jours = ''; x.creneau = ''; if (x.statut === 'planifiee') x.statut = 'aplanifier'; }); fermer(); toast('Retirée du planning'); };
  return html`<${Entete} titre=${'Planifier · ' + nomClient(i.client)}/>
    <span class="sub">${estVisite(i) ? 'Visite pour devis · ' : ''}${String(i.description || '').slice(0, 100)}</span>
    <${CalSelection} sel=${sel} setSel=${setSel} charge=${charge}/>
    <div class="f">Créneau<div class="chips">${CRENEAUX.map(c => html`<button class=${'chip' + (cr === c ? ' on' : '')} onClick=${() => setCr(c)}>${c}</button>`)}</div></div>
    <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">
      <label class="f" for="pl-1">Technicien<select id="pl-1" class="in" value=${t1} onChange=${e => setT1(e.target.value)}><option value="">Choisir</option>${users.map(u => html`<option value=${u.id} selected=${t1 === u.id}>${u.prenom} ${u.nom}</option>`)}</select></label>
      <label class="f" for="pl-2">2ᵉ technicien<select id="pl-2" class="in" value=${t2} onChange=${e => setT2(e.target.value)}><option value="">Aucun</option>${users.filter(u => u.id !== t1).map(u => html`<option value=${u.id} selected=${t2 === u.id}>${u.prenom} ${u.nom}</option>`)}</select></label></div>
    ${prevus.length > 0 && html`<div class="f">Déjà prévu ces jours-là<div class="list">${prevus.map(x => html`<div class="row" style="cursor:default;align-items:flex-start;padding:10px 12px">
        <span style="display:flex;flex-direction:column;gap:3px;padding-top:3px">${(x.techs || []).filter(Boolean).map(t => html`<${Pastille} id=${t}/>`)}</span>
        <span class="grow"><span class="t">${x.etiquette ? x.etiquette + ' · ' : ''}${x.nom}</span><span class="sub">${jourCourt(x.j)} · ${x.creneau} · ${(x.techs || []).filter(Boolean).map(t => (utilisateur(t) || { prenom: t }).prenom).join(' + ')}</span></span></div>`)}</div></div>`}
    ${conflits.length > 0 && html`<div class="note" role="alert" style="background:var(--brand-soft);color:var(--brand-text)">${conflits.map(c => html`<div>${c}</div>`)}<div style="margin-top:4px;font-size:12.5px">Vous pouvez quand même planifier.</div></div>`}
    <span class="sub">L'intervention s'ajoute à l'agenda Google de chaque technicien, chaque jour choisi.</span>
    <button class="btn pri full" disabled=${envoi || !sel.length || !t1} onClick=${ok}>${envoi ? 'Enregistrement…' : conflits.length ? 'Planifier quand même' : 'Planifier'}</button>
    ${joursDe(i).length > 0 && html`<button class="btn full" onClick=${retirer}>Retirer du planning</button>`}`;
}

/* ---------- Planning ---------- */
function Planning() {
  const admin = estAdmin();
  const [vue, setVue] = useState('semaine'); const [qui, setQui] = useState('');
  const [ref, setRef] = useState(aujourdhui());
  const users = S.data.utilisateurs.filter(u => u.actif);
  const aPlan = admin ? liste('interventions').filter(i => i.statut === 'aplanifier').sort((a, b) => (b.urgence === 'urgente') - (a.urgence === 'urgente') || String(a.creeLe).localeCompare(String(b.creeLe))) : [];
  const lundi = ajouterJours(ref, -((ref.getDay() + 6) % 7));
  const jours5 = Array.from({ length: 5 }, (_, n) => iso(ajouterJours(lundi, n)));
  const we = [iso(ajouterJours(lundi, 5)), iso(ajouterJours(lundi, 6))];
  const premier = new Date(ref.getFullYear(), ref.getMonth(), 1);
  const debut = ajouterJours(premier, -((premier.getDay() + 6) % 7));
  const cases = Array.from({ length: 42 }, (_, n) => ajouterJours(debut, n));
  const auj = iso(aujourdhui());
  const decaler = n => setRef(vue === 'semaine' ? ajouterJours(ref, 7 * n) : new Date(ref.getFullYear(), ref.getMonth() + n, 1));
  const lignes = ['Journée', 'Matin', 'Après-midi', 'Soir'].filter(cr => cr === 'Matin' || cr === 'Après-midi' || jours5.some(j => rdvDuJour(j, qui).some(x => x.creneau === cr)));
  const rdvWe = we.flatMap(j => rdvDuJour(j, qui).map(x => Object.assign({ j }, x)));
  return html`<h1 class="ttl">Planning</h1>
    ${admin && html`<button class="big" onClick=${() => ouvrir('intervention', {})}><span class="ic">${I.plus}</span><span style="display:flex;flex-direction:column;gap:3px"><b style="font-size:16.5px">Nouvelle demande</b><span style="font-size:12.5px;opacity:.9">Intervention ou visite pour devis</span></span></button>`}
    ${aPlan.length > 0 && html`<div class="list"><div style="padding:12px 14px 4px;display:flex;justify-content:space-between"><h2 class="sec">À planifier</h2><span class="pill p-amber">${aPlan.length}</span></div>
      ${aPlan.map(i => html`<div class="row" style="cursor:default"><button class="grow" style="background:none;border:none;text-align:left;cursor:pointer;padding:0;display:flex;flex-direction:column;gap:3px" onClick=${() => go('intervention', { id: i.id })}>
        <span class="t">${nomClient(i.client)}</span><span class="sub">${String(i.description).slice(0, 80)}</span><span style="display:flex;gap:6px">${estVisite(i) && Pill(['Visite pour devis', 'p-violet'])}${i.urgence === 'urgente' && Pill(['Urgent', 'p-red'])}${i.origine && Pill(['Devis signé', 'p-green'])}</span></button>
        <button class="btn sm dark" onClick=${() => ouvrir('planifier', { id: i.id })}>Planifier</button></div>`)}</div>`}
    <div class="seg"><button class=${'chip' + (vue === 'semaine' ? ' on' : '')} onClick=${() => setVue('semaine')}>Semaine</button><button class=${'chip' + (vue === 'mois' ? ' on' : '')} onClick=${() => setVue('mois')}>Mois</button></div>
    <div class="chips"><button class=${'chip' + (!qui ? ' on' : '')} onClick=${() => setQui('')}>Tout le monde</button>${users.map(u => html`<button class=${'chip' + (qui === u.id ? ' on' : '')} style="display:inline-flex;gap:6px;align-items:center" onClick=${() => setQui(u.id)}><${Pastille} id=${u.id}/>${u.prenom}</button>`)}</div>
    <div style="display:flex;align-items:center;justify-content:space-between"><button class="btn sm" aria-label="Précédent" onClick=${() => decaler(-1)}>${I.left}</button>
      <b>${vue === 'semaine' ? 'Semaine du ' + pad(lundi.getDate()) + ' ' + MOIS[lundi.getMonth()] : Maj(MOIS[ref.getMonth()]) + ' ' + ref.getFullYear()}</b>
      <button class="btn sm" aria-label="Suivant" style="transform:scaleX(-1)" onClick=${() => decaler(1)}>${I.left}</button></div>
    ${vue === 'semaine' ? html`<div class="scroll-x"><div class="week" style="min-width:340px">
        <span></span>${jours5.map(j => html`<button class=${'h' + (j === auj ? ' today' : '')} aria-label=${'Voir la journée du ' + jourCourt(j)} onClick=${() => ouvrir('jour', { date: j, qui })}>${jourCourt(j)}</button>`)}
        ${lignes.map(cr => html`<span class="lab">${cr}</span>${jours5.map(j => html`<div class="cell">${rdvDuJour(j, qui).filter(x => x.creneau === cr).map(x => html`<button class="ev" style=${x.gris ? STYLE_GRIS : styleEv(x.techs)} onClick=${x.go}>${x.gris && html`<span style="display:inline-flex;vertical-align:-1px;margin-right:4px"><${Pastille} id=${x.techs[0]}/></span>`}${x.etiquette && html`<b>${x.etiquette} · </b>`}${x.nom}</button>`)}</div>`)}`)}
      </div></div>
      ${rdvWe.length > 0 && html`<div class="list"><div style="padding:10px 14px 2px"><h2 class="sec">Week-end</h2></div>${rdvWe.map(x => html`<button class="row" onClick=${x.go}>${x.gris && html`<${Pastille} id=${x.techs[0]}/>`}<span class="grow"><span class="t">${x.nom}</span><span class="sub">${jourCourt(x.j)} · ${x.creneau} · ${x.sub}</span></span>${I.chev}</button>`)}</div>`}`
    : html`<div class="month">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map(x => html`<span class="sub" style="text-align:center;font-weight:700;border:none;background:none;min-height:0">${x}</span>`)}
        ${cases.map(d => { const j = iso(d), l = rdvDuJour(j, qui); return html`<button class=${(j === auj ? 'today ' : '') + (d.getMonth() !== ref.getMonth() ? 'out' : '')} aria-label=${'Voir la journée du ' + jourCourt(j)} onClick=${() => ouvrir('jour', { date: j, qui })}>${d.getDate()}${l.length ? html`<i>${l.length} RDV</i><span style="display:flex;gap:3px;flex-wrap:wrap;margin-top:3px">${[...new Set(l.flatMap(x => x.techs))].filter(Boolean).map(t => html`<${Pastille} id=${t}/>`)}</span>` : ''}</button>`; })}</div>`}
    <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center">${users.map(u => html`<span class="sub" style="display:flex;gap:6px;align-items:center"><${Pastille} id=${u.id}/>${u.prenom}</span>`)}</div>
    <span class="sub">Touchez un jour pour l'afficher en grand. Couleur = technicien (deux couleurs = deux techniciens). Étiquettes : URGENT, Devis, Garage. En gris : rendez-vous saisis directement dans Google Agenda.</span>`;
}

/** Rendez-vous saisi à la main dans Google Agenda : détail et transformation en intervention. */
function FAgendaEvt({ sh }) {
  const x = liste('agendaGoogle').find(y => y.id === sh.id);
  if (!x) return html`<${Entete} titre="Rendez-vous"/><div class="empty">Ce rendez-vous n'est plus dans l'agenda.</div>`;
  const quand = x.debut === x.fin ? jourCourt(x.debut) : jourCourt(x.debut) + ' au ' + jourCourt(x.fin);
  return html`<${Entete} titre=${x.titre}/>
    <div class="card" style="padding:14px"><dl class="kv">
      <dt>Quand</dt><dd>${quand}${x.heure ? ' · ' + x.heure.replace(/:/g, 'h').replace('-', ' – ') : ' · journée'}</dd>
      <dt>Agenda de</dt><dd>${nomU(x.utilisateur)}</dd>
      ${x.lieu && html`<dt>Lieu</dt><dd>${x.lieu}</dd>`}</dl></div>
    <span class="sub">Rendez-vous saisi directement dans Google Agenda, pas dans l'application.</span>
    ${estAdmin() && html`<button class="btn pri full" onClick=${() => ouvrir('intervention', { description: x.titre, adresse: x.lieu, agendaSource: x.id })}>Créer une intervention à partir de ce rendez-vous</button>
      <span class="sub">Une fois l'intervention planifiée, ce rendez-vous est remplacé dans l'agenda par celui de l'application.</span>`}`;
}

function FJour({ sh }) {
  const l = rdvDuJour(sh.date, sh.qui); const d = fromIso(sh.date);
  return html`<${Entete} titre=${JOURS_L[d.getDay()] + ' ' + d.getDate() + ' ' + MOIS[d.getMonth()]}/>
    ${CRENEAUX.map(cr => { const x = l.filter(y => y.creneau === cr); return x.length ? html`<h2 class="sec">${cr}</h2><div class="list">${x.map(y => html`<button class="row" onClick=${() => { fermer(); y.go(); }}>
      <span style="display:flex;flex-direction:column;gap:3px;padding-top:3px">${(y.techs || []).filter(Boolean).map(t => html`<${Pastille} id=${t}/>`)}</span>
      <span class="grow"><span class="t">${y.etiquette ? y.etiquette + ' · ' : ''}${y.nom}</span><span class="sub">${y.sub}</span>${y.i && html`<span style="display:flex;gap:6px">${Pill(stItv(y.i))}${y.cls === 'urg' && Pill(['Urgent', 'p-red'])}</span>`}${y.cls === 'veh' && Pill(['RDV garage', 'p-amber'])}</span>${I.chev}</button>`)}</div>` : null; })}
    ${!l.length && html`<div class="empty">Rien de prévu ce jour-là.</div>`}`;
}

/* ---------- Liste des interventions (administrateurs) ---------- */
function Interventions() {
  const [q, setQ] = useState(''); const [st, setSt] = useState('actives');
  const filtres = [['actives', 'En cours'], ['aplanifier', 'À planifier'], ['terminee', 'Terminées'], ['afacturer', 'À facturer'], ['facturee', 'Facturées'], ['visites', 'Visites'], ['annulee', 'Annulées'], ['tout', 'Toutes']];
  const res = liste('interventions').filter(i => {
    const okSt = st === 'annulee' ? i.statut === 'annulee' : i.statut !== 'annulee' && (st === 'tout' || (st === 'visites' ? estVisite(i) : st === 'actives' ? !['facturee', 'devis_refuse', 'devis_signe'].includes(i.statut) : i.statut === st && !estVisite(i)));
    return okSt && (!q || (nomClient(i.client) + ' ' + i.numero + ' ' + i.description).toLowerCase().includes(q.toLowerCase()));
  }).sort((a, b) => String(b.maj || b.creeLe).localeCompare(String(a.maj || a.creeLe)));
  return html`<${Retour}/><h1 class="ttl">Interventions</h1>
    <button class="btn pri" onClick=${() => ouvrir('intervention', {})}>+ Nouvelle demande</button>
    <input class="in" type="search" aria-label="Rechercher" placeholder="Client, numéro, description…" value=${q} onInput=${e => setQ(e.target.value)}/>
    <div class="chips">${filtres.map(([k, l]) => html`<button class=${'chip' + (st === k ? ' on' : '')} onClick=${() => setSt(k)}>${l}</button>`)}</div>
    <div class="list">${res.length ? res.map(i => html`<${LigneItv} i=${i}/>`) : html`<div class="empty">Aucune intervention pour ce filtre.</div>`}</div>`;
}
const LigneItv = ({ i }) => html`<button class="row" onClick=${() => go('intervention', { id: i.id })}><span class="grow"><span class="t" style=${i.statut === 'annulee' ? STYLE_ANNULE : ''}>${nomClient(i.client)}</span>
  <span class="sub">${i.numero || 'en attente'} · ${String(i.description || '').slice(0, 70)}</span><span class="sub">${joursDe(i).length ? joursDe(i).map(jourCourt).join(', ') + ' · ' + i.creneau + ' · ' + equipe(i).join('+') : ''}</span>
  <span style="display:flex;gap:6px;flex-wrap:wrap">${Pill(stItv(i))}${estVisite(i) && Pill(['Visite', 'p-violet'])}${i.urgence === 'urgente' && Pill(['Urgent', 'p-red'])}</span></span>${I.chev}</button>`;

/** Section « Interventions » d'une affaire ou d'un client. */
function SectionItv({ affaireId, clientId }) {
  const l = liste('interventions').filter(i => affaireId ? i.affaire === affaireId : i.client === clientId).sort((a, b) => String(b.creeLe).localeCompare(String(a.creeLe)));
  const p = affaireId ? { affaire: affaireId } : { client: clientId };
  return html`<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><h2 class="sec">Interventions · ${l.length}</h2>
      <span class="btns"><button class="btn sm" onClick=${() => ouvrir('intervention', Object.assign({ categorie: 'intervention' }, p))}>+ Intervention</button><button class="btn sm" onClick=${() => ouvrir('intervention', Object.assign({ categorie: 'visite' }, p))}>+ Visite devis</button></span></div>
    <div class="list">${l.length ? l.map(i => html`<${LigneItv} i=${i}/>`) : html`<div class="empty">Aucune intervention.</div>`}</div>`;
}

/* ====================================================================== */
/* ---------- Lot 5 : matériel, heures, facturation, réglages ---------- */
const reglages = () => Object.assign({ tauxHoraire: '', prixKm: '', forfaits: [], activites: ['Chantier ou intervention', 'Atelier', 'Dépôt', 'Déplacement', 'Formation', 'Congé'], fournisseurs: FOURNISSEURS, horaires: {} }, (S.data && S.data.reglages) || {});
const ST_MAT = { demande: ['Demandé', 'p-amber'], commande: ['Commandé', 'p-blue'], livre: ['Livré chantier', 'p-green'] };
const statutMat = t => t.statut && ST_MAT[t.statut] ? t.statut : (oui(t.fait) ? 'livre' : 'demande');
const nombre = v => Number(String(v == null ? '' : v).replace(',', '.')) || 0;
const euros = n => (Math.round(n * 100) / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
/** Nom lisible d'un chantier (affaire ou intervention). */
function chantierNom(id) {
  const ann = estAnnule(id) ? ' · ANNULÉE' : '';
  const i = intervention(id); if (i) return nomClient(i.client) + ' · ' + (i.numero || 'intervention') + (i.description ? ' · ' + String(i.description).split('\n')[0].slice(0, 40) : '') + ann;
  const a = affaire(id); return a ? nomClient(a.client) + ' · ' + (a.numero ? a.numero + ' ' : '') + a.titre + ann : '';
}
const goChantier = id => intervention(id) ? go('intervention', { id }) : go('affaire', { id });
/** Chantiers où l'on peut demander du matériel : tous pour un administrateur, sinon ceux où l'on est technicien d'une intervention. */
function chantiersAutorises() {
  const itvs = liste('interventions').filter(i => !['facturee', 'devis_refuse'].includes(i.statut) && !estAnnule(i.id));
  const mesItv = estAdmin() ? itvs : itvs.filter(i => [i.tech1, i.tech2, i.creePar].includes(moi().id));
  const out = [];
  const affs = new Set(mesItv.filter(i => i.affaire).map(i => i.affaire));
  (estAdmin() ? liste('affaires').filter(a => !['terminee', 'refuse'].includes(a.statut)).map(a => a.id) : [...affs]).forEach(id => { if (affaire(id)) out.push({ id, nom: chantierNom(id) }); });
  mesItv.filter(i => !i.affaire && !estVisite(i)).forEach(i => out.push({ id: i.id, nom: chantierNom(i.id) }));
  return out.sort((x, y) => x.nom.localeCompare(y.nom));
}

/* ---------- Matériel ---------- */
function Materiel() {
  const admin = estAdmin();
  const [ong, setOng] = useState(admin ? 'demande' : 'miennes');
  const [sel, setSel] = useState([]);
  const toutes = liste('taches').filter(t => t.type === 'commande');
  const voir = admin ? toutes : toutes.filter(t => t.creePar === moi().id);
  const parStatut = st => voir.filter(t => statutMat(t) === st);
  const tabs = admin ? [['demande', 'À commander'], ['commande', 'Commandé'], ['livre', 'Livré']] : [['miennes', 'Mes demandes'], ['livre', 'Livré']];
  const lignes = ong === 'miennes' ? voir.filter(t => statutMat(t) !== 'livre') : parStatut(ong);
  const groupes = {}; lignes.forEach(t => { const k = t.fournisseur || 'Sans fournisseur'; (groupes[k] = groupes[k] || []).push(t); });
  const changer = (ids, statut) => { enfiler('materiel.statut', { ids, statut }, d => d.taches.forEach(t => { if (ids.includes(t.id)) { t.statut = statut; t.fait = statut === 'livre' ? 'oui' : 'non'; } })); setSel([]); };
  const suivant = { demande: ['commande', 'Marquer commandé'], commande: ['livre', 'Marquer livré chantier'] }[ong];
  return html`<${Retour}/><h1 class="ttl">Matériel</h1>
    <button class="big" onClick=${() => ouvrir('materiel', {})}><span class="ic">${I.plus}</span><span style="display:flex;flex-direction:column;gap:3px"><b style="font-size:16.5px">Nouvelle demande de matériel</b><span style="font-size:12.5px;opacity:.9">Pour un chantier ${admin ? '' : 'où vous intervenez'}</span></span></button>
    <div class="tabs">${tabs.map(([k, l]) => html`<button class=${ong === k ? 'on' : ''} onClick=${() => { setOng(k); setSel([]); }}>${l}${k !== 'miennes' ? ' · ' + parStatut(k).length : ''}</button>`)}</div>
    ${Object.keys(groupes).sort().map(f => html`<div class="list"><div style="padding:12px 14px 4px;display:flex;justify-content:space-between;align-items:center;gap:8px"><h2 class="sec">${f}</h2>
        ${admin && suivant && html`<button class="btn sm" onClick=${() => setSel(groupes[f].every(t => sel.includes(t.id)) ? sel.filter(x => !groupes[f].some(t => t.id === x)) : [...new Set([...sel, ...groupes[f].map(t => t.id)])])}>Tout cocher</button>`}</div>
      ${groupes[f].map(t => html`<div class="row" style="cursor:default;align-items:flex-start">
        ${admin && suivant && html`<input type="checkbox" style="width:22px;height:22px;margin-top:2px;flex-shrink:0" aria-label=${'Choisir ' + t.texte} checked=${sel.includes(t.id)} onChange=${() => setSel(sel.includes(t.id) ? sel.filter(x => x !== t.id) : [...sel, t.id])}/>`}
        <span class="grow"><span class="t">${t.texte}${t.quantite ? ' × ' + t.quantite : ''}</span>
          <span class="sub">${t.reference ? 'Réf. ' + t.reference + ' · ' : ''}<button class="back" style="display:inline;padding:0;min-height:0;color:var(--brand-text);text-align:left" onClick=${() => goChantier(t.affaire)}>${chantierNom(t.affaire) || 'chantier'}</button></span>
          <span class="sub">Demandé par ${t.creePar} le ${quand(t.creeLe)}${t.dateSouhaitee ? ' · souhaité le ' + quand(t.dateSouhaitee) : ''}</span>
          ${t.description && html`<span class="sub" style="white-space:pre-wrap">${t.description}</span>`}
          <span style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">${Pill(ST_MAT[statutMat(t)])}${etatEnvoi(t.id) && html`<${MarqueEnvoi} etat=${etatEnvoi(t.id)}/>`}
            ${[...fichiersLocaux(t.id, 'materiel'), ...liste('fichiers').filter(x => x.categorie === 'materiel' && x.cible === t.id)].map(x => x._etat ? html`<${MarqueEnvoi} etat=${x._etat} op=${x._op}/>` : html`<button class="btn sm" onClick=${() => ouvrir('voir', { id: x.id, action: 'fichier.lire', titre: x.nom })}>${x.nom}</button>`)}</span></span></div>`)}</div>`)}
    ${!lignes.length && html`<div class="empty">${ong === 'miennes' ? 'Aucune demande en cours.' : 'Rien ici.'}</div>`}
    ${admin && sel.length > 0 && suivant && html`<div style="position:sticky;bottom:8px;display:flex;gap:8px"><button class="btn pri full" onClick=${() => changer(sel, suivant[0])}>${suivant[1]} (${sel.length})</button></div>`}
    ${admin && ong === 'commande' && sel.length === 0 && lignes.length > 0 && html`<span class="sub">Cochez les lignes reçues sur le chantier, puis « Marquer livré chantier ».</span>`}`;
}

function FMateriel({ sh }) {
  const chantiers = chantiersAutorises();
  const R = reglages();
  const [chantier, setChantier] = useState(sh.chantier || (chantiers.length === 1 ? chantiers[0].id : ''));
  const [q, setQ] = useState('');
  const [f, setF] = useState({ texte: '', fournisseur: R.fournisseurs[0] || '', reference: '', quantite: '1', dateSouhaitee: '', description: '' });
  const [fichiers, setFichiers] = useState([]); const [envoi, setEnvoi] = useState(false);
  const set = (k, v) => setF(p => Object.assign({}, p, { [k]: v }));
  const setDesc = fn => setF(p => Object.assign({}, p, { description: typeof fn === 'function' ? fn(p.description) : fn }));
  const res = chantiers.filter(c => !q || c.nom.toLowerCase().includes(q.toLowerCase())).slice(0, 8);
  const ok = async () => {
    const id = uid(); const data = Object.assign({ id, chantier }, f, { texte: f.texte.trim() });
    enfiler('materiel.ajouter', data, d => { d.taches = d.taches || []; d.taches.push({ id, affaire: chantier, type: 'commande', texte: data.texte, fournisseur: f.fournisseur, reference: f.reference, quantite: f.quantite, description: f.description, dateSouhaitee: f.dateSouhaitee, statut: 'demande', fait: 'non', creePar: moi().id, creeLe: maintenantLocal() }); });
    if (fichiers.length) { setEnvoi(true); await envoyerFichiers(fichiers, { cible: id, categorie: 'materiel' }); setEnvoi(false); }
    fermer(); toast('Demande de matériel envoyée aux administrateurs');
  };
  return html`<${Entete} titre="Demande de matériel"/>
    ${chantier ? html`<div class="card" style="padding:12px 14px;display:flex;gap:10px;align-items:center"><span style="flex:1;min-width:0"><span class="sub">Chantier</span><br/><b>${chantierNom(chantier)}</b></span>${!sh.chantier && html`<button class="btn sm" onClick=${() => setChantier('')}>Changer</button>`}</div>`
      : html`<label class="f" for="mt-q">Chantier${estAdmin() ? '' : ' (où vous êtes intervenu)'}<input id="mt-q" class="in" autocomplete="off" placeholder="Client, numéro…" value=${q} onInput=${e => setQ(e.target.value)}/></label>
        <div class="list">${res.length ? res.map(c => html`<button class="row" onClick=${() => setChantier(c.id)}><span class="grow"><span class="t">${c.nom}</span></span></button>`) : html`<div class="empty">${chantiers.length ? 'Aucun chantier trouvé.' : 'Aucun chantier : vous devez être technicien d’une intervention.'}</div>`}</div>`}
    <label class="f" for="mt-t">Matériel<input id="mt-t" class="in" placeholder="Ex. : Sectionneur 63 A 4P" value=${f.texte} onInput=${e => set('texte', e.target.value)}/></label>
    <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px">
      <label class="f" for="mt-f">Fournisseur<select id="mt-f" class="in" value=${f.fournisseur} onChange=${e => set('fournisseur', e.target.value)}>${R.fournisseurs.map(x => html`<option value=${x} selected=${f.fournisseur === x}>${x}</option>`)}</select></label>
      <label class="f" for="mt-r">Référence<input id="mt-r" class="in" value=${f.reference} onInput=${e => set('reference', e.target.value)}/></label>
      <label class="f" for="mt-n">Quantité<input id="mt-n" class="in" value=${f.quantite} onInput=${e => set('quantite', e.target.value)}/></label></div>
    <label class="f" for="mt-d">Souhaité pour le (facultatif)<input id="mt-d" class="in" type="date" style="max-width:200px" value=${f.dateSouhaitee} onInput=${e => set('dateSouhaitee', e.target.value)}/></label>
    <label class="f" for="mt-c">Précisions (facultatif)<textarea id="mt-c" class="in" placeholder="Écrivez ou dictez." value=${f.description} onInput=${e => set('description', e.target.value)}></textarea></label>
    <${Dicter} set=${setDesc}/>
    <div class="f">Photos ou documents (facultatif)<div class="btns"><label class="btn sm" style="flex:1">Prendre une photo<input type="file" accept="image/*" capture="environment" hidden onChange=${e => { setFichiers(p => [...p, ...e.target.files]); e.target.value = ''; }}/></label>
      <label class="btn sm" style="flex:1">Joindre un fichier<input type="file" multiple hidden onChange=${e => { setFichiers(p => [...p, ...e.target.files]); e.target.value = ''; }}/></label></div>
      ${fichiers.length > 0 && html`<span class="sub">${fichiers.map(x => x.name).join(', ')}</span>`}</div>
    <button class="btn pri full" disabled=${envoi || !chantier || !f.texte.trim()} onClick=${ok}>${envoi ? 'Préparation des fichiers…' : 'Envoyer la demande'}</button>`;
}

/* ---------- Heures ---------- */
const moisIso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1);
function Heures() {
  const admin = estAdmin();
  const [qui, setQui] = useState(moi().id);
  const [mois, setMois] = useState(() => { const d = aujourdhui(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [charge, setCharge] = useState('');
  const m = moisIso(mois);
  const users = S.data.utilisateurs.filter(u => u.actif);
  const lignes = liste('pointage').filter(l => l.utilisateur === qui && String(l.date).startsWith(m));
  const journees = liste('journees').filter(j => j.utilisateur === qui && String(j.date).startsWith(m));
  const nbJours = new Date(mois.getFullYear(), mois.getMonth() + 1, 0).getDate();
  const jours = Array.from({ length: nbJours }, (_, n) => iso(new Date(mois.getFullYear(), mois.getMonth(), n + 1))).filter(j => j <= iso(aujourdhui()) || lignes.some(l => l.date === j)).reverse();
  const total = lignes.reduce((s, l) => s + nombre(l.heures), 0);
  const parAct = {}; lignes.forEach(l => { parAct[l.activite] = (parAct[l.activite] || 0) + nombre(l.heures); });
  const decouchers = journees.filter(j => oui(j.decoucher)).length;
  const paniers = journees.filter(j => oui(j.panier)).length, restos = journees.filter(j => oui(j.restaurant)).length;
  const valide = journees.length > 0 && journees.every(j => oui(j.valide));
  const ancien = m < moisIso(new Date(Date.now() - 62 * 864e5));
  useEffect(() => {
    if (!ancien || DEMO) return;
    setCharge('Chargement…');
    appeler('pointage.lire', { mois: m }).then(r => { if (r && r.ok) { const garder = x => !String(x.date).startsWith(m); S.data.pointage = [...liste('pointage').filter(garder), ...r.pointage]; S.data.journees = [...liste('journees').filter(garder), ...r.journees]; } setCharge(''); rerender(); }).catch(() => setCharge('Pas de réseau.'));
  }, [m]);
  const valider = v => enfiler('pointage.valider', { mois: m, utilisateur: qui, valide: v }, d => { d.journees = d.journees || []; jours.forEach(j => { const id = qui + '|' + j; let x = d.journees.find(y => y.id === id); if (!x && lignes.some(l => l.date === j)) { x = { id, utilisateur: qui, date: j, decoucher: 'non' }; d.journees.push(x); } if (x) x.valide = v ? 'oui' : 'non'; }); });
  return html`<${Retour}/><h1 class="ttl">Heures</h1>
    ${admin && html`<div class="chips">${users.map(u => html`<button class=${'chip' + (qui === u.id ? ' on' : '')} style="display:inline-flex;gap:6px;align-items:center" onClick=${() => setQui(u.id)}><${Pastille} id=${u.id}/>${u.prenom}</button>`)}</div>`}
    <div style="display:flex;align-items:center;justify-content:space-between"><button class="btn sm" aria-label="Mois précédent" onClick=${() => setMois(new Date(mois.getFullYear(), mois.getMonth() - 1, 1))}>${I.left}</button>
      <b>${Maj(MOIS[mois.getMonth()])} ${mois.getFullYear()}</b><button class="btn sm" aria-label="Mois suivant" style="transform:scaleX(-1)" onClick=${() => setMois(new Date(mois.getFullYear(), mois.getMonth() + 1, 1))}>${I.left}</button></div>
    ${charge && html`<div class="note">${charge}</div>`}
    <div class="card" style="padding:14px;display:flex;flex-direction:column;gap:6px">
      <div style="display:flex;justify-content:space-between;align-items:baseline"><span class="sub">Total du mois${qui !== moi().id ? ' · ' + nomU(qui) : ''}</span><b style="font-size:22px;font-variant-numeric:tabular-nums">${heuresTxt(total)} h</b></div>
      ${Object.keys(parAct).sort().map(a => html`<div style="display:flex;justify-content:space-between" class="sub"><span>${a}</span><span style="font-variant-numeric:tabular-nums">${heuresTxt(parAct[a])} h</span></div>`)}
      <div style="display:flex;justify-content:space-between" class="sub"><span>Paniers</span><span>${paniers}</span></div>
      <div style="display:flex;justify-content:space-between" class="sub"><span>Restaurants</span><span>${restos}</span></div>
      <div style="display:flex;justify-content:space-between" class="sub"><span>Découchers</span><span>${decouchers}</span></div>
      ${valide ? Pill(['Mois validé', 'p-green']) : Pill(['Mois pas encore validé', 'p-gray'])}</div>
    ${admin && html`<div class="btns">${valide ? html`<button class="btn" style="flex:1" onClick=${() => valider(false)}>Rouvrir le mois</button>` : html`<button class="btn dark" style="flex:1" onClick=${() => valider(true)}>Valider le mois de ${(utilisateur(qui) || {}).prenom}</button>`}</div>
      <div class="btns"><${BoutonAttente} class="btn" style="flex:1" texte="Mise à jour…" onClick=${() => ouvrirFeuille(m, 'url')}>Feuilles de paie<//>
        <${BoutonAttente} class="btn" style="flex:1" texte="Mise à jour…" onClick=${() => ouvrirFeuille(m, 'urlReleve')}>Relevé d'heures<//>
        <${BoutonAttente} class="btn" style="flex:1" texte="Mise à jour…" onClick=${() => ouvrirFeuille(m, 'chantiers')}>Heures par chantier<//></div>
      <span class="sub">À chaque validation, le Drive (Paie (privé) › année) se met à jour tout seul : feuilles de paie du mois (un onglet par salarié et le total), cumul « Paie – totaux » et « Relevé heures » de l'année. « Heures par chantier » se met à jour à chaque saisie d'heures.</span>`}
    <div class="list">${jours.map(j => { const l = lignes.filter(x => x.date === j); const jr = journees.find(x => x.date === j) || {}; const t = l.reduce((s, x) => s + nombre(x.heures), 0); const d = fromIso(j);
      return html`<button class="row" onClick=${() => ouvrir('jourHeures', { date: j, qui })}><span class="grow"><span class="t">${Maj(JOURS_L[d.getDay()])} ${d.getDate()} ${MOIS[d.getMonth()]}</span>
        <span class="sub">${l.length ? l.map(x => x.activite + ' ' + heuresTxt(nombre(x.heures)) + ' h').join(' · ') : (d.getDay() === 0 || d.getDay() === 6 ? 'Week-end' : 'À saisir')}</span>
        <span style="display:flex;gap:6px;flex-wrap:wrap">${oui(jr.panier) && Pill(['Panier', 'p-gray'])}${oui(jr.restaurant) && Pill(['Restaurant', 'p-amber'])}${oui(jr.decoucher) && Pill(['Découcher', 'p-violet'])}${oui(jr.valide) && Pill(['Validé', 'p-green'])}${etatEnvoi(qui + '|' + j, 'pointage.enregistrer') && html`<${MarqueEnvoi} etat=${etatEnvoi(qui + '|' + j, 'pointage.enregistrer')}/>`}</span></span>
        <b style="font-variant-numeric:tabular-nums">${t ? heuresTxt(t) + ' h' : ''}</b>${I.chev}</button>`; })}</div>`;
}

/** Met à jour les Google Sheets de paie du mois et ouvre celui demandé dans un nouvel onglet. */
async function ouvrirFeuille(mois, quoi) {
  const w = window.open('', '_blank');
  const r = quoi === 'chantiers' ? await direct('pointage.chantiers', {}, { sansRecharger: true }) : await direct('pointage.feuille', { mois }, { sansRecharger: true });
  if (quoi === 'chantiers') quoi = 'url';
  if (r && r.ok && r[quoi]) { if (w) w.location = r[quoi]; else location.href = r[quoi]; } else if (w) w.close();
}

function FJourHeures({ sh }) {
  const R = reglages(); const admin = estAdmin();
  const existantes = liste('pointage').filter(l => l.utilisateur === sh.qui && l.date === sh.date);
  const jr = liste('journees').find(j => j.id === sh.qui + '|' + sh.date) || {};
  const bloque = oui(jr.valide) && !admin;
  const [lignes, setLignes] = useState(existantes.length ? existantes.map(l => ({ activite: l.activite, chantier: l.chantier || '', heures: String(l.heures).replace('.', ','), commentaire: l.commentaire || '' })) : [{ activite: R.activites[0], chantier: '', heures: '', commentaire: '' }]);
  const [decoucher, setDecoucher] = useState(oui(jr.decoucher));
  const [panier, setPanier] = useState(jr.panier ? oui(jr.panier) : true); const [resto, setResto] = useState(oui(jr.restaurant));
  const chantiers = liste('interventions').filter(i => joursDe(i).includes(sh.date) && equipe(i).includes(sh.qui)).map(i => ({ id: i.id, nom: chantierNom(i.id) + (devisDe(i.id) ? ' · ' + devisDe(i.id) : '') }));
  const dejaSaisis = existantes.map(l => l.chantier).filter(Boolean);   // un chantier annulé déjà saisi reste affiché
  const autres = liste('interventions').filter(i => !['facturee', 'devis_refuse'].includes(i.statut) && (!estAnnule(i.id) || dejaSaisis.includes(i.id)) && !chantiers.some(c => c.id === i.id)).map(i => ({ id: i.id, nom: chantierNom(i.id) + (devisDe(i.id) ? ' · ' + devisDe(i.id) : '') })).sort((x, y) => x.nom.localeCompare(y.nom));
  const setL = (n, k, v) => setLignes(ls => ls.map((l, j) => j === n ? Object.assign({}, l, { [k]: v }) : l));
  const total = lignes.reduce((s, l) => s + nombre(l.heures), 0);
  const estChantier = a => /chantier|intervention/i.test(a);
  const ok = () => {
    const data = { id: sh.qui + '|' + sh.date, utilisateur: sh.qui, date: sh.date, decoucher, panier, restaurant: resto, lignes: lignes.map(l => Object.assign({}, l, { heures: nombre(l.heures), chantier: estChantier(l.activite) ? l.chantier : '' })) };
    enfiler('pointage.enregistrer', data, d => {
      d.pointage = (d.pointage || []).filter(l => !(l.utilisateur === sh.qui && l.date === sh.date)).concat(data.lignes.filter(l => l.heures > 0 || l.commentaire).map((l, n) => Object.assign({ id: data.id + '|' + n, utilisateur: sh.qui, date: sh.date }, l, { heures: String(l.heures) })));
      d.journees = d.journees || []; const ch = { decoucher: decoucher ? 'oui' : 'non', panier: panier ? 'oui' : 'non', restaurant: resto ? 'oui' : 'non' };
      const x = d.journees.find(j => j.id === data.id); if (x) Object.assign(x, ch); else d.journees.push(Object.assign({ id: data.id, utilisateur: sh.qui, date: sh.date, valide: 'non' }, ch));
    });
    fermer(); toast('Heures enregistrées : ' + heuresTxt(total) + ' h');
  };
  const d = fromIso(sh.date);
  return html`<${Entete} titre=${Maj(JOURS_L[d.getDay()]) + ' ' + d.getDate() + ' ' + MOIS[d.getMonth()]}/>
    ${sh.qui !== moi().id && html`<span class="sub">Heures de ${nomU(sh.qui)}</span>`}
    ${bloque && html`<div class="note">Ce mois est validé. Demandez à un administrateur pour corriger.</div>`}
    ${lignes.map((l, n) => html`<div class="card" style="padding:10px;display:flex;flex-direction:column;gap:6px">
      <div style="display:grid;grid-template-columns:minmax(0,1fr) 90px auto;gap:6px;align-items:end">
        <label class="f" for=${'jh-a' + n}>Activité<select id=${'jh-a' + n} class="in" disabled=${bloque} value=${l.activite} onChange=${e => setL(n, 'activite', e.target.value)}>${[...new Set([...R.activites, l.activite])].map(a => html`<option value=${a} selected=${l.activite === a}>${a}</option>`)}</select></label>
        <label class="f" for=${'jh-h' + n}>Heures<input id=${'jh-h' + n} class="in" inputmode="decimal" placeholder="7,5" disabled=${bloque} value=${l.heures} onInput=${e => setL(n, 'heures', e.target.value)}/></label>
        <button class="x" style="width:40px;height:40px" aria-label="Retirer la ligne" disabled=${bloque || lignes.length < 2} onClick=${() => setLignes(lignes.filter((_, j) => j !== n))}>×</button></div>
      ${estChantier(l.activite) && html`<label class="f" for=${'jh-c' + n}>Chantier (facultatif)<select id=${'jh-c' + n} class="in" disabled=${bloque} value=${l.chantier} onChange=${e => setL(n, 'chantier', e.target.value)}>
          <option value="">Non précisé</option>${chantiers.length > 0 && html`<optgroup label="Prévus ce jour-là">${chantiers.map(c => html`<option value=${c.id} selected=${l.chantier === c.id}>${c.nom}</option>`)}</optgroup>`}
          <optgroup label="Autres chantiers">${autres.map(c => html`<option value=${c.id} selected=${l.chantier === c.id}>${c.nom}</option>`)}</optgroup></select></label>`}
      <input class="in" aria-label="Commentaire" placeholder="Commentaire (facultatif)" disabled=${bloque} value=${l.commentaire} onInput=${e => setL(n, 'commentaire', e.target.value)}/></div>`)}
    ${!bloque && html`<button class="btn" onClick=${() => setLignes([...lignes, { activite: R.activites[1] || R.activites[0], chantier: '', heures: '', commentaire: '' }])}>+ Ajouter une ligne</button>`}
    <div style="display:flex;gap:18px;flex-wrap:wrap">
      <label class="switch"><input type="checkbox" disabled=${bloque} checked=${panier} onChange=${() => setPanier(!panier)}/> Panier</label>
      <label class="switch"><input type="checkbox" disabled=${bloque} checked=${resto} onChange=${() => setResto(!resto)}/> Restaurant</label>
      <label class="switch"><input type="checkbox" disabled=${bloque} checked=${decoucher} onChange=${() => setDecoucher(!decoucher)}/> Découcher</label></div>
    <div style="display:flex;justify-content:space-between;align-items:baseline"><span class="sub">Total de la journée</span><b style="font-size:18px">${heuresTxt(total)} h</b></div>
    ${!bloque && html`<button class="btn pri full" onClick=${ok}>Enregistrer la journée</button>`}`;
}

/* ---------- Récapitulatif de facturation pour Essabora ---------- */
function RecapFacturation({ i }) {
  const R = reglages(); const c = client(i.client) || { nom: i.client };
  const a = i.affaire ? affaire(i.affaire) : null;
  const bons = liste('bons').filter(b => b.intervention === i.id && b.statut !== 'brouillon');
  const lignes = bons.flatMap(lignesDe);
  const heures = lignes.reduce((s, l) => s + heuresLigne(l), 0);
  const km = lignes.reduce((s, l) => s + nombre(l.km), 0);
  const pose = bons.flatMap(b => jsonListe(b.materiel));
  const livre = liste('taches').filter(t => t.type === 'commande' && t.affaire === (i.affaire || i.id) && statutMat(t) === 'livre');
  const fact = i.facturation || { mode: 'heures', forfait: '' };
  const forfait = R.forfaits.find(f => f.id === fact.forfait);
  const taux = nombre(R.tauxHoraire), prixKm = nombre(R.prixKm);
  const mo = fact.mode === 'forfait' && forfait ? nombre(forfait.prix) : heures * taux;
  const totKm = km * prixKm;
  const enr = champs => enfiler('facturation.enregistrer', Object.assign({ id: i.id }, fact, champs), d => { d.interventions.find(x => x.id === i.id).facturation = Object.assign({}, fact, champs); });
  const jours = [...new Set(lignes.map(l => l.date))].sort();
  const texte = [
    'Client : ' + c.nom, devisDe(i.id) ? 'Devis Essabora : ' + devisDe(i.id) : '', 'Adresse : ' + (i.adresse || ''), i.os ? 'N° OS / commande : ' + i.os : (a ? 'Affaire : ' + (a.numero || '') + ' ' + a.titre : ''),
    'Intervention : ' + (i.numero || '') + (jours.length ? ' · ' + jours.map(dateFr).join(', ') : ''), 'Bons : ' + (bons.map(b => b.numero).join(', ') || 'aucun'),
    fact.mode === 'forfait' && forfait ? 'Forfait : ' + forfait.libelle + ' · ' + euros(nombre(forfait.prix)) + ' HT' : 'Main-d’œuvre : ' + heuresTxt(heures) + ' h' + (taux ? ' × ' + euros(taux) + ' = ' + euros(mo) + ' HT' : ''),
    km ? 'Déplacement : ' + heuresTxt(km) + ' km' + (prixKm ? ' × ' + euros(prixKm) + ' = ' + euros(totKm) + ' HT' : '') : '',
    pose.length ? 'Matériel pose :\n' + pose.map(m => '  - ' + m.d + (m.q ? ' × ' + m.q : '')).join('\n') : '',
    livre.length ? 'Matériel commandé et livré :\n' + livre.map(t => '  - ' + t.texte + (t.quantite ? ' × ' + t.quantite : '') + (t.reference ? ' (réf. ' + t.reference + ')' : '') + (t.fournisseur ? ' · ' + t.fournisseur : '')).join('\n') : '',
    fact.note ? 'Note : ' + fact.note : '',
  ].filter(Boolean).join('\n');
  const copier = async () => { try { await navigator.clipboard.writeText(texte); toast('Récapitulatif copié : collez-le dans Essabora'); } catch (e) { toast('Copie impossible : sélectionnez le texte à la main.'); } };
  return html`<div class="card form" style="padding:14px"><h2 class="sec">Récapitulatif pour Essabora</h2>
    <div class="seg"><button class=${'chip' + (fact.mode !== 'forfait' ? ' on' : '')} onClick=${() => enr({ mode: 'heures' })}>Heures passées</button><button class=${'chip' + (fact.mode === 'forfait' ? ' on' : '')} disabled=${!R.forfaits.length} onClick=${() => enr({ mode: 'forfait', forfait: fact.forfait || (R.forfaits[0] || {}).id })}>Forfait</button></div>
    ${fact.mode === 'forfait' && html`<select class="in" aria-label="Forfait" value=${fact.forfait} onChange=${e => enr({ forfait: e.target.value })}>${R.forfaits.map(f => html`<option value=${f.id} selected=${fact.forfait === f.id}>${f.libelle}${f.typeClient ? ' · ' + f.typeClient : ''} · ${euros(nombre(f.prix))} HT</option>`)}</select>`}
    ${!R.forfaits.length && html`<span class="sub">Aucun forfait : ajoutez-les dans Paramètres › Tarifs.</span>`}
    ${!taux && fact.mode !== 'forfait' && html`<span class="sub">Taux horaire non renseigné (Paramètres › Tarifs) : seules les heures sont reprises.</span>`}
    <pre style="white-space:pre-wrap;font:inherit;font-size:13.5px;line-height:1.55;margin:0;background:var(--chip);padding:10px 12px;border-radius:10px;user-select:text">${texte}</pre>
    <input class="in" aria-label="Note pour la facture" placeholder="Note pour la facture (facultatif)" value=${fact.note || ''} onChange=${e => enr({ note: e.target.value.trim() })}/>
    <button class="btn pri" onClick=${copier}>Copier le récapitulatif</button></div>`;
}

/* ---------- Paramètres : tarifs, listes, horaires ---------- */
function ReglagesGestion() {
  const R = reglages();
  const enr = (k, v) => enfiler('parametres.enregistrer', { [k]: v }, d => { d.reglages = Object.assign({}, d.reglages || {}, { [k]: v }); });
  const [nf, setNf] = useState({ libelle: '', typeClient: '', prix: '' });
  const types = [...new Set(liste('clients').map(c => c.type).filter(Boolean))].sort();
  const ajouterForfait = () => { enr('forfaits', [...R.forfaits, Object.assign({ id: uid() }, nf, { libelle: nf.libelle.trim(), prix: nf.prix.trim() })]); setNf({ libelle: '', typeClient: '', prix: '' }); };
  const modifierForfait = (id, k, v) => enr('forfaits', R.forfaits.map(f => f.id === id ? Object.assign({}, f, { [k]: v }) : f));
  const hor = Object.assign({ 'Matin': ['08:00', '12:00'], 'Après-midi': ['13:30', '17:30'], 'Journée': ['08:00', '17:30'], 'Soir': ['18:00', '21:00'] }, R.horaires);
  const ListeTexte = ({ k, titre, aide }) => html`<label class="f" for=${'rg-' + k}>${titre}<textarea id=${'rg-' + k} class="in" style="min-height:120px" onChange=${e => { const v = e.target.value.split('\n').map(x => x.trim()).filter(Boolean); if (v.length) enr(k, v); }}>${R[k].join('\n')}</textarea></label><span class="sub">${aide}</span>`;
  return html`<div class="card form" style="padding:14px"><h2 class="sec">Tarifs (repris dans le récapitulatif Essabora)</h2>
      <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">
        <label class="f" for="rg-th">Taux horaire HT (€)<input id="rg-th" class="in" inputmode="decimal" value=${R.tauxHoraire} onChange=${e => enr('tauxHoraire', e.target.value.trim())}/></label>
        <label class="f" for="rg-km">Prix du km HT (€)<input id="rg-km" class="in" inputmode="decimal" value=${R.prixKm} onChange=${e => enr('prixKm', e.target.value.trim())}/></label></div>
      <h2 class="sec" style="margin-top:6px">Forfaits</h2>
      ${R.forfaits.map(f => html`<div style="display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr) 80px auto;gap:6px;align-items:center">
        <input class="in" aria-label="Libellé" value=${f.libelle} onChange=${e => modifierForfait(f.id, 'libelle', e.target.value.trim())}/>
        <select class="in" aria-label="Type de client" value=${f.typeClient} onChange=${e => modifierForfait(f.id, 'typeClient', e.target.value)}><option value="">Tous</option>${types.map(t => html`<option value=${t} selected=${f.typeClient === t}>${t}</option>`)}</select>
        <input class="in" aria-label="Prix HT" inputmode="decimal" value=${f.prix} onChange=${e => modifierForfait(f.id, 'prix', e.target.value.trim())}/>
        <button class="x" style="width:36px;height:36px" aria-label=${'Supprimer ' + f.libelle} onClick=${() => ouvrir('confirmer', { texte: 'Supprimer le forfait « ' + f.libelle + ' » ?', ok: () => enr('forfaits', R.forfaits.filter(x => x.id !== f.id)) })}>×</button></div>`)}
      <div style="display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr) 80px auto;gap:6px;align-items:center">
        <input class="in" aria-label="Nouveau forfait" placeholder="Ex. : Dépannage < 1 h" value=${nf.libelle} onInput=${e => setNf(Object.assign({}, nf, { libelle: e.target.value }))}/>
        <select class="in" aria-label="Type de client" value=${nf.typeClient} onChange=${e => setNf(Object.assign({}, nf, { typeClient: e.target.value }))}><option value="">Tous</option>${types.map(t => html`<option value=${t}>${t}</option>`)}</select>
        <input class="in" aria-label="Prix HT" inputmode="decimal" placeholder="€ HT" value=${nf.prix} onInput=${e => setNf(Object.assign({}, nf, { prix: e.target.value }))}/>
        <button class="btn sm" disabled=${!nf.libelle.trim() || !nf.prix.trim()} onClick=${ajouterForfait}>Ajouter</button></div></div>
    <div class="card form" style="padding:14px"><h2 class="sec">Listes</h2>
      <${ListeTexte} k="activites" titre="Activités du pointage (une par ligne)" aide="La première ligne doit rester l'activité « chantier », elle seule propose de choisir le chantier."/>
      <${ListeTexte} k="fournisseurs" titre="Fournisseurs (un par ligne)" aide="Proposes dans les demandes de matériel."/></div>
    <div class="card form" style="padding:14px"><h2 class="sec">Horaires des créneaux (agenda Google)</h2>
      ${Object.keys(hor).map(cr => html`<div style="display:grid;grid-template-columns:110px repeat(2,minmax(0,1fr));gap:6px;align-items:center"><b>${cr}</b>
        <input class="in" type="time" aria-label=${cr + ' début'} value=${hor[cr][0]} onChange=${e => enr('horaires', Object.assign({}, hor, { [cr]: [e.target.value, hor[cr][1]] }))}/>
        <input class="in" type="time" aria-label=${cr + ' fin'} value=${hor[cr][1]} onChange=${e => enr('horaires', Object.assign({}, hor, { [cr]: [hor[cr][0], e.target.value] }))}/></div>`)}
      <span class="sub">Utilisés dans le titre des événements de l'agenda pour les prochaines planifications.</span></div>`;
}

/* ---------- Reconnexion (vrai bouton Google) ---------- */
function FReconnexion() {
  const ref = useRef(null); const [etat, setEtat] = useState('');
  useEffect(() => {
    preparerGoogle().then(ok => {
      if (ok && ref.current) google.accounts.id.renderButton(ref.current, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill', locale: 'fr', width: 280 });
      else setEtat('Connexion Google indisponible : vérifiez le réseau.');
    });
  }, []);
  return html`<${Entete} titre="Se reconnecter"/>
    <span class="sub">Votre connexion a expiré. Reconnectez-vous avec votre compte Google : vos saisies en attente${S.outbox.length ? ' (' + S.outbox.length + ')' : ''} sont gardées et partiront juste après.</span>
    <div ref=${ref} style="display:flex;justify-content:center;min-height:44px"></div>
    ${etat && html`<div class="note">${etat}</div>`}`;
}

/* ---------- fenêtres du bas ---------- */
function Fenetre() {
  const sh = S.sheet; if (!sh) return null;
  const corps = { facturerAffaire: FFacturerAffaire, agendaEvt: FAgendaEvt, plus: FPlus, utilisateur: FUtilisateur, document: FDocument, voir: FVoir, contact: FContact, confirmer: FConfirmer, affaire: FAffaire, vehicule: FVehicule, vdemande: FVDemande, vrdv: FVRdv, vfait: FVFait, intervention: FIntervention, modifint: FModifInt, facture: FFacture, bon: FBon, planifier: FPlanifier, jour: FJour, materiel: FMateriel, jourHeures: FJourHeures, reconnexion: FReconnexion }[sh.kind];
  return html`<div class="sheet-bg"><div class="sheet" role="dialog" aria-modal="true"><${corps} sh=${sh}/></div></div>`;
}
const Entete = ({ titre }) => html`<div class="hd"><h2 class="sec" style="font-size:17px">${titre}</h2><button class="x" aria-label="Fermer" onClick=${fermer}>×</button></div>`;

function FConfirmer({ sh }) {
  return html`<${Entete} titre="Confirmer"/><p style="margin:0;line-height:1.5">${sh.texte}</p>
    <div class="btns"><button class="btn" style="flex:1" onClick=${fermer}>Annuler</button><${BoutonAttente} class="btn pri" style="flex:1" texte="En cours…" onClick=${async () => { const r = sh.ok(); if (r && r.then) await r; if (S.sheet && S.sheet.kind === 'confirmer') fermer(); }}>Confirmer<//></div>`;
}

function FPlus() {
  const m = moi(), vraiAdmin = m.role === 'admin', admin = estAdmin();
  const item = (t, sub, fn) => html`<${Ligne} t=${t} sub=${sub} onClick=${fn}/>`;
  const allerA = (s, p) => maj(st => { st.tab = 'plus'; st.nav = [{ s: 'home' }, Object.assign({ s }, p || {})]; st.sheet = null; });
  return html`<${Entete} titre=${m.prenom + ' ' + m.nom}/>
    <div class="list">
      ${item('Mon profil', 'Infos, tailles, documents', () => allerA('profil'))}
      ${item('Véhicules', 'Entretiens, signalements', () => allerA('vehicules'))}
      ${item('Matériel', 'Demandes de matériel, commandes', () => allerA('materiel'))}
      ${item('Heures', 'Pointage, découchers' + (admin ? ', export paie' : ''), () => allerA('heures'))}
      ${admin && item('Interventions', 'Toutes les interventions, facturation', () => allerA('interventions'))}
      ${admin && item('Fiches de l’équipe', 'Infos, tailles et documents', () => allerA('fiches'))}
      ${admin && item('Alertes', 'À planifier, devis, facturation, documents', () => allerA('alertes'))}
      ${admin && item('Paramètres', 'Utilisateurs, mode test des mails', () => allerA('parametres'))}
    </div>
    ${vraiAdmin && html`<label class="switch"><input type="checkbox" checked=${S.voirSalarie} onChange=${() => maj(s => { s.voirSalarie = !s.voirSalarie; s.nav = [{ s: 'home' }]; s.tab = 'home'; s.sheet = null; })}/> Voir l'application comme un salarié</label>`}
    <div class="f">Affichage<div class="seg">${[['light', 'Clair'], ['dark', 'Sombre'], ['auto', 'Automatique']].map(([k, l]) => html`<button class=${'chip' + (THEME === k ? ' on' : '')} onClick=${() => { appliquerTheme(k); rerender(); }}>${l}</button>`)}</div>
      <span class="sub" style="font-weight:400">Automatique suit le réglage du téléphone.</span></div>
    <div class="list">
      ${item('Synchroniser maintenant', S.outbox.length ? S.outbox.length + ' saisie(s) en attente' : 'Recharger les données du serveur', () => { fermer(); S.outbox.length ? vider() : recharger(); })}
      ${!DEMO && item('Déconnecter tous mes appareils', 'Téléphone perdu ou changé : il faudra se reconnecter partout', () => ouvrir('confirmer', { texte: 'Déconnecter tous vos appareils, y compris celui-ci ?', ok: async () => { const r = await direct('session.fermerTout', {}); if (r && r.ok) deconnecter(); } }))}
      ${item('Se déconnecter', S.outbox.length ? 'Attention : ' + S.outbox.length + ' saisie(s) pas encore envoyée(s) seraient perdues' : 'Revenir à l’écran de connexion', () => deconnecter())}
    </div>
    <span class="sub" style="text-align:center">${DEMO ? 'Mode démo' : 'Serveur ' + ((S.data && S.data.versionServeur) || '?')} · application lot 5</span>`;
}

function FUtilisateur({ sh }) {
  const u = sh.id ? utilisateur(sh.id) : null;
  const [f, setF] = useState(u ? { id: u.id, prenom: u.prenom, nom: u.nom, email: u.email || '', role: u.role, actif: u.actif, tel: u.tel || '', urgence: u.urgence || '', agenda: u.agenda || '', couleur: couleurDe(u.id) } : { id: '', prenom: '', nom: '', email: '', role: 'salarie', actif: true, tel: '', urgence: '', agenda: '', couleur: '' });
  const [err, setErr] = useState(''); const [envoi, setEnvoi] = useState(false);
  const set = (k, v) => setF(Object.assign({}, f, { [k]: v }));
  const ok = async () => {
    setErr(''); setEnvoi(true);
    const r = await direct('utilisateur.enregistrer', Object.assign({}, f, { ancienId: u ? u.id : '' }));
    setEnvoi(false);
    if (r && r.ok) { fermer(); toast(u ? 'Utilisateur modifié' : 'Utilisateur ajouté : il peut se connecter'); } else if (r) setErr(r.message);
  };
  return html`<${Entete} titre=${u ? u.prenom + ' ' + u.nom : 'Nouvel utilisateur'}/>
    <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px">
      <label class="f" for="u-p">Prénom<input id="u-p" class="in" value=${f.prenom} onInput=${e => set('prenom', e.target.value)}/></label>
      <label class="f" for="u-n">Nom<input id="u-n" class="in" value=${f.nom} onInput=${e => set('nom', e.target.value)}/></label></div>
    <label class="f" for="u-i">Initiales (affichées quand on coche une tâche)<input id="u-i" class="in" maxlength="3" style="text-transform:uppercase;width:110px" value=${f.id} onInput=${e => set('id', e.target.value.toUpperCase())}/></label>
    <label class="f" for="u-e">Adresse Gmail de connexion<input id="u-e" class="in" type="email" inputmode="email" value=${f.email} onInput=${e => set('email', e.target.value)}/></label>
    <div class="f">Rôle<div class="seg"><button class=${'chip' + (f.role === 'salarie' ? ' on' : '')} onClick=${() => set('role', 'salarie')}>Salarié</button><button class=${'chip' + (f.role === 'admin' ? ' on' : '')} onClick=${() => set('role', 'admin')}>Administrateur</button></div></div>
    <label class="f" for="u-t">Téléphone<input id="u-t" class="in" inputmode="tel" value=${f.tel} onInput=${e => set('tel', e.target.value)}/></label>
    <label class="f" for="u-ag">ID de l'agenda chantier (facultatif)<input id="u-ag" class="in" placeholder="…@group.calendar.google.com" value=${f.agenda} onInput=${e => set('agenda', e.target.value.trim())}/></label>
    <span class="sub">Google Agenda › agenda « CHANTIER » de la personne › Paramètres et partage › Intégrer l'agenda › ID de l'agenda. Vide : son agenda principal. Cet agenda doit être partagé avec sce.appli@gmail.com (« Apporter des modifications aux événements »).</span>
    <div class="f">Couleur dans le planning
      <div style="display:flex;gap:8px;flex-wrap:wrap" role="radiogroup" aria-label="Couleur dans le planning">${PALETTE.map(([k, l]) => html`<button type="button" role="radio" aria-checked=${f.couleur === k} aria-label=${l} title=${l} onClick=${() => set('couleur', k)}
        style=${'width:38px;height:38px;border-radius:50%;cursor:pointer;background:var(--pcd-' + k + ');border:3px solid ' + (f.couleur === k ? 'var(--ink)' : 'transparent') + ';box-shadow:0 0 0 1px var(--line)'}></button>`)}</div></div>
    <label class="f" for="u-u">Personne à prévenir<input id="u-u" class="in" placeholder="Nom et téléphone" value=${f.urgence} onInput=${e => set('urgence', e.target.value)}/></label>
    ${u && html`<label class="switch"><input type="checkbox" checked=${f.actif} onChange=${() => set('actif', !f.actif)}/> Compte actif (peut se connecter)</label>`}
    ${err && html`<div class="note" role="alert" style="background:var(--brand-soft);color:var(--brand-text)">${err}</div>`}
    <button class="btn pri full" disabled=${envoi || !f.prenom.trim() || !f.email.trim() || f.id.length < 2} onClick=${ok}>${envoi ? 'Enregistrement…' : 'Enregistrer'}</button>`;
}

/** Réduit une photo (2000 px au plus) avant l'envoi, pour économiser le Drive. */
function lireFichier(file) {
  return new Promise((ok, ko) => {
    if (file.type.startsWith('image/') && !/gif|svg/.test(file.type)) {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        const k = Math.min(1, 2000 / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        const data = c.toDataURL('image/jpeg', 0.85);
        ok({ nom: file.name.replace(/\.[^.]+$/, '') + '.jpg', mime: 'image/jpeg', base64: data.split(',')[1] });
      };
      img.onerror = () => ko(new Error('Image illisible'));
      img.src = url;
    } else {
      if (file.size > 20 * 1024 * 1024) return ko(new Error('« ' + file.name + ' » est trop lourd (20 Mo au maximum). Déposez-le directement dans le dossier Drive de l’affaire.'));
      const r = new FileReader(); r.onload = () => ok({ nom: file.name, mime: file.type || 'application/octet-stream', base64: String(r.result).split(',')[1] }); r.onerror = () => ko(r.error); r.readAsDataURL(file);
    }
  });
}

function FDocument({ sh }) {
  const u = utilisateur(sh.utilisateur);
  const [f, setF] = useState({ type: TYPES_DOC[0], detail: '', expiration: '' });
  const [fichier, setFichier] = useState(null); const [envoi, setEnvoi] = useState(false); const [err, setErr] = useState('');
  const ok = async () => {
    setErr(''); setEnvoi(true);
    try {
      const lu = fichier ? await lireFichier(fichier) : null; const id = uid();
      enfiler('document.ajouter', Object.assign({ id, utilisateur: u.id }, f, lu ? { nomFichier: lu.nom, mime: lu.mime, base64: lu.base64 } : {}),
        d => { d.documents = d.documents || []; d.documents.push(Object.assign({ id, utilisateur: u.id, nomFichier: lu ? lu.nom : '', aFichier: !!lu }, f)); });
      fermer(); toast(lu ? 'Document en cours d’envoi' : 'Document ajouté');
    } catch (e) { setErr(e.message); }
    setEnvoi(false);
  };
  return html`<${Entete} titre=${'Document · ' + u.prenom + ' ' + u.nom}/>
    <label class="f" for="d-t">Type<select id="d-t" class="in" value=${f.type} onChange=${e => setF(Object.assign({}, f, { type: e.target.value }))}>${TYPES_DOC.map(x => html`<option>${x}</option>`)}</select></label>
    <label class="f" for="d-d">Précision<input id="d-d" class="in" placeholder="Ex. : B2V · BR · BC, permis B" value=${f.detail} onInput=${e => setF(Object.assign({}, f, { detail: e.target.value }))}/></label>
    <label class="f" for="d-e">Fin de validité (facultatif)<input id="d-e" class="in" type="date" value=${f.expiration} onInput=${e => setF(Object.assign({}, f, { expiration: e.target.value }))}/></label>
    <div class="f">Fichier (photo ou PDF)
      <div class="btns"><label class="btn sm" style="flex:1">Prendre une photo<input type="file" accept="image/*" capture="environment" hidden onChange=${e => setFichier(e.target.files[0] || null)}/></label>
        <label class="btn sm" style="flex:1">Choisir un fichier<input type="file" accept="image/*,application/pdf" hidden onChange=${e => setFichier(e.target.files[0] || null)}/></label></div>
      ${fichier && html`<span class="sub">${fichier.name} · ${(fichier.size / 1048576).toFixed(1).replace('.', ',')} Mo</span>`}</div>
    <span class="sub">L'envoi se fait en arrière-plan. Le fichier va dans le dossier Drive privé du salarié.</span>
    ${err && html`<div class="note" role="alert" style="background:var(--brand-soft);color:var(--brand-text)">${err}</div>`}
    <button class="btn pri full" disabled=${envoi} onClick=${ok}>${envoi ? 'Préparation…' : 'Ajouter le document'}</button>`;
}

function FVoir({ sh }) {
  const d = sh.action ? { type: sh.titre } : (S.data.documents || []).find(x => x.id === sh.id);
  const [etat, setEtat] = useState({ chargement: true });
  useEffect(() => {
    let url;
    (async () => {
      if (!navigator.onLine) return setEtat({ erreur: 'Il faut du réseau pour ouvrir un document.' });
      try {
        const r = await appeler(sh.action || 'document.lire', { id: sh.id });
        if (!r.ok) return setEtat({ erreur: r.message });
        const bin = atob(r.base64), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
        url = URL.createObjectURL(new Blob([a], { type: r.mime }));
        setEtat({ url, mime: r.mime, nom: r.nom });
      } catch (e) { setEtat({ erreur: 'Serveur injoignable.' }); }
    })();
    return () => url && URL.revokeObjectURL(url);
  }, [sh.id]);
  return html`<${Entete} titre=${d ? d.type : 'Document'}/>
    ${etat.chargement && html`<div class="empty">Téléchargement depuis le Drive…</div>`}
    ${etat.erreur && html`<div class="note" role="alert">${etat.erreur}</div>`}
    ${etat.url && (etat.mime.startsWith('image/') ? html`<img src=${etat.url} alt=${etat.nom} style="width:100%;border-radius:12px"/>` : html`<div class="note">${etat.nom}</div>`)}
    ${etat.url && html`<div class="btns"><a class="btn" style="flex:1;text-decoration:none" href=${etat.url} target="_blank" rel="noopener">Ouvrir</a><a class="btn dark" style="flex:1;text-decoration:none" href=${etat.url} download=${etat.nom}>Télécharger</a></div>`}`;
}

function FContact({ sh }) {
  const c = sh.id ? (S.data.contacts || []).find(x => x.id === sh.id) : null;
  const [f, setF] = useState(c ? Object.assign({}, c, { recoitBons: oui(c.recoitBons) }) : { nom: '', fonction: '', tel: '', email: '', site: '', recoitBons: true });
  const set = (k, v) => setF(Object.assign({}, f, { [k]: v }));
  const valide = (f.nom || '').trim() || (f.email || '').trim();
  const ok = () => {
    const data = { id: c ? c.id : uid(), client: sh.client, nom: f.nom.trim(), fonction: f.fonction.trim(), tel: f.tel.trim(), email: f.email.trim().toLowerCase(), site: f.site.trim(), recoitBons: !!f.recoitBons };
    enfiler('contact.enregistrer', data, d => { const local = Object.assign({}, data, { recoitBons: data.recoitBons ? 'oui' : 'non' }); const i = d.contacts.findIndex(x => x.id === data.id); if (i >= 0) d.contacts[i] = local; else d.contacts.push(local); });
    fermer(); toast(c ? 'Contact modifié' : 'Contact ajouté');
  };
  const suppr = () => { enfiler('contact.supprimer', { id: c.id }, d => { d.contacts = d.contacts.filter(x => x.id !== c.id); }); fermer(); toast('Contact supprimé'); };
  return html`<${Entete} titre=${c ? 'Contact' : 'Nouveau contact'}/>
    <label class="f" for="ct-n">Nom<input id="ct-n" class="in" value=${f.nom} onInput=${e => set('nom', e.target.value)}/></label>
    <label class="f" for="ct-f">Fonction<input id="ct-f" class="in" placeholder="Ex. : responsable maintenance" value=${f.fonction} onInput=${e => set('fonction', e.target.value)}/></label>
    <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px">
      <label class="f" for="ct-t">Téléphone<input id="ct-t" class="in" inputmode="tel" value=${f.tel} onInput=${e => set('tel', e.target.value)}/></label>
      <label class="f" for="ct-s">Site concerné<input id="ct-s" class="in" placeholder="Tous" value=${f.site} onInput=${e => set('site', e.target.value)}/></label></div>
    <label class="f" for="ct-e">E-mail<input id="ct-e" class="in" type="email" inputmode="email" value=${f.email} onInput=${e => set('email', e.target.value)}/></label>
    <label class="switch"><input type="checkbox" checked=${f.recoitBons} onChange=${() => set('recoitBons', !f.recoitBons)}/> Reçoit les bons et PV (coché d'office à l'envoi)</label>
    <button class="btn pri full" disabled=${!valide} onClick=${ok}>Enregistrer</button>
    ${c && html`<button class="btn full" onClick=${suppr}>Supprimer ce contact</button>`}`;
}

/* ---------- coque ---------- */
function Appli() {
  const [, setV] = useState(0);
  rerender = () => setV(v => v + 1);
  if (!S.session) return html`<div class="app">${DEMO && html`<div class="demo">Mode démo</div>`}<${Connexion}/></div>`;
  if (!S.data) return html`<div class="app"><div class="login"><img class="logo-l" src="img/logo-sce.png" alt="SCE"/><img class="logo-d" src="img/logo-sce-dark.png" alt="SCE"/>
    <div class="empty">${S.chargement ? 'Chargement de vos données…' : 'Impossible de charger les données. Vérifiez le réseau.'}</div>
    ${!S.chargement && html`<button class="btn pri" onClick=${demarrer}>Réessayer</button>`}<button class="btn" onClick=${() => deconnecter()}>Changer de compte</button></div></div>`;
  const cur = S.nav[S.nav.length - 1];
  const vues = { home: Accueil, alertes: Alertes, profil: Profil, fiches: Fiches, utilisateurs: Utilisateurs, chantiers: Chantiers, clients: Clients, client: Client, parametres: Parametres, affaire: Affaire, vehicules: Vehicules, intervention: Intervention, planning: Planning, interventions: Interventions, materiel: Materiel, heures: Heures };
  const Vue = vues[cur.s] || Accueil;
  const attente = S.outbox.length;
  const etat = !S.online ? ['Hors connexion' + (attente ? ' · ' + attente : ''), ' off'] : S.syncing ? ['Synchronisation…', ''] : attente ? [attente + ' en attente', ' off'] : ['À jour', ''];
  const tabs = [['home', 'Accueil', I.home], ['planning', 'Planning', I.cal], ['chantiers', 'Chantiers', I.folder]];
  return html`<div class="app">
    <div class="top"><img class="logo-l" src="img/logo-sce.png" alt="SCE"/><img class="logo-d" src="img/logo-sce-dark.png" alt="SCE"/>
      <span class=${'sync' + etat[1]}><span class="dot"></span>${etat[0]}</span>
      <button class="avatar" aria-label="Mon profil" onClick=${() => maj(s => { s.tab = 'home'; s.nav = [{ s: 'home' }, { s: 'profil' }]; s.sheet = null; })}>${moi().id}</button></div>
    ${DEMO && html`<div class="demo">Mode démo : données d'exemple, rien n'est enregistré.</div>`}
    ${S.voirSalarie && html`<div class="demo" style="display:flex;justify-content:space-between;align-items:center;gap:8px">Vue salarié : vous voyez l'application comme un salarié la verra.<button class="btn sm" onClick=${() => maj(s => { s.voirSalarie = false; })}>Revenir</button></div>`}
    ${!S.online && html`<div class="offbar">Pas de réseau : vos saisies restent sur le téléphone et partiront au retour du réseau.</div>`}
    ${S.reconnexion && html`<div class="offbar" style="display:flex;justify-content:space-between;align-items:center;gap:8px">Reconnexion nécessaire pour envoyer vos saisies.<button class="btn sm" onClick=${() => reconnecter(true)}>Se reconnecter</button></div>`}
    <div class="corps">
    <main class="main" key=${S.nav.length + cur.s + (cur.id || '')} onTouchStart=${tirerDebut} onTouchMove=${tirerBouge} onTouchEnd=${tirerFin}>${S.tirer && html`<div class="note" style="text-align:center">Relâchez pour actualiser</div>`}<${Vue} ...${cur}/></main>
    <nav class="nav">${tabs.map(([k, l, ic]) => html`<button class=${S.tab === k ? 'on' : ''} onClick=${() => onglet(k)}>${ic}${l}</button>`)}
      <button class=${(S.tab === 'plus' || (S.sheet && S.sheet.kind === 'plus')) ? 'on' : ''} onClick=${() => ouvrir('plus')}>${I.menu}Plus</button></nav>
    </div>
    <${Fenetre}/>
    ${S.toast && html`<div class="toast" role="status">${S.toast}</div>`}
  </div>`;
}

/* ---------- lancement ---------- */
(async () => {
  if (!DEMO) {
    S.session = (await local.lire('session')) || null;
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  const racine = document.getElementById('app'); racine.innerHTML = '';
  render(html`<${Appli}/>`, racine);
  if (S.session) demarrer(); else { S.chargement = false; rerender(); }
})();
})();
