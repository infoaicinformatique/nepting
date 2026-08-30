# IPN - Specifications Nepting

> Source : https://wiki.nepting.com/fr/Integration/Specifications/Add-On/Specs-IPN/IPN
> Tous droits reserves | www.nepting.com

## Description

Sur demande d'un client, Nepting peut activer la **notification generique de fin de transaction** (Instant Process Notification).

**Chaque minute**, les nouvelles transactions effectuees sont envoyees.

Cette notification est envoyee a un serveur tiers par le serveur monetique de Nepting et se fait par l'intermediaire d'un Web Service qui doit etre publie par le serveur tiers.

**En cas de probleme d'envoi, serveur indisponible ou code retour http > 500, les notifications sont rejouees en LIFO toutes les minutes dans une limite de 4H. Au-dela de cette duree, les transactions peuvent etre rejouees manuellement.**

### Notes importantes

- **Toute transaction enregistree sera envoyee** : Debits, Credits, Annulations...
- Selon les cas, il est possible que des transactions soient dupliquees (repli contact, refus d'autorisation et nouvelles tentatives...) avec des statuts differents (acceptes, refuses...).
- **Nepting se reserve le droit d'ajouter des champs sans preavis.**

## 2 modes disponibles

- **IPN Simple**
- **IPN groupe** (recommande)

## Global

- Les transactions sont rejouees en **LIFO** (Last In First Out)
- Au bout de 4h, l'IPN est conserve pour etre rejoue **manuellement**
- Toute requete manuelle est realisee apres que le support soit sollicite

## Api token

Afin d'authentifier l'emetteur, un api token peut etre parametre au niveau des champs :
- Header http : `x-api-key`
- Dans le corps du message (body) : `apitoken`

---

## IPN - Mode Groupe (batch)

### Echanges et comportements

> **Attention** : A chaque envoi de notification, le serveur appele doit **repondre dans les 3 secondes**.

| Connexion | Code retour et reponse | Resultat et Comportement |
|-----------|----------------------|--------------------------|
| **OK** | 200 a 299 | **L'IPN a bien ete recu et traite.** L'IPN est supprime du serveur Nepting et ne sera pas rejoue |
| **OK** | 207 (Toute transaction doit alors avoir un statut detaille) | **Partial result** L'IPN a bien ete recu, mais le traitement de certaines transactions a pu poser probleme. Chaque transaction sera traitee en fonction du statusCode qui lui est associe |
| **OK** | 300 et 499 | **L'IPN a bien ete recu mais le contenu ne convient pas.** L'IPN est conserve et sera rejoue manuellement |
| **OK** | 500 ou plus | **L'IPN n'a pas ete recu.** L'IPN est conserve et sera rejoue automatiquement chaque minute pendant 4h |
| **OK** | Reponse non recue (3s) | **L'IPN n'a pas ete recu.** L'IPN est conserve et sera rejoue automatiquement chaque minute pendant 4h |
| **KO** | - | **L'IPN n'a pas ete recu.** L'IPN est conserve et sera rejoue automatiquement chaque minute pendant 4h |

### Reponse a fournir si resultat partiel (207)

```json
{
    "results": [{
            "idGeneric_Transaction": 2014,
            "statusCode": 204
        }, {
            "idGeneric_Transaction": 2015,
            "statusCode": 200
        }, {
            "idGeneric_Transaction": 2016,
            "statusCode": 400,
            "details": "Field scheme missing"
        }
    ]
}
```

---

## IPN - Mode Simple

### Echanges et comportements

> **Attention** : A chaque envoi de notification, le serveur appele doit **repondre avec un body non vide dans les 3 secondes**.

| Connexion | Code retour et reponse | Resultat et Comportement |
|-----------|----------------------|--------------------------|
| **OK** | 200 a 299 + Header `Content-Type: application/json` + Body `{"status":"true"}` | **L'IPN a bien ete recu et traite.** L'IPN est supprime du serveur Nepting et ne sera pas rejoue |
| **OK** | 204 sans body | **L'IPN a bien ete recu et traite.** L'IPN est supprime du serveur Nepting et ne sera pas rejoue |
| **OK** | 200 a 299 (hors 204) sans body (vide) | **L'IPN a bien ete recu mais le contenu de la reponse ne nous convient pas.** L'IPN est conserve et sera rejoue manuellement |
| **OK** | 300 et 499 | **L'IPN a bien ete recu mais le contenu ne convient pas.** L'IPN est conserve et sera rejoue manuellement |
| **OK** | 500 ou plus | **L'IPN n'a pas ete recu.** L'IPN est conserve et sera rejoue automatiquement chaque minute pendant 4h |
| **OK** | Reponse non recue (3s) | **L'IPN n'a pas ete recu.** L'IPN est conserve et sera rejoue automatiquement chaque minute pendant 4h |
| **KO** | - | **L'IPN n'a pas ete recu.** L'IPN est conserve et sera rejoue automatiquement chaque minute pendant 4h |

---

## Description des champs

Message http POST avec un body au format JSON. Classes par ordre alphabetique.

| Champ | Type | Obligatoire | Taille | Commentaire |
|-------|------|-------------|--------|-------------|
| acquiringInstitutionIdentificationCode | String | Oui | 32 | Identifiant acquéreur |
| aid | String | Oui | 32 | AID de l'application carte utilisee |
| amount | Long | Oui | 12 | Montant de la transaction (en centimes) |
| applicationName | String | Oui | 50 | Label de l'application ayant traite le paiement |
| authorisationNumber | String | Oui | 6 | Numero d'autorisation (Champ CB2A) |
| authorisationReasonList | Int | Oui | | Liste des raisons d'autorisation |
| authorisationReasonListExtended | Int | Oui | | Liste etendue des raisons d'autorisation |
| authorisationResponseCode | String | Oui | 3 | Code d'autorisation (Champ 39 CB2A) |
| authorisationResponseDetails | String | Oui | | Details de la reponse d'autorisation |
| authorisationTime | Long | Oui | | Duree de l'autorisation (ms) |
| bankCode | String | Oui | 14 | Code banque |
| bin8 | String | Oui | 8 | 8 premiers chiffres de la carte (BIN etendu) |
| brandLabel | String | Oui | 32 | Label de l'Enseigne |
| cardAcceptorIdentificationCode | String | Oui | | Code d'identification accepteur carte |
| cardToken | String | Oui | | Token de la carte (tokenisation) |
| cashierId | String | Oui | 32 | Operateur |
| convertedAmount | Long | Oui | | Montant converti en francs |
| convertedCurrencyCode | String | Oui | | Devise du montant converti |
| crypto | Object | Oui | | Objet crypto {payload, cipheredAesKey, iv} |
| currency | String | Oui | 3 | Devise de la transaction (Alpha, ex: EUR) |
| currencyCode | String | Oui | 3 | Code de la devise (ex: 978) |
| customerSmsTicket | String | Oui | 1024 | Recu porteur au format SMS |
| customerTicket | String | Oui | 1024 | Recu porteur |
| dateTime | String | Oui | 14 | Date au format AAAAMMJJHHMMSS (locale) |
| dateTimeGMT | String | Oui | 14 | Date au format AAAAMMJJHHMMSS (GMT) |
| donationAmount | Long | Oui | | Montant du don |
| extendedTVR | String | Oui | | TVR etendu (Terminal Verification Results) |
| globalTime | Long | Oui | | Duree globale de la transaction (en ms) |
| idBrand | String | Oui | | Identifiant de la marque carte |
| idGeneric_Transaction | Long | oui | | Identifiant de la transaction (pour reponse 207) |
| idMerchant | String | Oui | 17 | Format du numero commercant dedie pour les Terminaux |
| inputMode | String | Oui | 29 | Mode de saisie carte (voir enum) |
| issuerCountryCode | String | Oui | 3 | Code pays de la carte (emetteur) |
| meanOfPayment | String | Oui | 50 | PAN masque du moyen de paiement (ou piste Cheque) |
| meanOfPaymentExpirationDate | String | Oui | 4 | Date d'expiration de la carte (MMAA) |
| merchant | String | Oui | 120 | Label du commercant |
| merchantContract | String | Oui | 20 | Numero de contrat commercant |
| merchantIdentifier | String | Oui | 32 | Identifiant commercant |
| merchantTicket | String | Oui | 1024 | Recu commercant |
| merchantTransactionIdentifier | String | Oui | 20 | Identifiant de transaction (champ 37 CB2A) |
| mobileDevice | Boolean | Oui | | Flag si dispositif mobile |
| model | String | Oui | 50 | Modele du terminal |
| offline | Boolean | Oui | | Flag si transaction degradee au moment de sa realisation |
| originalUniqueTransactionIdentifier | String | Oui | | Identifiant unique transaction d'origine |
| parentTransactionId | Long | Oui | | Identifiant de la transaction parent |
| posAlias | String | Oui | 50 | Alias du terminal |
| privateData | String | Oui | 128 | Donnees privees de la transaction |
| reservationReference | String | Oui | 12 | Numero de reference de la transaction (ou Dossier PLBS) |
| scheme | String | Oui | 32 | Marque de la carte |
| serialNumber | String | Oui | 32 | Numero de serie du terminal |
| serverID | String | Oui | 11 | Identifiant du serveur 1:primaire 2:secondaire |
| serverTime | Long | Oui | | Duree de traitement de la transaction en ms |
| srvNumber | String | Oui | 11 | Identifiant du serveur Nepting |
| storeLabel | String | Oui | 32 | Nom de l'ilot |
| systemDateTimeIso | String | Oui | 50 | Heure d'integration en base, format ISO |
| terminalManufacturerID | String | Oui | 50 | Identifiant du fabriquant de terminal |
| testTransaction | Boolean | Oui | | Si carte de TEST utilisee (ne pas honorer la vente) |
| tipsAmount | Long | Oui | 12 | Montant en centimes du pourboire |
| transactionDetailedStatus | String | Oui | 27 | Status detaille de la transaction (voir enum) |
| transactionId | Long | Oui | | Identifiant de la transaction en base |
| transactionStatus | String | Oui | 8 | ACCEPTED, REFUSED ou vide |
| transactionType | String | Oui | 22 | Type de transaction (voir enum) |
| uniqueTransactionIdentifier | String | Oui | | Identifiant unique de la transaction |
| uuid | String | Oui | 64 | Uid unique de la transaction |
| user | String | Oui | 64 | Utilisateur (login par user ou WebService) |

---

## Enumerations

### inputMode
`CMC7`, `CMC7_KEYED`, `EMV_CONTACTLESS`, `FILE`, `ICC`, `KEYED`, `MAGSTRIPE`, `MAGSTRIPE_FALLBACK`, `MANUAL`, `MOBILE`, `NFC`, `RFID`, `SCANNED`, `SYNC_ICC`, `TAPPED`, `UNKNOWN`

### transactionDetailedStatus
| Valeur | Code | Description |
|--------|------|-------------|
| OkOffline | 0 | Accepte hors-ligne |
| OkOnline | 1 | Accepte en ligne |
| OkReferral | 2 | Accepte avec reference |
| OkForcedAfterAuthorization | 3 | Force apres autorisation |
| OkForcedBeforeAuthorization | 4 | Force avant autorisation |
| KoOffline | 10 | Refuse hors-ligne |
| KoOnline | 11 | Refuse en ligne |
| RefusedOffline | 12 | Refuse hors-ligne |
| RefusedOnline | 13 | Refuse en ligne |
| RefusedAfterReferral | 14 | Refuse apres reference |
| UserAbort | 15 | Abandon utilisateur |
| ForbiddenOffline | 16 | Interdit hors-ligne |
| ForbiddenOnline | 17 | Interdit en ligne |
| KoForcedAfterAuthorization | 18 | KO force apres auth |
| KoForcedBeforeAuthorization | 19 | KO force avant auth |
| Unknown | 99 | Inconnu |

### transactionType
`UNKNOWN`, `DEBIT`, `REVERSAL_DEBIT`, `CREDIT`, `REVERSAL_CREDIT`, `CASH_ADVANCE`, `QUASI_CASH`, `INITIAL_RESERVATION`, `ADDITIONAL_RESERVATION`, `ONE_TIME_RESERVATION`, `CLOSING_PAYMENT`, `COMPLEMENTARY_PAYMENT`, `PROPRIETARY`, `ADVICE_DEBIT`, `ADVICE_REFUND`, `ADVICE_REVERSAL`, `ADVICE_NONACHIEVED`, `AUTHORIZATION`, `DEBIT_DIFFERED`, `INFORMATION`, `NO_SHOW`, `COMPLEMENTARY_REFUND`, `REVERSAL_RESERVATION`, `BALANCE`, `REVERSAL_CASH_ADVANCE`, `BILLING`, `REVERSAL_BILLING`, `INITIALISATION_ADVICE`, `REVERSAL_QUASI_CASH`, `REFUND_QUASI_CASH`, `LOYALTY`, `DEBIT_X_TIMES`, `ACTIVATION`, `DEACTIVATION`

### transactionStatus
`ACCEPTED`, `REFUSED`, (vide)

---

## TRAME JSON generique - mode groupe

```json
{"apitoken":"",
    "transactionList":[{
        "convertedAmount":827,
        "posAlias":"",
        "transactionDetailedStatus":"OkOffline",
        "uuid":"c948befc-a2e8-33c8-8e0a-f1bd36aa6b30",
        "customerSmsTicket":"CB\nSANS CONTACT\nA0000000041010\nNEPTING\n05/09/25-16:34\n8,26 EUR\nDEBIT",
        "merchantIdentifier":"24*****06",
        "idMerchant":"24*****06",
        "authorisationResponseCode":"",
        "authorisationResponseDetails":"",
        "serverTime":1133,
        "meanOfPaymentExpirationDate":"1249",
        "model":"Saturn1000F2",
        "cashierId":"Bob",
        "serialNumber":"000*****279",
        "merchantTicket":"NEPTING\n          SANS CONTACT\nHEADER 1999 10 0\nA0000000041010\n8,26 EUR\nDEBIT\n\nTICKET COMMERCANT\nA CONSERVER\nMERCI AU REVOIR\nId:0551251051",
        "merchant":"Brasserie",
        "meanOfPayment":"541333......1513",
        "serverID":"1",
        "transactionId":72178301107438593,
        "merchantTransactionIdentifier":"0551251051nullnull-2",
        "parentTransactionId":0,
        "privateData":"TRSID : 0551251051nullnull-2",
        "customerTicket":"NEPTING\n          SANS CONTACT\nHEADER 1999 10 0\nA0000000041010\n8,26 EUR\nDEBIT\n\nTICKET CLIENT\nA CONSERVER\nMERCI AU REVOIR",
        "inputMode":"EMV_CONTACTLESS",
        "mobileDevice":false,
        "aid":"A0000000041010",
        "testTransaction":false,
        "authorisationNumber":"",
        "dateTime":"20250905103447",
        "globalTime":957,
        "srvNumber":"111",
        "systemDateTimeIso":"2025-09-05T08:34:45.385Z",
        "scheme":"MASTERCARD",
        "authorisationTime":0,
        "idBrand":"24",
        "storeLabel":"",
        "offline":false,
        "tipsAmount":0,
        "currency":"EUR",
        "dateTimeGMT":"20250905083447",
        "convertedCurrencyCode":"250",
        "applicationName":"CB55 CTCL PAX PROLIN",
        "bankCode":"34000",
        "amount":126,
        "transactionStatus":"ACCEPTED",
        "reservationReference":"",
        "issuerCountryCode":"250",
        "terminalManufacturerID":"Castles",
        "storeId":"",
        "transactionType":"DEBIT",
        "acquiringInstitutionIdentificationCode":"00000034000",
        "merchantContract":"1999188",
        "brandLabel":"NRF",
        "user":"",
        "currencyCode":"978",
        "donationAmount":0
    }, {
                ... (autre transaction)
        }
    ]
}
```

## TRAME JSON generique - mode simple

```json
{
    "apitoken":"",
    "data":
    {
        "convertedAmount":827,
        "posAlias":"",
        "transactionDetailedStatus":"OkOffline",
        "uuid":"c948befc-a2e8-33c8-8e0a-f1bd36aa6b30",
        "customerSmsTicket":"CB\nSANS CONTACT\nA0000000041010\nNEPTING\n05/09/25-16:34\n8,26 EUR\nDEBIT",
        "merchantIdentifier":"24*****06",
        "idMerchant":"24*****06",
        "authorisationResponseCode":"",
        "authorisationResponseDetails":"",
        "serverTime":1133,
        "meanOfPaymentExpirationDate":"1249",
        "model":"Saturn1000F2",
        "cashierId":"Bob",
        "serialNumber":"000*****279",
        "merchantTicket":"NEPTING\n          SANS CONTACT\nHEADER 1999 10 0\n...",
        "merchant":"Brasserie",
        "meanOfPayment":"541333......1513",
        "serverID":"1",
        "transactionId":72178301107438593,
        "merchantTransactionIdentifier":"0551251051nullnull-2",
        "parentTransactionId":0,
        "privateData":"TRSID : 0551251051nullnull-2",
        "customerTicket":"NEPTING\n          SANS CONTACT\n...",
        "inputMode":"EMV_CONTACTLESS",
        "mobileDevice":false,
        "aid":"A0000000041010",
        "testTransaction":false,
        "authorisationNumber":"",
        "dateTime":"20250905103447",
        "globalTime":957,
        "srvNumber":"111",
        "systemDateTimeIso":"2025-09-05T08:34:45.385Z",
        "scheme":"MASTERCARD",
        "authorisationTime":0,
        "idBrand":"24",
        "storeLabel":"",
        "offline":false,
        "tipsAmount":0,
        "currency":"EUR",
        "dateTimeGMT":"20250905083447",
        "convertedCurrencyCode":"250",
        "applicationName":"CB55 CTCL PAX PROLIN",
        "bankCode":"34000",
        "amount":126,
        "transactionStatus":"ACCEPTED",
        "reservationReference":"",
        "issuerCountryCode":"250",
        "terminalManufacturerID":"Castles",
        "storeId":"",
        "transactionType":"DEBIT",
        "acquiringInstitutionIdentificationCode":"00000034000",
        "merchantContract":"1999188",
        "brandLabel":"NRF",
        "user":"",
        "currencyCode":"978",
        "donationAmount":0
    }
}
```
