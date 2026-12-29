# Órdenes Develsoft

NestJS, PostgreSQL 16 y un worker independiente. Al confirmar se guarda la orden y se encolan ambos correos en una transacción. Los importes y condiciones proceden de src/catalog.ts, copiado del catálogo de Develsoft_Web. Para cambiar la oferta, revisar ambos catálogos conjuntamente.

## Despliegue en la MSI con Windows

Para actualizar una instalación existente, abre PowerShell en la raíz de este repositorio y ejecuta el siguiente comando.

```powershell
.\deploy.ps1
```

La primera vez, después de integrar el script en GitHub, descarga los archivos del despliegue. Si `git status` muestra cambios locales, revísalos antes de cambiar de rama.

```powershell
git status
git switch main
git pull --ff-only origin main
.\deploy.ps1
```

Requiere Git con acceso al repositorio, PowerShell 5.1 o superior, Docker Compose con `--wait`, el archivo `.env` del servidor, un contenedor PostgreSQL existente en el proyecto de producción y el volumen externo `develsoft-letsencrypt` con los certificados de `api.develsoft.dev`. El script fija el proyecto `develsoft-orders-prod` en todas las llamadas a Compose, incluso si la carpeta se llama `backend`. Si PostgreSQL está detenido, inicia el contenedor existente y espera a que esté disponible. Si falta el contenedor, detiene el despliegue sin crear otra base. Para la primera instalación consulta la sección siguiente.

El script evita despliegues simultáneos, comprueba la rama y los cambios locales y actualiza `main` solo si puede avanzar sin crear una fusión. Usa `compose.yaml`, `compose.msi.yaml` y el perfil `https`. Valida Caddy, construye la imagen y verifica una copia de la base en `backups/orders-*.dump` antes de detener la API y el worker. La copia corresponde al momento en que se ejecutó el respaldo. Contiene datos privados, así que protege esa carpeta y conserva también una copia cifrada fuera del servidor. El script no elimina copias antiguas.

Habrá una interrupción breve para ejecutar las migraciones y recrear la API y el worker. Si falla la migración transaccional, el script intenta volver a iniciar los contenedores anteriores. Una vez aplicadas las migraciones, evita revertir automáticamente el esquema o restaurar datos. Si falla el arranque, revisa los registros antes de reintentar.

```powershell
docker compose -p develsoft-orders-prod -f compose.yaml -f compose.msi.yaml --profile https ps -a
docker compose -p develsoft-orders-prod -f compose.yaml -f compose.msi.yaml --profile https logs --tail 80 api worker proxy
Invoke-RestMethod -Uri 'http://127.0.0.1:3000/health/ready'
```

El script confirma la salud local y comprueba el acceso por HTTPS. Si solo aparece la advertencia de acceso público, comprueba `https://api.develsoft.dev/health/ready` desde otra red. La respuesta esperada es `{"ok":true}`.

## Arranque y actualización

Requiere Docker Compose. Copiar .env.example a .env, restringir permisos con chmod 600 y ajustar los valores. En desarrollo el transporte test escribe cada mensaje en /tmp/<id del trabajo>.json dentro del worker. En la rig usar MAIL_TRANSPORT=resend, RESEND_API_KEY, MAIL_FROM de un dominio verificado y TEAM_EMAIL real. Generar MAIL_KEY con openssl rand -hex 32 y dos secretos independientes para AGENT_SECRET y TEAM_SECRET. Custodiar MAIL_KEY junto con las claves de recuperación. Definir PGUSER, PGPASSWORD y PGDATABASE antes de inicializar el volumen. PGHOST es postgres.

```sh
docker compose build migrate
docker compose up -d --wait postgres
docker compose run --rm migrate
docker compose up -d api worker
docker compose ps
```

