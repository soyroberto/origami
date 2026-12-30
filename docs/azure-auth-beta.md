# Origami: autenticación y bibliotecas unificadas en Azure

La Web App origami-auth-beta funciona en App Service Linux F1 en Melbourne con Google y catálogo completo. Function y Web App unificadas se desplegaron y comprobaron el3diciembre; ORIGAMI_LIBRARIES fue retirada el4diciembre. El usuario autorizó promover a main y eligió producción temporal en https://origami-auth-beta-e9fhc8c5fkgjg4fg.australiasoutheast-01.azurewebsites.net. El dominio fx.rober.to queda para después de aprobar alojamiento/coste. Se retira el workflow estático automático; Azure sigue mediante Cloud Shell guiado. No cambiar permisos, recursos ni F1. Microsoft, administrador y Terraform quedan para después. El cierre público requiere su paso operativo y verificación, no ocurre por hacer merge.

## Una fuente editable para bibliotecas

Editar exclusivamente ONEDRIVE_LIBRARIES en func-shiftingtiles-beta-onedrive. Mantener objetos id/path/recursive/enabled. Configuración máxima: veinte bibliotecas, IDs únicos en minúsculas de hasta 48 caracteres, sin espacios ni rutas. La siguiente ejecución habilitada y con lease ganada publica $web/photos/onedrive/libraries.json con este contrato:

```json
{"version":1,"libraries":["spotify","instagram","bing","mx2026","san-miguel"]}
```

El índice solo contiene IDs habilitados en orden, nunca rutas OneDrive ni credenciales. Es un archivo generado, no otra lista editable. Se escribe antes del coordinador y motor, incluso cuando la continuación queda idle o la copia deferred; publicar un ID no certifica que sus fotos estén sincronizadas completamente. No se reescribe si la configuración no cambió. Un ID deshabilitado/eliminado desaparece del índice; sus copias y checkpoints se conservan. ONEDRIVE_SYNC_ENABLED=false conserva la guardia sin ningún I/O.

ORIGAMI_LIBRARIES es obsoleta y ya fue eliminada del entorno: el código la ignora, sin defaults cloud ni fallback. El4diciembre se confirmó que la sexta biblioteca fb añadida por el propietario apareció automáticamente en índice y menú, sin deployment; a las17:07 su manifiesto contenía87 fotos, sin certificar que toda la copia hubiera terminado. El ejemplo anterior no es una segunda lista configurable. Solo un rollback al paquete anterior a la unificación necesita restaurar la variable desde su respaldo.

## Lectura y entrega privada

La Web App lee el índice por ManagedIdentityCredential y su Reader existente sobre saauxfotos/$web. Límite 4096 bytes, validación integral del esquema y IDs, caché 60s, refrescos concurrentes agrupados y deadline 5s. Después de expirar, un índice ausente/corrupto no autoriza bibliotecas anteriores. El menú público puede consultar este pequeño índice seguro, pero no manifiestos/fotos sin sesión y UUID autorizado. No acceso a onedrive-state ni escritura desde la Web App.

Las rutas de fotos comprueban sesión, UUID e índice habilitado antes de Blob, antes del primer byte y durante streaming. Cada biblioteca tiene lector/caché independientes; manifiesto completo validado/deduplicado, límite 2MiB y 100000 rutas. Una foto debe pertenecer al manifiesto de la misma biblioteca. Cada foto máximo50MiB, doce lecturas simultáneas, veinte segundos por petición, ETag y streams acotados; sin redirección pública, SAS, claves de Storage o fallback local. Respuestas privadas Cache-Control:no-store.

El selector utiliza ?library=<id>. Spotify es default solo si aparece; si no, la primera del índice. Un índice vacío no monta muestras locales. El cliente incorpora la lista de cada comprobación de sesión (cada30s); agregar una biblioteca actualiza el selector sin remonta de player/layout. Si la seleccionada fue retirada, se oculta y permite elegir otra; nunca se cambia silenciosamente a fotos distintas. Calcular hasta aproximadamente90s desde publicación del índice para un menú abierto, más latencia. Guardar ONEDRIVE_LIBRARIES no genera JSON instantáneamente: primero debe correr la Function.

