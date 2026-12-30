// Reglages d'administration de l'app Nepting TPE.
(function () {
	'use strict';

	function el(tag, attrs, text) {
		const node = document.createElement(tag);
		Object.entries(attrs || {}).forEach(([k, v]) => node.setAttribute(k, v));
		if (text !== undefined) node.textContent = text;
		return node;
	}

	function init() {
		const root = document.getElementById('nepting-admin');
		if (!root) return;
		const body = document.getElementById('nepting-rules-body');
		const msg = document.getElementById('nepting-msg');
		const token = document.head.dataset.requesttoken;

		function say(text, kind) {
			msg.textContent = text;
			msg.className = 'nepting-msg' + (kind ? ' nepting-msg--' + kind : '');
		}

		// Toujours par textContent / setAttribute : libelles et identifiants
		// viennent du backoffice et des saisies.
		// Selecteur d'utilisateurs : recherche par nom (avec LDAP l'identifiant
		// Nextcloud est un UUID illisible), une pastille par personne choisie,
		// l'identifiant reste dans data-uid.
		let userNames = {};
		function userPicker(uids, label) {
			const box = el('div', { class: 'nepting-users' });
			const chips = el('div', { class: 'nepting-chips' });
			const wrap = el('div', { class: 'nepting-search' });
			const input = el('input', { type: 'text', autocomplete: 'off',
				placeholder: 'Rechercher un utilisateur…', 'aria-label': 'Ajouter un utilisateur pour ' + label });
			const list = el('ul', { class: 'nepting-suggest', role: 'listbox', hidden: '' });
			function addChip(uid, name) {
				if (chips.querySelector('[data-uid="' + CSS.escape(uid) + '"]')) return;
				const chip = el('span', { class: 'nepting-chip', 'data-uid': uid, title: uid }, name || uid);
				const x = el('button', { type: 'button', class: 'nepting-chip-x', 'aria-label': 'Retirer ' + (name || uid) }, '×');
				x.addEventListener('click', () => chip.remove());
				chip.appendChild(x);
				chips.appendChild(chip);
			}
			uids.forEach(uid => addChip(uid, userNames[uid]));
			let timer = null;
			let seq = 0;
			input.addEventListener('input', () => {
				clearTimeout(timer);
				const q = input.value.trim();
				if (q.length < 2) { list.hidden = true; return; }
				timer = setTimeout(async () => {
					const mine = ++seq;
					let found = [];
					try {
						found = (await call(root.dataset.usersUrl + '?search=' + encodeURIComponent(q))).users || [];
					} catch (e) { found = []; }
					if (mine !== seq) return;
					list.textContent = '';
					if (!found.length) {
						list.appendChild(el('li', { class: 'nepting-suggest-empty' }, 'Aucun utilisateur trouvé'));
					}
					found.forEach(u => {
						const li = el('li', { role: 'option', tabindex: '-1' }, u.name || u.id);
						if (u.name && u.name !== u.id) li.appendChild(el('span', { class: 'nepting-id' }, ' ' + u.id));
						const pick = () => {
							userNames[u.id] = u.name || u.id;
							addChip(u.id, u.name);
							input.value = '';
							list.hidden = true;
							input.focus();
						};
						li.addEventListener('mousedown', (e) => { e.preventDefault(); pick(); });
						li.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(); });
						list.appendChild(li);
					});
					list.hidden = false;
				}, 250);
			});
			input.addEventListener('keydown', (e) => {
				if (e.key === 'ArrowDown' && !list.hidden) {
					const first = list.querySelector('li[role="option"]');
					if (first) { e.preventDefault(); first.focus(); }
				}
				if (e.key === 'Escape') list.hidden = true;
			});
			list.addEventListener('keydown', (e) => {
				const li = e.target.closest('li');
				if (!li) return;
				if (e.key === 'ArrowDown' && li.nextElementSibling) { e.preventDefault(); li.nextElementSibling.focus(); }
				if (e.key === 'ArrowUp') { e.preventDefault(); (li.previousElementSibling || input).focus(); }
				if (e.key === 'Escape') { list.hidden = true; input.focus(); }
			});
			input.addEventListener('blur', () => setTimeout(() => {
				if (!list.contains(document.activeElement)) list.hidden = true;
			}, 150));
			wrap.appendChild(input);
			wrap.appendChild(list);
			box.appendChild(chips);
			box.appendChild(wrap);
			return box;
		}

		function render(merchants, rules) {
			body.textContent = '';
			if (!merchants.length) {
				const td = el('td', { colspan: '4', class: 'nepting-empty' },
					'Aucun commerçant déclaré dans le backoffice (page Configuration).');
				body.appendChild(el('tr')).appendChild(td);
				return;
			}
			const byId = new Map(rules.map(r => [r.merchant, r]));
			merchants.forEach(m => {
				const rule = byId.get(m.merchant_id) || {};
				const tr = el('tr', { 'data-merchant': m.merchant_id, 'data-label': m.label || '' });
				tr.appendChild(el('td', {}, m.label || '—'));
				tr.appendChild(el('td', { class: 'nepting-id' }, m.merchant_id));
				const g = el('input', { type: 'text', list: 'nepting-groups', class: 'nepting-groups',
					placeholder: 'ex. Comptabilite', 'aria-label': 'Groupes pour ' + (m.label || m.merchant_id) });
				g.value = (rule.groups || []).join(', ');
				const u = userPicker(rule.users || [], m.label || m.merchant_id);
				tr.appendChild(el('td')).appendChild(g);
				tr.appendChild(el('td')).appendChild(u);
				body.appendChild(tr);
			});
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

		// Rapport quotidien : interrupteur, tranche horaire commune a tous les
		// commercants avec son heure d'envoi, et tableau des utilisateurs qui
		// ont acces (case Recevoir + adresse). Avant, les destinataires se
		// cherchaient un par un et l'adresse etait forcement celle du profil.
		const reportOn = document.getElementById('nepting-report-on');
		const reportBody = document.getElementById('nepting-report-body');
		const reportWarn = document.getElementById('nepting-report-warn');
		const tStart = document.getElementById('nepting-report-start');
		const tEnd = document.getElementById('nepting-report-end');
		const tSend = document.getElementById('nepting-report-send');
		const windowHint = document.getElementById('nepting-window-hint');
		let lastDate = '';
		const minutes = t => /^\d{2}:\d{2}$/.test(t) ? (+t.slice(0, 2)) * 60 + (+t.slice(3, 5)) : null;
		// Meme regle que ReportBuilder::sendAllowed : envoi dans [fin, debut)
		// (circulaire), toute heure pour une tranche de 24 h.
		function windowError() {
			const [s, e, x] = [minutes(tStart.value), minutes(tEnd.value), minutes(tSend.value)];
			if (s === null || e === null || x === null) return 'Renseignez les trois heures.';
			if (s !== e && ((x - e + 1440) % 1440) >= ((s - e + 1440) % 1440)) {
				return 'L\'envoi doit avoir lieu après la fin de la tranche (' + tEnd.value +
					') et avant son début (' + tStart.value + ').';
			}
			return '';
		}
		function updateWindowHint() {
			const err = windowError();
			windowHint.className = 'nepting-window-hint' + (err ? ' nepting-msg--error' : '');
			if (err) { windowHint.textContent = err; return; }
			const [s, e, x] = [minutes(tStart.value), minutes(tEnd.value), minutes(tSend.value)];
			let what;
			if (s === e) what = 'des 24 h terminées à ' + tEnd.value;
			else if (s < e) what = (x >= e ? 'de la journée' : 'de la veille') + ', de ' + tStart.value + ' à ' + tEnd.value;
			else what = 'de la veille ' + tStart.value + ' au jour même ' + tEnd.value;
			windowHint.textContent = 'Chaque jour à ' + tSend.value + ' : rapport ' + what + '.';
		}
		[tStart, tEnd, tSend].forEach(i => i.addEventListener('input', updateWindowHint));

		function updateWarn() {
			reportWarn.textContent = '';
			reportBody.querySelectorAll('tr[data-uid]').forEach(tr => {
				if (!tr.querySelector('.nepting-receive').checked) return;
				const typed = tr.querySelector('.nepting-email').value.trim();
				const why = !typed && !tr.dataset.profileEmail ? 'aucune adresse (ni saisie, ni dans son profil)'
					: (tr.dataset.merchants === '0' ? 'aucun commerçant attribué' : '');
				if (why) reportWarn.appendChild(el('li', {}, tr.dataset.name + ' ne recevra rien : ' + why + '.'));
			});
			if (lastDate) {
				reportWarn.appendChild(el('li', { class: 'nepting-report-last' }, 'Dernier envoi : ' +
					lastDate.split('-').reverse().join('/') + '.'));
			}
		}

		function renderReport(report) {
			report = report || { enabled: false, users: [], window: {} };
			reportOn.checked = !!report.enabled;
			const w = report.window || {};
			tStart.value = w.start || '06:30';
			tEnd.value = w.end || '06:30';
			tSend.value = w.send || '06:30';
			updateWindowHint();
			lastDate = report.lastDate || '';
			reportBody.textContent = '';
			const users = report.users || [];
			if (!users.length) {
				reportBody.appendChild(el('tr')).appendChild(el('td', { colspan: '6', class: 'nepting-empty' },
					'Aucun utilisateur n\'a accès à l\'app (attribuez des groupes ci-dessus).'));
			}
			users.forEach(u => {
				const tr = el('tr', { 'data-uid': u.id, 'data-name': u.name || u.id,
					'data-profile-email': u.profileEmail || '',
					'data-merchants': u.merchants === null ? 'all' : String(u.merchants) });
				const box = el('input', { type: 'checkbox', class: 'nepting-receive',
					'aria-label': 'Envoyer le rapport à ' + (u.name || u.id) });
				box.checked = !!u.receives;
				tr.appendChild(el('td', { class: 'nepting-center' })).appendChild(box);
				const who = el('td', {}, u.name || u.id);
				if (u.name && u.name !== u.id) who.appendChild(el('span', { class: 'nepting-id' }, ' ' + u.id));
				tr.appendChild(who);
				const scope = tr.appendChild(el('td', {}, u.merchants === null ? 'Tous (administrateur)'
					: u.merchants + ' commerçant' + (u.merchants > 1 ? 's' : '')));
				// Tranche choisie par l'utilisateur dans ses parametres personnels.
				if (u.window) {
					scope.appendChild(el('br'));
					scope.appendChild(el('span', { class: 'nepting-id' }, 'Sa tranche : ' + u.window.start + '–'
						+ u.window.end + ', envoi ' + u.window.send));
				}
				const mail = el('input', { type: 'email', class: 'nepting-email', maxlength: '254',
					placeholder: u.profileEmail || 'Adresse à saisir', 'aria-label': 'Adresse de réception pour ' + (u.name || u.id) });
				mail.value = u.email || '';
				tr.appendChild(el('td')).appendChild(mail);
				// Pieces jointes au choix, les deux par defaut.
				[['pdf', 'PDF'], ['csv', 'Excel']].forEach(([k, label]) => {
					const c = el('input', { type: 'checkbox', class: 'nepting-attach-' + k,
						'aria-label': 'Pièce jointe ' + label + ' pour ' + (u.name || u.id) });
					c.checked = u[k] !== false;
					tr.appendChild(el('td', { class: 'nepting-center' })).appendChild(c);
				});
				// Saisir une adresse coche la case : c'est l'intention la plus probable.
				mail.addEventListener('input', () => { if (mail.value.trim()) box.checked = true; updateWarn(); });
				box.addEventListener('change', updateWarn);
				reportBody.appendChild(tr);
			});
			updateWarn();
		}

		document.getElementById('nepting-report-test').addEventListener('click', async () => {
			const out = document.getElementById('nepting-report-msg');
			out.className = 'nepting-msg';
			out.textContent = 'Envoi…';
			try {
				const data = await call(root.dataset.reportTestUrl, { method: 'POST', body: '{}' });
				out.textContent = 'Aperçu envoyé à ' + data.sent + '.';
				out.className = 'nepting-msg nepting-msg--ok';
			} catch (e) {
				out.textContent = e.message;
				out.className = 'nepting-msg nepting-msg--error';
			}
		});

		const reportRows = () => [...reportBody.querySelectorAll('tr[data-uid]')];

		async function load() {
			try {
				const data = await call(root.dataset.merchantsUrl);
				userNames = data.userNames || {};
				render(data.merchants, data.rules);
				renderReport(data.report);
			} catch (e) {
				body.textContent = '';
				body.appendChild(el('tr')).appendChild(el('td', { colspan: '4', class: 'nepting-empty' },
					'Commerçants indisponibles : ' + e.message));
				reportBody.textContent = '';
				reportBody.appendChild(el('tr')).appendChild(el('td', { colspan: '6', class: 'nepting-empty' },
					'Indisponible : ' + e.message));
			}
		}

		document.getElementById('nepting-save').addEventListener('click', async () => {
			const split = v => v.split(',').map(x => x.trim()).filter(Boolean);
			const rules = [...body.querySelectorAll('tr[data-merchant]')].map(tr => ({
				merchant: tr.dataset.merchant,
				label: tr.dataset.label,
				groups: split(tr.querySelector('.nepting-groups').value),
				users: [...tr.querySelectorAll('.nepting-chip')].map(c => c.dataset.uid)
			}));
			const werr = windowError();
			if (werr) { say('Rapport : ' + werr, 'error'); return; }
			const badMail = reportRows().find(tr => !tr.querySelector('.nepting-email').checkValidity());
			if (badMail) { say('Rapport : adresse e-mail invalide pour ' + badMail.dataset.name, 'error'); return; }
			say('Enregistrement…');
			try {
				const data = await call(root.dataset.saveUrl, { method: 'POST', body: JSON.stringify({
					backofficeUrl: document.getElementById('nepting-url').value,
					apiKey: document.getElementById('nepting-key').value,
					rules,
					reportEnabled: reportOn.checked,
					reportRecipients: reportRows().filter(tr => tr.querySelector('.nepting-receive').checked)
						.map(tr => tr.dataset.uid),
					reportEmails: Object.fromEntries(reportRows()
						.map(tr => [tr.dataset.uid, tr.querySelector('.nepting-email').value.trim()])
						.filter(([, v]) => v)),
					reportAttachments: Object.fromEntries(reportRows().map(tr => [tr.dataset.uid, {
						pdf: tr.querySelector('.nepting-attach-pdf').checked,
						csv: tr.querySelector('.nepting-attach-csv').checked }])),
					reportStart: tStart.value,
					reportEnd: tEnd.value,
					reportSend: tSend.value
				}) });
				document.getElementById('nepting-key').value = '';
				userNames = Object.assign(userNames, data.userNames || {});
				render(data.merchants, data.rules);
				renderReport(data.report);
				const unknown = [...data.unknown.groups.map(g => 'groupe ' + g), ...data.unknown.users.map(u => 'utilisateur ' + u)];
				if (unknown.length) say('Enregistré, mais introuvable(s) dans Nextcloud : ' + unknown.join(', '), 'error');
				else say('Enregistré. Connexion au backoffice vérifiée.', 'ok');
			} catch (e) {
				say(e.message, 'error');
			}
		});

		if (root.dataset.merchantsUrl) load();
	}

	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
	else init();
})();
