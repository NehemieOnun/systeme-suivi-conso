// Outil d'enquête de terrain : fonctionne hors connexion, les fiches restent sur le téléphone.
// Toutes les données affichées passent par textContent (protection XSS).
'use strict';

const CLE = 'enquete-v1';
const $ = (id) => document.getElementById(id);
const pct = (n, total) => (total ? Math.round((n / total) * 100) : 0);
const fmt = (n) => Number(n).toLocaleString('fr-FR', { maximumFractionDigits: 0 });

// ---------- Stockage local ----------
function lire() {
  try {
    const d = JSON.parse(localStorage.getItem(CLE));
    if (d && Array.isArray(d.menages) && Array.isArray(d.snel)) return d;
  } catch { /* données illisibles : on repart de zéro */ }
  return { menages: [], snel: [] };
}

function ecrire(donnees) {
  try {
    localStorage.setItem(CLE, JSON.stringify(donnees));
    return true;
  } catch {
    message('Enregistrement impossible : mémoire du navigateur pleine ou bloquée. Exportez vos fiches.', 'erreur');
    return false;
  }
}

// Demande au navigateur de ne pas effacer les données en cas de manque d'espace
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

function identifiant() {
  return (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function message(texte, type = '') {
  const el = $('msg');
  el.textContent = texte;
  el.className = `message ${type}`;
  if (texte) el.scrollIntoView({ block: 'nearest' });
}

// ---------- État du réseau ----------
function majReseau() {
  $('etat-reseau').textContent = navigator.onLine ? 'En ligne' : 'Hors connexion : la saisie continue de fonctionner';
  $('etat-reseau').className = navigator.onLine ? 'etat en-ligne' : 'etat hors-ligne';
}
window.addEventListener('online', majReseau);
window.addEventListener('offline', majReseau);

// ---------- Navigation ----------
function changerOnglet(nom) {
  for (const o of ['menage', 'snel', 'synthese', 'donnees']) $(`onglet-${o}`).hidden = o !== nom;
  document.querySelectorAll('.navigation button').forEach((b) => b.classList.toggle('actif', b.dataset.onglet === nom));
  message('');
  if (nom === 'synthese') afficherSynthese();
  if (nom === 'donnees') afficherListe();
  window.scrollTo(0, 0);
}
document.querySelectorAll('.navigation button').forEach((b) => b.addEventListener('click', () => changerOnglet(b.dataset.onglet)));

// ---------- Lecture des champs ----------
const radio = (nom) => document.querySelector(`input[name="${nom}"]:checked`)?.value || '';
const coches = (nom) => [...document.querySelectorAll(`input[name="${nom}"]:checked`)].map((c) => c.value);
const texte = (id) => $(id).value.trim();

// La question 3 ne concerne que les ménages à prépaiement
function majQ3() {
  const prepaiement = radio('q1') === 'Prépaiement';
  $('bloc-q3').hidden = !prepaiement;
  if (!prepaiement) document.querySelectorAll('input[name="q3"]').forEach((c) => { c.checked = false; });
}
document.querySelectorAll('input[name="q1"]').forEach((r) => r.addEventListener('change', majQ3));
$('q2-nsp').addEventListener('change', () => { $('q2').disabled = $('q2-nsp').checked; if ($('q2-nsp').checked) $('q2').value = ''; });

// L'enquêteur est mémorisé d'une fiche à l'autre
try { $('enqueteur').value = localStorage.getItem('enquete-enqueteur') || ''; } catch { /* rien */ }

// ---------- Fiche ménage ----------
$('form-menage').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!$('commune').value) return message('Choisissez la commune.', 'erreur');
  if (!$('consentement').checked) return message('Le consentement du répondant est obligatoire.', 'erreur');
  if (!radio('q1')) return message('Répondez au moins à la question 1 (mode de paiement).', 'erreur');
  let depense = null;
  if (!$('q2-nsp').checked && $('q2').value !== '') {
    depense = Number($('q2').value);
    if (!Number.isFinite(depense) || depense < 0 || depense > 100000000) return message('Dépense mensuelle invalide.', 'erreur');
  }
  const fiche = {
    id: identifiant(),
    date: new Date().toISOString(),
    enqueteur: texte('enqueteur'),
    commune: $('commune').value,
    quartier: texte('quartier'),
    q1_paiement: radio('q1'),
    q2_depense_cdf: depense,
    q3_achat: coches('q3'),
    q4_appareils: radio('q4'),
    q4_appareils_cites: texte('q4-appareils'),
    q5_surprise: radio('q5'),
    q6_contestation: radio('q6'),
    q6_comment: texte('q6-comment'),
    q7_smartphone: radio('q7'),
    q8_interet: radio('q8'),
    q8_infos: coches('q8-infos'),
    q8_autre: texte('q8-autre'),
    remarques: texte('remarques')
  };
  const d = lire();
  d.menages.push(fiche);
  if (!ecrire(d)) return;
  try { localStorage.setItem('enquete-enqueteur', fiche.enqueteur); } catch { /* rien */ }
  const enqueteur = $('enqueteur').value;
  const commune = $('commune').value;
  $('form-menage').reset();
  $('enqueteur').value = enqueteur;
  $('commune').value = commune; // souvent la même commune pour plusieurs fiches
  $('q2').disabled = false;
  majQ3();
  window.scrollTo(0, 0);
  message(`Fiche n° ${d.menages.length} enregistrée.`, 'ok');
});

