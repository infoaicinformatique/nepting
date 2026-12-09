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

		// Rapport quotidien : interrupteur, destinataires (meme selecteur que
		// les regles), et avertissement pour qui ne recevra rien (pas d'e-mail
		// dans son profil, aucun commercant attribue).
		const reportOn = document.getElementById('nepting-report-on');
		const reportBox = document.getElementById('nepting-report-users');
		const reportWarn = document.getElementById('nepting-report-warn');
		function renderReport(report) {
			report = report || { enabled: false, recipients: [] };
			reportOn.checked = !!report.enabled;
			report.recipients.forEach(r => { userNames[r.id] = r.name; });
			reportBox.textContent = '';
			reportBox.appendChild(userPicker(report.recipients.map(r => r.id), 'le rapport quotidien'));
			reportWarn.textContent = '';
			report.recipients.forEach(r => {
				const why = !r.email ? 'pas d\'adresse e-mail dans son profil'
					: (r.merchants === 0 ? 'aucun commerçant attribué' : '');
				if (why) reportWarn.appendChild(el('li', {}, r.name + ' ne recevra rien : ' + why + '.'));
			});
			if (report.lastDate) {
				reportWarn.appendChild(el('li', { class: 'nepting-report-last' }, 'Dernier envoi : ' +
					report.lastDate.split('-').reverse().join('/') + '.'));
			}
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
			say('Enregistrement…');
			try {
				const data = await call(root.dataset.saveUrl, { method: 'POST', body: JSON.stringify({
					backofficeUrl: document.getElementById('nepting-url').value,
					apiKey: document.getElementById('nepting-key').value,
					rules,
					reportEnabled: reportOn.checked,
					reportRecipients: [...reportBox.querySelectorAll('.nepting-chip')].map(c => c.dataset.uid)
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
