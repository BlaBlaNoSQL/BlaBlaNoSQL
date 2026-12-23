# Maquettes des écrans

Maquettes des écrans de **v0.2 · Comptes** et **v0.3 · Trajets**, livrable du pôle React pour la v0.1
([equipe/versions.md](../equipe/versions.md)). Elles servent de référence aux Développeurs React : mise en page, textes,
couleurs, états.

- **Source** : fichier Figma « Blabla », page « Page 6 » :
  <https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=84-1201>
- **Format** : écrans de bureau, 1440 px de large. Les versions téléphone ne sont pas dessinées (voir §7).
- **Images** : exportées de Figma le 02/12/2026, dans [maquettes/](maquettes/). Figma reste la référence : si un écran y
  change, réexporter son image dans la même PR que la mise à jour de ce document.
- Les données affichées sont factices (personnes, trajets, adresses e-mail).

## 1. Écrans et routes de l'API

Les routes sont celles du contrat [api/api-rest.md](../api/api-rest.md). Ce que la maquette montre et que le contrat ne
décrit pas est listé au §6 : ne pas inventer de réponse, demander au pôle API.

| Écran                                | Version | Routes du contrat consommées                                         | Image                                                                      | Figma                                                                                  |
| ------------------------------------ | ------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 07b · Inscription                    | v0.2    | `POST /auth/register`                                                | [07b-inscription.png](maquettes/07b-inscription.png)                       | [87:574](https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=87-574)   |
| 07 · Connexion                       | v0.2    | `POST /auth/login`                                                   | [07-connexion.png](maquettes/07-connexion.png)                             | [87:539](https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=87-539)   |
| 08 · Profil (et déconnexion)         | v0.2    | `GET /auth/me`                                                       | [08-profil.png](maquettes/08-profil.png)                                   | [109:740](https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=109-740) |
| 01 · Accueil – Recherche             | v0.3    | `GET /trips/search` (`from`, `to`, `date`, `seatsMin`)               | [01-accueil-recherche.png](maquettes/01-accueil-recherche.png)             | [85:45](https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=85-45)     |
| 02 · Résultats de recherche          | v0.3    | `GET /trips/search` (+ `minRating`, `sort`)                          | [02-resultats-recherche.png](maquettes/02-resultats-recherche.png)         | [85:159](https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=85-159)   |
| 03 · Détail du trajet & réservation  | v0.3    | `GET /trips/:id`, `POST /trips/:id/bookings`                         | [03-detail-trajet-reservation.png](maquettes/03-detail-trajet-reservation.png) | [86:132](https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=86-132) |
| 03b · Réservation confirmée          | v0.3    | `POST /trips/:id/bookings` (après succès), `DELETE /bookings/:id`    | [03b-reservation-confirmee.png](maquettes/03b-reservation-confirmee.png)   | [86:227](https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=86-227)   |
| 05 · Publier un trajet               | v0.3    | `POST /trips`                                                        | [05-publier-trajet.png](maquettes/05-publier-trajet.png)                   | [87:183](https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=87-183)   |
| 06 · Mes trajets – À venir           | v0.3    | `GET /users/me/bookings`                                             | [06-mes-trajets-a-venir.png](maquettes/06-mes-trajets-a-venir.png)         | [87:290](https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=87-290)   |
| 06b · Mes trajets – Passés           | v0.3    | `GET /users/me/bookings`                                             | [06b-mes-trajets-passes.png](maquettes/06b-mes-trajets-passes.png)         | [87:373](https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=87-373)   |
| 06c · Mes trajets – Publiés          | v0.3    | `GET /users/me/trips`, `PUT /trips/:id` (bouton « Modifier »), `DELETE /trips/:id` (pas dessiné, voir §7) | [06c-mes-trajets-publies.png](maquettes/06c-mes-trajets-publies.png)       | [87:456](https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=87-456)   |

Composants Figma réutilisés par les écrans : `Navbar` (85:2) et `TripCard` (85:20).

