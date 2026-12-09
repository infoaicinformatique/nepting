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
				const u = el('input', { type: 'text', class: 'nepting-users',
					placeholder: 'ex. jdupont', 'aria-label': 'Utilisateurs pour ' + (m.label || m.merchant_id) });
				u.value = (rule.users || []).join(', ');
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

		async function load() {
			try {
				const data = await call(root.dataset.merchantsUrl);
				render(data.merchants, data.rules);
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
				users: split(tr.querySelector('.nepting-users').value)
			}));
			say('Enregistrement…');
			try {
				const data = await call(root.dataset.saveUrl, { method: 'POST', body: JSON.stringify({
					backofficeUrl: document.getElementById('nepting-url').value,
					apiKey: document.getElementById('nepting-key').value,
					rules
				}) });
				document.getElementById('nepting-key').value = '';
				render(data.merchants, data.rules);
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
