const pro = {
  id: "pro",
  nombre: "Pro",
  ventaActiva: true,
  destacado: true,
  etiqueta: "El sistema completo",
  implementacion: 3900,
  mensualidad: 180,
  frase: "Tu producto principal, contado con toda la profundidad que merece.",
  escenas: { total: 9, marca: 3, producto: 5, cierre: 1 },
  productos: 3,
  ciclos: "1 ciclo de lanzamiento",
  modelos3d: 1,
  rondas: "4",
  conversacionesMes: 300,
  whatsapp: "traspaso con contexto",
  campana: false,
  sesionEstrategica: false,
  entrega: "5-6 semanas",
  soporte: "90 días",
  cta: "Diseñar mi sistema",
} as const;

const ecommerce = {
  id: "ecommerce",
  nombre: "Ecommerce Inmersiva",
  implementacionBase: 4900,
  mensualidad: 250,
  vitrinasIncluidas: 3,
  productosPorVitrina: 15,
  precioVitrinaAdicional: 450,
  conversacionesMes: 1000,
  entrega: "Según alcance",
  soporte: "2 horas al mes",
  rondas: "2 por vitrina",
} as const;

function withAmounts<T extends { implementacion: number; mensualidad: number }>(
  plan: T,
) {
  return {
    ...plan,
    currency: "USD",
    implementationCents: plan.implementacion * 100,
    monthlyCents: plan.mensualidad * 100,
  };
}

// La cantidad es el total de vitrinas, incluidas las del precio base.
// Los importes enviados por el cliente nunca intervienen en la cotización.
export function orderTerms(planId: unknown, vitrinas: unknown) {
  if (planId === pro.id && vitrinas === undefined) return withAmounts(pro);
  if (
    planId !== ecommerce.id ||
    typeof vitrinas !== "number" ||
    !Number.isSafeInteger(vitrinas) ||
    vitrinas < ecommerce.vitrinasIncluidas
  )
    return null;

  const vitrinasAdicionales = vitrinas - ecommerce.vitrinasIncluidas;
  const costoAdicional = vitrinasAdicionales * ecommerce.precioVitrinaAdicional;
  const terms = withAmounts({
    ...ecommerce,
    vitrinas,
    vitrinasAdicionales,
    costoAdicional,
    implementacion: ecommerce.implementacionBase + costoAdicional,
    productos: vitrinas * ecommerce.productosPorVitrina,
  });
  return Number.isSafeInteger(terms.implementationCents) ? terms : null;
}

export type OrderTerms = NonNullable<ReturnType<typeof orderTerms>>;

export function orderDetails(ref: string, terms: OrderTerms) {
  const scope =
    terms.id === "ecommerce"
      ? [
          `${terms.vitrinas} vitrinas · hasta ${terms.productos} productos (${terms.productosPorVitrina} por vitrina).`,
          `Base: ${terms.vitrinasIncluidas} vitrinas por USD ${terms.implementacionBase}.`,
          `Vitrinas adicionales: ${terms.vitrinasAdicionales} × USD ${terms.precioVitrinaAdicional} = USD ${terms.costoAdicional} (pago único).`,
        ]
      : [
          `${terms.escenas.total} escenas, hasta ${terms.productos} productos. ${terms.ciclos}.`,
        ];
  return [
    `Orden ${ref} · Plan ${terms.nombre}`,
    `Implementación: USD ${terms.implementacion} · Mensualidad: USD ${terms.mensualidad}`,
    ...scope,
    "",
  ].join("\n");
}
