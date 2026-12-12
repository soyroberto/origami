# Ocho estilos de galería

El control **Estilo de galería** permite cambiar la presentación sin salir de la biblioteca. Mosaico sigue siendo la opción predeterminada. La elección se conserva en ese navegador mediante `localStorage['origami-gallery-style']`; no se guarda en Supabase ni se comparte entre dispositivos. Si el almacenamiento está bloqueado, el cambio funciona durante la sesión.

| Opción | Presentación | Fotos simultáneas | Encuadre |
| --- | --- | --- | --- |
| Mosaico | Motor existente Shifting Tiles, Single/Duo y filas modulares | Comienza con 8; composición dinámica existente | `cover`, puede recortar bordes |
| Origami | Pliegues 3D y secuencia 1→2→3→4→3→2→1 | Hasta 4 | `cover` |
| Ken Burns | Paneo y zoom suaves, con fundido entre fotos | 1 | `cover` y zoom |
| Paneles deslizantes | Composición de paneles con revelado local alternado por eje | Hasta 4 | `cover`; separadores internos de 4 px |
| Fotos flotantes | Fotografías enteras con deriva lenta sobre fondo oscuro | Hasta 3 | `contain`, sin recorte |
| Clásico con fundido | Foto completa estática, fundido entre imágenes | 1 | `contain`, bandas si las proporciones difieren |
| Cubo fotográfico 3D | Giro entre caras vecinas con perspectiva y pivote Z | 1; 2 caras durante el giro | `cover` |
| Álbum de recortes | Fotos completas, paspartú claro, rotación discreta y fondo de papel CSS | Hasta 3 | `contain`, sin recorte |

Son implementaciones originales inspiradas en familias de protectores fotográficos de macOS/Windows. No son componentes de Apple/Microsoft, no usan sus fotografías y no pretenden certificar una reproducción idéntica de ningún sistema operativo.

## Álbumes y visor

Mosaico requiere ocho fotos distintas, como antes. Los siete estilos opcionales pueden comenzar con una. Una sola foto permanece estática. Los estilos multiphoto reservan al menos una imagen para relevo cuando el tamaño del álbum lo permite; por eso una biblioteca pequeña puede mostrar menos casillas que el máximo del estilo. Nunca se completa con fotos de otra biblioteca.

Todos usan la cola del álbum existente. No repiten una URL visible y recorren las restantes antes de comenzar una nueva vuelta. La biblioteca se sigue actualizando mediante su manifiesto privado. Quitar fotos del manifiesto retira también las que estaban saliendo en una transición.

Clic, toque o teclado abren la ruta privada exacta en el visor de foto completa. El visor usa `contain` y muestra fecha y lugar cuando están disponibles. Durante un pliegue/giro/fundido no se puede abrir una cara entrante o saliente a medio transformar. Origami y los seis efectos se pausan cuando la galería o un ancestro están `hidden`/`inert`, incluido el visor, o la pestaña está oculta. Respetan `prefers-reduced-motion`: no hay giro, deriva ni animación de zoom con ese ajuste.

## Carga y ciclo de vida

`origami-gallery.js` contiene los pliegues. `photo-effects.js` comparte precarga, cola, cancelación, actualización y desmontaje para seis estrategias independientes en `beta/effects/`. Los plugins solo colocan nodos ya cargados y aplican CSS: no hacen peticiones, no crean fotos ocultas de relleno ni añaden temporizadores/listeners globales.

El arranque de los efectos limita las precargas simultáneas a dos; cada relevo posterior pide una sola fotografía. El motor mantiene hasta cuatro tarjetas estables y una saliente durante la transición. El desmontaje cancela cargas y timers, elimina listeners/observer y limpia los datos/eventos de jQuery de las fotos retiradas. La prueba de 200 relevos comprueba esa liberación sin depender del recolector de basura.

No se añade una dependencia ni un servicio cloud. El coste variable de entregar fotografías privadas sigue existiendo; Ken Burns cambia cada 16 segundos y los otros seis estilos nuevos cada 7 segundos, con transiciones de 1,6 segundos. Origami conserva su temporización independiente. El movimiento CSS corre en el navegador; App Service no renderiza fotogramas. F1, autenticación, Function, sincronización y Storage permanecen sin cambios.

## Paquete y pruebas

La whitelist Web App contiene 54 archivos: los 42 del release de estilos, incluidos 16 recursos visuales nuevos, más el artículo estático `/acercade`, su CSS y diez ilustraciones. El servidor solo publica las rutas explícitas; no expone plugins por recorrido de directorios, tests, fixtures, fotos de muestra, JSON privados o el catálogo GeoNames del servidor. El ZIP Function se genera por el procedimiento reproducible, pero estas funcionalidades no requieren desplegarlo.

Las pruebas unitarias cubren plugins, selector, OAuth intacto, visor, cola, álbumes pequeños, errores/deadlines, cancelación, pausa, movimiento reducido, redimensionado y 200 relevos por estrategia. El arnés Chromium usa la interfaz real con ocho muestras históricas y un SDK simulado exclusivamente en una carpeta externa al paquete. Cubre cinco viewports: 1920×1080, 1024×768, 744×1133, 390×844 y 844×390. Estos tamaños representan pantallas, no una certificación de Safari, iOS o hardware físico. Los resultados de latencia de loopback y del arnés con tiempo virtual no se extrapolan al arranque F1 ni se anuncian como FPS de un dispositivo.

Referencias de inspiración consultadas para los pliegues: https://community.home-assistant.io/t/origami-and-other-apple-screensavers-card/1028948 y https://github.com/lukevink/minimal-slideshow. Solo referencia visual/descriptiva; no se incorporó su código ni fotografías.
