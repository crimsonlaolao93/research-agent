/**
 * Loads .env exactly once, before anything reads process.env.
 *
 * Every module that depends on an environment variable imports this file for
 * its side effect. Without that, whether a key is "set" depends on module
 * import order — which is a genuinely nasty class of bug: the agent silently
 * falls back to offline fixtures and you spend an hour wondering why search
 * returns nothing.
 */
import dotenv from "dotenv";

// Reuse the repo's existing .env whether you run from the repo root or here.
for (const path of [".env", "../.env", "../../.env"]) dotenv.config({ path });

export const ENV_LOADED = true;
