// Output reported from the handwritten validation.
export const thermodynamics = {
  ocr: String.raw`$$\Delta U = Q - W$$
$Q = calor recibido$
$W = Trabajo realizado por el sistema$`,
  markdown: String.raw`$$
\Delta U = Q - W
$$

$Q=$ calor recibido

$W=$ Trabajo realizado por el sistema`,
};

export const equations = {
  ocr: String.raw`$5^{2}=20$
$\frac{2}{4}=0.75$
$\int 2xdx=x^{3}+C$`,
  markdown: String.raw`$$
5^{2}=20
$$

$$
\frac{2}{4}=0.75
$$

$$
\int 2xdx=x^{3}+C
$$`,
};

export const thermodynamicsWrapped = {
  ocr: String.raw`$$
\Delta U = Q - W
$$

$$
Q = \text{calor recibido}
$$

$$
W = \text{Trabajo realizado por el sistema}
$$`,
  markdown: String.raw`$$
\Delta U = Q - W
$$

$Q=$ calor recibido

$W=$ Trabajo realizado por el sistema`,
};
