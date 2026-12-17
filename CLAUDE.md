# EduTrack — Guía para Claude

Plataforma web de gestión integral de instituciones educativas (asistencia, eventos, licencias, estructura académica, Moodle, biometría, reportes).

**Producción:** https://edutrack-uy.com/
**Local:** http://localhost:3000 (frontend) / http://localhost:4000 (API)

---

## Stack

| Capa | Tecnología |
|------|------------|
| Frontend | Next.js 14 App Router, TypeScript, Tailwind |
| Backend | Node 20, Express, Prisma ORM, PostgreSQL |
| Identidad | Keycloak (OIDC) + patrón BFF (sesiones en Redis) |
| Tests | Vitest (backend + frontend unit), Playwright (e2e) |
| CI | GitHub Actions (ci.yml, sonar.yml, deploy.yml) |
| Infra local | `docker-compose.yml` |
| Infra cloud | `docker-compose.cloud.yml` |

---

## Arranque local

```bash
cp .env.compose.example .env
docker compose up -d --build
```

El backend corre `prisma db push --skip-generate` automáticamente al arrancar (ver `backend/docker-entrypoint.sh`). **No hay `migrate deploy`**; el proyecto usa `db push` (sin tabla `_prisma_migrations`).

> **Un `@unique` nuevo sobre una tabla con datos necesita SQL previo.** En producción `db push` corre
> sin `--accept-data-loss` y rechaza agregar ese UNIQUE: no aplica nada del esquema y el código nuevo
> falla. El DDL va idempotente en `prisma/migrations/<fecha>_<nombre>/migration.sql` (con los nombres
> de índice que genera Prisma; verificar con `prisma migrate diff`) y se agrega a `npm run db:prepush`,
> que el entrypoint corre **antes** de `db push`. `db:optimize` corre en segundo plano: no sirve para esto.

URLs locales:

| Servicio | URL |
|----------|-----|
| Frontend | http://localhost:3000 |
| Backend API | http://localhost:4000 |
| Keycloak | http://localhost:8089 |

---

## Estructura del repo

```
backend/                       # API Express + Prisma
  src/
    routes/                    # Endpoints Express (un archivo por dominio)
    services/                  # Lógica de negocio
    integrations/
      moodle/                  # Sincronización EduTrack→Moodle
      zkteco/                  # Biometría ZKTeco iclock
    auth/                      # Keycloak BFF, sesiones Redis
    db/                        # Prisma client singleton
  prisma/
    schema.prisma              # Fuente de verdad del esquema
    migrations/                # Solo documentación (no se ejecutan con migrate deploy)
frontend/web/                  # Next.js App Router
  src/app/                     # Pages y layouts (admin, staff, teacher, student, auth)
keycloak/                      # Realm JSON + tema login
docs/                          # Documentación técnica
scripts/                       # Backup, restore, seed, deploy helpers
```

---

## Comandos frecuentes

```bash
# Backend
cd backend
npm run dev              # servidor local con hot-reload
npm run test             # vitest (unit)
npm run test:coverage    # genera coverage/lcov.info
npm run typecheck        # tsc --noEmit (usa ./node_modules/.bin/tsc, no npx tsc)
npm run prisma:studio    # Prisma Studio en :5555

# Frontend
cd frontend/web
npm run dev
npm run test
npm run typecheck
npm run test:e2e         # Playwright

# Compose
docker compose logs -f auth web
docker compose down
docker compose up -d --build auth  # rebuild solo el backend
```

> **Importante:** usar `./node_modules/.bin/tsc --noEmit` en el backend, no `npx tsc` (npm puede resolver el paquete `tsc@2.0.4` obsoleto).

---

## Base de datos

- Motor: PostgreSQL 16
- ORM: Prisma con `db push` (no migrate)
- Esquema: `backend/prisma/schema.prisma`
- Modelos principales: `User`, `SchoolYear`, `Course`, `CourseOffering`, `CourseOrientation`, `Subject`, `SubjectCourseAssignment`, `Student`, `StudentEnrollment`, `Event`, `Substitution`, `Attendance`, `MedicalLeave`, `MoodleObjectMap`, `MoodleEnrolmentMap`, `MoodleSyncTask`, `BiometricDevice`, `BiometricPunch`, `SystemSettings`

> **El login vincula por `User.keycloakId` (el `sub`), nunca por username.** El email sólo vincula una
> vez, a usuarios todavía sin `keycloakId` (el arranque los rellena con `backfillKeycloakLinks`). Email
> y username los edita el usuario en la consola de Keycloak: buscar por ellos es tomar cuentas ajenas.
> Toda alta que crea la cuenta en Keycloak guarda el vínculo con `linkKeycloakAccount`.

> **Nombre y correo de Mi perfil se guardan primero en Keycloak** (`syncAccessIdentity`, `PUT
> /auth/profile`): cada ingreso copia los de Keycloak a `User`, así que guardados sólo acá volvían a
> los anteriores al entrar de nuevo. Si Keycloak no los toma, no se guarda nada y se dice (503, nunca
> 502). El usuario se muestra bloqueado: sale del nombre al crear la cuenta y no se cambia desde ahí.

> **El alta nunca toma una cuenta de Keycloak existente** (`createKeycloakUser` con `isAppAccount`).
> Antes, ante el mismo correo, reutilizaba esa cuenta y le ponía la contraseña de quien se
> registraba: con el correo de otro era quedarse con su cuenta. Si es de un usuario de EduTrack, 409
> (`KEYCLOAK_EMAIL_IN_USE`); si quedó huérfana, se borra y se crea limpia.

> **Contraseña y Google entran a la misma cuenta.** Quien se registró con contraseña: el primer
> «Continuar con Google» con su correo pide la contraseña una vez para vincular (flujo
> `edutrack first broker login`, que crea `keycloak-apply-realm-settings.sh` sin el paso de correo de
> Keycloak: con el SMTP del realm fallando cortaba en "Falló el envío del email"). Quien no tiene
> contraseña (las altas de Administración nacen sin) la crea ahí con "Olvidé mi contraseña". También
> vincula desde Mi perfil con "Vincular con Google"
> (`kc_action=idp_link:google` + `prompt=login`; sirve aunque su Gmail sea otro). Quien se registró
> con Google: crea su contraseña en Mi perfil o con "Olvidé mi contraseña" (correo de EduTrack, que a
> una cuenta sin contraseña le dice "Creá tu contraseña"). El secreto de Google va sólo en el `.env`
> (`GOOGLE_CLIENT_SECRET`): el realm del repo es público y trae un texto de ejemplo, que el deploy no
> sube. `scripts/keycloak-audit-login.sh` muestra (sólo lectura) cómo está el realm vivo.

> **El `?v=` de los recursos del tema de Keycloak es el hash de su contenido**
> (`keycloak/themes/edutrack/login/theme.properties`; `keycloak-theme.test.ts` lo exige y dice el
> valor). Cloudflare guarda cada URL 30 días: con un `?v=` sin cambiar, "Olvidé mi contraseña" siguió
> llevando a la recuperación de Keycloak (sin correo) en vez de a la de EduTrack. Y Keycloak sirve una
> copia comprimida de cada CSS/JS (`data/tmp/kc-gzip-cache`) que no ve los cambios y sobrevive a
> `restart`: el deploy la vacía al cambiar el tema (`keycloak_restart_for_theme`) y al final
> `scripts/keycloak-verify-theme.sh` exige que lo servido sea lo del commit. Esa copia sólo sale si
> `gzip` es la primera codificación pedida (como Cloudflare): un `curl --compressed` lee el disco.

> **El registro público (`POST /auth/register`) nunca da ADMIN.** Un ADMIN nace únicamente del
> bootstrap; nunca agregarlo al esquema del registro (la lista de usuarios oculta a los ADMIN, así que
> una cuenta así ni se ve). Dirección, Adscripto y Secretaría sí se piden, y ven datos de todo el
> centro: "Aprobar" nombra el perfil y dice qué ve (`approvalConfirmMessage`). Quien edita usuarios
> sin ser ADMIN (Secretaría) no se cambia su propio perfil (`OWN_ROLE_CHANGE`) ni toca la cuenta de
> Administración (pide `profiles.manage`). El registro tiene su propio rate limit por IP y
> sus errores no enumeran los perfiles válidos. `keycloak-apply-realm-settings.sh` apaga en cada
> deploy el password grant de los clientes públicos del realm (`admin-cli`).

> **El cliente `edutrack-web` lo fija el deploy, no el realm del repo.** `keycloak-apply-realm-settings.sh`
> le pone exactamente `KEYCLOAK_REDIRECT_URI`, el origen del front y su logout (las listas se
> reemplazan: el import traía comodines `https://*/…` que entregaban el código de ingreso a
> cualquier sitio), le apaga la cuenta de servicio y le sube `KEYCLOAK_CLIENT_SECRET` del `.env`.
> En producción ese secreto llegó a ser el `…-change-me` del repo: `validate-production-routes.sh`
> frena el deploy si `KEYCLOAK_CLIENT_SECRET`, `JWT_SECRET` o `KEYCLOAK_ADMIN_PASSWORD` son de
> ejemplo o cortos. Nunca volver a darles un valor por defecto en `docker-compose.cloud.yml`.