Para actualizar, respaldar primero, detener api y worker, actualizar el checkout y repetir los comandos. Las migraciones ya aplicadas se omiten. PostgreSQL usa un volumen persistente sin puerto publicado. La API local escucha en 127.0.0.1:3000. Para la rig, apuntar DNS de API_DOMAIN al proxy y permitir TCP 80 y 443. Levantar Caddy con docker compose --profile https up -d proxy. Con un proxy instalado en el host, usar 127.0.0.1:3000 como upstream. WEB_ORIGIN es el origen exacto de la web y PANEL_URL la página que canjea el fragmento privado. Validar desde fuera de la rig DNS, NAT, certificado, reinicio del host y entrega real a ambas bandejas.

## Contrato

El servidor del agente usa Authorization: Bearer AGENT_SECRET en PUT /internal/agent/sessions/{sesión}/context. Ejemplo de cuerpo:

```json
{"shared":{"oferta":"Café","audiencia":"Restaurantes","ventaActual":"WhatsApp","mejoras":"Catálogo","productos":"Café molido","acuerdos":"Revisar fotos","preguntas":"¿Hay fotos nuevas?"},"internal":"Preparar opciones"}
```

Guardar contextRef de la respuesta. En **Confirmar orden**, POST /orders recibe {"email":"cliente@example.com","planId":"pro"} con Idempotency-Key único por confirmación. Desde el agente añadir contextRef al cuerpo y enviar desde el servidor la credencial del agente y X-Agent-Session obtenido de la sesión autenticada. Desde pricing se omiten esos tres valores. Mantener la clave ante doble clic, desconexión o reintento. Datos inválidos producen 400 y cambios de datos con la misma clave producen 409.

### Ecommerce Inmersiva

Enviar `POST /orders` con `Idempotency-Key` y el mismo mecanismo opcional de contexto del agente que para Pro.

```json
{"email":"cliente@example.com","planId":"ecommerce","vitrinas":5}
```

- `vitrinas` es el **total** de vitrinas de la tienda. Es obligatorio para Ecommerce, debe ser un número entero desde 3 y se omite para Pro. Se rechazan textos, fracciones y cantidades cuyo total en centavos exceda la precisión entera segura.
- La implementación base de USD 4.900 incluye 3 vitrinas. Cada vitrina adicional suma USD 450 una sola vez. Cada vitrina admite hasta 15 productos. La operación mensual se mantiene en USD 250.
- El servidor calcula los importes y la capacidad e ignora precios, descuentos y totales enviados por el cliente. Registrar la orden inicia Descubrimiento sin efectuar ningún cobro.
- Un reintento idéntico devuelve la misma referencia con las condiciones guardadas, sin duplicar los correos. Cambiar la cantidad con la misma clave devuelve 409. Una nueva confirmación requiere otra clave.
- Se mantienen las órdenes anteriores de Max y Ultra para consulta y reintentos idénticos. Ya no se crean órdenes nuevas de esos planes.

Ejemplo abreviado de las condiciones guardadas en `orders.terms` y devueltas en `conditions` al registrar y al consultar `GET /projects/{reference}`. Los importes se expresan en USD salvo los campos terminados en `Cents`.

```json
{
  "id": "ecommerce",
  "nombre": "Ecommerce Inmersiva",
  "currency": "USD",
  "vitrinas": 5,
  "vitrinasIncluidas": 3,
  "vitrinasAdicionales": 2,
  "productosPorVitrina": 15,
  "productos": 75,
  "implementacionBase": 4900,
  "precioVitrinaAdicional": 450,
  "costoAdicional": 900,
  "implementacion": 5800,
  "mensualidad": 250,
  "implementationCents": 580000,
  "monthlyCents": 25000
}
```

### Confirmación y seguimiento

Ejemplo abreviado de **Orden registrada** para Pro

```json
{"reference":"6bff1550-e024-4717-8707-32684e9e6a90","createdAt":"2026-11-23T12:00:00Z","conditions":{"id":"pro","currency":"USD","implementationCents":390000,"monthlyCents":18000,"productos":3},"status":"Pendiente de reunión de descubrimiento","clientEmailStatus":"pending"}
```

Repetir la confirmación idéntica para refrescar clientEmailStatus. pending incluye reintentos, sent indica aceptación por el transporte y review requiere conciliación manual con Resend. Consultar jobs por id, que también es la clave de idempotencia del proveedor. Tras 23 horas desde el primer intento los envíos dudosos se apartan para evitar duplicados.

