# ADR 004 — Об'єднання rank-calculator-service із match-analytics-service

**Статус:** Proposed  
**Дата:** 2026-12-08  
**Автор:** Єлизавета Сюмаченко (syumachenko.yelyzaveta@vu.cdu.edu.ua)  
**Область:** архітектура мікросервісів, межі сервісів, Cloud Run, продуктивність, DDD

---

## Контекст (Context)

У поточній трисервісній архітектурі Valorant Tactical Hub розгорнуто три окремі Micronaut-контейнери в Google Cloud Run (`europe-west3`, `min-instances=0`, `--cpu-boost`, JVM `-Xms64m -Xmx256m`):

- `roster-service` (БД `roster_db` у Neon PostgreSQL) — керування складом ростеру та життєвим циклом (`DRAFT` → `LOCKED` → `ARCHIVED`);
- `match-analytics-service` (БД `analytics_db` у Neon PostgreSQL) — оркестрація фіксації матчу (`POST /api/v1/matches/submit`) і збереження історії матчів;
- `rank-calculator-service` (stateless, без БД) — обчислення зміни рейтингу `deltaRR` та статусу рангу `tierStatus` через єдиний внутрішній ендпоінт `POST /internal/v1/calculate-rating`.

Під час розгортання та тестування системи у хмарному середовищі виявлено, що виділення `rank-calculator-service` в окремий мікросервіс утворює класичний антипатерн надмірної декомпозиції (_nanoservice_):

1. Бізнес-логіка сервісу зведена до однієї детермінованої формули в `RatingPolicy.defaultCompetitivePolicy(MatchStats)` (~15 рядків чистої арифметики без стану, зовнішніх API чи бази даних).
2. Єдиним клієнтом `rank-calculator-service` є `match-analytics-service` (`RankCalculatorClient`), який синхронно викликає його в середині сценарію `MatchController.submitMatch(...)`.
3. Через `min-instances=0` у Cloud Run невикористовувані контейнери засинають. Фронтенд при завантаженні прогріває (`prewarmCloudServices()`) лише `roster-service` і `match-analytics-service`, оскільки не має знати про внутрішній `RANK_CALCULATOR_URL`. У результаті перший виклик `POST /api/v1/matches/submit` після простою провокує непередбачуваний холодний старт третього JVM-контейнера.

---

## Рішення (Decision)

Пропонується об'єднати **`rank-calculator-service`** із **`match-analytics-service`**, перетворивши розрахунок рейтингу на внутрішній доменний модуль у складі `match-analytics-service`:

```
Було (3 сервіси, 2 синхронні мережеві виклики з match-analytics-service):
  match-analytics-service ──HTTP/JSON──▶ roster-service (roster_db)
                          ──HTTP/JSON──▶ rank-calculator-service (stateless)

Пропонується (2 сервіси, локальний виклик доменної політики):
  match-analytics-service [domain: RatingPolicy] ──HTTP/JSON──▶ roster-service (roster_db)
```

### Нові межі сервісів та модульна структура

1. **Перенесення домену:** інтерфейс `RatingPolicy` (разом із `MatchStats`, `CalculationResult` і `defaultCompetitivePolicy`) переноситься в пакет `ua.cdu.edu.fotius.fspm.valorant.analytics.domain`. Інтерфейс `@FunctionalInterface` зберігається як чітка внутрішня межа на випадок майбутнього ускладнення формули.
2. **Виклик без HTTP:** `MatchController.submitMatch(...)` викликає `ratingPolicy.calculate(...)` напряму in-process замість мережевого виклику `rankClient.calculateRating(...)`.
3. **Перенесення валідації:** правила обмеження вхідних даних із `RankController` (`@Min`/`@Max` для `roundMargin`, `kills`, `deaths`, `assists`, `combatScore`, а також бізнес-правило `deaths > 24` → `IMPOSSIBLE_MATCH_STATS`) переносяться до `MatchSubmissionRequest` та `MatchController` у `match-analytics-service`.

### Контракти взаємодії та зберігання даних