> **Las sesiones simultáneas se permiten a propósito** (justificación en
> `docs/CIBERSEGURIDAD_CONTINUIDAD.md`, "Sesiones simultáneas"): ingresar no echa a nadie. Mi perfil
> lista las sesiones y cierra las de otros dispositivos (`/auth/account/sessions*`, con ingreso de
> menos de 10 min). Cerrarlas es **primero en Keycloak** (`logoutOtherKeycloakSessions`, conserva el
> `sid` del token) y después en Redis: sólo con Redis, el otro navegador vuelve a entrar por SSO.

> **El backend pide un solo token de admin a Keycloak y lo reutiliza** (`getAdminToken`). Un login
> del admin de `master` por consulta, en paralelo, lo bloquea la protección contra fuerza bruta
> (`user_temporarily_disabled`): el perfil mostraba "no pudimos consultar".

> **La IP del cliente es `clientIp(req)` (`src/lib/client-ip.ts`).** Nunca el primer valor de
> `X-Forwarded-For`: lo escribe el cliente. `trust proxy` sólo cree en el salto inmediato y privado
> (nginx), así `req.ip` es la IP real. La usan auditoría, rate limit y las IPs permitidas de lectores.

> **Los lectores iClock (`/iclock/*`) no se autentican**: sólo los distingue `admsSerial` + la IP.
> Un lector sin `allowedIps` no recibe marcas, y el `code` no identifica a un reloj. Con IP dinámica,
> `allowedIps` lleva el nombre DDNS que actualiza el router (`lib/allowed-sources.ts`: se resuelve
> al recibir el pedido, caché de 30 s y vuelve a resolver si la IP no coincide; si no resuelve, no
> entra). Nunca volver a "lista vacía = cualquiera" ni aceptar rangos enteros de un proveedor.
> `*` acepta cualquier IP (sólo el número de serie, impreso en el equipo, distingue al reloj): es
> una decisión explícita de un lector que cambia de red (el `F22`, «ZKTeco F22», el único lector:
> el liceo de prueba ya no siembra un reloj de portería ni ficha sus marcas simuladas).
> El reloj sólo habla HTTP, en el 80, y casi siempre configurado con la **IP** del servidor. El
> firewall del droplet (`/usr/local/sbin/edutrack-cf-firewall.sh`, fuera del repo) deja el 443 sólo
> a Cloudflare y abre el 80 directo a lo que diga `/etc/edutrack/adms-allow.conf` (hoy
> `0.0.0.0/0`: el reloj cambia de router); en nginx sólo las rutas del reloj del 80 no
> exigen `$cf_ok` (con límite `reloj`, 20/min por IP, burst 5): todo lo demás del 80 sin Cloudflare es 444. El backend limita el cuerpo a 256 KB y a 500 ATTLOG por pedido, rechaza marcas futuras (>5 min) o de más de 30 días, y emite logs de una línea para Wazuh. Por el dominio también llega: en Cloudflare "Always Use HTTPS" está **apagado**
> y una Single Redirect manda todo a HTTPS salvo `/iclock/*`, `/cdata`, `/getrequest`, `/registry`
> y `/devicecmd`. Del 3/10 al 15/11 no llegó nada: la IP del liceo cambió y nginx empezó a exigir
> `$cf_ok` en esas rutas.

> **`/biometric/adms-ingest` se monta antes que la vinculación biométrica** (`app.ts`). El router
> de vinculación pide sesión a todo `/biometric` (`r.use(authGuard)`): montado primero, le
> contestaba "No autorizado" a cualquier lector, con secreto o sin él (pasó de mayo a noviembre de
> 2026). Un router con `r.use(authGuard)` nunca va delante de rutas públicas de su mismo prefijo;
> `app.integration.test.ts` prueba el montaje real.

> **Toda escritura con `Origin` tiene que venir del front** (`middlewares/origin-check.ts`, montado
> antes de los parsers). `SameSite=Lax` no alcanzaba: la cookie va al dominio padre y
> `moodle.edutrack-uy.com` es "el mismo sitio". La lista es la de CORS (`lib/allowed-origins.ts`);
> sin `Origin` pasa (lectores, scripts, SSR) y `Origin: null` se corta. Exentos: `/auth`, `/iclock`,
> `/biometric/adms-ingest` y `/security/csp-report`. Un endpoint nuevo que reciba POST de algo que
> no es el front (un webhook) va en `EXEMPT_PREFIXES`, con su motivo.

> **Ingresos y cierres de sesión quedan en la auditoría** (`auditLogin`, `auditLoginFailure` y
> `AUTH_LOGOUT` en `routes/auth-keycloak.ts`). La contraseña incorrecta nunca llega a EduTrack: la
> rechaza Keycloak, y el fallo que se audita es el de la vuelta (`ACCOUNT_LINK_CONFLICT`,
> `OIDC_ERROR`), nunca uno con `state` ajeno (cualquiera podría llenar la tabla). Con Google sólo
> se sabe si el ingreso se pidió desde EduTrack (`?provider=google`); elegido en la pantalla de
> Keycloak es un `AUTH_LOGIN_SUCCESS` («Inicio de sesión»). Vincular Google desde Mi perfil no
> cuenta como ingreso.

> **La matrícula y las descargas quedan auditadas, sin datos personales.** Alta, cambios y baja de
> estudiantes (`STUDENT_*`), sus adecuaciones (`STUDENT_ACCOMMODATION_*`) y toda exportación
> (`DATA_EXPORTED` con `recordDataExport`: reportes, libretas, boletines). La metadata lleva ids,
> nombres de campo y formato: nunca nombre, cédula, contacto, el resumen de una adecuación ni su
> enlace (`admin-students.routes.test.ts` lo exige). Las descargas de la libreta pasan todas por
> `sendBuffer` (`routes/gradebook.ts`), que audita: no mandar un archivo por otro camino.

> **El backup es restic** (`scripts/backup_all_restic.sh`, cron de root, cifrado, a Cloudflare R2
> y copia en testing; `docs/BACKUP_RESTIC_R2.md`). `backup_pg_offsite.sh` es el esquema viejo.
> El cron llama a los scripts directo: **tienen que quedar ejecutables en git** (`100755`); el
> deploy hace `git reset --hard`, y con `100644` el backup deja de correr sin avisar (pasó el
> 12/11/2026). `check_backup_status.sh` avisa a Wazuh y publica la métrica de la alerta de Grafana
> "backup atrasado" (más de 30 h, sale por Telegram).

> **Next 14 tiene CVE abiertas aceptadas hasta el 31/01/2027** (`.trivyignore`, con `exp:`): el
> arreglo es Next ≥ 15.5.28 (React 19). Mientras tanto `/_next/image` está cerrado en nginx (RCE
> sin autenticar en el optimizador): **no usar `next/image`** ni abrir esa ruta antes de migrar.
> Vencida la fecha, Trivy corta el deploy.

> **Borrar físicamente sólo lo que no tiene historial.** Estudiantes con notas, asistencias, cuotas
> pagas o seguimiento (adecuaciones, justificativos, juicios de reunión, previas, conducta:
> `STUDENT_HAS_HISTORY`, el seguimiento sumado en `followUpRecords` para no revelar una adecuación
> a quien no las ve), ciclos con libretas y orientaciones en uso (se desactivan) no se
> borran: las cascadas se llevaban escolaridad, listas y libretas. `DELETE /events/purge-all` y
> `/attendance/purge-all` son herramientas de pruebas (`isAdminTestingToolsEnabled`) y, como
> `/admin/testing`, piden además `profiles.manage`: Secretaría configura el sistema y borra agenda y
> asistencia, pero vaciar datos de pruebas es sólo de Administración.

> **Un usuario nunca se borra: se da de baja.** No hay `DELETE /admin/users/:id` (se sacó el
> 17/12/2026): aunque no tuviera clases ni marcas, borrar dejaba sin autor la auditoría, las
> correcciones de notas, los visados, las marcas cargadas a mano y los justificativos (32 relaciones
> en `SetNull`), y se llevaba en cascada sus tipos de evaluación (las evaluaciones cambiaban de
> columna), sus incidentes y su vínculo de huella. No volver a agregarlo. Rechazar una solicitud
> (`POST /admin/users/:id/reject`) sí borra, y sólo cuentas sin aprobar y sin actividad.
> **Nadie se da de baja ni se pasa a pendiente a sí mismo** (`OWN_ACCOUNT_STATUS`), y **una cuenta
> aprobada de Secretaría, Dirección o Adscripción la da de baja, la pasa a pendiente o le cambia el
> perfil sólo Administración** (`MANAGEMENT_ACCOUNT_ADMIN_ONLY`, `identity/account-status-guard.ts`):
> Secretaría también edita usuarios y entre pares podían dejarse afuera; el perfil va incluido porque
> pasarla a Docente y darla de baja era la misma baja en dos pasos. Una solicitud pendiente se revisa
> como siempre. La pantalla de Usuarios no ofrece lo que esto rechaza (`accountLock`,
> `lib/admin/user-confirmations.ts`), y sus confirmaciones son `ConfirmDialog`, nunca `confirm()` ni
> `prompt()` del navegador.
> **Dar de baja conserva lo pasado y cancela lo que viene** (`services/user-deactivation.ts`, al pasar
> a inactivo en `PUT /admin/users/:id`): sus series terminan hoy, lo que empezaba desde mañana se
> cancela, sus suplencias futuras se borran (sin dejar falta al titular) y su huella deja de marcar.
> Sin eso, cada clase de quien se fue contaba como ausencia. La pantalla lo explica antes con
> `GET /admin/users/:id/deactivation-impact`; dar de alta de nuevo no lo devuelve.

