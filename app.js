/*
 * SCE — application de terrain (lot 1).
 * Accueil à tuiles, mon profil, fiches de l'équipe et documents, alertes, clients et contacts, utilisateurs, paramètres.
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
const fromIso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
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
  session: null, data: null, outbox: [], online: navigator.onLine, syncing: false, chargement: true,
  nav: [{ s: 'home' }], tab: 'home', sheet: null, toast: null, voirSalarie: false, reconnexion: false, erreurConnexion: '',
};
let rerender = () => {};
const maj = fn => { fn && fn(S); rerender(); };
const sauver = () => Promise.all([local.ecrire('data', S.data), local.ecrire('outbox', S.outbox), local.ecrire('session', S.session)]);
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
      S.outbox.shift(); envoye = true; await sauver();
      if (!r.ok) toast('Non enregistré : ' + r.message);
    }
    if (envoye && !S.outbox.length && navigator.onLine && !S.reconnexion) await recharger();
  } finally { S.syncing = false; rerender(); }
}

async function recharger() {
  try {
    const r = await appeler('demarrage');
    if (r.ok) { S.data = r; S.online = true; await sauver(); }
    else if (jetonExpire(r)) reconnecter();
    else if (r.erreur === 'non_autorise') { S.erreurConnexion = r.message; await deconnecter(true); }
  } catch (e) { S.online = false; }
  rerender();
}

/** Action qui demande le réseau (envoi de fichier, création de compte…). */
async function direct(action, data) {
  if (!navigator.onLine) { toast('Il faut du réseau pour cette action.'); return null; }
  let r;
  try { r = await appeler(action, data); } catch (e) { toast('Serveur injoignable. Réessayez dans un moment.'); return null; }
  if (jetonExpire(r)) { reconnecter(); toast('Reconnectez-vous puis recommencez.'); return null; }
  if (!r.ok) { toast(r.message); return r; }
  await recharger();
  return r;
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
function surJeton(rep) {
  const p = decoderJeton(rep.credential);
  const email = String(p.email || '').toLowerCase();
  if (S.session && S.session.email !== email) { S.data = null; S.outbox = []; }
  S.session = { email, token: rep.credential, exp: p.exp * 1000, nom: p.name || email };
  S.reconnexion = false; S.erreurConnexion = '';
  sauver(); demarrer();
}
async function reconnecter() {
  S.reconnexion = true; rerender();
  if (await preparerGoogle()) google.accounts.id.prompt();
}
function connexionDemo(email) { S.session = { email, token: 'demo', exp: Date.now() + 864e5, nom: email }; demarrer(); }
async function deconnecter(garderMessage) {
  if (!DEMO && window.google && google.accounts) google.accounts.id.disableAutoSelect();
  S.session = null; S.data = null; S.outbox = []; S.nav = [{ s: 'home' }]; S.tab = 'home'; S.sheet = null; S.voirSalarie = false;
  if (!garderMessage) S.erreurConnexion = '';
  await Promise.all([local.effacer('data'), local.effacer('outbox'), local.effacer('session')]);
  rerender();
}

async function demarrer() {
  S.chargement = true; rerender();
  if (!DEMO) {
    S.outbox = (await local.lire('outbox')) || [];
    const cache = await local.lire('data');
    if (cache && cache.moi && S.session) S.data = cache;
  }
  await recharger();
  S.chargement = false; rerender();
  vider();
}

window.addEventListener('online', () => { S.online = true; rerender(); vider(); });
window.addEventListener('offline', () => { S.online = false; rerender(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.session) vider(); });

/* ---------- icônes ---------- */
const I = {
  home: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 11 12 4l8 7v9h-5v-6H9v6H4z"/></svg>`,
  folder: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`,
  menu: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`,
  user: html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/></svg>`,
  bell: html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/></svg>`,
  cal: html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>`,
  hard: html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 18h18M5 18v-2a7 7 0 0 1 14 0v2M10 9V5h4v4"/></svg>`,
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
  return out;
}

function Accueil() {
  const m = moi(), d = new Date(), admin = estAdmin();
  const mesAlertes = (S.data.documents || []).filter(x => x.utilisateur === m.id && docAlerte(x)).length;
  const al = admin ? alertes().length : 0;
  return html`
    <div style="display:flex;flex-direction:column;gap:2px">
      <span class="sub">${JOURS_L[d.getDay()]} ${d.getDate()} ${MOIS[d.getMonth()]}</span>
      <h1 class="ttl">Bonjour ${m.prenom}</h1>
    </div>
    <div class="home-grid">
      <button class="htile" onClick=${() => go('profil', {})}>${mesAlertes > 0 && html`<span class="badge">${mesAlertes}</span>`}<span class="ic">${I.user}</span><b>Mon profil</b><small>${mesAlertes ? mesAlertes + ' document(s) à renouveler' : 'Infos, tailles, documents'}</small></button>
      <div class="htile off" aria-disabled="true"><span class="ic">${I.cal}</span><b>Calendrier</b><small>Arrive avec le lot 4</small><span class="pill p-gray">Bientôt</span></div>
      <button class=${'htile' + (admin ? '' : ' wide')} onClick=${() => onglet('chantiers')}><span class="ic">${I.hard}</span><b>Chantiers</b><small>Clients et contacts pour l’instant</small></button>
      ${admin && html`<button class="htile al" onClick=${() => go('alertes')}>${al > 0 && html`<span class="badge">${al}</span>`}<span class="ic">${I.bell}</span><b>Alertes</b><small>${al ? al + ' à traiter' : 'Rien à traiter'}</small></button>`}
    </div>
    <h2 class="sec">Bientôt</h2>
    <div class="soon">${['Maintenance préventive', 'Atelier', 'Stock', 'Outillage'].map(x => html`<div>${x}<span class="pill p-gray">Bientôt</span></div>`)}</div>`;
}

function Alertes() {
  const items = alertes(), groupes = [...new Set(items.map(x => x.grp))];
  return html`<${Retour}/><h1 class="ttl">Alertes</h1><span class="sub">Tout ce qui attend une action d'un administrateur. D'autres alertes (véhicules, devis, facturation…) arriveront avec les prochains lots.</span>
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
        <span class="btns" style="margin-top:6px">${d.aFichier && html`<button class="btn sm" onClick=${() => ouvrir('voir', { id: d.id })}>Voir</button>`}
        ${admin && html`<button class="btn sm" onClick=${() => ouvrir('confirmer', { texte: 'Supprimer « ' + d.type + ' » de la fiche de ' + u.prenom + ' ? Le fichier est mis à la corbeille du Drive.', ok: () => direct('document.supprimer', { id: d.id }).then(r => r && r.ok && toast('Document supprimé')) })}>Supprimer</button>`}</span></span></div>`)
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

function Chantiers() {
  return html`<h1 class="ttl">Chantiers</h1>
    <div class="list"><${Ligne} t="Clients" sub=${(S.data.clients || []).length + ' clients · coordonnées et contacts'} onClick=${() => go('clients')}/></div>
    <div class="note">Arrivent avec les prochains lots : demandes d'intervention et visites pour devis, affaires, suivi de chantier, matériel, véhicules.</div>`;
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
      <span class="sub">Tant qu'il est activé, les bons, PV et récapitulatifs ne partent pas chez les clients : ils arrivent seulement chez les administrateurs. Utilisé à partir du lot 3.</span></div>
    <div class="note">Tarifs, forfaits et listes modifiables arriveront avec le lot 5.</div>`;
}

/* ---------- fenêtres du bas ---------- */
function Fenetre() {
  const sh = S.sheet; if (!sh) return null;
  const corps = { plus: FPlus, utilisateur: FUtilisateur, document: FDocument, voir: FVoir, contact: FContact, confirmer: FConfirmer }[sh.kind];
  return html`<div class="sheet-bg" onClick=${e => { if (e.target === e.currentTarget) fermer(); }}><div class="sheet" role="dialog" aria-modal="true"><${corps} sh=${sh}/></div></div>`;
}
const Entete = ({ titre }) => html`<div class="hd"><h2 class="sec" style="font-size:17px">${titre}</h2><button class="x" aria-label="Fermer" onClick=${fermer}>×</button></div>`;

function FConfirmer({ sh }) {
  return html`<${Entete} titre="Confirmer"/><p style="margin:0;line-height:1.5">${sh.texte}</p>
    <div class="btns"><button class="btn" style="flex:1" onClick=${fermer}>Annuler</button><button class="btn pri" style="flex:1" onClick=${() => { fermer(); sh.ok(); }}>Confirmer</button></div>`;
}

function FPlus() {
  const m = moi(), vraiAdmin = m.role === 'admin', admin = estAdmin();
  const item = (t, sub, fn) => html`<${Ligne} t=${t} sub=${sub} onClick=${fn}/>`;
  const allerA = (s, p) => maj(st => { st.tab = 'plus'; st.nav = [{ s: 'home' }, Object.assign({ s }, p || {})]; st.sheet = null; });
  return html`<${Entete} titre=${m.prenom + ' ' + m.nom}/>
    <div class="list">
      ${item('Mon profil', 'Infos, tailles, documents', () => allerA('profil'))}
      ${admin && item('Fiches de l’équipe', 'Infos, tailles et documents', () => allerA('fiches'))}
      ${admin && item('Alertes', 'Documents à renouveler', () => allerA('alertes'))}
      ${admin && item('Paramètres', 'Utilisateurs, mode test des mails', () => allerA('parametres'))}
    </div>
    ${vraiAdmin && html`<label class="switch"><input type="checkbox" checked=${S.voirSalarie} onChange=${() => maj(s => { s.voirSalarie = !s.voirSalarie; s.nav = [{ s: 'home' }]; s.tab = 'home'; s.sheet = null; })}/> Voir l'application comme un salarié</label>`}
    <div class="f">Affichage<div class="seg">${[['light', 'Clair'], ['dark', 'Sombre'], ['auto', 'Automatique']].map(([k, l]) => html`<button class=${'chip' + (THEME === k ? ' on' : '')} onClick=${() => { appliquerTheme(k); rerender(); }}>${l}</button>`)}</div>
      <span class="sub" style="font-weight:400">Automatique suit le réglage du téléphone.</span></div>
    <div class="list">
      ${item('Synchroniser maintenant', S.outbox.length ? S.outbox.length + ' saisie(s) en attente' : 'Recharger les données du serveur', () => { fermer(); S.outbox.length ? vider() : recharger(); })}
      ${item('Se déconnecter', S.outbox.length ? 'Attention : ' + S.outbox.length + ' saisie(s) pas encore envoyée(s) seraient perdues' : 'Revenir à l’écran de connexion', () => deconnecter())}
    </div>
    <span class="sub" style="text-align:center">${DEMO ? 'Mode démo' : 'Serveur ' + ((S.data && S.data.versionServeur) || '?')} · application lot 1</span>`;
}

function FUtilisateur({ sh }) {
  const u = sh.id ? utilisateur(sh.id) : null;
  const [f, setF] = useState(u ? { id: u.id, prenom: u.prenom, nom: u.nom, email: u.email || '', role: u.role, actif: u.actif, tel: u.tel || '', urgence: u.urgence || '' } : { id: '', prenom: '', nom: '', email: '', role: 'salarie', actif: true, tel: '', urgence: '' });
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
      if (file.size > 15 * 1024 * 1024) return ko(new Error('Fichier trop lourd (15 Mo au maximum).'));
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
      const lu = fichier ? await lireFichier(fichier) : null;
      const r = await direct('document.ajouter', Object.assign({ utilisateur: u.id }, f, lu ? { nomFichier: lu.nom, mime: lu.mime, base64: lu.base64 } : {}));
      if (r && r.ok) { fermer(); toast('Document ajouté'); } else if (r) setErr(r.message);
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
    <span class="sub">Il faut du réseau pour envoyer un document. Le fichier va dans le dossier Drive privé du salarié.</span>
    ${err && html`<div class="note" role="alert" style="background:var(--brand-soft);color:var(--brand-text)">${err}</div>`}
    <button class="btn pri full" disabled=${envoi} onClick=${ok}>${envoi ? 'Envoi…' : 'Ajouter le document'}</button>`;
}

function FVoir({ sh }) {
  const d = (S.data.documents || []).find(x => x.id === sh.id);
  const [etat, setEtat] = useState({ chargement: true });
  useEffect(() => {
    let url;
    (async () => {
      if (!navigator.onLine) return setEtat({ erreur: 'Il faut du réseau pour ouvrir un document.' });
      try {
        const r = await appeler('document.lire', { id: sh.id });
        if (!r.ok) return setEtat({ erreur: r.message });
        const bin = atob(r.base64), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
        url = URL.createObjectURL(new Blob([a], { type: r.mime }));
        setEtat({ url, mime: r.mime, nom: r.nom });
      } catch (e) { setEtat({ erreur: 'Serveur injoignable.' }); }
    })();
    return () => url && URL.revokeObjectURL(url);
  }, [sh.id]);
  return html`<${Entete} titre=${d ? d.type : 'Document'}/>
    ${etat.chargement && html`<div class="empty">Chargement…</div>`}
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
  const vues = { home: Accueil, alertes: Alertes, profil: Profil, fiches: Fiches, utilisateurs: Utilisateurs, chantiers: Chantiers, clients: Clients, client: Client, parametres: Parametres };
  const Vue = vues[cur.s] || Accueil;
  const attente = S.outbox.length;
  const etat = !S.online ? ['Hors connexion' + (attente ? ' · ' + attente : ''), ' off'] : S.syncing ? ['Synchronisation…', ''] : attente ? [attente + ' en attente', ' off'] : ['À jour', ''];
  const tabs = [['home', 'Accueil', I.home], ['chantiers', 'Chantiers', I.folder]];
  return html`<div class="app">
    <div class="top"><img class="logo-l" src="img/logo-sce.png" alt="SCE"/><img class="logo-d" src="img/logo-sce-dark.png" alt="SCE"/>
      <span class=${'sync' + etat[1]}><span class="dot"></span>${etat[0]}</span>
      <button class="avatar" aria-label="Mon profil" onClick=${() => maj(s => { s.tab = 'home'; s.nav = [{ s: 'home' }, { s: 'profil' }]; s.sheet = null; })}>${moi().id}</button></div>
    ${DEMO && html`<div class="demo">Mode démo : données d'exemple, rien n'est enregistré.</div>`}
    ${S.voirSalarie && html`<div class="demo" style="display:flex;justify-content:space-between;align-items:center;gap:8px">Vue salarié : vous voyez l'application comme un salarié la verra.<button class="btn sm" onClick=${() => maj(s => { s.voirSalarie = false; })}>Revenir</button></div>`}
    ${!S.online && html`<div class="offbar">Pas de réseau : vos saisies restent sur le téléphone et partiront au retour du réseau.</div>`}
    ${S.reconnexion && html`<div class="offbar" style="display:flex;justify-content:space-between;align-items:center;gap:8px">Reconnexion nécessaire pour envoyer vos saisies.<button class="btn sm" onClick=${reconnecter}>Se reconnecter</button></div>`}
    <div class="corps">
    <main class="main" key=${S.nav.length + cur.s + (cur.id || '')}><${Vue} ...${cur}/></main>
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