- **Публічні контракти не змінюються:** зовнішній REST API `POST /api/v1/matches/submit`, формат відповіді `MatchSubmissionResponse(matchId, deltaRR, tierStatus)` і `GET /api/v1/matches/history/{playerId}` залишаються ідентичними для фронтенду та `roster-service`.
- **Внутрішній контракт видаляється:** `POST /internal/v1/calculate-rating`, `RankCalculatorClient` у `match-analytics-service` та окремі DTO `RankCalculationRequest` / `RankCalculationResponse` ліквідуються; з `application.yml` видаляється конфігурація `rank.calculator.url`.
- **Зберігання даних без змін:** оскільки `rank-calculator-service` не мав власної БД (`database: "N/A"` у `HealthController`), схема Database-per-Service у Neon PostgreSQL (`roster_db` + `analytics_db`) та міграції Flyway (`V1__create_analytics_schema.sql`) залишаються незмінними.

---

## Архітектурний аналіз рішення

### 1. DDD Bounded Contexts та темп змін (Volatility)

- **Спільний контекст і єдина мова (Ubiquitous Language):** розрахунок зміни рейтингу (`deltaRR`, `tierStatus`) не формує окремого Bounded Context. Він оперує тими самими поняттями матчу та статистики гравця (`isWin`, `roundMargin`, `kills`, `deaths`, `assists`, `combatScore`, `isAfk`), що й сабміт матчу та таблиця `match_players` в `analytics_db`.
- **Спільний темп змін (Coupled Volatility):** формула `defaultCompetitivePolicy` змінюється рідко, але будь-яке розширення моделі статистики (наприклад, додавання першого вбивства чи шкоди за раунд) зараз вимагає синхронної зміни одразу в трьох місцях — у `MatchSubmissionRequest`, `RankCalculatorClient.RankCalculationRequest` і `RankController.RankCalculationRequest` із необхідністю узгодженого релізу двох контейнерів. Поєднання прибирає дублювання моделей без втрати модульності коду.

### 2. Модель масштабованості Scale Cube (осі X, Y, Z)

- **Вісь X (горизонтальне клонування інстансів):** у поточній системі `match-analytics-service` та `rank-calculator-service` масштабуються строго у співвідношенні `1:1` на кожен `POST /api/v1/matches/submit` (інших споживачів у `rank-calculator-service` немає). Окреме масштабування `rank-calculator-service` (`max-instances=3`) не дає практичної вигоди, оскільки обчислення `deltaRR` займає наносекунди CPU в межах уже активного інстансу `match-analytics-service`.
- **Вісь Y (функціональний поділ):** декомпозиція по осі Y виправдана, коли сервіси мають суттєво різний профіль навантаження або незалежні ресурси. Виділення 15-рядкової чистої функції призвело до надмірної гранулярності: накладні витрати на серіалізацію JSON, TLS-з'єднання та HTTP-маршрутизацію в рази перевищують вартість самого обчислення.
- **Вісь Z (партиціонування даних):** не застосовується до `rank-calculator-service` через повну відсутність стану та бази даних; партиціонування даних і надалі визначається виключно межами `roster_db` та `analytics_db`.

### 3. Мережеві витрати, відмовостійкість та холодний старт

- **Усунення мережевого стрибка:** кількість синхронних міжсервісних HTTP-викликів під час `POST /api/v1/matches/submit` зменшується з 3–4 (запит до `roster-service` + запит до `rank-calculator-service` + архівація/компенсація у `roster-service`) до 2–3, що знижує затримку запиту і прибирає ризик мережевої відмови на кроці розрахунку.
- **Усунення каскадного холодного старту:** при `min-instances=0` у Cloud Run зникає окремий 4–6-секундний Cold Start JVM для третього контейнера, який не покривався клієнтським `prewarmCloudServices()`.
- **Спрощення відмовостійкості:** відпадає потреба в `@Retryable(attempts = "3", delay = "1s", multiplier = "2.0")` на `RankCalculatorClient` та тайм-аутах `read-timeout: 25s` для цього виклику. Крім того, усувається поточна прогалина в `MatchController`, де `rankClient.calculateRating(...)` (на відміну від `rosterClient`) не був обгорнутий у спеціалізований `try/catch` і міг повертати необроблену клієнтську помилку при збої мережі.

