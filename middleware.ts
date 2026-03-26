import { withAuth } from "next-auth/middleware";
import { authPages, isAllowedGoogleAccount } from "@/lib/auth";

export default withAuth({
  pages: authPages,
  callbacks: {
    authorized: ({ token }) => {
      if (!token) return false;
      return isAllowedGoogleAccount({
        email: typeof token.email === "string" ? token.email : "",
        hd: typeof token.hd === "string" ? token.hd : "",
      });
    },
  },
});

export const config = {
  matcher: ["/authors/:path*", "/polling/:path*", "/replies/:path*", "/reporting/:path*"],
};
