# Blackboard: Espacio con selección y toolbar al crear notas

Base funcional: Cornell `6b44993fae0c01705ffa33ada5d924b4f8d7ee35`. Rama local
`fix/blackboard-selection-toolbar`, en un worktree separado. Las correcciones de esta fase
no toman como base `5453b2a`.

## Espacio con selección

En la vista independiente, la rama de selección recibía `pointerdown` y retornaba antes
del pan con Espacio. Eso podía iniciar un marco o transformar un grupo seleccionado. Los
embeds no tenían pan temporal. Además, el manejador anterior armaba Espacio antes de
comprobar el foco.

Las superficies resuelven el pan de Espacio antes de entregar el puntero a las herramientas.
Usan `DrawingEngine.panBy`, que cambia el viewport. La tecla y el puntero se gestionan por
separado: soltar Espacio detiene el movimiento y el gesto conserva su puntero hasta que se
suelta. La pérdida de foco, la cancelación, la pérdida de captura y el cambio de superficie
limpian el gesto. En Canvas el delta se convierte de píxeles de pantalla a píxeles de la
superficie. Los campos de texto y CodeMirror conservan el uso normal de Espacio.

Las regresiones despachan eventos DOM contra la vista independiente y los embeds Markdown y
Canvas. Comprueban captura y liberación del puntero, selección agrupada intacta, coordenadas,
historial y ausencia de guardado, las dos órdenes de liberación, modal, cambio de pestaña y
retorno a selección. Las pruebas existentes cubren pan por rueda/táctil, lápiz, borrador y
zoom. `ScrubbyZoom` no se modifica.

## Toolbar al crear una nota

`file-open` escondía la toolbar de inmediato. Una llamada posterior a `layout-change` o la
verificación diferida podía habilitarla mientras la hoja seguía anunciando la vista anterior.
Por separado, la toolbar volvía a resolver la vista por `.mod-active`, que podía seguir
marcando otro panel aunque el workspace ya hubiera elegido uno nuevo.

La intención de abrir Markdown se conserva por ventana hasta que la nota correspondiente
está en la vista activa o un nuevo `file-open` la sustituye. La toolbar obtiene esa vista del
enrutado del workspace y enlaza únicamente una superficie visible dentro de ella. Se conserva
la verificación diferida de un solo turno que ya existía. Canvas conserva sus controles y la
pastilla cuando no hay un dibujo. Cornell ya ocultaba la toolbar global en Markdown,
incluidas notas con embeds; el embed sigue siendo interactivo.

Las regresiones simulan el orden del botón nativo (`file-open` → `layout-change` y
verificación antes de cambiar la vista), en la misma pestaña y en una nueva. También cubren
notas existentes, retorno y alternancia rápida, una pizarra nueva en panel dividido, cierre de
hoja, modal, superficies ocultas/desconectadas y una ventana desprendida con Canvas.

## Validación manual pendiente

Ejecutar solo después de autorizar el candidato, en un vault temporal con dos pizarras de
prueba y una nota con embed. No usar las pizarras del incidente anterior.

1. Elegir `V`, seleccionar un grupo y arrastrar con Espacio encima del grupo y en una zona
   vacía. Soltar tecla y botón en ambos órdenes. El grupo sigue seleccionado; comprobar
   contenido y hash antes y después de gestos que solo naveguen.
2. Repetir con rueda, trackpad, `Z`, lápiz y borrador de prueba. Cambiar de pestaña y abrir un
   modal durante un pan. Al volver, comprobar que se puede seleccionar sin reiniciar.
3. Repetir en un embed Markdown y en un nodo Canvas, también con Canvas ampliado. Escribir
   espacios en Live Preview, en modo fuente, en un campo de texto y en un modal.
4. Desde una pizarra, crear una nota con el icono nativo. Alternar con Markdown existente,
   abrir y cerrar pestañas, dividir un panel, crear otra pizarra y repetir en un popout.
   Verificar a qué dibujo responde el control y que el Canvas sin dibujo conserva su pastilla.

Las pruebas automatizadas aproximan el orden de eventos de Obsidian. El botón nativo, la
captura real de Electron y los eventos del gestor de ventanas quedan **Sin verificar**.
