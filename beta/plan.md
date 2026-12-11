# Prueba local de Supabase Auth en Origami

Se implementará una entrada de prueba separada en la rama beta. El sitio main 0.9.5, su workflow, packager, frontend y el backend de sincronización OneDrive permanecerán sin cambios. Las fotografías públicas existentes de Azure seguirán públicas: esta prueba no se presentará como migración de privacidad de producción.

## Componentes

- beta/index.html, beta/auth-client.js y beta/auth.css: pantalla de acceso con Google y Azure (Microsoft), estados de sesión y permiso. Usar el SDK oficial Supabase fijado; flujo PKCE. Al aprobarse la sesión se iniciará la galería con los módulos y estilos originales 0.9.5, sin duplicar timers ni alterar recortes, separadores o animación.
- beta/server.cjs: HTTP local sobre 127.0.0.1:8683, abierto en navegador como http://localhost:8683. Assets públicos por lista explícita; no publicar el árbol del repositorio, root photos, .env, Git ni backend OneDrive. API valida el token con el servicio Supabase Auth, crea una cookie HttpOnly opaca y aplica autorización a manifiesto y cada foto. No CORS abierto, no tokens en URLs; comprobación Origin para crear/cerrar sesiones y validación Host contra DNS rebinding. No fallbacks públicos.
- beta/access.cjs: gestión de archivo privado de UUID autorizados; vacío por defecto. El email roberto@rober.to sirve para reconocer la prueba, no para conceder acceso automáticamente. Después del primer login el propietario verificará y autorizará el UUID real; Google/Microsoft con email igual pueden vincularse en Supabase. No presumir identidades independientes por el mismo correo.
- beta/config.example.json: URL/clave publicable Supabase y parámetros de desarrollo; valores reales en archivo ignorado beta/config.local.json, autorización en beta/authorized-users.local.json. No secrets Google/Microsoft ni service-role en navegador/repo.
- tests/auth-beta*.test.cjs: comportamiento de sesión y denegación, rutas y arranque condicionado sin fake auth en el servidor real.
- docs/supabase-auth-beta.md: registro manual de aplicaciones OAuth y URLs exactas una vez creado el proyecto.

## Datos de la prueba

Usar solo ocho muestras locales ya incluidas en el repositorio: f1.jpeg, f2.jpeg, f3.jpeg, f5.jpeg, f6.jpeg, f7.jpeg, f8.jpeg, f10.jpeg. Servirlas únicamente por rutas privadas de una biblioteca de prueba. No cargar ni copiar bibliotecas de OneDrive/Azure y no añadir almacenamiento Supabase para fotos. Las muestras tienen copias públicas históricas: se valida el control del endpoint local, no que esas imágenes sean secretas globalmente.

## Configuración externa

Proyecto nuevo origami-auth en organización soyroberto, Sydney, exclusivamente Free/coste mensual cero. esx y esx-alfa intocados. Google OAuth nuevo para Origami. Microsoft proveedor Azure OAuth admitiendo cuentas Entra ID y Microsoft personales (tenant common), scopes mínimos de identidad; nunca Files.Read ni sesión OneDrive. Microsoft optional claims de email verificado según guía oficial. Client secrets de ambos proveedores se guardan manualmente en el panel Supabase por el usuario; URL configuration permite solo origen/callback local de prueba. Se utilizará acceso mediante OAuth social, no SAML empresarial de pago.

## Diseño

Conservar la identidad visual sobria de Origami: fondo oscuro, texto legible, dos botones claros de proveedor y estado de acceso pendiente. No añadir sombras a las fotos ni modificar la galería. El login y el cierre de sesión no deberán superponerse permanentemente al mosaico; acceso a controles discretos fuera de la animación.

No publicar en Azure, no merge a main, no activar automatismos ni cambiar configuración de producción durante esta fase. Las pruebas reales Google/Microsoft quedan pendientes del registro OAuth y de la intervención del usuario en su navegador.

