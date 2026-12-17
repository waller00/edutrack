# EduTrack — Catálogo de funcionalidades

Documento de referencia del **conjunto de funcionalidades implementadas** en el proyecto EduTrack (mayo 2026), alineado con el código en producción y desarrollo. Describe qué hace el sistema, para quién y cómo se integra con servicios externos.

---

## 1. Propósito del sistema

EduTrack es una **plataforma de gestión administrativa integral** orientada a instituciones educativas (liceos, colegios). Centraliza:

- Identidad y acceso del **personal** (administradores, docentes/tutores, staff).
- **Asistencia** del personal: la marca el reloj biométrico (vinculada a eventos/clases); si no tomó a alguien, Secretaría la carga a mano con motivo.
- **Eventos y turnos** de trabajo o clase.
- **Licencias médicas/laborales** e **incidencias** de asistencia.
- Estructura **académica** por ciclo lectivo (cursos, materias, estudiantes administrativos).
- **Reportes, analítica y consultas** en lenguaje natural para administración.
- Integración opcional con **Moodle** (alta de usuarios vía API REST).
- Alta con **aprobación manual** de cada cuenta nueva y **biométrico** vía protocolo ADMS.

---

## 2. Arquitectura técnica (resumen)

| Capa | Tecnología |
|------|------------|
| Backend | Node.js 20, Express, Prisma, PostgreSQL |
| Frontend | Next.js (App Router), TypeScript, Tailwind CSS |
| Identidad | Keycloak (OIDC) + patrón **BFF**: tokens en Redis, cookie `sid` HttpOnly |
| Sesiones | Redis (`backend/src/auth/session-store.ts`) |
| Despliegue | Docker Compose (`docker-compose.yml` local, `docker-compose.cloud.yml` cloud) |
| Moodle (opcional) | Contenedor Bitnami, red Docker `edutrack_moodle-net`, Web Services REST |
| Biométrico | `POST /biometric/adms-ingest` + protocolo ADMS `/iclock/*` (F22) |

---

## 3. Roles y perfiles de acceso

### 3.1 Roles organizacionales (`OrgRole`)

| Código | Etiqueta habitual | Uso principal |
|--------|-------------------|---------------|
| `ADMIN` | Administrador | Todo, **incluida la edición de las libretas**; único perfil con **auditoría** y **Roles / Perfiles**; sin "Mi trabajo" |
| `TEACHER` | Docente | Su agenda, pase de lista y libretas; sus asistencias y licencias |
| `STAFF` | Personal | Sólo "Mi trabajo": sus asistencias y sus licencias |
| `DIRECCION` | Dirección | **Todo lo de libretas y estudiantes, salvo las mensualidades**: edita, cierra, reabre, corrige y **visa**. Del personal, sólo lo suyo |
| `ADSCRIPTO` | Adscripto | Lo mismo que Dirección, **salvo visar** |
| `SECRETARIA` | Secretaría | **Control del personal**, matrícula y **mensualidades**, ciclos lectivos y cursos, y **configuración del sistema**. Sin libretas, ni asistencia ni indicadores de estudiantes |
| `STUDENT` | Estudiante | Rol reconocido en modelo; **sin panel operativo** en home (lista vacía) |
| Perfiles personalizados | Configurables | Matriz de permisos editable por administrador |

> **Nota:** Los roles built-in de permisos son **ADMIN, TEACHER, STAFF, ADSCRIPTO, DIRECCION y SECRETARIA**. Inspección se retiró: no se lista y el arranque la borra en cuanto queda sin usuarios. `STUDENT` existe en el modelo pero sin panel operativo. No hay rol `PADRE` ni `DOCENTE` (ese era nomenclatura antigua).

> **Por qué built-in y no perfiles personalizados:** que el visado quede sólo en Dirección y que
> nadie más pueda tocarlo es una regla del reglamento, no una preferencia de configuración.
> Vive en el catálogo de permisos (`gradebook.endorse` sólo lo tiene `DIRECCION`), no en un `if`
> de una ruta ni en cómo un administrador arme una matriz a mano. La lista canónica está en
> `backend/src/identity/org-role-seed.ts` y su matriz en `profile-permissions-defaults.ts`.

### 3.2 Sistema de permisos granulares

Los permisos se expresan como `módulo.acción` con alcance **`own`** (solo lo propio) o **`all`** (institucional). El menú y las APIs validan `permissionIds` del usuario.

**Permisos por defecto del administrador (ejemplos):**

- Usuarios: ver, crear, editar, seguridad (bloqueo, reset contraseña).
- Asistencia del personal: ver, corregir, eliminar y registrar a mano la marca que el reloj no tomó.
- Eventos: ver, crear, editar, cancelar, eliminar.
- Licencias: CRUD completo.
- Analytics, reportes, exportaciones.
- Ciclos lectivos, cursos, estudiantes (matrícula).
- Configuración del sistema, auditoría, gestión de perfiles.

**Docente y staff (por defecto):** lectura de propias asistencias, eventos, licencias y notificaciones.

**Qué ve cada perfil del liceo** (09/11/2026; los grupos son los del menú, §18):

| Grupo | Administración | Dirección | Adscripción | Secretaría | Docente | Personal |
|-------|:-:|:-:|:-:|:-:|:-:|:-:|
| Mi trabajo (lo propio) | — | Sí | Sí | Sí | Sí | Sí |
| Personal (asistencia, licencias, agenda, usuarios, indicadores, exportaciones) | Sí | No | No | Sí | No | No |
| Estudiantes: matrícula | Sí | Sí | Sí | Sí | No | No |
| Estudiantes: asistencia, justificativos, adecuaciones e indicadores | Sí | Sí | Sí | No | Su pase de lista | No |
| Mensualidades (`tuition.manage`) | Sí | No | No | Sí | No | No |
| Académico: ciclos lectivos y cursos | Sí | No | No | Sí | No | No |
| Libretas: ver, editar, cerrar, reabrir, corregir, exportar y configurar | Sí | Sí | Sí | No | Las suyas | No |
| Visar libretas (`gradebook.endorse`) | Sí | Sí | No | No | No | No |
| Configuración del sistema | Sí | No | No | Sí | No | No |
| Roles / Perfiles y Auditoría | Sí | No | No | No | No | No |

Dirección, Adscripción y Secretaría están **fijos permiso por permiso**: cada uno se fuerza o se
apaga al arrancar (`ENFORCED_PROFILE_PERMISSION_SCOPES` y `REVOKED_PROFILE_PERMISSION_IDS`), así la
base de producción dice exactamente esto aunque esos perfiles se hayan editado a mano. La auditoría
y la configuración del sistema también quedan apagadas y fijas en el resto de los perfiles.
Secretaría edita usuarios pero no se cambia su propio perfil (`OWN_ROLE_CHANGE`), ni nadie promueve
a Administrador desde Usuarios. Las herramientas de prueba (vaciar la base, borrar toda la agenda o
toda la asistencia) piden además `profiles.manage`: son sólo de Administración.

Los administradores pueden **crear perfiles personalizados** y asignar permisos adicionales o distintos desde **Roles / Perfiles**.
Lo que fija el sistema en un perfil del sistema (por ejemplo, que Adscripción no visa o que
Administración edita las libretas) se muestra fijo, con su motivo, y no se puede cambiar; los
perfiles del sistema tampoco se renombran.

### 3.3 Ciclo lectivo en contexto admin

En vistas de administración, el **año lectivo activo** filtra listados (asistencias, eventos, cursos, etc.). Opción **“Ver todos los ciclos”** para consultas transversales.

---

## 4. Autenticación, registro e identidad

### 4.1 Inicio de sesión (Keycloak + BFF)

- Pantalla de login en **Keycloak** (tema `edutrack`), redirigida desde `GET /auth/login`.
- Flujo OIDC Authorization Code + PKCE; callback en `GET /auth/callback`.
- Cookie HttpOnly `sid` → sesión server-side en **Redis** (tokens OIDC no van al navegador).
- **Google OAuth** como identity provider en Keycloak (`?provider=google`).
- **2FA TOTP** configurable en Keycloak (portal de cuenta vía `/auth/account/2fa`).
- Refresh de tokens OIDC: `POST /auth/refresh`.
- Rate limiting en `/auth/login`.
- Frontend: `/login` comprueba sesión con `/auth/me` o redirige al BFF.

### 4.2 Registro de nuevos usuarios

- Alta en la app (`POST /auth/register`) con datos de perfil.
- Contraseña creada en **Keycloak** (`createKeycloakUser`).
- **Verificación de email** (enlace/código).
- **Cloudflare Turnstile** en registro cuando está configurado.
- **Sin verificación de identidad en línea.** La prueba de vida con Didit se quitó, y con ella el paso
  de revisión: existía para confirmar los datos que Didit leía del documento contra los declarados, y
  sin esa lectura sólo repetía lo que el usuario acababa de escribir. El alta es **un formulario, un
  envío**, y la identidad la controla administración al aprobar la cuenta.
- Flujos UI: `/register` (`/register-step-by-step` redirige ahí), `/verify`, `/onboarding` (completar
  datos faltantes, p. ej. tras entrar con Google).
- Tras registro: **pendiente de aprobación** (`isApproved: false`) hasta que un admin apruebe la cuenta.

### 4.3 Recupero y seguridad de cuenta

- Recupero y cambio de contraseña: flujos de **Keycloak** (`/auth/account/password`, portal de cuenta).
- Bloqueo/desbloqueo y reset de contraseña por administrador (Admin API Keycloak).
- Onboarding y perfil (`/onboarding`, `/profile`). En Mi perfil la persona cambia nombre, apellido,
  correo, celular y fecha de nacimiento; el **usuario** se ve bloqueado. Nombre y correo se cambian
  también en la cuenta de ingreso (Keycloak): si no se pueden cambiar ahí, no se guarda nada.
- Auditoría de acciones sensibles.

---

## 5. Gestión de usuarios (administración)

**Pantalla:** `/admin/users`

- Listado con filtros (rol, estado aprobación, activo/inactivo, búsqueda).
- Creación y edición de usuarios del personal.
- Asignación de rol/perfil organizacional.
- Aprobación de registros pendientes (exige el correo verificado) → le llega un **correo de cuenta
  aprobada** y dispara la **sincronización Moodle** si la integración está activa. Una cuenta sin
  aprobar o dada de baja nunca se crea en Moodle, aunque ya tenga eventos asignados.
- **Rechazo** de una solicitud (`POST /admin/users/:id/reject`, motivo opcional): borra la cuenta, el
  acceso de Keycloak y las sesiones, y avisa por correo si la dirección estaba verificada. Sólo para
  cuentas sin aprobar y sin actividad (eventos, asistencias, licencias, libretas, suplencias, pases de
  lista ni cuenta Moodle); una cuenta con historia se da de baja.
- **Baja** (`PUT /admin/users/:id` con `isActive: false`): conserva todo lo pasado y cancela lo que
  viene. **No hay borrado definitivo**: borrar a una persona dejaba sin autor la auditoría, las
  notas, los visados y las marcas cargadas a mano, y se llevaba sus tipos de evaluación. Nadie se da
  de baja ni se pasa a pendiente a sí mismo (`OWN_ACCOUNT_STATUS`), y una cuenta aprobada de
  Secretaría, Dirección o Adscripción la da de baja, la pasa a pendiente o le cambia el perfil sólo
  Administración (`MANAGEMENT_ACCOUNT_ADMIN_ONLY`); la pantalla no lo ofrece y lo explica en la ficha.
- Bloqueo por 15 minutos y reset de contraseña.
- Las confirmaciones (aprobar, rechazar con su motivo, dar de baja o de alta, pasar a pendiente,
  bloquear, restablecer la contraseña, guardar la ficha) son un diálogo de la app (`ConfirmDialog`),
  no los cuadros del navegador.
- Vinculación con datos de contacto y documento.
- Notificaciones al usuario ante cambios relevantes.

---

## 6. Ciclos lectivos, cursos y materias

### 6.1 Ciclos lectivos

**Pantalla:** `/admin/school-years`

- CRUD de años lectivos (fechas, estado activo).
- Un ciclo **activo** a la vez para operaciones por defecto.
- Comparación entre ciclos (`/admin/school-years/compare`).

### 6.2 Cursos y asignaturas

**Pantalla:** `/admin/courses`

- Catálogo de **cursos por ciclo lectivo** (p. ej. orientaciones distintas = cursos distintos).
- **Materias/asignaturas** asociadas a cada curso. La asignatura es del catálogo (la misma en todos
  los cursos y ciclos); su lugar en el plan es de cada curso y ciclo. **Quitar del plan** pregunta
  con un diálogo de EduTrack y la quita sólo de ese curso: sigue en los otros, en los ciclos
  anteriores, y lo cargado (clases, libretas, notas) no se borra. Si está en el plan de todo el nivel,
  lo dice y se quita de todos sólo si se confirma aparte. **Renombrarla** la renombra en todos los
  cursos que la tienen, y el formulario avisa en cuántos.
- Asignación de docentes a materias donde aplica.
- Soporte a bloques de clase contiguos para lógica de asistencia docente.

### 6.3 Días no laborables

**Pantalla:** `/admin/licenses` → «Días no laborables» · **API:** `non-working-days`

- Los marca Administración o Secretaría **por período**, en el mismo calendario que las licencias:
  primer día y último, o uno solo. Se guardan todos los días, también sábado y domingo.
