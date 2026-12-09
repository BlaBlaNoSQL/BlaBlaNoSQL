# Journal des décisions

Une ligne par décision de l'équipe, la plus récente en haut. Ce qui n'est pas encore tranché est dans la liste « À décider »
d'[AGENTS.md](../AGENTS.md) (§7).

Pour ajouter une décision : la date, ce qui est décidé, où elle a été prise, et le document qui en porte le détail.

| Date       | Décision                                                                                              | Prise en                    | Détail                                                    |
| ---------- | ----------------------------------------------------------------------------------------------------- | --------------------------- | --------------------------------------------------------- |
| 09/12/2026 | Version du trajet : `trips.version`, augmentée de 1 par chaque transaction légère sur le trajet (`IF version = ?`), portée par les événements `trip.*` et `booking.*` ; le consommateur ignore un événement de version strictement plus petite que celle de sa copie et applique une version égale (deux événements peuvent porter la même version : l'écriture et une étape qui la relit). Nouveaux essais bornés à 5, puis 503. L'horloge de l'API ne suit pas l'ordre des transactions légères | Relecture de la PR #92 (pôles BDD et seconde base) | [bases/cassandra.md](bases/cassandra.md), [bases/requetes.md](bases/requetes.md), [bases/redis.md](bases/redis.md) |
| 04/12/2026 | Places restantes : transaction légère sur `trips.seats_left` (`IF seats_left = ? AND status = 'planned'`, complétée le 09/12 : `AND version = ?`), pas de compteur Cassandra, qui ne peut pas être conditionnel | Responsable de la base principale (#70) | [bases/cassandra.md](bases/cassandra.md) « Trajets et réservations », [bases/requetes.md](bases/requetes.md) Q13, Q14 |
| 04/12/2026 | Progression d'un trajet mesurée le long de l'itinéraire routier : tracé demandé une fois à un service de routage à la publication, rangé dans une table Cassandra `trip_routes` | Architecte NoSQL (#22) | [bases/requetes.md](bases/requetes.md) Q27, [bases/redis.md](bases/redis.md) |
| 02/12/2026 | Messages de commit en anglais                                                                         | Pôle Qualité                | [equipe/organisation-git.md](equipe/organisation-git.md)  |
| 27/11/2026 | Bases secondaires : Redis (temps réel, cache, événements) et MongoDB (recherche, statistiques) ; Cassandra reste la seule référence | Validation par l'enseignant | [bases/seconde-base.md](bases/seconde-base.md), [architecture/analyse-bdd.md](architecture/analyse-bdd.md) |
| 27/11/2026 | Deux relectures par PR : le responsable du pôle de l'auteur et une personne du pôle Qualité           | Réunion des responsables, précisé ensuite par le pilotage | [equipe/organisation-git.md](equipe/organisation-git.md) |
| 27/11/2026 | Code en anglais ; texte affiché sur le site en français ; PR rédigées en français                     | Réunion des responsables    | [AGENTS.md](../AGENTS.md) §2                              |
| 27/11/2026 | Nommage en `snake_case` (portée à préciser)                                                           | Réunion des responsables    | [AGENTS.md](../AGENTS.md) §7                              |
| 27/11/2026 | Branches `feature/<domaine>-<sujet>`, depuis `develop`                                                | Réunion des responsables    | [equipe/organisation-git.md](equipe/organisation-git.md)  |
| 27/11/2026 | SOLID autant que possible, sans dogmatisme, aucun design pattern imposé                               | Réunion des responsables    | [AGENTS.md](../AGENTS.md) §2                              |
| 27/11/2026 | Application web responsive (téléphone et PC), pas d'application mobile                                | Réunion des responsables    | [frontend/AGENTS.md](../frontend/AGENTS.md)               |
| 27/11/2026 | Accessibilité prise en compte dès la maquette ; jamais une information par la couleur seule           | Réunion des responsables    | [front/accessibilite.md](front/accessibilite.md)          |
| 27/11/2026 | Un point court à chaque début de séance : ce qui a été fait, l'objectif du jour, sans débat           | Réunion des responsables    |                                                           |
| 27/11/2026 | Pôles en chaîne : base de données, puis API, puis React ; chaque pôle dit au suivant ce qu'il a fait  | Réunion des responsables    | [AGENTS.md](../AGENTS.md) §2                              |
| 27/11/2026 | Désaccord dans une équipe : le Chef de projet tranche                                                 | Réunion des responsables    |                                                           |
| 27/11/2026 | Suivi des tâches dans le tableau GitHub Projects                                                      | Pilotage                    | [equipe/organisation-git.md](equipe/organisation-git.md)  |