### 4. Когнітивне навантаження та операційна складність

- **Модулі та репозиторій:** кількість Gradle-сервісів зменшується з 3 до 2 — зникає цілий підпроєкт `rank-calculator-service` (`Application.java`, `RankController`, `HealthController`, `application.yml`, `logback.xml`, тестовий набір контролера).
- **CI/CD та конфігурація деплою:** в Artifact Registry (`cnu-repo`) збирається й зберігається на 1 Docker-образ менше (`./gradlew jib`); у `Makefile` (ціль `deploy-cloud`) зникають крок `[1/4]` та змінні середовища `RANK_URL`, `RANK_CALCULATOR_URL`, `RANK_SERVICE_URL`; команда підтримує 2 сервіси Cloud Run замість 3 за незмінної кількості баз даних (2 БД у Neon).

---

## Наслідки (Trade-offs)

### Переваги (+)

- **Менша затримка та відсутність каскадного Cold Start:** розрахунок рейтингу виконується локально за субмілісекундний час без пробудження окремого Cloud Run інстансу.
- **Простіша оркестрація та менше точок відмови:** у `POST /api/v1/matches/submit` зникає синхронна залежність на сторонній HTTP-сервіс, повтори `@Retryable` та ризик розбіжності DTO.
- **Зменшення операційних витрат і часу деплою:** менше контейнерів у `cnu-repo`, простіший `Makefile` і нижче когнітивне навантаження для розробників.
- **Збереження архітектурної чистоти:** завдяки `@FunctionalInterface RatingPolicy` логіка формули лишається ізольованою на рівні домену і легко покривається швидкими unit-тестами без підняття HTTP-сервера.

### Компроміси та мінуси (-)

- **Неможливість незалежного масштабування чи заміни стеку:** якщо в майбутньому алгоритм розрахунку MMR перейде на важку ML-модель (наприклад, на Python/GPU або аналіз телеметрії по раундах), розрахунок доведеться знову виносити в окремий сервіс.
- **Спільний домен відмов (Failure Domain) і цикл релізів:** оновлення формули `RatingPolicy` потребує перезбірки й передеплою `match-analytics-service`, а критичний збій у розрахунку впливає на той самий JVM-процес, що й історія матчів.
- **Необхідність акуратної міграції валідації:** під час реалізації потрібно не забути перенести обмеження `@Min`/`@Max` та перевірку `deaths > 24` з `RankController` у `MatchController`, щоб не послабити контрактну валідацію.

---

## Критерії перегляду рішення (Re-extraction Triggers)

Рішення про злиття залишається доцільним, доки виконуються поточні умови проєкту. Повторне виділення `rank-calculator-service` слід ініціювати лише за появи хоча б одного з чинників:

1. З'являється другий незалежний споживач розрахунку рейтингу (наприклад, batch-перерахунок сезону або зовнішній webhook-сервіс).
2. Модель рейтингу починає вимагати іншого технологічного стеку або профілю ресурсів (Python ML-інференс, інтенсивні CPU/RAM обчислення).
3. Частота змін формул балансу рейтингу починає суттєво перевищувати частоту змін самого `match-analytics-service`.

---

## Пов'язані рішення (Related)

- `docs/00-gcp-deploy-design.md` — базовий дизайн розгортання в GCP
- `docs/01-matches-submit.md` — опис процесу фіксації матчу та компенсуючої саги
- `docs/02-cloud-architecture.md` — ADR 002: поточна трисервісна архітектура Cloud Run + Neon + Firebase
- `match-analytics-service/src/main/java/ua/cdu/edu/fotius/fspm/valorant/analytics/infrastructure/rest/MatchController.java` — поточний оркестратор сабміту матчу
- `rank-calculator-service/src/main/java/ua/cdu/edu/fotius/fspm/valorant/rank/domain/RatingPolicy.java` — доменна формула розрахунку рейтингу
