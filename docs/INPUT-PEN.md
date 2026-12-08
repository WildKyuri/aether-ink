# Entrada de lápiz

## Resultado físico comunicado

El ratón dibuja. La XP-Pen Star 06 mueve el cursor, pero no dibuja ni activa
botones. El panel anterior mostró `pointermove`, `pointerType=mouse`,
`button=-1`, `buttons=0` y `pressure=0.00`. El usuario confirma que la misma
tableta funciona en Obsidian con Caelestia-Ink y en Lorien. El modo concreto
del lanzamiento fallido no venía incluido en el reporte.

Estos movimientos no contienen contacto. El fallo en botones HTML motiva
comparar el backend y el runtime antes del motor. El panel anterior podía
borrar eventos breves al recibir muchos movimientos; por sí solo no permite
concluir que nunca llegó un `pointerdown`.

## Entorno medido

| Dato | Valor |
| --- | --- |
| Sistema | Arch Linux, kernel 7.3.6-arch1-2 |
| Sesión | Hyprland 0.57.2, XWayland 24.1.15, `WAYLAND_DISPLAY=wayland-1`, `DISPLAY=:1` |
| Tableta | `XP-PEN STAR 06 Pen` (`28bd:0078`, nodos `XP-Pen Pen`, `XP-Pen Mouse`, `XP-Pen Eraser`) |
| Aplicación observada con `hyprctl -j clients` | Runtime | Backend |
| --- | --- | --- |
| Aether Ink, arranque automático observado | Electron 33.4.11 / Chromium 130.0.6723.191 | Wayland nativo (`xwayland: false`) |
| Obsidian 1.15.1, lanzador de escritorio `/usr/bin/obsidian` y perfil temporal | Electron 43.8.9 del sistema / Chromium 150.0.7871.250 | Wayland nativo (`xwayland: false`) |
| Lorien 0.6.0 instalado, datos temporales | Godot 3.5.3 | XWayland (`xwayland: true`) |

Se comprobó el binario de cada ventana en `/proc/<pid>/exe`. Obsidian y Lorien
se abrieron brevemente con datos temporales, sin abrir un vault ni cargar
Caelestia-Ink. El `obsidian` de `~/.local/bin` es el cliente CLI, no el
lanzador de escritorio. La comprobación rectifica la atribución anterior
de Obsidian a XWayland y de Lorien a GTK4.

## Evidencia de plataforma

Con `WAYLAND_DEBUG=1` y `--ozone-platform=wayland`, el cliente Wayland de Chromium que crea
nuestra ventana recibe el anuncio del protocolo de tabletas pero **no se suscribe a él**:

```
wl_registry#2.global(34, "zwp_tablet_manager_v2", 1)     ← Hyprland anuncia el protocolo
-> xdg_toplevel#48.set_app_id("Aether Ink")              ← esta conexión es la ventana
```

En el registro de la ventana no aparece `bind(34, "zwp_tablet_manager_v2", …)`. El
único `bind` de ese global aparece en otra conexión, que recibe los `tablet_added`
y también usa `zxdg_exporter_v2`/`zxdg_importer_v2`.