OAuth conserva el ID seleccionado en sessionStorage, nunca credenciales adicionales, y mantiene callback exacto /auth/callback. El motor Mosaico0.9.5 y sus settings de animación/layout se conservan. Mosaico necesita ocho fotos distintas; los siete estilos opcionales necesitan una foto. Las bibliotecas pequeñas/vacías no se rellenan con otras. HEIC sigue convertido a JPG por el sincronizador existente. El selector guarda solo el ID de estilo en localStorage; consulta [ocho estilos](gallery-styles.md).

## Configuración técnica que sigue separada

Function conserva ONEDRIVE_* y horarios. Web App conserva:

- ORIGAMI_MODE=app-service.
- ORIGAMI_ORIGIN: origen HTTPS exacto de Azure actual, sin slash final; futuro https://fx.rober.to solo después de dominio/TLS/callback.
- SUPABASE_URL y SUPABASE_PUBLISHABLE_KEY del proyecto origami-auth; nunca service_role o clave secreta.
- ORIGAMI_AUTHORIZED_UUIDS: array de UUID autorizados; email no concede permiso. Revocación no queda oculta por caché de token.
- ORIGAMI_STORAGE_ACCOUNT=saauxfotos.

PORT/SERVER_PORT los suministra Azure. Mantener Node22-lts, npm start, HTTPS Only, Basic publishing deshabilitado, F1 y Always On false durante beta. La app verifica Host/Origin exactos, ignora X-Forwarded-Host para autorización. El código permite únicamente el dominio futuro fx.rober.to además del hostname Azure válido; esto no configura DNS/certificado.

Las sesiones opacas están en memoria, una instancia/un proceso. Un reinicio invalida esas sesiones del servidor, no necesariamente la sesión persistida de Supabase en el dispositivo. El cliente debe volver a inicializar la cookie auxiliar y revalidar su token con el servidor; nunca confiar en la cookie de una instancia anterior. No escalar a múltiples instancias/PM2 sin revisar persistencia de sesiones. F1 tiene arranque en frío, cuotas y no SLA. No activar plan pago sin autorización del coste. Nota operativa del30diciembre2026: el plan existente ya es B1 Basic; esta corrección de sesiones no cambia el plan.

La identidad de la Web App e57daad6-03da-4f8f-87c6-d3e5ae126043 ya tiene Storage Blob Data Reader únicamente en:

```text
/subscriptions/ff8e65ab-9922-40f7-a46c-610fd088a25c/resourceGroups/RGblobfotos/providers/Microsoft.Storage/storageAccounts/saauxfotos/blobServices/default/containers/$web
```

No ampliar roles. npm run beta conserva localhost:8683 y ocho muestras privadas de desarrollo; no reiniciar el servidor local del usuario.

## Continuidad de sesión en dispositivos de exposición

Google/Microsoft identifican al usuario al iniciar sesión. Después, el SDK oficial de Supabase conserva y renueva la sesión con `persistSession:true` y `autoRefreshToken:true`. El vencimiento de un access token no exige por sí solo repetir OAuth: la sesión renovable puede continuar mientras siga siendo válida y el navegador conserve su almacenamiento. No se amplía el vencimiento del JWT ni se modifica la configuración global de Supabase/Google para esta corrección.

Cada `POST /api/session` válido renueva dos cookies separadas: `origami_beta_session`, limitada al tiempo restante del token verificado, y `origami_beta_browser`, con una hora deslizante. Se conserva el mismo ID de navegador y su epoch de cierre de sesión. Ambas son HttpOnly, SameSite=Strict, Path=/ y Secure en Azure; no contienen el JWT. La renovación exige la misma verificación de identidad y UUID, y no concede fotos a una cuenta pendiente de autorización.

Antes de emitir cookies se termina la lectura asíncrona del catálogo y se vuelve a comprobar el epoch, el navegador y el vencimiento. Un cierre de sesión concurrente devuelve `session_cancelled` sin emitir cookies nuevas. Una cookie auxiliar ausente o desconocida devuelve `browser_session_required`; obtener `/api/client-config` permite preparar una nueva cookie, pero no autentica ni autoriza por sí mismo.

El cliente recupera `browser_session_required` inicializando el navegador y reenviando una sola vez el mismo token por comprobación. Red, timeout y errores transitorios se reintentan con esperas de2/5/10/30segundos y luego30segundos; un éxito reinicia la espera. Las operaciones HTTP/JSON/SDK tienen un límite de12segundos. No se abren fotos mientras falla la verificación. Un `session_cancelled` y el cierre de sesión explícito no permiten recuperación automática ni OAuth silencioso.

