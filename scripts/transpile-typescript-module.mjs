import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";

const input = process.argv[2] || "app/lib/ebay.server.ts";
const output = process.argv[3] || input.replace(/\\.ts$/, ".js");

if (input === output || !input.endsWith(".ts") || !output.endsWith(".js")) {
  throw new Error("Expected a TypeScript input file and a distinct JavaScript output file.");
}

const source = await readFile(input, "utf8");
const result = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    verbatimModuleSyntax: false,
    importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove,
    removeComments: false,
  },
  reportDiagnostics: true,
  fileName: input,
});

const errors = (result.diagnostics || []).filter(
  (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
);
if (errors.length) {
  const message = errors
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\\n"))
    .join("\\n");
  throw new Error(message);
}

const sourceDirectory = dirname(resolve(input));
let javascript = result.outputText.replace(
  /(from\\s*|import\\s*)("([^"]+)"|'([^']+)')/g,
  (match, prefix, quoted, doublePath, singlePath) => {
    const specifier = doublePath ?? singlePath;
    if (!specifier.startsWith(".") || /\\.(?:js|mjs|cjs|json)$/.test(specifier)) return match;
    const candidate = resolve(sourceDirectory, `${specifier}.js`);
    return existsSync(candidate) ? `${prefix}${quoted.slice(0, 1)}${specifier}.js${quoted.slice(-1)}` : match;
  },
);
await writeFile(output, javascript, "utf8");
console.log(`Transpiled ${input} -> ${output}; relative imports were updated where a JavaScript target exists.`);
