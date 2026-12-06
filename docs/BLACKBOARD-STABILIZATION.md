# Estabilización de Blackboard — 2026-12-05

Base instalada: `6b44993fae0c01705ffa33ada5d924b4f8d7ee35`. La validación manual de Cornell
reportada por el usuario fue **60/63 aprobadas, 0 fallidas, 3 pendientes de YAML inválido**.
Los tres escenarios pendientes tienen regresión automatizada. El usuario también confirmó
persistencia anterior, OCR completo y por selección, Cornell, Canvas, embeds y PDF.

## Diagnóstico y correcciones

| Síntoma | Causa comprobada y corrección |
| --- | --- |
| V + Espacio no desplaza | La selección consumía `pointerdown` antes del pan. `ScrubbyZoom` reutiliza el canal actual de teclado y puntero con prioridad sobre selección. Espacio solo se arma en la superficie activa, fuera de campos editables. Al soltar Espacio termina el pan; el arrastre original no se convierte en una selección. |
| Avisos de cambios en disco | `modify` podía leer bytes originales no canónicos o los de una escritura propia todavía en curso mientras otra superficie tenía una revisión local más nueva. `DocumentStore` compara bytes exactos: última versión conocida y revisión en vuelo. Si la lectura cruza una escritura confirmada, solicita una lectura nueva. Una restauración externa a bytes históricos sigue siendo un cambio externo. |
| Riesgo al confirmar el conflicto | La advertencia anterior dejaba activo el guardado. `ObsidianDrawingRepository` compara identidad y bytes dentro de `Vault.process`. Ante conflicto conserva el archivo externo y guarda los cambios locales como snapshots separados. Reabrir en la misma sesión reutiliza la copia local; después de reiniciar se abre la versión en disco y la otra se recupera manualmente. |
| Toolbar en nota nueva | Los eventos podían volver a consultar la vista Blackboard saliente antes de que la nota Markdown se materializara y usar una superficie de respaldo. `main.ts` mantiene la intención de apertura y `GlobalToolbar` queda ligada a la vista concreta de su ventana. Se conserva la píldora colapsada configurable de Canvas cuando no hay superficie. |
| Interacción tras restaurar | Se reprodujo una pérdida de finalización al recibir `blur` sin `pointerup` y una pizarra que quedaba sin adjuntar después de `clear`. Se liquida la entrada pendiente, se revierte solo la transformación de selección sin confirmar y se preservan los trazos ya tomados. El foco o la visibilidad revalidan tamaño y repintado; una pizarra visible despejada se readjunta al documento canónico. No se ha confirmado que estos sean todos los disparadores de Hyprland. |
| Trabajo redundante | La entrada de embeds reutiliza el rectángulo usado para recorte; el resize cero o repetido no reajusta el embed. Canvas sustituye los tres sondeos post-inserción por el observador existente, planifica montajes en el RAF de la ventana propietaria y cancela RAF, temporizadores y observador al desmontar. Un `modify` de una pizarra cerrada no la lee para reconciliar; su apertura sigue leyendo disco. |

Se mantienen la cola serializada por documento, coalescencia, checkpoints de cierre y suspensión,
protección de archivos ilegibles y prohibición de recrear archivos eliminados. La comparación en
`Vault.process` protege contra cambios observables antes de escribir. No es un bloqueo frente a
procesos externos al vault ni una garantía de `fsync` o transacción física.

### Recuperar un conflicto sin tocar la versión externa

1. Copiar el archivo `.blackboard` en disco a una ruta nueva de trabajo.
2. Localizar el registro `*.conflict.[01].json` en
   `/mnt/workspace/OBSIDIAN/.obsidian/plugins/blackboard/recovery`. Identificar la ruta exacta
   mediante `path` y el registro más reciente mediante `savedAt`.
3. Extraer `content` a una **ruta nueva** con extensión `.blackboard`; comparar ambas copias
   en un vault temporal. Los slots de conflicto no se cargan automáticamente sobre archivos válidos.
   Si falla el snapshot, aparece otro aviso y la versión local sigue en memoria: mantener abierta
   la pizarra mientras se comprueba la recuperación.

## Rendimiento

Comparación con Node 24.22.3 y jsdom, renderer y `perfect-freehand` reales; Canvas sin rasterización,
GPU ni proceso Electron. Documento sintético: 300 trazos de 40 puntos, selección de 50 trazos.
Cinco calentamientos y 20 repeticiones por operación. En la tabla se indica la mediana de tiempo
transcurrido / CPU de proceso en ms. Dos mediciones de reposo de 500 ms por build, una con pizarra
abierta y otra después de destruir el motor; RSS incluye Node, jsdom y heap residual.

