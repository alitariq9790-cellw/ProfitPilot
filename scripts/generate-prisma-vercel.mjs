import { readFile, writeFile, unlink } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = path.join(root, "prisma", "schema.prisma");
const vercelSchemaPath = path.join(root, "prisma", "schema.vercel.prisma");

const schema = await readFile(schemaPath, "utf8");
const runtimeLine = /(^\\s*runtime\\s*=\\s*)"workerd"(\\s*$)/m;

if (!runtimeLine.test(schema)) {
  throw new Error('Expected Prisma generator runtime = "workerd" in prisma/schema.prisma.');
}

const vercelSchema = schema.replace(runtimeLine, '$1"nodejs"$2');
if (vercelSchema === schema) {
  throw new Error("Could not create the Node.js Prisma schema for Vercel.");
}

try {
  await writeFile(vercelSchemaPath, vercelSchema, { flag: "wx" });
  const command = process.platform === "win32" ? "npx.cmd" : "npx";
  const result = spawnSync(command, ["prisma", "generate", "--schema", vercelSchemaPath], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });

  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Prisma generation for Vercel failed with exit code ${result.status}.`);
  }
} finally {
  await unlink(vercelSchemaPath).catch(() => {});
}