> **Dos sistemas de asistencia distintos.** `Attendance` es del **personal** (`userId → User`, marcas biométricas). El pase de lista estudiantil vive en `StudentAttendanceSession` / `StudentAttendanceEntry` / `StudentAttendanceJustification`, con su propio enum `StudentAttendanceStatus`. No mezclarlos: una consulta sobre `Attendance.status` nunca debe contar alumnos.

> **Cubrir a un docente por un período funciona igual con o sin licencia** (`services/leave-coverage.ts`,
> `components/admin/substitutions/CoveragePanel.tsx`): Licencias → «Suplencias» (se abre solo al
> crear la licencia de un docente) o Agenda → «Suplencia por período» (sin licencia: un docente, un
> curso y materia o una sola clase de ese curso y materia; período con el calendario de rango y motivo). Lista sus clases de esos días y asigna suplente, período y
> días por clase: cada día es un `createSubstitution`, así que la clase queda suplida, el suplente
> marca y pasa la lista, entra a la libreta y a Moodle por ese tiempo, y recibe un aviso. Lo único
> que cambia con licencia: la suplencia la recuerda (`Substitution.medicalLeaveId`) y al titular la
> ausencia le cuenta justificada; sin licencia, sin justificar. Acortar o dar de baja la licencia borra sus suplencias
> que todavía no pasaron (`releaseLeaveCoverage`); las pasadas quedan. El calendario marca «Suplida».

> **La marca del personal la pone el reloj; a mano, sólo Secretaría.** Nadie marca su propia
> asistencia: se sacó `POST /attendance/register` y `attendance.create` está en
> `RETIRED_PERMISSION_CODES` (13/12/2026). No devolverlos "por si falla el reloj". Si el reloj no
> tomó a alguien, Secretaría o Administración (`attendance.update` `all`) lo cargan, si quieren, en
> Asistencia del personal → «Registrar marca» (`POST /attendance/manual-mark`,
> `services/attendance/manual-mark.ts`): hora real, motivo obligatorio, sólo clases que existieron
> ese día, hasta 30 días atrás (lo mismo que acepta el reloj), ni con licencia ni en feriado, y al
> titular de un día cubierto no (la marca es del suplente). Queda con `manualRecordedAt`, quién y
> por qué, nota «Cargada a mano: …» (sale en la liquidación), auditada
> (`ATTENDANCE_MANUAL_RECORDED`) y a la vista del docente. Es opcional: sin marca, la clase es
> ausencia. **El reloj manda:** si después llega su marca para ese turno, toma la fila
> (`adoptManualMarkForReaderPunch`, `ATTENDANCE_MANUAL_REPLACED_BY_READER`). Una ausencia sin marca
> del reloj no pasa a presente con «Editar» (`PRESENCE_NEEDS_MARK`): se carga la marca.

> **«Mis asistencias» cuenta lo propio y abre en el ciclo lectivo.** `/attendance/summary` trae
> `ownStats` (sin las clases que cubrió como suplente: en `stats` suman a esperadas y presentes) y
> `coverage`; `GET /attendance/my-school-year` da el rango del ciclo activo. Cada número dice de
> cuántos sale, y una clase con suplente es "Ausencia con suplente", no una falta en rojo.

> **Los días no laborables se guardan uno por fila y se manejan por período**
> (`services/non-working-days.ts`, `components/admin/licenses/NonWorkingDaysPanel.tsx`). Todo lo que
> los consulta pregunta por un día, así que el período no tiene tabla: la pantalla junta los días
> seguidos con el mismo tipo, motivo y notas (`groupNonWorkingDays`, salteando fines de semana), y
> `saveNonWorkingRange` los guarda en una transacción, sin pisar otro motivo sin confirmar
> (`DAYS_ALREADY_MARKED`). El día de una fila es su **día UTC**: buscarlo por franja
> (`findNonWorkingDayForDate`, `loadNonWorkingYmds`), nunca por igualdad. El seed los escribía a las
> 03:00 UTC, la búsqueda era a las 00:00 exactas y ningún feriado sembrado se reconocía (hasta el
> 17/12/2026). Tampoco convertirlo a Uruguay: las 00:00 UTC son la víspera.

> **Asistencia del personal rearma todo el ciclo en cada carga.** Las ausencias sin marca no se
> guardan: `/attendance/all` y `/stats` (y Mis asistencias y la liquidación) expanden las clases con
> `getPlannedInstances`. Ahí nada de conversiones de zona horaria por día ni por marca: van una vez
> por evento o por día civil (eran 0,8 s por llamada con ~160 series). `/all` pagina con columnas
> sueltas y trae persona y evento sólo de la página, y `/all` y `/stats` comparten el cálculo en
> curso (`shareInFlight`, `lib/in-flight.ts`). Cada conteo de `/stats` va **dentro** del filtro
> (`withinFilter`, un `AND`): con `{ ...where, status }` el estado del conteo pisaba el del filtro y
> con "Estado: Tarde" la tasa de presencia llegó a 803 %.

> **Cancelar o eliminar una serie que ya tuvo clases no se lleva su pasado**
> (`services/events/series-removal.ts`, en `PUT /events/:id/cancel` y `DELETE /events/:id`).
> `getPlannedInstances` deja afuera todo lo cancelado, con su historia: cancelar en octubre una
> serie de marzo borraba de la asistencia del personal y de la liquidación las clases dadas (y las
> ausencias de quien no vino). Ahora se corta como una edición (`splitEventDefinitionForEdit`): la
> versión actual termina el último día que ya tuvo clase (hoy, o ayer si la de hoy no empezó) y lo
> que viene pasa a una versión nueva **cancelada** que «Reactivar» devuelve; Moodle la trata como
> cualquier serie reemplazada o cancelada (30 días de gracia). Sus cambios de un día y suplencias de
> ahí en adelante se cancelan, como al dar de baja a alguien. Lo que no empezó se cancela entero; lo
> que ya pasó entero también, pero la Agenda lo avisa antes (`GET /events/removal-preview`, el
> diálogo de `lib/admin/event-removal.ts`): sale de la asistencia y es sólo para lo cargado por
> error. La edición no cancela (`USE_CANCEL`): el estado «Cancelado» pasaba la serie entera. Las
> versiones de una serie tienen el mismo inicio: el calendario del cliente respeta `effectiveFrom` /
> `effectiveUntil` (`event-occurrences.ts`), si no cada día sale repetido.

> **Los avisos de gestión van por permiso, no por rol** (`usersWithPermission`,
> `services/notifications/recipients.ts`). «Docente no presente en aula» va a quien tiene
> `attendance.update` `all` (Secretaría y Administración): buscado por rol ADMIN le llegaba sólo a la
> cuenta del sistema.

> **Los indicadores del personal comparan con el período anterior sin acotarlo al ciclo**
> (`/analytics/dashboard`): un rango de marzo a octubre se compara con julio–febrero, que cae en el
> ciclo de antes. Acotado al ciclo elegido daba todo 0 y la variación era el valor mismo (+88,93 p.p.).
> Sin clases en el período anterior no hay variación (`comparison: null`): nunca contra cero.

> **Las notas viven en `GradeBook*`, no en Moodle.** EduTrack es la fuente de verdad de las calificaciones; Moodle se **importa**, y lo único que EduTrack le escribe es la corrección de una nota importada (ver Libreta). Los valores se guardan en centésimos como `Int` (un 8 es `800`), igual que `amountCents` — nunca `Float` ni `Decimal`.

> **El liceo de prueba sigue funcionando después del seed** (`prisma/simulate-liceo.ts`). Sin él,
> desde el corte de `seed-liceo-basico` nadie marca ni pasa lista, y Asistencia del personal (que
> expande las clases) cuenta cada clase nueva como ausencia. El timer `edutrack-simulate-liceo`
> (`deploy/systemd/install-simulate-liceo.sh`, cada 5 min) marca en el reloj, pasa listas, pone
> faltas, suplencias, licencias y justificativos, con las probabilidades del seed. Sólo agrega lo
> que ya pasó, con ids y azar derivados de cada ocurrencia (idempotente), y sólo a cuentas
> `@liceo.test`: a una persona real nunca le pasa la lista ni le inventa faltas. Al volver a
> sembrar, `SIM_EPOCH` (`/etc/edutrack/simulate-liceo.env`) pasa al día siguiente al corte nuevo.

---

## Integración Moodle

Sincronización idempotente EduTrack→Moodle. Inactiva si faltan `MOODLE_BASE_URL` o `MOODLE_WS_TOKEN`.

Módulo: `backend/src/integrations/moodle/`

- `scope.ts` — resuelve curso Moodle por asignatura/orientación de un evento (idnumber estable)
- `courses.ts` — categorías y cursos (legacy por oferta y SUBJECT_COURSE por asignatura)
- `enrolments.ts` — matriculación manual con ventana temporal (`timestart`/`timeend`)
- `enrolment-map.ts` — tracking en `MoodleEnrolmentMap` para revocar con seguridad
- `reconcile.ts` — reconciliación completa: titulares + suplentes + revocación + estudiantes
- `grade-push.ts` — pase a Moodle de una nota importada que se corrigió en EduTrack (tarea `GRADE_PUSH` de `outbox.ts`)
- `client.ts` — HTTP + variables de entorno Moodle