POST /access-links recibe {"identifier":"correo o referencia"} y responde 202. El botón abre PANEL_URL#token=... . El panel retira el fragmento de la barra y envía el token por POST /access-sessions con {"token":"..."}. Usar el token de sesión devuelto como Bearer para GET /projects y GET /projects/{reference}. Ambos tokens vencen a las 24 horas y el de correo es de un uso. Un enlace solicitado por correo incluye sus órdenes. Ejemplo abreviado del panel:

```json
{"reference":"6bff1550-e024-4717-8707-32684e9e6a90","plan":"Pro","conditions":{"productos":3},"summary":{"oferta":"Café"},"stage":"Descubrimiento","detail":"Pendiente de reunión","actor":"Develsoft","nextStep":"Coordinar reunión de descubrimiento","updatedAt":"2026-11-23T12:00:00Z","history":[{"created":"2026-11-23T12:00:00Z","data":{"title":"Orden registrada"}}]}
```

POST /internal/orders/{reference}/events requiere Bearer TEAM_SECRET. Enviar title, stage, detail, nextStep, actor y visible. Opcionales: product y cycle numerados desde 1 y approval (pendiente, aprobado o cambios solicitados). Para Ecommerce, product admite valores hasta la capacidad de la tienda y se omite cycle. Las etapas admitidas son Descubrimiento, Preparación, Producción y revisión, Lanzamiento y Operación mensual. Los avances privados solo se almacenan en el historial interno.

## Verificación local

En un entorno dedicado con .env de ejemplo y Node 24:

```sh
export TEST_FAIL_KIND=team
docker compose up -d --force-recreate worker
node --env-file=.env tests/integration.mjs
unset TEST_FAIL_KIND
set -a
. ./.env
set +a
sh tests/restore.sh
```

La prueba genera órdenes y reinicia servicios. La restauración compara contenido de las tablas en una base temporal, que luego elimina. Ejecutarla sin tráfico concurrente.

## Respaldo y recuperación

En la MSI, usa `docker compose -p develsoft-orders-prod` en los comandos de esta sección. Cargar PGUSER y PGDATABASE desde el entorno. Conservar también la configuración y MAIL_KEY en un almacén de secretos separado. Programar copias periódicas fuera de la rig y comprobar su restauración.

```sh
umask 077
mkdir -p backups
docker compose exec -T postgres pg_dump -U "$PGUSER" -Fc "$PGDATABASE" > backups/orders.dump
age -r "$BACKUP_AGE_RECIPIENT" -o backups/orders.dump.age backups/orders.dump
scp backups/orders.dump.age "$BACKUP_SSH_DEST/"
```

BACKUP_AGE_RECIPIENT es la clave pública del custodio y BACKUP_SSH_DEST el destino remoto. Usar nombres fechados para copias sucesivas. Para recuperar desde una copia externa, descifrar con age -d -i y restaurar en una base nueva:

```sh
docker compose exec -T postgres createdb -U "$PGUSER" orders_restored
docker compose exec -T postgres pg_restore --exit-on-error -U "$PGUSER" -d orders_restored < backups/orders.dump
```

Validar las órdenes antes de cambiar PGDATABASE y recrear los servicios. Durante una recuperación real, conciliar trabajos pendientes con Resend antes de iniciar el worker para evitar reenviar correos aceptados después del respaldo.

La API confía en un único salto de proxy para limitar solicitudes por IP. El proxy frente a la API debe establecer la dirección del cliente en X-Forwarded-For y la API debe conservar su publicación restringida a loopback.

## Portal interno del equipo

La migración 002 mantiene la referencia de cada orden como identificador del proyecto desde Descubrimiento. Las órdenes anteriores con más de un evento se clasifican como seguimiento. La aceptación comercial requiere una decisión explícita del administrador.

### Configurar en la MSI

