# Resultados de la prueba beta de autenticación

- [x] Proyecto Supabase origami-auth Free en soyroberto/Sydney, cotización de coste cero y estado ACTIVE_HEALTHY; esx y esx-alfa no modificados.
- [x] Implementación de acceso Google y Microsoft (Entra/personal mediante OAuth) con SDK oficial, PKCE, mensajes de configuración/permiso pendientes y sin bypass en el servidor real.
- [x] Autorización por UUID local: el correo roberto@rober.to no concede acceso por sí solo. La lista comienza vacía; todos los usuarios autorizados compartirán la galería.
- [x] Fotos/manifiestos bloqueados por sesión verificada y UUID autorizado. Rutas de Git, configuración privada, backend y fotos de raíz no se publican. Cookies HttpOnly, host/origin comprobados y retorno OAuth público sin permiso implícito.
- [x] Cerrar sesión cancela validaciones pendientes del navegador: regresión del servidor y guardia de respuesta tardía del cliente verificadas.
- [x] Reutilización de módulos visuales 0.9.5 sin modificarlos, ni root index.html, workflow o sincronización. Prueba DOM confirma montaje único y limpieza al revocar/cerrar sesión; no sustituye una revisión visual real en navegador.
- [x] Guía de callbacks exactos, Google Cloud, Entra, secretos exclusivamente en Supabase y URL configuration, sin Files.Read ni cambios al SSO es.ixe.au.
- [x] Suite completa JavaScript: 218/218 aprobadas; después, suite de cliente ampliada: 14/14, incluida una nueva prueba DOM (219 pruebas JavaScript distintas en total). Packaging: 2/2. Sintaxis verificada.
- [x] Servidor real iniciado en 127.0.0.1:8683. Comprobaciones HTTP: salud y todos los recursos públicos 200; fotos/manifiesto sin sesión 401; configuración privada, Git y foto de raíz 404. Solo ocho muestras locales históricas.
- [x] Usuario configuró Google en Supabase; identidad real verificada, UUID del propietario aprobado y usuario confirmó que aparecen las muestras locales.
- [ ] Completar y probar Microsoft real (Entra/personal); secretos nunca en chat ni Git. Confirmar manualmente logout, reload y relogin.

No hacer merge a main ni migrar las fotos públicas de Azure en esta fase. Las copias públicas existentes siguen públicas hasta una migración independiente aprobada.

## Adaptación local para F1 — 26 noviembre 2026

- [x] Usuario eligió Melbourne/F1 y autorizó solo cambios beta y pruebas locales, con una muestra de ocho fotos reales de Spotify para el posterior despliegue.
- [x] Modo App Service explícito, puerto/configuración por entorno, HTTPS y cookies Secure; modo local y archivos privados locales preservados.
- [x] Lector Blob por identidad administrada: solo $web, muestra de ocho rutas validadas, streaming acotado, ETag y cancelación. Sin claves, SAS, copia ni fallback público.
- [x] Autorización antes de consultar Blob, antes de entregar bytes y durante streaming; revocación, logout y reinicio comprobados offline.
- [x] Paquete de 19 archivos runtime excluye fotos, secretos, manifiestos de datos, sincronizador y Git. Instalación real npm ci --omit=dev --offline comprobada.
- [x] Pruebas enfocadas: servidor local 26, cliente 16, servidor cloud 16, lector Blob 26 y empaquetador cloud 76: 160 JavaScript distintas aprobadas, más 2 Python del empaquetador estático. Runtime local Node 24.4.1; Node 22 LTS previsto en Azure aún pendiente de prueba real.
- [ ] Verificar disponibilidad F1/Node 22, cuotas y permisos en Gomitos/Melbourne antes de crear recursos; no cambiar a B1 automáticamente.
- [ ] Presentar configuración exacta y obtener aprobación separada para crear Web App/plan F1, identidad y rol Reader en $web, y desplegar.
- [ ] Añadir callback cloud exacto y verificar acceso a las ocho fotos reales con Google y después Microsoft.
- [ ] Después del funcionamiento y aprobación independiente, cerrar Static Website y verificar las URLs antiguas. Terraform queda para después de la prueba funcional, como pidió el usuario.

No se ha realizado commit/push, despliegue, cambio de permisos Azure ni cierre del sitio público. Guía: docs/azure-auth-beta.md.

## Catálogo completo — alcance aprobado 28 noviembre 2026

