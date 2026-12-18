import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { PrismaClient } from "./generated/prisma/client";
import { PrismaNeon } from "@prisma/adapter-neon";

function encryptionKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw || !/^[a-f0-9]{64}$/i.test(raw)) throw new Error("APP_ENCRYPTION_KEY must be a 32-byte hex value.");
  return Buffer.from(raw, "hex");
}
function encrypt(value: string) {
  if (value.startsWith("enc:v1:")) return value;
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `enc:v1:${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${data.toString("hex")}`;
}
function decrypt(value: string) {
  if (!value.startsWith("enc:v1:")) throw new Error("Unencrypted Shopify session token found. Run the documented token migration before production startup.");
  const [, , iv, tag, data] = value.split(":");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "hex"));
  decipher.setAuthTag(Buffer.from(tag, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(data, "hex")), decipher.final()]).toString("utf8");
}
function mapSession(result: any): any {
  if (Array.isArray(result)) return result.map(mapSession);
  if (result && typeof result === "object") {
    if (typeof result.accessToken === "string") result.accessToken = decrypt(result.accessToken);
    if (typeof result.refreshToken === "string") result.refreshToken = decrypt(result.refreshToken);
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
      async $allOperations({ args, query, operation }: any) {
        const clone = structuredClone(args);
        const encryptData = (data: any) => {
          if (!data || typeof data !== "object") return;
          if (typeof data.accessToken === "string") data.accessToken = encrypt(data.accessToken);
          if (typeof data.refreshToken === "string") data.refreshToken = encrypt(data.refreshToken);
        };
        if (["create", "update", "updateMany"].includes(operation)) encryptData(clone.data);
        if (operation === "upsert") { encryptData(clone.create); encryptData(clone.update); }
        return mapSession(await query(clone));
      },
    },
  },
  });
};

declare global { var prismaGlobal: ReturnType<typeof createClient> | undefined; }
const prisma = global.prismaGlobal ?? createClient();
if (process.env.NODE_ENV !== "production") global.prismaGlobal = prisma;
export default prisma;
