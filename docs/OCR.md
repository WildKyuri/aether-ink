# Fase 2.0 — OCR, selección y vista previa

Base: `f687cc1` (Fase 1.6 cerrada, 51 pruebas). Electron 43.8.9 se mantiene.
El OCR es opcional: sin Ollama la app sigue editando, exportando y abriendo
documentos; la conversión falla con un mensaje, nunca deja el lienzo bloqueado.

## Flujo

1. `createConversionTarget` congela el archivo de trazos en el instante del
   clic. En selección usa `snapshotSelectedStrokes()`, que expande grupos y
   clona; los originales no se tocan.
2. `createRecognitionSnapshot` copia los trazos, calcula la huella SHA-256 y
   los límites del contenido.
3. `PageOcrEngine` rasteriza cada región (tinta oscura sobre blanco, margen de
   20 px) y llama a `window.aether.ocr.run` con `requestId`.
4. El proceso principal valida origen, PNG y tamaño, consulta `/api/tags` y
   llama a `/api/chat`. La petición viaja con `AbortSignal`.
5. El ensamblador convierte texto, matemáticas y gráficos a Markdown; los
   gráficos conservan su SVG.

La página completa se parte por espacios en blanco (`pageOcrRegions`), sin
cortar ni duplicar trazos: como máximo 30 regiones de altura cercana a 1,4
veces el ancho. Si una región falla, se marca `unknown` y se informa en
avisos; nunca se presenta como transcripción completa.

## Origen de Ollama

`ollamaOrigin()` acepta:

- `http://127.0.0.1`, `http://localhost` y `http://[::1]`;
- cualquier origen `https://`.

Rechaza HTTP remoto, credenciales, query, hash y rutas distintas de vacío o
`/v1`. El renderer nunca habla con la red: todo pasa por IPC tipado.

## Cancelación y errores

- `ocr.run` acepta `requestId`; `ocr.cancel` aborta solo esa petición.
- Cancelar en la vista previa aborta el `fetch` en curso y no deja peticiones
  huérfanas en Ollama.
- Respuesta vacía, JSON inválido, `done:false`, `done_reason:"length"`, PNG no
  válido o imagen mayor de 32 MB se rechazan explícitamente.
- Un fallo de red o HTTP 5xx/429 se reintenta (1 a 3 intentos); un 4xx o una
  respuesta inválida no.
- El timeout de ajustes se aplica a cada petición.

## Vista previa

El panel OCR no es modal (`dialog.show()`): el lienzo sigue recibiendo
entrada mientras se reconoce o se revisa. Contiene:

- Markdown editable (textarea);
- renderizado con `markdown-it` y `@mdit/plugin-katex`, con LaTeX convertido a
  MathML (sin fuentes externas ni estilos inline bajo la CSP);
- comparación con la imagen procesada: miniaturas de las regiones rasterizadas;
- copiar Markdown, exportar y cerrar sin modificar el documento.

El resultado queda ligado al documento de origen. **Exportar** en la vista
previa ofrece su borrador; el botón de la cabecera ofrece los alcances del
documento activo. Los ocho últimos borradores se conservan durante la
sesión, incluidas las correcciones manuales. Cerrar el panel durante una
conversión solicita cancelar el reconocimiento. Nada se añade al lienzo.

El modelo solo transcribe lo visible: usa `[ilegible]` cuando no puede leer
y `[gráfico]` donde hay un diagrama. La agrupación de ecuaciones se decide
en el ensamblador, con el mismo prompt y modelo.

## Exportación

El diálogo separa Markdown de selección, página y cuaderno del SVG
vectorial de selección o página. Un cuaderno completo y homogéneo admite
una nota conjunta; con formatos mixtos o reconocimiento parcial se
exporta por página en orden. Al abrir el diálogo quedan fijados el texto
editado, el origen y los SVG. Si aún no hay borrador, se ofrece iniciar OCR.

El selector nativo elige la carpeta; **Guardar** inicia la escritura.
El diálogo indica la cantidad prevista, el avance, los archivos generados
y, si ocurre un fallo, las salidas completadas. **Abrir carpeta** solo
aparece después de una escritura confirmada.

