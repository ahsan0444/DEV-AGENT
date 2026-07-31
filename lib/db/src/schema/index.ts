// Nothing currently imports "@workspace/db/schema" directly (checked call
// sites in artifacts/api-server) — this re-exports the Postgres variant for
// backward compat if that changes. New code should import `db` and the table
// consts from the package root ("@workspace/db"), which resolves to whichever
// dialect is active (see ../index.ts).
export * from "./pg";
