import ts from "typescript";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, noEmit: true, allowImportingTsExtensions: true, strict: true, skipLibCheck: true, types: [], lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"] };
const host = ts.createCompilerHost(options);
host.resolveModuleNames = (names, containing) => names.map(name => name === "npm:xlsx@0.18.5"
  ? { resolvedFileName: require.resolve("xlsx/types/index.d.ts"), extension: ts.Extension.Dts }
  : ts.resolveModuleName(name, containing, options, host).resolvedModule);
const program = ts.createProgram(["supabase/functions/accounting-center/mercado-pago-release.ts", "supabase/functions/accounting-center/mercado-pago-reports.ts", "supabase/functions/accounting-center/mercado-pago-release-file.ts", "supabase/functions/accounting-center/mercado-pago-import.ts"], options, host);
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length) console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, { getCanonicalFileName: value => value, getCurrentDirectory: () => process.cwd(), getNewLine: () => "\n" }));
process.exitCode = diagnostics.length ? 1 : 0;