// ---------- Entretien SNEL ----------
$('form-snel').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!$('s-consentement').checked) return message('Le consentement de la personne est obligatoire.', 'erreur');
  let tarif = null;
  if ($('s2').value !== '') {
    tarif = Number($('s2').value);
    if (!Number.isFinite(tarif) || tarif < 0) return message('Tarif invalide.', 'erreur');
  }
  const entretien = {
    id: identifiant(),
    date: new Date().toISOString(),
    fonction: texte('s-fonction'),
    s1_compteurs: texte('s1'),
    s2_tarif_cdf_kwh: tarif,
    s2_precisions: texte('s2-detail'),
    s3_affichage: texte('s3'),
    s4_plaintes: texte('s4'),
    s5_dispositif_aval: texte('s5')
  };
  const d = lire();
  d.snel.push(entretien);
  if (!ecrire(d)) return;
  $('form-snel').reset();
  window.scrollTo(0, 0);
  message('Entretien enregistré.', 'ok');
});

// ---------- Synthèse ----------
// Répartition des réponses d'une question à choix unique
function repartition(fiches, champ) {
  const compte = new Map();
  let total = 0;
  for (const f of fiches) {
    const v = f[champ];
    if (!v) continue;
    compte.set(v, (compte.get(v) || 0) + 1);
    total++;
  }
  const lignes = [...compte.entries()].sort((a, b) => b[1] - a[1]);
  return { lignes, total };
}

// Répartition d'une question à choix multiples (proportion des répondants concernés)
function repartitionMultiple(fiches, champ) {
  const concernes = fiches.filter((f) => Array.isArray(f[champ]) && f[champ].length);
  const compte = new Map();
  for (const f of concernes) for (const v of f[champ]) compte.set(v, (compte.get(v) || 0) + 1);
  return { lignes: [...compte.entries()].sort((a, b) => b[1] - a[1]), total: concernes.length };
}

function mediane(valeurs) {
  const v = [...valeurs].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v.at(m) : (v.at(m - 1) + v.at(m)) / 2;
}

function ligneTableau(question, reponse, proportion) {
  const tr = document.createElement('tr');
  for (const t of [question, reponse, proportion]) {
    const td = document.createElement('td');
    td.textContent = t;
    tr.append(td);
  }
  return tr;
}

function majoritaire(r) {
  if (!r.total) return ['Aucune réponse', '–'];
  const n = r.lignes.at(0)[1];
  // En cas d'égalité, toutes les réponses ex aequo sont citées
  const ex = r.lignes.filter(([, k]) => k === n).map(([v]) => v);
  return [ex.length > 1 ? `Égalité : ${ex.join(' / ')}` : ex.at(0), `${pct(n, r.total)} % (${n}/${r.total})${ex.length > 1 ? ' chacune' : ''}`];
}

function blocDetail(titre, r, note = '') {
  const bloc = document.createElement('div');
  bloc.className = 'detail';
  const h = document.createElement('h3');
  h.textContent = `${titre} – ${r.total} réponse(s)${note}`;
  bloc.append(h);
  for (const [valeur, n] of r.lignes) {
    const ligne = document.createElement('div');
    ligne.className = 'barre-ligne';
    const lib = document.createElement('span');
    lib.textContent = `${valeur} : ${n} (${pct(n, r.total)} %)`;
    const barre = document.createElement('span');
    barre.className = 'barre';
    barre.style.width = `${pct(n, r.total)}%`;
    ligne.append(lib, barre);
    bloc.append(ligne);
  }
  return bloc;
}

