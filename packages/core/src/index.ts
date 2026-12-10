// @pgsim/core: parse SQL migrations into classified operations (pure TS, no I/O).
export * from "./source.js";
export * from "./parser.js";
export { columnType, formatRef, sameType, type ColumnType, type RelationRef } from "./ast.js";
export * from "./volatility.js";
export * from "./operations.js";
export { classifyNode, classifyStatement, objectTypeName } from "./classify.js";
export * from "./transactions.js";
export * from "./schema.js";
export * from "./migration.js";
