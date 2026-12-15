// Regles de database.js qui ne se lisent pas dans le code : heure locale des
// terminaux, upsert par fusion, identifiants exacts, sens des montants,
// recherche litterale, rapprochement des remises, journal des notifications.
const { tx, MERCHANT, declareMerchant } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../services/database');

declareMerchant(db);

test('neptingToMillis lit l\'heure locale du terminal, pas l\'UTC', () => {
  // 2 h du matin a Paris en ete = minuit UTC.
  assert.equal(db.neptingToMillis('20260715020000'), Date.UTC(2026, 6, 15, 0, 0, 0));
  // Hiver : decalage d'une heure seulement.
  assert.equal(db.neptingToMillis('20260115020000'), Date.UTC(2026, 0, 15, 1, 0, 0));
});

test('neptingToMillis refuse un horodatage tronque ou non numerique', () => {
  assert.equal(db.neptingToMillis('2026071502'), null);
  assert.equal(db.neptingToMillis('2026AB15020000'), null);
  assert.equal(db.neptingToMillis(null), null);
});

test('localDayPrefix donne le jour local, meme a minuit et demi', () => {
  // 00:30 a Paris le 3 = 22:30 UTC le 2 : toISOString donnerait le 2.
  const d = new Date(Date.UTC(2026, 8, 2, 22, 30));
  assert.equal(db.localDayPrefix(d), '20260903');
});

test('une notification partielle n\'efface pas une valeur connue', () => {
  db.ingestIPN({ transactionList: [tx('u-merge', { tipsAmount: 250, merchant: 'Brasserie' })] });
  // L'ISN ne porte que quelques champs : ni pourboire, ni commercant.
  db.ingestIPN({ transactionList: [{ uuid: 'u-merge', amount: 1000, transactionStatus: 'ACCEPTED' }] });
  const row = db.getTransaction('u-merge');
  assert.equal(row.tips_amount, 250);
  assert.equal(row.merchant, 'Brasserie');
});

test('une valeur vide ou absente reste NULL, jamais 0', () => {
  db.ingestIPN({ transactionList: [{ uuid: 'u-null', idMerchant: MERCHANT, amount: '', tipsAmount: null }] });
  const row = db.getTransaction('u-null');
  assert.equal(row.amount, null);
  assert.equal(row.tips_amount, null);
});

test('un transactionId au-dela de 2^53 est restitue exact', () => {
  db.ingestIPN({ transactionList: [tx('u-big', { transactionId: '72178301107438593' })] });
  assert.equal(db.getTransaction('u-big').transaction_id, '72178301107438593');
  const list = db.getTransactions({ search: 'u-big' });
  assert.equal(list.transactions[0].transaction_id, '72178301107438593');
});

test('les jokers LIKE sont neutralises dans la recherche', () => {
  db.ingestIPN({ transactionList: [tx('u-pct', { merchant: '100%' })] });
  assert.equal(db.getTransactions({ search: '%' }).total, 1);
  assert.equal(db.getTransactions({ search: '_' }).total, 0);
});

test('le montant net deduit remboursements et annulations, ignore les autorisations', () => {
  const day = '20260910';
  const at = { dateTime: day + '100000', serialNumber: 'SN-NET', scheme: 'NETTEST' };
  db.ingestIPN({
    transactionList: [
      tx('n-debit', { ...at, amount: 5000 }),
      tx('n-credit', { ...at, transactionType: 'CREDIT', amount: 700 }),
      tx('n-credit-casse', { ...at, transactionType: 'Credit', amount: 100 }),
      tx('n-reversal', { ...at, transactionType: 'REVERSAL_DEBIT', amount: 200 }),
      tx('n-auth', { ...at, transactionType: 'AUTHORIZATION', amount: 9999 }),
      tx('n-refuse', { ...at, transactionStatus: 'REFUSED', amount: 4000 })
    ]
  });
  const scheme = db.getStatsSchemes().find(s => s.scheme === 'NETTEST');
  assert.equal(scheme.amount, 5000 - 700 - 100 - 200);
});

