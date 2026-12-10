# Metadatos y visor por foto — beta, actualizado el 10 diciembre 2026

## Estado y alcance

Se implementó el diseño aprobado: un JSON independiente por foto en `saauxfotos/$web/photos/onedrive/<biblioteca>/metadata/<hash>.<ext>.json`. La imagen, biblioteca y su versión se enlazan mediante `photoPath` y el nombre derivado; no cambia el algoritmo de nombres ni los contratos de `gallery.json` y `libraries.json`.

El usuario desplegó los paquetes del commit local `3dd0e44` el 7 de diciembre. Los logs confirmaron 14 sidecars escritos en Instagram sin errores de metadatos. Una respuesta autenticada de la API confirmó la lectura de un registro válido con fecha/GPS null. También entregó las propiedades Static Website disabled, `$web` sin acceso público y allowBlobPublicAccess false. Las respuestas GET anónimas de todos los orígenes y del dominio personalizado no se han entregado.

El visor completo y la resolución de lugares se implementaron localmente en beta el 10 de diciembre. El usuario autorizó su commit local y los paquetes reproducibles ese día. El commit exacto y los hashes se registrarán en el release.json generado fuera del repositorio. Estos cambios todavía no están en Azure. No modifican el sincronizador, los permisos, las variables ni los módulos de composición y animación existentes.

## Escritura y recuperación

`photo_metadata.py` extrae DateTimeOriginal, OffsetTimeOriginal, SubSecTimeOriginal y GPS del original, antes de la conversión HEIC. Conserva precisión date/minute/second y hasta nueve dígitos de fracción sin redondear; la zona desconocida es null. Graph aporta fallback para `photo.takenDateTime` y `location`, no fechas de subida/modificación. No hay geocodificación, XMP completo ni inferencias a partir del nombre del álbum.

`metadata_storage.py` es un adaptador especializado al mismo `$web`, validado a 4 KiB, con schema exacto, lease primario y create-only/ETag. Un resultado equivalente no reemplaza extractedAt ni modifica ETag. No amplía safe_path/upload/delete genéricos, no crea contenedores y no usa `onedrive-state` para servir información al navegador.

El motor reanudable conserva su scan/copy/publicación y sus límites. Al copiar una nueva imagen aprovecha sus bytes originales; al reconciliar una copia existente sin JSON, primero puede leer únicamente las facetas Graph con doble comprobación de versión y pertenencia. Si Graph contiene fecha y GPS válidos, no vuelve a descargar el archivo completo. Si falta alguno, lee el original para extraer EXIF; **no convierte ni vuelve a subir esa imagen ya copiada**. El primer recorrido de recuperación puede consumir lecturas y transferencia OneDrive; no se promete coste cero ni que todo el catálogo termine en una ejecución.

El cursor de copia y las continuaciones existentes limitan y reanudan el trabajo. Si el proceso terminó una foto antes de activarse la bandera, sus metadatos se recogerán en la siguiente reconciliación completa; no se reinician checkpoints ni se fuerza una invocación. Un error de metadatos no convierte datos en null ni impide publicar una imagen válida: se informa por contadores y se reintenta en una reconciliación posterior. Pérdida de lease y límites/retry budget siguen siendo fallos/deferidos del motor, no se ignoran.

## Contrato de lectura

```text
GET /api/photos/<biblioteca>/<hash>.<ext>/metadata
```

La ruta es cloud exclusivamente. AuthFirst valida sesión/UUID antes de consultar existencia y rutas. La biblioteca debe seguir habilitada y la foto debe pertenecer al manifiesto; se revalidan identidad, índice y membresía antes de responder. Se mantienen las cachés existentes de índice/manifiesto, TTL de 60 s: no se promete revocación instantánea de un cambio remoto durante una caché aún válida.

- JSON Blob ausente exacto: `200 {"status":"pending","data":null}`.
- Registro válido, incluso con fecha/GPS null: `200 {"status":"ready","data":<registro>}`.
- Sin sesión/UUID no permitido: 401/403, sin datos de existencia.
- Biblioteca/foto no habilitada o fuera del manifiesto: 404.
- JSON corrupto, contenedor ausente o almacenamiento fallido: 503 saneado, sin servir un registro antiguo ni confundir error con ausencia.

