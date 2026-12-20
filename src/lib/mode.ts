/**
 * The single mode switch. No other module reads `FOLIO_MODE` directly.
 * Unset defaults to `demo` so local work keeps the one-click demo login.
 */
export const MODE: "demo" | "production" =
  process.env.FOLIO_MODE === "production" ? "production" : "demo";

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
