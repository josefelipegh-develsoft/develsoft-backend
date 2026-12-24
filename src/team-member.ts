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
    await db.query(
      "INSERT INTO team_members(email,name,role,password_hash) VALUES($1,$2,$3,$4)",
      [email, name.trim(), role, password],
    );
  } else if (action === "disable") {
    await tx(async (c) => {
      const result = await c.query(
        "UPDATE team_members SET active=false,reset_hash=NULL,reset_until=NULL WHERE email=$1 RETURNING id",
        [email],
      );
      if (!result.rowCount) throw Error("Usuario inexistente");
      await c.query("DELETE FROM team_sessions WHERE member_id=$1", [
        result.rows[0].id,
      ]);
    });
  } else
    throw Error("create correo nombre admin|member|viewer o disable correo");
}
main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => db.end());