Límite de 4096 bytes, plazo de 5 s, 12 slots compartidos con lectura de fotos; caché por biblioteca LRU de 64 entradas, TTL positivo de 30 s y negativo de 5 s. Todas las respuestas son no-store. JSON estricto rechaza duplicados, UTF-8 inválido, claves de prototipo, calendarios incorrectos y asociación con otra imagen. El código del validador no es un asset público. El navegador no recibe URLs Blob/SAS/OneDrive.

El contrato formal está en `docs/photo-metadata.schema.json`. Hay fixtures sintéticos compartidos por las pruebas Python y Node. Los validadores runtime además comprueban calendario, tamaño serializado y coincidencia con la foto solicitada; un schema estructural por sí solo no demuestra autorización.

## Activación o futuros despliegues, solo por Cloud Shell guiado

Se añade **una bandera de funcionalidad**, no otra configuración de bibliotecas:

```text
ONEDRIVE_METADATA_ENABLED=false
```

Ausente equivale a false. ONEDRIVE_SYNC_ENABLED=false sigue significando cero trabajo/escrituras de sincronización, incluso si la bandera de metadatos fuese true. Desplegar el código sin activar la bandera no publica fechas/GPS.

La bandera no comprueba ni cambia automáticamente las propiedades del servicio Azure: su habilitación requiere una verificación operativa previa. No añadir permisos para leer propiedades de la cuenta ni roles sobre `onedrive-state` a la Web App.

Orden de preparación y activación:

1. Completar el cierre de Static Website mediante el procedimiento Cloud Shell previamente acordado, conservando `$web`, fotos, permisos y destino de sincronización.
2. Verificar Static Website disabled, denegación anónima en orígenes relevantes, fotos autenticadas y funcionamiento natural de la Function. Repetir la verificación al cambiar el acceso público o el dominio.
3. Revisar/guardar en Git los cambios de beta y generar paquetes reproducibles. Inventarios actuales: 16 archivos Function y 25 Web App; el catálogo GeoNames público está incluido, pero no JSON de fotos, settings locales, credenciales o fixtures. El visor y los lugares solo requieren actualizar la Web App; no requieren volver a desplegar la Function ni cambiar su bandera actual.
4. En un entorno que aún no tenga extracción de metadatos, desplegar inicialmente con ONEDRIVE_METADATA_ENABLED=false y comprobar arranque/autorización. Tras verificar privacidad, activar la bandera en la Function mediante Cloud Shell guiado. Una actualización solo del visor conserva la bandera existente. No cambiar ONEDRIVE_LIBRARIES ni los timers.
5. Dejar que los timers normales recuperen metadatos incrementalmente; comprobar contadores metadata_written/metadata_errors sin registrar coordenadas, fechas ni EXIF completos.
6. Probar una foto propia autenticada y comparar fecha/GPS contra su original. Esta prueba real es pendiente y no queda certificada por fixtures offline.

No activar la bandera mientras el sitio esté público. Si después se volviera a habilitar Static Website, los sidecars existentes podrían quedar públicos: no es una opción de rollback inocua. Desactivar ONEDRIVE_METADATA_ENABLED detiene escrituras futuras, pero no borra archivos ya publicados. Mantener el sitio privado; no hay limpieza automática de metadatos huérfanos.

## Visor interactivo implementado en beta

`photo-viewer.js` y su CSS abren la foto cargada exacta del tile Single/Duo mediante clic, toque o Enter/Espacio. El visor usa `object-fit: contain`, con fecha y ubicación disponibles abajo a la derecha. Se cierra con botón, Escape o el fondo. Conserva el foco, cancela peticiones pendientes y descarta respuestas antiguas. El mosaico sigue funcionando sin cambiar sus módulos ni sus tiempos.

`auth-client.js` crea el visor después de autorizar y montar la galería. Lo destruye antes de bloquearla por logout o pérdida de permiso. Un 401/403 de metadatos o lugares limpia el visor y solicita revalidación. Al abandonar la página también se elimina la imagen y sus metadatos.

Solo consulta metadatos para la foto abierta. Los campos null se omiten; pending muestra un aviso breve. No se usa extractedAt como fecha de captura. La hora conserva su precisión y offset explícito; una zona desconocida no se convierte a la del navegador. Las muestras locales fN pueden abrirse, pero nunca consultan las rutas cloud de metadatos o lugares.

