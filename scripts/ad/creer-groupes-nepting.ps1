<#
.SYNOPSIS
  Cree dans l'Active Directory les groupes d'acces a l'app Nextcloud
  Nepting TPE, sur le modele des groupes PayZen (GG_PayZen_Direction,
  GG_PayZen_<Etablissement>).

.DESCRIPTION
  Un groupe de securite global par etablissement (GG_Nepting_<Code>) et un
  groupe GG_Nepting_Direction (tous les etablissements). L'app Nepting n'a
  pas de role administrateur propre : les administrateurs Nextcloud voient
  deja tout, d'ou l'absence d'un GG_Nepting_Admins.

  Entree : le CSV exporte du backoffice (IdCommercant;Libelle), complete au
  besoin d'une colonne Groupe (code court, ex. LPM). Sans Groupe, le code est
  tire du libelle (sans accents, A-Z 0-9 et _). Plusieurs identifiants
  commercant d'un meme etablissement (meme Groupe ou meme libelle) partagent
  un seul groupe.

  Le script ne supprime ni ne modifie rien : un groupe deja present est
  laisse tel quel. -WhatIf montre ce qui serait cree sans rien creer.

  En sortie : le tableau Commercant -> groupes a attribuer dans Nextcloud
  (Parametres d'administration > Nepting TPE > Commercants et acces),
  enregistre aussi a cote du CSV (*-attribution.csv).

.EXAMPLE
  .\creer-groupes-nepting.ps1 -WhatIf
  (sans -Csv ni -Etablissements : la liste integree ci-dessous, relevee sur
  les remises Nepting ; -Saisie pour taper les noms un par un)
  .\creer-groupes-nepting.ps1 -Etablissements 'Soleil Before', 'La Petite Maison' -WhatIf
  .\creer-groupes-nepting.ps1 -Csv .\commercants-nepting.csv -WhatIf
  (sans -OU : a cote des groupes GG_PayZen_* ; -OU accepte aussi un simple nom)
  .\creer-groupes-nepting.ps1 -Csv .\commercants-nepting.csv -OU "OU=Nepting,OU=Groupes,DC=domaine,DC=local" -WhatIf
  .\creer-groupes-nepting.ps1 -Csv .\commercants-nepting.csv -OU "OU=Nepting,OU=Groupes,DC=domaine,DC=local"
#>
#Requires -Modules ActiveDirectory
[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$Csv,
    [string[]]$Etablissements,
    [switch]$Saisie,
    [string]$OU,
    [string]$Prefixe = 'GG_Nepting_',
    [switch]$SansDirection
)

Import-Module ActiveDirectory -ErrorAction Stop

# Code de groupe tire d'un libelle : "SOLEIL - BEFORE (ZOA)" -> SOLEIL_BEFORE_ZOA.
function ConvertTo-Code([string]$texte) {
    $sansAccents = -join ($texte.Normalize([Text.NormalizationForm]::FormD).ToCharArray() |
        Where-Object { [Globalization.CharUnicodeInfo]::GetUnicodeCategory($_) -ne 'NonSpacingMark' })
    return (($sansAccents.ToUpperInvariant() -replace '[^A-Z0-9]+', '_').Trim('_'))
}

function New-GroupeNepting([string]$nom, [string]$description) {
    if (Get-ADGroup -Filter "SamAccountName -eq '$nom'" -ErrorAction SilentlyContinue) {
        Write-Host "Deja present : $nom" -ForegroundColor DarkGray
        return
    }
    if ($PSCmdlet.ShouldProcess("$nom dans $OU", 'Creer le groupe')) {
        New-ADGroup -Name $nom -SamAccountName $nom -DisplayName $nom -GroupScope Global `
            -GroupCategory Security -Path $OU -Description $description
        Write-Host "Cree : $nom" -ForegroundColor Green
    }
}

# Etablissements Nepting releves sur les remises (ISN) des 26 et 27/12/2026 :
# identifiant commercant exact, libelle Nepting, code du groupe. Un
# etablissement apparu depuis s'ajoute ici ou par -Etablissements.
$ListeIntegree = @'
IdCommercant;Libelle;Groupe
72159091870640766;ANNA CANNES;ANNA_CANNES
72166099212525217;GINA NICE;GINA_NICE
72174892589567902;ITALIAN STYLE PALM BEACH;ITALIAN_STYLE_PALM_BEACH
72185208654189986;KOKORO DBXFYTE;KOKORO
72159503263937969;La petite maison;LA_PETITE_MAISON
72169745267703026;La truffe Marbeuf;LA_TRUFFE_MARBEUF
72165423165300398;LUIGI;LUIGI
72166099235169449;MEDUSA;MEDUSA
72167908517550797;Members' bar;MEMBERS_BAR
72171462738785697;PALM BEACH EVENEMENTIEL;PALM_BEACH_EVENEMENTIEL
72178613046823002;PALMBEACH POOL;PALM_BEACH_POOL
72168465944782376;Palm Beach Spa Fitness;PALM_BEACH_SPA_FITNESS
72176775622642061;PALM BEACH SPEAKEASY;PALM_BEACH_SPEAKEASY
72164746721253830;SARL CEASAR;SARL_CEASAR
72156629945503929;SOLEIL - BEFORE;SOLEIL_BEFORE
72174217070264725;VEGALAPLAGE;VEGALAPLAGE
'@

# Liste des etablissements. Avant, un CSV exporte du backoffice etait
# obligatoire ; desormais il est facultatif : -Etablissements, ou saisie des
# noms un par un.
if ($Csv) {
    if (-not (Test-Path -LiteralPath $Csv -PathType Leaf)) {
        throw "Fichier CSV introuvable : $Csv (chemin du fichier exporte du backoffice, ex. .\commercants-nepting.csv)"
    }
} elseif ($Saisie) {
    Write-Host "Nom de chaque etablissement Nepting, un par ligne (Entree sur une ligne vide pour terminer) :"
    $Etablissements = @(while ($true) {
        $nom = (Read-Host 'Etablissement').Trim()
        if (-not $nom) { break }
        $nom
    })
    if (-not $Etablissements) { throw 'Aucun etablissement saisi.' }
}

# OU cible. Avant, seul le DN complet etait accepte ("UniversalUsers" seul
# echouait) ; desormais :
#   - DN complet (OU=...,DC=...) : tel quel ;
#   - simple nom (UniversalUsers) : recherche de l'OU de ce nom, unique ;
#   - rien : l'OU des groupes PayZen existants (GG_PayZen_*), comme demande.
if (-not $OU) {
    $payzen = Get-ADGroup -Filter "Name -like 'GG_PayZen_*'" | Select-Object -First 1
    if (-not $payzen) { throw 'Aucun groupe GG_PayZen_* trouve : indiquez -OU' }
    $OU = $payzen.DistinguishedName -replace '^CN=.+?(?<!\\),', ''
    Write-Host "OU des groupes PayZen : $OU"
} elseif ($OU -notmatch '=') {
    $trouvees = @(Get-ADOrganizationalUnit -Filter "Name -eq '$($OU -replace "'", "''")'")
    if ($trouvees.Count -eq 0) {
        # Conteneur classique (CN=Users...) plutot qu'une OU.
        $trouvees = @(Get-ADObject -Filter "Name -eq '$($OU -replace "'", "''")' -and ObjectClass -eq 'container'")
    }
    if ($trouvees.Count -ne 1) {
        $liste = ($trouvees.DistinguishedName -join "`n  ")
        throw "OU '$OU' : $($trouvees.Count) correspondance(s). Indiquez le DN complet.`n  $liste"
    }
    $OU = $trouvees[0].DistinguishedName
    Write-Host "OU retenue : $OU"
}
# Get-ADObject leve une erreur bloquante sur un DN absent, meme avec
# -ErrorAction SilentlyContinue : d'ou le try.
try { Get-ADObject -Identity $OU -ErrorAction Stop | Out-Null }
catch { throw "OU introuvable : $OU" }
if ($Csv) {
    $lignes = Import-Csv -Path $Csv -Delimiter ';' -Encoding UTF8 | Where-Object { $_.IdCommercant -or $_.Libelle }
    if (-not $lignes) { throw "Aucun commercant dans $Csv (colonnes attendues : IdCommercant;Libelle;Groupe)" }
} elseif ($Etablissements) {
    $lignes = $Etablissements | Where-Object { $_ } | ForEach-Object {
        [pscustomobject]@{ IdCommercant = ''; Libelle = $_.Trim(); Groupe = '' }
    }
} else {
    $lignes = $ListeIntegree | ConvertFrom-Csv -Delimiter ';'
    Write-Host "Liste integree : $(@($lignes).Count) etablissements Nepting"
}

$attribution = foreach ($l in $lignes) {
    $code = if ($l.PSObject.Properties['Groupe'] -and $l.Groupe) { ConvertTo-Code $l.Groupe } else { ConvertTo-Code $l.Libelle }
    if (-not $code) { $code = ConvertTo-Code $l.IdCommercant }
    [pscustomobject]@{
        Commercant   = $l.Libelle
        IdCommercant = $l.IdCommercant
        Groupe       = $Prefixe + $code
    }
}

# Un groupe par etablissement, sa description cite ses identifiants.
foreach ($g in $attribution | Group-Object Groupe) {
    $libelle = ($g.Group | Select-Object -First 1).Commercant
    $ids = (@($g.Group.IdCommercant | Where-Object { $_ }) | Sort-Object -Unique) -join ', '
    $desc = if ($ids) { "Nepting TPE - acces a $libelle (ID $ids)" } else { "Nepting TPE - acces a $libelle" }
    if ($desc.Length -gt 1024) { $desc = $desc.Substring(0, 1024) }
    New-GroupeNepting $g.Name $desc
}
if (-not $SansDirection) {
    New-GroupeNepting ($Prefixe + 'Direction') 'Nepting TPE - acces a tous les etablissements (a attribuer sur chaque commercant)'
}

# Tableau a reporter dans Nextcloud : chaque commercant recoit son groupe
# (et GG_Nepting_Direction, qui n'a de sens que s'il est sur tous).
$sortie = $attribution | Select-Object Commercant, IdCommercant,
    @{ n = 'Groupes Nextcloud'; e = { if ($SansDirection) { $_.Groupe } else { "$($_.Groupe), $($Prefixe)Direction" } } }
$sortie | Format-Table -AutoSize
$fichier = if ($Csv) { [IO.Path]::ChangeExtension((Resolve-Path $Csv).Path, $null).TrimEnd('.') + '-attribution.csv' }
           else { Join-Path (Get-Location) 'groupes-nepting-attribution.csv' }
$sortie | Export-Csv -Path $fichier -Delimiter ';' -Encoding UTF8 -NoTypeInformation
Write-Host "Attribution enregistree : $fichier"
Write-Host 'Ensuite : synchronisation LDAP de Nextcloud (filtre de groupes incluant GG_Nepting_*), puis attribution des groupes par commercant.'
