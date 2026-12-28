const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const root = __dirname;
const repo = path.resolve(root, "..");
const config = getDefaultConfig(root);

/**
 * Code shared with the site, by exact file. Everything here is pure (no DB, no Node, no DOM).
 * Anything else under server/ is refused, so server code can never end up inside the app.
 */
const SHARED = {
  "@labbio/dict": "client/src/i18n/dict.ts",
  "@labbio/pending-text": "shared/pendingText.ts",
  "@labbio/server-errors": "shared/serverErrors.ts",
  "@labbio/constants": "server/domain/constants.ts",
  "@labbio/permissions": "server/domain/permissions.ts",
  "@labbio/money": "server/domain/money.ts",
  "@labbio/auction": "server/domain/auction.ts",
  "@labbio/statemachine": "server/domain/statemachine.ts",
};
const sharedDirs = [...new Set(Object.values(SHARED).map((f) => path.dirname(path.join(repo, f))))];
const sharedFiles = new Set(Object.values(SHARED).map((f) => path.join(repo, f)));

config.watchFolders = [...(config.watchFolders ?? []), ...sharedDirs];
config.resolver.resolveRequest = (context, name, platform) => {
  if (SHARED[name]) return { type: "sourceFile", filePath: path.join(repo, SHARED[name]) };
  if (name.startsWith("@labbio/")) throw new Error(`${name} is not on the shared list in metro.config.js`);
  const fromShared = sharedFiles.has(context.originModulePath);
  // packages used by shared files (decimal.js) come from the app's own node_modules
  const ctx = fromShared && !name.startsWith(".") ? { ...context, originModulePath: path.join(root, "package.json") } : context;
  const found = context.resolveRequest(ctx, name, platform);
  if (found.type === "sourceFile" && path.isAbsolute(found.filePath) && !found.filePath.includes("\0") && !found.filePath.startsWith(root + path.sep) && !sharedFiles.has(found.filePath)) {
    throw new Error(`The app may not bundle ${path.relative(repo, found.filePath)} (imported by ${path.relative(repo, context.originModulePath)})`);
  }
  return found;
};

module.exports = config;
