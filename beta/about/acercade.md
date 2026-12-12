# **Origami: una galería privada con Azure, OneDrive, Google y Supabase**

*La arquitectura detrás de los ocho estilos de galería: identidad federada, sincronización reanudable, fotos HEIC, metadatos y lugares sin enviar el GPS a un servicio de geocodificación.*

**Por Roberto · 12 de diciembre de 2026**

Origami convierte mis bibliotecas de OneDrive en una galería animada que solo pueden abrir las personas autorizadas. Los originales permanecen en OneDrive. Azure guarda las copias que necesita la aplicación, mientras Google y Supabase resuelven el acceso de los visitantes.

La idea empezó con algo visual: llevar al navegador una experiencia inspirada en Shifting Tiles, el protector de pantalla de macOS. Después aparecieron las preguntas que convierten una galería en un producto: ¿cómo incorporar miles de imágenes?, ¿cómo mantener separados los álbumes?, ¿cómo proteger las URLs de las fotos?, ¿de dónde obtener su fecha y ubicación?

La versión descrita aquí ya funciona en producción temporal en Azure. Google, el catálogo de bibliotecas, los ocho estilos de galería, el visor completo y la resolución de lugares están activos. El acceso de visitantes mediante Microsoft/Entra ID está preparado en el código, pero todavía no está activado ni validado. Esa diferencia importa: Microsoft Graph sí se utiliza hoy para sincronizar OneDrive, y las identidades administradas de Azure también forman parte de la instalación.

[[01-origami-portada.png]]

*Figura 1. Origami reúne una galería animada, acceso autorizado y bibliotecas de OneDrive. Las escenas de las ilustraciones son ejemplos visuales, no fotografías privadas ni capturas de la aplicación.*

## **Las plataformas y la responsabilidad de cada una**

Origami tiene dos aplicaciones principales: un servidor web que entrega la galería y un publicador que sincroniza imágenes. No comparten el mismo trabajo ni necesitan los mismos permisos.

*Una plataforma como servicio, o PaaS, permite desplegar una aplicación sin administrar directamente el sistema operativo que la hospeda.* App Service y Azure Functions cubren esa parte de la solución. [2] [15]

| Elemento | Responsabilidad en Origami | Estado actual |
|---|---|---|
| Navegador | Mostrar el estilo elegido, iniciar el acceso y abrir el visor | Activo |
| HTML, JavaScript, jQuery y LESS | Interfaz, composición y animaciones | Activo; conserva componentes del proyecto original |
| Azure App Service Linux | Ejecutar el servidor Node.js y la API privada | Activo, plan F1 en Australia Southeast, Melbourne |
| Supabase Auth | Integrar proveedores y administrar usuarios y sesiones de identidad | Activo, proyecto dedicado en Sydney |
| Google Identity | Identificar al visitante con su cuenta Google | Activo y probado con una sesión real |
| Microsoft Entra ID / cuentas Microsoft | Proveedor adicional para el acceso del visitante | Preparado, pendiente de activación y aceptación |
| Azure Functions | Ejecutar el publicador de fotografías en Python | Activo, runtime Python 3.12 |
| Microsoft Graph y MSAL | Leer OneDrive mediante la conexión delegada del propietario | Activo; independiente del login de visitantes |
| OneDrive | Conservar las carpetas y los originales | Fuente de fotografías |
| Azure Blob Storage | Guardar copias, manifiestos, sidecars y estado privado | Activo, cuenta `saauxfotos` |
| Managed Identity y Azure RBAC | Autorizar a las aplicaciones Azure frente a Storage | Activo |
| GeoNames | Aportar el catálogo local de localidades | Activo, integrado en el servidor |
| GitHub y Azure Cloud Shell | Versionar, empaquetar y desplegar código | Activo; despliegue controlado |
| Azure Monitor y Application Insights | Observar métricas y ejecuciones | Activos en la operación; captura detallada web temporal durante diagnóstico |
| Manus | Apoyar el desarrollo, la documentación y las ilustraciones | Herramienta de trabajo; no participa en la reproducción de fotos |