## Resolución privada de lugares

```text
GET /api/photos/<biblioteca>/<hash>.<ext>/place
```

Comparte la autorización, validación del sidecar, pertenencia al manifiesto, plazo y slots de la ruta metadata. Solo usa el GPS del sidecar de esa foto; ignora coordenadas en query strings. Revalida sesión/UUID y bibliotecas antes de entregar el resultado. No escribe en Blob ni cambia el contrato v1: `data.place` de metadata sigue siendo null.

Las respuestas son `pending` si falta el sidecar, `no-location` si no tiene GPS, `unavailable` si no hay localidad dentro del radio, y `ready` con el lugar aproximado. Errores del catálogo o del resolvedor producen un 503 saneado. Se mantiene el plazo de 5 segundos también después de trabajo síncrono que pueda retrasar el timer.

`place-resolver.cjs` carga bajo demanda el catálogo fijo `beta/data/geonames-cities500.json.gz`. Usa un índice esférico y una LRU de 256 coordenadas exactas. El catálogo contiene 237763 localidades y ocupa 4356256 bytes comprimidos. Devuelve la localidad más cercana hasta 100 km, con etiqueta «Cerca de localidad, región, país». No determina una dirección ni los límites administrativos que contienen la foto. Países se presentan en español; localidad y región conservan los nombres del catálogo.

GeoNames publica las fuentes bajo CC BY 4.0. El paquete incluye atribución y procedencia en `beta/data/GEONAMES-LICENSE.txt`, y la interfaz muestra un enlace cuando entrega un nombre. No hay peticiones a proveedores ni envío externo de GPS. La carga consume CPU y memoria del App Service existente, sin un servicio nuevo de geocodificación.

El catálogo y el resolvedor no se sirven como assets públicos. `.github/scripts/prepare_places.py` genera el gzip determinista a partir de los archivos públicos ya descargados, conserva sus SHA-256 y no realiza operaciones de red. No existe una actualización automática del catálogo.

## Pruebas locales

Usar el entorno Python ya existente o uno del proyecto con requirements fijados y pytest; no se requieren CLI Azure ni credenciales reales. Las fixtures Python prohíben conexiones externas; Node usa dobles y listeners loopback efímeros.

```bash
PYTHONDONTWRITEBYTECODE=1 PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 \
  /ruta/al/venv/bin/python -m pytest backend/onedrive-publisher/tests -p no:cacheprovider -q
npm test
PYTHONDONTWRITEBYTECODE=1 npm run test:package
```

Las pruebas cubren EXIF/Graph/HEIC original, precisión/zona, GPS cero y límites, JSON corrupto, lease/ETag, flags, recuperación sin conversión/subida, cursor reanudable, autorización/revocación/logout/cancelación/cachés, contrato compartido y empaquetado sin datos privados. No sustituyen la validación Azure Python 3.12 / Node 22 ni una prueba real autenticada.

### Resultado del 10 diciembre 2026

Pasaron 480 pruebas Node, incluidas 35 del visor y 23 del resolvedor. Pasaron 1110 pruebas del sincronizador Python y 3 subtests. Pasaron 12 unittest de empaquetado/generador; los dos warnings MSAL son preexistentes. Se usó Node 24.4.1 y Python 3.11 localmente; el despliegue objetivo conserva Node 22/Python 3.12.

Se probó el catálogo real por el endpoint autenticado de fixtures y desde el staging. Melbourne resolvió en unos 814 ms durante la primera carga local; San Miguel de Allende devolvió Guanajuato/México y (0,0) no encontró localidad. El tiempo inicial no predice la latencia del App Service F1. La regeneración del gzip produjo los mismos bytes.

La prueba visual usa geometría y fechas/GPS inventados en un servidor separado, solo loopback. Se observó la imagen horizontal y vertical completas, el cierre por Escape y botón, fecha sin ubicación y nombre aproximado con atribución. También se revisó un viewport de 390×700. Esta prueba no inicia OAuth ni certifica metadatos de fotos personales. El beta normal está preparado en http://localhost:8683 y conserva sus ocho muestras y autenticación; las rutas de metadatos/lugares continúan siendo cloud-only.
