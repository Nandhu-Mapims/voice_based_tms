// Runs once, when the MongoDB data volume is first initialised (mongosh, as the root user).
// Creates the application's own user, limited to read/write on the application database.

const dbName = process.env.MONGO_APP_DB || 'voice_tickets';
const user = process.env.MONGO_APP_USER;
const pwd = process.env.MONGO_APP_PASSWORD;
if (!user || !pwd) throw new Error('MONGO_APP_USER and MONGO_APP_PASSWORD are required');

db.getSiblingDB(dbName).createUser({ user, pwd, roles: [{ role: 'readWrite', db: dbName }] });
print(`Created application user ${user} for database ${dbName}`);