Detalle completo: [docs/MOODLE_INTEGRACION.md](docs/MOODLE_INTEGRACION.md)

> **El titular que deja una clase pierde el curso Moodle** (`revokeStaleTeachers`), pasados
> `TEACHER_ACCESS_GRACE_DAYS` desde la reasignación (versión reemplazada) o la cancelación de la
> serie. Si la fase de titulares tuvo cualquier error no se revoca nada en esa corrida. Moodle guarda
> **una** matrícula manual por usuario y curso: al titular nunca se lo inscribe además como suplente
> del mismo curso (le pondría fecha de fin).

> **El SSO de Moodle no crea cuentas** (`authpreventaccountcreation`, en
> `scripts/moodle-config-keycloak-sso.php`): sólo entra a las que creó el sync, vinculadas por
> correo. Una cuenta de Keycloak sin aprobar en EduTrack no tiene que poder abrirse una en Moodle.
> El método `none` ("Sin autenticación") nunca se activa: acepta cualquier contraseña y crea la
> cuenta que no existe.

> **El PHP de Moodle lo pone `moodlehq/moodle-php-apache`, no Bitnami.** `bitnamilegacy/moodle`
> quedó congelada en agosto de 2025 y no recibió el parche de PHP2Shell (CVE-2026-109618/109619).
> El código sigue en el volumen `/bitnami/moodle` (lo instaló Bitnami) y la config de Apache y PHP
> está en `moodle/runtime/`. El deploy no toca Moodle: tras un parche de PHP se hace `pull` y
> `up -d moodle` a mano en el servidor.

---

## Pase de lista estudiantil

El docente marca la asistencia de sus estudiantes por **ocurrencia de clase**, identificada por
`(eventId, día civil YYYY-MM-DD)` — nunca por el id compuesto `uuid_ymd` que produce la expansión
de recurrencia.

Módulo: `backend/src/services/student-attendance/`

- `roster.ts` — cohorte del evento; misma precedencia que `moodle/scope.ts` (`courseOrientationId` > `orientationId` > tronco común)
- `occurrence.ts` — valida que el día sea clase real; distingue *suspendida* de *inexistente*
- `edit-window.ts` — la lista abre 10 min antes de la clase (`opensAt`, si no `NOT_STARTED`, para todos los alcances) y la ventana del docente: hasta una semana después del **fin de la clase** (`SystemSettings.studentRollCallEditWindowHours`, default y tope 168 h; pasarla tarde no abre otra semana)
- `late-roll-call.ts` — la primera vez que el docente pasa una lista de una clase ya terminada, avisa a Dirección (`ROLL_CALL_LATE`)
- `my-classes.ts` — clases de un día con titular, suplente y estado de la lista; `loadRollCallReminders` alimenta la franja "pasá la lista" (`GET /student-attendance/reminder`, siempre lo propio)
- `day-roll-calls.ts` — estado de las listas de un día para "Clases del día" del Inicio (timeline de analytics)
- `copy-previous.ts` — sugerencia de copiar la hora anterior del mismo grupo
- `pending.ts` — listas sin pasar (se calculan; no hay filas PENDING pre-creadas)
- `consolidation.ts` — faltas por día/asignatura, derivadas al leer
- `roll-call.ts` / `justify.ts` — escritura y transición ABSENT → ABSENT_JUSTIFIED

Rutas: `backend/src/routes/student-attendance.ts` (docente) y `admin-student-attendance.ts` (control).
Frontend: `/me/roll-call` y `/admin/student-attendance`. La franja que aparece en toda la app durante
la clase es `components/rollcall/RollCallReminderBar.tsx` (montada en `UserNav`). Las fases de una
lista ("Abre 09:50", "Pasá la lista", "Sin pasar", "Pasada 10:07") salen de `lib/rollcall/rollcall-phase.ts`,
calculadas con la hora del cliente: no confiar en un `canEdit` viejo.

> **Guardar la lista y justificar pueden pisarse.** `saveRollCall` resuelve los estados contra las
> marcas bloqueadas (`FOR UPDATE`) dentro de su transacción, no contra lo leído antes, y
> `justifyEntryTx` sólo justifica si la marca **sigue** en `ABSENT` (update condicional). No volver a
> resolver estados fuera de la transacción.

> `occurrenceDate` **debe** calcularse con `uruguayWallToUtc(ymd, 0, 0)`, idéntico a lo que escribe
> `resolveSubstitutionOccurrence` en `Substitution.date`. Si difieren, el suplente recibe un 403
> silencioso. Nunca `new Date(ymd)`.

> **Las listas atrasadas del docente** salen de `loadPendingOccurrences`
> (`services/student-attendance/pending-loader.ts`), el mismo cálculo de "Listas sin pasar" de
> administración, y `selectTeacherDue` deja las que todavía puede pasar (en plazo, sin cerrar, sin
> licencia ese día si es el titular): `GET /student-attendance/mine/pending`. Al expandir clases el
> rango va al mediodía de cada día civil: con `YYYY-MM-DD` la expansión lo leía como la medianoche
> UTC, que en Uruguay es el día anterior, y el último día quedaba afuera. La pantalla no dice "una
> semana": el plazo lo fija administración (`windowPhrase`).

> **Un día cubierto, la lista es del suplente.** Si hay `Substitution` ese día, el responsable es
> sólo el suplente: le llegan los avisos, figura en "Listas sin pasar" (también por el filtro de
> docente) y queda como `takenBy`. El titular ve la planilla pero no la pasa
> (`COVERED_BY_SUBSTITUTE` en `resolveRollCallPermissions`); administración sí.

Detalle funcional: [docs/FUNCIONALIDADES.md](docs/FUNCIONALIDADES.md) §11 bis

---

## Libreta digital

Módulo propio bajo `/libreta` (no cuelga de Académico). Una libreta es
`(ciclo, oferta de curso, orientación opcional, asignatura)` — la misma clave que la integración
Moodle deriva de un evento, así que `GradeBook.scopeKey` y el curso Moodle `SUBJECT_COURSE` son la
misma cosa vista desde dos lados. Se generan solas a partir de los eventos de clase del horario: no
hay tabla de asignación docente.

Backend: `backend/src/services/gradebook/` (provisión, acceso, ventana de edición, calificación,
cierre de período, importación Moodle, visado, notificaciones, analítica, exportaciones) y las rutas
`gradebook.ts`, `admin-gradebook.ts`, `admin-academic-config.ts`, `admin-academic-analytics.ts`.

Frontend: `src/app/libreta/` con `LibretaShell` (marco tipo Libro del Profesor) y
`src/lib/libreta/` (menú de secciones y catálogo de distintivos).

> El semáforo académico **nunca** puede ser sólo color (RNF 7.2): siempre lleva texto o icono
> además. Los distintivos del alumno y el contador de faltas ya siguen esa regla.

> **`gradebook.grade` y `gradebook.plan` son permisos distintos a propósito.** El primero cubre
> evaluaciones, notas y juicios conceptuales; el segundo, planificación y desarrollo del curso.
> **Editan la libreta el docente (lo suyo, `own`) y Administración, Dirección y Adscripción (todas,
> `all`).** `grade`, `plan` y `close`, reabrir un período (`gradebook.manage`) y corregir fuera de
> plazo; lo que escribe quien no es el docente queda auditado como corrección. **Visar es sólo de
> Dirección** (y Administración): Adscripción observa. Secretaría no tiene libretas. Para sacarle un
> permiso a un rol que ya lo tiene en producción no alcanza con los defaults: la autorización lee la
> base, así que va en `REVOKED_PROFILE_PERMISSION_IDS` (con su motivo). Prender uno apagado o
> cambiar el **alcance** de uno que ya existe tampoco llega (el sync sólo crea filas faltantes): va
> en `ENFORCED_PROFILE_PERMISSION_SCOPES`.

> **Perfiles (09/11/2026):** Administrador (todo; único con **Auditoría** y **Roles / Perfiles**);
> Docente; **Personal** (`STAFF`, no docente: sólo sus ingresos y sus licencias); **Dirección**:
> todo lo de libretas y estudiantes salvo las mensualidades, y visa; del personal sólo lo suyo, y
> sin ciclos lectivos ni cursos; **Adscripción**: lo mismo que Dirección salvo visar;
> **Secretaría** (`SECRETARIA`): control del personal, matrícula y mensualidades (no la asistencia
> ni los indicadores de estudiantes), ciclos lectivos, cursos y configuración del sistema.
> Dirección, Adscripción y Secretaría están **fijos permiso por permiso** (cada uno en `ENFORCED_…`
> o `REVOKED_…`, con su motivo; `gradebook-permissions.test.ts` exige que no quede ninguno sin
> decidir): al cambiar uno de esos perfiles, moverlo de lista, no tocar sólo la matriz. Auditoría y
> configuración del sistema quedan apagadas y fijas en los demás. Inspección se retiró
> (`RETIRED_ORG_ROLE_CODES`): no se lista y el arranque la borra en cuanto queda sin usuarios. Los "Mis …" del menú (agenda, asistencias,
> licencias) no fijan alcance: quien ve todo conserva lo propio. **La cuenta de Administración no
> tiene "Mi trabajo"** (es la del sistema) y **Personal ve en el menú sólo "Mi trabajo"**: quien
> no puede abrir nada más que lo suyo no recibe Inicio ni Configuración (`visibleNavGroups`); los
> tiene en el logo y en el botón de su cuenta. **El docente recibe además Inicio, que para él es
> «Mi día»** (`hasOwnTeachingWork`, `homeVariant`): sus clases de hoy con la lista, las listas
> atrasadas que todavía puede pasar, las reuniones por cerrar con lo que falta, lo observado y sus
> grupos. Reemplaza los accesos que repetían el menú. **El docente no ve
> «Cursos»** (`courses.read`, revocado al TEACHER): ninguna pantalla suya lo usa, y sus libretas
> filtran por sus propios grupos. No devolvérselo "para filtrar": con un permiso `all` vuelve a
> recibir Inicio, Académico y Configuración en el menú.

