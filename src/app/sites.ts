import sitesData from '../../sites.json';

export interface Site {
  name: string;
  slug?: string;
  category: string;
  url: string;
  image: string;
  version: string;
  submitter: string;
  created_at: string;
  updated_at: string;
}

export const sites: Site[] = sitesData;

// "Angular v21.2.25", or "AngularJS v1.8.2" for 1.x, or just "Angular" when the version is unknown.
export function angularLabel(version: string | undefined): string {
  if (!version || version === 'Unknown' || version === '0.0.0-PLACEHOLDER') return 'Angular';
  return version.startsWith('1.') ? `AngularJS v${version}` : `Angular v${version}`;
}
