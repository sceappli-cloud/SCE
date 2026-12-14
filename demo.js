/*
 * SCE — mode démo : imite le serveur avec des données d'exemple, quand config.js est vide.
 * Rien n'est envoyé à Google ; tout repart de zéro quand on recharge la page.
 * Les clients ci-dessous sont inventés : les vrais clients ne sont jamais mis dans les fichiers de l'application.
 */
(function () {
  const jour = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const db = {
    Utilisateurs: [
      { id: 'FB', prenom: 'Francis', nom: 'Bonnet', email: 'sce.bonnet@gmail.com', role: 'admin', actif: 'oui', tel: '', urgence: '', pointure: '42', pantalon: '40', tshirt: 'M', pull: 'M', veste: 'M' },
      { id: 'AM', prenom: 'Alexis', nom: 'Mathon', email: 'demo.salarie@exemple.fr', role: 'salarie', actif: 'oui', tel: '', urgence: '', pointure: '', pantalon: '', tshirt: '', pull: '', veste: '' },
    ],
    Documents: [
      { id: 'd1', utilisateur: 'FB', type: 'Habilitation électrique', detail: 'B2V · BR (exemple)', expiration: jour(-6), nomFichier: 'habilitation.pdf', aFichier: false },
      { id: 'd2', utilisateur: 'AM', type: 'Habilitation électrique', detail: 'B1V · BR (exemple)', expiration: jour(21), nomFichier: 'habilitation.pdf', aFichier: false },
      { id: 'd3', utilisateur: 'AM', type: 'Permis de conduire', detail: 'Permis B (exemple)', expiration: '2034-05-01', nomFichier: 'permis.jpg', aFichier: false },
    ],
    Clients: [
      { id: 'EX001', nom: 'Plasturgie du Doubs (exemple)', prefixe: 'SAS', type: 'Industriel', adresse: '12 rue de l’Industrie', cp: '25000', ville: 'Besançon', tel: '03 81 00 00 00', email: 'maintenance@exemple.fr', factAdresse: '', siret: '', osObligatoire: 'non', kmFactures: 'oui', distanceKm: '28' },
      { id: 'EX002', nom: 'Résidence Les Tilleuls (exemple)', prefixe: 'SDC', type: 'Syndic / régie', adresse: '4 allée des Tilleuls', cp: '25290', ville: 'Ornans', tel: '', email: '', factAdresse: 'Cabinet Exemple, 25000 Besançon', siret: '', osObligatoire: 'oui', kmFactures: 'oui', distanceKm: '3' },
      { id: 'EX003', nom: 'Dupont (exemple)', prefixe: 'M.', type: 'Particulier', adresse: '8 chemin des Vignes', cp: '25620', ville: 'Mamirolle', tel: '06 00 00 00 00', email: '', factAdresse: '', siret: '', osObligatoire: 'non', kmFactures: 'non', distanceKm: '' },
      { id: 'EX004', nom: 'Commune exemple', prefixe: '', type: 'Administration', adresse: 'Place de la Mairie', cp: '25290', ville: 'Ornans', tel: '03 81 00 00 01', email: 'mairie@exemple.fr', factAdresse: '', siret: '', osObligatoire: 'non', kmFactures: 'oui', distanceKm: '2' },
    ],
    Contacts: [
      { id: 'c1', client: 'EX001', nom: 'Q. Martin', fonction: 'Responsable maintenance', tel: '06 00 00 00 01', email: 'q.martin@exemple.fr', site: 'Usine', recoitBons: 'oui' },
      { id: 'c2', client: 'EX001', nom: 'S. Durand', fonction: 'Acheteur', tel: '', email: 'achats@exemple.fr', site: '', recoitBons: 'non' },
    ],
    Parametres: [{ id: 'modeTestMails', valeur: 'oui' }],
  };
  const err = (code, message) => { const e = new Error(message); e.code = code; return e; };
  const uid = () => 'x' + Math.random().toString(36).slice(2, 10);
  const admin = u => u.role === 'admin';
  const pub = (u, full) => full ? Object.assign({}, u, { actif: u.actif === 'oui' }) : { id: u.id, prenom: u.prenom, nom: u.nom, role: u.role, actif: u.actif === 'oui' };
  const fichiers = {};

  const actions = {
    'demarrage': me => ({
      versionServeur: 'démo', moi: pub(me, true),
      utilisateurs: db.Utilisateurs.map(u => pub(u, admin(me) || u.id === me.id)),
      documents: db.Documents.filter(d => admin(me) || d.utilisateur === me.id),
      clients: db.Clients, contacts: db.Contacts,
      parametres: Object.fromEntries(db.Parametres.map(p => [p.id, p.valeur])),
    }),
    'fiche.tailles': (me, d) => {
      const id = d.utilisateur || me.id; if (id !== me.id && !admin(me)) throw err('interdit', 'Réservé aux administrateurs.');
      const u = db.Utilisateurs.find(x => x.id === id); ['pointure', 'pantalon', 'tshirt', 'pull', 'veste'].forEach(k => { if (k in d) u[k] = d[k]; }); return {};
    },
    'utilisateur.enregistrer': (me, d) => {
      if (!admin(me)) throw err('interdit', 'Réservé aux administrateurs.');
      const id = String(d.id || '').toUpperCase(), email = String(d.email || '').toLowerCase();
      if (!/^[A-Z]{2,3}$/.test(id)) throw err('invalide', 'Les initiales doivent faire 2 ou 3 lettres.');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw err('invalide', 'Adresse e-mail invalide.');
      if (db.Utilisateurs.some(u => u.email === email && u.id !== (d.ancienId || id))) throw err('invalide', 'Cette adresse est déjà utilisée.');
      const champs = { id, prenom: d.prenom, nom: d.nom, email, role: d.role === 'admin' ? 'admin' : 'salarie', actif: d.actif === false ? 'non' : 'oui', tel: d.tel || '', urgence: d.urgence || '' };
      if (d.ancienId) Object.assign(db.Utilisateurs.find(u => u.id === d.ancienId), champs);
      else { if (db.Utilisateurs.some(u => u.id === id)) throw err('invalide', 'Ces initiales sont déjà utilisées.'); db.Utilisateurs.push(Object.assign({ pointure: '', pantalon: '', tshirt: '', pull: '', veste: '' }, champs)); }
      return {};
    },
    'document.ajouter': (me, d) => {
      if (!admin(me)) throw err('interdit', 'Réservé aux administrateurs.');
      const doc = { id: d.id || uid(), utilisateur: d.utilisateur, type: d.type, detail: d.detail || '', expiration: d.expiration || '', nomFichier: d.nomFichier || '', aFichier: !!d.base64 };
      if (d.base64) fichiers[doc.id] = { nom: d.nomFichier, mime: d.mime, base64: d.base64 };
      db.Documents.unshift(doc); return { document: doc };
    },
    'document.supprimer': (me, d) => { if (!admin(me)) throw err('interdit', 'Réservé aux administrateurs.'); db.Documents = db.Documents.filter(x => x.id !== d.id); return {}; },
    'document.lire': (me, d) => {
      const doc = db.Documents.find(x => x.id === d.id); if (!doc) throw err('introuvable', 'Document introuvable.');
      if (doc.utilisateur !== me.id && !admin(me)) throw err('interdit', 'Réservé aux administrateurs.');
      if (!fichiers[d.id]) throw err('introuvable', 'En mode démo, seuls les fichiers ajoutés pendant la démo peuvent être ouverts.');
      return fichiers[d.id];
    },
    'client.enregistrer': (me, d) => {
      const c = db.Clients.find(x => x.id === d.id); if (!c) throw err('introuvable', 'Client introuvable.');
      Object.keys(d).forEach(k => { if (k !== 'id') c[k] = (k === 'osObligatoire' || k === 'kmFactures') ? (d[k] ? 'oui' : 'non') : d[k]; }); return {};
    },
    'contact.enregistrer': (me, d) => {
      const c = Object.assign({}, d, { id: d.id || uid(), recoitBons: d.recoitBons ? 'oui' : 'non' });
      const i = db.Contacts.findIndex(x => x.id === c.id); if (i >= 0) db.Contacts[i] = c; else db.Contacts.push(c); return { contact: c };
    },
    'contact.supprimer': (me, d) => { db.Contacts = db.Contacts.filter(x => x.id !== d.id); return {}; },
    'parametres.enregistrer': (me, d) => {
      if (!admin(me)) throw err('interdit', 'Réservé aux administrateurs.');
      Object.keys(d).forEach(k => { const p = db.Parametres.find(x => x.id === k); if (p) p.valeur = d[k]; else db.Parametres.push({ id: k, valeur: d[k] }); }); return {};
    },
  };

  window.SCE_DEMO = {
    comptes: () => db.Utilisateurs.filter(u => u.actif === 'oui').map(u => ({ email: u.email, nom: u.prenom + ' ' + u.nom, role: u.role })),
    appeler(email, action, data) {
      return new Promise(resolve => setTimeout(() => {
        try {
          const me = db.Utilisateurs.find(u => u.email === email && u.actif === 'oui');
          if (!me) throw err('non_autorise', 'Adresse non autorisée.');
          const fn = actions[action]; if (!fn) throw err('action_inconnue', 'Action inconnue : ' + action);
          resolve(Object.assign({ ok: true }, JSON.parse(JSON.stringify(fn(me, data || {}) || {}))));
        } catch (e) { resolve({ ok: false, erreur: e.code || 'erreur', message: e.message }); }
      }, 250));
    },
  };
})();
