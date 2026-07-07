const bcrypt = require("bcryptjs");

module.exports = function seedDefaultAdmin(db) {
  const email = "abdeljalil@1122.academy";
  if (db.prepare("SELECT id FROM admin_users WHERE email = ?").get(email)) return;
  db.prepare(`INSERT INTO admin_users
    (email, password_hash, full_name, role, status, must_change_password)
    VALUES (?, ?, ?, 'SUPER_ADMIN', 'active', 1)`)
    .run(email, bcrypt.hashSync("changeme_pasword", 12), "Abdeljalil Naceur");
};