## Fase adicional aprobada — 26 noviembre 2026

El usuario eligió App Service Linux F1 gratuito en Melbourne, conservar saauxfotos/$web y el sincronizador, y posponer Terraform hasta que la aplicación funcione. Autorizó la adaptación local de beta y pruebas enfocadas, usando hasta ocho fotos reales de Spotify como muestra en el futuro entorno cloud. Este permiso no incluye commit/push, creación de recursos, asignación de roles, despliegue ni cierre del sitio público.

Esta fase incorpora un modo cloud explícito y mantiene el modo local descrito arriba. El servidor configura HTTPS/host/puerto y cookies Secure; la autorización por UUID se toma del entorno cloud sin leer la lista privada local. El lector Blob utiliza identidad administrada del servidor, valida el manifiesto existente y entrega solo la muestra seleccionada por rutas privadas, sin URLs SAS o fallback público. Las fotos no se copian ni reconvierten. El paquete cloud no incorpora datos, archivos privados locales ni backend OneDrive. La guía operativa y los pasos aún pendientes están en docs/azure-auth-beta.md y beta/TODO.md.

## Catálogo completo aprobado — 28 noviembre 2026

El usuario aprobó usar el catálogo completo y las otras bibliotecas; Microsoft queda para después. Se conserva el desarrollo local ordinario del repositorio /Users/xfolders/origami y el hosting Azure App Service existente, sin Manus-managed services ni cambios a main, OneDrive, Storage Static Website o el plan F1. Google, lectura real por Managed Identity, logout y reingreso ya se comprobaron en el cloud beta.

Quitar el recorte de las primeras ocho rutas del manifiesto, manteniendo validación de todas las rutas, deduplicación y entrega privada acotada. Autorizar bibliotecas por una lista de IDs seguros: spotify, instagram, bing y mx2026 por defecto, opcionalmente configurable mediante ORIGAMI_LIBRARIES como array JSON de IDs. Cada biblioteca conserva su manifiesto y caché separados; no aceptar fotos de otra biblioteca ni archivos que no aparezcan en su manifiesto. La selección del cliente usa ?library=... y un selector discreto en los controles existentes, sin modificar layout, animación, player ni sincronizador. Preservar la selección durante OAuth sin alterar el callback Supabase exacto ni almacenar credenciales propias.

Se reutilizan los 19 archivos runtime del paquete y las dependencias instaladas. Añadir solo las pruebas enfocadas que cubran catálogo completo y bibliotecas, conservando las comprobaciones de autenticación y streaming. Preparar un ZIP nuevo para la misma Web App y guiar el despliegue por Cloud Shell; no commit/push, reinicio del servidor local del usuario ni cierre público. Las comprobaciones funcionales del punto 4 son uso normal, no otra función ni una revisión exhaustiva de dispositivos. El cierre de Storage Static Website se decidirá por separado después de completar beta; el contenedor $web permanece como destino de lectura/sincronización.

## Unificación y preparación de producción aprobadas — 3 diciembre 2026

El usuario autorizó unificar bibliotecas, hacer la comprobación final y preparar una versión reproducible en Git. El acceso público de $web se cerrará únicamente después de comprobar que todo funciona; el dominio definitivo será fx.rober.to. No crear administrador, completar Microsoft, cambiar el plan a pago sin aprobación de coste ni alterar la sincronización de fotos. Azure sigue mediante Cloud Shell guiado. Main y el workflow estático no se cambiarán durante la preparación beta.

Fuente única editable: ONEDRIVE_LIBRARIES en func-shiftingtiles-beta-onedrive. La siguiente ejecución habilitada con lease publica photos/onedrive/libraries.json, con contrato version:1 y libraries:array de IDs habilitados en orden (máximo 20, IDs seguros de hasta 48 caracteres, sin duplicados). Nunca incluir rutas de OneDrive, credenciales ni datos privados; no esperar fin de copia. Deshabilitar/quitar una biblioteca la retira del índice, no borra sus fotos; ONEDRIVE_SYNC_ENABLED=false no escribe nada. El índice es un archivo derivado, no una segunda configuración manual.