test('rapprochement : remise conforme, en ecart, ou sans aucune IPN', () => {
  const base = { sessionDateTime: '20261001230000', firstTransactionAppliLocalTime: '20261001080000',
    lastTransactionAppliLocalTime: '20261001200000', status: 'UPLOADED', idMerchant: MERCHANT };
  db.ingestIPN({ transactionList: [
    tx('r-1', { serialNumber: 'T-OK', dateTime: '20261001090000', amount: 1500 }),
    tx('r-2', { serialNumber: 'T-OK', dateTime: '20261001100000', amount: 500 }),
    tx('r-3', { serialNumber: 'T-OK', dateTime: '20261001110000', amount: 300, transactionType: 'CREDIT' }),
    tx('r-4', { serialNumber: 'T-GAP', dateTime: '20261001090000', amount: 1500 })
  ] });
  const ok = db.ingestISN({ ...base, sessionNumber: 1, terminalIdentification: 'T-OK',
    totalAmountDebit: 2000, totalAmountRefund: 300 });
  const gap = db.ingestISN({ ...base, sessionNumber: 2, terminalIdentification: 'T-GAP',
    totalAmountDebit: 2000, totalAmountRefund: 0 });
  const none = db.ingestISN({ ...base, sessionNumber: 3, terminalIdentification: 'T-NONE',
    totalAmountDebit: 800, totalAmountRefund: 0 });

  assert.equal(db.getSession(ok.sessionId).reconciliation.status, 'ok');
  const g = db.getSession(gap.sessionId).reconciliation;
  assert.equal(g.status, 'ecart');
  assert.equal(g.debit_gap, 500);
  assert.equal(db.getSession(none.sessionId).reconciliation.status, 'absent');

  const listed = db.getSessions({ limit: 50 }).sessions.find(s => s.id === gap.sessionId);
  assert.equal(listed.reconciliation.status, 'ecart');
});

test('rapprochement inconnu quand l\'ISN ne donne aucun total', () => {
  const r = db.ingestISN({ sessionNumber: 9, terminalIdentification: 'T-X', sessionDateTime: '20261002120000',
    idMerchant: MERCHANT });
  assert.equal(db.getSession(r.sessionId).reconciliation.status, 'inconnu');
});

test('seuls les commercants declares sont visibles, l\'ingestion garde tout', () => {
  const autre = '72183167308417347';
  db.ingestIPN({ transactionList: [
    tx('v-autre', { idMerchant: autre, serialNumber: 'SN-AUTRE', scheme: 'AUTRE' }),
    tx('v-moi', { serialNumber: 'SN-MOI' })
  ] });
  const isn = db.ingestISN({ sessionNumber: 77, terminalIdentification: 'SN-AUTRE',
    sessionDateTime: '20260902230000', idMerchant: autre, totalAmountDebit: 1000 });

  // Enregistre (rien n'est perdu) mais invisible partout cote dashboard.
  assert.equal(db.getTransaction('v-autre'), undefined);
  assert.equal(db.getTransactions({ search: 'v-autre' }).total, 0);
  assert.equal(db.getSession(isn.sessionId), undefined);
  assert.deepEqual(db.getSessionTransactions(isn.sessionId), []);
  assert.ok(!db.getSessions({ limit: 500 }).sessions.some(s => s.id === isn.sessionId));
  assert.ok(!db.getStatsSchemes().some(s => s.scheme === 'AUTRE'));
  assert.ok(!db.getStatsTerminals().some(t => t.serial_number === 'SN-AUTRE'));
  assert.ok(!db.getFilterOptions().terminals.some(t => t.serial_number === 'SN-AUTRE'));
  assert.ok(db.getTransaction('v-moi'), 'le commercant declare reste visible');
  assert.equal(db.getMerchantInfo(MERCHANT + '--135').tpe_count > 0, true);

  // Declarer le commercant apres coup rend visible son historique.
  const avant = db.getStats().total;
  const ajout = db.addMerchant(autre, 'Hailey DEV');
  assert.ok(db.getTransaction('v-autre'));
  assert.ok(db.getSession(isn.sessionId));
  assert.equal(db.getStats().total, avant + 1);
  db.deleteMerchant(ajout.lastInsertRowid);
  assert.equal(db.getTransaction('v-autre'), undefined);
  assert.equal(db.getStats().merchantCount, 1);
});

