import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { jwt } from "better-auth/plugins/jwt";
import { organization } from "better-auth/plugins/organization";

type AuthEnv = {
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  DB: D1Database;
};

export type AuthOptionsInput = {
  env: AuthEnv;
  database: D1Database;
  createOrganization: (user: { id: string; name?: string | null; email?: string | null }) => Promise<void>;
  cimdFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> | Response;
};

export function buildAuthOptions(input: AuthOptionsInput): any {
  const baseURL = input.env.BETTER_AUTH_URL;
  const googleConfigured =
    typeof input.env.GOOGLE_CLIENT_ID === "string" &&
    input.env.GOOGLE_CLIENT_ID.length > 0 &&
    typeof input.env.GOOGLE_CLIENT_SECRET === "string" &&
    input.env.GOOGLE_CLIENT_SECRET.length > 0;

  return {
    appName: "Stockroom MCP Step 04",
    baseURL,
    secret: input.env.BETTER_AUTH_SECRET,
    database: input.database,
    emailAndPassword: { enabled: true },
    socialProviders: googleConfigured
      ? {
          google: {
            clientId: input.env.GOOGLE_CLIENT_ID as string,
            clientSecret: input.env.GOOGLE_CLIENT_SECRET as string,
          },
        }
      : undefined,
    trustedOrigins: [baseURL, "https://claude.ai", "https://chatgpt.com", "https://chat.openai.com"],
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip"],
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user: { id: string; name?: string | null; email?: string | null }) => {
            await input.createOrganization(user);
          },
        },
      },
    },
    plugins: [
      jwt(),
      organization(),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: `${baseURL}/mcp`,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
      }),
      cimd({
        fetchClientMetadataResource: input.cimdFetch,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  };
}