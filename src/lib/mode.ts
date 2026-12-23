/**
 * The single mode switch. No other module reads `FOLIO_MODE` directly.
 *
 * Only the exact strings "demo" and "production" are accepted. Anything else throws at
 * module load, so a typo cannot silently downgrade a production deploy to the demo — which
 * would expose demo login, skip production config validation, and seed demo data into
 * whatever `DATABASE_URL` points at.
 *
 * An unset value means "demo", and only off Vercel, so local work keeps the one-click demo
 * login. On Vercel the mode must be stated explicitly and must be "production": falling back
 * to demo there is never acceptable.
 */
export type Mode = "demo" | "production";

/** Resolve the mode from an env source. Pure, so every case is testable. */
export function resolveMode(env: Record<string, string | undefined>): Mode {
  const raw = env.FOLIO_MODE;
  const onVercel = Boolean(env.VERCEL);

  if (raw === undefined) {
    if (onVercel) {
      throw new Error(
        'FOLIO_MODE must be explicitly set to "production" on Vercel; refusing to fall back to demo mode.',
      );
    }
    return "demo";
  }

  if (raw !== "demo" && raw !== "production") {
    throw new Error(`Invalid FOLIO_MODE ${JSON.stringify(raw)}: must be exactly "demo" or "production".`);
  }

  if (onVercel && raw !== "production") {
    throw new Error(`FOLIO_MODE must be "production" on Vercel; got ${JSON.stringify(raw)}.`);
  }

  return raw;
}

/** Evaluated at import time so a bad value fails before any database, migration or seed work. */
export const MODE: Mode = resolveMode(process.env);

export const isProduction = MODE === "production";
export const isDemoMode = MODE === "demo";

/** Every environment variable a production build requires. */
const REQUIRED_ENV = {
  databaseUrl: "DATABASE_URL",
  authSecret: "AUTH_SECRET",
  cronSecret: "CRON_SECRET",
  libraryName: "LIBRARY_NAME",
  libraryCode: "LIBRARY_CODE",
  initialAdminEmail: "INITIAL_ADMIN_EMAIL",
  googleId: "AUTH_GOOGLE_ID",
  googleSecret: "AUTH_GOOGLE_SECRET",
} as const;

export interface ProductionConfig {
  databaseUrl: string;
  authSecret: string;
  cronSecret: string;
  libraryName: string;
  libraryCode: string;
  initialAdminEmail: string;
  googleId: string;
  googleSecret: string;
}

/**
 * Env source accepted by the validator. `process.env` satisfies this; so do
 * plain objects in tests. Next.js augments `NodeJS.ProcessEnv` with a required
 * `NODE_ENV`, so accept the wider shape to keep the validator usable there.
 */
type EnvSource = Record<string, string | undefined>;

/**
 * Validate and collect the production configuration.
 * Throws one error listing every missing variable.
 */
export function productionConfig(env: EnvSource = process.env): ProductionConfig {
  const missing = Object.values(REQUIRED_ENV).filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new Error(
      `Missing required production environment variables: ${missing.join(", ")}`,
    );
  }
  return {
    databaseUrl: env.DATABASE_URL!,
    authSecret: env.AUTH_SECRET!,
    cronSecret: env.CRON_SECRET!,
    libraryName: env.LIBRARY_NAME!,
    libraryCode: env.LIBRARY_CODE!,
    initialAdminEmail: env.INITIAL_ADMIN_EMAIL!,
    googleId: env.AUTH_GOOGLE_ID!,
    googleSecret: env.AUTH_GOOGLE_SECRET!,
  };
}

/** Guard for features that only exist in demo mode. */
export function assertDemoOnly(
  feature: string,
  mode: "demo" | "production" = MODE,
): void {
  if (mode === "production") {
    throw new Error(`"${feature}" is only available in demo mode`);
  }
}