test('filtre commercant : liste par identifiant exact, sans commercant non declare', () => {
  const second = '72156629945503929';
  db.ingestIPN({ transactionList: [
    tx('f-m1', { serialNumber: 'SN-M1', merchant: 'SARL UN' }),
    tx('f-m2', { idMerchant: second, serialNumber: 'SN-M2', merchant: 'SARL DEUX' }),
    tx('f-cache', { idMerchant: '72183167308417999', serialNumber: 'SN-CACHE', merchant: 'CACHE' })
  ] });
  const ajout = db.addMerchant(second, 'Soleil');

  const merchants = db.getFilterOptions().merchants;
  const deux = merchants.find(m => m.id_merchant === second);
  assert.ok(deux, 'identifiant au-dela de 2^53 restitue exact');
  assert.equal(deux.label, 'Soleil', 'le libelle de Configuration prime');
  assert.ok(merchants.some(m => m.id_merchant === MERCHANT));
  assert.ok(!merchants.some(m => m.merchant === 'CACHE'), 'commercant non declare absent');

  const filtre = db.getTransactions({ merchant: second, limit: 500 });
  assert.ok(filtre.transactions.length > 0);
  assert.ok(filtre.transactions.every(t => t.id_merchant === second));
  assert.ok(!filtre.transactions.some(t => t.uuid === 'f-m1'));
  // Plusieurs commercants a la fois (filtre a cocher) : union des deux.
  const deuxM = db.getTransactions({ merchant: MERCHANT + ',' + second, limit: 500 });
  assert.ok(deuxM.transactions.some(t => t.uuid === 'f-m1') && deuxM.transactions.some(t => t.uuid === 'f-m2'));
  assert.equal(deuxM.total, db.getTransactions({ merchant: MERCHANT }).total + filtre.total);
  // Combine au terminal : un TPE d'un autre commercant ne donne rien.
  assert.equal(db.getTransactions({ merchant: second, terminal: 'SN-M1' }).total, 0);
  db.deleteMerchant(ajout.lastInsertRowid);
});

test('perimetre Nextcloud : un utilisateur ne voit que ses commercants', () => {
  const autre = '72100000000000001';
  const ajout = db.addMerchant(autre, 'Autre');
  db.ingestIPN({ transactionList: [
    tx('s-moi', { serialNumber: 'SN-S1', scheme: 'SCOPE-MOI' }),
    tx('s-autre', { idMerchant: autre, serialNumber: 'SN-S2', scheme: 'SCOPE-AUTRE' })
  ] });

  const seul = db.withScope([autre], () => ({
    moi: db.getTransaction('s-moi'),
    autre: db.getTransaction('s-autre'),
    schemes: db.getStatsSchemes().map(s => s.scheme),
    merchants: db.getMerchants().map(m => m.merchant_id),
    count: db.getStats().merchantCount,
    visibleMoi: db.isMerchantVisible(MERCHANT)
  }));
  assert.equal(seul.moi, undefined);
  assert.ok(seul.autre);
  assert.ok(seul.schemes.includes('SCOPE-AUTRE') && !seul.schemes.includes('SCOPE-MOI'));
  assert.deepEqual(seul.merchants, [autre]);
  assert.equal(seul.count, 1);
  assert.equal(seul.visibleMoi, false);

  // Liste vide : rien. Le suffixe serveur est accepte dans le perimetre aussi.
  assert.equal(db.withScope([], () => db.getStats().total), 0);
  assert.ok(db.withScope([MERCHANT + '--135'], () => db.getTransaction('s-moi')));
  // Un identifiant attribue mais non declare en Configuration reste masque.
  assert.equal(db.withScope(['79999999999999999'], () => db.getStats().total), 0);

  // Hors withScope (ou apres une exception), le perimetre est leve.
  assert.throws(() => db.withScope([autre], () => { throw new Error('x'); }));
  assert.ok(db.getTransaction('s-moi') && db.getTransaction('s-autre'));
  assert.throws(() => db.withScope([autre], async () => 1), /asynchrone/);
  db.deleteMerchant(ajout.lastInsertRowid);
});

