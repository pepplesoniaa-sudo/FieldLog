import NextAuth from 'next-auth';
import { createFieldLogAuthConfig } from '@/lib/auth/config';

declare module 'next-auth' {
  interface Session {
    user: {
      id: string;
      organisationId: string;
      email: string;
      name: string;
      isOrgAdmin: boolean;
    };
  }
}

export const { handlers, auth, signIn, signOut } = NextAuth(createFieldLogAuthConfig());