- La lista muestra cada período en una fila ("29/06/2026 al 10/07/2026", 12 días) y se **edita**
  (acortar, alargar, cambiar el motivo) o se **elimina** entero. Los que se cargaron día por día se
  ven igual, aunque les falte el fin de semana.
- Si el período pisa un día ya marcado con otro motivo (un feriado en medio de unas vacaciones),
  dice cuál es y pregunta antes de reemplazarlo.
- Esos días no se pasa lista, el reloj no toma marcas, no se crean suplencias ni actividades
  sueltas, no cuentan en la liquidación, y la agenda los muestra como «No laborable».
- **Pendiente:** Asistencia del personal y sus indicadores todavía no los descuentan: una clase de
  un día no laborable figura como ausencia.

---

## 7. Estudiantes (matrícula administrativa)

**Pantalla:** `/admin/students`

Registro **sin login obligatorio** del alumnado:

- Datos personales, documento, curso, ciclo lectivo.
- Contacto, tutor, dirección, notas de acceso al liceo.
- Vencimiento de ficha médica.
- Estados de matrícula: activo, retirado, egresado, transferido.
- **Cuotas**: seguimiento anual y/o mensual (pagado, monto, notas), en **Mensualidades**
  (`/admin/tuition`), con su propio permiso (`tuition.manage`: Administración y Secretaría). Dirección
  y Adscripción gestionan la matrícula sin ver los pagos: la ficha y la lista no les traen cuotas, y
  mandarlas al guardar es 403 (`TUITION_FORBIDDEN`).
- Filtros por ciclo lectivo y curso. El buscador encuentra por cualquier parte del nombre y del
  apellido, en cualquier orden y sin tildes, o por la cédula con o sin puntos.
- **Eliminar** a un estudiante sólo se puede si no tiene historia: con notas, asistencias, cuotas
  pagas o registros de seguimiento (adecuaciones, justificativos, juicios de reunión, previas,
  conducta) se da de baja su matrícula.
- La ficha edita la matrícula **del año que se está viendo**. A quien egresó o se fue se le corrige la
  última, y no vuelve a quedar matriculado en el ciclo en curso. La orientación se elige y se conserva
  al editar; el resultado del año, la baja y su año se pueden borrar si se cargaron por error.

**Pantalla estudiante con cuenta:** `/student/attendance` (consulta limitada si el usuario tiene rol STUDENT y permisos).

---

## 8. Eventos y turnos

**Administración:** `/admin/events`  
**Propias:** `/me/events`, `/teacher/events`, `/staff/events`

- Creación de **eventos** (turnos, clases, reuniones) con fecha/hora, tipo, usuario asignado.
- Asociación a **ciclo lectivo** y, cuando corresponde, curso/materia.
- Estados: programado, en curso, finalizado, cancelado.
- Cancelación y edición con permisos. **Cancelar o eliminar pregunta antes con un diálogo de
  EduTrack que dice qué pasa con cada actividad:**
  - Una serie que **ya tuvo clases** no se borra: termina hoy (o ayer, si la clase de hoy todavía no
    empezó) y lo que viene queda cancelado. Las clases dadas siguen en la asistencia del personal y
    en la liquidación; los cambios de un día y las suplencias previstas desde ahí se cancelan.
    «Reactivar» devuelve lo que viene. En la lista queda como dos filas: la serie «hasta» el corte y
    lo cancelado «desde» el día siguiente.
  - Lo que **todavía no empezó** se cancela entero, y «Reactivar» lo devuelve.
  - Lo que **ya pasó entero** (una clase suelta o una serie terminada) se cancela, pero sale de la
    asistencia del personal y de la liquidación: el diálogo lo avisa en rojo, porque es sólo para lo
    cargado por error.
  - El formulario de edición no ofrece «Cancelado» (se cancela con «Cancelar»).
- Al asignar usuario a evento → **ensure Moodle user** si integración activa.
- Notificaciones in-app a usuarios afectados.
- Filtros por fecha, usuario, curso, ciclo.

---

## 9. Asistencia del personal

> Es la asistencia de **docentes y funcionarios**. La de los estudiantes es otra cosa: se pasa en
> el pase de lista (§11 bis) y se controla en "Asistencia de estudiantes". En pantalla, ninguna de
> las dos se nombra sin decir de quién es.

### 9.1 Gestión administrativa

**Pantalla:** "Asistencia del personal" (`/admin/attendance`)

- Listado institucional con filtros: fechas, usuario, tipo (entrada/salida), estado, rol, ciclo lectivo.
- Edición y baja de registros (según permisos).
- **Registrar marca** (Secretaría y Administración, `attendance.update` `all`): si el reloj no tomó a
  un docente (se cortó la luz, no le leyó la huella), se carga su entrada o salida con la **hora
  real** y un **motivo** obligatorio, desde el encabezado o desde la fila «Sin marca» de esa clase.
  Es opcional: sin marca, la clase es ausencia. Sólo clases que existieron ese día, hasta 30 días
  atrás (lo mismo que acepta el reloj), ni con licencia ni en feriado; un día con suplente, la marca
  es del suplente. Antes de guardar dice cómo va a quedar («Tarde: 12 min después del inicio»).
  Queda como **«Cargada a mano»**, con quién y por qué, en la tabla, en Mis asistencias del docente y
  en la liquidación, y en la auditoría. **Si después llega la marca del reloj** para esa clase (estaba
  sin conexión y la tenía guardada), vale la del reloj.
- Una ausencia que no vino del reloj no pasa a «Presente» con «Editar»: se registra la marca, con su
  hora y el motivo.
- **Nadie marca su propia asistencia**: el docente y el funcionario sólo ven sus marcas.
- Estados típicos: presente, tarde, ausente, salida anticipada, etc.
- Vinculación opcional a **evento** del día.
- Exportación a **Excel y PDF** (ver sección Reportes).

### 9.2 Vista personal

- `/me/attendance`, `/teacher/attendance`, `/staff/attendance`: historial propio. No se marca desde
  acá: la marca la pone el reloj y, si no la tomó, la carga Secretaría. Una marca cargada a mano
  dice «Cargada a mano por …: motivo».
- **Abre en el ciclo lectivo hasta hoy** (`GET /attendance/my-school-year`), no el 1 de enero; entre
  ciclos, en el año calendario.
- **Cada número dice de cuántos sale:** asistencia («36 de 40 clases y turnos con entrada marcada»),
  puntualidad (a tiempo de los que marcaron entrada, con los minutos tarde), faltas (sin justificar,
  justificadas y con suplente), horas trabajadas de las planificadas, licencias del período y, aparte,
  las clases que cubrió como suplente. Son las propias (`ownStats` de `/attendance/summary`): las
  coberturas no suman a la asistencia.
- Una clase que dio un suplente dice "Ausencia con suplente" (en ámbar, no una falta en rojo), una
  licencia dice "Licencia", y las salidas van en neutro. Arriba, «12 entradas · 11 salidas · 2
  faltas y ausencias» en vez de un total mezclado.
- **Mis licencias** dice cuántos días tiene cada una, marca la «Vigente hoy» (o «Empieza el 12/11»)
  con icono y texto, y la pone primero.

### 9.3 Biométrico (ADMS)

**Protocolo ZKTeco iClock (F22, push directo):** rutas `/iclock/*` en puerto **8081** (y también en el puerto API). El terminal envía ATTLOG; ver `docs/BIOMETRICO_F22.md`.

**Endpoint JSON:** `POST /biometric/adms-ingest`

- Autenticación por secreto del dispositivo (`x-biometric-secret`) e identificación `deviceCode`.
- Mapeo **deviceUserId → usuario** (`BiometricUserMapping`).
- Registro de fichadas CHECK_IN / CHECK_OUT con timestamp.
- Idempotencia por `externalId` cuando se envía.
- Cálculo de **tardanza** según hora configurada en ajustes (`biometricLateHour/Minute`) y tolerancias.
- Asociación automática al **evento/clase** del instante (bloques contiguos para docentes).
- Creación de **incidencias** (llegada tarde, etc.) y reconciliación con licencias.
- Seed de mapeos de prueba: `prisma/seed-biometric-adms.mjs`.

### 9.4 Monitor automático de asistencia

- Job en backend que evalúa eventos con tolerancias configurables:
  - Minutos de gracia para **no-show** (ausencia sin marca).
  - Tolerancia de **tarde** respecto al inicio del evento.
  - Puente entre bloques de clase (`attendanceClassBridgeGapMinutes`).
- Intervalo y activación desde **Configuración del sistema**.

---

## 10. Licencias médicas y laborales

**Admin:** `/admin/licenses`  
**Propias:** `/me/licenses`, `/teacher/licenses`, `/staff/licenses`

- Registro de licencias con fechas, tipo, usuario, documentación.
- Estados activo/inactivo; impacto en reconciliación de asistencia e incidencias.
- **Una licencia es de días enteros** (`services/medical-leave-dates.ts`): cubre desde las 00:00
  del primer día hasta el final del último en hora institucional, para la conciliación, la marca de
  entrada, las incidencias y la biometría. Se guarda con la fecha UTC del día; antes se comparaba
  ese instante y una licencia "del 3 al 7" iba de las 9:00 del 3 a las 9:00 del 7.
- **En vivo:** cargar una licencia justifica sólo las clases que ya terminaron. Las que vienen
  aparecen como ausencia justificada cuando termina cada una (la ausencia virtual ya mira las
  licencias); antes, cargar el lunes una licencia para el jueves creaba la ausencia del jueves en el
  momento. `npm run fix:license-future-absences` (dry-run; `-- --apply`) borra las ausencias
  futuras que creó el comportamiento anterior.
- **Desactivar o acortar** una licencia deshace lo que ya no cubre: lo que la licencia creó se
  borra (la ausencia vuelve a calcularse en vivo) y lo que justificó vuelve a sin justificar. No se
  tocan las justificaciones a mano ni lo que otra licencia vigente sigue cubriendo.
- **Ciclo lectivo:** la licencia no tiene ciclo propio; aparece en un ciclo si está vigente algún
  día de él, comparando días (antes una licencia que empezaba el último día del ciclo quedaba
  afuera). Un ciclo sin fechas cargadas es su año calendario; antes el filtro se ignoraba y se
  veían las licencias de todos los años. Al crear una licencia de otro ciclo, la pantalla avisa
  que no va a aparecer en la lista que se está mirando.
- **Filtros:** usuario, estado, tipo y un período (desde/hasta) que trae las licencias vigentes
  algún día de él, también las que empezaron antes o terminan después.
- **Lista paginada** (50 por página, ordenadas por fecha de la licencia) con los totales del
  filtro entero; antes se veían sólo las 20 cargadas más recientemente. El selector de personal
  trae a todos, también después del usuario 100.

---

### 10 bis. Quién cubre las clases: suplencias por período (con o sin licencia)

**Con licencia:** `/admin/licenses` → «Suplencias» en la licencia de un docente (se abre solo al crearla).
**Sin licencia:** `/admin/events` → «Suplencia por período»: qué se cubre (un docente, un curso y materia
o una sola clase de ese curso y materia), período y motivo. Con curso y materia cada clase muestra su
titular, y nadie suple su propia clase.
**Permiso:** `events.update` con alcance `all` (con licencia, además `licenses.update`): Administración y Secretaría.

- Es el mismo panel en los dos casos: las clases del docente en esos días, cada una con su suplente,
  su período (calendario de rango, "del 1 al 8") y sus días; "Mismo suplente/período para todas".
- Cada día cubierto es una suplencia común (`createSubstitution`): la clase figura «Suplida» en la
  Agenda, el suplente marca y pasa la lista, entra a la libreta del grupo hasta 7 días después de su
  última clase, Moodle lo matricula por ese tiempo y recibe un aviso.
- **Lo único que cambia con licencia:** al titular la ausencia le cuenta justificada; sin licencia,
  sin justificar. La suplencia recuerda la licencia (`Substitution.medicalLeaveId`) y el historial de
  licencias dice cuántas clases cubre cada una y quiénes.
- Acortar o dar de baja la licencia borra sus suplencias que todavía no pasaron; las pasadas quedan.
- Rutas: `GET/POST /medical-leaves/:id/coverage` y `GET/POST /substitutions/coverage`
  (`services/leave-coverage.ts`).

## 11. Incidencias de asistencia

- Tipos: llegada tarde, no-show docente, salida anticipada, etc.
- Generación automática desde biométrico/monitor o gestión asociada a eventos.
- «Docente no presente en aula» avisa en la campana a quien controla la asistencia del personal
  (Secretaría y Administración: `attendance.update` para todo el centro).
- API dedicada (`attendance-incidents`).

---

## 11 bis. Pase de lista estudiantil

Concepto **distinto** de la asistencia del personal: `Attendance` registra al personal (marcas
biométricas, ligadas a `User`), mientras que el pase de lista lo carga el docente sobre sus
estudiantes, que no tienen cuenta en EduTrack. Son modelos y enums separados a propósito.

**Pantallas:** `/me/roll-call` (agenda del día del docente) y `/me/roll-call/[eventId]/[ymd]`
(la planilla, pensada para el celular). Control: `/admin/student-attendance`.

