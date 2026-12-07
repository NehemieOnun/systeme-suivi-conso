// Calculs de consommation à partir des mesures stockées.
// Le PZEM-004T fournit un compteur d'énergie cumulé (kWh) : l'énergie d'une période
// est la somme des écarts entre deux mesures successives d'un même boîtier.
// Si le compteur repart à zéro (remise à zéro du module), l'écart vaut la nouvelle valeur.
const { pool, FUSEAU } = require('./db');

// Sous-requête commune : écart d'énergie de chaque mesure par rapport à la précédente
const ECARTS = `
  SELECT me.boitier_id, me.horodatage,
         CASE
           WHEN prec IS NULL THEN 0
           WHEN me.energie_kwh >= prec THEN me.energie_kwh - prec
           ELSE me.energie_kwh
         END AS ecart_kwh
  FROM (
    SELECT m.boitier_id, m.horodatage, m.energie_kwh,
           LAG(m.energie_kwh) OVER (PARTITION BY m.boitier_id ORDER BY m.horodatage) AS prec
    FROM mesure m
    JOIN boitier b ON b.id = m.boitier_id
    WHERE b.menage_id = $1
      AND m.horodatage >= $2::timestamptz - INTERVAL '2 days'
  ) me
  WHERE me.horodatage >= $2::timestamptz
`;

// Début de la journée locale (Lubumbashi), décalé de "joursAvant" jours
async function debutJournee(joursAvant = 0) {
  const { rows } = await pool.query(
    `SELECT (date_trunc('day', NOW() AT TIME ZONE $1) - make_interval(days => $2)) AT TIME ZONE $1 AS debut`,
    [FUSEAU, joursAvant]
  );
  return rows[0].debut;
}

async function tarifActuel() {
  const { rows } = await pool.query(
    `SELECT prix_kwh_cdf::float AS prix FROM tarif
     WHERE date_debut <= (NOW() AT TIME ZONE $1)::date
     ORDER BY date_debut DESC, id DESC LIMIT 1`,
    [FUSEAU]
  );
  return rows[0] ? rows[0].prix : null;
}

