// Sets the company in a packed Windows program: node winmeta.js <exe> <company>. For pack.sh, as pack.js
// (part of Gerdr's shell id) writes Gerdr there. resedit comes with @electron/packager, which sets the rest with it.
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const desktop = createRequire(path.join(__dirname, "..", "..", "desktop", "package.json"));
const [exe, company] = process.argv.slice(2);
(async () => {
  const { NtExecutable, NtExecutableResource, Resource } = await desktop("resedit/cjs").load();
  const bin = NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
  const res = NtExecutableResource.from(bin);
  const [info] = Resource.VersionInfo.fromEntries(res.entries);
  for (const lang of info.getAllLanguagesForStringValues()) info.setStringValues(lang, { CompanyName: company, LegalCopyright: company });
  info.outputToResourceEntries(res.entries);
  res.outputResource(bin);
  fs.writeFileSync(exe, Buffer.from(bin.generate()));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
