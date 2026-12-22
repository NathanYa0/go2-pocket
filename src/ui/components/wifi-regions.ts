// Common WiFi regulatory codes (ISO 3166-1 alpha-2). Linux wireless-regdb accepts 200+;
// this is a curated subset covering North America, Europe, APAC, and major markets.
// The firmware delegates validation to the kernel regulatory database — any code
// supported by `iw reg set` will work; unknown codes are silently ignored.
export const wifiRegions: Array<[string, string]> = [
  ['US', 'United States'],
  ['CA', 'Canada'],
  ['MX', 'Mexico'],
  ['GB', 'United Kingdom'],
  ['DE', 'Germany'],
  ['FR', 'France'],
  ['IT', 'Italy'],
  ['ES', 'Spain'],
  ['NL', 'Netherlands'],
  ['BE', 'Belgium'],
  ['PL', 'Poland'],
  ['SE', 'Sweden'],
  ['NO', 'Norway'],
  ['FI', 'Finland'],
  ['DK', 'Denmark'],
  ['CH', 'Switzerland'],
  ['AT', 'Austria'],
  ['IE', 'Ireland'],
  ['PT', 'Portugal'],
  ['CZ', 'Czech Republic'],
  ['GR', 'Greece'],
  ['RO', 'Romania'],
  ['JP', 'Japan'],
  ['KR', 'South Korea'],
  ['CN', 'China'],
  ['TW', 'Taiwan'],
  ['HK', 'Hong Kong'],
  ['SG', 'Singapore'],
  ['IN', 'India'],
  ['AU', 'Australia'],
  ['NZ', 'New Zealand'],
  ['BR', 'Brazil'],
  ['AR', 'Argentina'],
  ['ZA', 'South Africa'],
  ['IL', 'Israel'],
  ['AE', 'United Arab Emirates'],
  ['SA', 'Saudi Arabia'],
  ['TR', 'Turkey'],
  ['RU', 'Russia'],
  ['UA', 'Ukraine'],
];

/** Identical region settings for the guided and manual Bluetooth forms. */
export function wifiRegionControl() {
  const wrap = document.createElement('details');
  wrap.className = 'pocket-diagnostics';
  wrap.style.margin = '0';
  const summary = document.createElement('summary');
  summary.textContent = 'Advanced';
  const label = document.createElement('label');
  label.textContent = 'Region';
  const select = document.createElement('select');
  select.name = 'country';
  select.className = 'bt-field';
  for (const [code, name] of wifiRegions) {
    const selected = code === 'CN';
    select.add(new Option(name, code, selected, selected));
  }
  label.append(select);
  wrap.append(summary, label);
  return { wrap, select };
}