async function energieDepuis(menageId, debut) {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(ecart_kwh), 0)::float AS energie FROM (${ECARTS}) e`,
    [menageId, debut]
  );
  return rows[0].energie;
}

async function energieDuJour(menageId) {
  return energieDepuis(menageId, await debutJournee(0));
}

// Un boîtier est « hors ligne » si sa dernière mesure date de plus de 30 minutes
// (il envoie ses mesures par lots toutes les 15 minutes)
const DELAI_HORS_LIGNE_MIN = 30;

// Date de la première mesure du ménage à partir d'une date donnée
async function premiereMesureDepuis(menageId, debut) {
  const { rows } = await pool.query(
    `SELECT MIN(m.horodatage) AS premiere FROM mesure m JOIN boitier b ON b.id = m.boitier_id
     WHERE b.menage_id = $1 AND m.horodatage >= $2`,
    [menageId, debut]
  );
  return rows[0].premiere;
}

// Nombre de jours écoulés depuis "debut" (ou depuis la première mesure si elle est plus récente)
async function joursMesures(menageId, debut) {
  const premiere = await premiereMesureDepuis(menageId, debut);
  if (!premiere) return 0;
  const depart = Math.max(new Date(debut).getTime(), new Date(premiere).getTime());
  return (Date.now() - depart) / 86400000;
}

// Consommation du mois en cours et estimation de la facture en fin de mois
async function factureMois(menageId, prix) {
  const { rows } = await pool.query(
    `SELECT date_trunc('month', NOW() AT TIME ZONE $1) AT TIME ZONE $1 AS debut,
            EXTRACT(DAY FROM date_trunc('month', NOW() AT TIME ZONE $1) + INTERVAL '1 month' - INTERVAL '1 day')::int AS jours_mois`,
    [FUSEAU]
  );
  const { debut, jours_mois: joursMois } = rows[0];
  const energie = await energieDepuis(menageId, debut);
  const jours = await joursMesures(menageId, debut);
  // Pas d'estimation avant une journée complète de mesures
  const estimation = jours >= 1 ? (energie / jours) * joursMois : null;
  const arrondi = (x) => Math.round(x * 100) / 100;
  return {
    energie_kwh: arrondi(energie),
    cout_cdf: prix === null ? null : Math.round(energie * prix),
    estimation_kwh: estimation === null ? null : arrondi(estimation),
    estimation_cdf: estimation === null || prix === null ? null : Math.round(estimation * prix),
    jours_mesures: arrondi(jours),
    jours_mois: joursMois
  };
}

// Solde du crédit prépayé :
//   solde = dernier relevé du compteur (ou 0) + achats faits après ce relevé - énergie consommée depuis
async function credit(menageId) {
  const releve = (await pool.query(
    `SELECT date_heure, kwh FROM recharge WHERE menage_id = $1 AND type = 'releve'
     ORDER BY date_heure DESC, id DESC LIMIT 1`,
    [menageId]
  )).rows[0];
  let depuis, base, achats;
  if (releve) {
    depuis = releve.date_heure;
    base = releve.kwh;
    achats = (await pool.query(
      `SELECT COALESCE(SUM(kwh), 0)::float AS total FROM recharge
       WHERE menage_id = $1 AND type = 'achat' AND date_heure > $2`,
      [menageId, depuis]
    )).rows[0].total;
  } else {
    const r = (await pool.query(
      `SELECT MIN(date_heure) AS depuis, COALESCE(SUM(kwh), 0)::float AS total FROM recharge
       WHERE menage_id = $1 AND type = 'achat'`,
      [menageId]
    )).rows[0];
    if (!r.depuis) return null; // aucune recharge saisie
    depuis = r.depuis;
    base = 0;
    achats = r.total;
  }
  const consomme = await energieDepuis(menageId, depuis);
  const solde = base + achats - consomme;

  // Consommation moyenne par jour sur les 7 derniers jours
  const debut7 = new Date(Date.now() - 7 * 86400000);
  const jours7 = await joursMesures(menageId, debut7);
  const moyenne = jours7 >= 0.5 ? (await energieDepuis(menageId, debut7)) / jours7 : null;
  let joursRestants = null;
  if (solde <= 0) joursRestants = 0;
  else if (moyenne && moyenne > 0) joursRestants = solde / moyenne;

  const arrondi = (x) => Math.round(x * 100) / 100;
  return {
    depuis,
    solde_kwh: arrondi(solde),
    consomme_kwh: arrondi(consomme),
    moyenne_jour_kwh: moyenne === null ? null : arrondi(moyenne),
    jours_restants: joursRestants === null ? null : Math.round(joursRestants * 10) / 10
  };
}

// Résumé affiché sur le tableau de bord
async function resume(menageId) {
  const derniere = await pool.query(
    `SELECT m.horodatage, m.tension_v, m.courant_a, m.puissance_w, m.facteur_puissance, m.energie_kwh
     FROM mesure m JOIN boitier b ON b.id = m.boitier_id
     WHERE b.menage_id = $1
     ORDER BY m.horodatage DESC LIMIT 1`,
    [menageId]
  );
  const energie = await energieDuJour(menageId);
  const prix = await tarifActuel();
  const m = derniere.rows[0] || null;
  const ageMin = m ? (Date.now() - new Date(m.horodatage).getTime()) / 60000 : null;
  return {
    derniere_mesure: m,
    boitier_en_ligne: ageMin !== null && ageMin <= DELAI_HORS_LIGNE_MIN,
    energie_jour_kwh: Math.round(energie * 1000) / 1000,
    tarif_kwh_cdf: prix,
    cout_jour_cdf: prix === null ? null : Math.round(energie * prix),
    mois: await factureMois(menageId, prix)
  };
}

const PERIODES = {
  jour: { joursAvant: 0, pas: '1 hour', nb: 24 },
  semaine: { joursAvant: 6, pas: '1 day', nb: 7 },
  mois: { joursAvant: 29, pas: '1 day', nb: 30 }
};

// Énergie par tranche (heure ou jour) sur la période choisie
async function historique(menageId, periode) {
  const conf = PERIODES[periode];
  const debut = await debutJournee(conf.joursAvant);
  const { rows } = await pool.query(
    `WITH tranches AS (
       SELECT generate_series(
         $2::timestamptz AT TIME ZONE $3,
         ($2::timestamptz AT TIME ZONE $3) + ($5::int - 1) * $4::interval,
         $4::interval
       ) AS tranche
     ),
     ecarts AS (${ECARTS})
     SELECT to_char(t.tranche, 'YYYY-MM-DD"T"HH24:MI') AS tranche,
            COALESCE(SUM(e.ecart_kwh), 0)::float AS energie_kwh
     FROM tranches t
     LEFT JOIN ecarts e
       ON date_trunc(CASE WHEN $4::interval = INTERVAL '1 hour' THEN 'hour' ELSE 'day' END,
                     e.horodatage AT TIME ZONE $3) = t.tranche
     GROUP BY t.tranche
     ORDER BY t.tranche`,
    [menageId, debut, FUSEAU, conf.pas, conf.nb]
  );
  const prix = await tarifActuel();
  const total = rows.reduce((s, r) => s + r.energie_kwh, 0);
  return {
    periode,
    tranches: rows.map((r) => ({ tranche: r.tranche, energie_kwh: Math.round(r.energie_kwh * 1000) / 1000 })),
    total_kwh: Math.round(total * 1000) / 1000,
    cout_total_cdf: prix === null ? null : Math.round(total * prix)
  };
}

// Crée une alerte si l'énergie du jour dépasse le seuil (au plus une alerte par jour)
async function verifierSeuil(menageId) {
  const { rows } = await pool.query(
    'SELECT id, energie_max_jour_kwh FROM seuil WHERE menage_id = $1 AND actif = TRUE',
    [menageId]
  );
  const seuil = rows[0];
  if (!seuil) return null;
  const debut = await debutJournee(0);
  const energie = await energieDepuis(menageId, debut);
  if (energie <= seuil.energie_max_jour_kwh) return null;
  const deja = await pool.query(
    'SELECT 1 FROM alerte WHERE seuil_id = $1 AND date_heure >= $2 LIMIT 1',
    [seuil.id, debut]
  );
  if (deja.rowCount > 0) return null;
  const message = `Consommation du jour (${energie.toFixed(2).replace(".", ",")} kWh) supérieure au seuil de ${String(seuil.energie_max_jour_kwh).replace(".", ",")} kWh`;
  const ins = await pool.query(
    'INSERT INTO alerte (seuil_id, energie_mesuree_kwh, message) VALUES ($1, $2, $3) RETURNING id',
    [seuil.id, energie, message]
  );
  return ins.rows[0].id;
}

module.exports = { resume, historique, verifierSeuil, credit, PERIODES };