1. Generar una clave independiente con `node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"` y guardarla en `TEAM_JWT_SECRET` del archivo local `.env`. Sin clave válida las rutas protegidas devuelven 503. No reutilizar TEAM_SECRET.
2. Dejar `TEAM_RESET_URL` vacío hasta publicar la pantalla de recuperación. Después configurar su URL HTTPS sin fragmento. El worker envía el enlace con `#token=...`, válido una sola vez durante 20 minutos.
3. Tras integrar en main, ejecutar el despliegue normal con migraciones. Para crear la primera cuenta en PowerShell 5.1 desde la raíz, cambiar el correo y el nombre. Usar una contraseña de 12 a 256 caracteres.

```powershell
$cred = Get-Credential -UserName 'admin@example.com' -Message 'Nueva cuenta del equipo'
if ($cred) {
  $anterior = $OutputEncoding
  try {
    $OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $cred.GetNetworkCredential().Password | docker compose -p develsoft-orders-prod -f compose.yaml -f compose.msi.yaml --profile https exec -T api node dist/team-member.js create $cred.UserName "Administrador" admin
  } finally {
    $OutputEncoding = $anterior
    Remove-Variable cred
  }
}
```

Repetir con el rol deseado. Para desactivar una cuenta y revocar sus sesiones, ejecutar en el contenedor api `node dist/team-member.js disable correo@example.com`. No hay registro público de usuarios del equipo.

### Contrato para el frontend

- POST /team/auth/login con `{email,password}` devuelve member, accessToken (JWT de 15 minutos), expiresIn y refreshToken. POST /team/auth/refresh con `{refreshToken}` rota el token en cada uso. La sesión dura como máximo 12 horas. Serializar renovaciones concurrentes.
- Usar `Authorization: Bearer <accessToken>` para GET /team/auth/me, POST /team/auth/logout y el panel. Se recomienda gestionar los tokens en el servidor del frontend con cookies HttpOnly, Secure y SameSite y validar el origen de las mutaciones. Los enlaces del cliente son independientes.
- POST /team/auth/forgot-password con `{email}` devuelve 202 cuando la recuperación está configurada. POST /team/auth/reset-password con `{token,password}` invalida las sesiones anteriores.
- viewer consulta todo el panel interno, incluidos diagnósticos y notas. member también crea órdenes, edita seguimiento y publica avances. Solo admin puede entrar o salir de los estados accepted y declined.
- GET /team/dashboard admite from y to en ISO 8601 con zona horaria. Por defecto cubre las próximas 24 horas. GET /team/members lista cuentas activas.
- /team/orders y /team/projects comparten recursos. GET admite q, status (new, following, accepted, declined), assignee (me, unassigned o UUID), review (true o false), phase (1 a 6), plan (pro o ecommerce), page y limit (hasta 100). GET /:ref incluye historial y estado de correos.
- POST en cualquiera de las dos colecciones requiere cabecera Idempotency-Key con UUID y cuerpo `{email,planId,vitrinas?}`. Reutilizar la clave para reintentar la misma operación con la misma cuenta. El alta encola ambos correos sin generar cobros.
- PATCH /:ref admite clientName, assigneeId, meetingAt (fecha con zona o null), status, reviewPending, completedUnits (escenas o vitrinas) y tasks (reemplazo completo de la lista de objetos `{title,done}`). meetingAt solo está disponible en proyectos anteriores sin discovery. Para una cita visible al cliente usar schedule.
- POST /team/projects/:ref/notes con `{detail}` guarda una nota privada. POST /team/projects/:ref/events con `{phase,title,detail,nextStep,product?,approval?,cycle?}` publica un avance visible para el cliente. Fases en orden desde 1 hasta 6 — Descubrimiento, Cimientos, El núcleo, Ciclo de lanzamiento, Entrega y Operación. Ecommerce agrupa las fases 3 y 4 en su vista pública.

### Pruebas del equipo