test('espace de travail : filtre par commercant ou par terminal, sans sortir du perimetre', () => {
  const autre = '72100000000000002';
  const ajout = db.addMerchant(autre, 'Autre');
  db.ingestIPN({ transactionList: [
    tx('w-a1', { serialNumber: 'SN-WA1', posAlias: 'NLSA-A1' }),
    tx('w-a2', { serialNumber: 'SN-WA2' }),
    tx('w-b1', { idMerchant: autre, serialNumber: 'SN-WB1' })
  ] });
  db.ingestISN({ sessionNumber: 901, terminalIdentification: 'NLSA-A1', idMerchant: MERCHANT,
    dateTime: '20260902180000' });
  const uuids = () => db.getTransactions({ limit: 500 }).transactions
    .map(t => t.uuid).filter(u => u.startsWith('w-')).sort();
  const sessionsSeen = () => db.getSessions({ limit: 500 }).sessions.map(s => s.session_number);

  // Commercant seul.
  assert.deepEqual(db.withScope(null, uuids, { merchants: [autre], terminals: [] }), ['w-b1']);
  // Terminal seul : sa remise (designee par l'alias NLSA) suit.
  const parTerminal = db.withScope(null, () => ({ tx: uuids(), sess: sessionsSeen() }),
    { merchants: [], terminals: ['SN-WA1'] });
  assert.deepEqual(parTerminal.tx, ['w-a1']);
  assert.ok(parTerminal.sess.includes(901));
  // Union commercant + terminal ; identifiant avec suffixe serveur accepte.
  assert.deepEqual(db.withScope(null, uuids, { merchants: [autre + '--111'], terminals: ['SN-WA2'] }),
    ['w-a2', 'w-b1']);
  // L'espace ne donne aucun droit : hors perimetre, rien.
  assert.deepEqual(db.withScope([MERCHANT], uuids, { merchants: [autre], terminals: [] }), []);
  // Stats et filtres suivent l'espace.
  assert.equal(db.withScope(null, () => db.getFilterOptions().terminals.length,
    { merchants: [], terminals: ['SN-WA1'] }), 1);
  // Apres coup, plus de filtre.
  assert.deepEqual(uuids(), ['w-a1', 'w-a2', 'w-b1']);
  db.deleteMerchant(ajout.lastInsertRowid);
});