**Déjà dessiné, mais pour la v0.4** : l'écran
[04 · Suivi en temps réel](https://www.figma.com/design/QYZ8qy6UkDrBvmSpte62AT/Blabla?node-id=86-326), le panneau
« Évaluation en attente » et les boutons « Suivre », « Évaluer » et « Revoir le parcours » des écrans 06, ainsi que la
note des conducteurs (« 4,8 · 32 avis »). En v0.3, ces éléments ne sont pas à livrer.

## 2. Couverture de la feuille de route

| Version | Demandé au pôle React                    | Maquette                                                                                         |
| ------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| v0.2    | Inscription                              | Couvert : 07b                                                                                    |
| v0.2    | Connexion                                | Couvert : 07                                                                                     |
| v0.2    | Profil                                   | Couvert : 08, ajouté le 02/12/2026                                                               |
| v0.2    | Déconnexion                              | Couvert : bouton « Se déconnecter » de l'écran 08. Elle n'apparaît sur aucun autre écran         |
| v0.2    | Pages réservées aux personnes connectées | Pas d'écran propre : renvoi vers 07                                                              |
| v0.3    | Publication                              | Couvert : 05                                                                                     |
| v0.3    | Recherche avec filtres                   | Couvert : 01 (formulaire) et 02 (résultats, tri, filtres)                                        |
| v0.3    | Fiche d'un trajet                        | Couvert : 03                                                                                     |
| v0.3    | Réservation                              | Couvert : 03 (réserver) et 03b (confirmation, annulation)                                        |
| v0.3    | « Mes trajets »                          | Couvert : 06c (trajets publiés par le conducteur)                                                |
| v0.3    | « Mes réservations »                     | Couvert : 06 et 06b. Ce sont les onglets « À venir » et « Passés » de « Mes trajets » : aucun écran ne s'appelle « Mes réservations », et l'annulation n'est proposée que depuis 03b |

## 3. Aperçus

### v0.2 · Comptes

![Écran d'inscription : prénom, nom, adresse e-mail, mot de passe, choix voyager ou conduire](maquettes/07b-inscription.png)

![Écran de connexion : adresse e-mail, mot de passe, bouton Se connecter](maquettes/07-connexion.png)

![Écran de profil : identité, rôle, informations du compte et bouton Se déconnecter](maquettes/08-profil.png)

### v0.3 · Trajets

![Accueil : présentation du service et formulaire de recherche (départ, arrivée, date, passagers)](maquettes/01-accueil-recherche.png)

![Résultats de recherche : tri et filtres à gauche, liste des trajets à droite](maquettes/02-resultats-recherche.png)

![Détail d'un trajet : itinéraire, conducteur, passagers, et carte de réservation](maquettes/03-detail-trajet-reservation.png)

![Détail d'un trajet après réservation : message de confirmation, liens Suivre le trajet et Annuler la réservation](maquettes/03b-reservation-confirmee.png)

![Publier un trajet : itinéraire, date et places, véhicule, aperçu dans les résultats](maquettes/05-publier-trajet.png)

![Mes trajets, onglet À venir : réservations à venir avec leur statut écrit](maquettes/06-mes-trajets-a-venir.png)

![Mes trajets, onglet Passés : réservations passées](maquettes/06b-mes-trajets-passes.png)

![Mes trajets, onglet Publiés : trajets publiés et nombre de réservations](maquettes/06c-mes-trajets-publies.png)

## 4. Palette, typographie et contrastes

Les couleurs sont fixées ici une fois pour toutes ([accessibilite.md](accessibilite.md) §1 et §10) : le front les reprend
telles quelles dans ses variables CSS, sans couleur écrite en dur dans un composant.

| Rôle                              | Couleur                                 |
| --------------------------------- | --------------------------------------- |
| Encre (titres, texte)             | `#242060`                               |
| Texte secondaire                  | `#5b5a76`                               |
| Primaire (boutons, liens)         | `#3c33b2`                               |
| Primaire foncé (texte des badges) | `#2d267b`                               |
| Teinte (badges, avatars)          | `#e9e7f9`                               |
| Fond de page                      | `#f6f6fb`                               |
| Fond des onglets                  | `#ecebf5`                               |
| Surface (cartes, champs)          | `#ffffff`                               |
| Bordure de carte                  | `#e4e3f0`                               |
| Bordure de champ                  | `#d4d2e6` (à foncer, voir §5)           |
| Badge d'attente                   | texte `#7a5200` sur `#fef3c7`           |
| Action d'annulation               | `#be123c`                               |
| Étoiles                           | `#fcd34d`                               |
| Panneau de marque (07, 07b)       | dégradé `#242060` vers `#3c33b2`        |
| Ombre des cartes flottantes       | `0 8px 24px rgba(36, 32, 96, 0.08)`     |

Polices : **Space Grotesk Bold** pour le logo et les titres (24 à 60 px), **Inter** (Regular, Medium, Semi Bold, Bold)
pour tout le reste (12 à 18 px). Rayons : 10 px pour les champs, 12 px pour les boutons, 16 px pour les cartes, 20 px
pour les cartes flottantes, pastille pour les badges.

Paires texte / fond utilisées dans les écrans, avec le rapport mesuré (seuil : 4,5:1 pour le texte, 3:1 pour le grand
texte) :

| Texte     | Fond                    | Rapport | Utilisé pour                                          | Verdict      |
| --------- | ----------------------- | ------- | ----------------------------------------------------- | ------------ |
| `#242060` | `#ffffff`               | 14,48:1 | Texte et titres sur carte                             | Conforme     |
| `#242060` | `#f6f6fb`               | 13,44:1 | Titres de page                                        | Conforme     |
| `#242060` | `#ecebf5`               | 12,25:1 | Onglets                                               | Conforme     |
| `#242060` | `#e9e7f9`               | 11,90:1 | Choix sélectionné, message de confirmation            | Conforme     |
| `#5b5a76` | `#ffffff`               | 6,63:1  | Texte secondaire sur carte                            | Conforme     |
| `#5b5a76` | `#f6f6fb`               | 6,15:1  | Texte secondaire sur fond de page                     | Conforme     |
| `#3c33b2` | `#ffffff`               | 9,10:1  | Liens sur carte                                       | Conforme     |
| `#3c33b2` | `#f6f6fb`               | 8,44:1  | Liens sur fond de page                                | Conforme     |
| `#3c33b2` | `#e9e7f9`               | 7,48:1  | Initiales des avatars, badges                         | Conforme     |
| `#2d267b` | `#e9e7f9`               | 10,31:1 | Badges « Confirmée », « Publié », rôle                | Conforme     |
| `#ffffff` | `#3c33b2`               | 9,10:1  | Boutons primaires                                     | Conforme     |
| `#ffffff` | `#242060`               | 14,48:1 | Pied de page                                          | Conforme     |
| `#c7c4ea` | `#242060`               | 8,63:1  | Liens du pied de page                                 | Conforme     |
| `#c7c4ea` | dégradé, côté `#3c33b2` | 5,42:1  | Texte du panneau de marque (07, 07b), cas le pire     | Conforme     |
| `#7a5200` | `#fef3c7`               | 6,22:1  | Badges « En attente », « À évaluer »                  | Conforme     |
| `#3f3d5c` | `#ecebf5`               | 8,74:1  | Badge « Terminé »                                     | Conforme     |
| `#be123c` | `#e9e7f9`               | 5,17:1  | Lien « Annuler la réservation »                       | Conforme     |
| `#7c7a96` | `#ffffff`               | 4,13:1  | Texte d'exemple dans les champs                       | Insuffisant  |

Mesures : rapports calculés avec la formule de WCAG 2.2 sur les couleurs lues dans le fichier Figma (texte et fond
réellement affiché derrière lui), le 02/12/2026. Non fait : contrôle à l'œil en niveaux de gris, essai au lecteur
d'écran. Le clavier et le zoom ne se vérifient pas sur une maquette : ils le seront sur les écrans codés
([accessibilite.md](accessibilite.md) §9).

## 5. Écarts d'accessibilité à corriger dans la maquette

Relevés le 02/12/2026 sur les écrans existants, qui n'ont pas été modifiés. Le critère WCAG est entre parenthèses. Les
couleurs proposées ont été mesurées ; le choix final revient au pôle React.

| Écrans                    | Élément                                                                    | Mesuré                                                    | Seuil                 | Correction proposée                                                                      |
| ------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------- |
| 05, 06, 06b, 06c, 07, 07b | Texte d'exemple des champs, `#7c7a96` sur blanc                            | 4,13:1                                                    | 4,5:1 (1.4.3)         | `#6f6d8a` (4,96:1), ou le texte secondaire `#5b5a76` (6,63:1)                            |
| 05, 06, 06b, 06c, 07, 07b | Bordure des champs, `#d4d2e6`                                              | 1,48:1 sur blanc, 1,38:1 sur `#f6f6fb`                    | 3:1 (1.4.11)          | `#8482a3` (3,68:1 sur blanc, 3,42:1 sur `#f6f6fb`)                                       |
| 01                        | Champs de la barre de recherche : pas de bordure, fond `#f6f6fb` sur blanc | 1,08:1                                                    | 3:1 (1.4.11)          | Même bordure que les autres champs                                                       |
| 02, 07b                   | Contour des cases et des boutons radio non cochés, `#a3a1be`               | 2,50:1                                                    | 3:1 (1.4.11)          | `#8482a3` (3,68:1)                                                                       |
| 06, 06b, 06c, 07, 07b     | Onglet actif : seule une pastille blanche sur `#ecebf5` le distingue, le texte est identique | 1,18:1                                  | 3:1 (1.4.11)          | Onglet actif en primaire (`#ffffff` sur `#3c33b2`, 9,10:1), ou un trait de 2 px dessous  |
| 06, 06b, 06c              | Note à donner : cinq étoiles, la valeur choisie n'est écrite nulle part    | étoile `#fcd34d` 1,44:1, contour de l'étoile vide 1,70:1  | 3:1 (1.4.11), 1.4.1   | Écrire « 4 sur 5 » à côté des étoiles ; contour `#a16207` (4,92:1). Élément de la v0.4   |
| 02, 03, 03b               | Étoile devant la note des conducteurs, `#fcd34d`                           | 1,44:1                                                    | 3:1 (1.4.11)          | Sans gravité : la note est écrite à côté (« 4,8 · 32 avis »). Même contour si on la garde |
| 02                        | Trajet complet : carte à 55 % d'opacité                                    | « Complet », durée et avis 2,48:1 ; heures, lieux et prix 3,62:1 | Pas de seuil WCAG ; règle du projet : rester lisible | Garder le mot « Complet » à pleine opacité                     |
| 05, 07, 07b               | Champs obligatoires non signalés (seuls les facultatifs le sont)           | sans objet                                                | 3.3.2                 | Une ligne en tête de formulaire : « Tous les champs sont obligatoires, sauf mention contraire » |

Conforme sur les écrans existants : les statuts sont écrits (« Confirmée », « En attente », « À évaluer », « Terminé »,
« Publié »), les places restantes aussi (« 2 places restantes », « Complet ») ; départ et arrivée se distinguent par la
forme (cercle vide, cercle plein) ; les cases et boutons radio cochés ont une coche ou un point ; chaque champ a un
libellé visible ; les actions principales font au moins 44 px de haut (« Rechercher », « Réserver 1 place »,
« Se connecter », « Créer mon compte », « Publier le trajet », « Se déconnecter »).

À surveiller : la bordure des boutons secondaires (`#e4e3f0`, 1,27:1 sur blanc) ne suffit pas à les délimiter ; ils
restent identifiables par leur libellé, mais les boutons « − » et « + » de l'écran 03 gagneraient à avoir la bordure
des champs.

## 6. Questions pour le pôle API

Ce que les maquettes affichent et que [api/api-rest.md](../api/api-rest.md) ne décrit pas. À trancher avant de coder
l'écran : soit le contrat est complété, soit l'élément sort de la maquette.

| Écran       | Ce que montre la maquette                                                                 | Ce que dit le contrat                                             | Question                                                                                 |
| ----------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 07b         | Prénom, nom, e-mail, mot de passe, choix « Voyager » ou « Conduire »                      | `POST /auth/register` : `{ firstName, lastName, email, password, role }`, `role` parmi `passager` et `conducteur` | Réglé par le contrat : « Voyager » = `passager`, « Conduire » = `conducteur` |
| 07          | Lien « Mot de passe oublié ? »                                                            | Aucune route                                                      | Hors périmètre ? Si oui, le lien sort de la maquette                                     |
| 07, 07b     | « Déconnexion automatique après 24 h d'inactivité »                                       | [securite/jwt.md](../securite/jwt.md) : jeton d'accès de 15 min, refresh token de 7 jours (décidé) | Le texte de la maquette contredit la règle décidée : à aligner sur [securite/jwt.md](../securite/jwt.md) |
| 08          | Prénom, nom, e-mail, rôle                                                                 | `GET /auth/me` : `{ id, firstName, lastName, email, role }`       | Réglé par le contrat                                                                     |
| 08          | Bouton « Se déconnecter »                                                                 | `POST /auth/logout` (204) : révoque le jeton d'accès, supprime le refresh token et efface le cookie | Réglé : le front appelle `POST /auth/logout` |
| 02          | Filtres par tranche d'heure de départ, « Profil vérifié », compteur à côté de chaque filtre | Paramètres `from`, `to`, `date`, `priceMax`, `seatsMin`, `minRating`, `sort` | Ces filtres et ces compteurs sont-ils prévus ? `priceMax` existe, mais la maquette n'a pas de filtre de prix |
| 03          | Véhicule, préférences, message du conducteur, « Membre depuis », nombre d'avis            | `GET /trips/:id` : `id`, `driverId`, `origin`, `destination`, `departureTime`, `price`, `seatsTotal`, `seatsLeft`, `status`, `options`, `createdAt` | Ni véhicule, ni message, ni ancienneté, ni nombre d'avis : à ajouter au contrat ou à retirer de la maquette |
| 03          | Liste des passagers visible sur la fiche                                                  | `GET /trips/:id/bookings` réservé au conducteur propriétaire      | La fiche publique donne-t-elle les passagers ?                                           |
| 03          | Sélecteur « Nombre de places », « Annulation gratuite jusqu'à 24 h avant le départ »      | `POST /trips/:id/bookings` : corps `{ seats? }` (entier ≥ 1) ; aucune règle de délai d'annulation | Plusieurs places : oui. La règle des 24 h existe-t-elle ? |
| 06          | Statuts « Confirmée » et « En attente »                                                   | Statut renvoyé : `confirmed` dès la réponse 201, ou `cancelled`   | Le code ne renvoie jamais « En attente » : à retirer de la maquette, ou à ajouter au contrat |
| 05          | Point de rendez-vous, point de dépose, étape, véhicule (liste), message, heure d'arrivée « estimée automatiquement » | `POST /trips` : `origin` et `destination` (`city`, `lat`, `lon`), `departureTime`, `price`, `seatsTotal`, `options` ; aucune route pour les véhicules | Ni rendez-vous, ni dépose, ni étape, ni véhicule, ni message, ni heure d'arrivée : à ajouter au contrat ou à retirer de la maquette |
| 06c         | « 2 réservations sur 3 places »                                                           | `GET /users/me/trips` : `seatsTotal` et `seatsLeft` par trajet, pas de nombre de réservations | Afficher les places prises (`seatsTotal - seatsLeft`) au lieu du nombre de réservations ? |

## 7. Ce qui n'est pas couvert

- **Versions téléphone.** Tous les écrans sont en 1440 px. La page Figma contient un cadre « Composants mobile ·
  Covoit' » (en-tête, barre d'onglets, carte de trajet, boutons, champs, badges, icônes), mais aucun écran téléphone :
  le comportement à 320 px et à 390 px ([frontend/AGENTS.md](../../frontend/AGENTS.md) §4) reste à dessiner ou à décider
  au moment de coder.
- **États.** Erreur de formulaire (message sous le champ et icône), chargement, liste vide (aucun trajet trouvé, aucune
  réservation), focus au clavier : aucun n'est dessiné.
- **Modifier et supprimer un trajet.** L'écran 06c montre le bouton « Modifier », mais pas l'écran qu'il ouvre, ni la
  suppression. Le front reprend le formulaire de l'écran 05, avec les deux villes en texte fixe, et ajoute une action
  « Supprimer » avec confirmation.
- **Barre de navigation d'une personne non connectée.** Le composant `Navbar` montre toujours l'avatar « CM » ; rien ne
  dit ce qu'il y a à la place avant la connexion, ni où mène l'avatar (proposition : vers l'écran 08).
- **Pied de page.** « Mentions légales · Contact » (écran 01) ne mène à aucun écran.
- **Nom affiché.** Les maquettes disent « Covoit' » ; le dépôt, le logo et la bannière disent « BlaBlaNoSQL ». À
  trancher par l'équipe.
