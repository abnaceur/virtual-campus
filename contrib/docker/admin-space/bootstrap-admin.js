const bcrypt = require("bcryptjs");

function bootstrapAdmin(db, password) {
  if (typeof password !== "string" || password.length < 16 || Buffer.byteLength(password, "utf8") > 72) {
    throw new Error("Use at least 16 characters and at most 72 UTF-8 bytes.");
  }
  const hash = bcrypt.hashSync(password, 12);
  db.transaction(() => {
    db.prepare(`INSERT INTO admin_users
      (email, password_hash, full_name, role, status, must_change_password)
      VALUES (?, ?, ?, 'SUPER_ADMIN', 'active', 1)
      ON CONFLICT(email) DO UPDATE SET password_hash=excluded.password_hash,
        role='SUPER_ADMIN', status='active', must_change_password=1,
        updated_at=CURRENT_TIMESTAMP`)
      .run("abdeljalil@1122.academy", hash, "Abdeljalil Naceur");
    // Explicit rotation invalidates previously authenticated administrator sessions.
    db.prepare("DELETE FROM admin_sessions").run();
  })();
}

if (require.main === module) {
  // Input must arrive via a pipe from the non-echoing operator wrapper.
  if (process.stdin.isTTY || process.argv.length !== 2) process.exit(2);
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    input += chunk;
    if (Buffer.byteLength(input) > 1024) process.exit(2);
  });
  process.stdin.on("end", () => {
    try {
      const { db } = require("./db");
      bootstrapAdmin(db, input.replace(/\r?\n$/, ""));
      input = "";
      db.close();
      console.log("SUPER_ADMIN active; first-login password change required. Sessions invalidated.");
    } catch {
      console.error("Bootstrap failed. Check database access and password length (16 characters / 72 bytes).");
      process.exitCode = 1;
    }
  });
}
module.exports = { bootstrapAdmin };