Usar exclusivamente un entorno Docker Compose aislado con MAIL_TRANSPORT=test, clave JWT de prueba y TEAM_RESET_URL HTTPS de prueba. Ejecutar `node --env-file=.env tests/team.mjs` con los servicios levantados. La prueba crea usuarios y órdenes y modifica sesiones. Para comprobar las copias, ejecutar tests/restore.sh con PGUSER y PGDATABASE exportados.

## Logs en Docker y actividad del equipo

La migración 003 agrega team_audit y jobs.request_id. Se aplica mediante el despliegue habitual. No requiere nuevas variables. Los registros empiezan tras desplegar y no reconstruyen actividad anterior.

En PowerShell desde la raíz del backend en la MSI, seguir ambos servicios con este comando. Ctrl+C termina la consulta sin detener los servicios.

```powershell
docker compose -p develsoft-orders-prod -f compose.yaml -f compose.msi.yaml --profile https logs --follow --since 10m api worker
```

- Cada petición que llega a NestJS genera una línea JSON con hora UTC, nivel, método, plantilla de ruta, estado, duración en milisegundos y requestId. El identificador se genera en la API y se devuelve en X-Request-Id. memberId identifica al integrante autenticado. Las consultas de salud exitosas se omiten. Un cierre prematuro figura como 499 y una ruta sin resolver como unmatched.
- El worker informa mail.attempt, mail.sent, mail.retry y mail.review. Buscar el mismo requestId para seguir una orden hasta sus dos trabajos de correo. jobId distingue los reintentos. mail.sent indica aceptación por el transporte, sin confirmar entrega en la bandeja. Los trabajos anteriores a la migración pueden carecer de requestId.
- Los logs nuevos excluyen la consulta, las cabeceras, los cuerpos, los destinatarios y los mensajes libres de error. La MSI rota los logs de la API y del worker por separado con cinco archivos de 10 MB por contenedor. Docker puede descartar los logs de contenedores recreados. Un fallo anterior a NestJS se investiga en Vercel o Caddy.

### Consulta de auditoría

GET /team/audit requiere el JWT de un administrador. Devuelve items en orden descendente y nextBefore. Admite limit de 1 a 100 (30 por defecto), before con el cursor anterior, action, actorId, ref de orden y requestId. Ejemplo con una sesión administrativa vigente en la MSI:

```powershell
$actividad = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/team/audit?limit=20' -Headers @{ Authorization = "Bearer $($session.accessToken)" }
$actividad.items | Format-Table created, actor, source, action, ref
```

Las acciones incluyen inicio, renovación y cierre de sesión, recuperación de contraseña, credenciales rechazadas, denegaciones de permisos, altas y bajas de cuentas, creación manual de órdenes, cambios de campos, notas y publicaciones. Las lecturas ordinarias y los registros públicos de órdenes aparecen en el log HTTP. El origen cli o internal identifica operaciones sin un integrante autenticado. Los intentos fallidos no se atribuyen al dueño del correo introducido.

Los cambios y sus eventos de auditoría se confirman en la misma transacción. Los rechazos 401 de login y 403 de miembros se registran por separado y conservan la denegación si la escritura falla. La tabla se incluye en los respaldos de PostgreSQL, sin eliminación automática. El cliente no recibe estos datos. La API no ofrece rutas para editar o borrar auditoría.

## Invitaciones del equipo

La migración 004 crea team_invitations. Configurar en el .env de la MSI una URL HTTPS de confianza sin parámetros ni fragmento antes de desplegar. Dejarla vacía para impedir envíos mientras se publica la página de aceptación.

```dotenv
TEAM_INVITE_URL=https://develsoft.dev/equipo/invitacion
```

Se reutilizan MAIL_FROM, MAIL_KEY, MAIL_TRANSPORT y RESEND_API_KEY del worker de órdenes. El correo lleva HTML adaptable y texto plano. El modo test solo escribe en el contenedor. Para producción comprobar que la página de aceptación esté publicada, que el transporte sea Resend y que el proveedor conserve el fragmento del enlace sin seguimiento de clics.

### Administración con JWT

