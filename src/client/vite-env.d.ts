/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** e.g. https://abcdefghijklmnop.supabase.co */
  readonly VITE_SUPABASE_URL?: string;
  /** The project's public (anon / publishable) API key. Safe to ship in the website. */
  readonly VITE_SUPABASE_KEY?: string;
  /** Database region (e.g. us-east-1); the game server is run there. Empty = nearest region. */
  readonly VITE_SUPABASE_REGION?: string;
}