- [x] Web App origami-auth-beta y plan Linux F1 Melbourne creados; runtime real Node22.23.5, npm start y HTTPS. Identidad asignada al sistema con Reader solo en $web. Google cloud y ocho fotos reales mediante Managed Identity comprobados; logout bloquea las fotos y reingreso funciona. Callback cloud y localhost confirmados. Esto reemplaza los estados pendientes de aprovisionamiento de la fase anterior, no implica Git/main ni cierre público.
- [x] La Web App entrega los manifiestos completos de las cuatro bibliotecas autorizadas, no solo ocho rutas: cantidades reales comprobadas el 30 noviembre. Valida/deduplica el manifiesto y mantiene entrega de fotos restringida a su allowlist, identidad administrada, autenticación antes de Blob, streaming acotado y ausencia de fallback público. No se descargaron individualmente todas las fotos.
- [ ] Spotify, Instagram, Bing y MX2026 quedan seleccionables y separadas, con IDs configurables. La selección se conserva al iniciar Google y al recargar, sin modificar layout/animación ni el sincronizador. El modo local mantiene sus ocho muestras aisladas.
- [x] Paquete limpio actualizado desplegado el 30 noviembre en la Web App beta mediante Cloud Shell, OneDeploy 42b234ee-643d-420d-81b7-0ef017dd312a, sin errores/avisos. Endpoint cliente confirma catalog full y las cuatro bibliotecas. F1 y Basic preservados; sin commit/push/main, cambio de Storage Static Website ni reinicio del servidor local del usuario.
- [ ] Completar comprobación visual de las otras bibliotecas y cambio/recarga en el cloud desplegado; Microsoft diferido expresamente. El cierre público permanece pendiente hasta funcionamiento completo y aprobación independiente; no borrar $web.

### Preparación local completada — 28 noviembre 2026

- [x] Código del catálogo completo y selección separada de las cuatro bibliotecas, pruebas de callback/recarga y rechazo de URLs inválidas. Conserva módulos visuales sin cambios, modo local y seguridad de streams. 168 pruebas enfocadas, 347 JavaScript completas y dos Python pasadas.
- [x] ZIP nuevo limpio preparado: `/Users/xfolders/st/.work/origami-auth-f1-catalogo-20261128.zip`, 19 archivos / 334726 bytes. Piloto conservado íntegro. Guía Cloud Shell de actualización lista, sin repetir settings, permisos ni callbacks.

### Comprobación cloud — 30 noviembre 2026

Cloud ya usa el paquete nuevo. Google del propietario se revalidó automáticamente y se vieron fotos reales de Spotify y el selector con cuatro opciones. Los manifiestos autorizados devuelven Spotify 17302 rutas, Instagram 454, Bing 275 y MX2026 48, todas distintas y separadas por prefijo. No se certifica aquí la totalidad del origen OneDrive, solo el catálogo publicado. Los cuatro manifiestos anónimos responden 401/no-store.

La pestaña beta fue cerrada por el usuario antes de completar la comprobación CSS y selección visual de las otras bibliotecas; no se repitieron acciones ni se declara esa prueba completa. Quedan revisión visual de Instagram/Bing/MX2026 y selección/recarga/logout con esta versión. Microsoft, cuenta real no autorizada, reinicio controlado cloud y cierre público no se declaran probados ni completados.

## Unificación y preparación de producción — 3 diciembre 2026

- [x] Usuario autorizó unificar listas, comprobación final y versión reproducible Git antes de producción. Dominio fx.rober.to; sitio público cerrar solo después de que todo funcione.
- [x] Índice Function photos/onedrive/libraries.json exclusivamente desde ONEDRIVE_LIBRARIES; escritura segura especializada antes del motor, sin cambiar fotos/HEIC/horarios. Backend: 844 pruebas y3 subtests pasados.
- [x] Web App usa índice por Managed Identity, límite4096, max20 IDs de48char, caché60s, sin ORIGAMI_LIBRARIES/defaults. Sesión/UUID y membresía de manifiesto conservadas, también ante retirada durante lectura.
- [x] Selector se actualiza desde sesión sin remonta de player/layout. Vacío/retirada oculta fotos y deja elegir otra sin mezcla.
- [x] Pruebas completas iniciales: 357 JavaScript y2 Python de empaquetado estático; localhost efímero de tests, servidor local del usuario intocado.
- [x] Revisión real previa a migración: sesión Google recuperada y fotos reales San Miguel/Instagram/Bing/MX2026; recarga MX2026 conserva selección y recupera fotos. No sustituye revisión después de desplegar índice.
- [ ] Commit reproducible y dos paquetes con checksums.
- [ ] Cloud Shell: Function primero, índice real, Web App después; retirar ORIGAMI_LIBRARIES únicamente al verificar.
- [ ] Verificación final de versión unificada, logout/reingreso y cuenta real no autorizada (offline sí cubre UUID no permitido).
- [ ] fx.rober.to: cotizar/aprobar coste; F1 no custom domains y Basic mínimo TLS directo. DNS/certificado/callback/origen antes de cierre.
- [ ] Cerrar Static Website sin borrar $web; verificar también Blob anónimo/URLs antiguas y continuidad sincronización.
