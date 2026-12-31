// Parametres personnels : "Mon rapport quotidien" de l'app Nepting TPE.
(function () {
	'use strict';

	// Marques et modes proposes dans l'editeur de fusions (valeurs telles que
	// le backoffice les ecrit, cle PAYMENT_TYPE). Une valeur deja enregistree
	// hors de cette liste reste affichee et cochee.
	const SCHEMES = ['CB', 'VISA', 'MASTERCARD', 'MAESTRO', 'AMEX', 'AMERICAN_EXPRESS'];
	const MODES = { CONTACT: 'contact', SANS_CONTACT: 'sans contact', PISTE: 'piste', SAISIE: 'saisie manuelle', CHEQUE: 'chèque' };

	function el(tag, attrs, text) {
		const node = document.createElement(tag);
		Object.entries(attrs || {}).forEach(([k, v]) => node.setAttribute(k, v));
		if (text !== undefined) node.textContent = text;
		return node;
	}

	function init() {
		const root = document.getElementById('nepting-personal');
		if (!root) return;
		const token = document.head.dataset.requesttoken;
		const $ = id => document.getElementById(id);
		const receives = $('nepting-my-receives');
		const email = $('nepting-my-email');
		const pdf = $('nepting-my-pdf');
		const csv = $('nepting-my-csv');
		const custom = $('nepting-my-custom');
		const tSend = $('nepting-my-send');
		const allStart = $('nepting-my-all-start');
		const allEnd = $('nepting-my-all-end');
		const mBody = $('nepting-my-merchants');
		const mergesBox = $('nepting-my-merges');
		const msg = $('nepting-my-msg');
		let profileEmail = '';
		let defaultWindow = { start: '06:30', end: '06:30', send: '06:30' };
		let merchantWindows = [];
		let defaultMerges = [];
		// Fusions : envoyees seulement si l'utilisateur y a touche ; "reset"
		// les rend aux regles par defaut (preference effacee).
		let mergesDirty = false;
		let mergesReset = false;

		function say(text, kind) {
			msg.textContent = text;
			msg.className = 'nepting-msg' + (kind ? ' nepting-msg--' + kind : '');
		}

		async function call(url, options) {
			const res = await fetch(url, Object.assign({ headers: {
				Accept: 'application/json', 'Content-Type': 'application/json', requesttoken: token
			} }, options || {}));
			let data = {};
			try { data = await res.json(); } catch (e) { /* corps vide */ }
			if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
			return data;
		}

		// --- Tranches par etablissement et heure d'envoi ---
		// Une tranche par etablissement, un seul envoi par jour, apres la fin
		// de toutes. Avant, une seule tranche pour tous les etablissements.

		const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
		const minutes = t => +t.slice(0, 2) * 60 + +t.slice(3);

		// Meme regle que ReportBuilder::sendAllowed : envoi dans [fin, debut).
		function windowError(start, end, send) {
			if (![start, end, send].every(t => TIME_RE.test(t))) return 'Heures à compléter (HH:MM).';
			const s = minutes(start), e = minutes(end), x = minutes(send);
			if (s === e) return '';
			return ((x - e + 1440) % 1440) < ((s - e + 1440) % 1440) ? ''
				: 'L\'envoi (' + send + ') tombe pendant la tranche ' + start + '–' + end + '.';
		}

		// Periode rapportee par l'envoi de "send", en clair.
		function periodText(start, end, send) {
			if (start === end) return '24 h terminées à ' + end;
			if (start < end) return (send < end ? 'la veille' : 'le jour même') + ', de ' + start + ' à ' + end;
			return 'de la veille ' + start + ' au jour même ' + end;
		}

		function rows() {
			return [...mBody.querySelectorAll('tr[data-merchant]')];
		}

		// Met a jour chaque ligne et le resume ; renvoie la premiere erreur.
		function updateWindows() {
			const on = custom.checked;
			[tSend, allStart, allEnd, $('nepting-my-all-apply')].forEach(i => { i.disabled = !on; });
			const send = tSend.value;
			let first = '';
			rows().forEach(tr => {
				const [ts, te] = tr.querySelectorAll('input[type="time"]');
				ts.disabled = te.disabled = !on;
				const err = windowError(ts.value, te.value, send);
				const cell = tr.querySelector('.nepting-my-period');
				cell.textContent = err || periodText(ts.value, te.value, send);
				cell.className = 'nepting-my-period' + (err ? ' nepting-msg--error' : '');
				if (err && !first) first = tr.dataset.label + ' : ' + err;
			});
			const hint = $('nepting-my-window');
			hint.textContent = first || ('Chaque jour à ' + send + ' : un seul envoi, avec la dernière tranche terminée de chaque '
				+ 'établissement' + (on ? '.' : ' (réglages de l\'administrateur).'));
			hint.className = 'nepting-my-window' + (first ? ' nepting-msg--error' : '');
			return first;
		}

		// Toujours textContent : les libelles viennent des regles d'acces.
		function renderMerchants(list) {
			mBody.textContent = '';
			if (!list.length) {
				mBody.appendChild(el('tr')).appendChild(el('td', { colspan: '4', class: 'nepting-empty' }, 'Aucun établissement.'));
				return;
			}
			list.forEach(m => {
				const tr = el('tr', { 'data-merchant': m.id, 'data-label': m.label });
				const name = el('td', {}, m.label);
				if (m.label !== m.id) name.appendChild(el('span', { class: 'nepting-my-note' }, ' ' + m.id));
				tr.appendChild(name);
				[['start', 'Début'], ['end', 'Fin']].forEach(([k, what]) => {
					const i = el('input', { type: 'time', step: '60', 'aria-label': what + ' de la tranche de ' + m.label });
					i.value = m[k];
					i.addEventListener('input', updateWindows);
					tr.appendChild(el('td')).appendChild(i);
				});
				tr.appendChild(el('td', { class: 'nepting-my-period' }));
				mBody.appendChild(tr);
			});
		}

		function setDefaults() {
			tSend.value = defaultWindow.send;
			rows().forEach(tr => {
				const [ts, te] = tr.querySelectorAll('input[type="time"]');
				ts.value = defaultWindow.start;
				te.value = defaultWindow.end;
			});
		}

		tSend.addEventListener('input', updateWindows);
		custom.addEventListener('change', () => {
			// Decoche : retour aux tranches et a l'heure de l'administrateur.
			if (!custom.checked) setDefaults();
			updateWindows();
		});
		$('nepting-my-all-apply').addEventListener('click', () => {
			if (!TIME_RE.test(allStart.value) || !TIME_RE.test(allEnd.value)) {
				say('Tranche commune : heures à compléter (HH:MM).', 'error');
				return;
			}
			rows().forEach(tr => {
				const [ts, te] = tr.querySelectorAll('input[type="time"]');
				ts.value = allStart.value;
				te.value = allEnd.value;
			});
			updateWindows();
		});

		function collectWindows() {
			return Object.fromEntries(rows().map(tr => {
				const [ts, te] = tr.querySelectorAll('input[type="time"]');
				return [tr.dataset.merchant, { start: ts.value, end: te.value }];
			}));
		}

		// --- Fusions de contrats ---

		function schemeLabel(s) {
			return s === 'AMERICAN_EXPRESS' ? 'American Express' : s === 'AMEX' ? 'Amex' : s;
		}

		function checks(cls, values, chosen, label) {
			const line = el('div', { class: 'nepting-merge-line' });
			line.appendChild(el('span', {}, cls === 'scheme' ? 'Marques' : 'Modes'));
			const all = values.concat(chosen.filter(v => !values.includes(v)));
			all.forEach(v => {
				const lab = el('label', { class: 'nepting-check' });
				const c = el('input', { type: 'checkbox', class: 'nepting-merge-' + cls, 'data-value': v });
				c.checked = chosen.includes(v);
				c.addEventListener('change', touched);
				lab.appendChild(c);
				lab.appendChild(document.createTextNode(' ' + label(v)));
				line.appendChild(lab);
			});
			return line;
		}

		function mergeRow(m) {
			const box = el('div', { class: 'nepting-merge' });
			const head = el('div', { class: 'nepting-merge-head' });
			const name = el('input', { type: 'text', class: 'nepting-merge-name', maxlength: '60',
				placeholder: 'Nom de la fusion', 'aria-label': 'Nom de la fusion' });
			name.value = m.name || '';
			name.addEventListener('input', touched);
			const del = el('button', { type: 'button', class: 'button' }, 'Supprimer');
			del.addEventListener('click', () => { box.remove(); touched(); });
			head.appendChild(name);
			head.appendChild(del);
			box.appendChild(head);
			box.appendChild(checks('scheme', SCHEMES, m.schemes || [], schemeLabel));
			box.appendChild(checks('mode', Object.keys(MODES), m.modes || [], v => MODES[v] || v));
			return box;
		}

		function renderMerges(list, isDefault) {
			mergesBox.textContent = '';
			list.forEach(m => mergesBox.appendChild(mergeRow(m)));
			$('nepting-my-merges-state').textContent = isDefault ? 'Fusions par défaut.' : 'Vos fusions.';
		}

		function touched() {
			mergesDirty = true;
			mergesReset = false;
			$('nepting-my-merges-state').textContent = 'Modifiées, à enregistrer.';
		}

		function collectMerges() {
			return [...mergesBox.querySelectorAll('.nepting-merge')].map(b => ({
				name: b.querySelector('.nepting-merge-name').value.trim(),
				schemes: [...b.querySelectorAll('.nepting-merge-scheme:checked')].map(c => c.dataset.value),
				modes: [...b.querySelectorAll('.nepting-merge-mode:checked')].map(c => c.dataset.value),
			}));
		}

		function mergesError(list) {
			for (const m of list) {
				if (!m.name) return 'Fusions : chaque fusion doit avoir un nom.';
				if (!m.schemes.length) return 'Fusion « ' + m.name + ' » : cochez au moins une marque.';
				if (!m.modes.length) return 'Fusion « ' + m.name + ' » : cochez au moins un mode.';
			}
			return '';
		}

		$('nepting-my-merge-add').addEventListener('click', () => {
			mergesBox.appendChild(mergeRow({ name: '', schemes: [], modes: ['CONTACT', 'SANS_CONTACT'] }));
			touched();
		});
		$('nepting-my-merge-reset').addEventListener('click', () => {
			renderMerges(defaultMerges, true);
			mergesDirty = true;
			mergesReset = true;
			$('nepting-my-merges-state').textContent = 'Fusions par défaut, à enregistrer.';
		});

		// --- Etat et enregistrement ---

		// Toujours textContent / value : rien n'est interprete comme HTML.
		// Contenu : tous les etablissements ou une selection de profils
		// (espaces de travail) et d'enseignes, eventuellement en sections.
		function checkList(box, items, chosen, empty) {
			box.textContent = '';
			if (!items.length) {
				box.appendChild(el('p', { class: 'nepting-my-note' }, empty));
				return;
			}
			items.forEach(it => {
				const label = el('label', { class: 'nepting-check' });
				const c = el('input', { type: 'checkbox', value: it.id });
				c.checked = chosen.includes(it.id);
				label.appendChild(c);
				label.appendChild(document.createTextNode(' ' + it.label));
				if (it.note) label.appendChild(el('span', { class: 'nepting-my-note' }, ' ' + it.note));
				box.appendChild(label);
			});
		}
		const picked = box => Array.from(box.querySelectorAll('input:checked')).map(c => c.value);
		function updateContent() {
			const sel = $('nepting-my-content-select').checked;
			$('nepting-my-select').hidden = !sel;
		}
		function renderContent(st) {
			const raw = st.content && typeof st.content === 'object' ? st.content : {};
			const c = { mode: raw.mode, byProfile: raw.byProfile,
				profiles: Array.isArray(raw.profiles) ? raw.profiles : [], merchants: Array.isArray(raw.merchants) ? raw.merchants : [] };
			$('nepting-my-content-' + (c.mode === 'select' ? 'select' : 'all')).checked = true;
			const plural = (n, w) => n + ' ' + w + (n > 1 ? 's' : '');
			checkList($('nepting-my-profiles'), (st.profiles || []).map(p => ({ id: p.id, label: p.name,
				note: '(' + plural(p.merchants, 'établissement') + (p.terminals ? ', ' + p.terminals + ' TPE' : '') + ')' })),
			c.profiles, 'Aucun profil : créez-en dans l\'app (sélecteur de profil).');
			checkList($('nepting-my-brands'), (st.merchantWindows || []).map(m => ({ id: m.id, label: m.label })),
				c.merchants, 'Aucun établissement.');
			$('nepting-my-by-profile').checked = !!c.byProfile;
			updateContent();
		}
		['nepting-my-content-all', 'nepting-my-content-select'].forEach(id => $(id).addEventListener('change', updateContent));

		function show(st) {
			profileEmail = st.profileEmail || '';
			receives.checked = !!st.receives;
			email.value = st.email || '';
			email.placeholder = profileEmail ? profileEmail + ' (profil)' : 'Aucune adresse dans votre profil';
			pdf.checked = st.pdf !== false;
			csv.checked = st.csv !== false;
			$('nepting-my-scope').textContent = st.merchants === null
				? 'Accès : tous les établissements (administrateur).'
				: 'Accès : ' + st.merchants + ' établissement' + (st.merchants > 1 ? 's' : '') + '.';
			defaultWindow = st.defaultWindow || defaultWindow;
			defaultMerges = st.defaultMerges || [];
			merchantWindows = st.merchantWindows || [];
			custom.checked = !!st.custom;
			renderMerchants(merchantWindows);
			renderContent(st);
			tSend.value = st.send || defaultWindow.send;
			if (!allStart.value) { allStart.value = defaultWindow.start; allEnd.value = defaultWindow.end; }
			updateWindows();
		}

		// Saisir une adresse coche la case : c'est l'intention la plus probable.
		email.addEventListener('input', () => { if (email.value.trim()) receives.checked = true; });

		$('nepting-my-save').addEventListener('click', async () => {
			const werr = custom.checked ? updateWindows() : '';
			if (werr) { say(werr, 'error'); return; }
			const value = email.value.trim();
			if (value && !email.checkValidity()) { say('Adresse e-mail invalide', 'error'); return; }
			if (receives.checked && !value && !profileEmail) {
				say('Saisissez une adresse : votre profil Nextcloud n\'en a pas', 'error');
				return;
			}
			const select = $('nepting-my-content-select').checked;
			const profiles = picked($('nepting-my-profiles'));
			const selected = picked($('nepting-my-brands'));
			if (select && !profiles.length && !selected.length) {
				say('Cochez au moins un profil ou un établissement', 'error');
				return;
			}
			const merges = collectMerges();
			if (mergesDirty && !mergesReset) {
				const merr = mergesError(merges);
				if (merr) { say(merr, 'error'); return; }
			}
			say('Enregistrement…');
			try {
				// Fusions d'abord : refusees (chevauchement), rien d'autre ne change.
				if (mergesDirty) {
					const saved = await call(root.dataset.mergesUrl, { method: 'PUT',
						body: JSON.stringify(mergesReset ? { reset: true } : { merges }) });
					renderMerges(saved.merges || defaultMerges, saved.merges === null);
					mergesDirty = false;
					mergesReset = false;
				}
				show(await call(root.dataset.stateUrl, { method: 'PUT', body: JSON.stringify({
					receives: receives.checked, email: value, pdf: pdf.checked, csv: csv.checked,
					custom: custom.checked, send: tSend.value, windows: custom.checked ? collectWindows() : {},
					content: select ? 'select' : 'all', profiles, selected,
					byProfile: $('nepting-my-by-profile').checked }) }));
				say(receives.checked ? 'Enregistré : vous recevrez le rapport.' : 'Enregistré : vous ne recevrez plus le rapport.', 'ok');
			} catch (e) {
				say(e.message, 'error');
			}
		});

		$('nepting-my-test').addEventListener('click', async () => {
			say('Envoi…');
			try {
				const data = await call(root.dataset.testUrl, { method: 'POST', body: '{}' });
				say('Aperçu envoyé à ' + data.sent + ', avec vos réglages enregistrés.', 'ok');
			} catch (e) {
				say(e.message, 'error');
			}
		});

		Promise.all([call(root.dataset.stateUrl), call(root.dataset.mergesUrl)]).then(([st, mg]) => {
			show(st);
			renderMerges(mg.merges || defaultMerges, mg.merges === null);
		}).catch(e => say('Indisponible : ' + e.message, 'error'));
	}

	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
	else init();
})();