function afficherSynthese() {
  const { menages, snel } = lire();
  $('nb-fiches').textContent = `${menages.length} fiche(s) ménage et ${snel.length} entretien(s) SNEL enregistrés sur ce téléphone.`;
  const corps = $('table-synthese').querySelector('tbody');
  corps.replaceChildren();
  const detail = $('detail');
  detail.replaceChildren();
  if (!menages.length) {
    corps.append(ligneTableau('Aucune fiche pour le moment', '–', '–'));
    return;
  }

  const q1 = repartition(menages, 'q1_paiement');
  const depenses = menages.map((f) => f.q2_depense_cdf).filter((v) => typeof v === 'number');
  const q4 = repartition(menages, 'q4_appareils');
  const q5 = repartition(menages, 'q5_surprise');
  const q6 = repartition(menages, 'q6_contestation');
  const q7 = repartition(menages, 'q7_smartphone');
  const q8 = repartition(menages, 'q8_interet');

  corps.append(ligneTableau('Mode de paiement (forfait / prépaiement)', ...majoritaire(q1)));
  corps.append(ligneTableau('Dépense mensuelle moyenne',
    depenses.length ? `${fmt(depenses.reduce((s, v) => s + v, 0) / depenses.length)} CDF (médiane ${fmt(mediane(depenses))} CDF)` : 'Aucune réponse',
    depenses.length ? `${depenses.length} réponse(s)` : '–'));
  corps.append(ligneTableau('Connaissance des appareils les plus consommateurs', ...majoritaire(q4)));
  corps.append(ligneTableau('Surprise liée à l\'épuisement des unités', ...majoritaire(q5)));
  corps.append(ligneTableau('Accès à un smartphone et à Internet', ...majoritaire(q7)));
  corps.append(ligneTableau('Intérêt pour un outil de suivi', ...majoritaire(q8)));

  // Regroupements utiles pour la discussion
  const surpris = q5.lignes.filter(([v]) => v === 'Souvent' || v === 'Très souvent').reduce((s, [, n]) => s + n, 0);
  const connectes = q7.lignes.filter(([v]) => v === 'Smartphone et Wi-Fi' || v === 'Smartphone et données mobiles').reduce((s, [, n]) => s + n, 0);
  const interesses = q8.lignes.filter(([v]) => v === 'Très intéressé' || v === 'Intéressé').reduce((s, [, n]) => s + n, 0);
  const regroupe = document.createElement('div');
  regroupe.className = 'detail';
  const h = document.createElement('h3');
  h.textContent = 'Regroupements';
  regroupe.append(h);
  for (const t of [
    `Surpris souvent ou très souvent : ${pct(surpris, q5.total)} % (${surpris}/${q5.total})`,
    `Smartphone avec accès à Internet : ${pct(connectes, q7.total)} % (${connectes}/${q7.total})`,
    `Intéressés ou très intéressés : ${pct(interesses, q8.total)} % (${interesses}/${q8.total})`
  ]) {
    const p = document.createElement('p');
    p.textContent = t;
    regroupe.append(p);
  }
  detail.append(regroupe);

  detail.append(blocDetail('Commune', repartition(menages, 'commune')));
  detail.append(blocDetail('1. Mode de paiement', q1));
  detail.append(blocDetail('3. Achat des unités', repartitionMultiple(menages, 'q3_achat'), ', plusieurs choix possibles'));
  detail.append(blocDetail('4. Connaissance des appareils', q4));
  detail.append(blocDetail('5. Surprise liée à l\'épuisement', q5));
  detail.append(blocDetail('6. Contestation', q6));
  detail.append(blocDetail('7. Smartphone et Internet', q7));
  detail.append(blocDetail('8. Intérêt', q8));
  detail.append(blocDetail('8. Informations souhaitées', repartitionMultiple(menages, 'q8_infos'), ', plusieurs choix possibles'));
}

