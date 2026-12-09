// Browser-safe barrel for shared plugin contracts, schemas, capability diffing, and scoring.
// Server/Cloud AST scanning lives at `@shared/plugins/ast-scanner` so TypeScript is never bundled into the browser.

export * from "./types";
export * from "./manifest-schema";
export * from "./compile-settings-schema";
export * from "./capability-diff";
export * from "./security-score";