Web App lee el índice por su Managed Identity y permisos actuales solo en $web, con límite de bytes y caché de 60s, validación integral y sin fallback a ORIGAMI_LIBRARIES ni a defaults cloud. Rutas de fotos conservan autorización UUID/sesión, allowlist dinámica y membresía en manifiesto. Primero desplegar Function y comprobar índice; después Web App; solo entonces retirar ORIGAMI_LIBRARIES. Cliente actualiza selector sin cambiar player/layout/animaciones. Si índice falta/corrupto/expirado no autorizar copias antiguas; si vacío no publicar bibliotecas.

Preparar paquetes limpios de Function y Web App, dependencias fijadas, pruebas y guía reproducible ligada al commit de beta. Mantener artefactos de rollback. La prueba autenticada real y revisión Cloud Shell serán posteriores a los despliegues; pruebas offline no sustituyen verificación cloud. Para fx.rober.to preparar soporte de origen exacto HTTPS y callback; comprobar DNS/certificado antes de cambiar ORIGAMI_ORIGIN. Documentación Microsoft confirma F1 sin custom domains y Basic mínimo para TLS directo: no escalar automáticamente.

## Promoción a main y producción temporal aprobadas — 4 diciembre 2026

El usuario autoriza pasar la versión autenticada a main y hacer push, retirando el despliegue automático del sitio estático. Elige producción temporal en la URL HTTPS existente de origami-auth-beta, sin cambiar F1, nombre de recursos, ORIGAMI_ORIGIN, OAuth ni DNS. fx.rober.to queda pendiente de decisión y coste. Mantener beta como rama de desarrollo y el historial/tags previos; no cambiar módulos visuales, versión visual0.9.5 ni algoritmos OneDrive. Los archivos runtime de la promoción serán idénticos al commit74c1e5e ya desplegado, con nuevos metadatos de release que vinculen main.

Function e índice unificado ya funcionan; ORIGAMI_LIBRARIES fue eliminada el4diciembre, comprobado health/config/fotos y denegación anónima. La nueva biblioteca fb llegó automáticamente al índice y selector, y su manifiesto ya contiene87 fotos (no certificación de copia completa). Después de verificar producción temporal, cerrar Static Website mediante Cloud Shell guiado, conservando $web, permisos Managed Identity y sincronizador. Verificar también Blob y dominios/proxies anteriores; no presentar la privacidad como finalizada antes de estas pruebas. No crear administrador, Microsoft ni Terraform en esta promoción.

## Metadatos por foto aprobados — 7 diciembre 2026

El usuario acepta el diseño de almacenamiento por foto: misma cuenta saauxfotos, mismo contenedor $web, JSON derivado en photos/onedrive/<biblioteca>/metadata/<hash>.<ext>.json. Preparar localmente en beta la extracción del original EXIF/Graph, escritura especializada y lectura autenticada; no añadir base de datos, roles, administrador, geocodificación ni cambiar layout/player/animaciones. El cierre público pendiente y los despliegues continúan por Cloud Shell guiado; esta aceptación no ejecuta esas operaciones ni publica GPS.

Implementación local realizada: ONEDRIVE_METADATA_ENABLED desactivada/ausente por defecto; requiere ONEDRIVE_SYNC_ENABLED=true para trabajo de metadatos. Recopilación antes de convertir HEIC, recuperación incremental de fotos existentes sin reconversión/re-subida y atajo Graph solo cuando fecha y GPS están disponibles. Sidecars4KiB con esquema estricto, lease/ETag y ruta asociada a la versión concreta. API /api/photos/<biblioteca>/<hash>.<ext>/metadata auth-first, membresía y revalidación, respuesta pending/ready, no-store, lecturas/cachés acotadas. No cambia los contratos gallery.json/libraries.json ni persiste datos de visualización en onedrive-state.

