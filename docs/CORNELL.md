# Fase 2.0 — Cornell nativo

El formato Cornell se reconoce sin Obsidian: la geometría sale de la guía de
página (`a4-cornell`, `letter-cornell`), no de una nota concreta. Ocultar la
guía no convierte la página en lienzo libre.

## Geometría real

`buildCornellGeometry` deriva de la página física:

- margen = lado menor × `margin` (por defecto 5 %);
- encabezado: franja superior hasta `header` (12 % del alto útil);
- claves: columna izquierda hasta `cue` (28 % del ancho útil);
- apuntes: columna derecha;
- resumen: franja inferior `summary` (18 % del alto útil).

Cada trazo se clasifica por el centro de su caja (`classifyCornellRect`). Si el
centro cae en una región, esa es la primaria; si la caja cruza una divisoria o
sale del área útil, `ambiguous` queda marcado y se avisa en la vista previa.
Así el criterio es único: no se mueve un trazo de región según el bloque
vecino.

## Bloques y asociación

`buildCornellBlocks` agrupa por conectividad:

- encabezado y resumen: un bloque cada uno;
- claves: un bloque por componente;
- apuntes: cada componente se asigna a la última clave cuya caja empieza por
  encima de su centro (banda vertical). Lo que queda por encima de la primera
  clave se conserva como apunte sin asociar;
- márgenes: bloques independientes, se conservan como texto o gráfico.

La asociación claves↔apuntes se mantiene al ensamblar: cada apunte se emite
justo después de su clave, aunque el OCR los devuelva en otro orden.

Si el número de párrafos devuelto por el modelo coincide con el de bloques, se
asigna uno a uno. Si no, las regiones de hasta 8 bloques se releen bloque a
bloque para conservar la asociación; las mayores conservan la transcripción con
un aviso, sin inventar emparejamientos.

## Markdown

Se conserva el contrato real del vault:

- frontmatter mínimo `cssclasses: [cornell-note]`;
- `> [!title]` para el encabezado;
- `> [!cue]` para cada clave;
- `> [!summary] Resumen` para el resumen;
- apuntes como Markdown normal;
- `---` entre secciones;
- jerarquía por énfasis (`*`, `**`, backticks), nunca `#`.

Ejemplo real tomado de
`OBSIDIAN/11 Fisico Matematico/Probabilidad y Estadistica/12 - Distribuciones discretas.md`:

```markdown
---
cssclasses:
  - daily
  - sakura
  - medium-font
  - cornell-note
---

> [!title] Distribuciones discretas

---

> [!cue] ¿Qué es una distribución discreta conocida?

Es un modelo probabilístico con una función de masa y parámetros que describen experimentos repetitivos o conteos específicos.

---

> [!title] *Bernoulli*

---

> [!cue] ¿Cuándo usar Bernoulli?

Un solo ensayo con dos resultados: éxito ($1$) o fracaso ($0$).

$$
P(X=x)=p^x(1-p)^{1-x},\qquad x\in\{0,1\}
$$
```

La salida de página completa usa solo `cornell-note`. Una selección de
trazos en una hoja Cornell se convierte a Markdown de cuerpo, sin clases.
Si el modelo devuelve un bloque YAML, se descarta antes de contar párrafos
para que las propiedades no desplacen la asociación entre claves y apuntes.
Las definiciones inline y las ecuaciones independientes se normalizan
después de asociar los bloques, sin alterar los callouts ni separadores.

En la Fase 2.0.1, el modo **Automático** aplica `aligned` dentro de cada
bloque de apuntes con geometría utilizable. Usa los IDs de trazo de ese
bloque; no cruza claves, encabezado, resumen ni márgenes. Los bloques
gráficos o ambiguos quedan excluidos. El modo **Separado** conserva los
bloques matemáticos independientes, y ambos modos mantienen definiciones
como `$Q=$ calor recibido` y el frontmatter exclusivo de Cornell completo.

El reconocimiento conserva la caja y los IDs de trazo por bloque de
apuntes, incluso tras un recorte de relectura. La agrupación usa esos IDs
para comprobar el tramo de ecuaciones, sin exigir que el texto descriptivo
ocupe el mismo número de renglones que en el manuscrito. Por ejemplo, puede
agrupar `\Delta U = 500 - 200` y `\Delta U = 300` debajo de una explicación.
Si aparece texto entre ambos pasos, siguen separados.

## Ejemplo generado

```markdown
---
cssclasses:
  - cornell-note
---

> [!title] Límites

---
> [!cue] ¿Qué es un límite?

Valor al que se aproxima una función.

$$
\lim_{x\to 0}\frac{\sin x}{x}=1
$$
```

## Pruebas

- Simuladas: `test/conversion.test.ts` verifica que una guía Cornell produce
  `cssclasses`, título con callout y que el `##` del OCR no llega al Markdown
  Cornell.
- Reales: el humo comprueba que la app abre una página `a4-cornell` y conserva
  la guía; no valida la transcripción de una página Cornell manuscrita.
- **Pendiente / sin verificar**: regiones llenas y vacías con escritura real,
  trazos que cruzan divisores y relaciones claves↔apuntes en una página
  completa. Las pruebas actuales usan trazos sintéticos y motor simulado.

## Límites conocidos

- No hay cuadernos multipágina ni fusión de Cornell con notas existentes.
- La agrupación puede omitir procedimientos cuando no se pueden asociar sus
  renglones de forma fiable a la tinta del bloque.
- El resumen se emite con el título fijo `Resumen`.
- Una sola conversión a la vez; las regiones con error se muestran como
  pendientes y nunca como contenido reconocido.
