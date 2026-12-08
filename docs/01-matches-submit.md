# UML Activity Diagram: Сценарій `POST /api/v1/matches/submit`

## Опис процесу

Наскрізна діаграма діяльності моделює повний цикл прийому та обробки результатів матчу з розподілом відповідальності між п'ятьма компонентами системи (Swim Lanes):

1. **Frontend SPA (Client)** — ініціює відправку форми результатів матчу (`POST /api/v1/matches/submit`) із JWT-токеном у заголовку `Authorization` та відображає підсумкову зміну рейтингу або повідомлення про помилку.
2. **match-analytics-service** — виступає точкою входу та оркестратором процесу: перевіряє заголовок авторизації (`401`/`403`), виконує _fail-fast_ валідацію статусу ростеру (`LOCKED`), координує розрахунок рейтингу, архівацію ростеру, транзакційний запис у БД та компенсаційний відкат патерну Saga у разі збою.
3. **roster-service** — надає актуальний стан ростеру (`GET /api/v1/rosters/{rosterId}`), переводить його зі стану `LOCKED` у `ARCHIVED` (`POST /api/v1/rosters/{rosterId}/archive`, відповідь `204 No Content`) та виконує компенсаційний відкат `ARCHIVED -> DRAFT` (`POST /api/v1/rosters/{rosterId}/unarchive`, відповідь `204 No Content`) при помилці збереження матчу.
4. **rank-calculator-service** — безстанова служба розрахунку зміни рейтингу (`deltaRR`) та статусу рангу (`tierStatus`) за правилами `RatingPolicy` (`POST /internal/v1/calculate-rating`).
5. **analytics_db** — реляційна база даних PostgreSQL, де в межах однієї транзакції зберігаються записи в таблиці `matches` та `match_players`.

## Візуалізація діаграми

![UML Activity Diagram для POST /api/v1/matches/submit](./01-matches-submit.png)

## Вихідний код діаграми (PlantUML)

```plantuml
@startuml
title UML Activity Diagram — Наскрізний сценарій POST /api/v1/matches/submit

skinparam conditionStyle diamond
skinparam swimlaneWidth same
skinparam activity {
  BackgroundColor #F8FAFC
  BorderColor #334155
  FontColor #0F172A
  DiamondBackgroundColor #FEF9C3
  DiamondBorderColor #CA8A04
}

|Frontend SPA (Client)|
start
:Натиснути "Submit Game Result";
:Надіслати REST POST /api/v1/matches/submit\n(Authorization: Bearer <JWT>, MatchSubmissionRequest);

|match-analytics-service|
:Отримати HTTP-запит та заголовок Authorization;

if (Валідація JWT-токена) then ([токен відсутній або невалідний формат])
  :Сформувати відповідь 401 Unauthorized\n(Missing or invalid Bearer token);
  |Frontend SPA (Client)|
  :Отримати 401 Unauthorized\n(помилка автентифікації);
  stop
elseif (Перевірка прав доступу) then ([недостатньо прав / не капітан])
  |match-analytics-service|
  :Сформувати відповідь 403 Forbidden\n(FORBIDDEN);
  |Frontend SPA (Client)|
  :Отримати 403 Forbidden\n(доступ заборонено);
  stop
else ([токен і права доступу валідні])
  |match-analytics-service|
  :Викликати REST GET /api/v1/rosters/{rosterId}\n(Authorization: Bearer <JWT>);
endif

|roster-service|
:Знайти ростер за rosterId;

if (Ростер існує?) then ([не знайдено (404)])
  :Повернути 404 Not Found;
  |match-analytics-service|
  :Обробити помилку: 400 Bad Request\n(Roster not found);
  |Frontend SPA (Client)|
  :Отримати 400 Bad Request;
  stop
else ([ростер знайдено])
  |roster-service|
  :Повернути 200 OK\n(RosterResponse зі статусом);
endif

|match-analytics-service|
if (Перевірка статусу ростеру) then ([status == ARCHIVED])
  :Сформувати відповідь 409 Conflict\n(ROSTER_ALREADY_ARCHIVED);
  |Frontend SPA (Client)|
  :Отримати 409 Conflict\n(матч для цього ростеру вже подано);
  stop
elseif (Перевірка статусу ростеру) then ([status == DRAFT або інший != LOCKED])
  |match-analytics-service|
  :Сформувати відповідь 400 Bad Request\n(Roster must be LOCKED);
  |Frontend SPA (Client)|
  :Отримати 400 Bad Request\n(ростер не зафіксовано);
  stop
else ([status == LOCKED])
  |match-analytics-service|
  :Викликати REST POST /internal/v1/calculate-rating\n(isWin, roundMargin, kills, deaths, assists, combatScore, isAfk);
endif

|rank-calculator-service|
:Обчислити дельту рейтингу (deltaRR)\nта статус рангу (tierStatus) за RatingPolicy;
:Повернути 200 OK (RankCalculationResponse);

|match-analytics-service|
:Створити доменну сутність Match\nта перевірити бізнес-інваріанти;
:Викликати REST POST /api/v1/rosters/{rosterId}/archive\n(Authorization: Bearer <JWT>);

|roster-service|
:Змінити стан ростеру: LOCKED -> ARCHIVED;
:Повернути 204 No Content;

|match-analytics-service|
:Відкрити транзакцію БД та передати дані на запис;

|analytics_db|
:Виконати INSERT INTO matches\nта INSERT INTO match_players;

if (Результат транзакції БД) then ([помилка збереження в БД])
  :Виконати Rollback транзакції;
  |match-analytics-service|
  :Запустити компенсацію Saga:\nREST POST /api/v1/rosters/{rosterId}/unarchive;
  |roster-service|
  :Відновити стан ростеру: ARCHIVED -> DRAFT;
  :Повернути 204 No Content;
  |match-analytics-service|
  :Сформувати відповідь 500 Internal Server Error\n(PERSISTENCE_FAILED);
  |Frontend SPA (Client)|
  :Отримати 500 Internal Server Error\n(помилка збереження матчу);
  stop
else ([успішний запис])
  |analytics_db|
  :Виконати Commit транзакції;
endif

|match-analytics-service|
:Сформувати 200 OK (MatchSubmissionResponse:\nmatchId, deltaRR, tierStatus);

|Frontend SPA (Client)|
:Відобразити дельту рейтингу (deltaRR)\nта оновити статус ростеру на ARCHIVED;
stop
@enduml
```
