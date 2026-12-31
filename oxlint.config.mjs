import appiumConfig, {defineConfig, ignorePatterns} from '@appium/oxc-config/oxlint';

export default defineConfig({
  extends: [appiumConfig],
  ignorePatterns: [
    ...ignorePatterns,
    'packages/uicatalog/UIKitCatalog/**',
    // WebDriverAgent's Objective-C/Xcode/Ruby sources aren't JS/TS.
    'packages/webdriveragent/Configurations/**',
    'packages/webdriveragent/Fastlane/**',
    'packages/webdriveragent/PrivateHeaders/**',
    'packages/webdriveragent/WebDriverAgent*/**',
    // Compiled atom output (atoms/*.js) is generated build output - never lint it.
    'packages/remote-debugger/atoms/*.js',
    'packages/remote-debugger/atoms/automation/*.js',
  ],
  overrides: [
    {
      files: ['packages/remotexpc/**'],
      rules: {'unicorn/filename-case': ['error', {case: 'kebabCase'}]},
    },
    {
      files: [
        'packages/remotexpc/src/lib/plist/length-based-splitter.ts',
        'packages/remotexpc/src/lib/plist/plist-decoder.ts',
        'packages/remotexpc/src/lib/plist/plist-encoder.ts',
        'packages/remotexpc/src/lib/usbmux/usbmux-decoder.ts',
        'packages/remotexpc/src/lib/usbmux/usbmux-encoder.ts',
        'packages/remotexpc/src/services/ios/afc/stream-utils.ts',
        'packages/remotexpc/src/services/ios/zipconduit/stream-zip.ts',
      ],
      rules: {
        // These files implement Node stream APIs that require callback signatures.
        'promise/prefer-await-to-callbacks': 'off',
      },
    },
    {
      // Atom sources run injected into a WebKit page context, never under Node.
      files: ['packages/remote-debugger/atoms/src/**'],
      env: {browser: true, node: false},
      rules: {
        // Atoms port the WebDriver atoms: they coerce arbitrary page values and speak callback/thenable protocols.
        'typescript/restrict-template-expressions': 'off',
        'typescript/no-base-to-string': 'off',
        'promise/prefer-await-to-callbacks': 'off',
        'promise/prefer-await-to-then': 'off',
        'promise/catch-or-return': 'off',
      },
    },
    {
      // Page scripts are sent to the web page as source text.
      files: ['packages/remote-debugger/lib/page-scripts/**'],
      env: {browser: true, node: false},
    },
    {
      // CI helper CLI: stdout/stderr is its interface.
      files: ['packages/webdriveragent/Scripts/ci/**'],
      rules: {'no-console': 'off'},
    },
    {
      // These tests deliberately exercise thenable handling.
      files: ['packages/remote-debugger/test/unit/atoms.spec.ts'],
      rules: {'unicorn/no-thenable': 'off'},
    },
    {
      // Atom scripts reach the page as source text, which these tests have to evaluate there.
      files: [
        'packages/remote-debugger/test/unit/atoms.spec.ts',
        'packages/remote-debugger/test/unit/mixins/execute.spec.ts',
      ],
      rules: {'no-eval': 'off'},
    },
    {
      // These tests reference DOM globals (document, getComputedStyle, ...) in the functions they run
      // inside a WebKit page, or via JSX/React markup.
      files: [
        'packages/remote-debugger/test/unit/atoms.spec.ts',
        'packages/remote-debugger/test/unit/atoms-src/**',
        'packages/remote-debugger/test/unit/frameworks/**',
        'packages/remote-debugger/test/unit/helpers/*-fixture.ts',
        'packages/remote-debugger/test/unit/mixins/execute.spec.ts',
        'packages/remote-debugger/test/fixtures/frameworks/**',
      ],
      env: {browser: true, node: true},
    },
  ],
});
