module.exports = {
  roots: ['<rootDir>/bin', '<rootDir>/electron-builder', '<rootDir>/native/obs-bridge/scripts', '<rootDir>/native/obs-bridge/plugins'],
  testMatch: ['**/bin/**/*.test.js', '**/electron-builder/**/*.test.js', '**/native/obs-bridge/scripts/**/*.test.js', '**/native/obs-bridge/plugins/**/*.test.js'],
  // ESM 専用の依存を本物のまま読み込むため node:test で実行する (`pnpm run test:integration:bin`)
  testPathIgnorePatterns: ['/node_modules/', '/bin/release/integration-tests/'],
};