Pruebas finales offline:1110 Python +3subtests (dos warnings MSAL preexistentes),409 Node y5 de empaquetado aprobadas. Python local3.11/Node24, sin certificación del runtime Azure3.12/Node22 ni de fotos personales. Mantener producción y refs main/beta remotas en a55a7e4; no commit/push/merge/despliegue en esta fase. Documentación operativa:docs/photo-metadata-beta.md; esquema formal:docs/photo-metadata.schema.json. La vista completa/etiqueta visual de fecha y lugar sigue pendiente, no se afirma que el clic ya funcione.

## Commit de beta y paquetes autorizados — 7 diciembre 2026

El usuario autoriza guardar la implementación coherente de metadatos en un commit local de beta y generar los dos ZIP nuevos para subirlos a Cloud Shell. Esta autorización actual sustituye el límite previo de no commit para esta implementación; no incluye push, merge/promoción a main, despliegue, activación de variables ni cierre de Static Website. Conservar main y refs remotas en a55a7e4, dependencias y módulos visuales sin cambios.

Usar .github/scripts/prepare_auth_release.py sobre el commit y árbol limpio. Entregar Function (16 archivos), Web App (20 archivos), sus SHA-256 y release.json, sin fotos, JSON personales, settings ni credenciales. Generar una segunda copia y comparar hashes para comprobar reproducibilidad. Las pruebas cloud y la activación siguen pendientes del despliegue guiado por el usuario; los paquetes no activan ONEDRIVE_METADATA_ENABLED por sí solos.

## Visor y nombres de lugares aprobados — 10 diciembre 2026

El usuario autoriza proceder con la pantalla de foto completa, conexión con la API ya verificada y conversión de GPS a nombres legibles. Se mantiene el desarrollo local existente y hosting Azure. No se cambia el mosaico, sus animaciones, la sincronización, bibliotecas ni el destino saauxfotos/$web. No se crea un nuevo commit, push, merge ni despliegue en esta fase.

Implementación local: photo-viewer.js/CSS abre la ruta privada exacta cargada en Single/Duo; imagen completa sin recortes y fecha/lugar disponibles abajo a la derecha. Clic/toque y teclado, cierre y foco, cancelación y descarte de respuestas antiguas. El cliente lo crea al autorizar y lo destruye al bloquear/cerrar sesión. Las muestras locales no llaman al API cloud.

Se añade /api/photos/<biblioteca>/<hash>.<ext>/place reutilizando la autorización, sidecar validado, pertenencia y revalidaciones existentes. El contrato metadata v1 y place:null siguen intactos. No admite GPS arbitrario del cliente ni escribe datos. GeoNames offline resuelve la localidad más cercana hasta 100 km con etiqueta «Cerca de…» y atribución CC BY 4.0. No se envían coordenadas a terceros ni se añade un proveedor de pago; sí se utiliza CPU/memoria de la Web App F1 actual. Catálogo determinista de 237763 localidades, 4356256 bytes gzip, caché LRU 256, sin actualización automática. El catálogo es público en origen pero el asset fijo del servidor no se publica por HTTP.

El inventario Web App se amplía de 20 a 25 archivos. La Function queda en 16 archivos y no requiere un nuevo despliegue por estos cambios. El generador y las fuentes del catálogo quedan documentados; no se incluyen fotos, sidecars personales ni credenciales en el staging.

Pruebas locales aprobadas: 480 Node, 1110 Python del sincronizador y 3 subtests, más 12 unittest de empaquetado/generación. Dos warnings MSAL preexistentes. Catálogo real: primera resolución de Melbourne en unos 814 ms en Node24/macOS; San Miguel de Allende también correcto y (0,0) sin localidad. No extrapolar este tiempo al App Service F1. Staging real validado de 25 archivos; gzip regenerado idéntico. Sin cambios en dependencias ni módulos visuales existentes.

