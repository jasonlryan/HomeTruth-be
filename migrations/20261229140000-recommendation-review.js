"use strict";
// MySQL DDL commits individually. Safe to resume after an interrupted create.
const tables = ["recommendations", "recommendation_events", "approved_actions"];
module.exports = {
  async up(q) {
    for (const sql of [
      `CREATE TABLE IF NOT EXISTS recommendations (
 id INT AUTO_INCREMENT PRIMARY KEY, owner_id INT NOT NULL, property_id INT, relationship_id INT, programme_access_id INT, authority_revision INT,
 scope ENUM('personal','home','programme') NOT NULL, source_key CHAR(64) NOT NULL, basis JSON NOT NULL,
 verb VARCHAR(32) NOT NULL, title VARCHAR(180) NOT NULL, due_date DATE, review_on DATE,
 status ENUM('pending','approved','deferred','dismissed','disputed','superseded','withdrawn','expired') NOT NULL DEFAULT 'pending',
 revision INT NOT NULL DEFAULT 1, created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 UNIQUE(owner_id,source_key), INDEX(property_id,relationship_id,status),
 FOREIGN KEY(owner_id) REFERENCES users(id), FOREIGN KEY(property_id) REFERENCES properties(id),
 FOREIGN KEY(relationship_id) REFERENCES property_people(id), FOREIGN KEY(programme_access_id) REFERENCES partner_programme_accesses(id),
 CHECK ((scope='home' AND property_id IS NOT NULL AND relationship_id IS NOT NULL AND programme_access_id IS NULL AND authority_revision IS NOT NULL)
 OR (scope='personal' AND property_id IS NULL AND relationship_id IS NULL AND programme_access_id IS NULL)
 OR (scope='programme' AND property_id IS NULL AND relationship_id IS NULL AND programme_access_id IS NOT NULL))
 ) ENGINE=InnoDB`,
      `CREATE TABLE IF NOT EXISTS approved_actions (
 id INT AUTO_INCREMENT PRIMARY KEY, recommendation_id INT NOT NULL UNIQUE, approved_revision INT NOT NULL,
 task_id INT, status ENUM('planned','in_progress','blocked','completed','cancelled') NOT NULL DEFAULT 'planned',
 outcome JSON, created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 FOREIGN KEY(recommendation_id) REFERENCES recommendations(id), FOREIGN KEY(task_id) REFERENCES property_tasks(id)
 ) ENGINE=InnoDB`,
      `CREATE TABLE IF NOT EXISTS recommendation_events (
 id INT AUTO_INCREMENT PRIMARY KEY, recommendation_id INT NOT NULL, revision INT NOT NULL, actor_id INT NOT NULL,
 decision VARCHAR(32) NOT NULL, snapshot JSON NOT NULL, created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE(recommendation_id,revision), FOREIGN KEY(recommendation_id) REFERENCES recommendations(id), FOREIGN KEY(actor_id) REFERENCES users(id)
 ) ENGINE=InnoDB`,
    ])
      await q.sequelize.query(sql);
  },
  async down(q) {
    for (const t of tables)
      if (
        (await q.sequelize.query("SELECT 1 FROM " + t + " LIMIT 1"))[0].length
      )
        throw Error(
          "Retain recorded decisions. Restore the verified backup instead.",
        );
    for (const t of tables.slice().reverse()) await q.dropTable(t);
  },
};
