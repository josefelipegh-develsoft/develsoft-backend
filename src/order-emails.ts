import { orderDetails, type OrderTerms } from "./catalog";

type Order = {
  ref: string;
  terms: OrderTerms;
  shared?: Record<string, string>;
};

const labels: Record<string, string> = {
  oferta: "Oferta",
  audiencia: "Público",
  ventaActual: "Venta actual",
  mejoras: "Objetivo",
  productos: "Productos",
  acuerdos: "Acuerdos",
  preguntas: "Por confirmar",
};

const cyan = "#2dcaf8";
const muted = "#adb5bf";
const font = "Arial, Helvetica, sans-serif";
const rule = "1px solid #252b31";
const table =
  '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;table-layout:fixed;border-collapse:collapse">';
const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const lines = (s: string) => escape(s).replace(/\r\n?|\n/g, "<br>");
const usd = (n: number) =>
  "$" + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");

function label(text: string) {
  return `<div style="font:700 11px/16px ${font};letter-spacing:1.8px;text-transform:uppercase;color:${cyan}">${text}</div>`;
}

function action(href: string, title: string) {
  return `<a href="${escape(href)}" style="display:inline-block;padding:13px 24px;border:1px solid ${cyan};border-radius:30px;color:${cyan};text-decoration:none;font:700 15px/20px ${font}">${title} &nbsp;↗</a>`;
}

function amount(title: string, value: number) {
  return `<div class="price-label" style="font:14px/21px ${font};color:${muted}">${title}</div>
    <div class="money" style="font:normal 36px/46px Georgia,serif;color:#fff;overflow-wrap:anywhere">${usd(value)} <span style="font:12px ${font};color:${muted}">USD</span></div>`;
}

function receipt({ terms: t, ref }: Order) {
  const store = t.id === "ecommerce";
  const scope = store
    ? `${t.vitrinas} vitrinas · hasta ${t.productos} productos`
    : `${t.escenas.total} escenas · hasta ${t.productos} productos`;
  const breakdown = store
    ? `${table}<tr><td>${t.vitrinasIncluidas} vitrinas incluidas</td><td align="right">${usd(t.implementacionBase)}</td></tr>
        ${t.vitrinasAdicionales ? `<tr><td style="padding-top:6px">${t.vitrinasAdicionales} ${t.vitrinasAdicionales === 1 ? "adicional" : "adicionales"} × ${usd(t.precioVitrinaAdicional)}</td><td align="right" style="padding-top:6px">${usd(t.costoAdicional)}</td></tr>` : ""}</table>`
    : `${t.ciclos} · ${t.modelos3d} modelo 3D interactivo`;
  return `<div class="inset" style="background:#080d10;border:1px solid #174351;border-radius:10px;padding:24px">
    ${label("Sistema de Ventas 24/7")}
    <h2 style="margin:8px 0 5px;color:white;font:700 23px/28px ${font};letter-spacing:-.6px">${escape(t.nombre)}</h2>
    <div style="font:15px/22px ${font};color:#dce4e8">${scope}</div>
    <div style="padding:16px 0;border-bottom:${rule};font:14px/21px ${font};color:${muted}">${breakdown}</div>
    ${table}<tr>
      <td valign="top" style="padding-top:16px">${amount("Implementación", t.implementacion)}</td>
      <td valign="top" align="right" style="padding-top:16px">${amount("Operación mensual", t.mensualidad)}</td>
    </tr></table>
    <div style="border-top:${rule};margin-top:14px;padding-top:14px;font:12px/18px ${font};color:${muted}">N.º de orden &nbsp; <span class="reference" style="font-family:Consolas,monospace;color:#c8d1d7;word-break:break-all">${escape(ref)}</span></div>
  </div>`;
}

function diagnosis(order: Order) {
  const rows = Object.entries(labels).filter(([key]) =>
    order.shared?.[key]?.trim(),
  );
  return {
    text: rows
      .map(([key, title]) => title + ": " + order.shared![key])
      .join("\n"),
    html: rows.length
      ? `<div style="padding-top:30px">
    ${label("Resumen del diagnóstico")}
    ${table}${rows
      .map(
        ([key, title]) => `<tr>
      <td width="30%" valign="top" style="padding:13px 8px 13px 0;border-bottom:${rule};color:${muted};font:14px/21px ${font}">${title}</td>
      <td valign="top" style="padding:13px 0;border-bottom:${rule};font:15px/21px ${font};color:#f4f7fa;overflow-wrap:anywhere;word-break:break-word">${lines(order.shared![key])}</td>
    </tr>`,
      )
      .join("")}</table></div>`
      : "",
  };
}