test('ventilations : par TPE, commercant et type de paiement sur une periode', () => {
  db.ingestIPN({ transactionList: [
    tx('v-1', { serialNumber: 'SN-V1', posAlias: 'Bar', scheme: 'CB', inputMode: 'EMV_CONTACTLESS', merchantContract: 'C-100', amount: 1000, dateTime: '20261101100000', tipsAmount: 200 }),
    tx('v-2', { serialNumber: 'SN-V1', posAlias: 'Bar', scheme: 'CB', inputMode: 'EMV_CONTACTLESS', merchantContract: 'C-100', amount: 300, dateTime: '20261102100000', transactionType: 'REFUND' }),
    tx('v-3', { serialNumber: 'SN-V2', scheme: 'CB', inputMode: 'ICC', merchantContract: 'C-200', amount: 500, dateTime: '20261103100000', transactionStatus: 'REFUSED' }),
    tx('v-4', { serialNumber: 'SN-V2', scheme: 'CB', inputMode: 'ICC', merchantContract: 'C-200', amount: 700, dateTime: '20261201100000' })
  ] });
  const parTpe = db.getBreakdown({ by: 'terminal', from: '20261101', to: '20261130' });
  const bar = parTpe.rows.find(r => r.key === 'SN-V1');
  // Numero de serie, puis l'alias (NLPA) entre parentheses.
  // Sans ticket, pas de NLPA : le numero de serie seul, l'alias dans le detail.
  assert.equal(bar.label, 'SN-V1');
  assert.ok(/Bar$/.test(bar.detail));
  assert.equal(parTpe.rows.find(r => r.key === 'SN-V2').label, 'SN-V2');
  // Decoupe par contrat : le meme libelle sur toutes les lignes du TPE,
  // meme si l'alias n'est connu que sur une partie de ses transactions.
  db.ingestIPN({ transactionList: [
    tx('n-1', { serialNumber: 'SN-N', merchantTicket: 'CARTE BANCAIRE\nGINA\n8054824 90821675700017 18315\n008 001 000151 C @ \nNUM AUTO : 418135', scheme: 'CB', inputMode: 'ICC', amount: 100, dateTime: '20240105100000' }),
    tx('n-2', { serialNumber: 'SN-N', scheme: 'VISA', inputMode: 'EMV_CONTACTLESS', amount: 900, dateTime: '20240105110000' })
  ] });
  const nRows = db.getBreakdown({ by: 'terminal', from: '20240105', to: '20240105', split: 'contract' }).rows
    .filter(r => r.key === 'SN-N');
  assert.equal(nRows.length, 2);
  assert.ok(nRows.every(r => r.label === 'SN-N (008)'));
  // Lecture du ticket : la ligne NLPA REMISE TRANSACTION, rien d'autre.
  assert.equal(db.ticketNlpa('A\n008 001 000151 C @ \nB'), '008');
  assert.equal(db.ticketNlpa('8054824 90821675700017 18315\n2010'), null);
  // Ticket Amex : pas de n° de remise, le NLPA reste le premier nombre.
  assert.equal(db.ticketNlpa('CARTE AMEX\n7593448624 34100004 00000\n0025\n004 000011 C @ \nNUM AUTO : 846729 / 000'), '004');
  assert.equal(db.ticketNlpa(null), null);
  // Une IPN partielle (sans ticket) n'efface pas le NLPA deja lu.
  db.ingestIPN({ transactionList: [tx('n-1', { serialNumber: 'SN-N', amount: 100, dateTime: '20240105100000' })] });
  assert.equal(db.getBreakdown({ by: 'terminal', from: '20240105', to: '20240105' }).rows
    .find(r => r.key === 'SN-N').label, 'SN-N (008)');
  assert.deepEqual([bar.count, bar.debit, bar.refund, bar.net, bar.tips], [2, 1000, 300, 700, 200]);
  const v2 = parTpe.rows.find(r => r.key === 'SN-V2');
  // Hors periode (decembre) exclu ; refusee comptee mais sans montant.
  assert.deepEqual([v2.count, v2.refused, v2.net], [1, 1, 0]);

  // Contrat = type de paiement (marque + mode de lecture), pas le numero de
  // contrat commercant : contact et sans contact sont separes.
  const parContrat = db.getBreakdown({ by: 'contract', from: '20261101', to: '20261231' });
  assert.equal(parContrat.rows.find(r => r.key === 'CB/CONTACT').net, 700);
  assert.equal(parContrat.rows.find(r => r.key === 'CB/SANS_CONTACT').net, 700);
  // Libelle declare en Configuration plutot que le nom transmis.
  const parCom = db.getBreakdown({ by: 'merchant', from: '20261101', to: '20261231' });
  assert.equal(parCom.rows.find(r => r.key === MERCHANT).label, 'Test');
  assert.equal(parCom.totals.net, parContrat.totals.net);
  // L'espace de travail s'applique aussi.
  const filtre = db.withScope(null, () => db.getBreakdown({ by: 'terminal', from: '20261101', to: '20261231' }),
    { merchants: [], terminals: ['SN-V2'] });
  assert.deepEqual(filtre.rows.map(r => r.key), ['SN-V2']);
  assert.throws(() => db.getBreakdown({ by: 'x', from: '20261101', to: '20261130' }));
  // Ventilation multiple : commercant > TPE > contrat, un TPE par ligne,
  // libelle du TPE calcule sur tout le TPE ; sommes identiques au total.
  const multi = db.getBreakdown({ by: 'merchant', sub: 'terminal', split: 'contract', from: '20261101', to: '20261130' });
  const bars = multi.rows.filter(r => r.sub_key === 'SN-V1');
  assert.ok(bars.length === 1 && bars[0].key === MERCHANT && bars[0].sub_label === 'SN-V1' && bars[0].contract === 'CB/SANS_CONTACT');
  assert.equal(multi.rows.reduce((a, r) => a + r.net, 0), multi.totals.net);
  assert.throws(() => db.getBreakdown({ by: 'terminal', sub: 'merchant', from: '20261101', to: '20261130' }));
  const sousTpe = db.getBreakdownTransactions({ by: 'merchant', key: MERCHANT, sub: 'terminal', subkey: 'SN-V2', from: '20261101', to: '20261130' });
  assert.deepEqual(sousTpe.transactions.map(x => x.uuid), ['v-3']);

  // Periode a la minute (service de 06:30 a 06:30) : 06:29:59 dans le
  // service de la veille, 06:30:00 dans celui du jour, jamais dans les deux.
  db.ingestIPN({ transactionList: [
    tx('s-1', { serialNumber: 'SN-S', scheme: 'CB', inputMode: 'ICC', amount: 100, dateTime: '20261110062959' }),
    tx('s-2', { serialNumber: 'SN-S', scheme: 'CB', inputMode: 'ICC', amount: 200, dateTime: '20261110063000' }),
    tx('s-3', { serialNumber: 'SN-S', scheme: 'CB', inputMode: 'ICC', amount: 400, dateTime: '20261110235900' })
  ] });
  const service = (from, to) => db.getBreakdown({ by: 'terminal', from, to }).rows.find(r => r.key === 'SN-S');
  assert.equal(service('202611090630', '202611100629').net, 100);
  assert.equal(service('202611100630', '202611110629').net, 600);
  assert.deepEqual(db.breakdownBounds('20261110', '202611110629'), { from: '20261110000000', to: '20261111062959' });

  // Transactions d'une ligne de ventilation : groupe + types, sommes = ligne.
  const ligne = db.getBreakdownTransactions({ by: 'terminal', key: 'SN-V1', contracts: ['CB/SANS_CONTACT'], from: '20261101', to: '20261130' });
  assert.deepEqual(ligne.transactions.map(x => x.uuid), ['v-2', 'v-1']);
  assert.deepEqual([ligne.totals.count, ligne.totals.net], [2, 700]);
  assert.equal(ligne.transactions[0].payment_type, 'CB/SANS_CONTACT');
  // Fusion : plusieurs types ; aucun type = sous-total du groupe.
  const fusion = db.getBreakdownTransactions({ by: 'contract', contracts: ['CB/SANS_CONTACT', 'CB/CONTACT'], from: '20261101', to: '20261130' });
  const sansType = db.getBreakdownTransactions({ by: 'terminal', key: 'SN-V2', from: '20261101', to: '20261130' });
  assert.ok(fusion.transactions.some(x => x.uuid === 'v-3') && fusion.transactions.some(x => x.uuid === 'v-1'));
  assert.deepEqual(sansType.transactions.map(x => x.uuid), ['v-3']);
  // Type inconnu ('') et liste vide : rien de plus que ce qui est demande.
  assert.equal(db.getBreakdownTransactions({ by: 'terminal', key: 'SN-V1', contracts: [], from: '20261101', to: '20261130' }).totals.count, 0);
  // Plafond : les plus recentes, le total compte tout.
  const plafond = db.getBreakdownTransactions({ by: 'terminal', key: 'SN-V1', from: '20261101', to: '20261130', limit: 1 });
  assert.deepEqual([plafond.transactions.length, plafond.totals.count, plafond.transactions[0].uuid], [1, 2, 'v-2']);

  // Decoupage par contrat a l'interieur de chaque TPE : sous-totaux = lignes
  // du groupe, somme = total.
  db.ingestIPN({ transactionList: [
    tx('v-5', { serialNumber: 'SN-V1', posAlias: 'Bar', scheme: 'American Express', inputMode: 'MAGSTRIPE', merchantContract: 'AMEX-9', amount: 400, dateTime: '20261105100000' })
  ] });
  const ventile = db.getBreakdown({ by: 'terminal', from: '20261101', to: '20261130', split: 'contract' });
  assert.equal(ventile.split, 'contract');
  const barLignes = ventile.rows.filter(r => r.key === 'SN-V1');
  assert.deepEqual(barLignes.map(r => r.contract).sort(), ['AMERICAN_EXPRESS/PISTE', 'CB/SANS_CONTACT']);
  assert.equal(barLignes.reduce((a, r) => a + r.net, 0), 1100);
  assert.equal(ventile.rows.reduce((a, r) => a + r.net, 0), ventile.totals.net);
});