`exportMarkdown` escribe la nota al final, con `link` y `wx`, para no
sobrescribir nunca un archivo existente. Si el nombre de la nota o la carpeta
de recursos ya existen, usa `nombre 2.md` y `assets-2`, y reescribe las rutas
relativas del Markdown. Los SVG se validan contra el formato que genera el
exportador vectorial (solo `path` con relleno y opacidad); cualquier marcado
ejecutable se rechaza. La carpeta debe elegirse con `export.pickFolder` en la
misma sesión.

## Frontmatter

La pizarra libre y la conversión por selección no escriben frontmatter: los
datos de origen, huella y motor se conservan en memoria. El ensamblador
anterior los serializaba como `aether_*`; además, Ollama podía generar
sus propias clases. Ollama recibe la instrucción de transcribir solo el
cuerpo y su respuesta se limpia antes de clasificarla, también cuando
hay un gráfico. Una página Cornell completa y un cuaderno Cornell
homogéneo generan únicamente `cssclasses: [cornell-note]`.

En la vista previa el frontmatter inicial se oculta porque es metadato, no
contenido; el texto del editor lo conserva y la exportación no lo recorta.

## Texto y LaTeX

El prompt exige conservar saltos de línea, unidades, mayúsculas/minúsculas,
acentos, signos, subíndices, exponentes, `\boxed` y los errores originales.
`$...$` va dentro de una oración; `$$...$$` solo para ecuaciones, matrices,
determinantes o fórmulas extensas en línea propia; nunca frases descriptivas
dentro de `$$`. Una definición se escribe `$Q=$ calor recibido`.

La validación manuscrita del 10 de diciembre confirmó el frontmatter, el OCR
por selección y la fidelidad de las operaciones. Detectó dos casos que el
ensamblador anterior dejaba intactos: definiciones dentro de `$...$` y
ecuaciones solas en un renglón con delimitadores inline.

El normalizador compartido por pizarra libre, selección y Cornell separa las
definiciones con prosa reconocible, vengan como texto simple, con `$...$` o con
`$$...$$`. Conserva la variable, incluidos subíndices, letras griegas y
prefijos como `\Delta`. Solo promueve una expresión inline a bloque si ocupa
el renglón completo y tiene una igualdad fuera de los grupos LaTeX.
Las expresiones dentro de una oración conservan su formato inline.

La detección de prosa combina varias palabras y señales del español. La
Fase 2.1.1 añade la variante real `Q = \text{calor recibido}` y
`W = \text{Trabajo realizado por el sistema}`: si todo el miembro derecho
es prosa de una definición independiente, se obtiene `$Q=$ calor recibido`
y `$W=$ Trabajo realizado por el sistema`. Las unidades, los comandos
anidados, las condiciones, matrices y funciones por partes se conservan.
El prompt y el modelo `glm-ocr:q8_0` son los mismos.

Antes:

```markdown
$$\Delta U = Q - W$$
$Q = calor recibido$
$W = Trabajo realizado por el sistema$
```

Después:

```markdown
$$
\Delta U = Q - W
$$

$Q=$ calor recibido

$W=$ Trabajo realizado por el sistema
```

## Ejemplo de salida

```markdown
## Procedimiento

Planteamos la ecuación:

$$
\frac{x+1}{2} = 3
$$

Multiplicamos por 2 y despejamos $x$. La energía se mide en J.

$Q=$ calor recibido

$$
\begin{vmatrix} a & b \\ c & d \end{vmatrix}
$$
```

## Fase 2.0.1 — Procedimientos matemáticos

**Procedimientos → Automático** intenta alinear las ecuaciones relacionadas.
**Separado** desactiva la agrupación en el siguiente reconocimiento y
conserva cualquier `aligned` que ya venga en la transcripción. El selector
vive en el panel OCR: cambiarlo no reescribe borradores ni notas exportadas.

La instantánea conserva las coordenadas de los trazos. El segmentador entrega
la caja, los IDs de trazo y el orden de cada región; en páginas altas, las
regiones se dividen por huecos verticales. Ollama devuelve el Markdown de
cada imagen, sin coordenadas por renglón. El ensamblador proyecta los trazos
de esa región en bandas horizontales sin modificar la segmentación. Un
corredor vertical entre dos columnas sigue invalidando la correspondencia.

