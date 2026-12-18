import { PrismaClient } from "./generated/prisma/client";
import { PrismaNeon } from "@prisma/adapter-neon";
import { decryptSecret, encryptSecret } from "./lib/server/crypto.js";

function getEncryptionSecret() {
  const secret = process.env.APP_ENCRYPTION_KEY;
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) {
    throw new Error("APP_ENCRYPTION_KEY must be a 32-byte hex value.");
  }
  return secret;
}

async function encryptSessionData(data) {
  if (!data || typeof data !== "object") return;
  const secret = getEncryptionSecret();

  for (const field of ["accessToken", "refreshToken"]) {
    if (typeof data[field] === "string" && !data[field].startsWith("enc:v1:")) {
      data[field] = await encryptSecret(data[field], secret);
    }
  }
}

async function mapSessionResult(result) {
  if (Array.isArray(result)) {
    return Promise.all(result.map(mapSessionResult));
  }

  if (!result || typeof result !== "object") return result;

  const secret = getEncryptionSecret();
  for (const field of ["accessToken", "refreshToken"]) {
    if (typeof result[field] === "string") {
      result[field] = await decryptSecret(result[field], secret);
    }
  }
  return result;
}

const createClient = () => {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not configured.");
  const adapter = new PrismaNeon({ connectionString });
  return new PrismaClient({ adapter }).$extends({
    query: {
      session: {
        async $allOperations({ args, query, operation }) {
          const clonedArgs = structuredClone(args);

          if (["create", "update", "updateMany"].includes(operation)) {
            await encryptSessionData(clonedArgs.data);
          }

          if (operation === "upsert") {
            await encryptSessionData(clonedArgs.create);
            await encryptSessionData(clonedArgs.update);
          }

          const result = await query(clonedArgs);
          return mapSessionResult(result);
        },
      },
    },
  });
};

const prismaGlobal = globalThis;
const prisma = prismaGlobal.__profitPilotPrisma ?? createClient();

if (process.env.NODE_ENV !== "production") {
  prismaGlobal.__profitPilotPrisma = prisma;
}

export default prisma;
