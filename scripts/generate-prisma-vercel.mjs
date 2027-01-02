import { readFile, writeFile, unlink } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = path.join(root, "prisma", "schema.prisma");
const vercelSchemaPath = path.join(root, "prisma", "schema.vercel.prisma");
const entryPath = path.join(root, "app", "entry.server.tsx");

const schema = await readFile(schemaPath, "utf8");
const originalEntry = await readFile(entryPath, "utf8");
const runtimeLine = /(^\s*runtime\s*=\s*)"workerd"(\s*$)/m;

if (!runtimeLine.test(schema)) {
  throw new Error('Expected Prisma generator runtime = "workerd" in prisma/schema.prisma.');
}

const vercelSchema = schema.replace(runtimeLine, '$1"nodejs"$2');
if (vercelSchema === schema) {
  throw new Error("Could not create the Node.js Prisma schema for Vercel.");
}

const vercelEntry = `import { handleRequest } from "@vercel/react-router/entry.server";
import type { AppLoadContext, EntryContext } from "react-router";
import { addDocumentResponseHeaders } from "./shopify.server";

export default async function (
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
  loadContext?: AppLoadContext,
): Promise<Response> {
  addDocumentResponseHeaders(request, responseHeaders);
  return handleRequest(
    request,
    responseStatusCode,
    responseHeaders,
    routerContext,
    loadContext,
  );
}
`;

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with exit code ${result.status}.`);
  }
}

try {
  await writeFile(vercelSchemaPath, vercelSchema, { flag: "wx" });
  const command = process.platform === "win32" ? "npx.cmd" : "npx";
  if (process.env.VERCEL_ENV === "preview") {
    // Preview migrations can be interrupted after some DDL has already landed.
    // These migrations are idempotent; clear their failed Prisma markers before retrying.
    for (const migration of [
      "20261220120000_meta_creative_attribution",
      "20261229010000_billing_customer_names",
    ]) {
      const recovery = spawnSync(command, [
        "prisma", "migrate", "resolve", "--rolled-back", migration,
        "--schema", vercelSchemaPath,
      ], {
        cwd: root,
        encoding: "utf8",
        stdio: "pipe",
        env: process.env,
      });
      if (recovery.error) throw recovery.error;
      if (recovery.status !== 0) {
        const output = `${recovery.stdout ?? ""}\n${recovery.stderr ?? ""}`;
        if (!/not found|no failed migration|already applied|already recorded as applied/i.test(output)) {
          process.stderr.write(output);
          throw new Error(`Could not safely recover Preview migration state for ${migration}.`);
        }
      }
    }
    run(command, ["prisma", "migrate", "deploy", "--schema", vercelSchemaPath]);
  }
  run(command, ["prisma", "generate", "--schema", vercelSchemaPath]);

  // Keep the Cloudflare-specific streaming entry locally; Vercel's documented
  // entry handler is used only for this Vercel build.
  await writeFile(entryPath, vercelEntry);
  run(command, ["react-router", "build"]);
} finally {
  await writeFile(entryPath, originalEntry);
  await unlink(vercelSchemaPath).catch(() => {});
}
