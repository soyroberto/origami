# Origami: autenticación y bibliotecas unificadas en Azure

La Web App origami-auth-beta funciona en App Service Linux F1 en Melbourne con Google y catálogo completo. Las cinco bibliotecas se comprobaron previamente. El 3 diciembre 2026 se autorizó la unificación y preparación Git antes de producción en fx.rober.to. Este documento describe el código nuevo: todavía requiere desplegar Function primero y Web App después. Main, sitio público, permisos y plan de pago no se cambian durante esta preparación. Microsoft, administrador y Terraform quedan para después.

## Una fuente editable para bibliotecas

Editar exclusivamente ONEDRIVE_LIBRARIES en func-shiftingtiles-beta-onedrive. Mantener objetos id/path/recursive/enabled. Configuración máxima: veinte bibliotecas, IDs únicos en minúsculas de hasta 48 caracteres, sin espacios ni rutas. La siguiente ejecución habilitada y con lease ganada publica $web/photos/onedrive/libraries.json con este contrato:

```json
{"version":1,"libraries":["spotify","instagram","bing","mx2026","san-miguel"]}
```

El índice solo contiene IDs habilitados en orden, nunca rutas OneDrive ni credenciales. Es un archivo generado, no otra lista editable. Se escribe antes del coordinador y motor, incluso cuando la continuación queda idle o la copia deferred; publicar un ID no certifica que sus fotos estén sincronizadas completamente. No se reescribe si la configuración no cambió. Un ID deshabilitado/eliminado desaparece del índice; sus copias y checkpoints se conservan. ONEDRIVE_SYNC_ENABLED=false conserva la guardia sin ningún I/O.

ORIGAMI_LIBRARIES queda obsoleta: el código nuevo la ignora, sin defaults cloud ni fallback. Retirarla del entorno solo después de comprobar el índice real y desplegar la nueva Web App. Hasta entonces el paquete cloud anterior sigue dependiendo de ella.

## Lectura y entrega privada

La Web App lee el índice por ManagedIdentityCredential y su Reader existente sobre saauxfotos/$web. Límite 4096 bytes, validación integral del esquema y IDs, caché 60s, refrescos concurrentes agrupados y deadline 5s. Después de expirar, un índice ausente/corrupto no autoriza bibliotecas anteriores. El menú público puede consultar este pequeño índice seguro, pero no manifiestos/fotos sin sesión y UUID autorizado. No acceso a onedrive-state ni escritura desde la Web App.

Las rutas de fotos comprueban sesión, UUID e índice habilitado antes de Blob, antes del primer byte y durante streaming. Cada biblioteca tiene lector/caché independientes; manifiesto completo validado/deduplicado, límite 2MiB y 100000 rutas. Una foto debe pertenecer al manifiesto de la misma biblioteca. Cada foto máximo50MiB, doce lecturas simultáneas, veinte segundos por petición, ETag y streams acotados; sin redirección pública, SAS, claves de Storage o fallback local. Respuestas privadas Cache-Control:no-store.

El selector utiliza ?library=<id>. Spotify es default solo si aparece; si no, la primera del índice. Un índice vacío no monta muestras locales. El cliente incorpora la lista de cada comprobación de sesión (cada30s); agregar una biblioteca actualiza el selector sin remonta de player/layout. Si la seleccionada fue retirada, se oculta y permite elegir otra; nunca se cambia silenciosamente a fotos distintas. Calcular hasta aproximadamente90s desde publicación del índice para un menú abierto, más latencia. Guardar ONEDRIVE_LIBRARIES no genera JSON instantáneamente: primero debe correr la Function.

OAuth conserva el ID seleccionado en sessionStorage, nunca credenciales adicionales, y mantiene callback exacto /auth/callback. Los módulos visuales0.9.5 y settings de animación/layout no se modifican. La galería necesita ocho fotos distintas para arrancar; bibliotecas pequeñas/vacías no se rellenan con otras. HEIC sigue convertido a JPG por el sincronizador existente.

## Configuración técnica que sigue separada

Function conserva ONEDRIVE_* y horarios. Web App conserva:

- ORIGAMI_MODE=app-service.
- ORIGAMI_ORIGIN: origen HTTPS exacto de Azure actual, sin slash final; futuro https://fx.rober.to solo después de dominio/TLS/callback.
- SUPABASE_URL y SUPABASE_PUBLISHABLE_KEY del proyecto origami-auth; nunca service_role o clave secreta.
- ORIGAMI_AUTHORIZED_UUIDS: array de UUID autorizados; email no concede permiso. Revocación no queda oculta por caché de token.
- ORIGAMI_STORAGE_ACCOUNT=saauxfotos.

