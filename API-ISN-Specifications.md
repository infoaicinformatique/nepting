# ISN - Specifications Nepting

> Source : https://wiki.nepting.com/fr/Integration/Specifications/Add-On/Specs-ISN/ISN
> Tous droits reserves | www.nepting.com

## Description

Sur demande d'un client, Nepting peut activer la "notification generique de fin de session" ou "notification de remise" (Instant Session Notification).

**Apres chaque remise**, une notification ISN est envoye vers l'adresse parametree.

Cette notification est envoyee a un serveur tiers par le serveur monetique de Nepting et se fait par l'intermediaire d'un Web Service qui doit etre publie par le serveur tiers.

**En cas de probleme d'envoi, serveur indisponible ou code retour http > 500, les notifications sont rejouees en LIFO toutes les minutes dans une limite de 4H. Au-dela de cette duree, les notifications peuvent etre rejouees manuellement.**

### Notes importantes

- **Toute transaction enregistree sera envoyee** : Debits, Credits, Annulations...
- Selon les cas, il est possible que des transactions soient dupliquees (repli contact, refus d'autorisation et nouvelles tentatives...) avec des statuts differents (acceptes, refuses...).
- **Nepting se reserve le droit d'ajouter des champs sans preavis.**

## Global

- Les notifications sont rejouees en **LIFO** (Last In First Out)
- Au bout de 4h, l'ISN est conserve pour etre rejoue **manuellement**
- Toute requete manuelle est realisee lorsque le support est sollicite

## Api token

Afin d'authentifier l'emetteur, un api token peut etre parametre au niveau des champs :
- Header http : `x-api-key`
- Dans le corps du message (body) : `apitoken`

---

## ISN - Echanges et comportements

> **Attention** : A chaque envoi de notification, le serveur appele doit nous faire **une reponse avec un body non vide dans les 3 secondes**.

| Connexion | Code retour | Resultat et Comportement |
|-----------|-------------|--------------------------|
| **OK** | 200 a 299 | **L'ISN a bien ete recu et traite.** L'ISN est supprime du serveur Nepting et ne sera pas rejoue |
| **OK** | 300 et 499 | **L'ISN a bien ete recu mais le contenu ne convient pas.** L'ISN n'a pas ete recu (mauvaise configuration). L'ISN est conserve et sera rejoue **manuellement** |
| **OK** | 500 ou plus | **L'ISN n'a pas ete recu.** L'ISN est conserve et sera rejoue **automatiquement** chaque minute pendant 4h |
| **OK** | Reponse non recue (3s) | **L'ISN n'a pas ete recu.** L'ISN est conserve et sera rejoue **automatiquement** chaque minute pendant 4h |
| **KO** | - | **L'ISN n'a pas ete recu.** L'ISN est conserve et sera rejoue **automatiquement** chaque minute pendant 4h |

---

## Description des champs - Niveau Session

Message http POST avec un body au format JSON.

| Champ | Type | Obligatoire | Taille | Commentaire |
|-------|------|-------------|--------|-------------|
| acquiringInstitutionIdentificationCode | String | Oui | 11 | Code banque acquéreur |
| apitoken | String | Oui | | Token d'authentification parametre par le client |
| applicationEnvironmentType | String | Oui | 2 | ERT |
| brandLabel | String | Oui | 120 | Label de l'enseigne |
| brandName | String | Oui | 32 | Identifiant enseigne |
| commercialRegisterNumber | String | Oui | 14 | Numero de registre du commerce |
| contractLabel | String | Oui | 50 | Nom de contrat de paiement |
| currencyAlphabeticalCode | String | Oui | 3 | Code devise alphabetique (EUR) |
| currencyNumericalCode | String | Oui | 3 | Code devise numerique (978) |
| debitAmountFormated | String | Oui | 14 | Montant total debits formate dans la remise |
| firstTransactionAppliLocalTime | String | Oui | 19 | Horodatage de la premiere transaction (AAAAMMJJHHMMSS) |
| fullReceipt | String | Oui | 1024 | Recu de telecollecte complet |
| idMerchant | Int | Oui | | Identifiant du commercant (utilise pour les TPE) |
| lastTransactionAppliLocalTime | String | Oui | 19 | Horodatage de la derniere transaction (AAAAMMJJHHMMSS) |
| merchantCategoryCode | String | Oui | 4 | Merchant Category Code (MCC) |
| merchantContract | String | Oui | 10 | Numero de contrat |
| merchantLabel | String | Oui | 120 | Nom du commercant |
| merchantName | String | Oui | 32 | Identifiant commercant |
| nbAdditionalReservation | Int | Oui | | Nombre de reservations additionnelles |
| nbClosingPayment | Int | Oui | | Nombre de transactions de cloture |
| nbComplementaryPayment | Int | Oui | | Nombre de paiements complementaires additionnels |
| nbDebit | Int | Oui | | Nombre de debits |
| nbDebitAbandonned | Int | Oui | | Nombre de debits abandonnes |
| nbDebitDiffered | Int | Oui | | Nombre de debits differes |
| nbInitialReservation | Int | Oui | | Nombre de reservations initiales (livraison) |
| nbOneTimeReservation | Int | Oui | | Nombre de reservations (MPA) |
| nbRefund | Int | Oui | | Nombre de remboursements |
| nbReversalDebit | Int | Oui | | Nombre d'annulations debits |
| nbReversalRefund | Int | Oui | | Nombre d'annulations credits |
| nbTRS | Int | Oui | | Nombre de transactions totales |
| nbVoidClosingPayment | Int | Oui | | Nombre d'annulations de cloture |
| providerAID | String | Oui | 32 | AID de l'application |
| refundAmountFormated | String | Oui | 16 | Montant total remboursements formate dans la remise |
| reversalAmountFormated | String | Oui | 16 | Montant total annulations formate dans la remise |
| sequenceNumber | String | Oui | 6 | Numero de sequence attribue par la banque |
| sessionDateTime | String | Oui | 19 | Horodatage de la session format : AAAAMMJJHHMMSS (locale) |
| sessionNumber | Int | Oui | | Numero de la session de transaction |
| sessionSystemGMTTimeMS | Long | Oui | | Heure de la session en GMT (ms) |
| siteType | String | Oui | 8 | Type de site |
| status | Enum | Oui | | Status de la session (UPLOADED, etc.) |
| terminalIdentification | String | Oui | 20 | NLSA du terminal |
| totalAmountAdditionalReservation | Long | Oui | | Montant total des reservations additionnelles |
| totalAmountClosingPayment | Long | Oui | | Montant total des transactions de cloture |
| totalAmountComplementaryPayment | Long | Oui | | Montant total des transactions complementaires |
| totalAmountDebit | Long | Oui | | Montant total des debits |
| totalAmountInitialReservation | Long | Oui | | Montant total des Reservations initiales (PLBS/Delivery) |
| totalAmountOneTimeReservation | Long | Oui | | Montant total des autorisations |
| totalAmountRefund | Long | Oui | | Montant total des remboursements |
| totalAmountReversalDebit | Long | Oui | | Montant total des annulations de debits |
| totalAmountReversalRefund | Long | Oui | | Montant total des annulations de credits |
| transactionList | Array | Oui | | Liste des transactions de la session (voir ci-dessous) |

---

## Description des champs - Niveau Transaction (dans transactionList[])

| Champ | Type | Obligatoire | Taille | Commentaire |
|-------|------|-------------|--------|-------------|
| transactionType | Enum | Oui | | Type de transaction (voir enum) |
| dateTime | String | Oui | 14 | Horodatage au format AAAAMMJJHHMMSS (locale) |
| transactionStatus | Enum | Oui | | ACCEPTED, REFUSED |
| transactionAmount | Long | Oui | 12 | Montant de la transaction (centimes) |
| currency | String | Oui | 3 | Devise de la transaction |
| merchantTransactionIdentifier | String | Oui | 20 | Identifiant de la transaction commercant |
| transactionId | Long | Oui | | Identifiant de la transaction en base |
| uuid | String | Oui | 64 | Uid unique de la transaction |

---

## Description des champs - Transaction detaillee (dans data{})

L'ISN envoie egalement chaque transaction de maniere detaillee avec la structure `{ "apitoken": "...", "data": { ... } }`. Les champs sont identiques a ceux de l'IPN mode simple, avec les champs supplementaires suivants :

| Champ | Type | Obligatoire | Commentaire |
|-------|------|-------------|-------------|
| shiftNumber | Int | Oui | Numero de shift/equipe |
| authorisationReasonListExtended | Int | Oui | Liste etendue des raisons d'autorisation |
| cardToken | String | Oui | Token de la carte (tokenisation) |
| crypto | Object | Oui | Objet crypto {payload, cipheredAesKey, iv} |
| auditnumber | String | Oui | Numero d'audit |
| bin8 | String | Oui | 8 premiers chiffres de la carte (BIN etendu) |
| authorisationReasonList | Int | Oui | Liste des raisons d'autorisation |
| extendedTVR | String | Oui | TVR etendu (Terminal Verification Results) |
| cardAcceptorIdentificationCode | String | Oui | Code d'identification accepteur carte |
| originalUniqueTransactionIdentifier | String | Oui | Identifiant unique transaction d'origine |
| uniqueTransactionIdentifier | String | Oui | Identifiant unique de la transaction |
| idBrand | String | Oui | Identifiant de la marque carte |
| mobileDevice | Boolean | Oui | Flag si dispositif mobile |

(+ tous les champs IPN : amount, scheme, transactionStatus, transactionType, uuid, etc.)

---

## Enumerations

### transactionType
`UNKNOWN`, `DEBIT`, `REVERSAL_DEBIT`, `CREDIT`, `REVERSAL_CREDIT`, `CASH_ADVANCE`, `QUASI_CASH`, `INITIAL_RESERVATION`, `ADDITIONAL_RESERVATION`, `ONE_TIME_RESERVATION`, `CLOSING_PAYMENT`, `COMPLEMENTARY_PAYMENT`, `PROPRIETARY`, `ADVICE_DEBIT`, `ADVICE_REFUND`, `ADVICE_REVERSAL`, `ADVICE_NONACHIEVED`, `AUTHORIZATION`, `DEBIT_DIFFERED`, `INFORMATION`, `NO_SHOW`, `COMPLEMENTARY_REFUND`, `REVERSAL_RESERVATION`, `BALANCE`, `REVERSAL_CASH_ADVANCE`, `BILLING`, `REVERSAL_BILLING`, `INITIALISATION_ADVICE`, `REVERSAL_QUASI_CASH`, `REFUND_QUASI_CASH`, `LOYALTY`, `DEBIT_X_TIMES`, `ACTIVATION`, `DEACTIVATION`

### transactionStatus
`ACCEPTED`, `REFUSED`

### status (session)
`UPLOADED`

---

## TRAME JSON generique - Transaction detaillee

```json
{
    "apitoken": "mytoken",
    "data": {
        "convertedAmount": 656,
        "posAlias": "",
        "shiftNumber": 0,
        "transactionDetailedStatus": "OkOnline",
        "authorisationReasonListExtended": 0,
        "uuid": "be43cfef-3085-362e-acec-6301f3d1e7c1",
        "cardToken": "9D6C91F1FA6B173C5889A1F16E66C56F2A6F4FB0AA8D9057B771F306...",
        "customerSmsTicket": "CB\nSC\nA0000000421010\nCB\n17/12/25-10:31:10\nNepting\n1,00 EUR\nDEBIT",
        "merchantIdentifier": "201208001196",
        "idMerchant": "72164558369718463",
        "authorisationResponseCode": "00",
        "authorisationResponseDetails": "",
        "serverTime": 2486,
        "meanOfPaymentExpirationDate": "0926",
        "model": "A800",
        "cashierId": "",
        "auditnumber": "100001",
        "serialNumber": "2210000512",
        "merchantTicket": "SCHEME NEPTING\n          SANS CONTACT\nHEADER CB6 NEPTING...",
        "merchant": "Tests EBIRON",
        "meanOfPayment": "507100......1864",
        "serverID": "2",
        "transactionId": 144238385337204739,
        "merchantTransactionIdentifier": "172967219890",
        "parentTransactionId": 0,
        "crypto": {
            "payload": "",
            "cipheredAesKey": "",
            "iv": ""
        },
        "privateData": "",
        "customerTicket": "SCHEME NEPTING\n          SANS CONTACT\nHEADER CB6 NEPTING...",
        "inputMode": "EMV_CONTACTLESS",
        "mobileDevice": false,
        "aid": "A0000000421010",
        "testTransaction": true,
        "authorisationNumber": "4930f",
        "bin8": "50710055",
        "dateTime": "20251217103110",
        "globalTime": 3035,
        "srvNumber": "111",
        "systemDateTimeIso": "2025-12-17T09:31:16.210Z",
        "scheme": "CB",
        "authorisationTime": 527,
        "idBrand": "3",
        "authorisationReasonList": 262144,
        "storeLabel": "",
        "offline": false,
        "tipsAmount": 0,
        "currency": "EUR",
        "dateTimeGMT": "20251217093110",
        "convertedCurrencyCode": "250",
        "cardAcceptorIdentificationCode": "1234567",
        "applicationName": "FRV621 CTCL",
        "bankCode": "34000",
        "amount": 100,
        "transactionStatus": "ACCEPTED",
        "reservationReference": "",
        "issuerCountryCode": "250",
        "extendedTVR": "00000040000080000200200000000000000000",
        "terminalManufacturerID": "Pax",
        "storeId": "",
        "transactionType": "DEBIT",
        "acquiringInstitutionIdentificationCode": "40000034000",
        "terminalIdentification": "12345678",
        "merchantContract": "1999999",
        "originalUniqueTransactionIdentifier": "",
        "applicationEnvironmentType": "10",
        "brandLabel": "Enseigne de tests",
        "uniqueTransactionIdentifier": "1100001",
        "user": "",
        "currencyCode": "978",
        "donationAmount": 0
    }
}
```

## TRAME JSON generique - Resume de session

```json
{
    "sessionSystemGMTTimeMS": 1765963907463,
    "totalAmountReversalRefund": 0,
    "totalAmountClosingPayment": 0,
    "nbDebit": 2,
    "merchantName": "201208001196",
    "nbDebitDiffered": 0,
    "currencyAlphabeticalCode": "EUR",
    "idMerchant": 72164558369718463,
    "nbComplementaryPayment": 0,
    "nbVoidClosingPayment": 0,
    "reversalAmountFormated": "0,00 \u20ac",
    "totalAmountRefund": 0,
    "totalAmountDebit": 200,
    "providerAID": "A0000000422010",
    "siteType": "",
    "sequenceNumber": "076960",
    "brandName": "131",
    "refundAmountFormated": "0,00 \u20ac",
    "nbOneTimeReservation": 0,
    "sessionDateTime": "20251217103144",
    "nbReversalRefund": 0,
    "currencyNumericalCode": "978",
    "totalAmountComplementaryPayment": 0,
    "status": "UPLOADED",
    "totalAmountOneTimeReservation": 0,
    "commercialRegisterNumber": "340001999100",
    "lastTransactionAppliLocalTime": "20251217103124",
    "apitoken": "t0k3n",
    "totalAmountInitialReservation": 0,
    "nbClosingPayment": 0,
    "nbInitialReservation": 0,
    "nbAdditionalReservation": 0,
    "transactionList": [{
            "transactionType": "DEBIT",
            "dateTime": "20251217103110",
            "transactionStatus": "ACCEPTED",
            "transactionAmount": 100,
            "currency": "EUR",
            "uuid": "be43cfef-3085-362e-acec-6301f3d1e7c1",
            "transactionId": 144238385337204739,
            "merchantTransactionIdentifier": "172967219890"
        }, {
            "transactionType": "DEBIT",
            "dateTime": "20251217103124",
            "transactionStatus": "ACCEPTED",
            "transactionAmount": 100,
            "currency": "EUR",
            "uuid": "6d012d5b-c196-30ff-aa97-5aadfd7b9dc8",
            "transactionId": 144238385337204746,
            "merchantTransactionIdentifier": "733667234580"
        }
    ],
    "nbTRS": 2,
    "nbRefund": 0,
    "nbReversalDebit": 0,
    "fullReceipt": "TELECOLLECTE DE \nL'APPLICATION APPLICATION PAIEMENT DE PROXIMITE\nCB\nNUMERO DE SITE  : 12345678\nDATE : 17/12/2025\nHEURE : 10:31\nN.REMISE : 076960\nNB DEBIT :   2   MONTANT :     2,00\nNB CREDIT:   0   MONTANT :     0,00\nTOTAL    :   2   MONTANT :     2,00",
    "contractLabel": "SC6",
    "totalAmountReversalDebit": 0,
    "firstTransactionAppliLocalTime": "20251217103110",
    "debitAmountFormated": "2,00 \u20ac",
    "acquiringInstitutionIdentificationCode": "40000034000",
    "terminalIdentification": "12345678",
    "sessionNumber": 87,
    "merchantContract": "1999999",
    "merchantLabel": "Tests EBIRON",
    "merchantCategoryCode": "5411",
    "applicationEnvironmentType": "10",
    "totalAmountAdditionalReservation": 0,
    "brandLabel": "Enseigne de tests",
    "nbDebitAbandonned": 0
}
```
