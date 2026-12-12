# Doce estilos de galería

El control **Estilo de galería** cambia la presentación sin salir de la biblioteca. Mosaico sigue siendo la opción predeterminada. La elección se conserva en ese navegador mediante `localStorage['origami-gallery-style']`; no se guarda en Supabase ni se comparte entre dispositivos. Si el almacenamiento está bloqueado, el cambio funciona durante la sesión.

| Opción | Presentación | Fotos simultáneas | Encuadre |
| --- | --- | --- | --- |
| Mosaico | Motor histórico Single/Duo y filas modulares | Comienza con 8 | `cover` |
| Origami | Pliegues 3D y secuencia 1→2→3→4→3→2→1 | Hasta 4 | `cover` |
| Ken Burns | Paneo y zoom suaves con fundido | 1 | `cover` y zoom |
| Paneles deslizantes | Paneles asimétricos; movimiento físico y recomposición coordinada | Hasta 4 | `cover`; separadores oscuros |
| Fotos flotantes | Fotografías enteras con deriva lenta sobre fondo oscuro | Hasta 3 | `contain` |
| Clásico con fundido | Foto completa estática y cambio por fundido | 1 | `contain` |
| Cubo fotográfico 3D | Giro entre caras con perspectiva | 1; 2 durante el giro | `cover` |
| Álbum de recortes | Fotos completas, paspartú claro y disposición de recortes | Hasta 3 | `contain` |
| Móvil | Fotografías suspendidas con balanceo y perspectiva, inspirado en Photo Mobile | Hasta 5 | `contain` |
| Muro | Pared fotográfica con perspectiva y movimiento de cámara, inspirada en Photo Wall | Hasta 12 | `cover` |
| Estampas | Pila de copias fotográficas con papel cálido, inspirada en Vintage Prints | Hasta 5 | `contain` |
| Teselas | Mosaico denso con piezas que se desplazan y cambian de tamaño, inspirado en Shifting Tiles | Hasta 6 | `cover` |

Teselas es el nombre español de una palabra para el nuevo protector Shifting Tiles. Es independiente del Mosaico histórico. Paneles deslizantes sustituye la implementación anterior de cuadrícula fija con revelado por recorte. Ahora las fotografías y los paneles vecinos se desplazan y se recompone su geometría.

Son implementaciones web originales inspiradas en los protectores fotográficos de macOS. No incorporan código ni fotografías de Apple. Su fidelidad visual debe revisarse en movimiento; las pruebas automáticas de geometría y ciclo de vida no equivalen a certificar una copia idéntica del protector nativo.

## Álbumes y visor

Mosaico requiere ocho fotos distintas, como antes. Los otros once estilos pueden comenzar con una. Los estilos multiphoto reservan al menos una imagen para relevo cuando el tamaño del álbum lo permite. Una biblioteca pequeña puede mostrar menos tarjetas que el máximo del estilo. Nunca se completa con fotos de otra biblioteca.

Todos utilizan la cola del álbum existente. No repiten una URL visible y recorren las restantes antes de comenzar una nueva vuelta. La biblioteca se sigue actualizando mediante su manifiesto privado. Retirar fotos del manifiesto elimina también las que estaban saliendo en una transición.

Clic, toque o teclado abren la ruta privada exacta en el visor de foto completa. El visor usa `contain` y muestra fecha y lugar cuando están disponibles. Durante una transición no se puede abrir una tarjeta entrante o saliente a medio transformar. Los efectos se pausan cuando la galería o un ancestro están `hidden`/`inert`, incluido el visor, o la pestaña está oculta. Respetan `prefers-reduced-motion`.

## Carga y ciclo de vida

`origami-gallery.js` contiene los pliegues. `photo-effects.js` comparte precarga, cola, cancelación, actualización y desmontaje para diez estrategias independientes en `beta/effects/`. Los plugins solo colocan fotografías ya cargadas y aplican CSS. No acceden a proveedores ni modifican la sesión.

El arranque limita las precargas simultáneas a dos; cada relevo posterior pide una fotografía. La capacidad depende de la estrategia, con un límite validado de dieciséis tarjetas. Muro mantiene como máximo doce tarjetas y una saliente durante la transición. El desmontaje cancela cargas y temporizadores, elimina listeners/observer y limpia los datos/eventos de jQuery de las fotografías retiradas.

No se añade una dependencia ni un servicio cloud. Ken Burns cambia cada dieciséis segundos; los demás efectos compartidos cada siete segundos. Las transiciones duran 1,6 segundos. Origami conserva su temporización independiente. El movimiento CSS corre en el navegador. La implementación no cambia F1, OAuth, Function, sincronización o Storage.

## Paquete y pruebas

El inventario explícito de la Web App incorpora los ocho nuevos archivos JS/CSS y conserva el artículo estático `/acercade`, su CSS y diez ilustraciones. El servidor solo publica los recursos declarados. No expone plugins por recorrido de directorios, tests, fixtures, fotos de muestra, JSON privados o el catálogo GeoNames del servidor. Estas funcionalidades no requieren desplegar la Function.

Las regresiones cubren los plugins, el selector, OAuth, el visor, la cola, álbumes pequeños, errores, cancelación, pausa, movimiento reducido, redimensionado y doscientos relevos por estrategia. El arnés visual vive fuera del paquete de producción y utiliza únicamente muestras históricas del repositorio. Los resultados exactos de esta entrega figuran en su informe de verificación.

Referencia de las familias de protectores: https://www.idownloadblog.com/2016/03/07/how-to-set-photos-library-as-screen-saver/. Referencias anteriores de Origami: https://community.home-assistant.io/t/origami-and-other-apple-screensavers-card/1028948 y https://github.com/lukevink/minimal-slideshow.
