# Origami 0.9

Galería animada de fotos de OneDrive, basada en la implementación web de Shifting Tiles. Google mediante Supabase Auth identifica al usuario; el servidor autoriza su UUID y entrega fotos privadas desde Azure Blob mediante Managed Identity. El sincronizador conserva las bibliotecas separadas y convierte HEIC/HEIF a JPEG sin modificar los originales OneDrive.

## Producción temporal

URL canónica elegida por el propietario el 4 diciembre 2026:

https://origami-auth-beta-e9fhc8c5fkgjg4fg.australiasoutheast-01.azurewebsites.net

Se reutilizan App Service Linux F1 en Melbourne y los recursos actuales. El nombre Azure `origami-auth-beta` y la carpeta `beta/` son históricos: no hace falta renombrarlos ni crear recursos para promover el código. `npm start` ejecuta el servidor autenticado. El `index.html` de la raíz queda como frontend legado; no es la entrada servida por la Web App ni debe publicarse de nuevo como sitio estático.

`main` contiene la versión promovida y `beta` sigue como rama de desarrollo. El workflow de Storage se retira del despliegue automático y queda como aviso sin credenciales ni escrituras. Los despliegues Azure se hacen con paquetes reproducibles y Cloud Shell guiado. Hacer push a main no despliega la Function, no cambia settings ni cierra por sí solo el sitio público anterior.

El cierre de Storage Static Website requiere su paso operativo y verificación posterior, conservando `$web`, las fotos y la sincronización. No considerar las fotos privadas globalmente mientras el endpoint antiguo o algún proxy siga entregándolas sin sesión. `fx.rober.to` queda para después de elegir y aprobar el alojamiento; no se cambia el plan F1 ni DNS en esta promoción. Microsoft, administrador y Terraform siguen pendientes.

## Bibliotecas y autenticación

Editar únicamente `ONEDRIVE_LIBRARIES` en `func-shiftingtiles-beta-onedrive`. La Function genera `photos/onedrive/libraries.json` en su siguiente ejecución habilitada; la Web App lo lee por Managed Identity y actualiza el menú. `ORIGAMI_LIBRARIES` ya fue retirada. No editar el índice a mano ni duplicar listas.

Solo los UUID incluidos en `ORIGAMI_AUTHORIZED_UUIDS` pueden obtener manifiestos y fotos desde la Web App. Se conserva la configuración Google del proyecto Supabase `origami-auth`; no se añaden permisos OneDrive al login ni credenciales Storage al navegador. Consulta [arquitectura y operación Azure](docs/azure-auth-beta.md) y [configuración de producción](docs/configuracion-origami.md).

## Galería y versión visual

La versión visual tiene una única definición en `version.js`: **0.9.5**, etiqueta histórica `v0.9.5`. Promover autenticación a main no cambia esa etiqueta ni las animaciones. Los releases del servidor se identifican por commit y SHA256 en `release.json`, no reutilizando una etiqueta antigua.

El estilo predeterminado **Mosaico** comienza con ocho fotos y divide o compacta algunos bloques para mostrar entre cuatro y seis fotos por fila cuando el espacio y álbum lo permiten. Conserva Single/Duo, alineaciones modulares y la opción A aprobada: una foto por casilla, sin relleno desenfocado y con `cover`, que puede recortar bordes sin deformar. No se añaden sombras, enlaces ni texto permanente a sus fotos. Consulta [reproducción de álbumes](docs/album-playback.md).

El selector ofrece doce estilos. Además de los anteriores, incorpora **Móvil** (Photo Mobile), **Muro** (Photo Wall), **Estampas** (Vintage Prints) y **Teselas** (Shifting Tiles). Teselas es independiente del Mosaico histórico. Paneles deslizantes se rehace con movimiento físico de las fotografías y recomposición coordinada de paneles asimétricos.

La elección se recuerda por navegador; no cambia biblioteca ni autenticación. Los once estilos opcionales admiten una foto, respetan movimiento reducido y conservan el visor de foto entera con metadatos. Las opciones con `contain` muestran la fotografía completa; las de `cover` pueden recortar bordes. Son implementaciones web originales inspiradas en macOS, sin código ni fotografías de Apple. Consulta [estilos, carga y pruebas](docs/gallery-styles.md).

## Página informativa por URL directa

https://origami-auth-beta-e9fhc8c5fkgjg4fg.australiasoutheast-01.azurewebsites.net/acercade

El artículo completo explica plataformas, Google/Supabase, las tres identidades Microsoft, bibliotecas, sincronización, Storage privado, HEIC, metadatos, lugares, ocho estilos y operación. Incluye las diez ilustraciones del blog como copias WebP a resolución original. No hay enlaces a esta ruta desde la galería o el login; HTML y HTTP declaran `noindex, nofollow, noarchive`. Conocer la URL permite abrir la documentación pública, sin conceder acceso a fotografías.

El Markdown fuente está en `beta/about/acercade.md`; `npm run about:build` regenera el HTML estático y `npm run about:check` comprueba su reproducibilidad. El renderizador es solo de desarrollo y no se instala como dependencia runtime. La Web App incorpora 54 archivos literales; la página, CSS y diez imágenes están permitidos individualmente. No se entrega el Markdown por HTTP ni se añade un servidor genérico de archivos. La página no ejecuta scripts de Auth, fotos, analíticas o reproducción.

## Desarrollo y paquetes

Con Node22/24 y Python3.11 o posterior:

```bash
npm ci
npm test
npm run test:package
npm run beta
```

`npm run beta` conserva el servidor de desarrollo local y sus muestras. La configuración cloud solo se usa mediante `ORIGAMI_MODE=app-service` y sus settings Azure. No añadir secretos, listas privadas de usuarios ni fotos a Git.

Desde un commit limpio, los paquetes reproducibles se generan fuera del repositorio:

```bash
python3 .github/scripts/prepare_auth_release.py --output /ruta/absoluta/nueva/fuera-del-repo
```

Se producen ZIPs separados para Function y Web App, con archivos literales, dependencias fijadas y hashes SHA256. No se incluyen datos, settings privados, tests, Git o node_modules. El script no despliega ni cambia Git. Conservar los paquetes anteriores para rollback; nunca borrar fotos o checkpoints para volver de versión.

## Historial y créditos

Repositorio: https://github.com/soyroberto/origami. Las ramas `legacy/*` conservan el historial y los autores del proyecto original. No se modifica el repositorio legado https://github.com/soyroberto/shiftingtiles.

Implementación original: https://hermanbanken.github.io/shiftingtiles/. El protector Shifting Tiles de macOS es la inspiración visual; Origami no está afiliado con Apple. Se conservan las atribuciones de terceros y no se asigna una licencia nueva.
