import { readFile, writeFile, unlink } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = path.join(root, "prisma", "schema.prisma");
const typecheckSchemaPath = path.join(root, "prisma", "schema.typecheck.prisma");
const schema = await readFile(schemaPath, "utf8");
const runtimeLine = /(^\\s*runtime\\s*=\\s*)"workerd"(\\s*$)/m;

if (!runtimeLine.test(schema)) {
  throw new Error('Expected Prisma generator runtime = "workerd" in prisma/schema.prisma.');
}

const typecheckSchema = schema.replace(runtimeLine, '$1"nodejs"$2');
try {
  await writeFile(typecheckSchemaPath, typecheckSchema, { flag: "wx" });
  const command = process.platform === "win32" ? "npx.cmd" : "npx";
  const result = spawnSync(command, ["prisma", "generate", "--schema", typecheckSchemaPath], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Node.js Prisma client generation failed.");
} finally {
  await unlink(typecheckSchemaPath).catch(() => {});
}