test('espaces de travail : enregistrement et validation', () => {
  const ws = require('../services/workspaces');
  assert.throws(() => ws.normalizeWorkspace({ name: '', merchants: ['1'] }), /Nom requis/);
  assert.throws(() => ws.normalizeWorkspace({ name: 'Vide' }), /au moins un/);
  assert.throws(() => ws.normalizeWorkspace({ name: 'X', merchants: ["1' OR 1=1"] }), /invalide/);
  const clean = ws.normalizeWorkspace({ name: '  Bar   GINA ', merchants: [MERCHANT, MERCHANT], terminals: ['000*****279'] });
  assert.deepEqual(clean, { name: 'Bar GINA', merchants: [MERCHANT], terminals: ['000*****279'] });

  const created = db.createWorkspace(clean);
  assert.equal(db.listWorkspaces().length, 1);
  assert.equal(db.updateWorkspace(created.id, { ...clean, name: 'Bar' }).name, 'Bar');
  assert.equal(db.updateWorkspace(9999, clean), null);
  assert.ok(db.deleteWorkspace(created.id));
  assert.equal(db.listWorkspaces().length, 0);

  assert.deepEqual(ws.parseViewQuery({}), { view: null });
  assert.deepEqual(ws.parseViewQuery({ wsm: 'a1,a1', wst: '' }).view, { merchants: ['a1'], terminals: [] });
  assert.ok(ws.parseViewQuery({ wsm: 'a b' }).error);
});