El repositorio es [https://github.com/soyroberto/origami](https://github.com/soyroberto/origami). La funcionalidad de galería descrita corresponde al código promovido a `main` en el commit `1588078c4cdd62bb3a82dc9f6a12b3bf646e7644`. [1]

[[02-origami-arquitectura.png]]

*Figura 2. La entrega de fotos, la sincronización y la autenticación son flujos separados. Supabase aparece en dos paneles para explicar sus relaciones; representa el mismo servicio de identidad.*

### **Dos recorridos principales**

El recorrido del visitante es: navegador → acceso con Google/Supabase → validación y autorización en Origami → lectura privada de Blob → foto en pantalla.

El recorrido del contenido es: carpeta de OneDrive → Microsoft Graph → Azure Function → copia y metadatos en Blob → actualización del manifiesto → nuevas fotos disponibles en la galería.

Supabase no recibe las fotografías para almacenarlas. Tampoco se utiliza Supabase Storage, Realtime o Edge Functions en este recorrido. Su proyecto incluye PostgreSQL como parte de la plataforma y Auth conserva sus registros de identidad, pero Origami no tiene una tabla propia de fotografías o coordenadas en esa base de datos.

Los datos del catálogo fotográfico viven en Blob. Las cachés del servidor viven en memoria. La aplicación no utiliza Redis, una base de datos vectorial ni un modelo de IA para identificar lugares.

## **El servidor que permite que la galería sea privada**

La Web App ejecuta `node beta/server.cjs` mediante `npm start`. El runtime de Azure es Node.js 22 LTS. Aunque el recurso conserva el nombre histórico `origami-auth-beta` y el código del servidor está en `beta/`, esa es la aplicación que sirve la producción temporal. [1]

El servidor usa el módulo HTTP nativo de Node.js. No hay Express, Next.js o React en esta implementación. Sirve una lista explícita de HTML, JavaScript y estilos, y mantiene separados los módulos internos que nunca deben convertirse en archivos descargables.

El HTML de acceso puede ser público: permite presentar los botones de inicio de sesión. Las imágenes, los manifiestos fotográficos y las rutas de metadatos requieren autorización del servidor. Ocultar una galería con JavaScript no protegería sus URLs; por eso la comprobación también existe en cada petición privada.

Entre los módulos principales están:

| Módulo | Trabajo |
|---|---|
| `auth-client.js` | Coordinar OAuth, renovar la sesión de Origami y bloquear o montar la galería |
| `server.cjs` | Validar sesiones, aplicar autorización y atender las rutas HTTP |
| `cloud-config.cjs` | Validar el origen, el modo Azure y la lista de UUID autorizados |
| `blob-source.cjs` | Leer y validar índices, manifiestos, fotos y metadatos mediante Storage |
| `origami-gallery.js`, `photo-effects.js` y `effects/` | Pliegues Origami y seis estilos opcionales con un motor de reproducción compartido |
| `photo-viewer.js` | Abrir la fotografía seleccionada y mostrar sus datos disponibles |
| `place-resolver.cjs` | Resolver la localidad aproximada dentro del servidor |
| `diagnostics.cjs` | Correlacionar peticiones y registrar fallos con campos controlados |
| `album-queue.js`, `gallery-layout.js`, `gallery-player.js` y `shiftingtiles.js` | Selección, composición y reproducción del mosaico |

La separación facilita actualizar el visor sin tocar la Function. También permite corregir un lector de metadatos sin cambiar el layout, los timers o las bibliotecas.

## **Google y Supabase: iniciar sesión no concede permiso para ver fotos**

*La autenticación comprueba quién es una persona. La autorización decide qué puede hacer después.* En Origami son dos comprobaciones diferentes.

Google identifica al visitante. Supabase integra ese proveedor y entrega una sesión asociada a un usuario de su proyecto. Origami recibe esa identidad validada y decide si su UUID está permitido.

*OpenID Connect añade identidad a OAuth 2.0. PKCE vincula el inicio del flujo de autorización con el canje del código mediante un verificador.* El cliente de Origami configura Supabase con `flowType: 'pkce'`, persistencia de sesión y renovación automática. [3] [4]

[[03-origami-google-sso.png]]

*Figura 3. Google verifica la identidad, Supabase administra la sesión y Origami aplica su propia lista de autorización.*

### **Los pasos del acceso real**

1. El visitante elige Google en la página de acceso.
2. El SDK de Supabase inicia el flujo OAuth con PKCE.
3. Google realiza el acceso y devuelve el resultado al callback del proveedor en Supabase.
4. Supabase devuelve al navegador a `/auth/callback` de Origami; su SDK completa el flujo.
5. El cliente envía el access token de Supabase a `POST /api/session`.
6. El servidor consulta `supabase.auth.getUser(token)` para validar al usuario.
7. Origami compara su UUID con `ORIGAMI_AUTHORIZED_UUIDS`.
8. Si la identidad y el permiso son válidos, la galería puede obtener sus imágenes privadas.

El servidor no concede permiso simplemente porque el navegador le entregue un objeto de usuario o porque un JWT pueda decodificarse. Primero obtiene una respuesta válida de Supabase. Después comprueba que el sujeto y la expiración del token coincidan con esa identidad. [1] [5]

Un visitante identificado pero no autorizado ve el estado de permiso pendiente. Conocer el correo del propietario no basta. La lista cloud contiene UUID de Supabase, no direcciones de correo.

### **Los dos callbacks que suelen confundirse**

El callback que registra el cliente OAuth de Google es el endpoint del proveedor en Supabase. Su forma es `https://<proyecto>.supabase.co/auth/v1/callback`.

El callback que Supabase permite para regresar a nuestra aplicación es el de Origami. En la producción temporal actual es:

[https://origami-auth-beta-e9fhc8c5fkgjg4fg.australiasoutheast-01.azurewebsites.net/auth/callback](https://origami-auth-beta-e9fhc8c5fkgjg4fg.australiasoutheast-01.azurewebsites.net/auth/callback)

Son URLs distintas y cumplen funciones distintas. Google exige que la URI de redirección coincida exactamente con la registrada. También deben mantenerse alineados el origen de la aplicación y las URLs autorizadas por Supabase. [3] [6]

La integración utiliza los scopes básicos de identidad: `openid`, correo y perfil. No necesita acceso a Google Drive o Google Photos. Las fotos de esta aplicación vienen de OneDrive, no de la cuenta Google de quien entra.

El Client ID y el Client Secret del proveedor se configuran en Supabase. La Web App utiliza la URL del proyecto y su clave publicable; no envía una clave `service_role` al navegador. *Una clave publicable identifica el proyecto, pero no constituye un permiso para ver la galería.* La autorización sigue estando en el servidor de Origami. [7]

### **La cookie de Origami y la sesión de Supabase**

La sesión del SDK de Supabase y la sesión propia del servidor son capas diferentes. El SDK conserva y renueva su sesión en el almacenamiento del navegador. Por tanto, sería incorrecto afirmar que no hay tokens de identidad en el cliente.

Para las peticiones privadas, Node.js crea un identificador aleatorio opaco y lo entrega en una cookie con `HttpOnly`, `Secure` y `SameSite=Strict`. El access token asociado se conserva en la sesión del servidor; la cookie no contiene ese token.

El servidor limita sus sesiones en memoria a 64. Revalida la identidad tras una caché breve de 15 segundos y sigue comprobando el UUID autorizado. El cliente sincroniza su sesión con Origami cada 30 segundos. Un reinicio del proceso elimina las sesiones locales del servidor; una recarga puede reconstruirlas a partir de la sesión válida de Supabase.

Al cerrar sesión, se invalida la sesión de Origami, se cierra localmente la del SDK y se oculta la galería. Eso no significa cerrar la sesión global de Google en todas las aplicaciones del visitante.

## **Microsoft y Entra ID: tres usos que no deben mezclarse**

La palabra Microsoft aparece en varias partes del producto, pero no representa una sola integración.

El primer uso es el **futuro login del visitante**. El segundo es la **conexión del propietario con OneDrive**. El tercero es la **identidad de las aplicaciones Azure cuando acceden a Storage**.

[[04-origami-microsoft-identidades.png]]

*Figura 4. El login Microsoft de visitantes sigue pendiente. La conexión Microsoft Graph del publicador ya funciona y utiliza un registro independiente.*

### **1. Login Microsoft del visitante: preparado, no activado**

El cliente de Origami admite `provider: 'azure'` y solicita el scope `email`. Supabase documenta este proveedor social para Microsoft. El diseño contempla cuentas organizacionales de Entra ID y cuentas personales Microsoft, incluidas las antiguas cuentas Hotmail. [8] [9]

Para habilitarlo hay que configurar un registro de aplicación destinado al login de la galería. Su audiencia debe admitir los tipos de cuenta elegidos. En el diseño combinado se prevé el endpoint `common`, junto con la audiencia correspondiente; configurar solo ese endpoint no sustituye la configuración del registro.

El callback del proveedor sería el de Supabase, no una ruta de Microsoft Graph. El Client ID y el secreto irían al proveedor Azure de Supabase. También habría que revisar las claims de correo recomendadas por su guía, incluidas `email` y `xms_edov`.

`xms_edov` aporta información sobre la verificación del propietario del dominio del correo. No es una autorización para ver fotos ni una clave de usuario. Microsoft advierte que el correo es mutable y no debe usarse como criterio de autorización. Origami conserva su comprobación por UUID. [10]

Este recorrido necesita una prueba real antes de considerarse activo: acceso con la cuenta elegida, retorno correcto, UUID observado, permiso explícito y comprobación de las rutas privadas. El código preparado o el botón de Microsoft no certifican esa aceptación.

Si una dirección existe como cuenta organizacional y como cuenta personal Microsoft, son identidades distintas. Supabase puede vincular identidades según sus reglas de correo verificado; no se debe asumir que dos accesos siempre producirán el mismo UUID. [11]

### **2. Microsoft Graph: conexión activa del propietario**

El publicador utiliza MSAL, la biblioteca de autenticación de Microsoft. Su implementación es un cliente público conectado mediante Device Code, con una cuenta Microsoft personal. La autoridad del código es `consumers`. No utiliza el futuro secreto del login social de visitantes.

El permiso delegado es `Files.Read`: permite leer archivos en nombre del usuario conectado. MSAL administra también los scopes reservados de identidad y acceso sin conexión que necesita el flujo. La renovación silenciosa usa su caché privada; si la conexión requiere reautorización, el publicador no inventa otra identidad ni amplía permisos. [12]

`Files.Read` es un permiso de lectura de los archivos del usuario, no un permiso limitado por Microsoft a las carpetas del JSON. El código de Origami añade la restricción de alcance: valida la raíz configurada, la pertenencia del elemento y su versión antes y después de descargarlo.

El visitante nunca recibe los tokens Microsoft Graph del propietario. Iniciar sesión con Google o Microsoft en la galería no concede acceso a OneDrive ni conecta otro OneDrive al publicador.

### **3. Managed Identity: identidad de servicio, no del visitante**

*Una identidad administrada es una identidad de aplicación gestionada por Azure, que evita provisionar y rotar un secreto para acceder a recursos compatibles.* Está respaldada por Entra ID. Por eso Entra ya participa en la infraestructura, aunque su login social para visitantes siga pendiente. [13]

La Web App utiliza esa identidad para obtener acceso a Blob. Azure RBAC determina qué operaciones puede realizar. Su rol de lectura está limitado al contenedor de contenido, no al estado privado del publicador.

La Function también utiliza identidad administrada para sus operaciones Storage en runtime. La conexión a Microsoft Graph sigue siendo delegada: Managed Identity no reemplaza la autorización del propietario de OneDrive.

En este producto, “SSO” describe el acceso federado con cuentas existentes. No se está utilizando SAML empresarial, un tenant B2C propio ni el SSO administrativo del dashboard de Supabase.

## **Una única configuración para incorporar bibliotecas**

La lista editable está en `ONEDRIVE_LIBRARIES`, dentro de la Azure Function. La Web App no necesita una segunda copia manual.

Este es un ejemplo de configuración, no una exportación de los valores privados de producción:

```json
[
  {
    "id": "spotify",
    "path": "Musica/Spotify",
    "recursive": true,
    "enabled": true
  },
  {
    "id": "vacaciones",
    "path": "Fotos/Vacaciones",
    "recursive": true,
    "enabled": true
  }
]
```

`id` identifica la biblioteca y su prefijo en Azure. `path` es la ruta relativa a la raíz del OneDrive conectado. `recursive` decide si se recorren descendientes y `enabled` decide si la biblioteca participa.

Se admiten hasta veinte bibliotecas, con IDs únicos de uno a 48 caracteres en minúsculas, números, guion o guion bajo. No se deben reutilizar IDs para cambiar arbitrariamente de cuenta o carpeta: el estado reanudable está asociado a esa identidad de biblioteca. [14]

La Function genera `photos/onedrive/libraries.json`. El archivo contiene solo los IDs habilitados y su versión de contrato, no las rutas OneDrive ni credenciales:

```json
{
  "version": 1,
  "libraries": ["spotify", "vacaciones"]
}
```

La Web App lee ese índice y actualiza el selector. `ORIGAMI_LIBRARIES` fue retirada: el índice generado y su caché son derivados, no otras configuraciones que el propietario tenga que editar.

Guardar la variable no sincroniza archivos instantáneamente. Debe ejecutarse la Function. Que un ID aparezca en el menú tampoco significa que su carga completa haya terminado.

El índice tiene una caché de 60 segundos y el cliente revisa su sesión cada 30 segundos. En una página abierta puede haber un retraso aproximado de hasta 90 segundos desde la publicación del índice, además de la latencia. Si la biblioteca elegida desaparece, la galería se bloquea y permite seleccionar otra; no cambia silenciosamente a un álbum diferente.

## **Sincronizar sin esperar una carga completa**

El publicador es una Azure Function con dos timers nativos. `OneDrivePublisher` inicia reconciliaciones y `OneDriveContinuation` continúa el trabajo pendiente. No hay un bot de Manus ejecutando la sincronización cada hora. [14] [15]

*Una reconciliación vuelve a recorrer el origen y determina qué contenido debe conservarse o actualizarse. Un checkpoint guarda el progreso para que una ejecución posterior continúe desde un estado conocido.*

[[05-origami-sincronizacion.png]]

*Figura 5. El publicador recorre, valida y publica por lotes. Los metadatos HEIC se conservan en un JSON separado; no se incrustan de nuevo en el JPEG convertido.*

### **Los horarios y las guardias**

La programación configurada es:

```text
ONEDRIVE_SYNC_SCHEDULE=0 0 * * * *
ONEDRIVE_CONTINUATION_SCHEDULE=30 */5 * * * *
```

El timer de reconciliación corre cada hora UTC. La continuación corre cada cinco minutos, en el segundo 30. El desfase reduce la competencia entre ambos al comienzo de una hora.

Cada invocación trabaja una biblioteca disponible y el coordinador rota los turnos. La reconciliación horaria no reinicia una carga que sigue en curso. Las bibliotecas nuevas pueden incorporarse sin modificar código ni volver a desplegar.

`ONEDRIVE_SYNC_ENABLED=false` detiene ambos timers antes de iniciar trabajo de sincronización, consultas Graph o escrituras del publicador. Conserva las copias existentes. La bandera por biblioteca `enabled:false` detiene su trabajo y la excluye del índice habilitado, pero no borra sus blobs ni sus checkpoints.

### **El recorrido y la publicación**

El motor primero completa un scan durable de la biblioteca. Después verifica los candidatos y publica lotes. “Progresivo” significa que no espera a copiar toda la colección antes de ofrecer imágenes; no significa que cada archivo sea visible inmediatamente al guardar el JSON.

Para cada candidato se comprueban formato, tamaño, versión y pertenencia. El recorrido recursivo se limita a la raíz elegida; no sigue elementos remotos o compartidos ni permite escapar hacia otra carpeta.

Una lease primaria serializa las escrituras y la renovación de credenciales. *Una lease es un bloqueo temporal de Storage que permite coordinar quién puede modificar el estado.* El motor guarda intenciones y completions verificadas antes de ampliar el manifiesto visible.

Si una ejecución termina por presupuesto de tiempo, el estado queda para una continuación. Si falla una lectura o una publicación, se conserva la última galería confirmada. Un estado `deferred` puede representar trabajo pendiente normal; no equivale por sí solo a una carga fallida.

### **Los límites son parte del funcionamiento**

| Variable | Función |
|---|---|
| `ONEDRIVE_BATCH_SIZE` | Limitar candidatos por lote; el modo progresivo se acota a 64 |
| `ONEDRIVE_RUN_SECONDS` | Presupuesto de ejecución, hasta 180 segundos, con reserva para guardar estado |
| `ONEDRIVE_MAX_ITEMS` | Acotar entradas por biblioteca, hasta 100.000 |
| `ONEDRIVE_MAX_PAGES` | Acotar páginas del recorrido, hasta 500 |
| `ONEDRIVE_PROGRESSIVE_PUBLISH` | Habilitar la publicación de lotes confirmados |
| `ONEDRIVE_SKIP_INVALID` | Omitir ciertos archivos inválidos sin disfrazar fallos de autenticación o Storage |
| `ONEDRIVE_RETAIN_INITIAL` | Conservar la captura inicial definida por biblioteca |
| `ONEDRIVE_METADATA_ENABLED` | Habilitar extracción y escritura de metadatos |

El timeout del host está configurado en cuatro minutos. El publicador reserva margen antes de alcanzarlo. Los límites evitan convertir un álbum grande en una ejecución ilimitada.

### **El estado que nunca llega al navegador**

El contenedor privado `onedrive-state` contiene `publisher-state.json`, el coordinador y los checkpoints de biblioteca. También conserva la caché serializada de MSAL y los registros de trabajo.

La caché contiene material sensible. No debe publicarse en Git, adjuntarse a un artículo ni copiarse dentro de un ZIP de despliegue. La Web App no tiene acceso a ese contenedor y no existe una ruta HTTP administrativa para descargarlo.

Las copias de distintas bibliotecas no se mezclan. Dos archivos de contenido idéntico pueden tener rutas distintas: esta solución no hace deduplicación visual ni comparación de contenido entre álbumes.

## **Azure Blob Storage: conservar `$web` sin mantener un sitio público**

La cuenta `saauxfotos` conserva dos áreas con responsabilidades diferentes:

```text
saauxfotos
├── $web
│   └── photos/onedrive
│       ├── libraries.json
│       ├── spotify
│       │   ├── <hash>.jpg
│       │   ├── gallery.json
│       │   └── metadata/<hash>.jpg.json
│       └── vacaciones
│           ├── <hash>.jpg
│           ├── gallery.json
│           └── metadata/<hash>.jpg.json
└── onedrive-state
    ├── publisher-state.json
    ├── publisher-coordinator.json
    └── checkpoints y registros privados de trabajo
```

*Un manifiesto es un JSON que enumera las imágenes válidas de una biblioteca. Un sidecar es un archivo auxiliar asociado a una imagen concreta.* La lista de imágenes vive en `gallery.json`; el índice de bibliotecas vive en `libraries.json`.

Los nombres de las copias son opacos. El hash de la ruta se deriva del ID de biblioteca, ID del elemento y versión. No reproduce el nombre original de la foto ni es, por sí solo, un hash de sus bytes. El journal utiliza hashes de contenido para otras verificaciones de integridad.

[[06-origami-storage-privado.png]]

*Figura 6. La Web App puede leer contenido con su identidad administrada; un cliente anónimo no obtiene las fotos. El publicador conserva por separado sus permisos de escritura y su estado privado.*

### **La diferencia entre el endpoint Blob y Static Website**

La versión inicial se servía como sitio estático desde Storage. Ahí apareció una distinción importante: prohibir acceso anónimo al contenedor o establecer `allowBlobPublicAccess=false` no protege automáticamente el endpoint de Static Website.

Microsoft documenta que ese endpoint sirve los archivos de `$web` mediante lectura anónima. Cambiar el nivel de acceso del contenedor afecta al endpoint Blob, pero no añade autenticación al sitio estático. [16]

La solución fue mover la entrega de la aplicación a App Service y deshabilitar Static Website. En esta instalación, `$web` quedó sin acceso público y la cuenta conserva `allowBlobPublicAccess=false`. El contenedor no se borró y el sincronizador mantiene su destino.

No fue necesario mover las fotos a otra cuenta ni reconstruir la sincronización. El nombre `$web` es histórico; con Static Website deshabilitado y acceso anónimo bloqueado, la aplicación puede usar sus blobs de forma autenticada.

También hay que revisar cualquier dominio, proxy o caché anterior que pudiera seguir entregando imágenes. Cerrar el origen no retira copias que otras personas ya descargaron. Y ocultar el GPS en el visor no protegería los sidecars si se reabriera el sitio estático.

### **Permisos y controles de la Web App**

La identidad de la Web App tiene `Storage Blob Data Reader` sobre el contenedor de contenido. Lee, pero no publica ni limpia fotografías. Los permisos de escritura del publicador y los del almacenamiento host de Functions son responsabilidades distintas; no se debe reutilizar un rol de lectura para todos los componentes. [13] [17]

Antes de entregar una foto, Origami comprueba la sesión, el UUID, la biblioteca habilitada y la pertenencia de la ruta a su manifiesto. Revalida los controles antes del primer byte y durante el streaming.

Las respuestas privadas usan `Cache-Control: no-store`. No hay redirección a una URL Blob pública, ni SAS o claves de Storage entregadas al navegador. El servidor aplica límites de 50 MiB por imagen, doce lecturas concurrentes y un plazo de veinte segundos para las peticiones de fotos.

El pequeño índice de IDs de bibliotecas puede consultarse para construir la interfaz. Esos IDs no son secretos ni permisos. Conocer un nombre de álbum o adivinar una ruta no autoriza a leer su contenido.

## **HEIC: transformar una copia sin modificar el original**

Las fotografías del iPhone introdujeron otra necesidad: el navegador no debía depender de soporte HEIC. El publicador admite `.heic` y `.heif` y genera una copia JPEG de la imagen principal con Pillow y `pillow-heif`. [18]

La conversión conserva resolución y orientación, sin redimensionar ni recortar. Usa calidad JPEG 95, sin submuestreo de color, y conserva el perfil ICC cuando existe. Los originales permanecen intactos en OneDrive.

JPEG utiliza compresión con pérdida y no preserva necesariamente HDR. La copia no incluye vídeo, profundidad o imágenes auxiliares. El convertidor elimina EXIF, GPS y XMP del JPEG resultante; por eso la extracción de metadatos debe ocurrir **antes** de convertir.

Los formatos compatibles que no necesitan conversión se copian byte a byte. Por ello pueden conservar metadatos incrustados en sus propios bytes, además del sidecar. La privacidad debe cubrir la imagen completa y sus archivos auxiliares.

Los límites HEIC son 50 MiB de entrada/salida y 60 millones de píxeles. Los archivos sin cambios se reutilizan; una reconciliación no convierte automáticamente toda la biblioteca cada hora.

Los archivos sin extensión no se incorporan por inferencia. Si el propietario los renombra fuera de Origami con una extensión válida, podrán aparecer en un recorrido posterior. El publicador no renombra ni escribe archivos en OneDrive.

## **Metadatos: un JSON por foto, sin inventar información**

La Function escribe un sidecar en el mismo prefijo de biblioteca:

```text
$web/photos/onedrive/<biblioteca>/metadata/<hash>.<ext>.json
```

La asociación exacta está en `photoPath`. El registro contiene fecha de captura, coordenadas cuando existen y la fecha técnica de extracción. No necesita una tabla nueva en PostgreSQL. [19]

[[07-origami-metadatos.png]]

*Figura 7. El publicador escribe el sidecar; la API web lo lee y valida. Un registro válido sin fecha o GPS es distinto de un sidecar ausente.*

### **De dónde salen la fecha y las coordenadas**

El extractor busca `DateTimeOriginal`, `OffsetTimeOriginal`, `SubSecTimeOriginal` y GPS en el original. Si faltan datos válidos, puede utilizar `photo.takenDateTime` o `location` de Microsoft Graph. No sustituye la captura por la fecha de subida o modificación. [19]

Conserva la precisión disponible: fecha, minuto o segundo. Puede mantener hasta nueve dígitos de fracción. Si no conoce la zona horaria, guarda `null`; no supone que la foto se tomó en la zona del navegador ni la convierte arbitrariamente.

Este ejemplo es sintético. La ruta, fecha y coordenadas no corresponden a una fotografía privada:

```json
{
  "version": 1,
  "photoPath": "photos/onedrive/vacaciones/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg",
  "capture": {
    "value": "2026-11-08T14:35:22.123",
    "precision": "second",
    "utcOffsetMinutes": -360,
    "source": "exif"
  },
  "location": {
    "latitude": 19.4326,
    "longitude": -99.1332,
    "source": "exif"
  },
  "place": null,
  "extractedAt": "2026-12-07T05:31:53Z"
}
```

`capture` representa la toma; `extractedAt` representa cuándo el sistema produjo el registro. El visor nunca usa `extractedAt` como sustituto de la fecha de captura.

`place` sigue siendo `null` en el contrato v1. El nombre legible se calcula en otra ruta sin reescribir el sidecar.

### **Recuperar metadatos de copias existentes**

Si la imagen ya está publicada pero falta su JSON, el sincronizador puede revisar primero las facetas Graph. Cuando contienen fecha y GPS válidos, evita descargar otra vez todo el original. Si falta información, puede leer el original para extraer EXIF, sin reconvertir ni volver a subir la imagen ya copiada.

La recuperación es incremental. No reinicia checkpoints ni obliga a completar todos los sidecars en una ejecución. Puede consumir lecturas y transferencia adicional de OneDrive.

`ONEDRIVE_METADATA_ENABLED` controla las escrituras de metadatos. Debe habilitarse después de cerrar las vías públicas. Desactivarlo detiene nuevas escrituras, pero no borra los JSON existentes. `ONEDRIVE_SYNC_ENABLED=false` conserva su guardia general aunque la bandera de metadatos sea verdadera.

### **Tres respuestas que deben conservar significados distintos**

La ruta es `GET /api/photos/<biblioteca>/<foto>/metadata`.

| Situación | Respuesta | Significado para la interfaz |
|---|---|---|
| Sidecar válido | `200`, `status: ready` | Mostrar los datos disponibles; los campos `null` son válidos |
| Ausencia exacta del blob de metadatos | `200`, `status: pending`, `data: null` | Mantener la imagen completa y avisar que faltan sus datos |
| JSON corrupto, contenedor ausente o fallo de lectura | `503` saneado | Mostrar un problema de disponibilidad, sin fingir ausencia normal |
| Sin sesión | `401` | No devolver información de la foto |
| UUID no autorizado | `403` | Denegar acceso |
| Biblioteca o foto fuera del catálogo permitido | `404` | No entregar el registro |

`pending` no certifica que haya una extracción ejecutándose en ese momento. Solo identifica la ausencia del sidecar. Un registro `ready` puede tener `capture` y `location` en `null`: el archivo existe, pero la fuente no aportó esos datos.

Los registros están limitados a 4 KiB. El lector valida claves, calendario, coordenadas y asociación con la imagen. La caché por biblioteca tiene hasta 64 entradas, con TTL positivo de 30 segundos y negativo de cinco segundos; el plazo de lectura es de cinco segundos.

## **GeoNames: convertir coordenadas en un lugar sin enviarlas fuera**

Una coordenada válida no es todavía una etiqueta útil. Para resolverla, Origami utiliza una instantánea local de GeoNames dentro de la Web App. [20]

*La geocodificación inversa convierte coordenadas en una descripción de lugar. En Origami se implementa como búsqueda de la localidad poblada más cercana, no como búsqueda de una dirección postal.*

[[08-origami-geonames.png]]

*Figura 8. La resolución ocurre dentro de App Service. La distancia dibujada es ilustrativa; el catálogo de Origami es una instantánea empaquetada, no una suscripción de mapas actualizada automáticamente.*

El paquete contiene `geonames-cities500.json.gz`, con 237.763 localidades en la instantánea incluida. `cities500` no significa “las 500 ciudades más grandes”: GeoNames lo define como localidades con población superior a 500 o determinadas sedes administrativas.

El catálogo ocupa aproximadamente 4,36 MB comprimido. Se carga bajo demanda y el servidor construye un índice esférico para buscar proximidad. Hay una caché LRU de 256 coordenadas exactas. *Una caché LRU descarta las entradas menos utilizadas recientemente cuando alcanza su límite.*

La ruta `GET /api/photos/<biblioteca>/<foto>/place` toma el GPS del sidecar autorizado. No acepta coordenadas libres de una query string. Mantiene los controles de sesión, UUID, biblioteca y pertenencia de la foto.

El resolvedor devuelve la localidad más cercana dentro de 100 km. La interfaz presenta una etiqueta aproximada del tipo “Cerca de localidad, región, país”. Los países se muestran en español; localidad y región conservan los nombres del catálogo.

No determina el municipio que contiene geométricamente el punto, una calle o el nombre de un establecimiento. La localidad más cercana puede no coincidir con el nombre turístico que una persona espera.

Los estados son `ready`, `pending`, `no-location` y `unavailable`. `no-location` indica que el registro no tiene GPS; `unavailable` indica que no se encontró localidad dentro del radio. Un fallo del catálogo es un error de servicio, no una localidad inventada.

No se llama a Google Maps, Azure Maps o una API GeoNames por cada foto. No se envía el GPS a un proveedor externo de geocodificación. La app sigue usando Internet para autenticación, Storage y OneDrive; la resolución de lugares es la parte local.

GeoNames exige atribución bajo CC BY 4.0. El paquete conserva su procedencia y licencia, y el visor muestra un enlace de atribución cuando entrega una localidad. No hay un proceso automático de actualización del catálogo. [20] [21]

## **Mosaico animado y visor: dos formas diferentes de presentar una foto**

El frontend conserva JavaScript, jQuery 1.8.3 y LESS 2.5.1 del proyecto visual. La versión visual histórica sigue siendo 0.9.5; el servidor y sus despliegues se identifican por commit y release, no cambiando esa etiqueta en cada corrección. [1]

[[09-origami-mosaico-visor.png]]

*Figura 9. El mosaico prioriza llenar las casillas; el visor prioriza mostrar la imagen completa. La ilustración resume el comportamiento y no reproduce una captura exacta de la interfaz.*

### **Ocho estilos, una misma biblioteca privada**

El control **Estilo de galería** permite elegir Mosaico, Origami, Ken Burns, Paneles deslizantes, Fotos flotantes, Clásico con fundido, Cubo fotográfico 3D o Álbum de recortes sin abandonar la biblioteca. Mosaico sigue siendo la opción predeterminada.

| Estilo | Presentación | Fotos simultáneas | Encuadre |
|---|---|---|---|
| Mosaico | Filas modulares, bloques Single y Duo | Comienza con ocho; composición dinámica | `cover`, puede recortar bordes |
| Origami | Pliegues 3D, secuencia 1→2→3→4→3→2→1 | Hasta cuatro | `cover` |
| Ken Burns | Paneo, zoom suave y fundido | Una | `cover` y zoom |
| Paneles deslizantes | Paneles que se revelan alternando el eje | Hasta cuatro | `cover`; separadores internos de 4 px |
| Fotos flotantes | Fotografías enteras con deriva lenta | Hasta tres | `contain`, sin recorte |
| Clásico con fundido | Fotografía completa, estática, con fundido | Una | `contain`; espacio alrededor si cambian las proporciones |
| Cubo fotográfico 3D | Giro con perspectiva entre caras vecinas | Una; dos caras durante el giro | `cover` |
| Álbum de recortes | Fotografías completas sobre papel, paspartú y rotación discreta | Hasta tres | `contain`, sin recorte |

Son implementaciones web originales inspiradas en protectores fotográficos. No incorporan las fotografías o componentes de Apple/Microsoft y no se presentan como reproducciones certificadas de macOS o Windows.

La preferencia se conserva en ese navegador con `localStorage['origami-gallery-style']`. No se guarda en Supabase ni se comparte entre dispositivos. Si el almacenamiento está bloqueado, el selector sigue funcionando durante la sesión.

Los siete estilos opcionales pueden comenzar con una fotografía; una sola permanece estática. Los estilos con varias casillas reservan una foto para el siguiente relevo cuando el tamaño del álbum lo permite. Por eso una biblioteca pequeña puede mostrar menos casillas que el máximo del estilo. Ninguno toma fotos de otra biblioteca o duplica una URL visible para llenar espacios.

Todos utilizan la cola del álbum y las mismas rutas privadas. La actualización del manifiesto retira las fotografías eliminadas incluso si estaban saliendo durante una transición. Cambiar el estilo desmonta el anterior, cancela sus cargas y temporizadores y libera los datos y eventos asociados a sus nodos.

Origami tiene su motor de pliegues. Los otros seis efectos comparten precarga, cancelación, cola y desmontaje; cada plugin solo coloca imágenes ya cargadas y aplica CSS. El arranque limita las precargas simultáneas a dos. Cada relevo posterior carga una sola fotografía.

Ken Burns cambia cada 16 segundos; los otros seis estilos nuevos cambian cada siete, con transiciones de 1,6 segundos. Origami conserva su temporización propia. Los pliegues, giros y movimientos se ejecutan en el navegador, no renderizando fotogramas en App Service.

Clic, toque o teclado abren la fotografía exacta en el mismo visor completo. Durante una transformación no se abre una cara entrante o saliente a medio giro. Los nuevos estilos se pausan al ocultar la galería, abrir el visor o dejar la pestaña en segundo plano. Respetan `prefers-reduced-motion`, sin giro, deriva ni zoom animado con ese ajuste.

El selector no cambió la Function, las bibliotecas, Supabase, la lista de UUID ni los permisos de Storage. Los detalles de implementación están en [https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/docs/gallery-styles.md](https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/docs/gallery-styles.md).

### **Cómo se reproduce una biblioteca en Mosaico**

En Mosaico, la galería comienza con ocho imágenes, cuatro por fila. Algunos bloques Single se dividen ocasionalmente en Duo y otros se compactan. Puede haber entre ocho y doce fotos en reposo, conservando el patrón modular y las transiciones. [22]

La cola recorre una mezcla sin reutilizar URLs hasta completar una vuelta. Al comenzar otra excluye imágenes visibles y reservadas. Esto reduce repeticiones; dos archivos distintos con la misma imagen siguen siendo elementos diferentes porque no se comparan visualmente.

El intervalo nominal de cambio es de cinco segundos, con precarga antes de insertar las nuevas fotos. Una carga lenta puede retrasar la transición. El navegador no descarga toda la biblioteca de golpe: empieza con ocho imágenes y evalúa candidatas de forma acotada.

La composición necesita al menos ocho URLs diferentes. Con ocho exactas permanece fija; con menos espera en lugar de duplicar o tomar imágenes de otra biblioteca. Las divisiones adicionales también dependen del espacio disponible y de fotos únicas suficientes.

El manifiesto se revisa cada minuto. El código contempla ETag y respuestas 304 cuando la fuente las ofrece; la ruta autenticada actual entrega el manifiesto validado como JSON. Al recibir cambios, la cola conserva el historial de las URLs todavía presentes y añade las nuevas.

### **`cover` en el mosaico, `contain` en el visor**

La opción visual aprobada para el mosaico usa una sola capa `cover`, sin relleno desenfocado. Llena las casillas sin deformar la imagen, pero puede recortar sus bordes. Se conservan los bordes y separadores del layout aprobado.

Al abrir una foto, el visor usa `object-fit: contain`. La fotografía completa cabe dentro de la pantalla y conserva su proporción. Una foto vertical en una pantalla horizontal puede dejar espacio alrededor: es la consecuencia de mostrarla entera sin estirarla.

El visor abre la imagen exacta cargada en la casilla seleccionada. Funciona con clic, toque, Enter o Espacio. Consulta metadatos y lugar solo para esa foto, y muestra la información disponible abajo a la derecha.

Se cierra con botón, Escape o el fondo. Restituye el foco, cancela peticiones pendientes y descarta respuestas antiguas. La versión actual no incorpora controles de siguiente/anterior dentro del visor.

Si pierde sesión o permiso, el cliente destruye el visor, limpia sus datos y bloquea la galería. Una imagen sin sidecar puede seguir completa con el aviso “Datos de la fotografía pendientes”.

### **Qué se comprobó en pantallas pequeñas**

El frontend se comprobó con imágenes sintéticas horizontales y verticales en cinco resoluciones: escritorio 1920 × 1080, tablet 1024 × 768, iPad mini 744 × 1133, móvil vertical 390 × 844 y móvil horizontal 844 × 390.

Se revisaron imagen completa, texto, cierre, foco y desbordamientos. Fueron pruebas de tamaños de pantalla en Chromium; no una certificación sobre todos los dispositivos físicos ni Safari de iOS. La aceptación Azure posterior también utilizó fotos reales y el mismo frontend.

## **La API pública de acceso y la API privada de contenido**

La superficie HTTP es pequeña y explícita:

| Ruta | Función | Acceso |
|---|---|---|
| `GET /acercade` | Leer esta explicación y sus diez ilustraciones | Público, no enlazado desde la galería y marcado `noindex` |
| `GET /` y `GET /auth/callback` | Presentar acceso y completar retorno OAuth en el navegador | Público; no entregan fotos por sí solos |
| `GET /api/health` | Comprobar que responde el servidor | Público; no certifica todas las dependencias |
| `GET /api/client-config` | Entregar configuración publicable y catálogo de IDs | Público; sin secretos de proveedor o Storage |
| `POST /api/session` | Validar token Supabase y crear sesión de Origami | Requiere token válido y controles de origen/navegador |
| `GET /api/session` | Consultar estado de sesión y permiso | Sesión de Origami |
| `POST /api/logout` | Invalidar sesiones locales asociadas al navegador | Controles de origen y cookie |
| `GET /photos/onedrive/<id>/gallery.json` | Leer manifiesto de biblioteca | Sesión y UUID autorizado |
| `GET /photos/onedrive/<id>/<foto>` | Leer imagen por streaming | Sesión, UUID, biblioteca y pertenencia |
| `GET /api/photos/<id>/<foto>/metadata` | Leer sidecar validado | Mismos controles de contenido |
| `GET /api/photos/<id>/<foto>/place` | Resolver lugar aproximado | Mismos controles de contenido |

Esta página se genera como HTML estático a partir del Markdown versionado. Sus diez ilustraciones son copias WebP de los PNG originales, sin recorte ni cambio de resolución. La portada se carga inmediatamente y las demás imágenes bajo demanda; cada figura permite abrir su archivo completo. No ejecuta el SDK de autenticación, consultas de fotografías, analíticas ni temporizadores de la galería. La ruta y cada imagen están en listas explícitas; no existe un servidor genérico de archivos.

`/acercade` no aparece en el menú, la raíz, un sitemap o la pantalla de acceso. El HTML y las respuestas declaran `noindex, nofollow, noarchive`. Cualquier persona que conozca la URL puede abrir esta documentación: escribirla manualmente no es una forma de autorización. Las fotos, manifiestos y metadatos conservan sus comprobaciones privadas.

Los módulos internos, el catálogo GeoNames y los archivos locales de configuración no se sirven como assets. El servidor valida Host y Origin, rechaza tokens en query strings y limita cuerpos y cabeceras.

La autorización actual es global por UUID: una persona aprobada puede acceder a las bibliotecas habilitadas. No hay permisos por álbum, roles editoriales o administración de usuarios desde una pantalla web.

Existe una utilidad local de operación para la lista de UUID en desarrollo. En Azure se utiliza `ORIGAMI_AUTHORIZED_UUIDS`. Ninguna de las dos equivale al futuro administrador del producto.

## **GitHub, paquetes reproducibles y despliegue selectivo**

`main` contiene la versión promovida; `beta` continúa como rama de trabajo. GitHub conserva el código y el historial. El antiguo workflow de publicación estática fue retirado de los pushes y queda como aviso manual sin escrituras Azure. [1]

Hacer push a `main` no publica la Function ni modifica sus variables. En esta instalación el despliegue se realiza con ZIP reproducibles y Azure Cloud Shell.

*Un paquete reproducible permite generar los mismos bytes a partir de los mismos archivos y dependencias fijadas.* El empaquetador utiliza nombres ordenados, timestamps fijos y permisos definidos. Un `release.json` externo vincula commit, inventario y hashes SHA-256. [23]

[[10-origami-entrega-diagnostico.png]]

*Figura 10. La promoción sigue a la aceptación del runtime. El diagnóstico distingue una ausencia válida de metadatos de un fallo real del servicio.*

Hay un ZIP para la Function y otro para la Web App. No incluyen fotos, credenciales, settings privados, cachés de MSAL, tests o el árbol Git. El SDK Supabase del navegador se compila con esbuild; las dependencias runtime de la Web App se instalan en Azure mediante el proceso de build configurado con Oryx.

Las dependencias están fijadas. Entre las de Node están `@supabase/supabase-js`, `@azure/identity` y `@azure/storage-blob`. En Python están los SDK Azure, MSAL, requests, Pillow y pillow-heif.

El flujo de trabajo incluye:

```bash
npm ci
npm test
npm run test:package
python3 .github/scripts/prepare_auth_release.py --output /ruta/absoluta/nueva/fuera-del-repositorio
```

La salida debe ser un directorio nuevo fuera del repositorio. El generador exige un commit limpio y no despliega por sí mismo.

Cuando cambia únicamente el visor o la lectura de metadatos, se despliega solo la Web App. Cuando cambia el publicador, se prepara su paquete independiente. Promover una rama tampoco requiere redesplegar un runtime que ya coincide con el candidato probado.

En el cierre del 11 de diciembre, `main` avanzó por fast-forward al mismo commit validado en Azure, sin force push, commit de merge o despliegue adicional por promoción.

## **Observabilidad sin convertir los logs en una fuga de datos**

La Function utiliza su telemetría existente para informar biblioteca, fase, elementos recorridos, imágenes copiadas, omisiones, duración y contadores `metadata_written` / `metadata_errors`.

La Web App incorpora correlación por petición con `X-Origami-Request-Id`. `AsyncLocalStorage` conserva el contexto del request y la instrumentación incluye release, instancia, plantilla de ruta, fase, duración, capacidad y causa saneada. [24]

No registra cookies, tokens, URLs privadas, nombres originales de fotos, coordenadas GPS, UUID de usuarios o stacks crudos. Los errores usan categorías cerradas. Una plantilla como `/api/photos/:library/:photo/metadata` permite identificar la operación sin volcar la ruta personal completa.

Durante el diagnóstico se activó captura temporal de stdout del contenedor Linux. Se compararon los eventos con métricas de Azure Monitor obtenidas por ARM, además de pruebas HTTP y una sesión real. Al finalizar se restauró exactamente la configuración original de logging; no quedó una captura detallada permanente activada por esa prueba.

### **El defecto que bloqueó la promoción**

Cuando aún no existía el sidecar, el lector hacía HEAD a Blob. Azure devolvía 404 y el SDK guardaba `BlobNotFound` en `error.details.errorCode`, mientras `error.code` quedaba indefinido.

El lector buscaba solo `error.code`. Por eso convertía una ausencia normal en 503. La regresión se reprodujo con el SDK real y un cliente HTTP de prueba, sin acceder a fotos ni a Storage real.

La corrección utiliza el código disponible en cualquiera de las dos ubicaciones:

```js
error.statusCode === 404 &&
  (error.code ?? error.details?.errorCode) === 'BlobNotFound'
```

Solo ese caso se convierte en `200/pending`. Un contenedor inexistente, un JSON corrupto o un fallo de streaming siguen siendo errores. No se solucionó ocultando todos los 404 o incrementando capacidad.

La primera ventana de aceptación reprodujo tres 503 en los logs, aunque la métrica agregada consultada mostraba cero. Esa discrepancia se conservó y la aceptación falló. Después de corregir el lector, la segunda ventana duró diez minutos y 35 segundos con cero nuevos 5xx, tanto en eventos como en métricas.

Durante esa aceptación se contabilizaron 520 peticiones en la lectura de once minutos. La lectura final ampliada, incluyendo restauración y smoke, mostró 648 peticiones acumuladas y cero 5xx. Son ventanas solapadas: no se suman.

Pasaron 501 pruebas Node en Node 22 y otras 501 en Node 24, más doce pruebas Python de empaquetado/generación. Se aprobaron las trece comprobaciones HTTP antes, durante y después de la ventana. El visor real mostró imagen completa, fecha, localidad y atribución, y una foto sin sidecar conservó un estado `pending` estable.

Este resultado describe la ventana validada; no promete ausencia de errores futura ni atribuye retrospectivamente todos los 5xx históricos al mismo defecto.

### **Aceptación posterior de los ocho estilos**

La versión de los ocho estilos pasó 687 pruebas Node en Node 22.24 y las mismas 687 en Node 24.4, además de doce pruebas Python de empaquetado. Chromium cubrió ochenta casos: ocho estilos en cinco tamaños, con movimiento normal y reducido. El arnés usa muestras locales y no certifica Safari o hardware físico.

Después del despliegue Web App, se verificaron los ocho estilos con una sesión Google real y el visor completo con fecha y lugar. Una ventana Azure Monitor de seis minutos registró 343 peticiones y cero `Http5xx`, sin valores nulos. Esta ventana es distinta de las cifras históricas del diagnóstico anterior; no se suman entre sí.

## **Coste, disponibilidad y límites del diseño actual**

El App Service permanece en F1, con una instancia y `Always On` desactivado. Free utiliza cómputo compartido y cuotas; tiene arranque en frío y no ofrece el nivel de disponibilidad de un plan de producción con SLA. Fue una decisión consciente para poner a funcionar la aplicación antes de aumentar gasto. [2]

Supabase Auth utiliza Free. A la fecha de este artículo, incluye proveedores OAuth sociales y 50.000 usuarios activos mensuales. La página de precios indica pausa tras una semana de inactividad y un límite de dos proyectos activos. Las condiciones y cuotas deben revisarse al crecer o antes de exigir disponibilidad continua. [25]

“Free” en esos dos componentes no significa que toda la solución cueste cero. Hay consumo de Storage, operaciones, transferencia de imágenes, ejecución de Functions y posibles costes de telemetría. También existe la suscripción o capacidad OneDrive que usa el propietario.

La primera sincronización suele ser la parte más pesada porque descarga y publica la colección. La recuperación inicial de metadatos puede volver a leer originales. Después, el motor reutiliza versiones confirmadas y procesa cambios por lotes.

Resolver lugares localmente evita una tarifa de geocodificación por petición, pero consume CPU y memoria del App Service. En la aceptación F1, la carga fría del catálogo registrada fue de unos 1,4 segundos. Es una observación de esa ejecución, no una garantía de latencia.

No hay un tope automático de gasto implementado por Origami. Para conocer el coste real hay que revisar Azure Cost Management, con su retraso de contabilización, y medir el uso propio.

### **Lo que debe cambiar antes de escalar**

Las sesiones y cachés del servidor están en memoria y el diseño actual asume una instancia y un proceso. No se debe añadir PM2 multiproceso o escalar horizontalmente sin resolver antes la persistencia o coordinación de sesiones.

El frontend también conserva componentes antiguos. Hoy no se declara una CSP restrictiva porque el runtime LESS necesita evaluación e inserción de estilos incompatibles con ella. Modernizar esa cadena y desplegar una política de contenido compatible es trabajo pendiente de endurecimiento, no una protección que ya esté implementada.

Origami no cifra los archivos de extremo a extremo con claves exclusivas de los visitantes. Las aplicaciones autorizadas del backend pueden leerlos. Tampoco es un sistema DRM: una persona que recibe una foto puede guardarla o capturarla.

## **Lo que queda para la siguiente etapa**

La producción temporal está disponible en:

[https://origami-auth-beta-e9fhc8c5fkgjg4fg.australiasoutheast-01.azurewebsites.net/?library=mx2026](https://origami-auth-beta-e9fhc8c5fkgjg4fg.australiasoutheast-01.azurewebsites.net/?library=mx2026)

Acceder a la URL no concede permiso para las bibliotecas. Sigue siendo necesario identificarse y tener un UUID autorizado.

| Elemento | Situación |
|---|---|
| Google + Supabase, catálogo y fotos privadas | Activos |
| Selector de ocho estilos | Activo; Mosaico predeterminado, preferencia por navegador |
| Visor completo, fecha y lugar aproximado | Activos cuando la fuente aporta datos |
| Soporte HEIC y sincronización reanudable | Activos |
| Login Microsoft/Entra de visitantes | Preparado, pendiente de activación y prueba real |
| Administrador web de usuarios y bibliotecas | No implementado |
| Permisos por biblioteca | No implementados; autorización actual global por UUID |
| Varias cuentas OneDrive | No implementadas; publicador conectado al propietario actual |
| Dominio `fx.rober.to` | Pendiente de decisión de alojamiento y coste |
| Terraform para recrear infraestructura | Pendiente |
| Persistencia de sesiones para múltiples instancias | Pendiente |
| Copias de seguridad y restauración formalmente ensayadas | Trabajo separado; un ZIP o una rama Git no respaldan el contenido de Blob |
| Prueba con una segunda cuenta real no autorizada | Pendiente de disponer de esa cuenta; las regresiones de autorización sí existen |

F1 no permite asociar directamente el dominio personalizado de la ruta documentada por App Service. La opción directa de dominio con certificado administrado necesita un nivel compatible, Basic o superior para ese certificado. Un certificado gratuito no vuelve gratuito el plan de hosting. No se ha realizado ese cambio ni configurado el DNS de `fx.rober.to`. [26]

El futuro administrador deberá definir antes sus responsabilidades: quién puede aprobar usuarios, qué cambios se permiten sobre bibliotecas y cómo se separan lectura, configuración y eliminación. Hoy esas operaciones no existen como una API administrativa pública.

Terraform podrá describir recursos, settings y asignaciones de roles, pero no sustituirá los consentimientos OAuth ni el respaldo privado del estado. Para reconstruir el producto también habrá que conservar originales, copias necesarias y una estrategia segura para la conexión del propietario.

## **Código, documentación y atribuciones**

El motor Mosaico procede del proyecto web Shifting Tiles de Herman Banken y conserva su historial y atribuciones. Los siete estilos opcionales son implementaciones web nuevas. El protector de pantalla de macOS es la inspiración; Origami no está afiliado con Apple. [27]

Las ilustraciones de este artículo se prepararon con asistencia de Manus. GeoNames y sus colaboradores aportan los datos geográficos bajo CC BY 4.0; el catálogo utilizado por Origami es una selección y transformación documentada de esos datos.

Las fuentes oficiales explican las capacidades de cada plataforma. El código enlazado fija la implementación descrita; las comprobaciones de operación del visor y los ocho estilos corresponden al cierre del 11 de diciembre de 2026. Esta página informativa se incorporó el 12 de diciembre.

1. **Código de Origami, versión descrita:** [https://github.com/soyroberto/origami/tree/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644](https://github.com/soyroberto/origami/tree/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644).
2. **Planes de App Service:** [https://learn.microsoft.com/en-us/azure/app-service/overview-hosting-plans](https://learn.microsoft.com/en-us/azure/app-service/overview-hosting-plans).
3. **Google OAuth para aplicaciones web:** [https://developers.google.com/identity/protocols/oauth2/web-server](https://developers.google.com/identity/protocols/oauth2/web-server).
4. **Google OpenID Connect:** [https://developers.google.com/identity/openid-connect/openid-connect](https://developers.google.com/identity/openid-connect/openid-connect).
5. **Validación de sesiones en Supabase:** [https://supabase.com/docs/guides/auth/server-side/creating-a-client](https://supabase.com/docs/guides/auth/server-side/creating-a-client).
6. **Configuración del proveedor Google en Supabase:** [https://supabase.com/docs/guides/auth/social-sign-in/auth-google](https://supabase.com/docs/guides/auth/social-sign-in/auth-google).
7. **Claves publicables y secretas de Supabase:** [https://supabase.com/docs/guides/getting-started/api-keys](https://supabase.com/docs/guides/getting-started/api-keys).
8. **Proveedor Microsoft/Azure en Supabase:** [https://supabase.com/docs/guides/auth/social-sign-in/auth-azure](https://supabase.com/docs/guides/auth/social-sign-in/auth-azure).
9. **Tipos de cuenta Microsoft:** [https://learn.microsoft.com/en-us/entra/identity-platform/v2-supported-account-types](https://learn.microsoft.com/en-us/entra/identity-platform/v2-supported-account-types).
10. **Claims opcionales de Microsoft:** [https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims-reference](https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims-reference).
11. **Vinculación de identidades Supabase:** [https://supabase.com/docs/guides/auth/auth-identity-linking](https://supabase.com/docs/guides/auth/auth-identity-linking).
12. **Permisos Microsoft Graph:** [https://learn.microsoft.com/en-us/graph/permissions-reference](https://learn.microsoft.com/en-us/graph/permissions-reference).
13. **Managed Identity en App Service y Functions:** [https://learn.microsoft.com/en-us/azure/app-service/overview-managed-identity](https://learn.microsoft.com/en-us/azure/app-service/overview-managed-identity).
14. **Motor y configuración del publicador:** [https://github.com/soyroberto/origami/tree/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/backend/onedrive-publisher](https://github.com/soyroberto/origami/tree/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/backend/onedrive-publisher).
15. **Timers nativos Azure Functions:** [https://learn.microsoft.com/en-us/azure/azure-functions/functions-bindings-timer](https://learn.microsoft.com/en-us/azure/azure-functions/functions-bindings-timer).
16. **Static Website y acceso anónimo:** [https://learn.microsoft.com/en-us/azure/storage/blobs/storage-blob-static-website](https://learn.microsoft.com/en-us/azure/storage/blobs/storage-blob-static-website).
17. **Roles Storage Blob:** [https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/storage](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/storage).
18. **Conversión de imágenes del producto:** [https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/backend/onedrive-publisher/image_conversion.py](https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/backend/onedrive-publisher/image_conversion.py).
19. **Contrato JSON de metadatos:** [https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/docs/photo-metadata.schema.json](https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/docs/photo-metadata.schema.json).
20. **Formato y licencia de los datos GeoNames:** [https://download.geonames.org/export/dump/readme.txt](https://download.geonames.org/export/dump/readme.txt).
21. **Creative Commons Attribution 4.0:** [https://creativecommons.org/licenses/by/4.0/](https://creativecommons.org/licenses/by/4.0/).
22. **Comportamiento del mosaico:** [https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/docs/album-playback.md](https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/docs/album-playback.md).
23. **Generación reproducible de paquetes:** [https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/.github/scripts/prepare_auth_release.py](https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/.github/scripts/prepare_auth_release.py).
24. **Instrumentación de diagnóstico:** [https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/beta/diagnostics.cjs](https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/beta/diagnostics.cjs).
25. **Planes y cuotas actuales Supabase:** [https://supabase.com/pricing](https://supabase.com/pricing).
26. **Dominio personalizado en App Service:** [https://learn.microsoft.com/en-us/azure/app-service/app-service-web-tutorial-custom-domain](https://learn.microsoft.com/en-us/azure/app-service/app-service-web-tutorial-custom-domain).
27. **Proyecto visual original:** [https://hermanbanken.github.io/shiftingtiles/](https://hermanbanken.github.io/shiftingtiles/).

[1]: https://github.com/soyroberto/origami/tree/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644 "Código Origami fijado al commit de producción descrito"
[2]: https://learn.microsoft.com/en-us/azure/app-service/overview-hosting-plans "Planes y límites de Azure App Service"
[3]: https://developers.google.com/identity/protocols/oauth2/web-server "Google OAuth para aplicaciones web"
[4]: https://developers.google.com/identity/openid-connect/openid-connect "Google OpenID Connect"
[5]: https://supabase.com/docs/guides/auth/server-side/creating-a-client "Validación de sesiones en Supabase"
[6]: https://supabase.com/docs/guides/auth/social-sign-in/auth-google "Proveedor Google en Supabase Auth"
[7]: https://supabase.com/docs/guides/getting-started/api-keys "Claves API de Supabase"
[8]: https://supabase.com/docs/guides/auth/social-sign-in/auth-azure "Proveedor Azure y Microsoft en Supabase Auth"
[9]: https://learn.microsoft.com/en-us/entra/identity-platform/v2-supported-account-types "Audiencias de cuentas Microsoft"
[10]: https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims-reference "Claims opcionales de Microsoft"
[11]: https://supabase.com/docs/guides/auth/auth-identity-linking "Vinculación de identidades en Supabase"
[12]: https://learn.microsoft.com/en-us/graph/permissions-reference "Permisos de Microsoft Graph"
[13]: https://learn.microsoft.com/en-us/azure/app-service/overview-managed-identity "Managed Identity en App Service y Functions"
[14]: https://github.com/soyroberto/origami/tree/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/backend/onedrive-publisher "Código del publicador OneDrive"
[15]: https://learn.microsoft.com/en-us/azure/azure-functions/functions-bindings-timer "Timers nativos de Azure Functions"
[16]: https://learn.microsoft.com/en-us/azure/storage/blobs/storage-blob-static-website "Static Website y acceso anónimo de Storage"
[17]: https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/storage "Roles de acceso a Azure Storage"
[18]: https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/backend/onedrive-publisher/image_conversion.py "Conversión HEIC y validación de imágenes"
[19]: https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/docs/photo-metadata.schema.json "Contrato v1 de metadatos fotográficos"
[20]: https://download.geonames.org/export/dump/readme.txt "Datos y licencia GeoNames"
[21]: https://creativecommons.org/licenses/by/4.0/ "Creative Commons Attribution 4.0"
[22]: https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/docs/album-playback.md "Reproducción y composición de álbumes"
[23]: https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/.github/scripts/prepare_auth_release.py "Empaquetador reproducible de Origami"
[24]: https://github.com/soyroberto/origami/blob/1588078c4cdd62bb3a82dc9f6a12b3bf646e7644/beta/diagnostics.cjs "Diagnóstico saneado del servidor"
[25]: https://supabase.com/pricing "Planes y cuotas de Supabase"
[26]: https://learn.microsoft.com/en-us/azure/app-service/app-service-web-tutorial-custom-domain "Dominios personalizados en Azure App Service"
[27]: https://hermanbanken.github.io/shiftingtiles/ "Implementación visual original Shifting Tiles"
