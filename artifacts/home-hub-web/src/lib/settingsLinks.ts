// Links into Settings from other pages: /settings/<group>#<section>.
// Groups and section ids are registered in components/settings/settingsRegistry.tsx;
// test/settings-links.test.mjs checks every settingsLink(...) in src names a real one.
// (A small file of its own, so pages can link without loading every Settings section.)

export function settingsLink(group: string, section?: string): string {
  return `/settings/${group}${section ? `#${section}` : ""}`;
}