## Commit local del visor y paquete autorizados — 10 diciembre 2026

El usuario autoriza preparar el commit local de beta y generar el ZIP nuevo con SHA-256. Esta autorización sustituye el límite anterior de no commit para el visor. No incluye push, merge a main ni despliegue. También pide subir el ZIP si existe acceso a Cloud Shell; la subida del archivo no autoriza ejecutar el despliegue ni cambiar settings.

Guardar únicamente la implementación coherente del visor, resolución offline, catálogo público/licencia, integración y pruebas/documentación. Generar con prepare_auth_release.py desde el commit limpio; comparar una segunda compilación y verificar inventarios/hash. Entregar la Web App de 25 archivos. El generador produce también una Function idéntica al runtime anterior, que no debe volver a desplegarse por este cambio. Mantener main y refs remotas en a55a7e4, F1, variables, Storage, Managed Identity y sincronizador sin cambios.

## Diagnóstico mínimo de 5xx autorizado — 11 diciembre 2026

El usuario autoriza ejecutar el plan Origami-plan-desbloqueo-main-20261211.md: instrumentar beta, probar, hacer push y desplegar solo la Web App con logging Filesystem temporal, verificando primero la captura. Promover main únicamente tras identificar/corregir el mecanismo de fallo y completar la aceptación sin nuevos 5xx. Esta autorización prevalece sobre los límites anteriores de no commit/push.

Se conserva el hosting Azure F1 Melbourne, URL, Function y variables, Managed Identity, Supabase, ONEDRIVE_LIBRARIES y saauxfotos/$web. No se cambia frontend, layout, animaciones, dependencias ni límites/plazos. No se crea un endpoint público para provocar errores ni se activa logging W3C de Windows en Linux.
AsyncLocalStorage separa el contexto de cada petición. X-Origami-Request-Id es generado por el servidor. Se registran fases y categorías cerradas, sin URLs privadas, query strings, cookies, tokens, UUID de usuario, GPS, nombres de fotos ni stacks. Se distinguen 5xx enviados, stream interrumpido tras 200, carga fría del catálogo y arranque. releaseId es el digest de los cuatro módulos instrumentados; el inventario externo lo vincula al commit. instanceId distingue procesos. El módulo privado beta/diagnostics.cjs entra en el paquete Web App de 26 archivos, no en su lista HTTP.
Validación local: 499 pruebas aprobadas tanto en Node22.24.0 como en Node24.4.1, sin fallos ni cancelaciones; 12 Python de empaquetado/generación aprobadas. Se corrigió únicamente la simulación PassThrough del test de deadline: mantiene una referencia al event loop mientras el temporizador de producción sigue intencionadamente unref. Ese ajuste de test no cambia el runtime ni explica los 5xx históricos.
La Web App recibió el ZIP del commit3bded4cdd01cd9f0e4780f3ed5c6cc0abb35ace1, SHA256452a5e233410c0862098a74cf7cf2c7be6459d98b45c74f927d14769cfeeb686. El despliegue e493c91d-50d9-4cdf-8c84-87a3ca49a969 terminó RuntimeSuccessful, con una instancia exitosa, a2026-12-11T03:14:13Z. Se verificó server_started a03:14:01.692Z, release9fd84419f4ecc4a19aca, antes de comenzar la ventana a03:16:29.896905Z.
El snapshot completo de logging precede a la activación Filesystem Linux temporal Information/stdout, con35MB y3días. La ventana y su cierre, métricas y restauración se documentan en el informe de ejecución y sus evidencias externas. Instrumentar no corrige por sí solo los nueve 5xx históricos. Main sigue bloqueada hasta cumplir el plan; la Function no se redeplegó.
