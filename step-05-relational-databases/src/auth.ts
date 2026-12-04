import { betterAuth } from "better-auth";
import { buildAuthOptions } from "./auth-options";
import { workersSafeCimdFetch } from "./cimd-workers-fetch";

type AuthInstance = ReturnType<typeof betterAuth>;
type AuthEnv = Env & {
  BETTER_AUTH_SECRET: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
};

let authInstance: AuthInstance | null = null;
let authKey: string | null = null;

function getAuth(env: Env): AuthInstance {
  const authEnv = env as AuthEnv;
  const key = [
    env.BETTER_AUTH_URL,
    authEnv.BETTER_AUTH_SECRET,
    authEnv.GOOGLE_CLIENT_ID ?? "",
    authEnv.GOOGLE_CLIENT_SECRET ?? "",
  ].join("|");
  if (authInstance && authKey === key) return authInstance;

  let instance: AuthInstance;
  instance = betterAuth(
    buildAuthOptions({
      env: authEnv,
      database: env.DB,
      cimdFetch: workersSafeCimdFetch,
      createOrganization: async (user) => {
        const name =
          user.name && user.name.trim().length > 0
            ? `${user.name.trim()}'s Company`
            : user.email && user.email.trim().length > 0
              ? `${user.email.split("@")[0]}'s Company`
              : "Personal Company";
        const slugBase = (user.email ? user.email.split("@")[0] : user.id)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 40) || "company";
        const slug = `${slugBase}-${user.id.slice(0, 8).toLowerCase()}`;
        const organizationApi = (instance.api as Record<string, unknown>).createOrganization;
        if (typeof organizationApi === "function") {
          await organizationApi({
            body: {
              name,
              slug,
              userId: user.id,
              keepCurrentActiveOrganization: true,
            },
          });
        }
      },
    }) as any,
  );
  authInstance = instance;
  authKey = key;
  return instance;
}

export { getAuth };