El [código de Chromium 130](https://github.com/chromium/chromium/blob/130.0.6723.191/ui/ozone/platform/wayland/host/wayland_connection.cc)
carece de la integración Wayland que sí aparece en
[Chromium 150](https://github.com/chromium/chromium/blob/150.0.7871.250/ui/ozone/platform/wayland/host/wayland_tablet_manager.cc):
`WaylandTabletManager` se suscribe a `zwp_tablet_manager_v2` y
[`WaylandTabletTool`](https://github.com/chromium/chromium/blob/150.0.7871.250/ui/ozone/platform/wayland/host/wayland_tablet_tool.cc)
procesa `down`, `up` y presión. Esto explica una diferencia de capacidad
entre ambos runtimes, independientemente del editor. Falta confirmar la
entrega física de eventos al DOM en cada variante.

En la sonda de Electron 43, la misma conexión que creó la ventana hizo
`bind` y `get_tablet_seat`. La traza del 8 de diciembre de 2026 registra el
`proximity_in` en su superficie y tres pares `down`/`up`, con 80 mensajes
de presión de la herramienta asociada a `XP-Pen Pen`. En Electron 33 el
`bind` solo apareció en la conexión auxiliar, sin eventos de herramienta
para la ventana. La traza de Electron 43 demuestra recepción en el
protocolo Wayland; por sí sola no demuestra un clic DOM ni escritura.

Bajo XWayland la ruta a probar es XInput2. Una consulta local `XIQueryDevice`
en `DISPLAY=:1` confirmó `xwayland-tablet stylus:1` y `eraser:1` con el eje
`Abs Pressure` de 0 a 65535. Esto confirma que el eje está expuesto, no que
Chromium reciba el contacto físico. `hyprctl -j clients` confirmó
`xwayland: true` para `--ozone-platform=x11` y `false` para
`--ozone-platform=wayland`. Ambos argumentos aparecieron en el `argv` de
Electron y ambos backends pasaron el mismo humo con eventos sintéticos.

### Qué hace Lorien

El [pincel de Lorien 0.6.0](https://github.com/mbrlabs/Lorien/blob/v0.6.0/lorien/InfiniteCanvas/Tools/BrushTool.gd)
inicia y termina el trazo con `InputEventMouseButton` primario y lee
`InputEventMouseMotion.pressure` durante el gesto. Su binario usa el
[backend X11 de Godot 3.5.3](https://github.com/godotengine/godot/blob/3.5.3-stable/platform/x11/os_x11.cpp),
que consulta dispositivos XInput2, normaliza el valuador de presión y lo
expone al programa. Que el tipo de Godot se llame `MouseMotion` no significa
que haya perdido la presión. Lorien no depende de los Pointer Events de
Chromium ni deduce el comienzo del trazo del movimiento.

### Reportes comparados

- [Electron #43821](https://github.com/electron/electron/issues/43821):
  Electron 31.4.0 en Wayland nativo de GNOME, sin eventos de puntero ni de
  ratón del lápiz. Se cerró remitiendo a [Chromium #40282832](https://issues.chromium.org/issues/40282832);
  el cierre no documenta un arreglo de Electron 31. El tracker de Chromium
  pidió iniciar sesión; la comparación se hizo con código fuente versionado.
- [niri #2285](https://github.com/niri-wm/niri/issues/2285): XP-Pen podía
  usarse fuera de Logseq pero no pulsar sus controles. Un comentario propone
  XWayland y el cierre atribuye el problema tentativamente a XWayland. El
  hilo no confirma qué backend usaba la ventana que fallaba ni una solución
  reproducida por la persona que reportó.
- [Hyprland #9878](https://github.com/hyprwm/Hyprland/discussions/9878):
  errores de clic, foco y emulación en 0.48.1 para distintos clientes. Se
  informó mejora con [#10110](https://github.com/hyprwm/Hyprland/pull/10110)
  en 0.49, con otros casos pendientes. No equivale a un diagnóstico de la
  versión 0.57.2 observada aquí.

## Diferencias de la migración corregidas

Se reforzaron estos casos en el renderer:

1. **Filtro por `target`.** Se comprueba la posición de eventos dirigidos a
   `body`/`html` con `elementFromPoint`. Así se excluyen la interfaz flotante y
   la superficie de solo lectura. El caso se probó con eventos sintéticos;
   pendiente saber si el lápiz real usa esos destinos.
2. **`getCoalescedEvents()` sin protección.** Podía devolver `[]` (caso normal en `pointerdown`)
   o lanzar; el `catch` no existía. Ahora una función única decide las muestras
   (`src/core/pointer-samples.ts`) con respaldo al propio evento.
3. **Sin captura de puntero.** El trazo dependía de que el lápiz no saliera de la ventana. Ahora
   la superficie captura el puntero al empezar, lo libera al terminar y cierra el trazo si la
   captura se pierde, la ventana pierde foco o el documento se oculta.
4. **Trazo sin dueño.** Cualquier `pointerup` podía cerrar el trazo de otro puntero. Ahora el
   trazo recuerda su `pointerId` y solo él lo extiende o lo cierra.
5. **Tipo de puntero como filtro durante el trazo.** Un cambio de `pointerType` a mitad de
   gesto cortaba el trazo. Ya no se filtra por tipo a mitad: manda la captura y el `pointerId`.
6. **Botones.** El botón primario inicia trazo. Para lápiz se admite también
   `button=-1` si hay contacto. El botón de barril no inicia una línea.
7. **Hover.** Tanto el lápiz como el dispositivo identificado como ratón
   necesitan el bit de botón principal o presión positiva para aportar puntos.
8. **Presión.** Se conserva la real (`0 < p ≤ 1`); solo se usa `0.5` cuando el dispositivo no
   informa presión. La presión 0 se trata como "sin dato", para que los controladores que solo
   rellenan ceros no generen trazos de anchura cero. Una presión constante de
   `0.5` no se distingue del valor neutro de Pointer Events.

Tabletas identificadas como ratón por su controlador: `isDrawingPointer` acepta `pen`, `mouse`
y cualquier tipo vacío o desconocido; solo `touch` navega.

## Decisión de plataforma

`scripts/launch.mjs` elige el backend antes de que Chromium arranque (`--ozone-platform` se lee
durante la inicialización, así que `app.commandLine.appendSwitch` en `main` llega tarde: se
comprobó que con `appendSwitch('ozone-platform','x11')` la ventana seguía en Wayland).

- Sin elección explícita se conserva la selección automática de Electron.
- `AETHER_OZONE_PLATFORM=x11` fuerza XWayland como alternativa de diagnóstico.
- `AETHER_NATIVE_WAYLAND=1` o `AETHER_OZONE_PLATFORM=wayland` → Wayland nativo, para comparar.
- `--ozone-platform=…` en la línea de órdenes siempre gana.
- El registro de arranque imprime versiones, opción Ozone y `process.argv`.
  El compositor confirma el backend efectivo.

Se descartó forzar XWayland por defecto hasta probar físicamente el estado del
lápiz y su presión en ambos modos.

## Modo de diagnóstico de entrada

`npm run debug:input` (o `AETHER_INPUT_DEBUG=1`) abre el panel antes de que el
editor pueda consumir eventos. También se activa con `Ctrl+Shift+D`. Conserva
los últimos 20 eventos discretos y 4 decisiones del editor por separado. El
movimiento actualiza dos líneas (puntero y ratón) y no desplaza el historial.
El panel muestra:

- `down/move/up/cancel`, `gotpointercapture`, `lostpointercapture`;
- `pointerType` (`(sin tipo)` si viene vacío), `pointerId`, `button/buttons`, `pressure`;
- coordenadas de cliente, número de muestras coalescidas (`co=`) y estado de captura (`cap=`);
- `tgt=`: elemento que recibió el evento;
- rango de presión positiva observada desde que se habilitó o limpió el
  registro; un ratón puede aportar el valor neutro `0.5`;
- `trusted=`: marca `isTrusted` de Chromium; por sí sola no distingue un
  periférico físico de un evento inyectado por Electron en una prueba;
- líneas `>>`: motivo de descarte ("fuera de la superficie", "botón 2", "sin contacto",
  "punto descartado por el motor: no hay trazo activo", "trazo vacío…") o de aceptación.

Cómo interpretarlo con la XP-Pen:

| Lo que se ve | Significado |
| --- | --- |
| No aparece ninguna línea al tocar, pero sí con el ratón | El lápiz no llega al renderer como evento de puntero en ese modo; comparar con el otro backend. |
| Aparece `pointerdown pen … tgt=body` y no se dibuja | Revisar la decisión de superficie y la posición. |
| Aparece `pointerdown … / >> down aceptado` y `>> trazo vacío` | El evento llega y el motor no recibe puntos: revisar `co=` y presión. |
| Aparecen `pointermove … p0.000 b-1/0` sin transición, al apoyar la punta | El DOM solo ve movimiento sin contacto; comparar backend y runtime. |

## Sonda independiente

La sonda arranca en un proceso Electron separado con un perfil temporal y dos
botones HTML. Registra eventos de puntero y ratón en captura global dentro de
la ventana. No abre la biblioteca, no crea un lienzo ni carga el editor.

```bash
npm --prefix /mnt/LinuxData/Dev/aether-ink run dev:wayland -- --input-probe
npm --prefix /mnt/LinuxData/Dev/aether-ink run dev:x11 -- --input-probe
```

Como control adicional, después de compilar se puede usar el mismo binario
Electron del paquete local de Obsidian con la misma sonda:

```bash
/usr/lib/electron43/electron /mnt/LinuxData/Dev/aether-ink/scripts/input-probe.cjs --ozone-platform=wayland
```

Prueba por ventana: pulsar una vez con el ratón, presionar `R` para limpiar y
apartar el ratón. Acercar el lápiz sin tocar, pulsar el botón con la punta,
arrastrar en blanco variando la presión y levantar. Anotar el contador y si
hay `pointerdown`, `pointerup`, `mousedown`, `mouseup` y presión variable.
Repetir en cada modo; `hyprctl -j clients` y el título de la ventana distinguen
el backend real y el runtime. La sonda también imprime las transiciones
discretas como `[entrada]` en la terminal, sin inundarla con movimientos.

### Decisión según la prueba física

- Si Electron 33 por XWayland recibe el contacto y Aether Ink permite escribir
  y pulsar controles en ese modo, usar la opción de arranque
  `AETHER_OZONE_PLATFORM=x11` y valorar exponerla en Ajustes. El arranque
  automático sigue siendo el predeterminado hasta verificarlo.
- Si la sonda 33 falla por ambos modos y la 43 funciona, probar Aether Ink
  completo con ese Electron antes de cambiar la dependencia del proyecto.
  La compilación actual pasó el humo en Electron 43 tanto en Wayland como
  en XWayland usando el ejecutable del sistema.
- Si ambas versiones fallan, aislar el nivel nativo: ventana GTK4 Wayland con
  [`GtkGestureStylus`](https://docs.gtk.org/gtk4/class.GestureStylus.html)
  (`down`, `up`, `motion`, eje de presión) y ventana X11 que registre los
  `XI_ButtonPress`/`XI_ButtonRelease` y valuadores de `XI_Motion`. Comparar
  esos registros con `WAYLAND_DEBUG=1` y la sonda Electron. GTK4 y XInput2
  están disponibles localmente; las pruebas de contacto nativo están
  pendientes. En Wayland una ventana GTK aparte solo recibe la entrada
  de su propia superficie: no es un puente directo al lienzo Electron.
  Leer `evdev` en producción implicaría permisos, filtrado por foco y
  mapeo/calibración por dispositivo; no es el primer recurso.

## Verificado

| Comprobación | Resultado |
| --- | --- |
| La conexión Wayland nativa de la ventana no muestra `bind` de `zwp_tablet_manager_v2` | Sí, con `WAYLAND_DEBUG=1` |
| Hyprland anuncia la tableta y el protocolo | Sí |
| Backend de cada ventana | Sí, `hyprctl -j clients` confirma Wayland nativo y XWayland |
| La tableta llega por XWayland (XInput2) | Sin verificar físicamente en Aether Ink |
| `AETHER_OZONE_PLATFORM`/argumento llega al proceso | Sí, visible en el registro de arranque |
| Botón HTML y retención de eventos tras 100 movimientos | Sonda automatizada en Electron 33 y 43, Wayland y XWayland; clic inyectado y cancelación DOM, no prueba física |
| Contacto, liberación y presión en Wayland | Registrados en el protocolo de la sonda Electron 43; conversión a DOM sin verificar físicamente |
| Trazo de lápiz enrutado a la raíz dibuja | Sí, humo (`strokesDrawn:2`) |
| Botón de barril no inicia trazo | Sí, humo |
| Panel de diagnóstico, hover, presión y cierre por ID | Sí, `debugOk:true`, `penOk:true` en ambos backends |

## Pendiente (prueba manual con la XP-Pen)

Sin verificar; no se afirma que funcionen:

1. Trazos lentos y rápidos, y puntos individuales (un toque sin desplazamiento).
2. Presión variable: el grosor cambia al apretar y `p=` se mueve entre 0 y 1.
3. Levantar y volver a apoyar el lápiz: un trazo nuevo por contacto, ninguno partido.
4. Movimiento del lápiz sin contacto: no debe dibujar ni alargar el trazo.
5. Borrador de goma y selección con el lápiz.
6. Zoom (`Ctrl`+rueda) y paneo (`Espacio`+arrastre) con el lápiz y con el ratón.
7. Persistencia: cerrar, reabrir y comprobar que los trazos siguen ahí.
8. Comparación Wayland nativo / XWayland con el panel de diagnóstico abierto.

Tras localizar el camino que entrega contacto en la sonda, comprobar en la
aplicación que la punta puede tanto dibujar como pulsar controles. Arrancar
cada modo en orden y cerrar la primera ventana antes de iniciar el segundo.

```bash
AETHER_INPUT_DEBUG=1 npm --prefix /mnt/LinuxData/Dev/aether-ink run dev:wayland
AETHER_INPUT_DEBUG=1 npm --prefix /mnt/LinuxData/Dev/aether-ink run dev:x11
```

Para confirmar directamente el candidato Electron 43 en Wayland, usar la
compilación actual con una biblioteca nueva:

```bash
AETHER_USER_DATA="$(mktemp -d /tmp/opencode/aether-43.XXXXXX)" \
  AETHER_INPUT_DEBUG=1 \
  /usr/lib/electron43/electron /mnt/LinuxData/Dev/aether-ink --ozone-platform=wayland
```

El primer arranque interactivo con Electron 43 apareció en `hyprctl` como
Wayland nativo y terminó con la pizarra temporal vacía, sin confirmación de
la prueba física. Chromium registró un aviso de incompatibilidad de Vulkan
con Wayland también durante el humo que sí abrió, dibujó y guardó; ese aviso
no explica por sí solo el fallo de entrada.
