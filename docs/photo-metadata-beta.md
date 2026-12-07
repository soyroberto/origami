# Metadatos por foto — beta local, 7 diciembre 2026

## Estado y alcance

Se implementó el diseño aprobado: un JSON independiente por foto en `saauxfotos/$web/photos/onedrive/<biblioteca>/metadata/<hash>.<ext>.json`. La imagen, biblioteca y su versión se enlazan mediante `photoPath` y el nombre derivado; no cambia el algoritmo de nombres ni los contratos de `gallery.json` y `libraries.json`.

Esta implementación pertenece a la rama beta y se distribuye como un commit con paquetes reproducibles de Function y Web App; **todavía no está desplegada ni activada en Azure**. Main, Git remoto, configuración Azure, roles, Supabase y la sincronización actualmente desplegada permanecen sin cambios. No se cerró Static Website ni se procesaron fotos personales. No se ha implementado aún la pantalla de foto completa ni la etiqueta inferior derecha: esta fase prepara el almacenamiento y la API que utilizará esa interfaz.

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

## Activación posterior, solo por Cloud Shell guiado

Se añade **una bandera de funcionalidad**, no otra configuración de bibliotecas:

```text
ONEDRIVE_METADATA_ENABLED=false
```

Ausente equivale a false. ONEDRIVE_SYNC_ENABLED=false sigue significando cero trabajo/escrituras de sincronización, incluso si la bandera de metadatos fuese true. Desplegar el código sin activar la bandera no publica fechas/GPS.

La bandera no comprueba ni cambia automáticamente las propiedades del servicio Azure: su habilitación requiere una verificación operativa previa. No añadir permisos para leer propiedades de la cuenta ni roles sobre `onedrive-state` a la Web App.

Orden de preparación y activación:

1. Completar el cierre de Static Website mediante el procedimiento Cloud Shell previamente acordado, conservando `$web`, fotos, permisos y destino de sincronización.
2. Verificar Static Website disabled, denegación anónima en orígenes relevantes, fotos autenticadas y funcionamiento natural de la Function. Esto todavía no se ha verificado en esta fase.
3. Revisar/guardar en Git los cambios de beta y generar paquetes reproducibles. Inventarios explícitos: 16 archivos Function y 20 Web App; no incluyen JSON de fotos, settings locales, credenciales o fixtures.
4. Desplegar con ONEDRIVE_METADATA_ENABLED=false y comprobar arranque/autorización. Después de la verificación de privacidad, activar la bandera en la Function mediante Cloud Shell guiado. No cambiar ONEDRIVE_LIBRARIES ni los timers.
5. Dejar que los timers normales recuperen metadatos incrementalmente; comprobar contadores metadata_written/metadata_errors sin registrar coordenadas, fechas ni EXIF completos.
6. Probar una foto propia autenticada y comparar fecha/GPS contra su original. Esta prueba real es pendiente y no queda certificada por fixtures offline.

No activar la bandera mientras el sitio esté público. Si después se volviera a habilitar Static Website, los sidecars existentes podrían quedar públicos: no es una opción de rollback inocua. Desactivar ONEDRIVE_METADATA_ENABLED detiene escrituras futuras, pero no borra archivos ya publicados. Mantener el sitio privado; no hay limpieza automática de metadatos huérfanos.

## Cambios de interfaz posteriores

La foto completa y la presentación de fecha/lugar se implementarán sobre esta API. Una foto sin JSON o sin datos sigue pudiendo mostrarse completa. El diseño de la etiqueta no debe usar extractedAt como fecha de captura ni convertir una hora de zona desconocida a la zona del navegador. El nombre de localidad/país y las correcciones manuales del futuro administrador necesitan decisiones adicionales; place es null en este primer contrato.

## Pruebas locales

Usar el entorno Python ya existente o uno del proyecto con requirements fijados y pytest; no se requieren CLI Azure ni credenciales reales. Las fixtures Python prohíben conexiones externas; Node usa dobles y listeners loopback efímeros.

```bash
PYTHONDONTWRITEBYTECODE=1 PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 \
  /ruta/al/venv/bin/python -m pytest backend/onedrive-publisher/tests -p no:cacheprovider -q
npm test
PYTHONDONTWRITEBYTECODE=1 npm run test:package
```

Las pruebas cubren EXIF/Graph/HEIC original, precisión/zona, GPS cero y límites, JSON corrupto, lease/ETag, flags, recuperación sin conversión/subida, cursor reanudable, autorización/revocación/logout/cancelación/cachés, contrato compartido y empaquetado sin datos privados. No sustituyen la validación Azure Python 3.12 / Node 22 ni una prueba real autenticada.