- **Agenda del día del docente:** el día se elige con flechas o con la fecha, y viaja en la URL
  (`?date=`). Las clases se ordenan en **Ahora**, **Sin pasar** (terminó y todavía está en plazo),
  **Más tarde** y **Terminadas**. Hoy, arriba van además las **listas atrasadas** de días
  anteriores que todavía se pueden pasar, con hasta cuándo («Vence el jue 6/11 a las 12:40»).
  - Salen de `GET /student-attendance/mine/pending`: el mismo cálculo de "Listas sin pasar" de
    administración (`loadPendingOccurrences`), sólo las propias, en plazo, sin cerrar y sin licencia
    ese día si es el titular. El día cubierto como suplente es del suplente.
  - El plazo se dice como lo fijó administración (`windowPhrase`): no siempre es una semana.
  - Cada clase muestra el grupo, la asignatura, la hora y el estado de la lista: "Abre 09:50",
    "Pasá la lista", "Sin pasar", "Pasada 10:07" o "Fuera de plazo".
  - Con suplencia dice quién da la clase: "Suplencia: cubrís a …" o "La pasa … (suplencia)".
    Para administración dice "Docente: …".
- **La planilla dice qué clase es:**
  - el grupo y la asignatura;
  - el día en palabras, con la hora;
  - el titular o el suplente;
  - quién pasó la lista y a qué hora.
- **La lista abre 10 minutos antes de la clase** (`ROLL_CALL_OPENS_BEFORE_MINUTES`). Antes no se
  puede pasar, ni siquiera desde administración ni desde la libreta: nadie sabe todavía quién vino.
  El servidor responde `NOT_STARTED` con la hora de apertura (`opensAt`). La planilla abierta antes
  de hora se habilita sola al llegar esa hora.
- **Aviso en toda la app:** mientras la clase está abierta y la lista sin pasar, aparece una franja
  debajo del encabezado, en cualquier pantalla, con el botón "Pasar lista".
  - Si una clase de hoy terminó sin lista, la franja pasa a ámbar y se puede dejar para más tarde
    (una hora).
  - No avisa al titular que cubre un suplente, ni a quien tiene licencia ese día, ni en un día no
    laborable.
  - Datos: `GET /student-attendance/reminder`, siempre con las clases propias.
- **Administración ve el estado de cada lista del día:**
  - en "Clases del día" del Inicio, con "Listas pasadas: X de Y";
  - al tocar una clase en la Agenda: quién la pasó, a qué hora y cuántos presentes, tardes y
    ausentes hubo (`GET /admin/student-attendance/sessions/:eventId/:ymd/status`).
  - En los dos lugares hay enlace a la lista, si se puede pasar con alcance total.

- **Estados:** Presente, Llegada tarde, Ausente, Ausente justificado. El docente marca los
  primeros tres; el justificado es acto de administración y deja una fila de transición
  (`StudentAttendanceJustification`) con motivo obligatorio, igual que en el personal.
- **Unidad:** una lista por **ocurrencia de clase**, identificada por `(eventId, día civil)`.
  Dos horas seguidas del mismo grupo son dos listas distintas.
- **Presente por defecto:** una lista que nunca se pasó abre con todos presentes; el docente sólo
  toca a quien faltó o llegó tarde. Una lista ya pasada muestra lo guardado.
- **En los días de una APE** la lista abre sólo con los que van en esa materia («6 de 31 van a APE») y
  empiezan presentes ellos. A los demás no se les pone nada: ni presente ni falta. «Todos» trae al
  grupo, por si vino alguno más, y al marcarlo queda en la lista. Copiar la hora anterior y los
  totales cuentan a los mismos.
- **Marcación para celular:** cada estudiante tiene un único botón de estado, de al menos 48 px,
  que recorre **Presente → Ausente → Llegada tarde → Presente**. El color se acompaña con texto e
  icono. La búsqueda por nombre o documento conserva las marcas del grupo completo. El resumen y
  el botón Guardar quedan al pie, con indicación de cambios pendientes; durante el guardado se
  bloquea la edición para no perder marcas. Las notas son opcionales y se despliegan por alumno.
- **Copiar la hora anterior:** si el mismo grupo ya tiene una lista tomada ese día, se ofrece
  precargarla. Es siempre una sugerencia que el docente confirma, y los alumnos que no estaban
  en la hora anterior quedan explícitamente sin marcar (se les saca el "presente" por defecto).
- **Cohorte:** se resuelve desde el evento con la misma precedencia que la integración Moodle
  (`courseOrientationId` > `orientationId` > tronco común) sobre las matrículas activas del ciclo.
- **Ventana de edición:** se abre 10 minutos antes de la clase. El docente puede pasarla o
  corregirla **hasta una semana** después del fin de la clase (`studentRollCallEditWindowHours`,
  por defecto y como máximo 168 h). El plazo se cuenta siempre desde el fin de la clase: pasarla
  tarde no abre otra semana. Después solo administración, con auditoría.
- **Lista pasada fuera de hora:** si el docente (titular o suplente) pasa por primera vez la lista
  de una clase que ya terminó, Dirección recibe un aviso (`ROLL_CALL_LATE`, campana y push) con la
  clase, el día y cuándo se pasó. Las correcciones posteriores no vuelven a avisar.
- **Listas sin pasar:** una clase terminada sin lista queda **pendiente**; no se generan faltas
  automáticas. Administración las ve en un panel por curso y fecha.
- **Faltas:** se guardan por clase y el día se **deriva** al leer; las clases sin lista tomada no
  entran en ningún denominador. El umbral `studentDailyAbsenceThresholdPercent` sólo consolida el
  día de un curso sin nivel: EBI y EMS usan la regla del día (abajo).
- **La llegada tarde es la media falta, en todos los niveles.** El docente ya no elige "Media
  falta" en la libreta: marca falta o llegada tarde.
- **Ciclo básico (EBI, 7.º a 9.º) y bachillerato (EMS) cuentan la falta por día**, sin umbral. En
  EMS es el REEMS (Plan 2023): la inasistencia se registra "en dicha jornada" (art. 47) y las
  fictas son las injustificadas más el 50 % de las justificadas, sin fracciones (art. 53):
  - faltar a **una sola** clase del día (sin justificar) ya es la falta del día;
  - una **llegada tarde** vale media falta y **no se justifica**;
  - una **ausencia justificada** vale media falta.

  El día vale la marca más pesada, no la suma: dos tardes son media falta, y tarde + ausencia es
  una falta (no una y media). El peso manual (`absenceWeightHundredths`) se ignora: el docente no
  ve la opción "Media falta" y al justificar no se elige cuánto vale.
- **Justificativos** (certificado médico, viaje, duelo…): un período con motivo
  (`StudentAbsenceJustificationRange`) en "Asistencia de estudiantes" → "Justificativos".
  - Valen para estudiantes de **cualquier nivel**.
  - Los cargan sólo administración, dirección y adscripción (`student-attendance.justify` con
    alcance `all`); el docente no.
  - Puede ser **previo**: las ausencias que se marquen en esos días entran ya justificadas, a nombre
    de quien lo cargó.
  - O **posterior**: al cargarlo justifica las ausencias ya marcadas del período.
  - La falta justificada vale media en los dos niveles.
  - Funcionan como las licencias del personal: «Nuevo justificativo» elige al estudiante y marca
    el período en el calendario de rango (un día, o del 1 al 8), con el motivo.
  - La lista es la del ciclo, de a 50: se busca por nombre, cédula o motivo (sin tildes: «perez»
    encuentra a Pérez) y se filtra por período (los que cubren algún día), curso y estado
    (activos o revocados). El nombre abre la ficha de asistencia del estudiante.
  - Si el docente marca presente o tarde, gana su marca.
  - Revocar un rango deja de aplicarlo de ahí en adelante, pero no deshace lo ya justificado.
- **Suplencias: un día cubierto, la lista es del suplente.**
  - La pasa el suplente oficial de ese día, y queda a su nombre.
  - Le llegan a él los avisos y figura como responsable en "Listas sin pasar"; el filtro por
    docente lo encuentra.
  - El titular ve la planilla de ese día pero no la pasa ("La pasa el suplente"). Administración
    sí puede.

---

## 11 ter. Libreta digital de calificaciones

Libreta por asignatura y grupo, con EduTrack como **fuente de verdad** de las notas. Reemplaza al
puente Excel hacia Moodle, que no persistía nada y era sólo para administración.

**Módulo propio, fuera de Académico:** todo vive bajo `/libreta`. La metáfora es el Libro del
Profesor de papel — una libreta es un libro con capítulos siempre visibles a la izquierda, no una
pantalla con paneles apilados.

**Pantallas del docente:** `/libreta` (mis libretas, con filtros Libreta / Asignatura, y Docente
sólo para quien ve las de todos) y `/libreta/[id]`, que abre el Libro del Profesor.

- **Cada tarjeta dice en qué está la libreta** (`GET /gradebook/mine/summary`): la reunión que viene
  con su plazo («cierra el 14/11» o «venció el 14/11»), la etapa (Cargar → Cerrar → Revisión →
  Visada), qué falta y de quiénes («3 sin R (rendimiento): Pérez, Ana · Gómez, Beto y 1 más») y lo
  observado. De una suplencia, sólo hasta cuándo la tiene. Los filtros de estado son «En curso» e
  «Histórico», como el encabezado de la libreta.
- **«Lista para cerrar» pide lo mismo que el control** (`meetingReadiness`): en una reunión de
  boletín, además de R, C, juicio e informe del grupo, las evaluaciones de los tramos que informa,
  con nota (o «No rindió») para todo el grupo. El panel de cierre muestra la etapa de todas las
  reuniones (`GET /gradebook/:id/meetings`), abre la del aviso (`?periodId=`), y los faltantes de
  notas llevan a la carta del alumno en Calificaciones.
- **No se ofrece lo que después falla:** una nota de un período cerrado o fuera de plazo muestra un
  candado con el motivo («Período cerrado», «Plazo vencido el 12/10») en vez del lápiz y el tacho;
  una nota nueva sólo se puede poner en un tramo abierto y con una fecha dentro del plazo, y el
  backend rechaza las dos cosas al crear la evaluación.
- **Un solo selector de libreta:** el del encabezado. Si hay cambios sin guardar en el cierre,
  pregunta antes de cambiar de grupo.
- **Seguimiento del grupo** (sección `seguimiento`, `GET /gradebook/:id/indicators`): las faltas a
  las clases de esa materia (clases con lista y marcas como base; sin justificar, justificadas y
  tarde, por alumno), la R en alerta del último boletín con notas («4 de 30 … todavía sin cerrar»)
  con la distribución por tramo, y quiénes subieron, bajaron o siguen igual respecto del boletín
  anterior. Es sólo de esa libreta: nunca notas de otras materias, cuántas materias tiene bajas un
  alumno ni sus previas, y sin los umbrales de 18 y 25 faltas (son del liceo). El suplente no lo ve.
- En la lista del grupo, las faltas dicen «N faltas en el liceo» en texto neutro: ya no se pintan de
  ámbar y rojo a las 10 y 20, una escala que no era ningún umbral. El menú depende de quién mira
(`sectionsFor` en `lib/libreta/menu.ts`):
- **Suplente:** sólo **Tus notas (suplencia)** (`evaluaciones`), con la lista del grupo. Ver
  "Acceso del suplente" más abajo.
- **Docente titular:** `planificacion`, `desarrollo`, `evaluaciones` y `cierre`. Lo que Dirección
  le observó en el visado lo ve en *Cierre de períodos*, en el panel de esa reunión. La libreta ya
  no tiene sección de mensajes: la supervisión le escribe por la mensajería 1 a 1.
- **Supervisión** (Administración, Dirección y Adscripción): las mismas cuatro, que también editan, y
  **Revisión y visado** (`visado`): de a una reunión cerrada, primero lo que cerró el docente (C, R
  y juicio de cada alumno, informe del grupo, y si dio lo que planificó: planificación al lado del
  desarrollo clase a clase) y abajo la decisión: visar, hacer una observación o reabrir. También
  escribirle al docente.

Una sección que no es de quien mira vuelve a la portada de la libreta. Las inasistencias ya no son
una sección: salen del pase de lista y se ven en la carta de cada alumno.

**Inasistencias en la asignatura.** Para que el docente lleve su control, la carta del alumno (en
*Calificaciones*) dice cuántas clases de esa asignatura faltó sin justificar, cuántas con
justificación y cuántas llegó tarde: arriba las del año («Inasistencias del año en Biología: 2 sin
justificar · 1 llegada tarde») y al pie de cada período las suyas. Una entrega cuenta los días de
los tramos que informa. Sólo cuentan las clases de esa libreta con lista pasada, y cada clase una
vez. No son las faltas oficiales: ésas son del liceo, se cuentan por día y son las de la portada
de la libreta y del boletín. El suplente no las ve.
Cada sección lleva en el menú una línea que explica para qué sirve: "Precierre" o "Visado" no se
entienden solos. Contraído, el menú muestra la abreviatura de cada sección; en el celular las
secciones se eligen de un selector, para no empujar el contenido una pantalla hacia abajo.

**Pantallas de supervisión:** `/libreta/reunion` (matriz del grupo), `/libreta/control` (control y
visado; `/libreta/visado` redirige a su paso de visado), `/libreta/estudiante/[id]` (ficha) y
`/libreta/configuracion`
(parametrización académica). Entradas globales de trabajo: `/libreta/evaluaciones` y
`/libreta/cierre-alumno` (*Cierre de períodos*: C, R e informe de todo el grupo o alumno por alumno,
y el cierre de cada entrega; `/libreta/cierre-libreta` era la misma pantalla y redirige).