El requisito anterior de contar exactamente las mismas bandas y renglones
bloqueaba la región completa cuando se añadían fórmulas o prosa. Ahora se
detectan candidatos consecutivos y se comprueba la geometría de cada
tramo. Con hasta tres bandas de diferencia, las posiciones plausibles deben
coincidir en la continuidad local. Una secuencia de tres o más pasos
también puede anclarse al comienzo o al final de la región cuando es el
único tramo de tinta compatible. Se conservan independientes las fórmulas
que no se enlazan al procedimiento y pueden agruparse varios procedimientos
en la misma región.

Se pueden unir ecuaciones en bloque con bandas cercanas y solapadas
horizontalmente. Además debe haber continuidad entre sus expresiones:
traslado de un término o coeficiente, sustitución explícita, o una
transformación reconocible del lado opuesto a uno que se mantiene. Una
evaluación numérica de dos pasos puede agruparse si conserva el mismo lado
simbólico y ambos operadores son `=`. Las reducciones con otra relación
siguen necesitando otra señal fuerte en el tramo.
El ensamblador añade `&` ante la relación exterior y `\\` entre renglones;
no calcula ni valida el resultado.

Texto o elementos Markdown entre ecuaciones, grandes huecos, columnas,
regiones distintas y correspondencias dudosas impiden agrupar. Las fórmulas
sin una sola relación exterior, con entornos LaTeX o ya alineadas
se conservan. También queda intacto el contenido de comandos como `\text{}`
y `\frac{}{}`. Una fracción que ocupa varias bandas o una explicación que se
parte al transcribirse ya no descartan por sí solas un procedimiento; si
desplazan su posición de forma ambigua, el tramo queda separado. No se
reconstruye el orden de columnas.

Antes:

```latex
$$3x+8=23$$

$$3x=23-8$$

$$3x=15$$

$$x=\frac{15}{3}$$

$$x=5$$
```

Después:

```latex
$$
\begin{aligned}
3x+8 &= 23 \\
3x &= 23-8 \\
3x &= 15 \\
x &= \frac{15}{3} \\
x &= 5
\end{aligned}
$$
```

## Pruebas

- Simuladas (sin red): `ollamaOrigin`, respuestas vacías/truncadas, PNG
  inválido, reintentos, cancelación, exportación sin sobrescritura, vista
  previa MathML y frontmatter determinista (sin `aether_*`, sin clases del
  modelo, oculto en la vista previa). `npm test` incluye estos casos.
- Reales contra Ollama: el humo en Wayland y XWayland devolvió `ocrOk:true`
  para `x = 2 + 3` (9 caracteres). En otra imagen tipográfica, el mismo
  `glm-ocr:q8_0` conservó `J`, `C ≠ c`, `5² = 20`, `2/4 = 0.75` y `x³ + C`.
  Produjo `Q = calor recibido` como texto simple. La conversión de esa línea
  a `$Q=$ calor recibido` se comprueba en el ensamblador, no en el modelo.
- Visual en Wayland: el panel mostró la definición en MathML y ocultó las
  propiedades en el renderizado. Con respuestas controladas se verificó el
  cambio de pizarra, la cancelación, el borrador nuevo y que tanto la copia
  como la exportación conservan el YAML editado.
- **Validación física (previa a estas correcciones)**: el usuario confirmó
  buena calidad de `glm-ocr:q8_0` en fracciones, radicales, exponentes,
  subíndices, integrales, derivadas, matrices, determinantes, procedimientos,
  Cornell y exportación doble. La aparición de `aether_*` se originó en el
  ensamblador; el formato y la fidelidad de la transcripción dependen también
  de la respuesta del modelo.
- **Pendiente / sin verificar**: repetir la validación física con apuntes
  manuscritos para medir cuántos procedimientos reúnen evidencia espacial y
  semántica suficiente en la Fase 2.0.1. El humo de Ollama verifica el OCR
  con imagen sintética, no la agrupación de apuntes manuscritos.

## Límites conocidos

- Solo una conversión a la vez en el proceso principal.
- La selección usa sus propios límites y márgenes; no incluye guías ni
  overlays.
- Sin cuadernos multipágina, anotación de PDF ni sincronización.