`pagehide` con página conservada y visibilidad oculta suspenden el flujo; `pageshow`, visibilidad recuperada y conexión restaurada reconfirman sesión y permiso. La página conserva biblioteca, estilo y movimiento. Salir realmente destruye los listeners y la suscripción. No se garantiza sesión perpetua: revocación, límites globales de Auth o eliminación del almacenamiento pueden requerir identificarse de nuevo. Las pruebas integradas utilizan el SDK real y cookies HTTP locales en Chromium/WebKit Linux con emulación iPad, no un iPad físico ni suspensión real de iPadOS.

## Versión reproducible y paquetes

Partir de un commit limpio de main para producción, Node22/24 y Python3. npm ci instala dependencias fijadas en package-lock.json. El empaquetador reconstruye el SDK navegador con esbuild fijado y genera dos ZIPs con archivos literales, nombres ordenados, timestamps fijos, ZIP_STORED y permisos0644. Un release.json externo vincula commit, hashes SHA256 y archivos. No datos, fotos, manifiestos de bibliotecas, settings privados, Git, tests, node_modules o credenciales. Si los hashes runtime coinciden con el paquete ya probado en Azure, promover el commit no obliga a redeploy ni reinicio.

```bash
npm ci
npm test
npm run test:package
python3 .github/scripts/prepare_auth_release.py --output /ruta/absoluta/nueva/fuera-del-repo
```

Function contiene dieciséis archivos runtime Python/host/requirements fijados, remote build en Azure; Web App contiene cuarenta y dos archivos con SDK ya compilado, npm ci --omit=dev vía Oryx. El script no muta Git ni llama Azure. No sobreescribe releases. El empaquetador Web App individual beta/package-cloud.cjs sigue disponible. Los estilos solo requieren desplegar Web App; no volver a desplegar Function.

## Secuencia de migración y comprobación

Migración ya realizada por Cloud Shell guiado: Function primero, índice automático correcto y después Web App. Google, las cinco bibliotecas originales, recarga, logout/reingreso y denegación anónima se comprobaron en runtime; después se eliminó ORIGAMI_LIBRARIES y se repitió health/config/fotos. La sexta biblioteca fb demuestra propagación sin otra lista. Cuenta real no autorizada permanece pendiente si no hay una cuenta disponible; los tests offline de UUID no sustituyen esa prueba real. En futuros deployments verificar hashes y recursos y conservar ONEDRIVE_* y horarios; no redesplegar por repetir estos pasos históricos.

Mantener ZIP cloud anterior de 28nov y Function HEIC de16nov como rollback. Ante fallo del índice no borrar state ni copias; conservar acceso actual y no cerrar Static Website. No provocar escrituras OneDrive para pruebas.

## Producción temporal, cierre público y dominio futuro

El propietario eligió usar la URL HTTPS de Azure como producción temporal y permite cerrar el acceso público anterior después de verificarla; el dominio no bloquea ese corte. F1 no admite dominio personalizado. HTTPS directo en App Service necesita Basic o superior; certificado administrado gratuito no significa plan gratuito. Cotizar/aprobar alternativa antes de subir tier, no fallback pago automático. Para App Service directo futuro: CNAME fx al hostname real, TXT asuid.fx con verification ID, TLS/certificado, callback exacto https://fx.rober.to/auth/callback y origen exacto; no modificar OAuth de es.ixe.au. Hasta entonces conservar origen/callback Azure actuales.

Después de comprobar la app unificada en Azure se desactiva Static Website mediante Cloud Shell y se comprueba el endpoint web.core.windows.net, las URLs Blob anónimas y dominios/proxies antiguos. No borrar $web, no mover fotos ni cambiar destino sincronizador. Mantener Managed Identity/RBAC y acceso del host Function; no desactivar globalmente la red de Storage. Verificar sesión/fotos y sincronización después. Las copias ya descargadas o cachés externas no se pueden retirar con ese cambio; no afirmar privacidad completa mientras exista una vía pública que entregue fotos.

## Referencias

[App Service custom domains](https://learn.microsoft.com/en-us/azure/app-service/app-service-web-tutorial-custom-domain), [dominio y certificado HTTPS](https://learn.microsoft.com/en-us/azure/app-service/tutorial-secure-domain-certificate), [Managed Identity App Service](https://learn.microsoft.com/en-us/azure/app-service/overview-managed-identity), [descarga Blob JavaScript](https://learn.microsoft.com/en-us/azure/storage/blobs/storage-blob-download-javascript).