**Cierre de períodos.** Abre en *Todo el grupo* (la tabla de C, R y juicio de cada alumno por
reunión, más el informe del grupo); *Alumno por alumno* abre la carta de uno con todas sus notas.
Arriba, el panel *Reuniones y cierre* tiene una fila por reunión con su etapa en palabras
(Abierta, Lista para cerrar, En revisión, Observada, Reabierta, Visada). La reunión en curso se
despliega con la línea de etapas (Cargar → Cerrar → Revisión → Visada) y:

- si falta algo, qué y de quién: R, C, el juicio o el informe del grupo, con los nombres (cada uno
  abre la carta de ese alumno) y un acceso a la tabla del grupo en esa reunión;
- si no falta nada, el botón «Cerrar» con su confirmación (cerrar una entrega cierra sus tramos);
- cerrada, cuándo se cerró y lo que le observaron en el visado, con su texto. Administración la
  reabre desde ahí, con motivo.

La columna *Estado* de la carta dice en palabras si el período está abierto (hasta qué día),
todavía no se habilita, está cerrado o reabierto, y si al alumno le falta completar algo.

- **Unidad:** una libreta es `(ciclo, oferta de curso, orientación opcional, asignatura)`. En
  EduTrack el "grupo" es el curso más su orientación —no hay grupos paralelos—, así que esa clave
  coincide exactamente con la que la integración Moodle deriva de un evento: la libreta y su curso
  Moodle `SUBJECT_COURSE` son la misma cosa vista desde dos lados (`GradeBook.scopeKey`).
- **Generación automática:** las libretas se derivan de los eventos de clase del ciclo. Corre
  sola cada hora sobre el ciclo activo (y al minuto de arrancar el servidor), y administración
  puede correrla en *Configuración de libreta → Libretas* después de cargar el horario
  (`POST /admin/academic-config/gradebooks/provision`). No hay tabla de asignación docente: quién
  dicta qué sólo existe en el horario. Es idempotente, sólo reescribe el titular si cambió, no
  revive libretas archivadas y respeta la oferta del ciclo (un curso no ofertado no genera
  libretas). El resumen avisa las clases sin asignatura o curso, que no generan libreta.
- **Acceso:** el titular, y por un tiempo el suplente que cubrió alguna de sus clases.
  Administración, Dirección y Adscripción leen y editan todas las del centro (`gradebook.read` y
  `gradebook.grade` con alcance `all`); Secretaría no tiene libretas.
- **Acceso del suplente: provisorio y sólo a lo suyo.**
  - Dura desde su primera clase cubierta hasta **7 días después de la última**. Después la libreta
    desaparece de "Mis libretas" y no la puede abrir. La tarjeta y la libreta dicen hasta cuándo.
  - Ve la lista del grupo y la hoja de cada alumno, y **agrega notas** (de grupo o sueltas). Ve y
    corrige sólo las que cargó él.
  - No ve nada del titular: sus notas, planificación, desarrollo, conducta (C), rendimiento (R),
    cierre, mensajes, historia ni exportaciones. El servidor se lo cierra por defecto.
  - El titular ve las notas del suplente en la carta y en el detalle, marcadas "Suplente: Nombre",
    y las puede corregir como las suyas.
- **Calificar y planificar también son permisos distintos.** `gradebook.grade` cubre evaluaciones,
  notas y juicios conceptuales; `gradebook.plan`, la planificación y el desarrollo del curso.
  **Administración, Dirección y Adscripción tienen los dos** (y cierran y reabren períodos):
  corrigen cualquier libreta; además Dirección la visa y Adscripción la observa. Hasta el
  09/11/2026 Dirección y Adscripción la veían sin editarla; como la autorización lee los permisos de
  la base, el arranque se los prende (`ENFORCED_PROFILE_PERMISSION_SCOPES`). Las pantallas lo respetan (`access.canGrade` y
  `access.canPlan` en `GET /gradebook/:id`). Si administración corrige la planificación de otro,
  queda en la auditoría (`GRADEBOOK_PLANNING_UPDATED`) y la planificación muestra quién la modificó
  por última vez. Un registro del desarrollo se corrige en la misma fila
  (`PATCH /gradebook/:id/development/:entryId`); corregirlo y borrarlo quedan auditados.
- **Pasar lista desde la libreta** ya no tiene pantalla propia: se pasa en `/me/roll-call`. El
  endpoint `PUT /gradebook/:id/absences/day` sigue las mismas reglas (ventana del docente, planilla
  cerrada por administración, administración fuera de plazo auditada).
- **Estructura de la planilla del liceo.** La carta del alumno reproduce los bloques de la planilla
  que el liceo usaba en Excel (`docs/Prototipo Libreta.xlsx`), para no cambiarle la operativa al
  docente. Cada período tiene un **tipo** (`AcademicPeriod.kind`):
  - *Diagnóstico* (reunión de trayectorias): sólo texto por estudiante.
  - *Tramo* (Marzo–Abril, Mayo–Junio, Julio, Agosto–Setiembre, Octubre–Noviembre, Diciembre, APE
    Febrero): columnas **Or · Otras · Ev** con las notas sueltas —nunca un promedio—, **Prueba** si
    hubo prueba semestral, y **C · R**. La columna de cada nota la define el tipo de actividad
    (`ActivityType.category`), editable en la configuración.
  - *Entrega* (1.ª a 4.ª, cada una con su reunión): **informe de actuación · C · R**. No admite
    notas sueltas: ni el docente ni la importación de Moodle pueden cargar evaluaciones ahí.
- **C = conducta, R = rendimiento.** **C** es una nota entera del **1 al 10** de conducta del
  estudiante en la asignatura (`PeriodGrade.conductValueHundredths`), igual que la conducta
  institucional de adscripción. Se carga y muestra como número en la libreta, los boletines y las
  exportaciones; no se reemplaza por juicios como «Buena» o «Mala». **R** es el rendimiento, con la escala
  del nivel, y lo pone el docente en su libreta (`PeriodGrade.meetingValueHundredths`). **La nota
  oficial es siempre R** (`officialPeriodValue`): la usan el boletín, el promedio de la reunión, la
  ficha académica y los indicadores. Mientras no haya R, la materia figura pendiente.
  `PeriodGrade.valueHundredths` es la "C" anterior (la calificación del docente antes del cambio):
  ya no se carga ni se exige; la matriz la muestra como *propuesta* si no hay R.
  `npm run backfill:period-rendimiento` (dry-run; `-- --apply`) copia esa nota vieja a R donde R
  está vacía, sólo en libretas del ciclo en curso.
- **Períodos con reunión** (`AcademicPeriod.isMeeting`): las entregas, Diciembre y APE Febrero. Son
  los que listan la reunión, el boletín, el visado y el control. Si exigen rendimiento, cerrar exige
  R de cada alumno y, si además son reunión, también C (`MISSING_GRADES`, `MISSING_CONDUCT`).
- **En una APE la planilla abre con los que van** (`services/gradebook/ape.ts`, campo `ape` de
  `GET /gradebook/:id/periods/:periodId`): quienes tienen R en alerta en la última reunión de boletín
  y quienes el liceo derivó en esa materia; en la de febrero, los que no la salvaron en diciembre.
  «Todos» muestra al resto del grupo. Es sólo una vista: se califica a cualquiera y para cerrar una
  APE no se exige nada. El visado de Dirección abre igual. Pasa lo mismo al **pasar la lista** en esos
  días, en **Calificar a todo el grupo**, en las cartas con ese período elegido y en la planilla de una
  evaluación del grupo. Si ya hay marcas o notas de alguien que no va, abre con todos: no las esconde.
- **Pasar una evaluación a otro tramo o a otra fecha** sigue las reglas de crearla ahí: un tramo
  cerrado no la recibe y el docente no le pone una fecha fuera de plazo. La pantalla ofrece sólo los
  tramos abiertos.
- **Salir con algo sin guardar pregunta antes:** en la planificación, la planilla de notas y el cierre,
  al cambiar de sección, de grupo o volver a las libretas.
- **No se cierra con cambios sin guardar** (notas, juicio o informe del grupo): el panel lo avisa. Al
  cerrar o reabrir, la planilla se vuelve a leer en el mismo período.
- **Informe general del grupo** (`GradeBookPeriod.groupReport`): el docente lo escribe por período
  en la sección Cierre (vista del grupo, `PUT /gradebook/:id/periods/:periodId/group-report`). En las
  reuniones de boletín es obligatorio para cerrar (`MISSING_GROUP_REPORT`) y el control de libretas
  lo cuenta como pendiente. Dirección lo lee y lo visa (sección `GROUP_REPORT`).
- **Cerrar una entrega cierra sus tramos** (los que están entre la entrega anterior y ella): una
  entrega cuyas notas de tramo siguieran editables dejaría de significar algo. Se cierra desde la
  sección Cierre de la libreta; si falta algo, se listan todos los faltantes juntos.
- **Escala 1 a 10 en seis tramos**, con los colores de la planilla: 1–2 rojo, 3–4 naranja, 5
  amarillo, 6–7 verde claro, 8–9 azul y 10 azul oscuro. **Se aprueba desde 5.** Cada tramo lleva
  además símbolo y texto (RNF 7.2). El color de la UI sale siempre de la escala, nunca de un umbral
  fijo en el front.
- **Transición:** `npm run seed:remap-ebi-periods` (dry-run; `-- --apply` para aplicar) siembra la
  estructura nueva, mueve las evaluaciones de Mayo, Junio‑Julio y Evaluación Semestral a los tramos
  nuevos, da de baja esos períodos si quedaron vacíos y completa R desde C en los períodos que ya
  estaban cerrados.
- **Parametrización (RF-044, RF-050, RF-041):** escalas con sus tramos y descriptores, períodos por
  ciclo **y nivel** —EBI y EMS tienen calendarios distintos— y tipos de actividad. Todo se edita
  desde administración, sin tocar código.
- **Escalas que la libreta busca por código:** `NUMERICA_1_10` y `NUMERICA_1_12` (C y R de cada
  nivel) y `CONDUCTA`. Configuración no deja desactivarlas ni dejarlas sin mínimo, máximo o tramos
  (`GRADEBOOK_SCALE_REQUIRED`, `_NEEDS_RANGE`, `_NEEDS_LEVELS`), y lo dice en la tarjeta de cada
  una. Antes, desactivar una hacía que la libreta pasara en silencio a la primera escala activa.
  Igual se leen aunque estén inactivas, por si alguna quedó así de antes.
- **Calificaciones:** los valores se guardan en **centésimos** (`8` → `800`), como `amountCents`,
  para que la comparación contra umbrales sea exacta. El tramo de la escala se deriva del valor;
  el descriptor no se persiste.
- **Se califica con la escala del nivel:** 1 a 10 en ciclo básico y 1 a 12 en bachillerato. Notas,
  C y R ofrecen el rango que manda el backend (`periodScale` en `GET /gradebook/:id/options`, `scale`
  en el cierre); antes el selector era 1–10 fijo y en bachillerato no se podía poner 11 ni 12. Una
  nota fuera del rango se ofrece igual, para que tocar el selector no la borre.
- **Notas sueltas y evaluaciones del grupo** (`Assessment.scope`): la carta del alumno crea notas
  sueltas (`INDIVIDUAL`, un oral o una participación) y la planilla *Evaluación del grupo* crea un
  escrito o una prueba para todos (`GROUP`). Desde la carta, la nota de una evaluación del grupo se
  edita sola: título, fecha y período son de la evaluación y no se tocan desde un alumno. Las dos
  admiten "no rindió". `npm run seed:fix-gradebook-assessments` (dry-run; `-- --apply`) marca como
  sueltas las notas de la carta cargadas antes, y pasa a 1–12 las evaluaciones manuales de
  bachillerato que se crearon con la escala 1–10.
- **Historial (§6.2):** toda escritura que cambie una nota deja una fila en `GradeRevision` con
  valor anterior, nuevo, autor, origen y motivo, en la misma transacción que la nota. **La primera
  carga también** (`initialEntry`, sin anterior): la fila de la nota guarda sólo al último que la
  tocó (`gradedBy`), y sin esa revisión se perdía quién la había puesto; no cuenta como corrección.
  El **comentario** también queda (`commentChanged`, anterior y nuevo): cambiar sólo el comentario
  ahora se guarda (antes se descartaba en silencio) y no se pasa a Moodle. En `saveGrades` un
  comentario `null` o ausente no se toca y `''` lo borra: la planilla del grupo manda las notas sin
  comentario. Reenviar lo mismo no escribe ni audita. **Borrar una nota** también deja su fila
  ("Nota borrada"), y el historial sobrevive al borrado (`onDelete: SetNull`, con `assessmentId` y
  `studentId`); antes se iba en cascada con la nota. **C, R, conducta e informe** tienen su propio
  historial (`PeriodGradeRevision`): cargar un dato deja quién lo cargó y corregirlo deja lo
  anterior y lo nuevo (`isCorrection` distingue una cosa de la otra); el origen distingue al docente
  de una corrección de administración. Los dos cierres validan todo antes de escribir y escriben en
  una transacción. Se consulta en *Historial de cambios*, en el detalle del alumno en Calificaciones
  y en el cierre por alumno (`GET /gradebook/:id/history`). Lo cargado antes de este cambio
  (diciembre de 2026) no tiene la fila de su primera carga: su historial empieza en el primer cambio.