PORT/SERVER_PORT los suministra Azure. Mantener Node22-lts, npm start, HTTPS Only, Basic publishing deshabilitado, F1 y Always On false durante beta. La app verifica Host/Origin exactos, ignora X-Forwarded-Host para autorización. El código permite únicamente el dominio futuro fx.rober.to además del hostname Azure válido; esto no configura DNS/certificado.

Las sesiones opacas están en memoria, una instancia/un proceso. Un reinicio invalida cookies y requiere recarga/revalidación Supabase. No escalar a múltiples instancias/PM2 sin revisar persistencia de sesiones. F1 tiene arranque en frío, cuotas y no SLA. No activar plan pago sin autorización del coste.

La identidad de la Web App e57daad6-03da-4f8f-87c6-d3e5ae126043 ya tiene Storage Blob Data Reader únicamente en:

```text
/subscriptions/ff8e65ab-9922-40f7-a46c-610fd088a25c/resourceGroups/RGblobfotos/providers/Microsoft.Storage/storageAccounts/saauxfotos/blobServices/default/containers/$web
```

No ampliar roles. npm run beta conserva localhost:8683 y ocho muestras privadas de desarrollo; no reiniciar el servidor local del usuario.

## Versión reproducible y paquetes

Partir de un commit limpio de beta, Node22/24 y Python3. npm ci instala dependencias fijadas en package-lock.json. El empaquetador reconstruye el SDK navegador con esbuild fijado y genera dos ZIPs con archivos literales, nombres ordenados, timestamps fijos, ZIP_STORED y permisos0644. Un release.json externo vincula commit, hashes SHA256 y archivos. No datos, fotos, manifiestos de bibliotecas, settings privados, Git, tests, node_modules o credenciales.

```bash
npm ci
npm test
npm run test:package
python3 .github/scripts/prepare_auth_release.py --output /ruta/absoluta/nueva/fuera-del-repo
```

Function contiene trece archivos runtime Python/host/requirements fijados, remote build en Azure; Web App contiene diecinueve archivos con SDK ya compilado, npm ci --omit=dev vía Oryx. El script no muta Git ni llama Azure. No sobreescribe releases. El empaquetador Web App individual beta/package-cloud.cjs sigue disponible.

## Secuencia de migración y comprobación

Cloud Shell guiado: comprobar recursos/sync actual sin imprimir secretos; subir ZIPs y verificar hashes. Desplegar Function sin alterar ONEDRIVE_* ni horarios. Esperar una ejecución habilitada y comprobar libraries.json generado con cinco IDs. No desplegar Web App nueva si índice falta. Después desplegar Web App, comprobar /api/client-config desde Managed Identity, Google, cinco bibliotecas, recarga, logout/reingreso y denegación anónima; comprobar UUID real no autorizado o dejar esa prueba pendiente explícita (tests offline sí la cubren). Entonces eliminar ORIGAMI_LIBRARIES y recargar por reinicio.

Mantener ZIP cloud anterior de 28nov y Function HEIC de16nov como rollback. Ante fallo del índice no borrar state ni copias; conservar acceso actual y no cerrar Static Website. No provocar escrituras OneDrive para pruebas.

## fx.rober.to y cierre público posterior

F1 no admite dominio personalizado. HTTPS directo en App Service necesita Basic o superior; certificado administrado gratuito no significa plan gratuito. Cotizar/aprobar alternativa antes de subir tier, no fallback pago automático. Para App Service directo: CNAME fx al hostname real, TXT asuid.fx con verification ID, TLS/certificado, callback exacto https://fx.rober.to/auth/callback y origen exacto; no modificar OAuth de es.ixe.au. Configurar todo antes de cerrar público.

Solo cuando la app unificada y dominio funcionen se desactiva Static Website y se comprueba el endpoint web.core.windows.net, las URLs Blob anónimas y dominios/proxies antiguos. No borrar $web, no mover fotos y no cambiar destino sincronizador. Las copias ya descargadas o cachés externas no se pueden retirar con ese cambio.

## Referencias

[App Service custom domains](https://learn.microsoft.com/en-us/azure/app-service/app-service-web-tutorial-custom-domain), [dominio y certificado HTTPS](https://learn.microsoft.com/en-us/azure/app-service/tutorial-secure-domain-certificate), [Managed Identity App Service](https://learn.microsoft.com/en-us/azure/app-service/overview-managed-identity), [descarga Blob JavaScript](https://learn.microsoft.com/en-us/azure/storage/blobs/storage-blob-download-javascript).
