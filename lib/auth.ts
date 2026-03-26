import type { NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";

export const AUTH_ALLOWED_GOOGLE_DOMAIN =
  (process.env.AUTH_ALLOWED_GOOGLE_DOMAIN || "elephant-labs.xyz").trim().toLowerCase();

export const authPages = {
  signIn: "/sign-in",
};

export type GoogleProfile = {
  email?: string | null;
  email_verified?: boolean | null;
  hd?: string | null;
};

function normalizeEmail(value: unknown): string {
  return String(value || "").trim().toLowerCase();
}

export function isAllowedGoogleAccount(input: {
  email?: string | null;
  hd?: string | null;
  emailVerified?: boolean;
}): boolean {
  const email = normalizeEmail(input.email);
  const hostedDomain = normalizeEmail(input.hd);
  if (input.emailVerified === false) return false;
  if (!email.endsWith(`@${AUTH_ALLOWED_GOOGLE_DOMAIN}`)) return false;
  if (hostedDomain && hostedDomain !== AUTH_ALLOWED_GOOGLE_DOMAIN) return false;
  return true;
}

export const authOptions: NextAuthOptions = {
  secret: process.env.NEXTAUTH_SECRET,
  session: {
    strategy: "jwt",
  },
  pages: authPages,
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID || "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
      authorization: {
        params: {
          prompt: "select_account",
          hd: AUTH_ALLOWED_GOOGLE_DOMAIN,
        },
      },
    }),
  ],
  callbacks: {
    async signIn({ account, profile }) {
      if (account?.provider !== "google") return false;
      const googleProfile = profile as GoogleProfile | undefined;
      return isAllowedGoogleAccount({
        email: googleProfile?.email,
        hd: googleProfile?.hd,
        emailVerified: googleProfile?.email_verified === true,
      });
    },
    async jwt({ token, profile }) {
      if (profile) {
        token.hd = normalizeEmail((profile as GoogleProfile | undefined)?.hd);
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.email = normalizeEmail(session.user.email);
      }
      if (token?.hd) {
        (session as typeof session & { hostedDomain?: string }).hostedDomain = String(token.hd);
      }
      return session;
    },
  },
};
