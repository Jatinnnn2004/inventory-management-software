const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { getDbPath } = require('../utils/appPaths');

let dbInstance = null;

function getDb() {
  if (dbInstance) return dbInstance;
  const dbPath = getDbPath();
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  dbInstance = db;
  return dbInstance;
}

function resetDbConnection() {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors during reset
    }
    dbInstance = null;
  }
}

module.exports = {
  getDb,
  getDbPath,
  resetDbConnection,
};
