import assert from "node:assert/strict";
import { test } from "node:test";
import { orderTerms } from "../dist/catalog.js";
import { clientEmail, teamEmail } from "../dist/order-emails.js";

const ref = "6bff1550-e024-4717-8707-32684e9e6a90";
const link = "https://example.com/portal#token=private";

test("Pro sin diagnóstico conserva los importes y omite secciones vacías", () => {
  const order = { ref, terms: orderTerms("pro") };
  const client = clientEmail(order, link);
  const team = teamEmail(order, "cliente@example.com");
  for (const mail of [client, team]) {
    assert.match(mail.html, /\$3\.900/);
    assert.match(mail.html, /\$180/);
    assert.match(mail.html, /9 escenas · hasta 3 productos/);
    assert.doesNotMatch(
      mail.html,
      /Resumen del diagnóstico|vitrinas|undefined/,
    );
    assert(mail.text.includes(ref) && mail.html.includes(ref));
  }
  assert.match(client.html, /24 horas/);
  assert.match(client.html, /No se realizó ningún cobro/);
  assert.match(team.html, /Sin observaciones internas/);
});

test("el diagnóstico se muestra como texto y se separan los datos privados", () => {
  const order = {
    ref,
    terms: orderTerms("ecommerce", 4),
    shared: {
      oferta: "<b>Texto</b> & accesorios",
      preguntas: "   ",
      internal: "campo privado",
    },
  };
  const team = teamEmail(
    order,
    "cliente+test@example.com",
    "<script>nota privada</script>",
  );
  const client = clientEmail(order, link);
  for (const mail of [client, team]) {
    assert.match(mail.html, /1 adicional × \$450/);
    assert.match(mail.html, /\$5\.350/);
    assert.match(mail.html, /&#60;b&#62;Texto/);
    assert.doesNotMatch(mail.html, /<script>|<b>|Por confirmar/);
    assert(!JSON.stringify(mail).includes("campo privado"));
  }
  assert(!JSON.stringify(client).includes("nota privada"));
  assert(
    team.html.includes("nota privada") && team.text.includes("nota privada"),
  );
  assert(client.html.includes(link) && client.text.includes(link));
  assert(!JSON.stringify(team).includes(link));
});
