export const PRODUCTION_PUBLIC_WEB_ORIGIN: string;
export const LOCAL_DEV_WEB_ORIGIN: string;

export function isLoopbackHost(hostname: string | null | undefined): boolean;

export function parseHttpOrigin(raw: string | null | undefined): string | null;

export function injectedPublicWebOrigin(env?: {
  WEB_URL?: string | null;
  VITE_WEB_URL?: string | null;
}): string;

export function preferredConfiguredOrigin(
  values: ReadonlyArray<string | null | undefined>,
): string;

export function selectPublicWebOrigin(
  configuredRaw: string | null | undefined,
  pageHostname: string | null | undefined,
): string;
