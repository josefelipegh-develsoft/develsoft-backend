import { audit } from "./audit";
import { db, tx } from "./db";
import { normalizeEmail, passwordHash } from "./team-auth";

// Sólo consola del servidor. Nunca recibe contraseñas por argumentos.
async function main() {
  const [action, address, name, role] = process.argv.slice(2);
  const email = normalizeEmail(address);
  if (
    action === "create" &&
    name?.trim() &&
    ["admin", "member", "viewer"].includes(role)
  ) {
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    const password = await passwordHash(input.replace(/\r?\n$/, ""));
    await tx(async (c) => {
      const result = await c.query(
        "INSERT INTO team_members(email,name,role,password_hash) VALUES($1,$2,$3,$4) RETURNING id",
        [email, name.trim(), role, password],
      );
      await audit(c, "member.created", {
        source: "cli",
        targetId: result.rows[0].id,
        details: { role },
      });
    });
  } else if (action === "disable") {
    await tx(async (c) => {
      const result = await c.query(
        "UPDATE team_members SET active=false,reset_hash=NULL,reset_until=NULL WHERE email=$1 RETURNING id",
        [email],
      );
      if (!result.rowCount) throw Error("Usuario inexistente");
      await audit(c, "member.disabled", {
        source: "cli",
        targetId: result.rows[0].id,
      });
      await c.query("DELETE FROM team_sessions WHERE member_id=$1", [
        result.rows[0].id,
      ]);
    });
  } else
    throw Error("create correo nombre admin|member|viewer o disable correo");
}
main()
  .catch((e) => {
    console.error(
      e.code === "23505"
        ? "Ya existe una cuenta con ese correo"
        : e.code
          ? "No se pudo actualizar la cuenta"
          : e.message,
    );
    process.exitCode = 1;
  })
  .finally(() => db.end());