function layout(
  team: boolean,
  preview: string,
  body: string,
  invite = false,
  headline = "",
) {
  const art =
    "https://develsoft.dev/portal-fondos/" +
    (team ? "03-nucleo" : "06-operacion") +
    ".webp";
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark">
<title>${escape(preview)}</title>
<style>
@media only screen and (max-width:540px) {
  .pad{padding-left:20px!important;padding-right:20px!important}
  .inset{padding:16px!important}
  .headline{font-size:34px!important;line-height:36px!important}
  .money{font-size:26px!important;line-height:36px!important}
  .art{background-size:110% auto!important;background-position:left center!important}
  .invite-action a{display:block!important;text-align:center!important}
  .bar{font-size:11px!important}
  .reference{display:block!important;font-size:11px!important;margin-top:3px}
  .price-label{font-size:12px!important}
}
</style></head>
<body style="margin:0;padding:0;background:#101216;color:#fff;font-family:${font}">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escape(preview)}</div>
${table}<tr><td align="center" bgcolor="#101216">
<!--[if mso]><table role="presentation" width="640" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#000000" style="max-width:640px;width:100%;table-layout:fixed;text-align:left;margin:0 auto;color:#fff">
<tr><td class="pad" style="padding:24px 40px;border-bottom:${rule}">
${table}<tr><td style="font:700 27px/30px ${font};letter-spacing:-1.1px;color:white"><span style="color:${cyan}">d</span>evelsoft</td>
<td align="right" class="bar" style="color:${muted};font:13px/18px ${font}">${invite ? "Portal del equipo" : team ? "Uso interno" : "Portal de clientes"}</td></tr></table>
</td></tr>
<tr><td class="pad art" background="${art}" bgcolor="#000000" style="background-image:url('${art}');background-repeat:no-repeat;background-size:cover;background-position:center;padding:38px 40px">
${label(invite ? "Invitación" : team ? "Equipo comercial" : "Descubrimiento")}
<h1 class="headline" style="margin:12px 0 0;font:700 46px/47px ${font};letter-spacing:-1.7px;color:white">${headline ? escape(headline) : invite ? "Únete al<br>equipo" : team ? "Nueva<br>orden" : "Orden<br>registrada"}<span style="color:${cyan}">.</span></h1>
</td></tr>
<tr><td class="pad" style="padding:26px 40px 32px;color:#dbe0e5;font:16px/25px ${font};overflow-wrap:anywhere">${body}</td></tr>
<tr><td class="pad" style="padding:22px 40px;border-top:${rule};font:13px/20px ${font};color:${muted}">
${invite ? "Develsoft &nbsp; · &nbsp; Portal del equipo" : team ? "Información confidencial del equipo de Develsoft." : "Develsoft &nbsp; · &nbsp; Sistema de Ventas 24/7"}</td></tr>
</table><!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>`;
}

export function clientEmail(order: Order, link: string) {
  const summary = diagnosis(order);
  const next =
    "Te contactaremos para coordinar la reunión de descubrimiento y revisar los objetivos de tu proyecto.";
  const payment =
    "No se realizó ningún cobro. Solo pagarás en la reunión si decides avanzar.";
  const access =
    "Este enlace privado funciona una sola vez y vence en 24 horas. Puedes pedir otro en el portal con tu correo o número de orden.";
  return {
    subject: `Orden registrada · ${order.terms.nombre} | Develsoft`,
    text: [
      next,
      payment,
      orderDetails(order.ref, order.terms),
      summary.text,
      access,
      "Ver mi proyecto: " + link,
    ]
      .filter(Boolean)
      .join("\n\n"),
    html: layout(
      false,
      next,
      `<p style="margin:0 0 22px">${next}</p>
      ${receipt(order)}
      <p style="margin:15px 0 23px;font:14px/21px ${font};color:${muted}">${payment}</p>
      ${action(link, "Ver mi proyecto")}
      <p style="margin:12px 0 0;font:13px/20px ${font};color:${muted}">${access}</p>
      ${summary.html}`,
    ),
  };
}

export function teamEmail(order: Order, email: string, internal?: string) {
  const summary = diagnosis(order);
  const next = "Coordina la reunión de descubrimiento con el cliente.";
  const note = internal?.trim() || "Sin observaciones internas.";
  const t = order.terms;
  const scope = [
    t.id === "pro"
      ? `${t.escenas.marca} escenas de marca, ${t.escenas.producto} de producto y ${t.escenas.cierre} de cierre`
      : `Hasta ${t.productosPorVitrina} productos por vitrina`,
    `Revisiones: ${t.rondas}`,
    `${t.conversacionesMes} conversaciones al mes`,
    `Entrega: ${t.entrega.toLowerCase()}`,
    `Soporte: ${t.soporte}`,
  ].join(" · ");
  return {
    subject: `Nueva orden · ${t.nombre} · ${order.ref.slice(0, 8)}`,
    text: [
      next,
      email,
      orderDetails(order.ref, t),
      scope,
      summary.text,
      "Observaciones internas: " + note,
    ]
      .filter(Boolean)
      .join("\n\n"),
    html: layout(
      true,
      next,
      `<p style="margin:0 0 8px">${next}</p>
      <div style="margin-bottom:24px;word-break:break-all"><a href="mailto:${escape(encodeURIComponent(email).replace("%40", "@"))}" style="font:700 17px/24px ${font};color:${cyan};text-decoration:underline">${escape(email)}</a></div>
      ${receipt(order)}
      <p style="margin:14px 0 0;font:14px/21px ${font};color:${muted}">${escape(scope)}</p>
      ${summary.html}
      <div style="margin-top:26px;border-left:2px solid ${cyan};padding:4px 0 4px 18px">
      ${label("Observaciones internas")}
      <p style="margin:8px 0 0;font:15px/23px ${font};color:#dbe0e5;word-break:break-word">${lines(note)}</p></div>`,
    ),
  };
}

export function accessEmail(link: string) {
  const body = "Consulta el seguimiento de tu proyecto.";
  return {
    subject: "Acceso a tus proyectos",
    text: body + "\nVer mi proyecto: " + link,
    html:
      "<pre>" +
      body +
      '</pre><a style="background:#123;color:white;padding:12px" href="' +
      escape(link) +
      '">Ver mi proyecto</a>',
  };
}

const roles = {
  admin: [
    "Administrador",
    "Podrás gestionar el equipo, las órdenes y los proyectos.",
  ],
  member: ["Miembro", "Podrás gestionar proyectos y publicar avances."],
  viewer: [
    "Consulta",
    "Podrás consultar las órdenes y los proyectos sin modificarlos.",
  ],
};
export function invitationEmail(
  person: { name: string; email: string; role: keyof typeof roles },
  inviter: string,
  link: string,
) {
  const [role, permissions] = roles[person.role];
  const greeting = `Hola, ${person.name}. ${inviter} te invitó a formar parte del equipo de Develsoft.`;
  const activate = "Crea tu contraseña para activar tu cuenta.";
  const expiry =
    "Este enlace es personal, funciona una sola vez y vence en 24 horas.";
  const warning =
    "Si no esperabas esta invitación, puedes ignorar este correo.";
  return {
    subject: "Te han invitado a formar parte del equipo de Develsoft",
    text: [
      greeting,
      `Tu acceso · ${role}. ${permissions}`,
      `Correo corporativo · ${person.email}`,
      activate,
      "Aceptar invitación: " + link,
      expiry,
      warning,
    ].join("\n\n"),
    html: layout(
      false,
      "Acepta tu invitación y configura tu acceso al portal del equipo.",
      `
 <p style="margin:0 0 22px">${escape(greeting)}</p>
 ${table}<tr><td class="inset" bgcolor="#090e11" style="border:1px solid #164957;border-radius:10px;padding:24px;overflow-wrap:anywhere">
 ${label("Tu acceso")}
 <div style="margin-top:8px;font:700 24px/30px ${font};color:white">${role}</div>
 <p style="margin:6px 0 16px;font:16px/23px ${font}">${permissions}</p>
 <div style="border-top:${rule};padding-top:16px;font:14px/21px ${font};color:${muted}">Correo corporativo</div>
 <strong style="color:white;word-break:break-all">${escape(person.email)}</strong></td></tr></table>
 <p style="margin:20px 0 16px">${activate}</p>
 <div class="invite-action">${action(link, "Aceptar invitación")}</div>
 <p style="margin:16px 0 0;font:14px/21px ${font};color:${muted}">${expiry}</p>
 <p style="margin:6px 0 0;font:14px/21px ${font};color:${muted}">${warning}</p>`,
      true,
    ),
  };
}

export function discoveryEmail(
  subject: string,
  detail: string,
  href: string,
  meet?: string,
) {
  const text =
    detail + (meet ? "\nGoogle Meet: " + meet : "") + "\nVer proyecto: " + href;
  return {
    subject,
    text,
    html: layout(
      false,
      subject,
      "<p>" +
        lines(detail) +
        "</p>" +
        (meet ? action(meet, "Unirme a la reunión") : "") +
        action(href, "Ver proyecto"),
      false,
      subject,
    ),
  };
}
