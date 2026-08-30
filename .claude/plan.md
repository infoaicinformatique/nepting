# Plan : Ameliorations Backoffice Nepting

## 1. Purger les transactions de test
- Supprimer les 2 transactions `test-uuid-001` et `test-uuid-002` via un endpoint `DELETE /api/admin/purge-test`
- Executer une fois au deploiement

## 2. Securite - Authentification dashboard
- Ajouter un middleware basic auth sur toutes les routes GET (dashboard)
- Variables `AUTH_USER` et `AUTH_PASSWORD` dans `.env`
- Les routes POST `/api/transactions` et `/api/sessions` restent protegees par token API

## 3. Securite - Token API pour ingestion
- Ajouter variable `API_TOKEN` dans `.env`
- Middleware qui verifie `Authorization: Bearer <token>` ou `x-api-key` sur les POST
- Mettre a jour le workflow n8n pour envoyer le header

## 4. Graphique journalier (Chart.js)
- Ajouter Chart.js via CDN dans `index.html`
- Nouveau canvas entre les stats cards et les filtres
- Bar chart empile : acceptees (vert) / refusees (rouge) par jour
- Ligne superposee : montant total par jour
- 30 derniers jours, mis a jour avec le refresh

## 5. Export CSV
- Nouvel endpoint `GET /api/export/csv` avec les memes filtres que GET /transactions
- Bouton "Exporter CSV" dans la barre de filtres
- Genere un CSV avec les colonnes principales (date, montant, type, statut, carte, terminal, commercant)

## 6. Notifications visuelles pour refus
- Systeme de toast notifications en bas a droite
- Au refresh, comparer le nombre de transactions avec le precedent
- Si nouvelles transactions refusees : toast rouge "X transaction(s) refusee(s)"
- Notification sonore optionnelle (beep court)

## 7. Dark/Light mode
- Ajouter un jeu de CSS variables `[data-theme="light"]`
- Toggle dans le header
- Preference sauvegardee dans localStorage

## 8. Alertes anomalies
- Nouvel endpoint `GET /api/alerts` qui calcule :
  - Taux de refus sur la derniere heure > 50%
  - Terminal silencieux depuis > 4h (si actif recemment)
- Bandeau d'alerte en haut du dashboard quand alertes actives
- Verifie a chaque refresh

## 9. Backup SQLite
- Script `backup.sh` qui copie la DB dans `/app/data/backups/`
- Retention 7 jours
- Cron integre via node-cron (tous les jours a 2h)
- Ajouter `node-cron` dans package.json

## 10. Fichiers modifies

**Nouveaux :**
- `app/services/auth.js` - Middleware auth
- `app/services/backup.js` - Cron backup

**Modifies :**
- `.env` - AUTH_USER, AUTH_PASSWORD, API_TOKEN
- `app/package.json` - Ajouter node-cron
- `app/server.js` - Brancher auth middleware, backup cron
- `app/routes/api.js` - Token check sur POST, export CSV, alerts, purge
- `app/services/database.js` - getAlerts(), exportCSV(), purgeTest()
- `app/public/index.html` - Chart canvas, theme toggle, toast container, alert banner
- `app/public/css/style.css` - Light theme, toast, alert, chart styles
- `app/public/js/app.js` - Chart, notifications, theme toggle, export, alerts

## 11. Ordre d'implementation

1. Purge test data + securite (auth + token)
2. Backend : alerts, export CSV, backup
3. Frontend : chart, export button, toasts, theme toggle, alert banner
4. Rebuild Docker + test
5. Mise a jour n8n (header API token)