test('fusions de contrats : validation et enregistrement', () => {
  const ws = require('../services/workspaces');
  assert.throws(() => ws.normalizeMerges({}), /Liste de fusions/);
  assert.throws(() => ws.normalizeMerges({ merges: [{ name: '', contracts: ['A', 'B'] }] }), /Nom/);
  assert.throws(() => ws.normalizeMerges({ merges: [{ name: 'CB', contracts: ['A'] }] }), /deux contrats/);
  assert.throws(() => ws.normalizeMerges({ merges: [{ name: 'CB', contracts: ['A', 'B,C'] }] }), /invalide/);
  assert.throws(() => ws.normalizeMerges({ merges: [
    { name: 'CB', contracts: ['A', 'B'] }, { name: 'Autre', contracts: ['B', 'C'] }] }), /deux fusions/);
  // '' = transactions sans contrat, fusionnable comme les autres.
  const clean = ws.normalizeMerges({ merges: [{ name: '  CB  ', contracts: ['1234567', ' 7654321 ', '1234567', ''] }] });
  assert.deepEqual(clean, [{ name: 'CB', contracts: ['1234567', '7654321', ''] }]);

  assert.deepEqual(db.getContractMerges(), []);
  db.setContractMerges(clean);
  assert.deepEqual(db.getContractMerges(), clean);
  db.setContractMerges([]);
  assert.deepEqual(db.getContractMerges(), []);
});

test('journal : rejets, erreurs et IPN vides ressortent comme a regarder', () => {
  db.logNotification('IPN', { uuid: 'a' }, '10.0.0.1', 200, 'inserted=1 updated=0 total=1');
  db.logNotification('IPN', { autre: 1 }, '10.0.0.1', 200, 'inserted=0 updated=0 total=0');
  db.logNotification('IPN', null, '10.0.0.2', 503, 'Rejet : cle API invalide ou absente');
  db.logNotification('ISN', { sessionNumber: 1 }, '10.0.0.1', 200, 'sessionId=1 txInserted=0 txUpdated=0');
  db.logNotification('IPN', { uuid: 'b' }, '10.0.0.1', 200, 'inserted=10 updated=0 total=10');

  const all = db.getNotifications({ limit: 50 });
  assert.equal(all.total, 5);
  assert.equal(all.issueCount, 2);
  const issues = db.getNotifications({ limit: 50, issues: true });
  assert.equal(issues.total, 2);
  assert.ok(issues.notifications.every(n => n.issue === 1));
  assert.equal(db.countNotificationIssues(), 2);

  const rejet = issues.notifications.find(n => n.http_status === 503);
  assert.equal(rejet.replayable, 0);
});

test('surveillance : erreurs recentes et derniere notification acceptee', () => {
  const errors = db.recentIngestErrors(300);
  assert.equal(errors.n, 1);
  // Le seul 503 est un refus de cle : compte a part, pas d'exemple generique.
  assert.equal(errors.rejected, 1);
  assert.equal(errors.sample, null);
  db.logNotification('ISN', null, '10.0.0.1', 500, 'Erreur SQL');
  const both = db.recentIngestErrors(300);
  assert.deepEqual([both.n, both.rejected, both.sample], [2, 1, 'Erreur SQL']);
  const last = db.lastAcceptedNotificationMillis();
  assert.ok(Math.abs(Date.now() - last) < 5 * 60 * 1000, 'derniere notification recente');
  assert.equal(db.sqliteUtcToMillis('2026-12-04 09:15:00'), Date.UTC(2026, 11, 4, 9, 15, 0));
  assert.equal(db.ping(), true);
});
