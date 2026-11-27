import { AppError } from '../utils/errors.ts';
import type { BaseProvider } from './providers/base.provider.ts';
import type { ProviderRegistry } from './providers/index.ts';
import type { ParsedLink } from './types.ts';
import { parseUserUrl } from './validator.ts';

export interface Detection {
  provider: BaseProvider;
  parsed: ParsedLink;
  url: URL;
}

/**
 * Validates a user-supplied link and identifies its platform and content.
 * Only hosts that belong to a registered provider are accepted, so arbitrary hosts are never fetched.
 */
export function detect(registry: ProviderRegistry, raw: string): Detection {
  const url = parseUserUrl(raw);
  const provider = registry.findByHost(url.hostname);
  if (!provider) throw new AppError('UNSUPPORTED_PLATFORM', `unsupported host: ${url.hostname}`);
  const parsed = provider.parse(url);
  if (!parsed) throw new AppError('UNSUPPORTED_CONTENT', `unsupported ${provider.id} link`);
  return { provider, parsed, url };
}
