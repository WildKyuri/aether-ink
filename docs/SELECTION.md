# Fase 1.6 — Selección y edición vectorial

Base de comparación: `c70c36b`, compilada en un directorio independiente
con Electron 43.8.9 y 47 pruebas aprobadas.

## Auditoría

Las copias de solo lectura de Caelestia-Ink (`faa160d`) y
Caelestia-Ink-Selection-Toolbar aportan la referencia. La variante de
selección usa `src/presentation/selection-controller.ts` y
`src/domain/selection-geometry.ts`: marco rectangular, grupos y ajuste
por esquinas; no se encontró lazo. Aether ya usa un controlador con
dueño del puntero, navegación temporal y transformación de vista
previa sin editar puntos hasta soltar. Conserva un registro de historial
por gesto, recupera archivos `.blackboard` y reutiliza el OCR.

| Área | Hallazgo y decisión |
| --- | --- |
| Selección | El clic era un marco sin área y acertaba a cajas completas; los tiradores podían ocupar toda la selección de un punto. Usar hit-test de trayectoria y un mínimo visual para el marco. |
| Grupos y atajos | Ya hay grupos, duplicados y un portapapeles compartido por el editor; Shift solo añadía y faltaban los atajos de grupos. Mantener IDs y estilo por trazo, y completar gestos y comandos. |
| Paneo | `SpacePan` ya se antepone a la selección y modifica la vista. Cubrirlo con regresión sobre tinta seleccionada. |
| Menú | Ya ofrece operaciones vectoriales y conversión a Markdown; faltaba eliminar y el acceso se extendía al lienzo entero con una selección activa. |
| Rendimiento | Movimiento y escala usan un transform temporal. Al confirmar un movimiento se crean objetos nuevos; la caché por objeto recalcula contornos equivalentes y puede expulsar los anteriores antes del undo. La retícula espacial se sincroniza al primer uso y el guardado va por la ruta existente. |

## Uso

- `V` selecciona por clic o marco rectangular. `L` alterna el lazo
  desde Selección; también se puede activar desde la barra. Las áreas
  cuentan los trazos que cruzan el borde. Si se toca un miembro de un
  grupo, se trabaja con todos sus integrantes.
- `Shift` alterna la selección de los trazos o grupos alcanzados con
  clic, marco o lazo. Arrastrar dentro del marco mueve la selección;
  las esquinas la escalan de forma proporcional. Los tiradores miden
  8 píxeles CSS incluso al alejar el zoom.
- `Esc` deselecciona o cierra primero el menú contextual. `Espacio`
  activa el paneo temporal y conserva la selección, el documento y
  el historial. Al soltar, vuelve la herramienta activa.
- `Ctrl+C` copia, `Ctrl+X` corta, `Ctrl+V` pega, `Ctrl+D` duplica,
  `Ctrl+G` agrupa, `Ctrl+Shift+G` desagrupa y `Supr` elimina.
  `Ctrl+Z` deshace; `Ctrl+Y` y `Ctrl+Shift+Z` rehacen. No hay conflicto
  con `Ctrl+Shift+D` (diagnóstico) ni con `Ctrl+Shift+O` (OCR).
- El botón derecho sobre el marco abre el menú de edición y conversión
  de la selección. Los atajos vectoriales no se toman en diálogos ni
  en campos de escritura, incluida la vista previa Markdown.

## Decisiones de rendimiento y límites

- El portapapeles de Aether comparte los puntos publicados e inmutables
  mientras contiene una copia. Pegar y duplicar sí generan puntos,
  IDs de trazo e IDs de grupo independientes; mantienen presión,
  opacidad y perfil de escritura. Funciona entre documentos de la
  misma ventana, incluidos cambios de documento desde la biblioteca.
- Una traslación genera coordenadas absolutas para guardar y para el
  índice, pero el renderer reutiliza el contorno de origen. Las
  referencias de render son internas, no forman parte del archivo.
  Deshacer y rehacer usan las versiones de puntos registradas en el
  historial; no vuelven a desplazar los puntos. Escalar consolida la
  geometría y su grosor usando el motor del trazo.
- El índice espacial conserva su sincronización diferida. La caché
  de límites reutiliza los límites trasladados y la caché de contornos
  sigue acotada. La selección por área aplica un filtro de caja antes
  de comprobar las trayectorias.
- El hit-test usa la trayectoria guardada y el semigrosor nominal,
  con tolerancia de pantalla para el clic. El lazo sigue la trayectoria
  registrada del puntero; el contorno visible de la tinta y su presión
  no se recalculan para seleccionar.
- Las transformaciones masivas conservan el guardado atómico y las
  copias de recuperación. Duplicar una pizarra grande aún duplica el
  volumen que hay que escribir. Pegar en otro documento puede necesitar
  construir los contornos en frío.

## Mediciones

Electron 43.8.9 y RTX 2060. Valores p95 de intervalo de fotograma,
en ms, del build base al actual. Deshacer y rehacer corresponden
al movimiento masivo. Una pasada válida por combinación:

| Trazos | Backend | Raster | Deshacer | Rehacer | Duplicar | Pegar |
| ---: | --- | --- | ---: | ---: | ---: | ---: |
| 3.000 | Wayland | GPU | 16,7 → 16,7 | 16,7 → 16,7 | 100,0 → 16,7 | 83,3 → 16,8 |
| 3.000 | XWayland | GPU | 16,8 → 16,7 | 16,7 → 16,8 | 83,4 → 16,7 | 100,1 → 16,7 |
| 3.000 | Wayland | Software | 16,7 → 16,7 | 16,8 → 16,7 | 100,1 → 16,6 | 100,0 → 33,4 |
| 3.000 | XWayland | Software | 16,7 → 16,7 | 16,7 → 16,8 | 83,4 → 33,4 | 100,0 → 33,4 |
| 6.000 | Wayland | GPU | 116,6 → 16,7 | 116,7 → 16,7 | 200,0 → 50,0 | 183,4 → 50,0 |
| 6.000 | XWayland | GPU | 116,7 → 16,7 | 133,4 → 16,7 | 200,2 → 50,0 | 183,4 → 33,3 |
| 6.000 | Wayland | Software | 116,6 → 16,6 | 100,0 → 16,6 | 200,0 → 50,0 | 183,3 → 50,0 |
| 6.000 | XWayland | Software | 116,8 → 16,7 | 116,6 → 16,6 | 200,2 → 50,0 | 183,5 → 50,1 |

En Wayland acelerado y 6.000 trazos, el despacho de copiar pasó de
31,0 a 0,8 ms, y el de duplicar, de 54,6 a 37,9 ms. El guardado de
12.000 trazos tras duplicar tardó 879 → 943 ms. Con 3.000 trazos,
copiar pasó de 10,1 a 0,9 ms y duplicar, de 24,8 a 19,0 ms.
La huella vectorial final coincidió entre ambos builds en cada par
comparable, incluidos orden, coordenadas y presión.

El arrastre de 6.000 trazos sigue saltando fotogramas: en la pasada
final de Wayland acelerado, el p95 subió de 33,4 a 50,1 ms mientras
la CPU del renderer bajó de 540 a 390 ms. En XWayland acelerado quedó
en 33,4 ms. El escalado y su historial aún pueden tardar un intervalo
de unos 117 ms en 6.000 trazos: son dos geometrías distintas y sus
contornos pueden desbordar juntos el presupuesto de caché.

## Regresión y diagnóstico

- `npm run check`: 51 pruebas, tipos y compilación. Las regresiones
  nuevas cubren selección de puntas y grupos con ratón y lápiz,
  marco/lazo, paneo sin entradas de historial, límites indexados
  antes y después de mover, presión, perfil, pegado entre documentos
  y atajos fuera de campos y diálogos.
- El primer humo consultó el archivo con una apertura adicional y
  reemplazó el token de guardado que tenía el editor. La verificación
  gráfica de `V`, lazo, menú, paneo, duplicación y deshacer se ejecuta
  antes de esa apertura. El banco comprueba las inserciones en disco.
- Humo y reapertura aprobados con `opencode-gui` en Wayland y
  XWayland, con GPU y por software. En un primer reinicio XWayland
  se recuperaron los documentos y el estado de la barra, pero la
  lectura de su posición se adelantó al layout. Se volvió a comprobar
  la posición tras darle un margen acotado al ajuste de ventana.
- Dos arranques de la base Wayland por software con 6.000 trazos
  no recibieron fotogramas en el workspace aislado. En el par de la
  tabla se desactivó la suspensión por visibilidad en ambos builds
  mediante `BENCH_KEEP_VISIBLE=1`, solo en la ventana de medición.

## Repetir la medición

```bash
root=/mnt/LinuxData/Dev/aether-ink
npm --prefix "$root" run check
opencode-gui status
log=$(mktemp /tmp/opencode/aether-selection.XXXXXX)
opencode-gui run -- /usr/bin/env TMPDIR=/tmp/opencode BENCH_SELECTION=1 BENCH_BOARD=large BENCH_LOG="$log" \
  /usr/bin/bash -c 'exec "$@" >"$BENCH_LOG" 2>&1' _ \
  "$root/node_modules/electron/dist/electron" "$root/scripts/benchmark.cjs" \
  --ozone-platform=wayland --disable-backgrounding-occluded-windows \
  --disable-renderer-backgrounding --disable-background-timer-throttling
```

`BENCH_BOARD=medium` usa 3.000 trazos; `large`, 6.000. Para la base,
compilar `c70c36b` en un directorio independiente y añadir
`BENCH_ROOT` con la ruta al build. Para XWayland cambiar el argumento
a `--ozone-platform=x11`. En ambos backends se puede añadir
`--disable-gpu --disable-gpu-compositing --disable-accelerated-2d-canvas`;
las opciones solo afectan la prueba. `SETUP` registra el backend y los
modos de Canvas 2D y rasterización; `PHASE` registra los tiempos.

El mismo programa selecciona toda la pizarra, mueve, deshace, rehace,
copia, duplica, pega, vuelve a seleccionar y escala. Comprueba recuentos
de trazos y muestras y que las operaciones de escritura cambian el
archivo. Las métricas vienen de entrada sintética y de fotogramas de
Chromium en un viewport de 1.440 × 900; no representan latencia física.

## Pruebas físicas pendientes

En Wayland nativo con la XP-Pen Star 06, repetir la selección del mismo
punto, acento y grupo con lápiz y ratón al 25 %, 100 % y 200 %. Probar
marco, lazo, Shift y el tirador de un trazo pequeño. Con una selección
activa, desplazar con Espacio y comprobar que permanecen seleccionados
los mismos trazos y que `Ctrl+Z` deshace la última edición vectorial.
Repetir en la laptop con gráficos integrados, pendiente de acceso.