- **Datos de una evaluación (§6.2):** editar el tramo, la escala, la fecha, el título, el tipo, la
  descripción o las notas de una evaluación deja `AssessmentRevision` con el antes y el después (del
  tramo, la escala y el tipo, también el nombre que tenían), en la misma transacción. También cuando
  reimportar de Moodle le cambia el tipo o la revive en otro tramo (origen `MOODLE_IMPORT`). Se ve en
  el *Historial de cambios* de cada alumno de esa evaluación; la auditoría (`ASSESSMENT_UPDATED`)
  sólo nombra los campos.
- **Planificación e informe del grupo:** son textos que cada guardado reemplaza. Cada parte que
  cambia deja `GradeBookTextRevision` con el texto anterior y el nuevo, quién y cuándo, en la misma
  transacción. *Historial de cambios* al pie de Planificación y del informe del grupo (también en
  el visado, donde se ve si el texto cambió después de visarlo; `GET /gradebook/:id/text-history`).
- **Ventana de edición:** el docente edita durante `gradebookEditWindowDays` (30 por defecto) desde
  la fecha de la evaluación. Después sólo `gradebook.manage`, y esa escritura se audita esperando
  el write y se marca con origen `ADMIN_CORRECTION`.
- **Snapshot de identidad:** cada calificación copia apellido, nombre y documento, igual que el
  pase de lista: una baja o un cambio de nombre no reescriben una nota ya puesta.
- **Ciclo cerrado:** las libretas pasan a `ARCHIVED` y son de sólo lectura para todos, incluida
  administración.
- **Cierre de período (RF-051, RF-052):** el docente registra la calificación general y el juicio
  conceptual de cada estudiante y cierra el período. El cierre **valida contra la configuración
  del período**: si exige calificación o juicio, no cierra hasta completarlos, y devuelve la lista
  entera de lo que falta para que la UI la marque de una vez. Se registra si el cierre quedó fuera
  del plazo del período (§5.9). La sección Cierre se usa **por alumno** (la carta con todas sus
  notas) o para **todo el grupo en un período** (una tabla con C, R, informe y conducta,
  `GET`/`PUT /gradebook/:id/periods/:periodId[/grades]`), y avisa antes de descartar cambios sin
  guardar al cambiar de alumno, de período o de libreta. Las dos formas siguen las mismas reglas:
  período del nivel de la libreta, abierto y ya habilitado (`PERIOD_NOT_ENABLED`).
- **La libreta del docente no promedia.** El liceo fue explícito: la calificación general del
  período la decide el docente. Al cerrar se muestra cuántas notas cargó —para ver a quién le
  falta—, no un promedio. El indicador automático de RF-061 vive donde se usa de verdad: la matriz
  institucional y la planilla de reunión, con un decimal, para escolaridad y abanderados. Ahí
  tampoco se persiste: guardarlo lo convertiría de a poco en la calificación oficial.
- **Inasistencias globales y media falta.** El liceo cuenta las faltas del estudiante **en el
  liceo**, no por materia: `GET /gradebook/:id` las devuelve del ciclo entero. **En ciclo básico y
  en bachillerato** la regla es automática y **por día** (§11 bis; REEMS arts. 47 y 53 para EMS):
  el día vale su peor marca —ausencia 1, justificada ½, tarde ½—, y libreta, planilla de reunión y
  boletín suman los días; el detalle del alumno muestra cuánto aportó cada uno. Justificar es de
  adscripción y dirección (`student-attendance.justify`), no del docente, que sólo marca
  presente/tarde/ausente; como el peso lo fija el reglamento, al justificar no se elige "falta
  entera / media falta". Sólo un curso sin nivel suma por marca (y usa el umbral diario de
  Configuración).
- **Conducta: la de cada materia.** Cada docente pone la de su asignatura (la **C** de la carta,
  `PeriodGrade.conductValueHundredths`) en cada tramo y entrega —en la carta, por alumno o en la
  tabla del grupo—; el servidor sólo acepta valores de la escala (`CONDUCT_OUT_OF_SCALE`). Usa su
  propia escala (`CONDUCTA`), porque no se mide como el rendimiento. **La reunión no pone conducta
  ni rendimiento propios:** decide sólo el juicio de cada alumno. `StudentConductRecord` (la
  conducta y el rendimiento «de la reunión» de antes) queda por los datos viejos: no se carga ni se
  muestra.
- **Reunión (`/libreta/reunion`):** la matriz del grupo con las R de cada materia, el promedio
  con **un decimal** —hace falta para escolaridad y abanderados—, el juicio de la reunión e
  inasistencias en la misma fila, y los juicios sobre `TeacherMeetingRecord`. **La reunión decide
  sólo el juicio de cada alumno**: R y C son de cada materia. Grupo y período quedan en la URL
  (`?grupo=&periodo=`): la ficha del alumno vuelve a la misma reunión y el enlace se puede
  compartir.
  - **Arriba, cómo va la reunión** (`lib/gradebook/meeting-board.ts`): libretas cerradas («10 de
    12», y las que faltan con su docente: «Sin cerrar: Física (Beto R)»), juicios («12 de 30»)
    y cuántos están en alerta con su base.
  - **Cada materia dice en el encabezado si su docente cerró** (Cerrada ✓, Abierta ○, Reabierta ↺,
    Sin empezar –): con símbolo y palabra, no sólo color.
  - **La matriz deja fijos el encabezado y la columna del alumno** al desplazarse, numera la lista
    (el número no cambia al filtrar) y filtra por «En alerta» y «Sin juicio», cada uno con cuántos
    deja. Promedio (referencia) y Juicio van juntos; la leyenda explica sólo los tramos a la vista,
    la propuesta y el «—».
  - **La columna Juicio** dice si el alumno lo tiene («Escrito») y «Escribir» lleva al editor de
    «Juicios de la reunión» ya abierto, donde al lado de cada nombre se lee lo que se mira para
    escribirlo («Promedio 7,3 · ▲ 3 en alerta»). Ahí se puede dejar sólo a quienes les falta.
  - **El panel del alumno** (`StudentMeetingPanel`, `GET /admin/gradebook/group-matrix/students/:id`):
    tocar el nombre o una nota abre al costado al alumno en la reunión (la nota abre su materia
    desplegada), y queda en la URL (`?alumno=&materia=`): volver de la ficha lo reabre.
    - **Juicio de la reunión:** lo único que decide la reunión, con el promedio de referencia y el
      mismo estado que la tabla y «Juicios de la reunión» (`useMeetingRecords`).
    - **Faltas del liceo** del ciclo hasta hoy, con el desglose por día del boletín: sin justificar,
      justificadas, llegadas tarde y lo que dice el boletín (las fictas para abajo).
    - **Cada materia:** la R con su tramo, si subió o bajó respecto de la reunión de boletín
      anterior («↓ bajó 5 → 3»), y las faltas a esa materia. Desplegada: **las notas del período
      agrupadas por tramo** (con «No rindió» y «Sin nota»), la R, la C, el juicio del docente y
      las faltas a la materia en esta reunión y en el año. Esas cuentan cada clase una vez: no son
      las del boletín.
    - **Administración, Dirección y Adscripción corrigen ahí mismo** una nota, la R, la C o el
      juicio del docente, aunque la libreta esté cerrada y sin reabrirla
      (`/admin/gradebook/corrections`): con motivo obligatorio, queda en el historial como
      corrección, en la auditoría, y al docente le llega el aviso con el motivo y quién corrigió
      («Dirección corrigió la R de…», `correctorOffice`). Después se relee el alumno y la matriz (la
      R cambia el promedio y las alertas). El docente y Secretaría no ven «Corregir».
    - «Anterior / Siguiente» recorre la lista que deja el filtro; si el alumno salió del filtro (se
      le escribió el juicio con «Sin juicio»), sigue desde su lugar.
    - Sólo `gradebook.read` `all` (no el docente), y una cantidad fija de consultas por alumno sin
      importar cuántas materias tenga el grupo.
    - Un juicio a medio escribir no se pierde: «Anterior», «Siguiente», Escape o cerrar preguntan
      antes. Guardar un juicio no borra lo que se está escribiendo para otro alumno.
  - **Los juicios se guardan en su reunión y su grupo:** el sistema rechaza un período de otro
    ciclo o un alumno que no es del grupo, y una reunión trae todos sus juicios, por más
    correcciones que tengan. El juicio general del grupo nunca va al boletín ni al «Juicio Reu.»
    del docente.
- **Juicios de la reunión:** dos, que no se mezclan. El **general del grupo** (de su orientación)
  queda en la reunión y no se imprime. El **de cada alumno** se escribe alumno por alumno en la
  lista de la reunión, va a su boletín como «Informe reunión» y el docente lo ve en su cierre como
  "Juicio Reu."; el del grupo nunca hace de respaldo de un alumno sin juicio. Los registran
  adscripción y dirección (`gradebook.review`); el resto los lee. Uno nuevo sucede al anterior sin
  borrarlo y la pantalla muestra el vigente.
- **Boletín (`GET /admin/gradebook/report-card/:studentId?periodId=`):** PDF por estudiante y
  período con la forma de la planilla impresa del liceo (A4 apaisado, una hoja): por cada
  asignatura **C** (conducta), **R** (rendimiento) y el informe de actuación; abajo el **informe de
  reunión**, las **inasistencias** y los recuadros de fecha y firmas (padre/madre/encargado y
  funcionario), que se completan a mano. Es la única salida transversal: el resto de las
  exportaciones son por libreta, o sea de una materia.
  - **Sólo lo cerrado:** C, R e informe salen del cierre del docente. Una libreta abierta o
    reabierta en ese período imprime la materia como *Pendiente* (`reportCardSubject`).
  - **Informe de reunión:** sólo el juicio vigente del alumno, en un recuadro que cubre también las
    columnas C y R: la reunión no pone conducta ni rendimiento propios. El juicio general del grupo
    no va. Sin juicio, sale en blanco para completar a mano.
  - **Inasistencias acumuladas del año**, hasta el último día de los tramos que informa la reunión
    (una entrega de EBI, los suyos; un semestre de EMS, él mismo): el límite reglamentario es por
    grado (30 fictas), y cortar en el fin del período hace que reimprimir un boletín dé lo mismo. El
    PDF lo aclara ("acumuladas al 30/09"). **J** (justificadas) e **I** (injustificadas) son días
    (`absenceCounts`); el **total** son las fictas **redondeadas para abajo** (`wholeAbsences`):
    2 I y 1 J (2,5) son 2, 2 I y 2 J son 3. Si hay llegadas tarde, el rótulo del total las menciona.
  - **Encabezado:** logo y nombre de la institución, que se cargan en Configuración → Institución
    (`/admin/institution`, `settings.manage`; PNG o JPEG de hasta 1 MB). Sin ninguno, "BOLETÍN".
  - No lleva promedio: es un indicador de la matriz y la planilla de reunión, no una nota.
  El grupo sale de la matrícula del **ciclo del período** (la activa, o la última de ese año si el
  estudiante ya se fue), no de la de hoy, y un período de otro nivel responde `LEVEL_MISMATCH`.
  **Boletines del grupo** (`GET /admin/gradebook/report-cards`): un solo PDF, una hoja por
  estudiante, para imprimir la entrega. Los dos se descargan desde la matriz de reunión en las
  reuniones de boletín, con `gradebook.export`.