| Operación | Base | Candidato | Observación |
| --- | ---: | ---: | --- |
| Dibujo de un trazo (40 puntos) | 3,209 / 3,499 | 2,858 / 3,199 | 120 solicitudes de RAF en 20 muestras en ambos |
| Mover selección y pintar | 2,781 / 2,683 | 2,677 / 2,610 | 20 RAF en ambos |
| Pan y pintar | 2,652 / 2,466 | 2,476 / 2,461 | 20 RAF en ambos |
| Zoom y pintar | 2,507 / 2,408 | 2,368 / 2,357 | 20 RAF en ambos |
| Cargar, pintar y cerrar | 5,706 / 5,594 | 5,299 / 5,372 | 20 RAF en ambos |
| 500 eventos de coordenadas en embed | 0,026 / 0,031 | 0,027 / 0,033 | 1.000 → 500 lecturas de rectángulo; coordenadas iguales |
| Reposo con pizarra | 1,625 ms CPU / 289,6 MiB | 1,660 ms CPU / 291,3 MiB | 0 RAF nuevos |
| Reposo tras cerrar pizarra | 0,469 ms CPU / 289,6 MiB | 0,257 ms CPU / 291,3 MiB | 0 RAF nuevos |

Los tiempos son orientativos; no justifican afirmar una mejora de CPU, RSS o GPU de Obsidian.
Sí se comprobó la reducción de lecturas, la liberación de tareas al desmontar Canvas y que
cada documento de ventana comparte tres listeners de ciclo de vida (visibilidad, foco, pérdida de
foco), en lugar de listeners de pérdida de foco y visibilidad por superficie. Cada superficie conserva
sus rutas de entrada. No se midió latencia de display, stylus ni tiempo de cambio de nota en Electron.

OCR: `ConversionController.start` es el punto de entrada de acciones explícitas y carga el motor a
demanda. Con reconocimiento desactivado o un endpoint inaccesible simulado no se carga el motor al
iniciar o navegar. El proceso Ollama del sistema estaba presente (~43 MiB RSS, `ps` mostró 0,0 % CPU),
lo cual no mide peticiones del plugin ni inferencias. Se conservan las pruebas de transporte, timeout,
reintentos y cancelación lógica: `requestUrl` puede seguir en curso en el servidor tras cancelar la
espera local. No se lanzó una inferencia real ni se midió GPU.

## Verificación y entrega

- Antes: 962 pruebas en 43 archivos. Candidato: 980 en 43 archivos con Node 24.22.3.
- Typecheck, build, ESLint (0 errores, 12 avisos heredados), `git diff --check` y scan aprobados.
  `CSS_IMPORTANT_COUNT=0`, `BARE_DOCUMENT_COUNT=0`. No se encontró detector de secretos configurado.
- Los controles añadidos dieron dos fallos de persistencia y siete de UI/ciclo de vida al probarlos
  sobre la base. La primera ejecución de línea base coincidió con la creación de pruebas rojas;
  se repitió desde un archivo limpio de Git. También se corrigieron fixtures de vistas desconectadas,
  resizes sin cambio real y el contrato de inserción Canvas al centralizar la observación.
- Artefactos y restauración: usar `README-RESTORE.md` del nuevo respaldo. En una futura instalación
  autorizada, cerrar Obsidian, respaldar el plugin instalado y registrar hashes del vault; sustituir
  solo `main.js` si el hash de `styles.css` sigue coincidiendo. No copiar configuración ni restaurar
  pizarras automáticamente.
- Pendiente en Arch/Hyprland: en una pizarra de prueba, alternar `SUPER+3`, minimizar/restaurar,
  cambiar de pestaña y usar una ventana desprendida (cada caso por separado). Repetir con selección
  y un trazo interrumpido, Canvas, embed y pantalla dividida; comprobar coordenadas, selección,
  archivos y ausencia de superficies duplicadas. Crear nota y pizarra con el icono propio de cada
  función, y probar un conflicto controlado con una copia externa en un vault temporal.
- Pendientes independientes: `aligned`, ocultación visual de marcadores, separación semántica de
  párrafos/títulos/fórmulas, selector visual de colores, tamaño con Alt + movimiento horizontal,
  portapapeles de imágenes y atomicidad física entre archivos.
