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
		const tStart = $('nepting-my-start');
		const tEnd = $('nepting-my-end');
		const tSend = $('nepting-my-send');
		const mergesBox = $('nepting-my-merges');
		const msg = $('nepting-my-msg');
		let profileEmail = '';
		let defaultWindow = { start: '06:30', end: '06:30', send: '06:30' };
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

		// --- Tranche horaire ---

		// Meme libelle que la page d'administration (updateWindowHint).
		function windowText(w) {
			const s = w.start, e = w.end, x = w.send;
			if (s === e) return 'Chaque jour à ' + x + ' : rapport des 24 h terminées à ' + e + '.';
			if (s < e) return 'Chaque jour à ' + x + ' : rapport ' + (x < e ? 'de la veille' : 'de la journée')
				+ ', de ' + s + ' à ' + e + '.';
			return 'Chaque jour à ' + x + ' : rapport de la veille ' + s + ' au jour même ' + e + '.';
		}

		// Meme regle que ReportBuilder::sendAllowed : envoi dans [fin, debut).
		function windowError(w) {
			const re = /^([01]\d|2[0-3]):[0-5]\d$/;
			if (![w.start, w.end, w.send].every(t => re.test(t))) return 'Heures à compléter (HH:MM).';
			const m = t => +t.slice(0, 2) * 60 + +t.slice(3);
			const s = m(w.start), e = m(w.end), x = m(w.send);
			if (s === e) return '';
			return ((x - e + 1440) % 1440) < ((s - e + 1440) % 1440) ? ''
				: 'L\'envoi doit avoir lieu après la fin de la tranche (' + w.end + ') et avant son début (' + w.start + ').';
		}

		function currentWindow() {
			return custom.checked ? { start: tStart.value, end: tEnd.value, send: tSend.value } : defaultWindow;
		}

		function updateWindow() {
			[tStart, tEnd, tSend].forEach(i => { i.disabled = !custom.checked; });
			const w = currentWindow();
			const err = custom.checked ? windowError(w) : '';
			const hint = $('nepting-my-window');
			hint.textContent = err || (windowText(w) + (custom.checked ? '' : ' (tranche de l\'administrateur)'));
			hint.className = 'nepting-my-window' + (err ? ' nepting-msg--error' : '');
			return err;
		}

		function setWindowFields(w) {
			tStart.value = w.start;
			tEnd.value = w.end;
			tSend.value = w.send;
		}

		[tStart, tEnd, tSend].forEach(i => i.addEventListener('input', updateWindow));
		custom.addEventListener('change', () => {
			// Decoche : les champs reprennent la tranche de l'administrateur.
			if (!custom.checked) setWindowFields(defaultWindow);
			updateWindow();
		});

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
			$('nepting-my-off').hidden = !!st.enabled;
			defaultWindow = st.defaultWindow || st.window;
			defaultMerges = st.defaultMerges || [];
			custom.checked = !!st.custom;
			setWindowFields(st.window);
			updateWindow();
		}

		// Saisir une adresse coche la case : c'est l'intention la plus probable.
		email.addEventListener('input', () => { if (email.value.trim()) receives.checked = true; });

		$('nepting-my-save').addEventListener('click', async () => {
			const werr = updateWindow();
			if (werr) { say(werr, 'error'); return; }
			const value = email.value.trim();
			if (value && !email.checkValidity()) { say('Adresse e-mail invalide', 'error'); return; }
			if (receives.checked && !value && !profileEmail) {
				say('Saisissez une adresse : votre profil Nextcloud n\'en a pas', 'error');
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
					custom: custom.checked, start: tStart.value, end: tEnd.value, send: tSend.value }) }));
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