- **Control y visado de libretas (`/libreta/control`):** una reunión de punta a punta, en tres pasos
  que comparten la reunión y el grupo elegidos y dicen cuánto le queda a cada uno: **Carga** (antes
  de la reunión), **Cierre** (después) y **Visado** (ver *Visado* más abajo). Antes de cada reunión
  de boletín (cada ~2 meses) administración revisa que cada docente esté al día y, si no, le avisa
  por notificación interna. Carga y Cierre piden `gradebook.review`; sin él se ve sólo el visado.
  - Carga y Cierre son sólo de las **reuniones de boletín**: EBI 1.ª a 4.ª Entrega, EMS 1.er y 2.º
    semestre (`isReportCardPeriod`: reunión que pide C y juicio). Exámenes y APE están en el
    desplegable, separado por nivel, pero sólo tienen Visado.
  - Abre con la próxima reunión para cargar, o con la última que pasó si el paso es Cierre o
    Visado. Dirección abre en Visado; Adscripción y administración, en Carga. El paso va en la URL
    (`?paso=`).
  - El grupo (orientación más tronco común) filtra los tres pasos, y sólo se ofrecen los del nivel
    de la reunión.
  - Sólo aparecen las libretas del nivel de la reunión.
  - "Al día" = en los tramos que informa la reunión **cada evaluación del grupo** tiene nota (o "no
    rindió") de cada alumno y, si el tramo sólo tiene notas sueltas, **cada alumno tiene al menos
    una**; además está la **calificación del período (C)** y el **juicio** cuando el período los
    pide. La **R no se exige**: se pone en la reunión misma. Una nota suelta no se cruza contra el
    grupo: antes cada nota cargada desde la carta sumaba "29 notas sin cargar".
  - El texto del aviso lo arma el backend con el mismo cálculo que ve la pantalla; queda en la
    auditoría (`GRADEBOOK_COMPLETION_REQUESTED`), y de ahí sale el "Avisado el…" de cada libreta,
    que sobrevive a recargar la pantalla.
  - **Cierre**, después de la reunión, mira lo que queda de ella: la **R** de cada alumno y el
    **período cerrado**, que es lo que lo lleva a Visado. El aviso de esa etapa dice qué falta para
    cerrar.
  - **Avisar a todos** (`POST /admin/gradebook/completeness/request-all`): un solo aviso por docente
    con todas sus libretas pendientes, no uno por materia. Con un grupo elegido, sólo por ese grupo.
  - Cada libreta se nombra con la orientación del grupo, y el roster se consulta una vez por grupo
    y no una por libreta.
- **Hoja del estudiante (`GET /gradebook/:id/students/:studentId`):** dentro de la libreta, el
  docente abre a cualquier estudiante de **su** grupo y ve foto, nacimiento, de dónde vino el pase o
  cómo promovió el año anterior, si está derivado a APE, las materias que arrastra y las
  adecuaciones vigentes. Está ahí y no en una ficha aparte porque es lo que se tiene en cuenta al
  calificar. Las adecuaciones guardan el tipo, un resumen y un **enlace**: el informe nunca entra al
  sistema (ver `docs/POLITICA_PRIVACIDAD.md` §4 bis). Las cargan Administración, Dirección y
  Adscripción (`students.accommodations`) desde la ficha del estudiante o desde esta hoja; el chip
  **ADEC** abre sólo las adecuaciones (fecha, resumen, enlace y quién la cargó), igual que **Gen**
  abre las observaciones generales. Una adecuación «hasta el 18» vale todo el día 18.
- **Descriptor (RF-053):** se deriva al leer del tramo de la escala, nunca se guarda. Un cambio en
  la redacción reglamentaria no reescribe libretas viejas.
- **Un período cerrado congela sus evaluaciones**, no sólo la calificación general: si no, se
  podría cambiar una nota parcial después del cierre y el cierre dejaría de significar algo.
- **Reapertura:** sólo `gradebook.manage`, con motivo obligatorio y auditoría garantizada. **No
  borra el cierre previo** (`closedAt` y `closedByUserId` se conservan): es lo que permitirá que un
  visado hecho sobre el cierre anterior siga existiendo (RF-083). Se hace desde la revisión de la
  libreta (*Revisión y visado*) o desde la barra de reuniones del cierre. Reabrir una **entrega reabre también los tramos** que su
  cierre congeló (si no, sus notas de evaluación seguirían bloqueadas para todos), y el docente
  recibe un aviso (`GRADEBOOK_PERIOD_REOPENED`) con el motivo.
- **Importación desde Moodle (§11 ter · Moodle):** previsualizar y confirmar. Cada actividad se
  importa con el **tipo de evaluación** que elige el docente (la pantalla lo propone por el nombre y
  la clase de actividad), que decide su columna de la planilla. Idempotente por
  `(libreta, ítem de Moodle)`, convierte proporcionalmente a la escala elegida y **nunca toca un
  período cerrado**. Corregir en EduTrack una nota importada la pasa también al libro de Moodle
  (salvo «No rindió», un borrado o una columna manual), y la libreta dice junto a la nota si ya
  llegó. Detalle en `docs/MOODLE_INTEGRACION.md`.

### Vistas institucionales (RF-031, RF-060, RF-061, RF-070)

**Pantallas:** `/libreta/reunion` (matriz de grupo) y `/libreta/estudiante/[id]` (ficha
académica). La vieja "Vista de grupo" (`/libreta/grupo`) era la misma matriz: se unificó y la ruta
redirige a la reunión. El período se filtra por el nivel del grupo. Permiso `gradebook.read` de alcance ALL:
adscripción, dirección, inspección y administración.

- **Matriz Estudiante × Asignatura** del período, con calificación, juicio, descriptor, pendientes
  y alertas. Un grupo ve **las asignaturas de su orientación más las de tronco común** — la
  contracara exacta del roster; quedarse sólo con las de la orientación dejaría media matriz vacía.
- **Promedio transversal (RF-061):** indicador automático, derivado al leer y nunca persistido. Una
  asignatura pendiente no lo arrastra: "todavía no tiene nota" no es "sacó poco".
- **Ficha académica (RF-031):** trayectoria por ciclo —con el estado de la matrícula y las faltas
  del ciclo—, histórico por materia y período,
  evolución por asignatura, los juicios conceptuales de cada período y las decisiones de la reunión
  sobre el estudiante. Con `gradebook.export` descarga el boletín de cada reunión de boletín. Un
  período sin datos se conserva como hueco; borrarlo haría que dos períodos separados parecieran
  consecutivos.
- **Riesgo (§5.7):** se marca al estudiante con N o más asignaturas en tramo de alerta. El umbral
  es la regla *Asignaturas en alerta* del ciclo (3 por defecto), la misma que usan los indicadores,
  así "en alerta" significa lo mismo en la reunión y en Indicadores de estudiantes. El descenso
  sostenido exige **tres** bajas consecutivas: dos
  puntos son ruido, no tendencia. Las alertas son informativas y no generan por sí solas
  decisiones administrativas, promociones ni sanciones.
- **Reunión de profesores (RF-070):** la misma matriz en tamaño de proyección, más
  `TeacherMeetingRecord` para registrar decisiones sobre un estudiante o sobre el grupo.

### Visado (RF-080 a RF-083)

**Pantallas:** el paso *Visado* de `/libreta/control` (*Control y visado de libretas*) es la
bandeja; se revisa y se visa en *Revisión y visado* de cada libreta (`/libreta/:id/visado`).
`/libreta/visado` redirige a la bandeja.

- **Primero se mira, después se visa.** La bandeja dice en palabras en qué está cada libreta
  ("Para revisar", "Observada: espera al docente", "Volvió a cerrarse: revisá la corrección",
  "Visada") y no tiene botón de visar: "Revisar" abre la libreta en esa reunión. Ahí arriba está lo
  que cerró el docente, de sólo lectura (C, R y juicio de cada alumno, informe del grupo, lo
  planificado al lado de lo dictado) y abajo *Tu decisión*. "Siguiente para revisar" lleva a la
  próxima de la misma reunión (y del grupo filtrado) que espera que alguien la mire; las observadas
  esperan al docente y se saltean.

- **Append-only.** El estado vigente de cada sección es su última fila; nada se actualiza ni se
  borra. Una observación posterior a un visado no lo elimina, lo **sucede**, y el visado anterior
  sigue consultable con su autor y su fecha. Eso es RF-083 por construcción, no por convención.
- **Un visado vale para el cierre que se miró** (`standingStates`). Si después la libreta se reabre
  y se vuelve a cerrar, o Dirección le observa algo, el visado queda en el historial pero deja de
  valer: vuelve a "Para revisar", la pantalla dice de cuándo era y Dirección la visa de nuevo. Cada
  decisión lleva la fecha del cierre que se miró: si el docente la volvió a cerrar mientras tanto se
  contesta 409 (`REVIEW_OUTDATED`) y se pide revisarla otra vez.
- **Secciones independientes (RF-081):** las partes que se observan por separado (ver *Secciones
  del visado*), más `ALL` para el visado del período.
- **Sólo se visa lo cerrado.** Un período abierto no llega a la grilla: no hay nada firme que visar
  mientras el docente todavía puede cambiar una nota.
- **Visado final (RF-082):** se habilita cuando ninguna sección obligatoria queda observada. Una
  sección sin revisar no bloquea (puede que no hubiera nada que objetar); una observación viva sí,
  hasta que se marque corregida.
- **Quién hace qué:** observar es de adscripción y dirección (`gradebook.review`); **visar es sólo
  de Dirección** (`gradebook.endorse`).
- **Protección del visado de Dirección.** Sobre una sección ya visada, y sobre cualquier parte de una
  reunión visada, **sólo puede escribir quien tiene `gradebook.endorse`**. Sin esa regla, como el estado vigente es la última fila, una
  observación de Inspección —o de Adscripción— revertiría de hecho el visado sin tener la
  atribución para hacerlo. Es lo que cumple la nota funcional del pliego.
- **Circuito de corrección:** "Hacer una observación" (eligiendo sobre qué parte y qué corregir) →
  administración reabre el período → el docente corrige y vuelve a cerrar (la bandeja lo marca
  "Volvió a cerrarse: revisá la corrección") → adscripción o dirección, en la revisión, toca **"Ya
  está corregido"** en esa observación → Dirección visa. El historial y los accesos quedan
  plegados al pie; los botones aparecen sólo para quien tiene la atribución.
- **Sin visado en lote ni desde la fila.** Visar de una vez lo que estaba "listo" era dar por
  buenas libretas que nadie había mirado; se sacó (también la ruta `/endorsements/bulk`).
- **Secciones del visado:** *Notas de las evaluaciones* (`GRADES`), *C y R del cierre* (`CLOSURE`),
  *Juicios* (`JUDGEMENTS`), *Planificación y desarrollo* (`PLANNING`: si dio lo que planificó) e
  *Informe del grupo* (`GROUP_REPORT`), más el visado del período (`ALL`). Los nombres son los
  mismos en la pantalla y en el aviso al docente; antes "Calificaciones" y "Cierre" parecían lo
  mismo y "Seguimiento" era la planificación.
- **Visar es de Dirección, no del docente.** Dirección visa en *Revisión y visado* de cada libreta,
  después de mirarla. **El docente ve lo que le observaron** en *Cierre de períodos*, en el panel
  de esa reunión (`GET /gradebook/:id/endorsements`), incluidas las observaciones de un período
  reabierto para corregir; los avisos de observación, visado y reapertura lo llevan ahí.
- **Las mismas etapas para todos:** Cargar → Cerrar → Revisión → Visada. El docente las ve en su
  panel de cierre y quien revisa, arriba de *Revisión y visado*, con las frases de la bandeja de
  Control.
- **Antigüedad del pendiente** en la bandeja, para priorizar (§5.9), junto con la marca de cierre
  fuera de plazo. La bandeja filtra por reunión y por grupo (orientación más tronco común), sin
  tope de filas; con *Todas las reuniones* muestra también lo pendiente de las anteriores.
- El rol del actor se **congela** en cada evento: si mañana cambia de rol, el historial sigue
  diciendo con qué atribución se visó.

### Observaciones, mensajería y accesos (RF-090, RF-091, RF-100)

- **Espacio de intercambio** por libreta (`GradeBookMessage`): **retirado de la pantalla**. Lo
  reemplaza la mensajería 1 a 1: en *Revisión y visado*, "Escribirle al docente" abre la
  conversación con el titular. Las rutas y los hilos viejos se conservan como historial.
- Va **separado de la cadena de visado** a propósito: acá viven las consultas y aclaraciones; en
  `Endorsement` sólo lo que cambia un estado formal.
- **Avisos (RF-091):** observación, visado y mensaje nuevo llegan por la campana que ya existe
  (`InAppNotification`) y por push, con tipos propios para poder filtrarlos. Nunca se avisa a quien originó
  la acción, y **un fallo del aviso jamás interrumpe lo que lo originó**: observar o visar queda
  firme aunque la notificación no salga.
- **Registro de acceso (RF-100):** cada apertura de una libreta deja usuario, rol, fecha e IP en
  `GradeBookAccessLog`. Es tabla aparte de `AuditLog` a propósito —alto volumen y retención
  distinta—; mezclarlas sepultaría la auditoría real bajo las consultas. Se escribe
  *fire-and-forget*: si falla, la lectura responde igual. Supervisión lo consulta al pie de la
  revisión de cada libreta, *Accesos a la libreta*
  (`GET /admin/gradebook/gradebooks/:gradeBookId/access-log`, las últimas 100).

### Exportaciones (RF-120)

Desde `/libreta/[id]`, con permiso `gradebook.export`: Dirección, Adscripción y administración
exportan cualquier libreta, cada docente las suyas, e Inspección no exporta (no se le muestra el
botón). El boletín (`/admin/gradebook/report-card/:studentId`) usa el mismo permiso. No es
`exports.create` a propósito: ese abre también las exportaciones generales, con la asistencia del
personal y las novedades de sueldos.

- **Excel**: una hoja de calificaciones —una columna por evaluación— más una hoja de cierre por
  período, con calificación, descriptor y juicio conceptual. Sirve de archivo del año entero.
- **PDF de la libreta** y **informe individual** por estudiante, con sus períodos cerrados, el
  descriptor y el estado de visado.
- El descriptor de C y R sale de la escala del nivel, la misma con la que se califican, y no de
  la escala de alguna evaluación de la libreta.
- Los valores van al Excel como **número**, no como texto: una planilla de notas se ordena y se
  promedia, y una columna de strings lo impide. El formato de celda respeta los decimales de la
  escala. El *ausente* se distingue del *sin calificar*: uno dice "Ausente", el otro queda vacío.
- Todo documento lleva impreso de qué libreta, ciclo y docente salió, más la fecha de emisión: una
  hoja suelta sin eso no dice a qué grupo pertenece.
- La descarga va por `fetch` + blob y no por un enlace directo, porque la API vive en otro origen
  y la sesión viaja en cookie: un `<a href>` plano daría 401.

### Indicadores de estudiantes (§5, RF-200)

**Pantalla:** "Indicadores de estudiantes" (`/admin/student-indicators`, grupo Estudiantes). Une
lo que eran "Rendimiento académico" (`/libreta/indicadores`) e "Indicadores de asistencia de
estudiantes" (`/admin/student-attendance/indicadores`): las dos rutas viejas, y `/admin/reportes`,
redirigen a la sección que corresponde (`lib/admin/legacy-reports.ts`), con el ciclo del enlace.

- **Una sección por tema**, en la URL (`?seccion=`): *Resumen*, *Rendimiento*, *Materias y APE*,
  *Asistencia*, *Trayectoria* y *Quién necesita atención*. Cada una pide el permiso de donde salen
  sus números (`lib/admin/student-indicators-sections.ts`): Rendimiento y Trayectoria,
  `academic-analytics.read`; Materias y APE, Asistencia y Quién necesita atención,
  `student-reports.read`; el Resumen muestra cada mosaico según el de su fuente. Adscripción, con
  sólo los reportes, ve esas cuatro. Una sección que no se puede ver abre la primera visible.
- **Cada número dice de cuántos sale:** «34 de 88 (38,6 %)», nunca un porcentaje suelto. El backend
  devuelve conteos y la pantalla los escribe con `lib/format/percent.ts` (`formatShare`,
  `formatRatio`, `formatCount`), siempre igual.
- **El ciclo es el del selector del menú**, también para Dirección y Adscripción: los routers
  montados con alcance `all` le pasan `institutionWide` a `resolveSchoolYearIdForList`. **El boletín
  de referencia** (`?boletin=`) es el elegido si es de ese ciclo; si no, el último que ya pasó.
  Fija también el nivel.
- **Un solo pedido por dirección** para toda la pantalla (`useIndicatorData`): el Resumen,
  Asistencia y Quién necesita atención comparten los datos de riesgo. "Actualizar" vuelve a pedir
  todo, y una respuesta de otro ciclo nunca pisa a la del ciclo elegido.

**Resumen.** Cuatro mosaicos (quiénes necesitan atención sobre la matrícula, la asistencia del año
con su línea por mes, los estudiantes con alguna materia baja en el boletín y la promoción del
último año cerrado) y "Para mirar primero": los cinco primeros de Quién necesita atención.

**Rendimiento** (`GET /admin/academic-analytics/dashboard` y `/comparison`):

- **Por nivel, nunca mezclados.** Ciclo básico califica de 1 a 10 y bachillerato de 1 a 12: un
  promedio que junta las dos escalas no dice nada. Los tramos y las alertas salen de la escala de C
  y R del nivel (`periodScaleFor`). Si no se elige nivel y los datos tienen uno solo, se usa ese;
  con los dos, la API responde 400 `LEVEL_REQUIRED` con los niveles para elegir.
- **Contra un boletín:** el elegido o, sin elegir, el último boletín con alguna R
  (`referencePeriod`). En un año cerrado la última reunión con notas es la APE de febrero, donde
  sólo tienen nota los que fueron: por eso se prefiere un boletín. Se mide sobre R, la nota oficial.
- Promedio, mediana y notas bajas («220 de 1.034 notas en Insuficiente o En proceso»); la
  distribución por tramo, en gráfico y tabla, con «▲ alerta» en los tramos en alerta; los
  estudiantes según cuántas materias tienen bajas (ninguna, 1, 2, 3 o más: desde la regla
  *Asignaturas en alerta* la reunión los marca en riesgo); y la evolución desde el primer boletín
  (subió, igual, bajó, sin comparación), con "Quiénes bajaron" respecto del boletín anterior.
- **Con mejora / en descenso** compara, punta a punta, el promedio de las materias del alumno en
  cada boletín hasta el de referencia.
- **Con un grupo elegido** cuentan sus libretas más las de tronco común, como en la reunión, y sólo
  sus alumnos: una libreta de tronco común trae a todo el curso.
- **Comparar** por asignatura, curso y ciclo lectivo, siempre dentro de un nivel: las notas bajas de
  cada grupo sobre sus notas (`alertCount` de `gradedCount`, §5.3 a §5.5). Entre años se compara el
  mismo boletín por código y nivel.
- **Se sacaron la "Cobertura de evaluaciones" y la vista "Gestión de libretas".** La cobertura daba
  casi siempre 100 %: contaba como evaluado a cualquiera cuya libreta tuviera una actividad, sobre
  los que ya tenían nota. Lo de gestión (faltantes, sin cerrar, para visar, cerrado fuera de plazo)
  está en Control y visado de libretas.

**Materias y APE** (`GET /admin/student-reports/low-grades` y `/subjects-ape`):

- Por curso, las asignaturas con más notas bajas en el boletín: estudiantes con nota baja sobre los
  que ya tienen la R de esa materia.
- Qué pasó con las materias que fueron a APE en el último año con materias perdidas: se salvó en
  diciembre, en febrero, después como previa (`resolvedAt` sin APE aprobada), o se sigue debiendo.
  Por curso (el de la matrícula del año en que se perdió) y por asignatura.
  `PUT /admin/students/:id/pending-subjects` conserva `resolvedAt` al editar (`pendingResolvedAt`):
  borrarlo con cualquier cambio rompía esta cuenta. `passedAsPrevia` la marca salvada o la reabre.
- Quiénes empezaron el ciclo debiendo materias de años anteriores.

**Asistencia** (`GET /admin/student-reports/attendance-trend`, `/absence-streaks` y
`/absence-thresholds`): asistencia del año, faltas justificadas («260 de 812 días con falta»),
llegadas tarde, 18 o más faltas y faltas seguidas que siguen; asistencia y días con falta por mes
(se puede destacar un curso contra todo el liceo); una tabla por curso y mes; y las listas de
siempre, "Faltas seguidas" y "18 y 25 faltas" (`?lista=seguidas|faltas`, donde abren los avisos).
Se cuenta **por día**, como el boletín: faltar a una clase es faltar el día, el día va a su peor
marca (`absenceCounts`) y llegar tarde es que vino. Sólo cuentan las listas pasadas.

**Trayectoria** (`GET /admin/academic-analytics/trajectory`), del ciclo elegido si ya cerró o, si
no, del último cerrado:

- Promoción, repetición, egreso (sobre los matriculados en el último grado del nivel) y
  desvinculación (bajas en el año más los que no se reinscribieron), cada uno con su base; cómo
  terminó el año en cada curso; y año a año.
- **El fallo se deriva al leer** (`services/student-indicators/trajectory.ts`): manda el
  `academicResult` cargado; si falta, sale del curso de la matrícula del año siguiente (mismo grado,
  repitió; el siguiente, promovió, con previas si quedó alguna sin salvar en APE). En el último
  grado, `GRADUATED` o una promoción es egreso; sin fallo ni matrícula siguiente es "sin fallo
  cargado", y no cuenta como desvinculación. Una baja es "en el año" o "al empezar el siguiente"
  según `withdrawalAcademicYear` o, si falta, `withdrawnAt`.
- **Qué pasó con cada generación:** quienes entran al primer grado del nivel un año, seguidos hasta
  hoy: egresaron en tiempo o con atraso, siguen en tiempo o atrasados, dejaron el liceo, o no hay
  dato. Los que entran por pase a otro grado no forman generación.

**Quién necesita atención** (`GET /admin/student-reports/risk`): una sola lista con los motivos de
cada estudiante, cada uno con icono y texto: «Notas: 4 materias bajas en 2.ª Entrega» (la regla
*Asignaturas en alerta*, como la reunión), «Debe 2 materias de años anteriores», «Faltas: 26 en el
año (pasó las 25)» y «Faltas seguidas: 5 días, sigue faltando». Primero quienes tienen notas y
faltas (`compareRisk`). Se filtra por búsqueda, curso y motivo (`?motivo=notas|faltas|ambos`), y el
nombre abre la ficha de asistencia si quien mira puede verla. Reemplaza a la "Prioridad de
seguimiento".

- **Umbrales configurables (§5.7)** en `AcademicAlertRule`, desde *Configuración de libreta →
  Alertas*, con **vigencia por ciclo (RF-200)**: la regla del año pisa a la general y la general al
  valor por defecto, así una comparativa histórica se evalúa con el umbral que regía entonces y no
  cambia sola cuando alguien mueve el actual. Una regla apagada en un ciclo también pisa: no deja
  que se cuele la general. Sin reglas cargadas rige *Asignaturas en alerta* con 3 (lo que usó
  siempre la matriz de reunión); *Caída del promedio* y *Sin evaluaciones* arrancan apagadas.
- **Sin repositorio analítico aparte.** A escala de un liceo la separación que sugiere §5.10 no
  compensa, y un agregado persistido se desactualiza sin que nadie se entere: todo se deriva al
  leer del mismo esquema transaccional.
- **Toda gráfica tiene su tabla** ("Ver datos de la gráfica") y una descripción para lectores de
  pantalla: el dato nunca depende sólo del color.

**Informe descargable** (junto a "Actualizar"; `GET
/admin/student-indicators/report?format=pdf|xlsx&schoolYearId=&periodId=&section=`): desde el
**Resumen**, "Descargar informe completo" trae todas las secciones que quien lo baja ve en pantalla;
desde cualquier otra sección, "Descargar esta sección" trae sólo esa (y el boletín, sólo si esa
sección se calcula sobre uno). Va con el ciclo del menú y el boletín elegido, en **PDF** (A4, logo y
nombre de la institución, para imprimir o llevar a la reunión) o en **Excel** (una hoja por tabla,
los porcentajes como número). Sale de los mismos servicios que la pantalla
(`services/student-indicators/report.ts`); las listas van completas (quién necesita atención,
faltas seguidas, 18 y 25 faltas, quiénes bajaron) y "Para mirar primero" sólo en el PDF. Lo
descarga quien ve los indicadores (`academic-analytics.read` o `student-reports.read`, alcance
`all`) y cada sección sale con su permiso, como en pantalla. Cada descarga queda en Auditoría
(`DATA_EXPORTED`, `student-indicators-report`) con el ciclo, el boletín y las secciones: sin
nombres. El pie de cada hoja avisa que tiene datos personales.
- La pantalla muestra la aclaración del pliego: las alertas son informativas y no generan
  automáticamente decisiones administrativas, promociones ni sanciones.

### Históricos y cierre de año (RF-110, RF-111)

- **Al cerrar el ciclo** (`POST /admin/school-years/:id/close`) sus libretas pasan a `ARCHIVED`.
  No se copia ni se mueve nada: el estado es lo que bloquea la escritura, y la consulta queda
  abierta para quien tenga permiso.
- **Todo lo que escribe queda bloqueado**: calificar, cerrar o reabrir períodos, importar de
  Moodle, visar y publicar mensajes responden `SCHOOL_YEAR_CLOSED`. Ni administración con
  `gradebook.manage` puede escribir.
- **Lo que sigue disponible**: leer la libreta, el hilo de mensajes, la matriz de grupo, la ficha
  del estudiante, el backoffice y **las exportaciones** — consultar un histórico incluye poder
  imprimirlo.
- **Cerrar el año no exige que todo esté cerrado y visado.** Un año lectivo termina en una fecha,
  no cuando el último docente completó su libreta; bloquearlo dejaría a la institución sin poder
  pasar de año. La respuesta informa cuántos períodos quedaron abiertos.
- **Reabrir el ciclo** devuelve las libretas a `ACTIVE`. Existe porque cerrar un año por error es
  plausible y sin eso la única salida sería tocar la base a mano. **No reabre los períodos**: cada
  uno conserva su estado y su historial de visado.

---

## 12. Notificaciones

**Pantalla:** `/notifications`. No está en el menú lateral: se entra desde la campana del encabezado.

- **Campana:**
  - Muestra cuántos avisos hay sin leer.
  - Al tocarla abre un panel con los últimos avisos: ícono y etiqueta según el tipo, hace cuánto
    llegó y si está sin leer.
  - Tocar un aviso lo marca leído y lleva a su pantalla sin recargar.
  - Abajo están "Ver todos los avisos" y "Configurar avisos", que abre
    `/profile?section=notifications` para activar el push.
- **Al día solo:**
  - El número se actualiza cada minuto con la pestaña a la vista, al volver a la pestaña y apenas
    llega un push (el service worker avisa a las pestañas abiertas).
  - Leer en cualquier lado (panel, cartelito o página) lo baja enseguida: comparten el estado
    (`NotificationsProvider`).
- **Cartelito:** un aviso que llega mientras se usa la app aparece unos segundos abajo. Con uno solo
  se abre al tocarlo; con varios, los cuenta y abre el panel.
- **Página de avisos:**
  - agrupada por día;
  - filtro de no leídos;
  - cada fila se toca entera, y hay una acción aparte para marcarla como leída;
  - "Cargar más", paginado por cursor (`GET /notifications/in-app?before=`).
- **Qué avisa y a quién:**

  | Avisa | A quién | Por push |
  |-------|---------|----------|
  | Licencias registradas o actualizadas | el titular | sí |
  | Eventos asignados | quien lo recibe | sí |
  | Libreta: observaciones, mensajes, visados, reaperturas y pendientes de cierre | el titular | sí |
  | Alertas de estudiantes | adscripción y dirección | sí |
  | Incidentes de marcación | administración | no |

  - Todos los avisos pasan por `notifyUsers` (`services/notifications/notify.ts`): campana y push
    juntos, y un fallo nunca corta la acción que lo originó.
  - De las alertas de estudiantes sólo avisan las **faltas seguidas** y las **18/25 faltas**. Las
    bajas de nota se siguen registrando y viendo en Reportes, pero no notifican.
- **Web Push** (suscripción y envío vía API `web-push`) cuando el navegador lo permite.
  - Cada aviso lleva su propia etiqueta, para que dos seguidos no se pisen en el celular.
  - Tocar el push usa la pestaña de EduTrack que ya está abierta.
- Permiso `notifications.read` (alcance own por defecto en docente/staff).

---

## 13. Analítica institucional

**Pantalla:** "Indicadores del personal" (`/admin/analytics`)

- Puntualidad, llegadas tarde, ausentismo y cobertura de docentes y funcionarios, con la variación
  respecto del período anterior; tendencias por día, semana o mes; comparación por rol, actividad
  y curso; personas y actividades para revisar.
- Orientada a **soporte a la decisión** administrativa. Requiere permiso `analytics.read`.
- El cálculo es uno (`services/analytics/staff-dashboard.ts`): titulares y suplentes, igual en la
  pantalla y en el informe. La "Lectura del período" también la arma el servidor
  (`staff-signals.ts`).
- **Informe descargable** ("Descargar informe"; `GET /analytics/report?format=pdf|xlsx` con los
  filtros de la pantalla): Resumen (cada indicador con su base, «412 de 452 entradas»), Tendencias,
  Seguimiento y **todas las personas** del período, en PDF o Excel. Exportar datos del personal
  pide además `exports.create` (Administración y Secretaría). Cada descarga queda en Auditoría
  (`staff-indicators-report`) con los filtros, sin nombres.

---

## 14. Reportes y exportaciones

### Reportes de estudiantes

Permiso `student-reports.read` (administración, dirección y adscripción). Todo se deriva al leer
(`services/student-reports/` y `services/student-indicators/`). Se ven en **Indicadores de
estudiantes** (`/admin/student-indicators`): las faltas en *Asistencia*, las notas bajas por
materia en *Materias y APE*, quiénes bajaron en *Rendimiento*, y todo junto en *Quién necesita
atención*.

- `/admin/reportes`, `/admin/student-attendance/indicadores` y `/libreta/indicadores` quedan como
  redirecciones para los avisos guardados y los enlaces viejos (`lib/admin/legacy-reports.ts`):
  - `faltas` → Asistencia, lista "18 y 25 faltas"; `seguidas`, `alertas` o nada → "Faltas seguidas";
  - `notas`, `bajas` y `?view=seguimiento` → Materias y APE;
  - `?tab=prioridad` → Quién necesita atención, por faltas.

- **Notas bajas:** % de alumnos con nota baja por materia y curso en una reunión de boletín, más el
  total por curso con alumnos distintos. Nota baja = banda de alerta (`isAlert`) de la escala del
  nivel, sobre la R.
- **Bajas de boletín:** materias en las que la R es menor que la del boletín anterior del mismo nivel.
- **Faltas seguidas:** 3 o más días de clase seguidos del grupo con falta entera sin justificar
  (alguna ausencia sin justificar ese día, en EBI y EMS). Fines de
  semana y feriados no son días de clase, así que no cortan la racha.
- **18 / 25 faltas:** con el mismo conteo que la libreta (por día).
- **Alertas:** cada una se guarda en `StudentAlert` (unique tipo + alumno + clave). Las de faltas
  (seguidas y 18/25) se avisan **una sola vez** por notificación `STUDENT_ALERT` y push a DIRECCION y
  ADSCRIPTO, con enlace a su lista en Indicadores de estudiantes; con más de 5 nuevas, un resumen.
  Las bajas de nota se registran pero no avisan. El escaneo corre cada hora y, además, unos minutos
  después de guardar una lista.

### Asistencia del personal

Documentado en detalle en `docs/REPORTES.md`.

- **Excel (.xlsx)** y **PDF** desde gestión de asistencias.
- Reporte por usuario (estadísticas individuales, % asistencia).
- Reporte general o por filtros (fechas, estado, rol, tipo entrada/salida).
- Permisos: `reports.read`, `exports.create`.

---

## 15. Auditoría

**Pantalla:** `/admin/audit`  
**Permiso:** `audit.read` (**sólo Administración**: en los demás perfiles del sistema queda apagado y fijo)

- Registro de acciones relevantes (quién, qué, cuándo, metadatos).
- Consulta desde la interfaz de auditoría.
- Trazabilidad para cumplimiento y soporte.

---

## 16. Configuración del sistema

**Pantalla:** `/admin/settings` \
**Permiso:** `settings.manage` (Administración y Secretaría)

Secciones:

1. **Sistema:** monitor automático de asistencia (activo, intervalo).
2. **Asistencia:** tolerancias no-show, tarde, puente entre clases, umbral de tarde biométrica.

Valores persistidos en tabla `SystemSettings`.

---

## 17. Integración Moodle (opcional)

Cuando `MOODLE_BASE_URL` y `MOODLE_WS_TOKEN` están configurados:

- **Alta/actualización de usuario Moodle** al aprobar cuenta o al asignar eventos (`ensureMoodleUser`, `ensureMoodleUserById`).
- Comunicación interna Docker (`http://moodle:8080`) y URL canónica pública para enlaces (`MOODLE_CANONICAL_HOST`).
- Despliegue separado: `docker-compose.moodle.yml` (no forma parte del pipeline cloud principal por defecto).
- Servicio externo Edutrack en Moodle debe estar **habilitado** con token REST válido.

Además de la provisión de cuentas y la matriculación, EduTrack **importa** las calificaciones del
libro de Moodle hacia su libreta digital (ver §11 ter y `docs/MOODLE_INTEGRACION.md`). EduTrack
es la fuente de verdad: lo único que escribe en Moodle es la corrección de una nota importada, en el
libro de calificaciones.

---

## 18. Pantallas y rutas web (mapa)

### Públicas / auth
`/login`, `/register`, `/register-step-by-step`, `/verify`, `/onboarding`

`/forgot` y `/reset` redirigen al login de Keycloak (recupero gestionado en el IdP).

### Administración
`/admin/users`, `/admin/attendance`, `/admin/events`, `/admin/licenses`, `/admin/school-years`, `/admin/school-years/compare`, `/admin/courses`, `/admin/students`, `/admin/student-attendance`, `/admin/analytics`, `/admin/settings`, `/admin/profiles`, `/admin/audit`

### Personal (rutas legacy por rol)
`/teacher/*`, `/staff/*` — equivalentes a módulos “mis …”

### Unificadas “mis datos”
`/me/attendance`, `/me/events`, `/me/licenses`, `/me/roll-call`, `/me/roll-call/[eventId]/[ymd]`

### Libreta digital (módulo propio, §11 ter)
Docente — `/libreta`, `/libreta/[id]` y sus secciones. Dentro de la libreta hay un **selector de
grupo** que conserva la sección abierta: el docente entra una vez y cambia de grupo sin salir.
`/libreta/[id]/{planificacion,desarrollo,evaluaciones,inasistencias,cierre,visados,mensajes}`.

Trabajo transversal — `/libreta/inasistencias`, `/libreta/evaluaciones` y `/libreta/cierre-alumno`
(`/libreta/cierre-libreta` redirige ahí).

Supervisión y parametrización — `/libreta/reunion`, `/libreta/control` (control y visado),
`/libreta/estudiante/[id]`, `/libreta/configuracion`.

### General
`/`, `/guia`, `/profile`, `/notifications` (`/student/attendance` es legacy y redirige a `/me/roll-call`)

### Menú, nombres y Guía

El menú lateral (`UserNav`) muestra cada entrada según **permisos**, no por rol fijo, y agrupa por
**destinatario**, para que lo del personal y lo de los estudiantes no se mezclen:

| Grupo | Qué tiene |
|-------|-----------|
| Inicio | Inicio y la **Guía** (`/guia`). Para el docente, Inicio es **«Mi día»** |
| Mi trabajo | Lo propio: Mi agenda, Pase de lista, Mis libretas, Mis asistencias, Mis licencias. No lo tiene la cuenta de Administración; Personal ve sólo este grupo, y el docente este e Inicio |
| Personal | Asistencia del personal, Licencias, Agenda y clases, Usuarios, Indicadores del personal |
| Estudiantes | Estudiantes, Asistencia de estudiantes, Indicadores de estudiantes, Mensualidades |
| Académico | Ciclos lectivos, Cursos |
| Libretas | Libretas, Control y visado, Reunión de profesores, Configuración de libreta |
| Configuración | Mi perfil, Configuración del sistema, Roles / Perfiles, Auditoría |

- **Nombres y descripciones:** salen de un solo catálogo (`frontend/web/src/lib/navigation/modules.ts`),
  que también usan Inicio, el encabezado de cada pantalla (`ModuleHeader`) y la Guía.
- **Mensajes no va en el menú:** se abre desde el ícono junto a la campana.
- **Encabezado:** cada pantalla dice de qué grupo es y para qué sirve. Si tiene una pantalla parecida
  con la que se confunde, ofrece el enlace ("¿Buscás las faltas de los estudiantes?").
- **La Guía:** explica la diferencia entre las dos asistencias y lista sólo lo que la persona
  puede usar. Inicio la ofrece la primera vez, con un aviso que se cierra. El recorrido del docente
  empieza por «Mi día».
- **«Mi día», el Inicio del docente** (`TeacherDay`): sus clases de hoy con la lista («Pasar
  lista», «Listas pasadas 2 de 4», «Con licencia: no la das»), las listas atrasadas que todavía
  puede pasar, lo que Dirección o Adscripción le observaron, las reuniones por cerrar («2.ª Entrega
  · cierra el 14/11 · 1 de 6 libretas cerradas», con lo que le falta a cada una) y una línea por
  grupo con su seguimiento. Reemplaza los accesos rápidos, que repetían el menú, y las cuatro
  «próximas clases» sin el estado de su lista. Personal conserva sus accesos y su agenda.

---

## 19. API REST (módulos principales)

| Prefijo / módulo | Responsabilidad |
|------------------|-----------------|
| `auth` | Login/logout OIDC (BFF), registro, verificación email, perfil, cuenta Keycloak |
| `admin` | Usuarios, aprobaciones, ajustes sistema, perfiles |
| `admin-school-years` | Ciclos lectivos |
| `admin-students` | Matrícula y cuotas |
| `courses` | Cursos y materias |
| `events` | Eventos y turnos |
| `attendance` | CRUD asistencias, listados |
| `attendance-incidents` | Incidencias |
| `student-attendance` | Pase de lista del docente por ocurrencia de clase |
| `admin-student-attendance` | Control: listas sin pasar, justificación de faltas, ficha por alumno |
| `medical-leaves` | Licencias |
| `biometric-adms` | Ingesta biométrica |
| `reports` / `exports` | Reportes Excel/PDF |
| `analytics` | KPIs |
| `in-app-notifications` | Notificaciones |
| `web-push` | Push subscriptions |
| `non-working-days` | Calendario |

Todas las rutas protegidas validan sesión BFF (`authGuard` + cookie `sid`) y, donde aplica, permisos granulares.

---

## 20. Operación, despliegue y datos

- **Local:** `docker compose up` → Postgres + Redis + Keycloak + API (`:4000`) + Web (`:3000`).
- **Cloud/testing:** `docker-compose.cloud.yml`; Moodle manual con `docker-compose.moodle.yml`.
- Esquema BD: `backend/prisma/schema.prisma`; `prisma db push` al arrancar auth.
- Copias de seguridad y restore: `scripts/` + `docs/TESTING_DB_RESTORE.md` + `docs/CIBERSEGURIDAD_CONTINUIDAD.md`.
- Zona horaria operativa: **Uruguay** para días de asistencia y bloques de clase.
- Índice de docs: `docs/README.md`.

---

## 21. Funcionalidades no implementadas o fuera de alcance actual

Funcionalidades **no** implementadas:

| Tema | Estado |
|------|--------|
| Predicción ML de inasistencias | **No implementado** en el código actual |
| Portal padres/tutores (rol PADRE) | **No implementado** como rol operativo |
| App móvil nativa | **No**; web responsive |
| Sincronización **bidireccional** Moodle | **Parcial**: se importa Moodle → EduTrack, y vuelve a Moodle sólo la corrección de una nota importada |
| Portal de consulta para estudiantes y familias | **No**; la libreta es para el personal del liceo (docente, adscripción, dirección, inspección) |
| Pagos en línea de cuotas estudiantiles | **No**; solo registro administrativo de cuotas |
| Control de asistencia estudiantil **por biométrico** | **No**; el biométrico es solo para personal. La asistencia de alumnos la carga el docente (ver §11 bis) |
| Autogestión del alumno (ver su propia asistencia) | **No**; `Student` no tiene cuenta ni rol. Se consulta desde administración |

---

## 22. Resumen por actor

| Actor | Puede hacer |
|-------|-------------|
| **Visitante** | Registrarse (queda pendiente de aprobación), verificar email, recuperar contraseña |
| **Usuario pendiente** | Completar perfil; sin módulos operativos hasta aprobación |
| **Administrador** | Todo lo anterior + usuarios, asistencias, eventos, licencias, académico, reportes, analítica, consultas, auditoría, configuración, perfiles |
| **Dirección** | Todo lo de libretas y estudiantes (salvo mensualidades), incluido visar; del personal, sólo lo suyo |
| **Adscripción** | Lo mismo que Dirección, salvo visar |
| **Secretaría** | Control del personal, matrícula y mensualidades, ciclos lectivos y cursos, configuración del sistema |
| **Docente / Staff** | Ver propias asistencias, eventos, licencias; notificaciones; **pasar lista de sus clases** |
| **Estudiante** | Sin cuenta ni login. Es un registro administrativo: su matrícula, cuotas y asistencia las gestionan administración y sus docentes |
| **Dispositivo biométrico** | Enviar fichadas ADMS autenticadas |
| **Moodle** | Recibir usuarios creados/actualizados vía WS |

---

*Última revisión: mayo 2026. Fuente: código en `backend/`, `frontend/web/`, `docs/REPORTES.md`, `profile-permissions-defaults.ts`.*
