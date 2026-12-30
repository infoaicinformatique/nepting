// Parametres personnels : "Mon rapport quotidien" de l'app Nepting TPE.
(function () {
	'use strict';

	function init() {
		const root = document.getElementById('nepting-personal');
		if (!root) return;
		const token = document.head.dataset.requesttoken;
		const $ = id => document.getElementById(id);
		const receives = $('nepting-my-receives');
		const email = $('nepting-my-email');
		const pdf = $('nepting-my-pdf');
		const csv = $('nepting-my-csv');
		const msg = $('nepting-my-msg');
		let profileEmail = '';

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

		// Meme libelle que la page d'administration (updateWindowHint).
		function windowText(w) {
			const s = w.start, e = w.end, x = w.send;
			if (s === e) return 'Chaque jour à ' + x + ' : rapport des 24 h terminées à ' + e + '.';
			if (s < e) return 'Chaque jour à ' + x + ' : rapport ' + (x < e ? 'de la veille' : 'de la journée')
				+ ', de ' + s + ' à ' + e + '.';
			return 'Chaque jour à ' + x + ' : rapport de la veille ' + s + ' au jour même ' + e + '.';
		}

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
			$('nepting-my-window').textContent = windowText(st.window);
			$('nepting-my-off').hidden = !!st.enabled;
		}

		// Saisir une adresse coche la case : c'est l'intention la plus probable.
		email.addEventListener('input', () => { if (email.value.trim()) receives.checked = true; });

		$('nepting-my-save').addEventListener('click', async () => {
			const value = email.value.trim();
			if (value && !email.checkValidity()) { say('Adresse e-mail invalide', 'error'); return; }
			if (receives.checked && !value && !profileEmail) {
				say('Saisissez une adresse : votre profil Nextcloud n\'en a pas', 'error');
				return;
			}
			say('Enregistrement…');
			try {
				show(await call(root.dataset.stateUrl, { method: 'PUT', body: JSON.stringify({
					receives: receives.checked, email: value, pdf: pdf.checked, csv: csv.checked }) }));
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

		call(root.dataset.stateUrl).then(show).catch(e => say('Indisponible : ' + e.message, 'error'));
	}

	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
	else init();
})();