> **Roles / Perfiles muestra lo que la base autoriza.** Lo que fija la política (lo que se apaga, lo
> que se fuerza y lo que dejó de ser del perfil) llega en `locks` con su motivo y la pantalla no lo
> deja cambiar; el backend tampoco. La matriz se siembra y se ajusta sólo al arrancar: re-sembrarla
> en cada `GET /admin/profiles` revertía lo recién guardado. Los perfiles del sistema no se
> renombran, y los permisos que ninguna ruta consulta (`RETIRED_PERMISSION_CODES`) no se ofrecen.

> **El menú de la libreta depende de quién mira** (`sectionsFor`, `lib/libreta/menu.ts`). Quien
> supervisa tiene "Revisión y visado"; visar no es del docente. La libreta **no tiene sección de
> mensajes**: lo que el visado le observó al docente lo ve en "Cierre de períodos", en el panel de
> esa reunión (`MeetingClosePanel`), y la supervisión le escribe por la mensajería 1 a 1 ("Escribirle
> al docente" en la revisión). `/libreta/:id/mensajes` sólo redirige, por los avisos viejos de la campana.

> **Una reunión pasa por cuatro etapas, dichas igual para todos: Cargar → Cerrar → Revisión →
> Visada** (`lib/gradebook/meeting-stage.ts`, dibujadas por `MeetingStepper`). El docente las ve en
> el panel de cada reunión de "Cierre de períodos" y quien revisa, arriba de "Revisión y visado";
> del lado de la supervisión las frases son las de `reviewState`, las mismas de la lista de Control.
> El docente cierra desde ese panel: dice qué falta y de quién (los `blockers` de la planilla, la
> misma cuenta que hace el cierre), cada nombre abre la carta del alumno, y el botón «Cerrar»
> aparece cuando no falta nada. "Cierre de períodos" abre en «Todo el grupo».

> **El suplente tiene un acceso provisorio y ve sólo lo suyo** (`services/gradebook/access.ts`).
> Entra desde su primera clase cubierta hasta `SUBSTITUTE_ACCESS_DAYS_AFTER` (7) días después de la
> última; después la libreta desaparece de su lista. Ve la lista del grupo y **sólo las notas que
> cargó él** (`ownWorkOnly`): ni las del titular, ni planificación, desarrollo, C, R, cierre,
> mensajes, historia ni exportaciones. Las rutas de `routes/gradebook.ts` se le **cierran por
> defecto** en `loadContext`: una ruta nueva sólo se abre al suplente declarando
> `{ substitute: true }`, y si muestra evaluaciones las filtra con `ownWorkFilter`. El titular ve las
> notas del suplente marcadas "Suplente: Nombre" (`author.isSubstitute`) y las puede corregir.

> **Una clase nueva de un grupo y asignatura cuya libreta es de otro docente se pregunta antes**
> (`GET /events/gradebook-owner`, `GradeBookOwnerDialog`): «Reemplazar» crea la clase y la libreta
> pasa entera al nuevo en la próxima provisión; «Suplencia» no crea clase: `POST /substitutions/period`
> (`services/gradebook-substitution.ts`) cubre cada clase del titular entre dos fechas con
> `createSubstitution`, y los dos usan la libreta (el suplente hasta 7 días después).

> **Exportar libretas y boletines es `gradebook.export`, no `exports.create`.** `exports.create`
> con alcance `all` abre también `/exports`: asistencia del personal y novedades de sueldos. Sólo
> Administración y Secretaría lo tienen; Dirección y Adscripción exportan libretas con
> `gradebook.export` (`all`) y cada docente las suyas (`own`, acotado por `loadContext`).

> **Mensualidades es `tuition.manage`, no `students.manage`** (Administración y Secretaría).
> Dirección y Adscripción gestionan la matrícula sin ver los pagos: `/admin/students` no les trae
> cuotas en la lista ni en la ficha y mandarlas al guardar es 403 (`TUITION_FORBIDDEN`). El
> catálogo de cursos que usa la matrícula lo leen por `students.manage` (`requireCatalogRead` en
> `routes/courses.ts`), sin tener el módulo Cursos.

> **Editar un estudiante edita la matrícula del año que se ve**, nunca lo matricula en el ciclo activo
> de rebote (`enrollmentYearFor`, `routes/admin-students.ts`): corregirle el teléfono a un egresado lo
> devolvía al liceo. La orientación va y vuelve con la ficha (`enrollmentOrientation` deriva su
> `courseOrientationId`, el vínculo de la lista y la libreta). Todo buscador de estudiantes usa
> `studentMatchesSearch` (`services/student-search.ts`): palabras sueltas, sin tildes, o la cédula con
> puntos; `contains` mira un campo por vez y «ana pérez» no encontraba a nadie.

> **C = conducta, R = rendimiento. La nota oficial es R.** C es la conducta en la asignatura
> (`PeriodGrade.conductValueHundredths`, escala `CONDUCTA`); R, el rendimiento que pone el docente
> (`PeriodGrade.meetingValueHundredths`, escala del nivel). Boletín, matriz, promedio, ficha e
> indicadores leen R vía `officialPeriodValue` (`services/gradebook/period-closure.ts`); sin R, la
> materia está pendiente. `PeriodGrade.valueHundredths` es la "C" vieja (calificación del docente):
> ya no se carga ni se exige. Las reuniones de boletín piden además el informe general del grupo
> (`GradeBookPeriod.groupReport`) para cerrar. Los períodos siguen la planilla del liceo: `kind` DIAGNOSTICO / TRAMO /
> ENTREGA, y sólo los TRAMO admiten evaluaciones. Las columnas Or/Otras/Ev muestran notas sueltas.

> **Se califica con la escala del nivel, nunca con un rango fijo.** EBI es 1–10 y EMS 1–12: el
> front toma el rango de `periodScale` (`GET /gradebook/:id/options`) vía `lib/gradebook/grade-scale.ts`.
> Las notas que crea la carta del alumno son `Assessment.scope = INDIVIDUAL`: el control de libretas
> no las cruza contra el grupo (sólo las `GROUP`), y desde la carta no se edita una evaluación del grupo.

> **Reimportar desde Moodle no pisa lo corregido en EduTrack.** Cada nota importada guarda el valor
> que trajo (`AssessmentGrade.importedValueHundredths`). Si ya no coincide, la marcaron ausente o la
> borraron (queda su revisión sin `assessmentGradeId`), `buildImportPlan`
> (`services/gradebook/moodle-import.ts`) no la toca, y al actualizar una nota conserva el comentario.
> La previsualización (`/moodle/preview?gradingScaleId=`) usa el mismo plan: lo que el docente ve
> alumno por alumno es lo que se escribe.

> **Al importar de Moodle se elige el tipo de evaluación** (`items[].activityTypeId` en
> `POST /gradebook/:id/moodle/import`): el tipo decide la columna (Or, Otras, Ev, Prueba), y antes no
> se elegía y todo caía en Otras. La pantalla lo propone por el nombre y la clase de actividad
> (`suggestActivityTypeId`, `lib/gradebook/moodle-import.ts`); reimportar con otro tipo la cambia de
> columna. El tipo tiene que ser global o del propio docente (`ACTIVITY_TYPE_INVALID`). Una actividad
> ya importada se reimporta con **su** tramo y **su** escala, y el bloqueo por tramo cerrado mira ese
> tramo: antes, eligiendo un tramo abierto en el formulario, se escribían notas en uno cerrado.

> **Nada de la libreta se reescribe sin dejar el antes y el después, en la misma transacción.**
> Notas: `GradeRevision`, **también la primera carga** (`initialEntry`: la fila de la nota guarda
> sólo al último que la tocó) y el comentario. C, R, conducta e informe: `PeriodGradeRevision`,
> también al cargar (`isCorrection` separa carga de corrección). Datos de una evaluación (tramo,
> escala, fecha, título, tipo): `AssessmentRevision`. Planificación e informe del grupo:
> `GradeBookTextRevision`. Una escritura nueva de la libreta va con su historial dentro de su
> transacción, no sólo con una línea de auditoría (que en plazo no se espera y no lleva valores).
> En `saveGrades` el comentario `null` o ausente **no** se toca y `''` lo borra: la planilla del
> grupo mandaba `null` en cada fila y borraría comentarios ajenos.

> **Corregir en EduTrack una nota importada la pasa a Moodle** (`saveGrades` →
> `services/gradebook/moodle-push.ts` → cola `GRADE_PUSH` → `integrations/moodle/grade-push.ts`).
> Sólo valores («No rindió» y borrar no se pasan), sólo actividades (una columna manual del libro no
> tiene servicio web) y sólo al **libro de calificaciones**, con `core_grades_update_grades`.
> **Nunca `mod_assign_save_grade`:** sin la devolución exacta del profesor se la borra (y sus
> archivos), y ningún servicio la devuelve tal cual está guardada. Lo que escribe la importación no
> vuelve a Moodle y reimportar sigue sin pisar la corrección. El estado de cada nota
> (`AssessmentGrade.moodlePushStatus` y su motivo) se ve junto al valor en la libreta. La función
> tiene que estar en el servicio del token (`scripts/moodle-config-webservices.php`, que se corre a
> mano en el servidor: el deploy no toca Moodle).

> **Una tarea de la cola de Moodle que se reabre mientras corre vuelve a correr.**
> `processOutboxOnce` la cierra sólo si sigue con su claim (`lockedAt`): antes quedaba DONE y el
> cambio que la reabrió (otra corrección de la misma nota, otro dato del usuario) no se sincronizaba.

> **La libreta del docente no promedia.** Es una decisión del liceo, no una omisión: la
> calificación general del período la decide el docente. El promedio vive en la matriz
> institucional (`transversalAverage`) y en la planilla de reunión, que es donde se usa para
> escolaridad y abanderados.

> **Las faltas se cuentan en centésimos y son globales.** `100` es una falta entera, `50` media.
> La llegada tarde vale `50` en todos los niveles (es "la" media falta: el docente no elige otra).
> El conteo es del ciclo en todo el liceo, no de la asignatura: filtrar por `subjectId` ahí es un
> bug, no una optimización.

> **La carta del alumno muestra además sus inasistencias en la asignatura**, para el control del
> docente (`services/gradebook/subject-attendance.ts`, `GET /gradebook/:id/subject-attendance`):
> sin justificar, justificadas y llegadas tarde en las clases de esa libreta (el ciclo, grupo,
> orientación y asignatura que guarda la lista), las del año arriba y las de cada período al pie (una
> entrega, los días de los tramos que informa: `reportCardWindow`). Cada clase cuenta una vez: no es
> la falta oficial (ni regla del día ni fictas), así que nunca alimenta totales, boletín ni alertas.
> Al suplente no se le abre.

> **En ciclo básico y en bachillerato la falta es del día** (`countsByDay`: EBI y EMS). Es el
> reglamento de los dos niveles (REEMS arts. 47 y 53, como EBI): la falta se registra "en dicha
> jornada" y las fictas son las injustificadas más el 50 % de las justificadas. El día vale la peor
> de sus marcas: `ABSENT` 100, `ABSENT_JUSTIFIED` 50, `LATE` 50. Dos tardes son 50, y tarde +
> ausencia es 100, no 150. Ahí `absenceWeightHundredths` se ignora (por eso justificar ya no pide
> "falta entera / media falta"); sólo un curso sin nivel suma por marca. Todo total pasa por
> `absenceHundredthsFor` / `loadAbsenceTotals` (`services/student-attendance/`) con el nivel del
> grupo; sumar `effectiveWeight` a mano rompe la regla del día.

> **Los justificativos** (`StudentAbsenceJustificationRange`, en pantalla "Justificativos") valen
> para cualquier nivel y sólo los cargan administración, dirección y adscripción
> (`student-attendance.justify` con alcance `all`). Cargado después, `createJustificationRange`
> justifica las ausencias ya marcadas del período; cargado antes, las aplica `saveRollCall` al
> pasar lista. La llegada tarde no se justifica.
> La lista se filtra como las licencias del personal (período, curso, estado) y se busca por nombre,
> cédula o motivo **en el servicio** (`listJustificationRanges`, `foldForSearch` de `lib/strings.ts`):
> `contains` de Prisma no ignora tildes y «perez» no encontraba a Pérez. El alta marca el período
> con `DateRangePicker`, igual que una licencia.

> **"Reunión de boletín" es `isReportCardPeriod`** (`services/gradebook/period-closure.ts`):
> reunión que pide C y juicio. EBI: 1.ª–4.ª Entrega; EMS: los semestres (son `TRAMO` con reunión,
> así que filtrar por `kind === 'ENTREGA'` deja afuera a todo EMS). Control y visado y Reportes
> la usan; `assessmentPeriodsFor` da los tramos cuyas evaluaciones informa.

> **El boletín imprime sólo lo cerrado** (`services/gradebook/report-card.ts`, PDF en
> `exports/reportCardPdf.ts` con la forma de la planilla del liceo). C, R e informe salen del cierre
> del docente: una libreta abierta o reabierta en ese período sale *Pendiente*. La fila "Informe
> reunión" lleva **sólo el juicio vigente del alumno** (`TeacherMeetingRecord` con `studentId`), en un
> recuadro que cubre también las columnas C y R: **la reunión no pone conducta ni rendimiento
> propios** (C y R son de cada materia). `StudentConductRecord` queda sólo por los datos viejos: no se
> carga ni se muestra. **El juicio general del grupo nunca va al
> boletín** ni al "Juicio Reu." del docente: es de la reunión, no se usa de respaldo del alumno.
> Las faltas son las **acumuladas del año** hasta el fin del período (el límite reglamentario es por
> grado; cortar ahí hace que reimprimir dé lo mismo), y el total son las fictas **redondeadas para
> abajo** (`wholeAbsences`): no sumar ni redondear a mano. Como en la planilla, sólo J, I y TOTAL:
> la tarde suma su media falta al total aunque no tenga columna ni aclaración. Nombre y logo de la institución salen de
> `InstitutionBranding` (Configuración → Institución), no del código: el logo va en su tabla para
> no arrastrarlo en cada lectura de `SystemSettings`, y sólo PNG/JPEG porque pdfkit no dibuja otros.

> **«Lista para cerrar» es lo mismo que pide el control** (`meetingReadiness`,
> `services/gradebook/meeting-readiness.ts`). En una reunión de boletín, además de R, C, juicio e
> informe del grupo, el cierre exige las evaluaciones de los tramos que informa: cada alumno con
> alguna nota y cada evaluación del grupo con nota para todos ("No rindió" cuenta). Antes el cierre
> no las miraba y el control mandaba "falta completar". `summarize` (el control) y el cierre usan
> las mismas cuentas. `GET /gradebook/:id/meetings` da el estado y lo que falta de **todas** las
> reuniones (el panel de cierre); `GET /gradebook/mine/summary`, lo mismo de cada libreta propia
> para Mis libretas y «Mi día» (de una suplencia, sólo hasta cuándo).

> **La pantalla no ofrece lo que después falla.** `POST /gradebook/:id/assessments` rechaza un
> período cerrado y una fecha ya fuera del plazo (`assessmentWritePermissions`: el período cerrado
> manda sobre la ventana), y `grades-board` dice por evaluación `canEdit`, `blockedReason` y
> `editableUntil`: Calificaciones muestra un candado con el motivo y sólo ofrece tramos abiertos.
> Mover una evaluación a otro tramo o fecha vale lo mismo que crearla ahí (`movedAssessmentBlock`):
> antes se podía pasar a un tramo cerrado y cambiaba un boletín ya cerrado.

> **Una sección de la libreta con algo sin guardar lo avisa con `useLeaveGuard`**
> (`contexts/LibretaContext.tsx`): el menú, «Lista del grupo», «Todas las libretas» y el cambio de
> grupo preguntan antes de irse. El `beforeunload` sólo cubre cerrar o recargar la pestaña: cambiar de
> sección tiraba lo escrito sin decir nada. Una sección nueva que se edita llama al hook.

> **Control y visado de libretas es una sola pantalla** (`/libreta/control`, `ControlVisadoPanel`):
> una reunión en tres pasos (Carga, Cierre, Visado) que comparten la reunión y el grupo, cada uno con
> lo que le falta. Carga y Cierre son sólo de las reuniones de boletín y piden `gradebook.review`;
> Visado, `gradebook.read`. Las filas las pide la pantalla, no cada paso: de ahí salen los contadores.
> `/libreta/visado` sólo redirige (`?paso=visado`).

> **El panel del alumno en la reunión** (`/libreta/reunion`, `StudentMeetingPanel`) sale de
> `GET /admin/gradebook/group-matrix/students/:id` (`services/gradebook/meeting-student.ts`): sólo
> `gradebook.read` `all`, las mismas libretas que la matriz (`loadGroupBooks`) y una cantidad fija
> de consultas (las faltas a cada materia salen de **una** lectura de las marcas del alumno). Esas
> faltas cuentan cada clase una vez y nunca son la falta oficial. Lo que decide la reunión
> (rendimiento, conducta, juicio) no viene ahí: es el mismo estado de la tabla (`saveField`) y de
> `useMeetingRecords`, así el panel, la tabla y «Juicios de la reunión» dicen lo mismo.

> **Los juicios de la reunión** (`TeacherMeetingRecord`): guardar uno crea otro y el vigente es el
> más reciente. `GET /admin/gradebook/meeting-records` de una reunión trae **todos** (con el tope de
> 200, tras muchas correcciones el de algún alumno quedaba afuera y se veía «Sin juicio»), y el
> `POST` exige que la reunión sea del ciclo del grupo y el alumno de ese grupo (si no, se guardaba un
> juicio que no aparecía en ningún lado). Al borrar al alumno se borra su juicio (`Cascade`): con
> `SetNull` quedaba con la forma del juicio general del grupo. En pantalla, guardar relee sin
> «cargando» (antes se perdía lo que se escribía para otro alumno) y el panel pregunta antes de
> salir con un juicio sin guardar.

> **Administración, Dirección y Adscripción corrigen desde la reunión sin reabrir**
> (`routes/admin-gradebook-corrections.ts`, `/admin/gradebook/corrections`): una nota de una
> evaluación, o la R, la C o el juicio del docente de un alumno, aunque la libreta esté cerrada. Es
> la única excepción al período cerrado (`assessmentWritePermissions` sigue congelándolo para todos):
> sólo `gradebook.manage` y `gradebook.grade` con alcance `all`, motivo obligatorio, revisión con
> origen `ADMIN_CORRECTION` y el motivo (`GradeRevision.reason`, `PeriodGradeRevision.reason`),
> auditoría `GRADE_CORRECTED` y aviso al docente (`GRADEBOOK_GRADE_CORRECTED`) que dice quién
> corrigió (`correctorOffice`). El estado del período no cambia; un ciclo cerrado (`ARCHIVED`) sigue
> de sólo lectura.

> **En una APE la planilla de cierre abre con los que van** (`services/gradebook/ape.ts`): R en alerta
> en la última reunión de boletín o derivado por el liceo en esa materia (`StudentPendingSubject`); en
> febrero, los que no la salvaron en diciembre. Es sólo una vista («Todos» trae al resto): no limita a
> quién se califica ni pide nada para cerrar, porque la derivación la decide el liceo. Como en una APE
> nada es obligatorio, cerrar con algo sin guardar lo perdía en silencio: `MeetingClosePanel` no
> cierra ni reabre con `unsaved`.
> El mismo filtro está en **todas las planillas de la APE**: la lista de una clase de esos días
> (`loadClassApe`, campo `ape` de la hoja), «Calificar a todo el grupo» y las cartas con ese período
> elegido (`apeGroups` de `grades-board`) y la planilla de una evaluación del grupo. Cada una dice
> «6 de 31 van a APE» y tiene «Todos». En la lista, a quien no va no se le pone marca (ni presente ni
> falta): `saveRollCall` sólo guarda a los marcados. Lo que ya está cargado nunca se esconde (si hay
> marcas o notas de otros, abre con todos, `studentsInView`). Si el cálculo falla, la lista abre con
> el grupo entero: no puede dejar a un docente sin pasar la lista (`apeOrWholeGroup`). Al suplente
> le llega en la lista (quiénes van, sin notas) y no en la libreta: ahí trae la R, que no ve.

> **Se visa dentro de la libreta, después de mirarla.** El paso Visado de Control es una bandeja
> (estado en palabras, `reviewState`) con "Revisar", que abre `/libreta/:id/visado?reunion=`:
> arriba lo que cerró el docente (`CierreGrupoTable` con `readOnly`) y abajo la decisión
> (`VisadoDecision`: visar, observar, dar por corregido, reabrir), con "Siguiente para revisar".
> No hay visado desde la fila ni en lote (se sacó `POST /endorsements/bulk`): no volver a ofrecerlo.

> **Un visado vale para el cierre que se miró** (`standingStates`, `services/gradebook/endorsement.ts`):
> vuelta a cerrar u observada después, la libreta está otra vez para revisar (`lapsedEndorsementAt`
> dice de cuándo era el visado). Para saber si está visada, `isEndorsed` o `overallStatus`, nunca la
> última fila `ENDORSED`: con eso una libreta reabierta y cambiada seguía "Visada" y sin botón para
> visarla. El visado del período cubre todas sus partes (`statusToChange`: Adscripción no observa una
> visada), y cada decisión manda el `closedAt` que se miró (409 `REVIEW_OUTDATED` si ya es otro).

> **«Seguimiento del grupo» es sólo de esa libreta** (`services/gradebook/group-indicators.ts`,
> `GET /gradebook/:id/indicators`, sección `seguimiento`): faltas a las clases de esa materia (con
> clases y marcas como base), R en alerta del último boletín con notas y quiénes bajaron respecto del
> anterior. Nunca notas de otras materias, cuántas tiene bajas un alumno ni sus previas, y sin los
> umbrales de 18 y 25 faltas: son del liceo y los sigue administración. Cerrada al suplente.

> **Las adecuaciones guardan un enlace, nunca el informe.** Un informe psicológico de un menor es un
> documento clínico, y la política de privacidad lo prohíbe (§4 bis). Las cargan Administración,
> Dirección y Adscripción con `students.accommodations` (no `students.manage`: su router,
> `admin-student-accommodations.ts`, se monta aparte), desde la ficha o desde la hoja del alumno en
> la libreta. El chip ADEC abre sólo las adecuaciones, como Gen abre las observaciones. "Visto por
> docente" lo marca sólo el titular o el suplente al abrir la hoja. La vigencia es **por día de
> Uruguay** (`currentAccommodations`): las fechas se guardan a las 00:00 UTC, que acá son las 21 h de
> la víspera, y comparadas por hora la adecuación se vencía un día antes.

Detalle funcional: [docs/FUNCIONALIDADES.md](docs/FUNCIONALIDADES.md) §11 ter

---

## Mensajería

Mensajes privados 1 a 1 entre todo el personal (`messaging.use`, alcance `own`, en los cinco perfiles),
al estilo Moodle: ícono al lado de la campana, panel lateral con "Destacados" y "Privado", y la página
`/mensajes`. **No va en el menú lateral** (`menu: false` en el catálogo): se entra por el ícono. Es
aparte de los mensajes viejos de cada libreta (`GradeBookMessage`), que ya no tienen pantalla.

Backend: `routes/messages.ts` y `services/messaging/`. Modelos `Conversation` (`pairKey` único: un par,
una conversación), `ConversationMember` (`lastReadAt`, `starred`) y `DirectMessage`. Frontend:
`components/messages/` (`MessagesProvider`, `MessagesDrawer`, `ConversationList`, `ConversationView`)
y `lib/messages/`.

> **Nadie lee conversaciones ajenas**, ni Administración: cada ruta trabaja sobre las del usuario de la
> sesión, y quien no es miembro recibe 404. El directorio (`/messages/contacts`) devuelve sólo nombre y
> perfil: nunca correo, cédula ni teléfono.

> **"Casi al instante" es polling, no WebSocket.** El contador se pregunta cada 15 s, la conversación
> abierta cada 3 s, siempre con la pestaña a la vista, y un push refresca enseguida. Los mensajes no
> van a la campana: avisan por web push con `tag` por conversación.

---

## Frontend

> **Los indicadores de estudiantes son una sola pantalla** (`/admin/student-indicators`, grupo
> Estudiantes): Resumen, Rendimiento, Materias y APE, Asistencia, Trayectoria y Quién necesita
> atención, cada sección con el permiso de donde salen sus números
> (`lib/admin/student-indicators-sections.ts`: notas y trayectoria `academic-analytics.read`; faltas,
> materias y riesgo `student-reports.read`). `/libreta/indicadores`,
> `/admin/student-attendance/indicadores` y `/admin/reportes` sólo redirigen
> (`lib/admin/legacy-reports.ts`). **Ningún porcentaje suelto:** el backend devuelve conteos y la
> pantalla escribe «34 de 88 (38,6 %)» con `lib/format/percent.ts`. La trayectoria (promoción,
> repetición, egreso, generaciones) **se deriva al leer** de las matrículas
> (`services/student-indicators/trajectory.ts`): sin fallo cargado, lo dice la matrícula del año
> siguiente. Los routers montados con alcance `all` le pasan `institutionWide` a
> `resolveSchoolYearIdForList`: sin eso, Dirección y Adscripción veían siempre el ciclo activo.
> Nada de `role === 'ADMIN'` para decidir qué se ve: Secretaría gestiona cursos, ciclos y personal
> como Administración (en `routes/courses.ts` lo decide `catalogViewer` por permisos).

> **Una asignatura es del catálogo; su lugar en el plan es de cada curso y ciclo.** La misma
> «Matemática» (`Subject`) la comparten todos los cursos y ciclos (`SubjectCourseAssignment`), y la
> libreta se arma con su id: separarla al renombrar partiría sus libretas. Desde un curso, quitar,
> desactivar u ordenar toca sólo la asignación que muestra la lista (`assignmentId`,
> `resolvePlanAssignment`): antes quitar apagaba también las de todo el nivel (de cualquier nivel) y
> de otros ciclos, y editar le aplicaba estado y orden a una cualquiera. Una de todo el nivel se
> cambia sólo con `?alcance=nivel` (`LEVEL_WIDE_SUBJECT`: la pantalla lo pregunta aparte). El nombre
> sí es del catálogo: la lista trae `otherCourses` y la pantalla avisa en cuántos cursos más cambia.

> **Los informes de los indicadores (PDF y Excel) salen del mismo cálculo que la pantalla.**
> "Descargar informe" en Indicadores del personal (`GET /analytics/report`, `loadStaffIndicators`
> de `services/analytics/staff-dashboard.ts`, el mismo del tablero, con suplentes) y en Indicadores
> de estudiantes (`GET /admin/student-indicators/report`, los mismos servicios de cada sección). Cada
> informe es un `ReportDoc` (`services/reports/model.ts`) que dibujan `render-pdf.ts` y
> `render-xlsx.ts`, y sale sólo por `sendReport`, que audita (`DATA_EXPORTED`, sin nombres). El de
> estudiantes lo baja quien ve la pantalla: **desde el Resumen, el completo** con sus secciones;
> **desde otra sección, sólo esa** (`?section=`: carga sólo los datos de esa sección y es 403 para
> quien no la ve en pantalla). El del personal pide además `exports.create`. Los números van con su base («412 de 452») y Helvetica sólo dibuja WinAnsi:
> nada de ▲, → ni ✓ en un PDF (`winAnsi` los cambia). Las cuentas chicas del front que el informe
> necesita (`presentDays`, `trajectoryHeadline`) están copiadas en `report-sections.ts`: si cambia
> una, cambia la otra.

> **Nombres, descripciones, íconos y permisos de cada sección salen de
> `lib/navigation/modules.ts`.** Lo usan el menú (agrupado por destinatario: Mi trabajo, Personal,
> Estudiantes, Académico, Libretas, Configuración), los accesos de Inicio, la Guía (`/guia`) y
> `ModuleHeader` (`components/common/`), el encabezado de toda pantalla de módulo. Una sección nueva
> se agrega al catálogo y su pantalla usa `ModuleHeader`; no repetir el nombre a mano.

> **Ninguna etiqueta dice "asistencia" o "control" sin decir de quién es.** Hay dos asistencias que
> no se mezclan: la del **personal** ("Asistencia del personal", "Mis asistencias") y la de los
> **estudiantes** ("Pase de lista", "Asistencia de estudiantes"). Lo que se confunde va en `related`
> del catálogo y el encabezado ofrece "¿Buscás…?". Los módulos de permisos siguen la misma regla
> (`RENAMED_PERMISSION_MODULES` en `identity/profile-permissions-defaults.ts`).

> **Elegir un alumno es `StudentCombobox`** (`components/forms/`): busca al escribir (nombre,
> apellido o cédula, sin tildes) y "todos" es una opción más del mismo desplegable (`allLabel`),
> no un selector aparte. No volver a un `<select>` con la lista del grupo.

> **Una tabla con scroll horizontal va dentro de `ScrollRegion`** (`components/common/`): si
> desborda, se vuelve enfocable para recorrerla con el teclado. Un `div` con `overflow-x-auto`
> suelto deja las columnas de la derecha fuera del alcance de quien navega con Tab.

> **El onboarding señala la pantalla con globos** (`OnboardingSpotlight`, en la pantalla del paso).
> Cada globo apunta a un `data-tour="…"` (en `ScrollRegion`, la prop `tour`) y sus textos viven en
> `lib/navigation/onboarding-spots.ts`; el del menú (`nav:<id>`) y el de «¿Buscás…?» se agregan
> solos. Una sección nueva del catálogo que entra al recorrido trae al menos dos globos:
> `onboarding-anchors.test.ts` lo exige, y también que cada ancla exista en el código. El resaltado
> deja pasar los clics: nunca bloquear la pantalla real.

> **La pantalla no habla en técnico.** Nada de "API", "servidor", códigos HTTP, "2FA" ni nombres
> de piezas (Keycloak, Redis, VAPID) en lo que ve la persona: "verificación en dos pasos", "Guía"
> (no "onboarding"). Los errores pasan por `lib/api/friendly-error.ts`: un mensaje genérico del
> backend ("Error interno del servidor", "Datos inválidos") se cambia por uno según el código, y
> `error.specific` dice si el sistema explicó qué pasó. Un `catch` del backend nunca reenvía el
> texto crudo de una excepción inesperada: sólo el de los errores de negocio (con `statusCode`).

## Tests

- Framework: **Vitest** (backend y frontend)
- Mocks: `vi.hoisted()` para mocks de módulos al tope del archivo
- Permisos en tests de rutas: el token Bearer de prueba se resuelve con la **matriz de fábrica**
  del rol (`DEFAULT_PROFILE_PERMISSIONS`). Para un perfil a medida, el token declara los extra:
  `signAccessToken({ ..., role: 'TEACHER', permissions: { 'events.update': 'own' } })`. Si un test
  necesita darle a un rol algo que de fábrica no tiene, es un perfil a medida: declararlo así.
- Cobertura: `npm run test:coverage` → genera `coverage/lcov.info`
- E2E: Playwright en `frontend/web`

SonarCloud analiza `backend/src` + `frontend/web/src`. Quality Gate: cobertura nueva ≥ 80%, 0 issues Blocker/Critical en código nuevo. La complejidad cognitiva máxima por función es 15 (regla `typescript:S3776`).

> **Security y Reliability de Sonar están en A (0 issues): no volver a meter lo que los bajó.**
> Recortar el final de un texto con `trimEndChars` (`lib/strings.ts`, `lib/format/strings.ts`),
> nunca `replace(/\/+$/, …)` (tarda en proporción al cuadrado); `sort()` de claves o ids con
> `compareCodeUnits`; `Number.parseInt`/`Number.isNaN`; una promesa que no se espera, con `void`.
> Todo `<label>` con su `htmlFor` y el `id` en el campo (si se repite en pantalla, `useId`); un
> rótulo de un dato que no se edita es un `<span>`, y un grupo de casillas, `fieldset` + `legend`.
> Enfocar el campo que aparece por un clic es `ref={focusOnMount}`, no `autoFocus`. Un reemplazo
> de un texto fijo es `replaceAll('-', '')`, no `replace(/-/g, '')`. Texto y elemento en línea en
> renglones distintos llevan `{' '}` explícito (React no pone el espacio: "1 –20 de 30").
> `async` sólo si la función espera algo. Un modal: el fondo es `role="presentation"` (el clic
> afuera cierra) y `role="dialog"` va en el panel. Nada de `role="list"` en `ul`/`ol`. Un falso
> positivo no se "acepta" en SonarCloud: va con `// NOSONAR` y el motivo en esa línea, o en
> `sonar.issue.ignore.multicriteria` de `sonar-project.properties` si es todo un archivo.
> SonarCloud usa el perfil «Sonar way» completo (el «extended» de un SonarQube local, no el «core»).

---

## CI / CD

| Workflow | Cuándo corre | Qué hace |
|----------|-------------|----------|
| `ci.yml` | push/PR a main y develop | typecheck + tests backend y frontend + `nginx -t` |
| `sonar.yml` | push/PR a main y develop | análisis SonarCloud (requiere secret `SONAR_TOKEN`) |
| `ci-security.yml` | push/PR a main y develop + semanal | Trivy: dependencias y secretos (corta con HIGH/CRITICAL), imágenes (informa) |
| `deploy.yml` | push a main | deploy automático al VPS (SSH + docker compose pull + up), sólo con `validate`, `security-scan` (Trivy) y `nginx-config` en verde |
| `e2e.yml` | push/PR | tests Playwright |
| `dast.yml` | semanal + manual | OWASP ZAP baseline contra front (build de producción) y API (`.zap/rules.tsv`) |

El deploy de producción es **completamente automático**: al hacer push a `main`, el workflow levanta la imagen nueva y el entrypoint corre `prisma db push` al arrancar el contenedor.

> **Una CVE nueva frena el deploy.** Arreglarla (Dependabot abre los PRs a `develop`) o, si no
> aplica o no hay arreglo posible ya, aceptarla en `.trivyignore` con motivo y `exp:`. Nunca una
> excepción sin vencimiento. Node es la 24 (LTS) en imágenes y CI. Una dependencia transitiva
> cuyo padre no publica versión nueva se fuerza con `overrides` en el `package.json` (así está
> `unzipper`, que trae `exceljs`: su CVE frenó todo deploy del 13 al 16/12/2026 sin que nadie lo
> notara; mirar Actions después de cada push a `main`).

> **El `.env` de testing y producción necesita `REDIS_PASSWORD`** (`openssl rand -hex 32`, sólo
> hex: va dentro de la URL). `docker-compose.cloud.yml` arma `REDIS_URL` con ella y no arranca sin
> ella; `validate-production-routes.sh` la exige en producción.

---

## Variables de entorno

Plantilla: `.env.compose.example` en la raíz.

Variables Moodle relevantes:
- `MOODLE_BASE_URL`, `MOODLE_WS_TOKEN`, `MOODLE_CANONICAL_HOST`
- `MOODLE_ROLE_TEACHER_ID` (default 3), `MOODLE_ROLE_STUDENT_ID` (default 5)
- `MOODLE_ROLE_SUBSTITUTE_TEACHER_ID` (default = valor de TEACHER_ID)
- `MOODLE_ROOT_CATEGORY_ID` (default 0), `MOODLE_USER_AUTH` (default `manual`)

---

## Producción

- Dominio: https://edutrack-uy.com/
- Compose cloud: `docker-compose.cloud.yml`
- Moodle en el mismo droplet: https://moodle.edutrack-uy.com (`docker-compose.moodle.yml`, fuera del deploy automático)
- Observabilidad: Sentry (backend + frontend), Grafana + Loki (`docker-compose.monitoring.yml`)
- Proxy: Cloudflare (SSL termination)