// ---------- Liste et suppression ----------
function afficherListe() {
  const { menages, snel } = lire();
  const liste = $('liste-fiches');
  liste.replaceChildren();
  const elements = [
    ...menages.map((f, i) => ({ type: 'menages', id: f.id, libelle: `Ménage n° ${i + 1} – ${f.commune} – ${f.q1_paiement}`, date: f.date })),
    ...snel.map((f, i) => ({ type: 'snel', id: f.id, libelle: `Entretien SNEL n° ${i + 1}${f.fonction ? ` – ${f.fonction}` : ''}`, date: f.date }))
  ].sort((a, b) => b.date.localeCompare(a.date));
  if (!elements.length) {
    const li = document.createElement('li');
    li.textContent = 'Aucune fiche enregistrée.';
    liste.append(li);
    return;
  }
  for (const el of elements) {
    const li = document.createElement('li');
    const t = document.createElement('span');
    t.textContent = `${new Date(el.date).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} – ${el.libelle}`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lien';
    btn.textContent = 'Supprimer';
    btn.addEventListener('click', () => {
      if (!window.confirm('Supprimer définitivement cette fiche ?')) return;
      const d = lire();
      d[el.type] = d[el.type].filter((f) => f.id !== el.id);
      if (ecrire(d)) afficherListe();
    });
    li.append(t, btn);
    liste.append(li);
  }
}

// ---------- Export ----------
function telecharger(nom, contenu, type) {
  const url = URL.createObjectURL(new Blob([contenu], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = nom;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Cellule CSV : point-virgule (Excel en français), guillemets échappés,
// et neutralisation des formules (= + - @) pour éviter l'injection dans Excel
function cellule(v) {
  let s = Array.isArray(v) ? v.join(', ') : v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function versCsv(lignes) {
  if (!lignes.length) return '';
  const cles = Object.keys(lignes.at(0));
  const corps = lignes.map((l) => cles.map((k) => cellule(l[k])).join(';'));
  return '﻿' + [cles.join(';'), ...corps].join('\r\n'); // BOM : Excel lit les accents
}

const horodatage = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');

$('btn-csv').addEventListener('click', () => {
  const { menages } = lire();
  if (!menages.length) return message('Aucune fiche ménage à exporter.', 'erreur');
  telecharger(`enquete-menages-${horodatage()}.csv`, versCsv(menages), 'text/csv;charset=utf-8');
});

$('btn-csv-snel').addEventListener('click', () => {
  const { snel } = lire();
  if (!snel.length) return message('Aucun entretien SNEL à exporter.', 'erreur');
  telecharger(`enquete-snel-${horodatage()}.csv`, versCsv(snel), 'text/csv;charset=utf-8');
});

$('btn-json').addEventListener('click', () => {
  telecharger(`enquete-sauvegarde-${horodatage()}.json`, JSON.stringify({ version: 1, ...lire() }, null, 2), 'application/json');
});

// ---------- Import (fusion de plusieurs téléphones) ----------
const champsMenage = ['id', 'date', 'commune', 'q1_paiement'];
function ficheValide(f, champs) {
  return f && typeof f === 'object' && champs.every((c) => typeof f[c] === 'string' && f[c].length <= 200);
}

$('fichier-import').addEventListener('change', async (e) => {
  const fichier = e.target.files[0];
  e.target.value = '';
  if (!fichier) return;
  if (fichier.size > 5 * 1024 * 1024) return message('Fichier trop volumineux (5 Mo au maximum).', 'erreur');
  try {
    const recu = JSON.parse(await fichier.text());
    if (!recu || !Array.isArray(recu.menages) || !Array.isArray(recu.snel)) throw new Error('format');
    const d = lire();
    const connus = new Set([...d.menages, ...d.snel].map((f) => f.id));
    let ajoutes = 0;
    let ignores = 0;
    for (const f of recu.menages) {
      if (!ficheValide(f, champsMenage) || connus.has(f.id)) { ignores++; continue; }
      d.menages.push(f); connus.add(f.id); ajoutes++;
    }
    for (const f of recu.snel) {
      if (!ficheValide(f, ['id', 'date']) || connus.has(f.id)) { ignores++; continue; }
      d.snel.push(f); connus.add(f.id); ajoutes++;
    }
    d.menages.sort((a, b) => a.date.localeCompare(b.date));
    d.snel.sort((a, b) => a.date.localeCompare(b.date));
    if (ecrire(d)) {
      message(`${ajoutes} fiche(s) importée(s), ${ignores} ignorée(s) (doublons ou invalides).`, 'ok');
      afficherListe();
    }
  } catch {
    message('Fichier invalide : choisissez une sauvegarde JSON créée par cet outil.', 'erreur');
  }
});

// ---------- Démarrage ----------
majReseau();
majQ3();
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* le site reste utilisable en ligne */ });
}
