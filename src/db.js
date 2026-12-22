import { MongoClient, ObjectId } from "mongodb";

let dbPromise;
export function getDb() {
  if (!dbPromise) {
    const client = new MongoClient(process.env.MONGODB_URI);
    dbPromise = client
      .connect()
      .then((c) => c.db(process.env.DB_NAME || "caterpro"))
      .catch((e) => {
        dbPromise = null;
        throw e;
      });
  }
  return dbPromise;
}
export const oid = (id) => {
  try {
    return ObjectId.isValid(id) ? new ObjectId(String(id)) : null;
  } catch {
    return null;
  }
};