- GET /team/members incluye el correo de las cuentas activas únicamente para administradores. Los demás perfiles conservan la lista de asignación sin correos.
- GET /team/invitations devuelve a administradores las invitaciones pendientes y vencidas. status es pending o expired. emailStatus indica el estado del trabajo de envío, independiente de la aceptación.
- POST /team/invitations recibe `{"name":"Ana Pérez","email":"ana@example.com","role":"member"}`. Los roles son admin, member y viewer. Devuelve 201 al registrar y encolar el correo, 409 si existe una cuenta o invitación abierta y 503 si falta la URL. Las cuentas inactivas tampoco se reemplazan.
- POST /team/invitations/:id/resend emite un nuevo enlace válido durante 24 horas, incluso para invitaciones vencidas. POST /team/invitations/:id/revoke devuelve 204. Ambos invalidan el enlace anterior y cancelan el trabajo pendiente. Un correo que ya está en tránsito puede llegar con un enlace invalidado. Para cambiar el rol, revocar y crear otra invitación.
- La auditoría registra invitation.created, invitation.resent, invitation.revoked e invitation.accepted con el identificador de invitación y rol. No guarda el enlace.

### Activación sin sesión

El frontend debe leer el fragmento `#token=...`, retirarlo de la barra de direcciones y conservarlo solo en memoria. Enviar el token en el cuerpo JSON. Evitar incluirlo en URLs de API, registros o analíticas.

1. POST /team/invitations/preview con `{token}` devuelve name, email, role y expires sin consumir el enlace.
2. POST /team/invitations/accept con `{token,password}` crea la cuenta con los datos originales y consume el enlace en la misma transacción. La contraseña debe tener de 12 a 256 caracteres. Tras el 204, abrir el inicio de sesión.
3. Un 410 indica enlace vencido, utilizado, reemplazado o revocado. Un 429 indica demasiados intentos. Las rutas públicas deben añadirse al intermediario de Next.js junto con las administrativas al implementar la interfaz.

En un entorno Docker desechable con MAIL_TRANSPORT=test y las URL de prueba HTTPS configuradas, `node --env-file=.env tests/team.mjs` comprueba permisos, correo, caducidad, reenvío, revocación, concurrencia y auditoría.

## Descubrimiento

Aplicar la migración 005 antes de desplegar el frontend. Reutiliza PANEL_URL, el transporte y el worker de órdenes. Las reuniones anteriores permanecen internas hasta que el equipo programe la reunión desde el proyecto con un responsable y un enlace de Google Meet.

La orden conserva sus condiciones originales. El resumen cubre objetivo, productos, dirección de la experiencia y materiales pendientes. Las ampliaciones de alcance se gestionan aparte.

- POST /team/projects/:ref/discovery permite schedule (at ISO, zone IANA, meet y assigneeId opcional si ya hay responsable), cancel, complete, draft y publish (objective, products, direction y materials opcional). El borrador privado admite datos parciales. Al publicar, se guarda la revisión en el historial y se notifica al cliente salvo notify=false.
- POST /projects/:ref/discovery permite al titular de la sesión del proyecto solicitar reprogramación (request con message), pedir correcciones (correct con message) o confirmar los acuerdos publicados (confirm). Confirmar no cobra ni activa el servicio.
- Un administrador verifica el pago por fuera del portal y usa POST /team/orders/:ref/activate con version, paymentVerified=true y notify opcional. Queda constancia en la auditoría interna. Esta operación acepta la orden, activa el servicio e inicia Cimientos en una sola transacción. No se procesa dinero ni se verifica con un banco.
- Enviar action y version actual de discovery (0 al inicio). Ante 409 recargar el proyecto. El flujo guiado se inicia al crear la orden con estado pending y versión 0. Los proyectos históricos sin discovery conservan el seguimiento manual anterior. Mientras haya una cita programada se cambia el anfitrión al reprogramar.
- Los listados devuelven discoveryState, rescheduleRequested y commercialStatus. El filtro commercial admite new, following, payment, accepted y declined. payment identifica acuerdos confirmados pendientes de activación y excluye órdenes descartadas. El filtro anterior status sigue consultando el estado persistido. No se requiere una migración adicional.
